//! El único punto de verdad de Excubia: reparte cada evento del agente a la ventana y a los móviles, y
//! lleva al agente lo que piden. Cada proyecto (carpeta concedida) tiene su propia conversación, guardada
//! en disco, como los chats de ChatGPT: cambiar de proyecto no borra nada. Alfred trabaja en un proyecto a
//! la vez; mientras, se puede mirar otro. Las decisiones que Alfred deja pendientes quedan en su proyecto
//! hasta que la persona responde. La primera respuesta a una tarjeta es la que vale.

use std::collections::{HashMap, HashSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc};

const HISTORY_LIMIT: usize = 1000;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum HubError {
    #[error("esa tarjeta ya se respondió o ya no existe")]
    NotPending,
    #[error("no hay carpeta: elige una en el escritorio primero")]
    NoFolder,
    #[error("el agente no está disponible")]
    AgentGone,
    #[error("Alfred está trabajando en otro proyecto ({0}); espera a que termine o páralo")]
    Busy(String),
}

#[derive(Default)]
struct State {
    /// La conversación del proyecto que se está mirando.
    history: Vec<Value>,
    pending: HashSet<String>,
    /// Proyecto que se está mirando (en el PC y en los móviles a la vez).
    folder: Option<String>,
    /// Proyecto en el que Alfred está trabajando ahora, si hay un turno abierto.
    run: Option<String>,
    /// Sesión del motor por proyecto, para continuar la conversación.
    sessions: HashMap<String, String>,
    grants: Option<Value>,
    model: Option<String>,
    /// Modo de permisos: `importante` (predeterminado) o `libre`.
    mode: Option<String>,
    /// Motor: `claude` (predeterminado), `opencode`, `antigravity` o `chatgpt`.
    engine: Option<String>,
}

pub struct Hub {
    events: broadcast::Sender<Value>,
    inbound: mpsc::UnboundedSender<Value>,
    state: Mutex<State>,
    /// Carpeta con una conversación por proyecto (`<huella>.jsonl`, la primera línea dice de qué carpeta es).
    dir: Option<PathBuf>,
}

/// Eventos que no forman parte de la conversación: ni se guardan ni se repiten a quien llega tarde.
fn is_noise(kind: Option<&str>) -> bool {
    matches!(kind, Some("ready") | Some("grants") | Some("device_paired") | Some("context") | Some("models") | Some("project"))
}

fn key(folder: &str) -> String {
    folder.trim_end_matches(['\\', '/']).to_lowercase()
}

/// Huella estable de la carpeta para el nombre del archivo (FNV-1a de 64 bits).
fn fingerprint(folder: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in key(folder).bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}

fn kind(e: &Value) -> Option<&str> {
    e.get("type").and_then(Value::as_str)
}

/// Decisiones que siguen esperando a la persona en una conversación.
fn pending_decisions(history: &[Value]) -> Vec<Value> {
    let answered: HashSet<&str> = history.iter().filter(|e| kind(e) == Some("decision_answered")).filter_map(|e| e.get("id").and_then(Value::as_str)).collect();
    history.iter().filter(|e| kind(e) == Some("decision") && e.get("id").and_then(Value::as_str).is_some_and(|id| !answered.contains(id))).cloned().collect()
}

impl Hub {
    /// El receptor es lo que hay que escribir al agente, en orden.
    pub fn new() -> (Self, mpsc::UnboundedReceiver<Value>) {
        let (events, _) = broadcast::channel(512);
        let (inbound, rx) = mpsc::unbounded_channel();
        (Self { events, inbound, state: Mutex::default(), dir: None }, rx)
    }

