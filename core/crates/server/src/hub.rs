//! El único punto de verdad de Excubia: reparte los eventos del agente a la ventana y a los móviles, y
//! lleva al agente lo que piden. Todo ocurre en **conversaciones**: cada una tiene su archivo en disco, su
//! carpeta de trabajo y su sesión del motor, y varias pueden trabajar a la vez. No hay una «vista» común:
//! cada dispositivo abre la conversación que quiere y filtra los eventos por `conversationId`. La primera
//! respuesta a una tarjeta es la que vale.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc};

use crate::{integrations, worktree};

const HISTORY_LIMIT: usize = 1000;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum HubError {
    #[error("esa tarjeta o decisión ya se respondió o ya no existe")]
    NotPending,
    #[error("no hay carpeta: elige una para empezar la conversación")]
    NoFolder,
    #[error("esa conversación ya tiene su carpeta")]
    HasFolder,
    #[error("esa conversación no existe")]
    NoConversation,
    #[error("el agente no está disponible")]
    AgentGone,
    #[error("Alfred todavía está trabajando en esta conversación; espera a que termine o páralo")]
    Busy,
    #[error("esa carpeta no es un proyecto")]
    NoProject,
    /// Algo con la copia separada (git) que la persona debe saber, ya explicado.
    #[error("{0}")]
    Copy(String),
}

/// Estados del tablero, en orden.
const TASK_STATES: [&str; 4] = ["pendiente", "en curso", "para revisar", "hecho"];

/// Lo que se sabe de una conversación sin leer su historial.
#[derive(Clone)]
struct Meta {
    folder: String,
    title: String,
    created: u64,
    /// Conversación sin carpeta: para hablar, no para trabajar en un proyecto. Alfred solo lee y busca.
    general: bool,
}

#[derive(Default)]
struct State {
    conversations: HashMap<String, Meta>,
    /// Conversaciones con un turno abierto.
    running: HashSet<String>,
    /// Tarjetas pendientes (sus ids son únicos en todo Excubia).
    /// Tarjetas de permiso sin responder, con la conversación de cada una.
    pending: HashMap<String, Option<String>>,
    /// Revisiones del juez en marcha, por conversación (el aviso tal cual): no se guardan, pero quien la abre debe verlas.
    judging: HashMap<String, Value>,
    /// Sesión del motor por conversación, para continuarla.
    sessions: HashMap<String, String>,
    /// Motor y modelo elegidos en cada conversación (también viajan en cada mensaje guardado, para después de reiniciar).
    chosen: HashMap<String, Choice>,
    /// Motor con el que corre el turno abierto: si la persona lo cambia a mitad, la sesión sigue siendo de este.
    turn_engine: HashMap<String, String>,
    grants: Option<Value>,
    model: Option<String>,
    /// Modo de permisos: `importante` (predeterminado) o `libre`.
    mode: Option<String>,
    /// Motor: `claude` (predeterminado), `opencode`, `antigravity` o `chatgpt`.
    engine: Option<String>,
    /// El juez (otro motor revisa cada turno que cambia algo): `auto` (predeterminado) o `no`.
    judge: Option<String>,
    /// Proyectos por carpeta (clave normalizada): `{folder, goal, created, tasks: [{titulo, estado, conversationId, updated}]}`.
    projects: HashMap<String, Value>,
    /// Decisiones vigentes por carpeta (clave normalizada): `[{pregunta, respuesta, fecha, conversationId}]`.
    decided: HashMap<String, Vec<Value>>,
    /// Diferencia de la hora local con UTC, en segundos (la pone el escritorio): fechas y «hoy» locales.
    utc_offset: i64,
    /// Lo que Alfred debe saber de la persona (país, ciudad, moneda, idioma, notas). Se guarda en `perfil.json`.
    profile: Value,
    /// Integraciones activas (ids del catálogo). Se guardan en `integraciones.json`.
    integrations: BTreeSet<String>,
    /// Cómo fue la última conexión de cada integración, según el motor (`connected`, `failed`, …).
    integration_status: HashMap<String, String>,
}

pub struct Hub {
    events: broadcast::Sender<Value>,
    inbound: mpsc::UnboundedSender<Value>,
    state: Mutex<State>,
    /// Carpeta con una conversación por archivo (`<id>.jsonl`; la primera línea es su ficha).
    dir: Option<PathBuf>,
    seq: AtomicU64,
    /// Dictado: voz (WAV) a texto. Lo pone la app de escritorio; sin él, el celular no puede dictar.
    transcriber: Mutex<Option<Transcriber>>,
    /// La pantalla del PC en el móvil (apagada de fábrica).
    screen: std::sync::Arc<crate::screen::Screen>,
    /// Claves de las integraciones (las guarda la app de escritorio en el almacén de Windows).
    secrets: Mutex<Option<Secrets>>,
    /// Si hay clave guardada, sin renovarla por internet: para pintar la pantalla.
    secret_check: Mutex<Option<SecretCheck>>,
    /// Los historiales ya leídos, con el tamaño y la fecha que tenía su archivo: la lista de conversaciones, los
    /// proyectos y los gastos los piden todos a cada cambio. Si el archivo cambió, se vuelve a leer.
    read: Mutex<HashMap<String, (u64, SystemTime, Arc<Vec<Value>>)>>,
}

/// Da la clave guardada de una integración, si hay.
pub type Secrets = std::sync::Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;
/// Dice si una integración tiene clave guardada, sin darla.
pub type SecretCheck = std::sync::Arc<dyn Fn(&str) -> bool + Send + Sync>;

/// Convierte un WAV en texto.
pub type Transcriber = std::sync::Arc<dyn Fn(&[u8]) -> Result<String, String> + Send + Sync>;

/// Motor y modelo de una conversación.
#[derive(Clone, Debug, PartialEq)]
struct Choice {
    engine: String,
    model: Option<String>,
}

fn known_engine(e: &&str) -> bool {
    matches!(*e, "claude" | "opencode" | "antigravity" | "chatgpt")
}

/// Con qué motor va una conversación guardada: el de su último mensaje o, en las de antes, el de su última sesión
/// (sin modelo, que entonces no se guardaba).
fn saved_choice(history: &[Value]) -> Option<Choice> {
    let e = history.iter().rev().find(|e| matches!(kind(e), Some("user") | Some("session")) && e.get("engine").and_then(Value::as_str).as_ref().is_some_and(known_engine))?;
    Some(Choice { engine: str_of(e, "engine"), model: e.get("model").and_then(Value::as_str).map(str::to_owned) })
}

/// Eventos que no forman parte de ninguna conversación guardada.
fn is_noise(kind: Option<&str>) -> bool {
    matches!(kind, Some("ready") | Some("grants") | Some("device_paired") | Some("models") | Some("conversation") | Some("context") | Some("project") | Some("verdict_pending") | Some("integrations") | Some("title") | Some("new_conversation") | Some("aloud"))
}

fn kind(e: &Value) -> Option<&str> {
    e.get("type").and_then(Value::as_str)
}

fn key(folder: &str) -> String {
    folder.trim_end_matches(['\\', '/']).to_lowercase()
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn base(folder: &str) -> String {
    Path::new(folder).file_name().map_or_else(|| folder.to_owned(), |n| n.to_string_lossy().into_owned())
}

/// Título de una conversación: el principio de su primer mensaje.
fn str_of(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or_default().to_owned()
}

/// La copia separada en la que trabaja ahora la conversación (si tiene una).
/// Si un modelo guardado es de ese motor (se guarda uno solo, el último elegido).
fn model_fits(engine: &str, model: &str) -> bool {
    let claude = matches!(model, "sonnet" | "opus");
    match engine {
        "claude" => claude,
        "opencode" => model.contains('/'),
        "chatgpt" => !claude && !model.contains('/'),
        _ => !claude,
    }
}

fn active_copy(history: &[Value]) -> Option<Value> {
    let mut out = None;
    for e in history {
        match kind(e) {
            Some("worktree") => out = Some(e.clone()),
            Some("worktree_done") => out = None,
            _ => {}
        }
    }
    out
}

/// Si la conversación cambió de carpeta de trabajo (entró en una copia o volvió) después de su última sesión:
/// el motor guarda la sesión por carpeta, así que no se puede retomar y Alfred recibe un resumen.
fn moved_since_session(history: &[Value], engine: &str) -> bool {
    let last = |f: &dyn Fn(&Value) -> bool| history.iter().rposition(|e| f(e));
    let Some(session) = last(&|e| e.get("sessionId").is_some()) else { return false };
    // La sesión es de un motor: con otro motor no sirve (el de ahora no la conoce).
    if history[session].get("engine").and_then(Value::as_str).is_some_and(|e| e != engine) {
        return true;
    }
    // Cambió de carpeta (copia) o el motor perdió la sesión: se sigue con un resumen.
    last(&|e| matches!(kind(e), Some("worktree") | Some("worktree_done") | Some("folder_changed") | Some("session_lost"))).is_some_and(|moved| moved > session)
}

/// El motor dice que ya no tiene esa sesión (cambio de motor, sesión borrada…).
fn lost_session(event: &Value) -> bool {
    let detail = event.pointer("/error/detalle").and_then(Value::as_str).unwrap_or_default().to_lowercase();
    ["no conversation found with session id", "session not found", "thread not found", "no rollout found", "invalid_encrypted_content", "encrypted content"].iter().any(|p| detail.contains(p))
}

/// Lo último que se habló (para seguir sin la sesión del motor): hasta 6 intervenciones, recortadas.
fn recap(history: &[Value]) -> String {
    let mut turns: Vec<(&str, String)> = Vec::new();
    for e in history {
        let (who, text) = match kind(e) {
            Some("user") => ("Tú", e.get("text").and_then(Value::as_str).unwrap_or_default()),
            Some("text") => ("Alfred", e.get("text").and_then(Value::as_str).unwrap_or_default()),
            _ => continue,
        };
        match turns.last_mut() {
            Some((w, t)) if *w == who && who == "Alfred" => {
                t.push('\n');
                t.push_str(text);
            }
            _ => turns.push((who, text.to_owned())),
        }
    }
    let start = turns.len().saturating_sub(6);
    turns[start..]
        .iter()
        .map(|(w, t)| {
            let short: String = t.chars().take(400).collect();
            format!("{w}: {short}{}", if t.chars().count() > 400 { "…" } else { "" })
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Un trozo de rama legible a partir del título: «Añade el carrito» → «anade-el-carrito».
fn slug(title: &str) -> String {
    let plain: String = title
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' => 'a',
            'é' | 'è' | 'ë' => 'e',
            'í' | 'ì' | 'ï' => 'i',
            'ó' | 'ò' | 'ö' => 'o',
            'ú' | 'ù' | 'ü' => 'u',
            'ñ' => 'n',
            c if c.is_ascii_alphanumeric() => c,
            _ => '-',
        })
        .collect();
    let words: Vec<&str> = plain.split('-').filter(|w| !w.is_empty()).collect();
    let mut out = String::new();
    for w in words {
        if out.len() + w.len() > 30 {
            break;
        }
        if !out.is_empty() {
            out.push('-');
        }
        out.push_str(w);
    }
    out
}

fn title_from(text: &str) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut t: String = one_line.chars().take(48).collect();
    if one_line.chars().count() > 48 {
        t.push('…');
    }
    t
}

/// Decisiones que siguen esperando a la persona en una conversación.
fn pending_decisions(history: &[Value]) -> Vec<Value> {
    let answered: HashSet<&str> = history.iter().filter(|e| kind(e) == Some("decision_answered")).filter_map(|e| e.get("id").and_then(Value::as_str)).collect();
    history.iter().filter(|e| kind(e) == Some("decision") && e.get("id").and_then(Value::as_str).is_some_and(|id| !answered.contains(id))).cloned().collect()
}

/// Decisiones sin contestar que quedaron atrás: se preguntaron antes del último mensaje de la persona y
/// en el turno de ese mensaje Alfred volvió a preguntar (las nuevas reemplazan a las viejas). Si no preguntó
/// nada, las viejas siguen esperando: «sigue con el plan» no debe borrar las decisiones del plan.
fn stale_decisions(history: &[Value]) -> Vec<String> {
    // Una corrección automática tras el juez no es la persona pasando a otra cosa: no caduca sus decisiones.
    // Eso sí, si repite la misma pregunta, vale la última.
    let open: HashSet<String> = pending_decisions(history).iter().filter_map(|d| d.get("id").and_then(Value::as_str).map(str::to_owned)).collect();
    let asked: Vec<(&str, &str)> = history.iter().filter(|e| kind(e) == Some("decision"))
        .filter_map(|e| Some((e.get("id")?.as_str()?, e.get("pregunta").and_then(Value::as_str).unwrap_or_default().trim())))
        .filter(|(id, _)| open.contains(*id)).collect();
    let repeated: Vec<String> = asked.iter().enumerate()
        .filter(|(i, (id, q))| !q.is_empty() && asked[i + 1..].iter().any(|(other, again)| other != id && again == q))
        .map(|(_, (id, _))| (*id).to_owned()).collect();
    let Some(last_user) = history.iter().rposition(|e| kind(e) == Some("user") && e.get("origin").and_then(Value::as_str) != Some("juez")) else { return repeated };
    if !history[last_user..].iter().any(|e| kind(e) == Some("decision")) {
        return repeated;
    }
    let old = history[..last_user].iter().filter(|e| kind(e) == Some("decision")).filter_map(|e| e.get("id").and_then(Value::as_str)).filter(|id| open.contains(*id)).map(str::to_owned);
    let mut out: Vec<String> = old.collect();
    out.extend(repeated.into_iter().filter(|id| !out.contains(id)).collect::<Vec<_>>());
    out
}

/// Respuestas a decisiones que Alfred aún no recibió: las dadas después del último mensaje a Alfred.
/// Viajan juntas en el siguiente (las de antes iban una a una, cada una con su mensaje).
fn unsent_answers(history: &[Value]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for e in history {
        match kind(e) {
            // `answersCarried`: cuántas llevó ese mensaje; las dadas mientras arrancaba siguen sin enviar.
            Some("user") => match e.get("answersCarried").and_then(Value::as_u64) {
                Some(n) => drop(out.drain(..(n as usize).min(out.len()))),
                None => out.clear(),
            },
            Some("decision_answered") if e.get("descartada").is_none() => {
                let id = e.get("id").and_then(Value::as_str);
                let question = e.get("pregunta").and_then(Value::as_str).map(str::to_owned).or_else(|| {
                    history.iter().find(|d| kind(d) == Some("decision") && d.get("id").and_then(Value::as_str) == id).and_then(|d| d.get("pregunta")).and_then(Value::as_str).map(str::to_owned)
                });
                if let (Some(q), Some(a)) = (question, e.get("respuesta").and_then(Value::as_str)) {
                    out.push((q, a.to_owned()));
                }
            }
            _ => {}
        }
    }
    out
}

/// Una línea de vista previa para la lista: sin marcas de markdown, en una línea y corta.
fn preview(text: &str) -> String {
    let plain: Vec<String> = text
        .lines()
        .map(|l| l.trim().trim_start_matches(['#', '>', '-', '*', '|']).trim().replace("**", "").replace("__", "").replace('`', ""))
        .filter(|l| !l.is_empty() && !l.chars().all(|c| matches!(c, '-' | '|' | ':' | ' ')))
        .collect();
    plain.join(" ").chars().take(140).collect()
}

/// Lo que Alfred puede saber de la persona (lo demás se ignora).
const PROFILE_FIELDS: [&str; 5] = ["pais", "ciudad", "moneda", "idioma", "notas"];

/// Lo que la persona escribió mientras Alfred trabajaba y aún no le llegó (en orden).
fn queued_messages(history: &[Value]) -> Vec<String> {
    let mut out = Vec::new();
    for e in history {
        match kind(e) {
            // `carried`: cuántos de la cola llevó ese mensaje. Los que entraron después (mientras el turno
            // arrancaba) siguen esperando. Sin el dato (historial antiguo): los llevó todos.
            Some("user") => match e.get("carried").and_then(Value::as_u64) {
                Some(n) => drop(out.drain(..(n as usize).min(out.len()))),
                None => out.clear(),
            },
            Some("queue_cleared") => out.clear(),
            Some("queued") => out.extend(e.get("text").and_then(Value::as_str).map(str::to_owned)),
            _ => {}
        }
    }
    out
}

/// Los mensajes en cola delante de lo nuevo, separados como párrafos.
fn with_queued(queued: &[String], text: &str) -> String {
    queued.iter().map(String::as_str).chain([text]).filter(|t| !t.trim().is_empty()).collect::<Vec<_>>().join("\n\n")
}

/// El mensaje que lleva a Alfred las respuestas juntas, antes de lo que la persona escriba.
fn with_answers(answers: &[(String, String)], text: &str) -> String {
    if answers.is_empty() {
        return text.to_owned();
    }
    let list: Vec<String> = answers.iter().map(|(q, a)| format!("- «{q}»: {a}")).collect();
    let head = if answers.len() == 1 { "Mi decisión" } else { "Mis decisiones" };
    let text = text.trim();
    if text.is_empty() { format!("{head}:
{}", list.join("
")) } else { format!("{head}:
{}

{text}", list.join("
")) }
}

/// Fecha (AAAA-MM-DD, UTC) de un instante en segundos.
/// Lo que costó cada turno de una conversación: el motor da el acumulado de su sesión, así que el turno es
/// la diferencia con el anterior de la misma sesión (o el total, si la sesión es nueva). Usa `turnUsd` si ya
/// está calculado. Devuelve (instante si se sabe, coste del turno).
fn turn_costs(history: &[Value]) -> Vec<(Option<u64>, f64)> {
    let mut last: HashMap<String, f64> = HashMap::new();
    let mut out = Vec::new();
    for e in history.iter().filter(|e| kind(e) == Some("done")) {
        let Some(total) = e.get("costUsd").and_then(Value::as_f64) else { continue };
        let session = e.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_owned();
        let prev = last.insert(session, total).unwrap_or(0.0);
        let turn = e.get("turnUsd").and_then(Value::as_f64).unwrap_or(if total >= prev { total - prev } else { total });
        out.push((e.get("at").and_then(Value::as_u64), turn));
    }
    out
}

fn date(secs: u64) -> String {
    // Días desde 1970 a fecha civil (algoritmo de Howard Hinnant).
    let z = (secs / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// Cuántas veces vuelve a Alfred, sin la persona, lo grave que encuentra el juez en un mismo encargo.
const FIX_ROUNDS: usize = 2;

/// Lo que recibe Alfred cuando el juez encuentra algo grave (el detalle lo pone el agente delante).
const FIX_TEXT: &str = "(Mensaje automático de Excubia, no de la persona: el juez encontró algo grave en tu trabajo; lo tienes arriba.) Comprueba cada punto. Lo que sea cierto, corrígelo ahora y di en pocas frases qué cambiaste; lo que no, explica por qué. Si la persona está entrando en una cuenta con un código que le diste, no lo canceles ni pidas otro. No amplíes el encargo ni repitas las decisiones que ya preguntaste: siguen en pantalla. Este aviso no autoriza nada nuevo ni responde a tus decisiones pendientes: si el arreglo no tiene vuelta atrás o sale de este PC (reescribir o borrar historial, borrar datos, push, publicar, desplegar), no lo hagas y déjalo como DECISIÓN.";

/// Rondas de corrección seguidas desde el último mensaje de la persona.
fn fix_rounds(history: &[Value]) -> usize {
    history.iter().rev().filter(|e| kind(e) == Some("user")).take_while(|e| e.get("origin").and_then(Value::as_str) == Some("juez")).count()
}

fn terminal(e: Option<&Value>) -> bool {
    matches!(e.and_then(kind), None | Some("verdict") | Some("done") | Some("exited") | Some("engine_error") | Some("decision") | Some("decision_answered") | Some("changes") | Some("undone"))
}

impl Hub {
    pub fn screen(&self) -> std::sync::Arc<crate::screen::Screen> {
        self.screen.clone()
    }

    /// El receptor es lo que hay que escribir al agente, en orden.
    pub fn new() -> (Self, mpsc::UnboundedReceiver<Value>) {
        let (events, _) = broadcast::channel(1024);
        let (inbound, rx) = mpsc::unbounded_channel();
        (Self { events, inbound, state: Mutex::default(), dir: None, seq: AtomicU64::new(0), transcriber: Mutex::default(), screen: std::sync::Arc::default(), secrets: Mutex::default(), secret_check: Mutex::default(), read: Mutex::default() }, rx)
    }

    /// Como `new`, pero guarda las conversaciones en `conversaciones/` junto a `legacy` y las recupera al
    /// arrancar. Pasa a conversaciones lo de versiones anteriores: la conversación única (`legacy`) y las
    /// de un proyecto (`proyectos/*.jsonl`).
    pub fn with_store(legacy: PathBuf) -> (Self, mpsc::UnboundedReceiver<Value>) {
        let (mut hub, rx) = Self::new();
        let dir = legacy.with_file_name("conversaciones");
        let _ = std::fs::create_dir_all(&dir);
        hub.dir = Some(dir.clone());
        hub.migrate(&legacy, &legacy.with_file_name("proyectos"));
        if let Some(list) = std::fs::read_to_string(hub.projects_file().unwrap_or_default()).ok().and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok()) {
            let mut s = hub.lock();
            for p in list {
                if let Some(f) = p.get("folder").and_then(Value::as_str) {
                    s.projects.insert(key(f), p.clone());
                }
            }
        }
        if let Some(p) = std::fs::read_to_string(hub.profile_file().unwrap_or_default()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
            hub.lock().profile = p;
        }
        if let Some(on) = std::fs::read_to_string(hub.integrations_file().unwrap_or_default()).ok().and_then(|t| serde_json::from_str::<BTreeSet<String>>(&t).ok()) {
            hub.lock().integrations = on.into_iter().filter(|id| integrations::exists(id)).collect();
        }
        if let Some(map) = std::fs::read_to_string(hub.decided_file().unwrap_or_default()).ok().and_then(|t| serde_json::from_str::<HashMap<String, Vec<Value>>>(&t).ok()) {
            hub.lock().decided = map;
        }
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Some(id) = path.file_stem().map(|s| s.to_string_lossy().into_owned()) else { continue };
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            let mut lines = text.lines();
            let Some(meta) = lines.next().and_then(|l| serde_json::from_str::<Value>(l).ok()) else { continue };
            let Some(folder) = meta.get("folder").and_then(Value::as_str) else { continue };
            let events: Vec<Value> = lines.filter_map(|l| serde_json::from_str(l).ok()).collect();
            let m = Meta {
                folder: folder.to_owned(),
                // El último título que puso Alfred (evento «title»), o el de la ficha.
                title: events
                    .iter()
                    .rev()
                    .find(|e| kind(e) == Some("title"))
                    .and_then(|e| e.get("title"))
                    .or_else(|| meta.get("title"))
                    .and_then(Value::as_str)
                    .map_or_else(|| base(folder), str::to_owned),
                created: meta.get("created").and_then(Value::as_u64).unwrap_or(0),
                general: meta.get("general") == Some(&json!(true)),
            };
            {
                let mut s = hub.lock();
                if let Some(sid) = events.iter().rev().find(|e| kind(e) == Some("session")).and_then(|e| e.get("sessionId")).and_then(Value::as_str) {
                    s.sessions.insert(id.clone(), sid.to_owned());
                }
                s.conversations.insert(id.clone(), m);
            }
            // Si Excubia se cerró a medias, las tarjetas de entonces ya no valen: se cierra ese turno.
            if !terminal(events.last()) {
                hub.save(&id, &json!({ "type": "exited", "conversationId": id }));
            }
        }
        (hub, rx)
    }

    /// Convierte lo guardado por versiones anteriores en conversaciones (una sola vez).
    fn migrate(&self, legacy: &Path, projects: &Path) {
        let mut olds: Vec<(PathBuf, String)> = Vec::new();
        if legacy.exists() {
            olds.push((legacy.to_path_buf(), format!("c{:x}", now())));
        }
        for entry in std::fs::read_dir(projects).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            if let Some(stem) = path.file_stem() {
                olds.push((path.clone(), format!("p{}", stem.to_string_lossy())));
            }
        }
        for (path, id) in olds {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            let events: Vec<Value> = text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).collect();
            let folder = events
                .iter()
                .find_map(|e| (kind(e) == Some("project")).then(|| e.get("folder").and_then(Value::as_str)).flatten())
                .or_else(|| events.iter().rev().find(|e| kind(e) == Some("user")).and_then(|e| e.get("folder")).and_then(Value::as_str))
                .map(str::to_owned);
            if let Some(folder) = folder {
                let title = events.iter().find(|e| kind(e) == Some("user")).and_then(|e| e.get("text")).and_then(Value::as_str).map_or_else(|| base(&folder), title_from);
                if let Some(target) = self.file(&id) {
                    if !target.exists() {
                        let mut out = format!("{}\n", json!({ "type": "conversation", "id": id, "folder": folder, "title": title, "created": now() }));
                        for e in events.iter().filter(|e| !is_noise(kind(e))) {
                            let mut e = e.clone();
                            if let Some(o) = e.as_object_mut() {
                                o.remove("_proyecto");
                                o.insert("conversationId".into(), json!(id));
                            }
                            out.push_str(&format!("{e}\n"));
                        }
                        let _ = std::fs::write(&target, out);
                    }
                }
            }
            let _ = std::fs::rename(&path, path.with_extension("jsonl.migrado"));
        }
    }

    fn file(&self, id: &str) -> Option<PathBuf> {
        // Solo ids sencillos: nunca una ruta.
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return None;
        }
        self.dir.as_ref().map(|d| d.join(format!("{id}.jsonl")))
    }

    /// Alfred puso un título que dice de qué trata la conversación («hola» → «Correo de Juan Carlos»). Se guarda
    /// como evento al final del archivo (sin reescribirlo) y las listas lo ven al momento.
    fn retitle(&self, id: &str, title: &str) {
        let t = title_from(title.trim().trim_matches(|c| matches!(c, '«' | '»' | '"' | '*')).trim());
        if t.is_empty() {
            return;
        }
        let folder = {
            let mut s = self.lock();
            let Some(m) = s.conversations.get_mut(id) else { return };
            if m.title == t {
                return;
            }
            m.title.clone_from(&t);
            m.folder.clone()
        };
        self.save(id, &json!({ "type": "title", "title": t }));
        let _ = self.events.send(json!({ "type": "conversation", "id": id, "folder": folder, "title": t }));
    }

    /// Alfred propuso llevar otro tema a su propia conversación y la persona aceptó: se abre en la misma carpeta,
    /// con lo que hay que saber como primer mensaje de Alfred. Al escribir ahí, el motor lo recibe como resumen.
    fn open_from(&self, from: &str, title: &str, intro: &str) -> Option<String> {
        if title.is_empty() {
            return None;
        }
        let (folder, general, origin) = {
            let s = self.lock();
            let m = s.conversations.get(from)?;
            (m.folder.clone(), m.general, m.title.clone())
        };
        let id = self.new_id();
        let meta = Meta { folder: folder.clone(), title: title_from(title), created: now(), general };
        let path = self.file(&id)?;
        let first = json!({ "type": "conversation", "id": id, "folder": folder, "title": meta.title, "created": meta.created, "general": general, "from": from });
        let note = format!("Abrí esta conversación desde «{origin}» para este tema.{}", if intro.is_empty() { String::new() } else { format!("\n\n{intro}") });
        let said = json!({ "type": "text", "text": note, "conversationId": id });
        std::fs::write(path, format!("{first}\n{said}\n")).ok()?;
        self.lock().conversations.insert(id.clone(), meta.clone());
        let _ = self.events.send(json!({ "type": "conversation", "id": id, "folder": folder, "title": meta.title }));
        Some(id)
    }

    fn save(&self, id: &str, event: &Value) {
        let Some(path) = self.file(id) else { return };
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "{event}");
        }
    }

    fn projects_file(&self) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.with_file_name("proyectos.json"))
    }

    fn profile_file(&self) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.with_file_name("perfil.json"))
    }

    fn integrations_file(&self) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.with_file_name("integraciones.json"))
    }

    pub fn set_secrets(&self, f: Secrets) {
        *self.secrets.lock().unwrap_or_else(PoisonError::into_inner) = Some(f);
    }

    pub fn set_secret_check(&self, f: SecretCheck) {
        *self.secret_check.lock().unwrap_or_else(PoisonError::into_inner) = Some(f);
    }

    fn has_secret(&self, id: &str) -> bool {
        let f = self.secret_check.lock().unwrap_or_else(PoisonError::into_inner).clone();
        f.map_or_else(|| self.secret(id).is_some(), |f| f(id))
    }

    /// Renueva a la vez los pases de las integraciones activas: así un turno espera por el más lento, no por la suma.
    pub fn renew_integrations(&self) {
        let on = self.lock().integrations.clone();
        std::thread::scope(|s| {
            for id in &on {
                s.spawn(move || self.secret(id));
            }
        });
    }

    fn secret(&self, id: &str) -> Option<String> {
        let f = self.secrets.lock().unwrap_or_else(PoisonError::into_inner).clone();
        f.and_then(|f| f(id))
    }

    /// El agente pide el pase vigente de una integración (el de Google dura una hora y una tarjeta puede esperar más).
    /// Solo de las activas, y la respuesta solo va al agente. Puede tardar: renueva el pase por internet.
    pub fn answer_integration_key(&self, id: &str) {
        // «supabase_cambios» es la segunda conexión de «supabase»: misma clave.
        let base = id.strip_suffix("_cambios").unwrap_or(id);
        let on: std::collections::BTreeSet<String> = self.lock().integrations.iter().filter(|i| *i == base).cloned().collect();
        let sent = integrations::for_agent(&on, |id| self.secret(id));
        let headers = sent.iter().find(|i| i["id"] == id).map_or(Value::Null, |i| i["headers"].clone());
        let _ = self.inbound.send(json!({ "type": "integration_key", "id": id, "headers": headers }));
    }

    /// El catálogo de integraciones con su estado (activa, con clave, última conexión). Nunca las claves.
    /// Si una integración está activa y tiene su clave.
    pub fn integration_ready(&self, id: &str) -> bool {
        let on = self.lock().integrations.contains(id);
        on && self.secret(id).is_some_and(|k| !k.trim().is_empty())
    }

    pub fn integrations(&self) -> Vec<Value> {
        let (on, status) = {
            let s = self.lock();
            (s.integrations.clone(), s.integration_status.clone())
        };
        integrations::view(&on, |id| self.has_secret(id), &status)
    }

    /// Activa o desactiva una integración del catálogo y lo guarda. Vale desde el turno siguiente.
    pub fn set_integration(&self, id: &str, on: bool) -> bool {
        if !integrations::exists(id) {
            return false;
        }
        let mut s = self.lock();
        if on {
            s.integrations.insert(id.to_owned());
        } else {
            s.integrations.remove(id);
            s.integration_status.remove(id);
        }
        if let Some(path) = self.integrations_file() {
            let _ = std::fs::write(path, serde_json::to_string(&s.integrations).unwrap_or_default());
        }
        true
    }

    /// Olvida cómo fue la última conexión (al cambiar la clave, el estado viejo ya no dice nada).
    pub fn forget_integration_status(&self, id: &str) {
        self.lock().integration_status.remove(id);
    }

    /// Lo que Alfred sabe de la persona. Con `profile`, lo cambia (solo textos, sin vacíos) y lo guarda.
    pub fn profile(&self, profile: Option<&Value>) -> Value {
        let mut s = self.lock();
        if let Some(p) = profile.and_then(Value::as_object) {
            let clean: serde_json::Map<String, Value> = p
                .iter()
                .filter(|(k, _)| PROFILE_FIELDS.contains(&k.as_str()))
                .filter_map(|(k, v)| v.as_str().map(str::trim).filter(|v| !v.is_empty()).map(|v| (k.clone(), json!(v.chars().take(500).collect::<String>()))))
                .collect();
            s.profile = Value::Object(clean);
            if let Some(path) = self.profile_file() {
                let _ = std::fs::write(path, serde_json::to_string_pretty(&s.profile).unwrap_or_default());
            }
        }
        if s.profile.is_object() { s.profile.clone() } else { json!({}) }
    }

    /// La carpeta de las conversaciones sin carpeta (la crea si hace falta).
    fn general_dir(&self) -> Option<String> {
        let dir = self.dir.as_ref()?.with_file_name("sin-carpeta");
        std::fs::create_dir_all(&dir).ok()?;
        Some(dir.to_string_lossy().into_owned())
    }

    /// Pasar una conversación a «Sin carpeta». Sigue en su carpeta de trabajo (para no perder la memoria del
    /// motor), pero se agrupa aparte, no cuenta para ningún proyecto y Alfred ya solo lee y busca en ella.
    pub fn make_general(&self, conversation: &str) -> Result<(), HubError> {
        {
            let mut s = self.lock();
            let m = s.conversations.get_mut(conversation).ok_or(HubError::NoConversation)?;
            m.general = true;
        }
        if let Some(path) = self.file(conversation) {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            if let Some((first, rest)) = text.split_once('\n') {
                if let Ok(mut meta) = serde_json::from_str::<Value>(first) {
                    meta["general"] = json!(true);
                    let _ = std::fs::write(&path, format!("{meta}\n{rest}"));
                }
            }
        }
        let _ = self.events.send(json!({ "type": "conversation", "id": conversation, "general": true }));
        Ok(())
    }

    /// Seguir una conversación «Sin carpeta» en una carpeta: Alfred ya puede trabajar allí. Su motor guarda la sesión por
    /// carpeta, así que en el siguiente mensaje recibe un resumen de lo hablado.
    pub fn continue_in(&self, conversation: &str, folder: &str) -> Result<(), HubError> {
        let folder = folder.trim();
        if folder.is_empty() || !std::path::Path::new(folder).is_dir() {
            return Err(HubError::NoFolder);
        }
        {
            let mut s = self.lock();
            if s.running.contains(conversation) {
                return Err(HubError::Busy);
            }
            let m = s.conversations.get_mut(conversation).ok_or(HubError::NoConversation)?;
            if !m.general {
                return Err(HubError::HasFolder);
            }
            m.general = false;
            m.folder = folder.to_owned();
        }
        if let Some(path) = self.file(conversation) {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            if let Some((first, rest)) = text.split_once('\n') {
                if let Ok(mut meta) = serde_json::from_str::<Value>(first) {
                    meta["general"] = json!(false);
                    meta["folder"] = json!(folder);
                    let _ = std::fs::write(&path, format!("{meta}\n{rest}"));
                }
            }
        }
        self.publish(json!({ "type": "folder_changed", "conversationId": conversation, "folder": folder }));
        let _ = self.events.send(json!({ "type": "conversation", "id": conversation, "folder": folder, "general": false }));
        Ok(())
    }

    fn decided_file(&self) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.with_file_name("decisiones.json"))
    }

    fn save_decided(&self, s: &State) {
        if let Some(path) = self.decided_file() {
            let _ = std::fs::write(path, serde_json::to_string_pretty(&s.decided).unwrap_or_default());
        }
    }

    /// Las decisiones vigentes de una carpeta, de la más antigua a la más reciente.
    pub fn decided(&self, folder: &str) -> Vec<Value> {
        self.lock().decided.get(&key(folder)).cloned().unwrap_or_default()
    }

    fn save_projects(&self, s: &State) {
        if let Some(path) = self.projects_file() {
            let list: Vec<&Value> = s.projects.values().collect();
            let _ = std::fs::write(path, serde_json::to_string_pretty(&list).unwrap_or_default());
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn new_id(&self) -> String {
        format!("c{:x}{:x}", now(), self.seq.fetch_add(1, Ordering::Relaxed))
    }

    /// La conversación guardada (sin su ficha), para quien la abre.
    pub fn history(&self, id: &str) -> Result<Arc<Vec<Value>>, HubError> {
        if !self.lock().conversations.contains_key(id) {
            return Err(HubError::NoConversation);
        }
        let Some(path) = self.file(id) else { return Ok(Arc::default()) };
        // La marca se toma antes de leer: si alguien escribe entre medias, la próxima vez no coincide y se relee.
        let mark = std::fs::metadata(&path).ok().and_then(|m| Some((m.len(), m.modified().ok()?)));
        if let Some((len, at)) = mark {
            if let Some((l, a, events)) = self.read.lock().unwrap_or_else(PoisonError::into_inner).get(id) {
                if (*l, *a) == (len, at) {
                    return Ok(events.clone());
                }
            }
        }
        let text = std::fs::read_to_string(path).unwrap_or_default();
        let mut events: Vec<Value> = text.lines().skip(1).filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|e| !is_noise(kind(e))).collect();
        let over = events.len().saturating_sub(HISTORY_LIMIT);
        events.drain(..over);
        let events = Arc::new(events);
        if let Some((len, at)) = mark {
            self.read.lock().unwrap_or_else(PoisonError::into_inner).insert(id.to_owned(), (len, at, events.clone()));
        }
        Ok(events)
    }

    /// La conversación para quien la abre en pantalla: la guardada y, si el juez la está revisando ahora, ese aviso al final.
    pub fn history_view(&self, id: &str) -> Result<Vec<Value>, HubError> {
        let mut events = self.history(id)?.to_vec();
        events.extend(self.lock().judging.get(id).cloned());
        Ok(events)
    }

    /// Un evento salido del agente (o del propio hub) para todos. Si es de una conversación, se guarda en ella.
    pub fn publish(&self, mut event: Value) {
        let k = kind(&event).map(str::to_owned);
        let cid = event.get("conversationId").and_then(Value::as_str).map(str::to_owned);
        match (k.as_deref(), &cid) {
            (Some("title"), Some(c)) => {
                let t = event.get("title").and_then(Value::as_str).unwrap_or_default().to_owned();
                self.retitle(c, &t);
            }
            (Some("new_conversation"), Some(c)) => {
                let text = |f: &str| event.get(f).and_then(Value::as_str).unwrap_or_default().trim().to_owned();
                if let Some(id) = self.open_from(c, &text("titulo"), &text("mensaje")) {
                    event["id"] = json!(id);
                }
            }
            _ => {}
        }
        if let (Some("done"), Some(c)) = (k.as_deref(), &cid) {
            // Cuándo acabó y lo que costó este turno (el motor solo da el acumulado de la sesión).
            event["at"] = json!(now());
            if event.get("costUsd").and_then(Value::as_f64).is_some() {
                let mut history = self.history(c).unwrap_or_default().to_vec();
                history.push(event.clone());
                if let Some((_, turn)) = turn_costs(&history).last() {
                    event["turnUsd"] = json!((turn * 1e6).round() / 1e6);
                }
            }
        }
        // Lo grave que ve el juez vuelve solo a Alfred; tras dos rondas, o si la persona ya le pidió otra cosa, no.
        let fix = match (k.as_deref(), &cid) {
            (Some("verdict"), Some(c)) => event["veredicto"] == "mal" && event["error"] != true && self.judge() == "auto" && {
                let known = { let s = self.lock(); s.conversations.contains_key(c) && !s.running.contains(c) };
                known && fix_rounds(&self.history(c).unwrap_or_default()) < FIX_ROUNDS
            },
            _ => false,
        };
        if fix {
            event["arregla"] = json!(true);
        }
        let mut expired = Vec::new();
        let mut lost = false;
        {
            let mut s = self.lock();
            match k.as_deref() {
                Some("integrations") => {
                    if let Some(map) = event.get("estados").and_then(Value::as_object) {
                        for (id, st) in map {
                            if let Some(st) = st.as_str() {
                                s.integration_status.insert(id.clone(), st.to_owned());
                            }
                        }
                    }
                }
                Some("approval_request") => {
                    if let Some(id) = event.get("id").and_then(Value::as_str) {
                        s.pending.insert(id.to_owned(), cid.clone());
                    }
                }
                Some("session") => {
                    if let (Some(c), Some(id)) = (&cid, event.get("sessionId").and_then(Value::as_str)) {
                        s.sessions.insert(c.clone(), id.to_owned());
                        event["engine"] = json!(s.turn_engine.get(c).cloned().or_else(|| s.engine.clone()).unwrap_or_else(|| "claude".to_owned()));
                    }
                }
                Some("engine_error") if lost_session(&event) => {
                    if let Some(c) = &cid {
                        s.sessions.remove(c);
                        lost = true;
                    }
                }
                Some("grants") => s.grants = Some(event.clone()),
                Some("verdict_pending") => {
                    if let Some(c) = &cid {
                        s.judging.insert(c.clone(), event.clone());
                    }
                }
                Some("verdict") => {
                    if let Some(c) = &cid {
                        s.judging.remove(c);
                    }
                }
                Some("task") => {
                    let folder = cid.as_ref().and_then(|c| s.conversations.get(c)).map(|m| key(&m.folder));
                    let titulo = event.get("titulo").and_then(Value::as_str).map(str::trim).unwrap_or_default().to_owned();
                    let raw = event.get("estado").and_then(Value::as_str).unwrap_or_default();
                    let estado = Some(raw).filter(|e| TASK_STATES.contains(e)).unwrap_or("pendiente");
                    // «antes»: el título que tenía (renombrar sin dejar la vieja). «quitar»: ya no forma parte del plan.
                    let before = event.get("antes").and_then(Value::as_str).map(str::trim).filter(|b| !b.is_empty()).map(str::to_owned);
                    if let Some(p) = folder.and_then(|f| s.projects.get_mut(&f)).filter(|_| !titulo.is_empty()) {
                        let tasks = p["tasks"].as_array_mut().expect("tasks es una lista");
                        let same = |t: &Value, name: &str| t["titulo"].as_str().is_some_and(|x| x.eq_ignore_ascii_case(name));
                        if raw == "quitar" {
                            tasks.retain(|t| !same(t, &titulo));
                        } else {
                            let entry = json!({ "titulo": titulo, "estado": estado, "conversationId": cid, "updated": now() });
                            let at = tasks.iter().position(|t| same(t, &titulo)).or_else(|| before.as_deref().and_then(|b| tasks.iter().position(|t| same(t, b))));
                            match at {
                                Some(i) => tasks[i] = entry,
                                None => tasks.push(entry),
                            }
                            if let Some(b) = before.as_deref().filter(|b| !b.eq_ignore_ascii_case(&titulo)) {
                                tasks.retain(|t| !same(t, b));
                            }
                        }
                        self.save_projects(&s);
                    }
                }
                _ => {}
            }
            if matches!(k.as_deref(), Some("done") | Some("exited")) {
                if let Some(c) = &cid {
                    s.running.remove(c);
                    // El turno acabó: una tarjeta que nadie respondió ya no detiene nada (el motor siguió sin ella).
                    expired = s.pending.iter().filter(|(_, owner)| owner.as_deref() == Some(c.as_str())).map(|(id, _)| id.clone()).collect();
                    for id in &expired {
                        s.pending.remove(id);
                    }
                } else {
                    // El agente se cerró: ningún turno sigue abierto ni ninguna tarjeta vale.
                    s.running.clear();
                    s.pending.clear();
                    s.judging.clear();
                }
            }
        }
        if let Some(c) = &cid {
            if !is_noise(k.as_deref()) {
                self.save(c, &event);
            }
        }
        let _ = self.events.send(event);
        if let (true, Some(c)) = (fix, &cid) {
            // Si justo ahora empezó otro turno, el agente ya lleva la nota del juez delante de ese mensaje.
            let _ = self.prompt_shown(FIX_TEXT, Some("Lo grave que encontró el juez vuelve a Alfred para que lo corrija."), Some(c), None, "juez");
        }
        if let (Some("done"), Some(c)) = (k.as_deref(), &cid) {
            // Respuestas dadas mientras Alfred trabajaba: le llegan al terminar si no queda nada por contestar.
            self.send_when_complete(c, "excubia");
        }
        for id in expired {
            self.publish(json!({ "type": "approval_answered", "id": id, "allow": false, "origin": "caducada", "conversationId": cid }));
        }        if let (Some("done"), Some(c)) = (k.as_deref(), &cid) {
            for id in stale_decisions(&self.history(c).unwrap_or_default()) {
                self.publish(json!({ "type": "decision_answered", "id": id, "descartada": true, "origin": "superada", "conversationId": c }));
            }
        }
        if lost {
            // Marca en el historial: el próximo mensaje va sin sesión y con un resumen de lo hablado.
            self.publish(json!({ "type": "session_lost", "conversationId": cid }));
        }
    }

    /// Lo que todo dispositivo necesita al conectarse (las carpetas concedidas) y el canal en directo. Cada
    /// dispositivo pide aparte la conversación que abre.
    pub fn subscribe(&self) -> (Vec<Value>, broadcast::Receiver<Value>) {
        let s = self.lock();
        let rx = self.events.subscribe();
        (s.grants.iter().cloned().collect(), rx)
    }

    /// Modelo para los próximos mensajes (`sonnet`, `opus`, o uno de otro motor); sin él, el predeterminado.
    pub fn set_model(&self, model: Option<&str>) {
        self.lock().model = model.filter(|m| !m.is_empty()).map(str::to_owned);
    }

    pub fn model(&self) -> Option<String> {
        self.lock().model.clone()
    }

    /// Modo de permisos para los próximos mensajes: `importante` (pregunta solo lo importante) o `libre`.
    pub fn set_mode(&self, mode: Option<&str>) {
        self.lock().mode = mode.filter(|m| *m == "libre" || *m == "importante").map(str::to_owned);
    }

    pub fn mode(&self) -> String {
        self.lock().mode.clone().unwrap_or_else(|| "importante".to_owned())
    }

    /// El juez para los próximos turnos: `auto` (revisa y Alfred corrige lo grave), `avisar` (solo revisa) o `no`.
    pub fn set_judge(&self, judge: Option<&str>) {
        self.lock().judge = judge.filter(|j| matches!(*j, "auto" | "avisar" | "no")).map(str::to_owned);
    }

    pub fn judge(&self) -> String {
        self.lock().judge.clone().unwrap_or_else(|| "auto".to_owned())
    }

    /// Motor de las conversaciones nuevas: `claude`, `opencode`, `antigravity` o `chatgpt`.
    pub fn set_engine(&self, engine: Option<&str>) {
        self.lock().engine = engine.filter(known_engine).map(str::to_owned);
    }

    pub fn engine(&self) -> String {
        self.lock().engine.clone().unwrap_or_else(|| "claude".to_owned())
    }

    /// Motor y modelo con los que sigue una conversación; sin elección propia, los de las nuevas.
    fn choice_of(&self, conversation: &str) -> Choice {
        if let Some(c) = self.lock().chosen.get(conversation).cloned() {
            return c;
        }
        let saved = saved_choice(&self.history(conversation).unwrap_or_default());
        let (engine, model) = (self.engine(), self.model());
        match saved {
            // El modelo de las nuevas solo le vale si es del mismo motor.
            Some(c) => Choice { model: c.model.or_else(|| model.filter(|_| c.engine == engine)), engine: c.engine },
            None => Choice { engine, model },
        }
    }

    pub fn engine_of(&self, conversation: &str) -> String {
        self.choice_of(conversation).engine
    }

    pub fn model_of(&self, conversation: &str) -> Option<String> {
        self.choice_of(conversation).model
    }

    /// Cambia el motor de una sola conversación, desde su próximo mensaje. El modelo era del anterior: se olvida.
    pub fn set_engine_of(&self, conversation: &str, engine: &str) {
        let now = self.choice_of(conversation);
        if known_engine(&engine) && now.engine != engine {
            self.lock().chosen.insert(conversation.to_owned(), Choice { engine: engine.to_owned(), model: None });
        }
    }

    pub fn set_model_of(&self, conversation: &str, model: &str) {
        let mut c = self.choice_of(conversation);
        c.model = Some(model.to_owned()).filter(|m| !m.is_empty());
        self.lock().chosen.insert(conversation.to_owned(), c);
    }

    /// Las carpetas concedidas (según la última lista que mandó el agente).
    pub fn granted_folders(&self) -> Vec<String> {
        self.lock()
            .grants
            .as_ref()
            .and_then(|g| g.get("grants"))
            .and_then(Value::as_array)
            .map(|l| l.iter().filter_map(|g| g.get("folder").and_then(Value::as_str).map(str::to_owned)).collect())
            .unwrap_or_default()
    }

    /// Si una carpeta está entre las concedidas.
    pub fn is_granted(&self, folder: &str) -> bool {
        self.granted_folders().iter().any(|f| key(f) == key(folder))
    }

    /// La copia separada de una conversación: (carpeta de la copia, donde trabaja Alfred dentro de ella).
    pub fn conversation_copy(&self, id: &str) -> Option<(String, String)> {
        let c = active_copy(&self.history(id).ok()?)?;
        Some((str_of(&c, "path"), str_of(&c, "cwd")))
    }

    /// La carpeta de trabajo de una conversación.
    pub fn conversation_folder(&self, id: &str) -> Option<String> {
        self.lock().conversations.get(id).map(|m| m.folder.clone())
    }

    /// Pedir algo al agente: en una conversación que ya existe, o en una nueva dentro de `folder`.
    /// Devuelve el id de la conversación. Varias conversaciones pueden trabajar a la vez.
    pub fn prompt(&self, text: &str, conversation: Option<&str>, folder: Option<&str>, origin: &str) -> Result<String, HubError> {
        self.prompt_shown(text, None, conversation, folder, origin)
    }

    /// Como `prompt`, pero en la conversación se ve `shown` (corto, con las palabras de la persona) en vez de
    /// las instrucciones completas que recibe Alfred.
    fn prompt_shown(&self, text: &str, shown: Option<&str>, conversation: Option<&str>, folder: Option<&str>, origin: &str) -> Result<String, HubError> {
        let (id, folder) = match conversation {
            Some(id) => {
                let mut s = self.lock();
                let folder = s.conversations.get(id).ok_or(HubError::NoConversation)?.folder.clone();
                // Comprobar y marcar a la vez: dos envíos simultáneos no arrancan dos turnos.
                if !s.running.insert(id.to_owned()) {
                    return Err(HubError::Busy);
                }
                (id.to_owned(), folder)
            }
            None => {
                // Sin carpeta: una conversación general, que trabaja en una carpeta propia de Excubia.
                let chosen = folder.filter(|f| !f.trim().is_empty()).map(str::to_owned);
                let general = chosen.is_none();
                let folder = match chosen {
                    Some(f) => f,
                    None => self.general_dir().ok_or(HubError::NoFolder)?,
                };
                let id = self.new_id();
                let meta = Meta { folder: folder.clone(), title: title_from(text), created: now(), general };
                if let Some(path) = self.file(&id) {
                    let _ = std::fs::write(path, format!("{}\n", json!({ "type": "conversation", "id": id, "folder": meta.folder, "title": meta.title, "created": meta.created, "general": general })));
                }
                self.lock().conversations.insert(id.clone(), meta.clone());
                let _ = self.events.send(json!({ "type": "conversation", "id": id, "folder": folder, "title": meta.title }));
                (id, folder)
            }
        };
        // Lo escrito mientras trabajaba y las respuestas a decisiones que aún no le llegaron viajan delante. Se
        // leen con el turno ya marcado (antes, otro turno podía llevárselas y llegarían dos veces); lo que entre
        // en cola desde ahora espera al siguiente turno (`carried` dice cuántos llevó este).
        let history = self.history(&id).unwrap_or_default();
        let queued = queued_messages(&history);
        let answers = unsent_answers(&history);
        let text = &with_answers(&answers, &with_queued(&queued, text));
        let shown_text = shown.map(|s| with_queued(&queued, s));
        let shown = shown_text.as_deref();
        let general = self.lock().conversations.get(&id).is_some_and(|m| m.general);
        // Si otra conversación ya trabaja en esta carpeta, esta trabaja en su propia copia (si es git).
        let copy = if general { None } else { self.copy_for(&id, &folder) };
        let past = self.history(&id).unwrap_or_default();
        let Choice { engine, model } = self.choice_of(&id);
        let moved = moved_since_session(&past, &engine);
        // Lo que recibe Alfred: con un resumen de lo hablado si su sesión quedó en otra carpeta.
        // Abierta desde otra conversación y todavía sin sesión: el motor recibe lo que Alfred dejó escrito al abrirla.
        let carried = !past.iter().any(|e| e.get("sessionId").is_some()) && past.iter().any(|e| kind(e) == Some("text"));
        let mut for_alfred = text.to_owned();
        if moved || carried {
            let before = recap(&past); // el mensaje de ahora aún no está en el historial
            if !before.is_empty() {
                let why = if moved { "Seguimos esta conversación en otra carpeta de trabajo; esto es lo último que hablamos." } else { "Esta conversación se abrió desde otra para este tema; esto es lo que dejaste escrito al abrirla." };
                for_alfred = format!("({why})\n\n{before}\n\n---\n\n{text}");
            }
        }
        let (session_id, mode, project, decided, profile) = {
            let mut s = self.lock();
            s.running.insert(id.clone());
            s.chosen.insert(id.clone(), Choice { engine: engine.clone(), model: model.clone() });
            s.turn_engine.insert(id.clone(), engine.clone());
            (s.sessions.get(&id).cloned(), s.mode.clone(), s.projects.get(&key(&folder)).cloned(), s.decided.get(&key(&folder)).cloned().unwrap_or_default(), s.profile.clone())
        };
        let mut msg_profile = None;
        if profile.as_object().is_some_and(|p| !p.is_empty()) {
            msg_profile = Some(profile);
        }
        self.publish(json!({ "type": "user", "text": shown.unwrap_or(text), "carried": queued.len(), "answersCarried": answers.len(), "origin": origin, "folder": folder, "conversationId": id, "engine": engine, "model": model }));
        let mut msg = json!({ "type": "prompt", "text": for_alfred, "folder": folder, "conversationId": id });
        if let Some(sid) = session_id.filter(|_| !moved) {
            msg["sessionId"] = json!(sid);
            // Opencode y ChatGPT pueden no recuperar su sesión tras reiniciarse: por si acaso, lo último hablado.
            if engine != "claude" {
                let before = recap(&past);
                if !before.is_empty() {
                    msg["recap"] = json!(before);
                }
            }
        }
        // El modelo solo viaja si es de ese motor: uno de Opencode («nvidia/…») no sirve a ChatGPT ni a Claude.
        if let Some(m) = model.filter(|m| model_fits(&engine, m)) {
            msg["model"] = json!(m);
        }
        if let Some(m) = mode {
            msg["mode"] = json!(m);
        }
        msg["engine"] = json!(engine);
        msg["judge"] = json!(self.judge());
        if origin == "juez" {
            msg["round"] = json!(fix_rounds(&history) + 1);
        }
        // Para que Alfred sepa si el título dice de qué trata (y lo cambie con una línea TÍTULO si no).
        if let Some(t) = self.lock().conversations.get(&id).map(|m| m.title.clone()) {
            // Puesto por Excubia con el primer mensaje (nadie lo ha cambiado todavía): Alfred debe ponerle uno de verdad.
            let first = past.iter().find(|e| kind(e) == Some("user")).and_then(|e| e.get("text")).and_then(Value::as_str).unwrap_or(text);
            if t == title_from(first) {
                msg["titleAuto"] = json!(true);
            }
            msg["title"] = json!(t);
        }
        if general {
            msg["general"] = json!(true);
            // Sin carpeta, Alfred no sabe dónde trabaja la persona: le decimos las carpetas que Excubia ya conoce.
            let known = self.known_folders();
            if !known.is_empty() {
                msg["known"] = json!(known);
            }
        }
        if let Some(c) = &copy {
            msg["folder"] = c["cwd"].clone();
            msg["copy"] = json!({ "root": folder, "branch": c["branch"] });
        }
        if let Some(p) = project {
            // Alfred trabaja sabiendo el objetivo (con las palabras de la persona) y el tablero.
            msg["project"] = json!({ "goal": p["goal"], "tasks": p["tasks"], "plan": p["plan"] == true });
        }
        if let Some(p) = msg_profile {
            msg["profile"] = p;
        }
        if !decided.is_empty() {
            // Las vigentes, en cada turno: Alfred nunca trabaja con decisiones viejas. Las 40 últimas bastan.
            let recent = &decided[decided.len().saturating_sub(40)..];
            msg["decisions"] = json!(recent.iter().map(|d| json!({ "pregunta": d["pregunta"], "respuesta": d["respuesta"], "fecha": d["fecha"] })).collect::<Vec<_>>());
        }
        let on = self.lock().integrations.clone();
        self.renew_integrations();
        let connected = integrations::for_agent(&on, |id| self.secret(id));
        if !connected.is_empty() {
            // Las integraciones activas, con su clave: solo viajan al agente (no se guardan ni se publican).
            msg["integrations"] = json!(connected);
        }
        if self.inbound.send(msg).is_err() {
            // Sin agente no hay turno: la conversación no se queda «trabajando» para siempre.
            self.lock().running.remove(&id);
            return Err(HubError::AgentGone);
        }
        Ok(id)
    }

    /// Parar una conversación (o todas, sin id).
    pub fn stop(&self, conversation: Option<&str>) -> Result<(), HubError> {
        let mut msg = json!({ "type": "stop" });
        if let Some(id) = conversation {
            msg["conversationId"] = json!(id);
        }
        self.send_raw(msg)
    }

    /// Responder una tarjeta. Solo vale la primera respuesta.
    pub fn answer(&self, id: &str, allow: bool, always: bool, origin: &str) -> Result<(), HubError> {
        self.answer_edited(id, allow, always, None, origin)
    }

    /// Igual, con lo que la persona corrigió en la tarjeta (un correo: cuenta, destinatarios, texto, hora).
    pub fn answer_edited(&self, id: &str, allow: bool, always: bool, edit: Option<Value>, origin: &str) -> Result<(), HubError> {
        let edit = edit.filter(|e| allow && e.is_object());
        if self.lock().pending.remove(id).is_none() {
            return Err(HubError::NotPending);
        }
        let mut msg = json!({ "type": "approval", "id": id, "allow": allow, "always": always });
        if let Some(e) = &edit {
            msg["edit"] = e.clone();
        }
        self.inbound
            .send(msg)
            .map_err(|_| HubError::AgentGone)?;
        // Se anota en la conversación de la tarjeta (los móviles y el PC la quitan de la vista).
        let mut e = json!({ "type": "approval_answered", "id": id, "allow": allow, "origin": origin });
        if let Some(edit) = edit {
            e["edit"] = edit;
        }
        if let Some(c) = self.conversation_of_card(id) {
            e["conversationId"] = json!(c);
        }
        self.publish(e);
        Ok(())
    }

    /// En qué conversación está una tarjeta (la busca en las que trabajan ahora).
    fn conversation_of_card(&self, card: &str) -> Option<String> {
        let running: Vec<String> = self.lock().running.iter().cloned().collect();
        running.into_iter().find(|c| self.history(c).is_ok_and(|h| h.iter().any(|e| kind(e) == Some("approval_request") && e.get("id").and_then(Value::as_str) == Some(card))))
    }

    /// Responder una decisión pendiente: queda anotada en la conversación y en las decisiones vigentes de la
    /// carpeta. Alfred recibe todas las respuestas juntas cuando ya no queda ninguna por contestar (o con
    /// «Enviar ya», o delante del siguiente mensaje). Devuelve si se le mandaron ya.
    pub fn decide(&self, conversation: &str, id: &str, answer: &str, origin: &str) -> Result<bool, HubError> {
        let question = pending_decisions(&self.history(conversation)?)
            .into_iter()
            .find(|d| d.get("id").and_then(Value::as_str) == Some(id))
            .and_then(|d| d.get("pregunta").and_then(Value::as_str).map(str::to_owned))
            .ok_or(HubError::NotPending)?;
        let folder = self.conversation_folder(conversation).ok_or(HubError::NoConversation)?;
        self.publish(json!({ "type": "decision_answered", "id": id, "pregunta": question, "respuesta": answer, "origin": origin, "conversationId": conversation }));
        {
            let mut s = self.lock();
            let today = date(now().saturating_add_signed(s.utc_offset));
            let list = s.decided.entry(key(&folder)).or_default();
            // La misma pregunta otra vez: vale la última respuesta.
            list.retain(|d| d["pregunta"].as_str() != Some(question.as_str()));
            list.push(json!({ "pregunta": question, "respuesta": answer, "fecha": today, "conversationId": conversation }));
            self.save_decided(&s);
        }
        Ok(self.send_when_complete(conversation, origin))
    }

    /// La diferencia de la hora local con UTC (segundos), para que «hoy» y las fechas sean las tuyas.
    pub fn set_utc_offset(&self, secs: i64) {
        self.lock().utc_offset = secs.clamp(-14 * 3600, 14 * 3600);
    }

    /// Lo que gastan los motores: el último turno y el total de `conversation`, hoy, este mes y las últimas
    /// ejecuciones de todas las conversaciones. Con suscripción es el precio de API equivalente (cupo), no un cobro.
    pub fn costs(&self, conversation: Option<&str>) -> Value {
        let (metas, offset) = {
            let s = self.lock();
            (s.conversations.clone(), s.utc_offset)
        };
        let local = |t: u64| t.saturating_add_signed(offset);
        let today = date(local(now()));
        let month = &today[..7];
        let (mut day_total, mut month_total) = (0.0, 0.0);
        let mut recent: Vec<Value> = Vec::new();
        let (mut turn, mut total) = (None, 0.0);
        for (id, m) in &metas {
            let costs = turn_costs(&self.history(id).unwrap_or_default());
            for (at, usd) in &costs {
                if let Some(at) = at {
                    let d = date(local(*at));
                    if d == today {
                        day_total += usd;
                    }
                    if d.starts_with(month) {
                        month_total += usd;
                    }
                    recent.push(json!({ "conversationId": id, "title": m.title, "at": at, "usd": usd }));
                }
            }
            if Some(id.as_str()) == conversation {
                turn = costs.last().map(|(_, usd)| *usd);
                total = costs.iter().map(|(_, usd)| usd).sum();
            }
        }
        recent.sort_by(|a, b| b["at"].as_u64().cmp(&a["at"].as_u64()));
        recent.truncate(8);
        json!({ "turn": turn, "conversation": total, "today": day_total, "month": month_total, "recent": recent })
    }

    /// Mandar ya a Alfred las respuestas guardadas, aunque queden decisiones sin contestar.
    pub fn send_answers(&self, conversation: &str, origin: &str) -> Result<String, HubError> {
        if unsent_answers(&self.history(conversation)?).is_empty() {
            return Err(HubError::NotPending);
        }
        self.prompt("", Some(conversation), None, origin)
    }

    /// Si ya no queda ninguna decisión por contestar y Alfred está libre, le llegan las respuestas juntas.
    fn send_when_complete(&self, conversation: &str, origin: &str) -> bool {
        let Ok(history) = self.history(conversation) else { return false };
        let nothing = unsent_answers(&history).is_empty() && queued_messages(&history).is_empty();
        if !pending_decisions(&history).is_empty() || nothing || self.lock().running.contains(conversation) {
            return false;
        }
        self.prompt("", Some(conversation), None, origin).is_ok()
    }

    /// Escribir a Alfred desde una persona: si esa conversación está trabajando, el mensaje espera en cola y le
    /// llega al terminar el turno (junto con lo demás que escribas mientras tanto), en vez de «ocupado».
    pub fn send(&self, text: &str, conversation: Option<&str>, folder: Option<&str>, origin: &str) -> Result<String, HubError> {
        let Some(c) = conversation else { return self.prompt(text, None, folder, origin) };
        match self.prompt(text, Some(c), None, origin) {
            Err(HubError::Busy) => {
                self.publish(json!({ "type": "queued", "text": text, "origin": origin, "conversationId": c }));
                // Si el turno terminó justo ahora, ya nadie vaciaría la cola: mandarla aquí.
                self.send_when_complete(c, origin);
                Ok(c.to_owned())
            }
            other => other,
        }
    }

    /// La copia separada de la conversación: la que ya tiene, o una nueva si otra conversación trabaja ahora
    /// mismo en la misma carpeta (no en una copia suya). Sin git, ninguna: se trabaja como siempre.
    fn copy_for(&self, id: &str, folder: &str) -> Option<Value> {
        if let Some(c) = active_copy(&self.history(id).unwrap_or_default()) {
            return Some(c);
        }
        let (others, title) = {
            let s = self.lock();
            let others: Vec<String> = s.running.iter().filter(|c| c.as_str() != id && s.conversations.get(c.as_str()).is_some_and(|m| key(&m.folder) == key(folder))).cloned().collect();
            (others, s.conversations.get(id).map(|m| m.title.clone()).unwrap_or_default())
        };
        if !others.iter().any(|c| active_copy(&self.history(c).unwrap_or_default()).is_none()) {
            return None;
        }
        let dest = self.dir.as_ref()?.with_file_name("copias").join(id);
        let name = slug(&title);
        let branch = if name.is_empty() { format!("excubia/{id}") } else { format!("excubia/{name}-{id}") };
        let c = worktree::create(Path::new(folder), &dest, &branch).ok()?;
        let event = json!({
            "type": "worktree", "conversationId": id, "branch": c.branch,
            "path": c.path.to_string_lossy(), "cwd": c.cwd.to_string_lossy(), "root": c.root.to_string_lossy(),
        });
        self.publish(event.clone());
        Some(event)
    }

    /// Traer a la carpeta de la persona lo que Alfred hizo en su copia. `Ok(true)`: traído y copia quitada.
    /// `Ok(false)`: chocaba con cambios de la carpeta; no se tocó nada y Alfred los resuelve en su copia.
    pub fn bring_copy(&self, conversation: &str, origin: &str) -> Result<bool, HubError> {
        let (title, folder, busy_folder) = {
            let s = self.lock();
            let m = s.conversations.get(conversation).ok_or(HubError::NoConversation)?;
            if s.running.contains(conversation) {
                return Err(HubError::Busy);
            }
            let others: Vec<String> = s.running.iter().filter(|c| s.conversations.get(c.as_str()).is_some_and(|o| key(&o.folder) == key(&m.folder))).cloned().collect();
            (m.title.clone(), m.folder.clone(), others)
        };
        let c = active_copy(&self.history(conversation)?).ok_or(HubError::NotPending)?;
        // Traer mientras otra conversación cambia esa misma carpeta le movería los archivos bajo los pies.
        if busy_folder.iter().any(|o| active_copy(&self.history(o).unwrap_or_default()).is_none()) {
            return Err(HubError::Copy("Otra conversación está trabajando ahora en tu carpeta. Trae los cambios cuando termine.".to_owned()));
        }
        let (path, root, branch) = (str_of(&c, "path"), str_of(&c, "root"), str_of(&c, "branch"));
        worktree::save(Path::new(&path), &format!("Excubia: {title}")).map_err(HubError::Copy)?;
        match worktree::merge(Path::new(&root), &branch, &format!("Traer «{title}» (Excubia)")) {
            Ok(()) => {
                let _ = worktree::remove(Path::new(&root), Path::new(&path), &branch, true);
                self.publish(json!({ "type": "worktree_done", "merged": true, "origin": origin, "conversationId": conversation }));
                Ok(true)
            }
            Err(worktree::MergeError::Conflict) => {
                let base = worktree::current_branch(Path::new(&root)).unwrap_or_else(|| "la rama actual".to_owned());
                let ask = format!("Quiero traer tus cambios a mi carpeta ({folder}), pero chocan con cambios hechos allí en la rama «{base}». En tu copia, haz `git merge {base}`, resuelve los choques conservando lo de las dos partes, comprueba que todo funciona y deja el resultado en un commit. No hagas push.");
                self.prompt_shown(&ask, Some("Traer los cambios: chocan con los de tu carpeta. Que Alfred los resuelva en su copia y vuelvo a intentarlo."), Some(conversation), None, origin)?;
                Ok(false)
            }
            Err(worktree::MergeError::Other(e)) if e.contains("overwritten") || e.contains("sobrescrit") => Err(HubError::Copy(
                "Tu carpeta tiene cambios sin guardar en los mismos archivos. Guárdalos en un commit (o deja que termine la otra conversación) y vuelve a intentarlo.".to_owned(),
            )),
            Err(worktree::MergeError::Other(e)) => Err(HubError::Copy(format!("git no pudo traer los cambios: {e}"))),
        }
    }

    /// Retirar lo que espera en cola sin mandárselo a Alfred.
    pub fn clear_queue(&self, conversation: &str, origin: &str) -> Result<(), HubError> {
        if queued_messages(&self.history(conversation)?).is_empty() {
            return Err(HubError::NotPending);
        }
        self.publish(json!({ "type": "queue_cleared", "origin": origin, "conversationId": conversation }));
        Ok(())
    }

    /// Quitar una decisión que sobra (ya decidida o que no procede) sin mandarle nada a Alfred.
    pub fn dismiss(&self, conversation: &str, id: &str, origin: &str) -> Result<(), HubError> {
        if !pending_decisions(&self.history(conversation)?).iter().any(|d| d.get("id").and_then(Value::as_str) == Some(id)) {
            return Err(HubError::NotPending);
        }
        self.publish(json!({ "type": "decision_answered", "id": id, "descartada": true, "origin": origin, "conversationId": conversation }));
        self.send_when_complete(conversation, origin);
        Ok(())
    }

    /// Quién convierte voz en texto (lo pone la app de escritorio, que tiene el dictado instalado).
    pub fn set_transcriber(&self, t: Transcriber) {
        *self.transcriber.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(t);
    }

    /// Transcribe un WAV con el dictado del PC (para el celular).
    pub fn transcribe(&self, wav: &[u8]) -> Result<String, String> {
        let t = self.transcriber.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
        t.ok_or_else(|| "El dictado no está disponible en el PC.".to_owned())?(wav)
    }

    /// Guarda un adjunto (de cualquier dispositivo) en `adjuntos/`, junto a las conversaciones.
    pub fn save_attachment(&self, name: &str, bytes: &[u8]) -> Result<std::path::PathBuf, String> {
        let root = self.dir.as_ref().map(|d| d.with_file_name("adjuntos")).unwrap_or_else(|| std::env::temp_dir().join("excubia-adjuntos"));
        crate::attachments::save(&root, name, bytes)
    }

    /// Una foto que Alfred enseñó: sus bytes y su tipo. Solo nombres puestos por el agente (hash y extensión), nunca una ruta.
    pub fn photo(&self, name: &str) -> Option<(Vec<u8>, &'static str)> {
        let (hash, ext) = name.split_once('.')?;
        if hash.len() != 32 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let mime = match ext {
            "jpg" => "image/jpeg",
            "png" => "image/png",
            "webp" => "image/webp",
            "gif" => "image/gif",
            _ => return None,
        };
        std::fs::read(self.dir.as_ref()?.with_file_name("imagenes").join(name)).ok().map(|b| (b, mime))
    }

    /// Todas las conversaciones, la más reciente primero, con lo que espera a la persona.
    pub fn conversations(&self) -> Vec<Value> {
        let (metas, running, cards) = {
            let s = self.lock();
            (s.conversations.clone(), s.running.clone(), s.pending.clone())
        };
        let mut out: Vec<Value> = metas
            .into_iter()
            .map(|(id, m)| {
                let history = self.history(&id).unwrap_or_default();
                let decisions = pending_decisions(&history);
                let ready = unsent_answers(&history).len();
                // Tarjetas de permiso que esperan en esta conversación (Alfred está parado hasta que respondas).
                let approvals = history.iter().filter(|e| kind(e) == Some("approval_request") && e.get("id").and_then(Value::as_str).is_some_and(|id| cards.contains_key(id))).count();
                let last = history.iter().rev().find(|e| kind(e) == Some("text")).and_then(|e| e.get("text")).and_then(Value::as_str).map(preview);
                let updated = self
                    .file(&id)
                    .and_then(|p| std::fs::metadata(p).ok())
                    .and_then(|md| md.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(m.created, |d| d.as_secs());
                json!({
                    "id": id,
                    "title": m.title,
                    "folder": m.folder,
                    "project": if m.general { "Sin carpeta".to_owned() } else { base(&m.folder) },
                    "general": m.general,
                    "running": running.contains(&id),
                    "pending": decisions.len(),
                    "approvals": approvals,
                    "decisions": decisions,
                    "ready": ready,
                    "last": last,
                    "updated": updated,
                })
            })
            .collect();
        out.sort_by(|a, b| b["updated"].as_u64().cmp(&a["updated"].as_u64()).then_with(|| b["id"].as_str().cmp(&a["id"].as_str())));
        out
    }

    /// Convertir la conversación en proyecto: su carpeta pasa a tener objetivo (con las palabras de la
    /// persona; si no da otras, su primer mensaje) y tablero. Alfred propone el tablero en esa conversación.
    pub fn make_project(&self, conversation: &str, goal: Option<&str>, origin: &str) -> Result<String, HubError> {
        let folder = self.conversation_folder(conversation).ok_or(HubError::NoConversation)?;
        if self.lock().conversations.get(conversation).is_some_and(|m| m.general) {
            // Una conversación sin carpeta no tiene dónde llevar un proyecto.
            return Err(HubError::NoFolder);
        }
        let first = self.history(conversation)?.iter().find(|e| kind(e) == Some("user")).and_then(|e| e.get("text")).and_then(Value::as_str).map(str::to_owned);
        let goal = goal.map(str::trim).filter(|g| !g.is_empty()).map(str::to_owned).or(first).unwrap_or_default();
        if self.lock().running.contains(conversation) {
            return Err(HubError::Busy);
        }
        {
            let mut s = self.lock();
            let p = s.projects.entry(key(&folder)).or_insert_with(|| json!({ "folder": folder, "goal": "", "created": now(), "tasks": [] }));
            p["goal"] = json!(goal);
            // Empieza en modo plan: Alfred lee y pregunta, y no cambia nada hasta que apruebes el plan.
            p["plan"] = json!(true);
            self.save_projects(&s);
        }
        let _ = self.events.send(json!({ "type": "project", "folder": folder, "goal": goal }));
        self.prompt_shown(
            &format!("Convertí esto en un proyecto. El objetivo, con mis palabras: «{goal}». Empezamos en modo plan: propón el tablero con las tareas para llegar a él (líneas TAREA, todas «pendiente» salvo lo que ya esté hecho) y pregunta juntas, con líneas DECISIÓN, las cosas que haya que definir antes de empezar. Dime en dos o tres frases cómo lo ves."),
            Some(&format!("Convertí esto en un proyecto. Objetivo: «{goal}»")),
            Some(conversation),
            None,
            origin,
        )
    }

    /// Aprobar el plan de un proyecto: sale del modo plan y, si se indica la conversación, Alfred empieza allí.
    pub fn approve_plan(&self, folder: &str, conversation: Option<&str>, origin: &str) -> Result<(), HubError> {
        if let Some(c) = conversation {
            if self.lock().running.contains(c) {
                return Err(HubError::Busy);
            }
        }
        {
            let mut s = self.lock();
            let p = s.projects.get_mut(&key(folder)).ok_or(HubError::NoProject)?;
            p["plan"] = json!(false);
            self.save_projects(&s);
        }
        let _ = self.events.send(json!({ "type": "project", "folder": folder, "plan": false }));
        if let Some(c) = conversation {
            self.prompt("Apruebo el plan. Empieza por la primera tarea y ve moviendo el tablero.", Some(c), None, origin)?;
        }
        Ok(())
    }

    /// Archivar una conversación: sale de la lista (y lo que pedía, de «Te necesita»). Su archivo se guarda en
    /// `conversaciones/archivo/`, no se borra.
    pub fn archive(&self, conversation: &str) -> Result<(), HubError> {
        // Su copia separada se quita; lo hecho allí queda guardado en su rama (no se pierde).
        if !self.lock().running.contains(conversation) {
            if let Some(c) = self.history(conversation).ok().and_then(|h| active_copy(&h)) {
                let (path, root, branch) = (str_of(&c, "path"), str_of(&c, "root"), str_of(&c, "branch"));
                let _ = worktree::save(Path::new(&path), "Excubia: trabajo sin traer (conversación archivada)");
                let _ = worktree::remove(Path::new(&root), Path::new(&path), &branch, false);
            }
        }
        {
            let mut s = self.lock();
            if s.running.contains(conversation) {
                return Err(HubError::Busy);
            }
            s.conversations.remove(conversation).ok_or(HubError::NoConversation)?;
            s.sessions.remove(conversation);
            s.chosen.remove(conversation);
            s.turn_engine.remove(conversation);
        }
        if let (Some(from), Some(dir)) = (self.file(conversation), self.dir.as_ref()) {
            let to = dir.join("archivo");
            let _ = std::fs::create_dir_all(&to);
            let _ = std::fs::rename(&from, to.join(format!("{conversation}.jsonl")));
        }
        let _ = self.events.send(json!({ "type": "conversation", "id": conversation, "archived": true }));
        Ok(())
    }

    /// Quitar un proyecto de Excubia: se archivan sus conversaciones y se olvida su tablero. Los archivos de la
    /// carpeta no se tocan. Devuelve cuántas conversaciones se archivaron.
    pub fn remove_project(&self, folder: &str) -> Result<usize, HubError> {
        let ids: Vec<String> = {
            let s = self.lock();
            if !s.projects.contains_key(&key(folder)) {
                return Err(HubError::NoProject);
            }
            let ids: Vec<String> = s.conversations.iter().filter(|(_, m)| key(&m.folder) == key(folder)).map(|(id, _)| id.clone()).collect();
            if ids.iter().any(|id| s.running.contains(id)) {
                return Err(HubError::Busy);
            }
            ids
        };
        for id in &ids {
            self.archive(id)?;
        }
        {
            let mut s = self.lock();
            s.projects.remove(&key(folder));
            self.save_projects(&s);
        }
        let _ = self.events.send(json!({ "type": "project", "folder": folder, "removed": true }));
        Ok(ids.len())
    }

    /// Cambiar el objetivo de un proyecto.
    pub fn set_goal(&self, folder: &str, goal: &str) -> Result<(), HubError> {
        let mut s = self.lock();
        let p = s.projects.get_mut(&key(folder)).ok_or(HubError::NoProject)?;
        p["goal"] = json!(goal.trim());
        self.save_projects(&s);
        drop(s);
        let _ = self.events.send(json!({ "type": "project", "folder": folder, "goal": goal.trim() }));
        Ok(())
    }

    /// Los proyectos con su avance: objetivo, tablero, % hecho, y sus conversaciones (lo que te necesita).
/// Las carpetas en las que la persona ya trabajó con Excubia (las más recientes primero), con el objetivo
    /// y el avance si son proyecto. Para las conversaciones sin carpeta.
    pub fn known_folders(&self) -> Vec<Value> {
        let s = self.lock();
        let mut last: HashMap<String, (u64, String, String)> = HashMap::new();
        for m in s.conversations.values().filter(|m| !m.general) {
            let e = last.entry(key(&m.folder)).or_insert((0, m.folder.clone(), String::new()));
            if m.created >= e.0 {
                *e = (m.created, m.folder.clone(), m.title.clone());
            }
        }
        for p in s.projects.values() {
            if let Some(f) = p["folder"].as_str() {
                last.entry(key(f)).or_insert((0, f.to_owned(), String::new()));
            }
        }
        let mut list: Vec<(u64, String, String)> = last.into_values().collect();
        list.sort_by(|a, b| b.0.cmp(&a.0));
        list.into_iter()
            .take(30)
            .map(|(_, folder, title)| {
                let mut v = json!({ "folder": folder, "last": title });
                if let Some(p) = s.projects.get(&key(&folder)) {
                    let tasks = p["tasks"].as_array().cloned().unwrap_or_default();
                    v["goal"] = p["goal"].clone();
                    v["done"] = json!(tasks.iter().filter(|t| t["estado"] == "hecho").count());
                    v["total"] = json!(tasks.len());
                }
                v
            })
            .collect()
    }

    pub fn projects(&self) -> Vec<Value> {
        let projects: Vec<Value> = self.lock().projects.values().cloned().collect();
        let conversations = self.conversations();
        let mut out: Vec<Value> = projects
            .into_iter()
            .map(|p| {
                let folder = p["folder"].as_str().unwrap_or_default().to_owned();
                let convs: Vec<&Value> = conversations.iter().filter(|c| c["general"] != true && c["folder"].as_str().is_some_and(|f| key(f) == key(&folder))).collect();
                let tasks = p["tasks"].as_array().cloned().unwrap_or_default();
                let done = tasks.iter().filter(|t| t["estado"] == "hecho").count();
                let for_you: Vec<Value> = convs
                    .iter()
                    .flat_map(|c| c["decisions"].as_array().cloned().unwrap_or_default().into_iter().map(move |mut d| {
                        d["conversationId"] = c["id"].clone();
                        d
                    }))
                    .collect();
                json!({
                    "folder": folder,
                    "project": base(&folder),
                    "goal": p["goal"],
                    "plan": p["plan"] == true,
                    "created": p["created"],
                    "tasks": tasks,
                    "progress": if tasks.is_empty() { 0 } else { done * 100 / tasks.len() },
                    "forYou": for_you,
                    "decided": self.decided(&folder),
                    "running": convs.iter().any(|c| c["running"] == true),
                    "conversations": convs.iter().map(|c| json!({ "id": c["id"], "title": c["title"], "running": c["running"], "pending": c["pending"], "ready": c["ready"] })).collect::<Vec<_>>(),
                })
            })
            .collect();
        out.sort_by(|a, b| b["created"].as_u64().cmp(&a["created"].as_u64()));
        out
    }

    /// Cualquier otro mensaje para el agente (parar, carpetas).
    pub fn send_raw(&self, msg: Value) -> Result<(), HubError> {
        self.inbound.send(msg).map_err(|_| HubError::AgentGone)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Una carpeta de datos nueva para cada prueba; devuelve la ruta de la conversación antigua.
    fn temp_store(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("excubia-hub-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("conversacion.jsonl")
    }

    fn kinds(events: &[Value]) -> Vec<String> {
        events.iter().map(|e| e["type"].as_str().unwrap().to_owned()).collect()
    }

    fn reply(hub: &Hub, cid: &str, events: &[Value]) {
        for e in events {
            let mut e = e.clone();
            e["conversationId"] = json!(cid);
            hub.publish(e);
        }
    }

    #[test]
    fn la_lista_de_integraciones_no_renueva_pases_y_un_turno_los_renueva_a_la_vez() {
        let (hub, _rx) = Hub::with_store(temp_store("pases"));
        for id in ["github", "supabase", "vercel"] {
            assert!(hub.set_integration(id, true));
        }
        // Solo se pasa si las tres coinciden: en fila, la primera esperaría para siempre.
        let together = Arc::new(std::sync::Barrier::new(3));
        let asked = Arc::new(AtomicU64::new(0));
        let (b, n) = (together.clone(), asked.clone());
        hub.set_secrets(Arc::new(move |_: &str| {
            n.fetch_add(1, Ordering::Relaxed);
            b.wait();
            Some("pase".to_owned())
        }));
        hub.set_secret_check(Arc::new(|id: &str| id == "github"));
        let list = hub.integrations();
        assert_eq!(asked.load(Ordering::Relaxed), 0);
        assert!(list.iter().all(|i| i["conClave"] == (i["id"] == "github")));
        hub.renew_integrations();
        assert_eq!(asked.load(Ordering::Relaxed), 3);
    }

    #[test]
    fn el_historial_se_lee_una_vez_y_se_relee_si_el_archivo_cambia() {
        let (hub, _rx) = Hub::with_store(temp_store("leido"));
        let id = hub.send("hola", None, Some(r"D:\p\casa"), "escritorio").unwrap();
        let first = hub.history(&id).unwrap();
        assert!(Arc::ptr_eq(&first, &hub.history(&id).unwrap()), "sin cambios no se vuelve a leer");
        reply(&hub, &id, &[json!({ "type": "text", "text": "Listo." })]);
        assert_eq!(hub.history(&id).unwrap().len(), first.len() + 1);
    }

    #[test]
    fn a_conversation_survives_a_restart_and_continues_its_session() {
        let path = temp_store("restart");
        let id = {
            let (hub, _rx) = Hub::with_store(path.clone());
            let id = hub.prompt("hola", None, Some("D:\\a"), "movil").unwrap();
            reply(&hub, &id, &[json!({ "type": "session", "sessionId": "s1" }), json!({ "type": "text", "text": "Voy" }), json!({ "type": "done" })]);
            id
        };
        let (hub, mut rx) = Hub::with_store(path);
        assert_eq!(kinds(&hub.history(&id).unwrap()), ["user", "session", "text", "done"]);
        hub.prompt("sigue", Some(&id), None, "pc").unwrap();
        let msg = rx.try_recv().unwrap();
        assert_eq!((msg["folder"].as_str(), msg["sessionId"].as_str(), msg["conversationId"].as_str()), (Some("D:\\a"), Some("s1"), Some(id.as_str())));
    }

    #[test]
    fn lo_grave_del_juez_vuelve_a_alfred_como_mucho_dos_veces() {
        let (hub, mut rx) = Hub::with_store(temp_store("juez-rondas"));
        let id = hub.prompt("haz la tienda", None, Some("D:\\a"), "pc").unwrap();
        assert!(rx.try_recv().unwrap().get("round").is_none());
        let mal = json!({ "type": "verdict", "juez": "ChatGPT", "veredicto": "mal", "resumen": "x" });
        for round in 1..=2 {
            reply(&hub, &id, &[json!({ "type": "done" }), mal.clone()]);
            let msg = rx.try_recv().unwrap();
            assert_eq!(msg["round"], round);
            assert!(msg["text"].as_str().unwrap().contains("no autoriza nada nuevo"));
            let h = hub.history(&id).unwrap();
            assert_eq!((h[h.len() - 2]["arregla"].as_bool(), h[h.len() - 1]["origin"].as_str()), (Some(true), Some("juez")));
        }
        reply(&hub, &id, &[json!({ "type": "done" }), mal.clone()]);
        assert!(rx.try_recv().is_err(), "a la tercera decide la persona");
        assert!(hub.history(&id).unwrap().last().unwrap().get("arregla").is_none());
        hub.prompt("otra cosa", Some(&id), None, "pc").unwrap();
        rx.try_recv().unwrap();
        reply(&hub, &id, &[json!({ "type": "done" }), mal]);
        assert_eq!(rx.try_recv().unwrap()["round"], 1, "un encargo nuevo empieza de cero");
    }

    #[test]
    fn quien_abre_una_conversacion_ve_que_el_juez_la_esta_revisando() {
        let (hub, _rx) = Hub::with_store(temp_store("juez-en-marcha"));
        let id = hub.prompt("haz la tienda", None, Some("D:\\a"), "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "done" }), json!({ "type": "verdict_pending", "juez": "ChatGPT" })]);
        assert_eq!(hub.history_view(&id).unwrap().last().unwrap()["type"], "verdict_pending");
        assert_eq!(hub.history(&id).unwrap().last().unwrap()["type"], "done", "no se guarda");
        reply(&hub, &id, &[json!({ "type": "verdict", "juez": "ChatGPT", "veredicto": "bien", "resumen": "x" })]);
        assert_eq!(hub.history_view(&id).unwrap().last().unwrap()["type"], "verdict");
    }

    #[test]
    fn la_correccion_del_juez_no_caduca_las_decisiones_de_la_persona() {
        let h = |origin: &str| vec![json!({ "type": "user", "text": "a", "origin": "pc" }), json!({ "type": "decision", "id": "d1" }), json!({ "type": "done" }),
            json!({ "type": "user", "text": "b", "origin": origin }), json!({ "type": "decision", "id": "d2" }), json!({ "type": "done" })];
        assert!(stale_decisions(&h("juez")).is_empty());
        assert_eq!(stale_decisions(&h("pc")), vec!["d1".to_owned()]);
        let again = |id: &str, q: &str| json!({ "type": "decision", "id": id, "pregunta": q });
        let same = vec![again("a", "¿Moneda?"), json!({ "type": "user", "text": "b", "origin": "juez" }), again("b", "¿Moneda?"), again("c", "¿Idioma?")];
        assert_eq!(stale_decisions(&same), vec!["a".to_owned()], "la misma pregunta sale una sola vez");
    }

    #[test]
    fn el_juez_no_interrumpe_ni_actua_si_no_debe() {
        let (hub, mut rx) = Hub::with_store(temp_store("juez-quieto"));
        let id = hub.prompt("hola", None, Some("D:\\a"), "pc").unwrap();
        rx.try_recv().unwrap();
        let v = |x: &str| json!({ "type": "verdict", "juez": "ChatGPT", "veredicto": x, "resumen": "x" });
        reply(&hub, &id, &[v("mal")]);
        assert!(rx.try_recv().is_err(), "Alfred ya trabaja en otra cosa");
        reply(&hub, &id, &[json!({ "type": "done" }), v("revisar"), v("bien")]);
        assert!(rx.try_recv().is_err(), "lo leve no gasta otro turno");
        hub.set_judge(Some("avisar"));
        reply(&hub, &id, &[v("mal")]);
        assert!(rx.try_recv().is_err(), "solo revisar: decide la persona");
    }

    #[test]
    fn several_conversations_work_at_the_same_time_without_mixing() {
        let path = temp_store("parallel");
        let (hub, _rx) = Hub::with_store(path);
        let a = hub.prompt("en a", None, Some("D:\\a"), "pc").unwrap();
        let b = hub.prompt("en b", None, Some("D:\\a"), "movil").unwrap();
        assert_ne!(a, b);
        reply(&hub, &a, &[json!({ "type": "text", "text": "de a" })]);
        reply(&hub, &b, &[json!({ "type": "text", "text": "de b" }), json!({ "type": "done" })]);
        assert_eq!(hub.prompt("otra", Some(&a), None, "pc"), Err(HubError::Busy), "a sigue trabajando");
        hub.prompt("otra", Some(&b), None, "pc").unwrap();
        assert_eq!(hub.history(&a).unwrap()[1]["text"], json!("de a"));
        assert_eq!(hub.history(&b).unwrap()[1]["text"], json!("de b"));
        let list = hub.conversations();
        assert_eq!(list.len(), 2);
        assert!(list.iter().all(|c| c["running"] == json!(true)));
    }

    #[test]
    fn a_turn_cut_by_closing_excubia_is_closed_on_restart() {
        let path = temp_store("cut");
        let id = {
            let (hub, _rx) = Hub::with_store(path.clone());
            let id = hub.prompt("sube", None, Some("D:\\a"), "movil").unwrap();
            reply(&hub, &id, &[json!({ "type": "approval_request", "id": "a1" })]);
            id
        };
        let (hub, _rx) = Hub::with_store(path);
        assert_eq!(hub.history(&id).unwrap().last().unwrap()["type"], json!("exited"));
        assert_eq!(hub.answer("a1", true, false, "movil"), Err(HubError::NotPending));
        hub.prompt("otra vez", Some(&id), None, "pc").unwrap();
    }

    #[test]
    fn older_conversations_become_conversations() {
        let path = temp_store("migrate");
        std::fs::write(&path, "{\"type\":\"user\",\"text\":\"hola desde la versión vieja\",\"folder\":\"D:\\\\a\"}\n{\"type\":\"session\",\"sessionId\":\"s0\"}\n{\"type\":\"done\"}\n").unwrap();
        let projects = path.with_file_name("proyectos");
        std::fs::create_dir_all(&projects).unwrap();
        std::fs::write(projects.join("abc.jsonl"), "{\"type\":\"project\",\"folder\":\"D:\\\\ie\"}\n{\"type\":\"user\",\"text\":\"revisa\",\"folder\":\"D:\\\\ie\",\"_proyecto\":\"D:\\\\ie\"}\n{\"type\":\"decision\",\"id\":\"d1\",\"pregunta\":\"¿Sigo?\",\"opciones\":[],\"_proyecto\":\"D:\\\\ie\"}\n").unwrap();
        let (hub, mut rx) = Hub::with_store(path.clone());
        assert!(!path.exists());
        let list = hub.conversations();
        assert_eq!(list.len(), 2);
        let ie = list.iter().find(|c| c["project"] == json!("ie")).unwrap();
        assert_eq!(ie["pending"], json!(1));
        let old = list.iter().find(|c| c["project"] == json!("a")).unwrap()["id"].as_str().unwrap().to_owned();
        hub.prompt("sigue", Some(&old), None, "pc").unwrap();
        assert_eq!(rx.try_recv().unwrap()["sessionId"], json!("s0"));
    }

    #[test]
    fn decisions_wait_in_their_conversation_until_answered_or_dismissed() {
        let path = temp_store("decisions");
        let (hub, mut rx) = Hub::with_store(path);
        let id = hub.prompt("revisa", None, Some("D:\\ie"), "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "decision", "id": "d1", "pregunta": "¿Aplico las migraciones?", "opciones": ["Sí", "Todavía no"] }), json!({ "type": "decision", "id": "d2", "pregunta": "¿Restauro el respaldo?", "opciones": [] }), json!({ "type": "done" })]);
        assert_eq!(hub.conversations()[0]["pending"], json!(2));
        hub.dismiss(&id, "d2", "pc").unwrap();
        while rx.try_recv().is_ok() {}
        // Era la última por contestar: le llega a Alfred en ese momento.
        assert_eq!(hub.decide(&id, "d1", "Todavía no", "movil"), Ok(true));
        assert_eq!(rx.try_recv().unwrap()["text"], json!("Mi decisión:\n- «¿Aplico las migraciones?»: Todavía no"));
        assert_eq!(hub.conversations()[0]["pending"], json!(0));
        assert_eq!(hub.decide(&id, "d1", "Sí", "pc"), Err(HubError::NotPending));
    }

    #[test]
    fn answers_travel_together_and_stay_as_the_folders_current_decisions() {
        let path = temp_store("together");
        let (hub, mut rx) = Hub::with_store(path.clone());
        let id = hub.prompt("revisa", None, Some("D:\\ie"), "pc").unwrap();
        let ask = |n: &str, q: &str| json!({ "type": "decision", "id": n, "pregunta": q, "opciones": [] });
        reply(&hub, &id, &[ask("d1", "¿Correo?"), ask("d2", "¿IA?"), ask("d3", "¿Storage?"), json!({ "type": "done" })]);
        while rx.try_recv().is_ok() {}
        // Mientras quedan preguntas, las respuestas esperan.
        assert_eq!(hub.decide(&id, "d1", "Brevo", "escritorio"), Ok(false));
        assert!(rx.try_recv().is_err());
        assert_eq!(hub.conversations()[0]["ready"], 1);
        // «Enviar ya» manda lo contestado aunque quede algo.
        hub.send_answers(&id, "escritorio").unwrap();
        assert_eq!(rx.try_recv().unwrap()["text"], json!("Mi decisión:\n- «¿Correo?»: Brevo"));
        assert_eq!(hub.send_answers(&id, "escritorio"), Err(HubError::NotPending));
        // Contestar mientras Alfred trabaja: no da «ocupado»; llega todo junto al terminar.
        assert_eq!(hub.decide(&id, "d2", "NVIDIA NIM", "escritorio"), Ok(false));
        assert_eq!(hub.decide(&id, "d3", "Bucket privado", "movil"), Ok(false));
        reply(&hub, &id, &[json!({ "type": "done" })]);
        let sent = rx.try_recv().unwrap();
        assert_eq!(sent["text"], json!("Mis decisiones:\n- «¿IA?»: NVIDIA NIM\n- «¿Storage?»: Bucket privado"));
        // Las tres quedan como decisiones vigentes de la carpeta y viajan en cada turno.
        assert_eq!(sent["decisions"].as_array().unwrap().len(), 3);
        reply(&hub, &id, &[ask("d4", "¿Storage?"), json!({ "type": "done" })]);
        while rx.try_recv().is_ok() {}
        hub.decide(&id, "d4", "URLs firmadas", "escritorio").unwrap();
        let decided = hub.decided("d:\\ie\\");
        assert_eq!(decided.len(), 3, "la misma pregunta otra vez sustituye a la anterior");
        assert_eq!(decided[2]["respuesta"], "URLs firmadas");
        // Sobreviven a un reinicio.
        drop(hub);
        let (again, _rx) = Hub::with_store(path);
        assert_eq!(again.decided("D:\\ie").len(), 3);
    }

    fn git_repo(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("excubia-hub-repo-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "uno\n").unwrap();
        let run = |args: &[&str]| assert!(std::process::Command::new("git").arg("-C").arg(&dir).args(args).output().unwrap().status.success(), "git {args:?}");
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.name", "t"]);
        run(&["config", "user.email", "t@t"]);
        run(&["config", "core.autocrlf", "false"]);
        run(&["add", "-A"]);
        run(&["commit", "-q", "-m", "inicio"]);
        dir
    }

    #[test]
    fn a_second_conversation_in_the_same_repo_works_in_its_own_copy() {
        let repo = git_repo("copia");
        let folder = repo.to_string_lossy().into_owned();
        let (hub, mut rx) = Hub::with_store(temp_store("copia"));
        let a = hub.prompt("haz la portada", None, Some(&folder), "pc").unwrap();
        let first = rx.try_recv().unwrap();
        assert_eq!(first["folder"], json!(folder), "la primera trabaja en la carpeta");
        assert!(first.get("copy").is_none());
        reply(&hub, &a, &[json!({ "type": "session", "sessionId": "sa" })]);
        // Mientras A trabaja, B (en la misma carpeta) va a su copia y rama.
        let b = hub.prompt("añade el carrito", None, Some(&folder), "pc").unwrap();
        let msg = rx.try_recv().unwrap();
        let cwd = msg["folder"].as_str().unwrap().to_owned();
        assert_ne!(cwd, folder);
        assert_eq!(msg["copy"]["root"], json!(folder));
        assert!(msg["copy"]["branch"].as_str().unwrap().starts_with("excubia/anade-el-carrito-"));
        std::fs::write(Path::new(&cwd).join("carrito.txt"), "carrito\n").unwrap();
        assert!(!repo.join("carrito.txt").exists());
        reply(&hub, &b, &[json!({ "type": "session", "sessionId": "sb" }), json!({ "type": "text", "text": "Hecho el carrito" }), json!({ "type": "done", "sessionId": "sb" })]);
        // Su siguiente turno sigue en la copia y retoma su sesión.
        hub.prompt("y el total", Some(&b), None, "pc").unwrap();
        let again = rx.try_recv().unwrap();
        assert_eq!(again["folder"], json!(cwd));
        assert_eq!(again["sessionId"], json!("sb"));
        reply(&hub, &b, &[json!({ "type": "done", "sessionId": "sb" })]);
        // Traer mientras A sigue cambiando la carpeta: no.
        assert!(matches!(hub.bring_copy(&b, "pc"), Err(HubError::Copy(_))));
        reply(&hub, &a, &[json!({ "type": "done", "sessionId": "sa" })]);
        assert_eq!(hub.bring_copy(&b, "pc"), Ok(true));
        assert_eq!(std::fs::read_to_string(repo.join("carrito.txt")).unwrap().trim(), "carrito");
        assert!(!Path::new(&cwd).exists(), "la copia se quita al traerla");
        assert_eq!(hub.bring_copy(&b, "pc"), Err(HubError::NotPending));
        // De vuelta en la carpeta: la sesión era de la copia, así que va un resumen en vez de retomarla.
        hub.prompt("gracias", Some(&b), None, "pc").unwrap();
        let back = rx.try_recv().unwrap();
        assert_eq!(back["folder"], json!(folder));
        assert!(back.get("sessionId").is_none());
        assert!(back["text"].as_str().unwrap().contains("Alfred: Hecho el carrito"));
        assert!(back["text"].as_str().unwrap().ends_with("gracias"));
        assert!(!hub.history(&b).unwrap().iter().any(|e| e["type"] == "user" && e["text"].as_str().unwrap().contains("Seguimos")), "el resumen no se ve como mensaje tuyo");
    }

    #[test]
    fn if_the_copy_clashes_alfred_resolves_it_and_archiving_keeps_the_branch() {
        let repo = git_repo("choque");
        let folder = repo.to_string_lossy().into_owned();
        let (hub, mut rx) = Hub::with_store(temp_store("choque"));
        let a = hub.prompt("uno", None, Some(&folder), "pc").unwrap();
        let b = hub.prompt("dos", None, Some(&folder), "pc").unwrap();
        while rx.try_recv().is_ok() {}
        let copy = active_copy(&hub.history(&b).unwrap()).unwrap();
        std::fs::write(Path::new(copy["cwd"].as_str().unwrap()).join("a.txt"), "copia\n").unwrap();
        std::fs::write(repo.join("a.txt"), "carpeta\n").unwrap();
        worktree::save(&repo, "carpeta").unwrap();
        reply(&hub, &a, &[json!({ "type": "done" })]);
        reply(&hub, &b, &[json!({ "type": "done" })]);
        assert_eq!(hub.bring_copy(&b, "pc"), Ok(false));
        assert!(rx.try_recv().unwrap()["text"].as_str().unwrap().contains("git merge main"), "Alfred recibe cómo resolverlo");
        assert_eq!(std::fs::read_to_string(repo.join("a.txt")).unwrap().trim(), "carpeta", "la carpeta no se tocó");
        reply(&hub, &b, &[json!({ "type": "done" })]);
        hub.archive(&b).unwrap();
        assert!(!Path::new(copy["path"].as_str().unwrap()).exists());
        let branch = copy["branch"].as_str().unwrap();
        assert!(std::process::Command::new("git").arg("-C").arg(&repo).args(["rev-parse", "--verify", "-q", branch]).output().unwrap().status.success(), "la rama queda con el trabajo");
    }

    #[test]
    fn the_list_preview_is_plain_text() {
        assert_eq!(preview("## Hecho\n\nCon ese dato, **dile** que `npm test` pasa.\n- uno\n|---|---|"), "Hecho Con ese dato, dile que npm test pasa. uno");
        assert_eq!(preview(&"a".repeat(300)).chars().count(), 140);
    }

    #[test]
    fn a_message_queued_while_the_turn_starts_is_not_lost() {
        // Lo encontró TLA-ts (verificacion/hub.tla.ts): «dos» entra en cola entre que el turno de «uno» se marca
        // y se anota; el `user` de «uno» no lo llevó, así que no debe borrarlo.
        let h = [json!({ "type": "queued", "text": "dos" }), json!({ "type": "user", "text": "uno", "carried": 0 })];
        assert_eq!(queued_messages(&h), vec!["dos".to_owned()]);
        let h = [json!({ "type": "queued", "text": "a" }), json!({ "type": "queued", "text": "b" }), json!({ "type": "user", "text": "a", "carried": 1 })];
        assert_eq!(queued_messages(&h), vec!["b".to_owned()]);
        let old = [json!({ "type": "queued", "text": "a" }), json!({ "type": "user", "text": "a" })];
        assert!(queued_messages(&old).is_empty(), "historial antiguo: los llevó todos");
        // Igual con las respuestas a decisiones dadas mientras arrancaba el turno.
        let h = [
            json!({ "type": "decision_answered", "id": "d1", "pregunta": "¿Color?", "respuesta": "azul" }),
            json!({ "type": "user", "text": "sigue", "answersCarried": 0 }),
        ];
        assert_eq!(unsent_answers(&h), vec![("¿Color?".to_owned(), "azul".to_owned())]);
    }

    #[test]
    fn what_you_write_while_alfred_works_waits_and_arrives_together() {
        let (hub, mut rx) = Hub::with_store(temp_store("cola"));
        let id = hub.prompt("haz la tienda", None, Some("D:\\t"), "pc").unwrap();
        while rx.try_recv().is_ok() {}
        // Mientras trabaja: no da «ocupado»; espera en cola.
        assert_eq!(hub.send("y añade un carrito", Some(&id), None, "escritorio"), Ok(id.clone()));
        assert_eq!(hub.send("en pesos, no euros", Some(&id), None, "movil"), Ok(id.clone()));
        assert!(rx.try_recv().is_err(), "nada le llega a medio turno");
        assert_eq!(queued_messages(&hub.history(&id).unwrap()).len(), 2);
        // Al terminar le llega todo junto, una sola vez.
        reply(&hub, &id, &[json!({ "type": "done" })]);
        assert_eq!(rx.try_recv().unwrap()["text"], json!("y añade un carrito\n\nen pesos, no euros"));
        assert!(rx.try_recv().is_err());
        assert!(queued_messages(&hub.history(&id).unwrap()).is_empty());
        // Retirar lo que espera: no le llega.
        hub.send("mejor no", Some(&id), None, "escritorio").unwrap();
        hub.clear_queue(&id, "escritorio").unwrap();
        reply(&hub, &id, &[json!({ "type": "done" })]);
        assert!(rx.try_recv().is_err());
        assert_eq!(hub.clear_queue(&id, "escritorio"), Err(HubError::NotPending));
        // Si Alfred dejó preguntas, la cola espera a las respuestas y viaja con ellas.
        hub.prompt("sigue", Some(&id), None, "pc").unwrap();
        hub.send("y el logo en azul", Some(&id), None, "escritorio").unwrap();
        reply(&hub, &id, &[json!({ "type": "decision", "id": "d1", "pregunta": "¿Moneda?", "opciones": [] }), json!({ "type": "done" })]);
        while rx.try_recv().is_ok() {}
        assert_eq!(hub.decide(&id, "d1", "COP", "escritorio"), Ok(true));
        assert_eq!(rx.try_recv().unwrap()["text"], json!("Mi decisión:\n- «¿Moneda?»: COP\n\ny el logo en azul"));
        // Sin agente, la conversación no se queda «trabajando».
        reply(&hub, &id, &[json!({ "type": "done" })]);
        drop(rx);
        assert_eq!(hub.prompt("otra", Some(&id), None, "pc"), Err(HubError::AgentGone));
        assert!(!hub.conversations().iter().any(|c| c["running"] == json!(true)));
    }

    #[test]
    fn each_turn_costs_the_difference_with_the_previous_one_of_its_session() {

        let path = temp_store("costs");
        let (hub, _rx) = Hub::with_store(path);
        let id = hub.prompt("uno", None, Some("D:\\a"), "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "done", "sessionId": "s1", "costUsd": 0.12 })]);
        hub.prompt("dos", Some(&id), None, "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "done", "sessionId": "s1", "costUsd": 0.20 })]);
        // Sesión nueva (el motor empezó de cero): su primer turno es su total.
        hub.prompt("tres", Some(&id), None, "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "done", "sessionId": "s2", "costUsd": 0.05 })]);
        let last = hub.history(&id).unwrap().iter().rev().find(|e| e["type"] == "done").unwrap().clone();
        assert_eq!(last["turnUsd"], json!(0.05));
        assert!(last["at"].as_u64().is_some());
        let c = hub.costs(Some(&id));
        assert!((c["turn"].as_f64().unwrap() - 0.05).abs() < 1e-9);
        assert!((c["conversation"].as_f64().unwrap() - 0.25).abs() < 1e-9, "0,12 + 0,08 + 0,05");
        assert!((c["today"].as_f64().unwrap() - 0.25).abs() < 1e-9);
        assert_eq!(c["recent"].as_array().unwrap().len(), 3);
        hub.set_utc_offset(-5 * 3600);
        assert!((hub.costs(None)["month"].as_f64().unwrap() - 0.25).abs() < 1e-9);
    }

    #[test]
    fn the_profile_travels_with_every_message_and_survives_a_restart() {
        let path = temp_store("perfil");
        let (hub, mut rx) = Hub::with_store(path.clone());
        let id = hub.prompt("hola", None, Some("D:\\a"), "pc").unwrap();
        assert!(rx.try_recv().unwrap().get("profile").is_none(), "sin perfil no se manda nada");
        reply(&hub, &id, &[json!({ "type": "done" })]);
        let saved = hub.profile(Some(&json!({ "pais": "Colombia", "moneda": " COP ", "notas": "", "x": 3, "rol": "admin" })));
        assert_eq!(saved, json!({ "pais": "Colombia", "moneda": "COP" }));
        hub.prompt("sigue", Some(&id), None, "pc").unwrap();
        assert_eq!(rx.try_recv().unwrap()["profile"]["moneda"], "COP");
        drop(hub);
        let (again, _rx) = Hub::with_store(path);
        assert_eq!(again.profile(None)["pais"], "Colombia");
    }

    #[test]
    fn active_integrations_travel_with_their_key_but_are_never_saved_or_shown() {
        let path = temp_store("integraciones");
        let (hub, mut rx) = Hub::with_store(path.clone());
        hub.set_secrets(std::sync::Arc::new(|id: &str| (id == "github").then(|| "github_pat_secreto".to_owned())));
        assert!(!hub.set_integration("inventada", true), "solo las del catálogo");
        assert!(hub.set_integration("github", true) && hub.set_integration("supabase", true));
        let id = hub.prompt("hola", None, Some("D:\\a"), "pc").unwrap();
        let sent = rx.try_recv().unwrap();
        let list = sent["integrations"].as_array().unwrap();
        assert_eq!(list.len(), 2, "github va dos veces (leer y cambiar) y supabase sin clave no viaja: {sent}");
        assert_eq!(list[0]["headers"]["Authorization"], "Bearer github_pat_secreto");
        hub.publish(json!({ "type": "integrations", "conversationId": id, "estados": { "github": "failed" } }));
        let shown = hub.integrations();
        let gh = shown.iter().find(|i| i["id"] == "github").unwrap();
        assert_eq!((gh["activa"].clone(), gh["estado"].clone()), (json!(true), json!("failed")));
        reply(&hub, &id, &[json!({ "type": "done" })]);
        let disk = std::fs::read_to_string(hub.file(&id).unwrap()).unwrap();
        assert!(!disk.contains("github_pat_secreto") && !disk.contains("\"integrations\""), "{disk}");
        assert!(!serde_json::to_string(&shown).unwrap().contains("github_pat_secreto"));
        drop(hub);
        let (again, _rx) = Hub::with_store(path);
        let on: Vec<_> = again.integrations().into_iter().filter(|i| i["activa"] == true).map(|i| i["id"].clone()).collect();
        assert_eq!(on, [json!("github"), json!("supabase")]);
    }

    #[test]
    fn el_agente_pide_el_pase_vigente_y_solo_de_las_activas() {
        let (hub, mut rx) = Hub::with_store(temp_store("pase"));
        let n = std::sync::atomic::AtomicU64::new(0);
        hub.set_secrets(std::sync::Arc::new(move |_: &str| Some(format!("pase{}", n.fetch_add(1, std::sync::atomic::Ordering::Relaxed)))));
        assert!(hub.set_integration("google_drive", true));
        hub.answer_integration_key("google_drive");
        hub.answer_integration_key("google_drive");
        hub.answer_integration_key("gmail");
        let mut next = || rx.try_recv().unwrap();
        assert_eq!(next()["headers"]["Authorization"], "Bearer pase0");
        assert_eq!(next()["headers"]["Authorization"], "Bearer pase1");
        assert_eq!(next(), json!({ "type": "integration_key", "id": "gmail", "headers": null }), "Gmail no está activa");
        assert!(hub.set_integration("supabase", true));
        hub.answer_integration_key("supabase_cambios");
        let v = next();
        assert_eq!((v["id"].clone(), v["headers"]["Authorization"].is_string()), (json!("supabase_cambios"), true), "la segunda conexión usa la misma clave");
    }

    #[test]
    fn photos_are_served_by_name_and_never_by_path() {
        let dir = std::env::temp_dir().join(format!("excubia-fotos-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("imagenes")).unwrap();
        let name = format!("{}.jpg", "a1".repeat(16));
        std::fs::write(dir.join("imagenes").join(&name), b"foto").unwrap();
        std::fs::write(dir.join("secreto.jpg"), b"no").unwrap();
        let (hub, _rx) = Hub::with_store(dir.join("conversacion.jsonl"));
        assert_eq!(hub.photo(&name), Some((b"foto".to_vec(), "image/jpeg")));
        for bad in ["../secreto.jpg", "secreto.jpg", "", "a.jpg", &format!("{}.svg", "a1".repeat(16)), &format!("{}.jpg", "b2".repeat(16))] {
            assert_eq!(hub.photo(bad), None, "{bad}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_conversation_without_folder_is_general_and_one_can_move_there() {
        let path = temp_store("general");
        let (hub, mut rx) = Hub::with_store(path.clone());
        let id = hub.prompt("¿Qué opinas de esta dosis?", None, None, "escritorio").unwrap();
        let sent = rx.try_recv().unwrap();
        assert_eq!(sent["general"], true);
        assert!(sent["folder"].as_str().unwrap().ends_with("sin-carpeta"));
        let c = &hub.conversations()[0];
        assert_eq!(c["general"], true);
        assert_eq!(c["project"], "Sin carpeta");
        reply(&hub, &id, &[json!({ "type": "done" })]);
        // Una que empezó en una carpeta pasa a «Sin carpeta» y no pierde su sesión.
        let other = hub.prompt("hola", None, Some("D:\\propinas"), "escritorio").unwrap();
        reply(&hub, &other, &[json!({ "type": "session", "sessionId": "s9" }), json!({ "type": "done" })]);
        hub.make_general(&other).unwrap();
        drop(hub);
        let (again, mut rx) = Hub::with_store(path);
        assert_eq!(again.conversations().iter().filter(|c| c["general"] == true).count(), 2);
        again.prompt("sigue", Some(&other), None, "escritorio").unwrap();
        let sent = rx.try_recv().unwrap();
        assert_eq!((sent["general"].clone(), sent["sessionId"].clone(), sent["folder"].clone()), (json!(true), json!("s9"), json!("D:\\propinas")));
    }

    #[test]
    fn a_conversation_without_folder_can_continue_in_one() {
        let path = temp_store("sigue-en-carpeta");
        let target = path.with_file_name("sigue-destino");
        std::fs::create_dir_all(&target).unwrap();
        let target = target.to_string_lossy().into_owned();
        let (hub, mut rx) = Hub::with_store(path.clone());
        let id = hub.prompt("hazme un portafolio", None, None, "escritorio").unwrap();
        let _ = rx.try_recv();
        assert!(matches!(hub.continue_in(&id, &target), Err(HubError::Busy)));
        reply(&hub, &id, &[json!({ "type": "session", "sessionId": "s1" }), json!({ "type": "text", "text": "¿Repo nuevo?" }), json!({ "type": "done" })]);
        assert!(matches!(hub.continue_in(&id, "Z:\\no\\existe"), Err(HubError::NoFolder)));
        hub.continue_in(&id, &target).unwrap();
        assert!(matches!(hub.continue_in(&id, &target), Err(HubError::HasFolder)));
        drop(hub);
        // También tras reiniciar: en la carpeta, sin la sesión vieja y con lo hablado delante.
        let (again, mut rx) = Hub::with_store(path);
        again.prompt("sí, nuevo", Some(&id), None, "escritorio").unwrap();
        let sent = rx.try_recv().unwrap();
        assert_eq!(sent["folder"], json!(target));
        assert!(sent.get("general").is_none() && sent.get("sessionId").is_none());
        assert!(sent["text"].as_str().unwrap().contains("¿Repo nuevo?"));
    }

    #[test]
    fn answers_not_yet_sent_go_in_front_of_the_next_message() {
        let path = temp_store("front");
        let (hub, mut rx) = Hub::with_store(path);
        let id = hub.prompt("revisa", None, Some("D:\\ie"), "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "decision", "id": "d1", "pregunta": "¿Correo?", "opciones": [] }), json!({ "type": "decision", "id": "d2", "pregunta": "¿IA?", "opciones": [] }), json!({ "type": "done" })]);
        hub.decide(&id, "d1", "Brevo", "pc").unwrap();
        while rx.try_recv().is_ok() {}
        hub.prompt("y revisa el plan", Some(&id), None, "pc").unwrap();
        assert_eq!(rx.try_recv().unwrap()["text"], json!("Mi decisión:\n- «¿Correo?»: Brevo\n\ny revisa el plan"));
        assert_eq!(super::date(0), "1970-01-01");
        assert_eq!(super::date(1_797_164_397), "2026-12-13");
    }

    #[test]
    fn the_first_answer_wins_and_is_noted_in_its_conversation() {
        let path = temp_store("answer");
        let (hub, mut rx) = Hub::with_store(path);
        let id = hub.prompt("sube", None, Some("D:\\a"), "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "approval_request", "id": "a1" })]);
        while rx.try_recv().is_ok() {}
        assert_eq!(hub.answer("a1", true, false, "movil"), Ok(()));
        assert_eq!(hub.answer("a1", false, false, "escritorio"), Err(HubError::NotPending));
        assert!(hub.history(&id).unwrap().last().unwrap().get("edit").is_none());
        assert_eq!(rx.try_recv().unwrap()["allow"], json!(true));
        assert_eq!(hub.history(&id).unwrap().last().unwrap()["type"], json!("approval_answered"));
    }

    #[test]
    fn what_the_person_corrected_reaches_the_agent_and_stays_in_the_conversation() {
        let (hub, mut rx) = Hub::with_store(temp_store("edit"));
        let id = hub.prompt("manda el correo", None, Some("D:\\a"), "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "approval_request", "id": "a1" }), json!({ "type": "approval_request", "id": "a2" })]);
        while rx.try_recv().is_ok() {}
        let edit = json!({ "cuenta": "outlook", "cuando": "2026-12-24T06:00" });
        hub.answer_edited("a1", true, false, Some(edit.clone()), "movil").unwrap();
        assert_eq!(rx.try_recv().unwrap()["edit"], edit);
        assert_eq!(hub.history(&id).unwrap().last().unwrap()["edit"], edit);
        // Un «No» no lleva cambios.
        hub.answer_edited("a2", false, false, Some(edit), "movil").unwrap();
        assert!(rx.try_recv().unwrap().get("edit").is_none());
    }

    #[test]
    fn a_decision_left_behind_is_replaced_only_when_alfred_asks_again() {
        let (hub, mut rx) = Hub::with_store(temp_store("superada"));
        let id = hub.prompt("haz la app", None, Some("D:/p"), "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "decision", "id": "d1", "pregunta": "¿Me reenvías el encargo?", "opciones": [] }), json!({ "type": "done" })]);
        assert_eq!(pending_decisions(&hub.history(&id).unwrap()).len(), 1, "sigue esperando mientras no escribas");
        // «Sigue» sin preguntas nuevas: la vieja sigue esperando (ronda 3: se borraban las 6 decisiones de un plan).
        hub.prompt("sigue con el plan", Some(&id), None, "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "text", "text": "Sigo" }), json!({ "type": "done" })]);
        assert_eq!(pending_decisions(&hub.history(&id).unwrap()).len(), 1);
        // Si Alfred vuelve a preguntar, las nuevas reemplazan a la vieja.
        hub.prompt("cambio de plan: escribe el manual", Some(&id), None, "pc").unwrap();
        reply(&hub, &id, &[json!({ "type": "decision", "id": "d2", "pregunta": "¿Manual en PDF o Markdown?", "opciones": [] }), json!({ "type": "done" })]);
        let open: Vec<String> = pending_decisions(&hub.history(&id).unwrap()).iter().map(|d| d["id"].as_str().unwrap().to_owned()).collect();
        assert_eq!(open, vec!["d2".to_owned()]);
        while rx.try_recv().is_ok() {}
    }

    #[test]
    fn changing_engine_or_losing_the_session_continues_with_a_recap() {
        let (hub, mut rx) = Hub::with_store(temp_store("motor"));
        hub.set_engine(Some("chatgpt"));
        let id = hub.prompt("haz la app", None, Some("D:/p"), "pc").unwrap();
        rx.try_recv().unwrap();
        reply(&hub, &id, &[json!({ "type": "session", "sessionId": "codex-1" }), json!({ "type": "text", "text": "Hecha la lógica" }), json!({ "type": "done" })]);
        // Mismo motor: sigue la sesión.
        hub.prompt("sigue", Some(&id), None, "pc").unwrap();
        assert_eq!(rx.try_recv().unwrap()["sessionId"], json!("codex-1"));
        reply(&hub, &id, &[json!({ "type": "done" })]);
        // Cambiar el de las nuevas no toca esta conversación.
        hub.set_engine(Some("claude"));
        assert_eq!(hub.engine_of(&id), "chatgpt");
        // Otro motor en esta: sin la sesión de ChatGPT y con lo hablado.
        hub.set_engine_of(&id, "claude");
        hub.prompt("termina", Some(&id), None, "pc").unwrap();
        let msg = rx.try_recv().unwrap();
        assert!(msg.get("sessionId").is_none());
        assert!(msg["text"].as_str().unwrap().contains("Hecha la lógica"));
        reply(&hub, &id, &[json!({ "type": "session", "sessionId": "claude-1" })]);
        // El motor perdió la sesión: el siguiente va sin ella.
        hub.publish(json!({ "type": "engine_error", "conversationId": id, "error": { "detalle": "No conversation found with session ID: claude-1" } }));
        hub.publish(json!({ "type": "done", "conversationId": id }));
        while rx.try_recv().is_ok() {}
        hub.prompt("otra vez", Some(&id), None, "pc").unwrap();
        let msg = rx.try_recv().unwrap();
        assert!(msg.get("sessionId").is_none(), "{msg}");
    }

    #[test]
    fn alfred_retitles_a_conversation_and_the_title_survives_a_restart() {
        let store = temp_store("titulo");
        let (hub, mut rx) = Hub::with_store(store.clone());
        let id = hub.prompt("hola", None, None, "movil").unwrap();
        assert_eq!(rx.try_recv().unwrap()["title"], json!("hola"));
        hub.publish(json!({ "type": "title", "title": "«Correo de Juan Carlos»", "conversationId": id }));
        reply(&hub, &id, &[json!({ "type": "done" })]);
        let title = |h: &Hub| h.conversations().iter().find(|c| c["id"] == json!(id)).map(|c| c["title"].clone());
        assert_eq!(title(&hub), Some(json!("Correo de Juan Carlos")));
        // No aparece en el historial como un mensaje.
        assert!(hub.history(&id).unwrap().iter().all(|e| kind(e) != Some("title")));
        drop(hub);
        let (again, _) = Hub::with_store(store);
        assert_eq!(title(&again), Some(json!("Correo de Juan Carlos")));
    }

    #[test]
    fn another_topic_goes_to_its_own_conversation_with_what_alfred_left_written() {
        let (hub, mut rx) = Hub::with_store(temp_store("otro-tema"));
        let id = hub.prompt("diseña la portada", None, Some("D:/p"), "pc").unwrap();
        rx.try_recv().unwrap();
        hub.publish(json!({ "type": "new_conversation", "titulo": "Pruebas de la tienda", "mensaje": "Probar el carrito y el pago.", "conversationId": id }));
        reply(&hub, &id, &[json!({ "type": "session", "sessionId": "s1" }), json!({ "type": "done" })]);
        while rx.try_recv().is_ok() {}
        let list = hub.conversations();
        let new = list.iter().find(|c| c["title"] == json!("Pruebas de la tienda")).expect("se abrió la conversación");
        let new_id = new["id"].as_str().unwrap().to_owned();
        assert_eq!(new["folder"], json!("D:/p"));
        // Al escribir en ella, el motor recibe lo que Alfred dejó escrito (sin la sesión de la otra).
        hub.prompt("empieza", Some(&new_id), None, "pc").unwrap();
        let msg = rx.try_recv().unwrap();
        assert!(msg.get("sessionId").is_none(), "{msg}");
        assert!(msg["text"].as_str().unwrap().contains("Probar el carrito y el pago."), "{msg}");
    }

    #[test]
    fn a_conversation_without_folder_knows_the_folders_already_used() {
        let (hub, mut rx) = Hub::with_store(temp_store("conocidas"));
        let id = hub.prompt("haz la tienda", None, Some("D:/Proyectos/tienda"), "pc").unwrap();
        rx.try_recv().unwrap();
        reply(&hub, &id, &[json!({ "type": "done" })]);
        while rx.try_recv().is_ok() {}
        hub.prompt("¿cómo van mis proyectos?", None, None, "movil").unwrap();
        let msg = rx.try_recv().unwrap();
        assert_eq!(msg["general"], json!(true), "{msg}");
        assert_eq!(msg["known"][0]["folder"], json!("D:/Proyectos/tienda"), "{msg}");
        assert_eq!(msg["known"][0]["last"], json!("haz la tienda"), "{msg}");
    }

    #[test]
    fn each_conversation_keeps_its_engine() {
        let dir = temp_store("motor-propio");
        let (hub, mut rx) = Hub::with_store(dir.clone());
        hub.set_engine(Some("opencode"));
        hub.set_model(Some("nvidia/x"));
        let a = hub.prompt("a", None, Some("D:/p"), "pc").unwrap();
        rx.try_recv().unwrap();
        // Lo cambia a mitad del turno: la sesión que llega ahora es del motor de antes.
        hub.set_engine_of(&a, "chatgpt");
        reply(&hub, &a, &[json!({ "type": "session", "sessionId": "oc-1" }), json!({ "type": "done" })]);
        assert_eq!(hub.history(&a).unwrap().iter().find(|e| kind(e) == Some("session")).unwrap()["engine"], json!("opencode"));
        assert_eq!((hub.engine_of(&a), hub.model_of(&a)), ("chatgpt".to_owned(), None));
        // Vuelve sin haber escrito: sigue la misma sesión.
        hub.set_engine_of(&a, "opencode");
        hub.set_model_of(&a, "nvidia/y");
        hub.prompt("sigue", Some(&a), None, "móvil").unwrap();
        let msg = rx.try_recv().unwrap();
        assert_eq!((&msg["engine"], &msg["model"], &msg["sessionId"]), (&json!("opencode"), &json!("nvidia/y"), &json!("oc-1")));
        reply(&hub, &a, &[json!({ "type": "done" })]);
        assert_eq!(hub.model().as_deref(), Some("nvidia/x"));
        // Tras reiniciar, con otro motor para las nuevas, esta sigue con el suyo.
        drop(hub);
        let (hub, _rx) = Hub::with_store(dir);
        hub.set_engine(Some("antigravity"));
        assert_eq!((hub.engine_of(&a), hub.model_of(&a)), ("opencode".to_owned(), Some("nvidia/y".to_owned())));
    }

    #[test]
    fn an_old_conversation_uses_the_engine_of_its_last_session() {
        let old = [json!({ "type": "user", "text": "a" }), json!({ "type": "session", "sessionId": "x", "engine": "opencode" }), json!({ "type": "user", "text": "b" })];
        assert_eq!(saved_choice(&old), Some(Choice { engine: "opencode".into(), model: None }));
        assert_eq!(saved_choice(&old[..1]), None);
    }

    #[test]
    fn a_model_of_another_engine_is_not_sent() {
        assert!(model_fits("opencode", "nvidia/nemotron"));
        assert!(!model_fits("chatgpt", "nvidia/nvidia/nemotron-3.5"));
        assert!(model_fits("chatgpt", "gpt-6.3-astra"));
        assert!(!model_fits("chatgpt", "sonnet"));
        assert!(!model_fits("claude", "opencode/x"));
        assert!(model_fits("claude", "opus"));
    }

    #[test]
    fn engine_mode_and_model_go_with_each_prompt() {
        let (hub, mut rx) = Hub::new();
        hub.set_engine(Some("opencode"));
        hub.set_mode(Some("libre"));
        hub.set_model(Some("opencode/x"));
        let id = hub.prompt("a", None, Some("D:/p"), "pc").unwrap();
        let msg = rx.try_recv().unwrap();
        assert_eq!((msg["engine"].as_str(), msg["mode"].as_str(), msg["model"].as_str()), (Some("opencode"), Some("libre"), Some("opencode/x")));
        assert_eq!(msg["conversationId"], json!(id));
        hub.set_engine(Some("otro"));
        assert_eq!(hub.engine(), "claude");
        hub.set_mode(Some("otra cosa"));
        assert_eq!(hub.mode(), "importante");
    }

    #[test]
    fn a_new_conversation_needs_a_folder_and_ids_are_never_paths() {
        let (hub, _rx) = Hub::new();
        assert_eq!(hub.prompt("x", None, None, "movil"), Err(HubError::NoFolder));
        assert_eq!(hub.prompt("x", Some("no-existe"), None, "movil"), Err(HubError::NoConversation));
        assert!(hub.file("..\\..\\x").is_none());
    }

    #[test]
    fn only_granted_folders_count() {
        let (hub, _rx) = Hub::new();
        assert!(!hub.is_granted("D:\\a"));
        hub.publish(json!({ "type": "grants", "grants": [{ "folder": "D:\\A\\", "rules": [] }] }));
        assert!(hub.is_granted("d:\\a"));
        assert!(!hub.is_granted("D:\\b"));
    }

    #[test]
    fn a_conversation_becomes_a_project_and_alfred_keeps_its_board() {
        let dir = temp_store("proyecto");
        let (hub, mut rx) = Hub::with_store(dir.join("conversacion.jsonl"));
        let cid = hub.prompt("Quiero una tienda para vender mis cuadros", None, Some("D:\\t"), "escritorio").unwrap();
        let _ = rx.try_recv();
        hub.publish(json!({ "type": "done", "conversationId": cid }));
        // Sin objetivo propio, vale su primer mensaje; Alfred recibe el encargo de proponer el tablero.
        hub.make_project(&cid, None, "escritorio").unwrap();
        let sent = rx.try_recv().unwrap();
        assert!(sent["text"].as_str().unwrap().contains("«Quiero una tienda para vender mis cuadros»"));
        assert_eq!(sent["project"]["goal"], "Quiero una tienda para vender mis cuadros");
        assert_eq!(sent["project"]["plan"], true, "un proyecto nuevo empieza en modo plan");
        assert!(sent["text"].as_str().unwrap().contains("modo plan"));
        // En la conversación se ve corto, con tus palabras; las instrucciones completas son para Alfred.
        let shown = hub.history(&cid).unwrap().iter().rev().find(|e| e["type"] == "user").unwrap().clone();
        assert_eq!(shown["text"], "Convertí esto en un proyecto. Objetivo: «Quiero una tienda para vender mis cuadros»");
        hub.publish(json!({ "type": "task", "titulo": "Catálogo", "estado": "pendiente", "conversationId": cid }));
        hub.publish(json!({ "type": "task", "titulo": "Pagos", "estado": "pendiente", "conversationId": cid }));
        hub.publish(json!({ "type": "task", "titulo": "catálogo", "estado": "hecho", "conversationId": cid }));
        // Renombrar sin dejar la vieja, y quitar lo que ya no está en el plan.
        hub.publish(json!({ "type": "task", "titulo": "Envíos", "estado": "pendiente", "conversationId": cid }));
        hub.publish(json!({ "type": "task", "titulo": "Envíos a toda Colombia", "estado": "pendiente", "antes": "envíos", "conversationId": cid }));
        hub.publish(json!({ "type": "task", "titulo": "Blog", "estado": "pendiente", "conversationId": cid }));
        hub.publish(json!({ "type": "task", "titulo": "blog", "estado": "quitar", "conversationId": cid }));
        let titles: Vec<String> = hub.projects()[0]["tasks"].as_array().unwrap().iter().map(|t| t["titulo"].as_str().unwrap().to_owned()).collect();
        assert_eq!(titles, ["catálogo", "Pagos", "Envíos a toda Colombia"]);
        hub.publish(json!({ "type": "task", "titulo": "Envíos a toda Colombia", "estado": "quitar", "conversationId": cid }));
        hub.publish(json!({ "type": "decision", "id": "d1", "pregunta": "¿Stripe o PayPal?", "opciones": [], "conversationId": cid }));
        assert_eq!(hub.conversations()[0]["approvals"], 0);
        hub.publish(json!({ "type": "approval_request", "id": "a9", "tool": "Bash", "conversationId": cid }));
        assert_eq!(hub.conversations()[0]["approvals"], 1);
        // Si el turno acaba sin respuesta, la tarjeta caduca en todos los dispositivos.
        hub.publish(json!({ "type": "done", "conversationId": cid }));
        assert_eq!(hub.conversations()[0]["approvals"], 0);
        assert_eq!(hub.history(&cid).unwrap().last().unwrap()["origin"], "caducada");
        assert!(matches!(hub.answer("a9", true, false, "escritorio"), Err(HubError::NotPending)));
        let p = &hub.projects()[0];
        assert_eq!(p["tasks"].as_array().unwrap().len(), 2);
        assert_eq!(p["progress"], 50);
        assert_eq!(p["forYou"][0]["pregunta"], "¿Stripe o PayPal?");
        assert_eq!(p["forYou"][0]["conversationId"], cid.as_str());
        // Sobrevive a un reinicio, y una conversación nueva en esa carpeta trabaja con su objetivo.
        drop(hub);
        let (hub, mut rx) = Hub::with_store(dir.join("conversacion.jsonl"));
        assert_eq!(hub.projects()[0]["progress"], 50);
        hub.prompt("Sigue con los pagos", None, Some("D:\\t\\"), "movil").unwrap();
        assert_eq!(rx.try_recv().unwrap()["project"]["tasks"].as_array().unwrap().len(), 2);
        hub.set_goal("D:\\t", "Tienda de cuadros con pagos").unwrap();
        assert_eq!(hub.projects()[0]["goal"], "Tienda de cuadros con pagos");
        assert_eq!(hub.set_goal("D:\\otra", "x"), Err(HubError::NoProject));
        // Aprobar el plan: sale del modo plan y Alfred empieza en la conversación indicada.
        assert_eq!(hub.projects()[0]["plan"], true);
        while rx.try_recv().is_ok() {}
        let cid = hub.conversations()[0]["id"].as_str().unwrap().to_owned();
        reply(&hub, &cid, &[json!({ "type": "done" })]);
        hub.approve_plan("D:\\t", Some(&cid), "escritorio").unwrap();
        let sent = rx.try_recv().unwrap();
        assert!(sent["text"].as_str().unwrap().starts_with("Apruebo el plan"));
        assert_eq!(sent["project"]["plan"], false);
        assert_eq!(hub.projects()[0]["plan"], false);
        // Quitar el proyecto: sus conversaciones se archivan (no se borran) y desaparecen de la lista.
        let before = hub.conversations().len();
        assert_eq!(hub.remove_project("D:\\t"), Err(HubError::Busy), "no mientras Alfred trabaja");
        reply(&hub, &cid, &[json!({ "type": "done" })]);
        let n = hub.remove_project("D:\\t").unwrap();
        assert!(n >= 1);
        assert_eq!(hub.conversations().len(), before - n);
        assert!(hub.projects().is_empty());
        assert!(dir.join("conversaciones").join("archivo").join(format!("{cid}.jsonl")).exists());
        assert_eq!(hub.archive(&cid), Err(HubError::NoConversation));
    }
}