    /// Como `new`, pero guarda una conversación por proyecto en la carpeta `proyectos` junto a `legacy`.
    /// Si existe `legacy` (la conversación única de versiones anteriores), pasa a su proyecto.
    pub fn with_store(legacy: PathBuf) -> (Self, mpsc::UnboundedReceiver<Value>) {
        let (mut hub, rx) = Self::new();
        let dir = legacy.with_file_name("proyectos");
        let _ = std::fs::create_dir_all(&dir);
        hub.dir = Some(dir);
        let old = std::fs::read_to_string(&legacy).unwrap_or_default();
        let events: Vec<Value> = old.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
        let folder = events.iter().rev().find(|e| kind(e) == Some("user")).and_then(|e| e.get("folder")).and_then(Value::as_str).map(str::to_owned);
        if let Some(f) = &folder {
            if let Some(path) = hub.file(f) {
                if !path.exists() {
                    for e in &events {
                        hub.save(f, e);
                    }
                }
            }
            let _ = std::fs::rename(&legacy, legacy.with_extension("jsonl.migrado"));
            hub.view(f, false);
        }
        (hub, rx)
    }

    fn file(&self, folder: &str) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.join(format!("{}.jsonl", fingerprint(folder))))
    }

    fn save(&self, folder: &str, event: &Value) {
        let Some(path) = self.file(folder) else { return };
        let new = !path.exists();
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            if new {
                let _ = writeln!(f, "{}", json!({ "type": "project", "folder": folder }));
            }
            let _ = writeln!(f, "{event}");
        }
    }

    /// La conversación guardada de un proyecto.
    fn load(&self, folder: &str) -> Vec<Value> {
        let Some(path) = self.file(folder) else { return Vec::new() };
        let text = std::fs::read_to_string(path).unwrap_or_default();
        let mut events: Vec<Value> = text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|e| !is_noise(kind(e))).collect();
        let over = events.len().saturating_sub(HISTORY_LIMIT);
        events.drain(..over);
        events
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Pasa a mirar otro proyecto: carga su conversación y, si `announce`, la manda de nuevo a todos.
    fn view(&self, folder: &str, announce: bool) {
        let mut history = self.load(folder);
        let running_here = self.lock().run.as_deref().is_some_and(|r| key(r) == key(folder));
        // Si Excubia se cerró a medias en ese proyecto, las tarjetas de entonces ya no valen.
        let last = history.last().and_then(kind);
        if !running_here && !matches!(last, None | Some("done") | Some("exited") | Some("engine_error") | Some("decision") | Some("decision_answered")) {
            let cut = json!({ "type": "exited" });
            self.save(folder, &cut);
            history.push(cut);
        }
        {
            let mut s = self.lock();
            if let Some(id) = history.iter().rev().find(|e| kind(e) == Some("session")).and_then(|e| e.get("sessionId")).and_then(Value::as_str) {
                s.sessions.entry(key(folder)).or_insert_with(|| id.to_owned());
            }
            s.folder = Some(folder.to_owned());
            s.history = history.clone();
        }
        if announce {
            let _ = self.events.send(json!({ "type": "project", "folder": folder }));
            for e in history {
                let _ = self.events.send(e);
            }
        }
    }

    /// Un evento salido del agente (o del propio hub) para todos. Va a la conversación del proyecto donde
    /// trabaja Alfred, aunque se esté mirando otro.
    pub fn publish(&self, event: Value) {
        let mut event = event;
        let mut visible = true;
        {
            let mut s = self.lock();
            let k = kind(&event).map(str::to_owned);
            let target = s.run.clone().or_else(|| s.folder.clone());
            match k.as_deref() {
                Some("approval_request") => {
                    if let Some(id) = event.get("id").and_then(Value::as_str) {
                        s.pending.insert(id.to_owned());
                    }
                }
                Some("session") => {
                    if let (Some(t), Some(id)) = (&target, event.get("sessionId").and_then(Value::as_str)) {
                        s.sessions.insert(key(t), id.to_owned());
                    }
                }
                Some("done") | Some("exited") => s.pending.clear(),
                _ => {}
            }
            if k.as_deref() == Some("grants") {
                s.grants = Some(event.clone());
            } else if !is_noise(k.as_deref()) {
                if let Some(t) = &target {
                    event["_proyecto"] = json!(t);
                    visible = s.folder.as_deref().is_some_and(|f| key(f) == key(t));
                    if visible {
                        s.history.push(event.clone());
                        let over = s.history.len().saturating_sub(HISTORY_LIMIT);
                        s.history.drain(..over);
                    }
                }
                drop(s);
                if let Some(t) = &target {
                    self.save(t, &event);
                }
                s = self.lock();
            }
            if matches!(k.as_deref(), Some("done") | Some("exited")) {
                s.run = None;
            }
        }
        // Lo de otro proyecto no se pinta en la conversación que se mira, pero sí avisa (lista de proyectos).
        if !visible {
            let _ = self.events.send(json!({ "type": "project_activity", "folder": event["_proyecto"], "event": kind(&event) }));
            return;
        }
        let _ = self.events.send(event);
    }

    /// Lo ya ocurrido en el proyecto que se mira y el canal de lo que vendrá, sin huecos entre ambos.
    pub fn subscribe(&self) -> (Vec<Value>, broadcast::Receiver<Value>) {
        let s = self.lock();
        let rx = self.events.subscribe();
        // Primero, dónde se está trabajando (aunque la conversación aún no haya empezado).
        let mut snapshot = vec![json!({ "type": "context", "folder": s.folder })];
        snapshot.extend(s.history.iter().cloned());
        if let Some(g) = &s.grants {
            snapshot.push(g.clone());
        }
        (snapshot, rx)
    }

    /// Modelo para los próximos mensajes (`sonnet`, `opus`); sin él, el predeterminado.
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

    /// Motor para los próximos mensajes: `claude`, `opencode`, `antigravity` o `chatgpt`.
    pub fn set_engine(&self, engine: Option<&str>) {
        self.lock().engine = engine.filter(|e| matches!(*e, "claude" | "opencode" | "antigravity" | "chatgpt")).map(str::to_owned);
    }

    pub fn engine(&self) -> String {
        self.lock().engine.clone().unwrap_or_else(|| "claude".to_owned())
    }

    /// Si una carpeta está entre las concedidas (según la última lista que mandó el agente).
    pub fn is_granted(&self, folder: &str) -> bool {
        self.lock().grants.as_ref().and_then(|g| g.get("grants")).and_then(Value::as_array).is_some_and(|list| {
            list.iter().filter_map(|g| g.get("folder").and_then(Value::as_str)).any(|f| key(f) == key(folder))
        })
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

    pub fn folder(&self) -> Option<String> {
        self.lock().folder.clone()
    }

    /// La carpeta de la última conversación, recordada entre arranques: el móvil sigue en ella.
    pub fn set_folder(&self, folder: &str) {
        if self.lock().folder.is_none() {
            self.view(folder, false);
        }
    }

    /// Mirar otro proyecto, sin pedir nada al agente. Alfred puede seguir trabajando en el anterior.
    pub fn select(&self, folder: &str) {
        let same = self.lock().folder.as_deref().is_some_and(|f| key(f) == key(folder));
        if !same {
            self.view(folder, true);
        }
    }

    /// Pedir algo al agente. Sin carpeta se usa el proyecto que se mira.
    pub fn prompt(&self, text: &str, folder: Option<&str>, origin: &str) -> Result<(), HubError> {
        let folder = folder.map(str::to_owned).or_else(|| self.lock().folder.clone()).ok_or(HubError::NoFolder)?;
        if let Some(r) = self.lock().run.clone() {
            if key(&r) != key(&folder) {
                return Err(HubError::Busy(Path::new(&r).file_name().map_or(r.clone(), |n| n.to_string_lossy().into_owned())));
            }
        }
        self.select(&folder);
        let (session_id, model, mode, engine) = {
            let mut s = self.lock();
            s.run = Some(folder.clone());
            (s.sessions.get(&key(&folder)).cloned(), s.model.clone(), s.mode.clone(), s.engine.clone())
        };
        self.publish(json!({ "type": "user", "text": text, "origin": origin, "folder": folder }));
        let mut msg = json!({ "type": "prompt", "text": text, "folder": folder });
        if let Some(id) = session_id {
            msg["sessionId"] = json!(id);
        }
        if let Some(m) = model {
            msg["model"] = json!(m);
        }
        if let Some(m) = mode {
            msg["mode"] = json!(m);
        }
        if let Some(e) = engine {
            msg["engine"] = json!(e);
        }
        self.inbound.send(msg).map_err(|_| HubError::AgentGone)
    }

    /// Responder una tarjeta. Solo vale la primera respuesta.
    pub fn answer(&self, id: &str, allow: bool, always: bool, origin: &str) -> Result<(), HubError> {
        if !self.lock().pending.remove(id) {
            return Err(HubError::NotPending);
        }
        self.inbound
            .send(json!({ "type": "approval", "id": id, "allow": allow, "always": always }))
            .map_err(|_| HubError::AgentGone)?;
        self.publish(json!({ "type": "approval_answered", "id": id, "allow": allow, "origin": origin }));
        Ok(())
    }

    /// Responder una decisión pendiente del proyecto que se mira: queda anotada y Alfred la recibe.
    pub fn decide(&self, id: &str, answer: &str, origin: &str) -> Result<(), HubError> {
        let (folder, question) = {
            let s = self.lock();
            let folder = s.folder.clone().ok_or(HubError::NoFolder)?;
            let q = pending_decisions(&s.history)
                .into_iter()
                .find(|d| d.get("id").and_then(Value::as_str) == Some(id))
                .and_then(|d| d.get("pregunta").and_then(Value::as_str).map(str::to_owned))
                .ok_or(HubError::NotPending)?;
            if let Some(r) = &s.run {
                if key(r) != key(&folder) {
                    return Err(HubError::Busy(Path::new(r).file_name().map_or(r.clone(), |n| n.to_string_lossy().into_owned())));
                }
            }
            (folder, q)
        };
        {
            // Se anota en el proyecto que se mira (aún no hay turno abierto en él).
            let mut s = self.lock();
            let e = json!({ "type": "decision_answered", "id": id, "respuesta": answer, "origin": origin, "_proyecto": folder });
            s.history.push(e.clone());
            drop(s);
            self.save(&folder, &e);
            let _ = self.events.send(e);
        }
        self.prompt(&format!("Mi decisión sobre «{question}»: {answer}"), Some(&folder), origin)
    }

    /// Quitar una decisión que sobra (ya decidida o que no procede) sin mandarle nada a Alfred.
    pub fn dismiss(&self, id: &str, origin: &str) -> Result<(), HubError> {
        let folder = {
            let s = self.lock();
            let folder = s.folder.clone().ok_or(HubError::NoFolder)?;
            if !pending_decisions(&s.history).iter().any(|d| d.get("id").and_then(Value::as_str) == Some(id)) {
                return Err(HubError::NotPending);
            }
            folder
        };
        let e = json!({ "type": "decision_answered", "id": id, "descartada": true, "origin": origin, "_proyecto": folder });
        self.lock().history.push(e.clone());
        self.save(&folder, &e);
        let _ = self.events.send(e);
        Ok(())
    }

    /// Los proyectos (carpetas concedidas y conversaciones guardadas), con lo que espera a la persona.
    pub fn projects(&self) -> Vec<Value> {
        let (grants, view, run) = {
            let s = self.lock();
            let grants: Vec<String> = s
                .grants
                .as_ref()
                .and_then(|g| g.get("grants"))
                .and_then(Value::as_array)
                .map(|l| l.iter().filter_map(|g| g.get("folder").and_then(Value::as_str).map(str::to_owned)).collect())
                .unwrap_or_default();
            (grants, s.folder.clone(), s.run.clone())
        };
        let mut folders: Vec<String> = Vec::new();
        let mut seen = HashSet::new();
        for f in grants {
            if seen.insert(key(&f)) {
                folders.push(f);
            }
        }
        if let Some(dir) = &self.dir {
            for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                let first = std::fs::read_to_string(entry.path()).ok().and_then(|t| t.lines().next().map(str::to_owned));
                if let Some(f) = first.and_then(|l| serde_json::from_str::<Value>(&l).ok()).and_then(|e| e.get("folder").and_then(Value::as_str).map(str::to_owned)) {
                    if seen.insert(key(&f)) {
                        folders.push(f);
                    }
                }
            }
        }
        let mut out: Vec<Value> = folders
            .into_iter()
            .map(|f| {
                let history = self.load(&f);
                let decisions = pending_decisions(&history);
                let last = history.iter().rev().find(|e| kind(e) == Some("text")).and_then(|e| e.get("text")).and_then(Value::as_str).map(|t| t.chars().take(140).collect::<String>());
                let updated = self
                    .file(&f)
                    .and_then(|p| std::fs::metadata(p).ok())
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_secs());
                json!({
                    "folder": f,
                    "name": Path::new(&f).file_name().map_or(f.clone(), |n| n.to_string_lossy().into_owned()),
                    "current": view.as_deref().is_some_and(|v| key(v) == key(&f)),
                    "running": run.as_deref().is_some_and(|r| key(r) == key(&f)),
                    "pending": decisions.len(),
                    "decisions": decisions,
                    "last": last,
                    "updated": updated,
                })
            })
            .collect();
        out.sort_by(|a, b| b["updated"].as_u64().cmp(&a["updated"].as_u64()));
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

    #[test]
    fn the_conversation_survives_a_restart() {
        let path = temp_store("restart");
        {
            let (hub, _rx) = Hub::with_store(path.clone());
            hub.prompt("hola", Some("D:\\a"), "movil").unwrap();
            hub.publish(json!({ "type": "session", "sessionId": "s1" }));
            hub.publish(json!({ "type": "text", "text": "Voy" }));
            hub.publish(json!({ "type": "done" }));
        }
        let (hub, mut rx) = Hub::with_store(path.clone());
        hub.set_folder("D:\\a");
        assert_eq!(kinds(&hub.subscribe().0), ["context", "user", "session", "text", "done"]);
        hub.prompt("sigue", None, "movil").unwrap();
        let msg = rx.try_recv().unwrap();
        assert_eq!((msg["folder"].as_str(), msg["sessionId"].as_str()), (Some("D:\\a"), Some("s1")));
    }

    #[test]
    fn the_old_single_conversation_moves_to_its_project() {
        let path = temp_store("migrate");
        std::fs::write(&path, "{\"type\":\"user\",\"text\":\"hola\",\"folder\":\"D:\\\\a\"}\n{\"type\":\"session\",\"sessionId\":\"s0\"}\n{\"type\":\"done\"}\n").unwrap();
        let (hub, mut rx) = Hub::with_store(path.clone());
        assert!(!path.exists());
        assert_eq!(kinds(&hub.subscribe().0), ["context", "user", "session", "done"]);
        hub.prompt("sigue", None, "pc").unwrap();
        assert_eq!(rx.try_recv().unwrap()["sessionId"], json!("s0"));
    }

    #[test]
    fn a_turn_cut_by_closing_excubia_is_closed_on_restart() {
        let path = temp_store("cut");
        {
            let (hub, _rx) = Hub::with_store(path.clone());
            hub.prompt("sube", Some("D:\\a"), "movil").unwrap();
            hub.publish(json!({ "type": "approval_request", "id": "a1" }));
        }
        let (hub, _rx) = Hub::with_store(path.clone());
        hub.set_folder("D:\\a");
        assert_eq!(hub.subscribe().0.last().unwrap()["type"], json!("exited"));
        assert_eq!(hub.answer("a1", true, false, "movil"), Err(HubError::NotPending));
    }

    #[test]
    fn each_project_keeps_its_own_conversation() {
        let path = temp_store("projects");
        let (hub, mut rx) = Hub::with_store(path);
        hub.prompt("hola", Some("D:\\a"), "pc").unwrap();
        hub.publish(json!({ "type": "session", "sessionId": "s1" }));
        hub.publish(json!({ "type": "done" }));
        hub.prompt("otra", Some("D:\\b"), "pc").unwrap();
        let _ = rx.try_recv();
        assert!(rx.try_recv().unwrap().get("sessionId").is_none(), "b empieza su propia sesión");
        hub.publish(json!({ "type": "done" }));
        hub.select("D:\\a");
        assert_eq!(kinds(&hub.subscribe().0), ["context", "user", "session", "done"], "a sigue intacta");
        hub.prompt("sigue", None, "pc").unwrap();
        assert_eq!(rx.try_recv().unwrap()["sessionId"], json!("s1"));
    }

    #[test]
    fn alfred_works_in_one_project_while_another_is_viewed() {
        let path = temp_store("busy");
        let (hub, _rx) = Hub::with_store(path);
        hub.prompt("trabaja", Some("D:\\a"), "pc").unwrap();
        hub.select("D:\\b");
        // Lo que hace Alfred en «a» no se pinta en «b», pero se guarda en «a».
        hub.publish(json!({ "type": "text", "text": "en a" }));
        assert_eq!(kinds(&hub.subscribe().0), ["context"]);
        assert!(matches!(hub.prompt("x", Some("D:\\b"), "pc"), Err(HubError::Busy(_))));
        hub.publish(json!({ "type": "done" }));
        hub.select("D:\\a");
        assert_eq!(kinds(&hub.subscribe().0), ["context", "user", "text", "done"]);
        hub.prompt("ahora b", Some("D:\\b"), "pc").unwrap();
    }

    #[test]
    fn decisions_wait_in_their_project_until_answered() {
        let path = temp_store("decisions");
        let (hub, mut rx) = Hub::with_store(path);
        hub.publish(json!({ "type": "grants", "grants": [{ "folder": "D:\\ie", "rules": [] }, { "folder": "D:\\b", "rules": [] }] }));
        hub.prompt("revisa", Some("D:\\ie"), "pc").unwrap();
        hub.publish(json!({ "type": "decision", "id": "d1", "pregunta": "¿Aplico las migraciones en remoto?", "opciones": ["Sí", "Todavía no"] }));
        hub.publish(json!({ "type": "done" }));
        let ie = hub.projects().into_iter().find(|p| p["name"] == json!("ie")).unwrap();
        assert_eq!(ie["pending"], json!(1));
        hub.select("D:\\b");
        assert_eq!(hub.decide("d1", "Sí", "movil"), Err(HubError::NotPending), "solo en el proyecto que se mira");
        hub.select("D:\\ie");
        while rx.try_recv().is_ok() {}
        hub.decide("d1", "Todavía no", "movil").unwrap();
        assert_eq!(rx.try_recv().unwrap()["text"], json!("Mi decisión sobre «¿Aplico las migraciones en remoto?»: Todavía no"));
        assert_eq!(hub.projects().into_iter().find(|p| p["name"] == json!("ie")).unwrap()["pending"], json!(0));
        assert_eq!(hub.decide("d1", "Sí", "pc"), Err(HubError::NotPending));
    }

    #[test]
    fn a_decision_that_is_not_needed_can_be_dismissed_without_telling_alfred() {
        let path = temp_store("dismiss");
        let (hub, mut rx) = Hub::with_store(path);
        hub.prompt("revisa", Some("D:\\ie"), "pc").unwrap();
        hub.publish(json!({ "type": "decision", "id": "d1", "pregunta": "¿Restauro el respaldo?", "opciones": [] }));
        hub.publish(json!({ "type": "done" }));
        while rx.try_recv().is_ok() {}
        hub.dismiss("d1", "pc").unwrap();
        assert!(rx.try_recv().is_err(), "a Alfred no le llega nada");
        assert_eq!(hub.projects()[0]["pending"], json!(0));
        assert_eq!(hub.dismiss("d1", "pc"), Err(HubError::NotPending));
    }

    #[test]
    fn the_first_answer_wins() {
        let (hub, mut rx) = Hub::new();
        hub.publish(json!({ "type": "approval_request", "id": "a1" }));
        assert_eq!(hub.answer("a1", true, false, "movil"), Ok(()));
        assert_eq!(hub.answer("a1", false, false, "escritorio"), Err(HubError::NotPending));
        assert_eq!(rx.try_recv().unwrap()["allow"], json!(true));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn a_late_subscriber_sees_the_conversation_so_far() {
        let (hub, _rx) = Hub::new();
        hub.prompt("hola", Some("D:\\a"), "escritorio").unwrap();
        hub.publish(json!({ "type": "text", "text": "Voy" }));
        assert_eq!(kinds(&hub.subscribe().0), ["context", "user", "text"]);
    }

    #[test]
    fn the_phone_continues_in_the_last_folder_and_session() {
        let (hub, mut rx) = Hub::new();
        assert_eq!(hub.prompt("x", None, "movil"), Err(HubError::NoFolder));
        hub.prompt("hola", Some("D:\\a"), "escritorio").unwrap();
        hub.publish(json!({ "type": "session", "sessionId": "s1" }));
        hub.prompt("sigue", None, "movil").unwrap();
        let _ = rx.try_recv();
        let second = rx.try_recv().unwrap();
        assert_eq!(second["folder"], json!("D:\\a"));
        assert_eq!(second["sessionId"], json!("s1"));
    }

    #[test]
    fn the_engine_goes_with_each_prompt() {
        let (hub, mut rx) = Hub::new();
        hub.set_engine(Some("opencode"));
        hub.prompt("a", Some("D:/p"), "pc").unwrap();
        assert_eq!(rx.try_recv().unwrap()["engine"], json!("opencode"));
        hub.set_engine(Some("otro"));
        assert_eq!(hub.engine(), "claude");
    }

    #[test]
    fn the_permission_mode_goes_with_each_prompt() {
        let (hub, mut rx) = Hub::new();
        hub.prompt("a", Some("D:/p"), "pc").unwrap();
        assert!(rx.try_recv().unwrap().get("mode").is_none());
        hub.set_mode(Some("libre"));
        hub.prompt("b", Some("D:/p"), "pc").unwrap();
        assert_eq!(rx.try_recv().unwrap()["mode"], json!("libre"));
        hub.set_mode(Some("otra cosa"));
        assert_eq!(hub.mode(), "importante");
    }

    #[test]
    fn the_chosen_model_goes_with_each_prompt() {
        let (hub, mut rx) = Hub::new();
        hub.set_model(Some("opus"));
        hub.prompt("hola", Some("D:\\a"), "escritorio").unwrap();
        assert_eq!(rx.try_recv().unwrap()["model"], json!("opus"));
        hub.set_model(None);
        hub.prompt("hola", None, "movil").unwrap();
        assert!(rx.try_recv().unwrap().get("model").is_none());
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
    fn the_remembered_folder_lets_the_phone_start() {
        let (hub, mut rx) = Hub::new();
        hub.set_folder("D:\\recordada");
        hub.prompt("hola", None, "movil").unwrap();
        assert_eq!(rx.try_recv().unwrap()["folder"], json!("D:\\recordada"));
    }
}
