//! Une las tres partes: el proceso del agente (`agent/`), el hub (un solo punto de verdad) y el servidor
//! del móvil. Lo que escribe el agente va al hub, y el hub lo reparte a la ventana (evento `agent`) y a
//! los móviles. Lo que piden la ventana o el móvil pasa por el hub y llega al agente por stdin.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};

use excubia_server::{Hub, ServerHandle, DEFAULT_PORT};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct AgentState {
    hub: OnceLock<Arc<Hub>>,
    /// Vista previa de páginas en 127.0.0.1 (solo este PC, solo lectura).
    preview: OnceLock<excubia_server::preview::Preview>,
    server: OnceLock<ServerHandle>,
    last_folder: OnceLock<PathBuf>,
    model_file: OnceLock<PathBuf>,
    mode_file: OnceLock<PathBuf>,
    judge_file: OnceLock<PathBuf>,
    /// «no» si la persona apagó los avisos de escritorio.
    notify_file: OnceLock<PathBuf>,
    engine_file: OnceLock<PathBuf>,
    movil_dir: OnceLock<PathBuf>,
    starting: tokio::sync::Mutex<()>,
    /// La ventana de inicio de sesión abierta, para cerrarla en cuanto se guarda el token.
    login: Mutex<Option<Child>>,
}

/// En desarrollo el agente vive en `<repo>/agent/src/main.ts`; `EXCUBIA_AGENT` lo sobrescribe.
pub fn agent_script(manifest_dir: &Path) -> PathBuf {
    std::env::var_os("EXCUBIA_AGENT")
        .map(PathBuf::from)
        .unwrap_or_else(|| manifest_dir.join("..").join("..").join("agent").join("src").join("main.ts"))
}

/// Una línea del agente se reenvía solo si es JSON con tipo; lo demás (avisos de Node) se descarta.
pub fn parse_line(line: &str) -> Option<Value> {
    serde_json::from_str::<Value>(line.trim()).ok().filter(|v| v.get("type").is_some())
}

/** Cómo arrancar el agente: en la app instalada, el ejecutable que va al lado (con su motor);
 * en desarrollo, `node` sobre el código del repo. */
#[derive(Clone)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<PathBuf>,
    pub dir: PathBuf,
    pub claude: Option<PathBuf>,
}

pub fn launch(installed_agent: Option<PathBuf>, claude: Option<PathBuf>, manifest_dir: &Path) -> Launch {
    match installed_agent.filter(|p| p.exists()) {
        Some(agent) => Launch {
            dir: agent.parent().map(Path::to_path_buf).unwrap_or_default(),
            program: agent,
            args: vec![],
            claude: claude.filter(|p| p.exists()),
        },
        None => {
            let script = agent_script(manifest_dir);
            Launch {
                dir: script.parent().and_then(Path::parent).map(Path::to_path_buf).unwrap_or_default(),
                program: PathBuf::from("node"),
                args: vec![PathBuf::from("--experimental-strip-types"), script],
                claude: None,
            }
        }
    }
}

fn spawn_agent(data_dir: &Path, how: &Launch, hub: Arc<Hub>) -> Result<(Child, ChildStdin), String> {
    let mut command = Command::new(&how.program);
    command.args(&how.args).current_dir(&how.dir);
    if let Some(claude) = &how.claude {
        command.env("EXCUBIA_CLAUDE_EXE", claude);
    }
    if let Some(credential) = crate::claude_auth::load() {
        let (name, value) = credential.env();
        command.env(name, value);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: sin consola suelta
    }
    let mut child = command
        // Datos propios del Excubia nuevo; nunca los del viejo (dev.excubia.desktop).
        .env("EXCUBIA_DATA_DIR", data_dir)
        // Los motores que instala Excubia: el agente los usa si existen (si no, los del PATH).
        .env("EXCUBIA_CODEX", crate::engines::managed_exe(data_dir, "chatgpt").unwrap_or_default())
        .env("EXCUBIA_OPENCODE", crate::engines::managed_exe(data_dir, "opencode").unwrap_or_default())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("No se pudo arrancar el agente ({}): {e}", how.program.display()))?;
    let stdin = child.stdin.take().ok_or("sin stdin")?;
    let stdout = child.stdout.take().ok_or("sin stdout")?;
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(v) = parse_line(&line) {
                // El pase vigente de una integración: aparte, porque renovarlo va por internet y no puede parar lo demás.
                if v["type"] == "integration_key" {
                    let (hub, id) = (hub.clone(), v["id"].as_str().unwrap_or_default().to_owned());
                    std::thread::spawn(move || hub.answer_integration_key(&id));
                    continue;
                }
                hub.publish(v);
            }
        }
        hub.publish(json!({ "type": "exited" }));
    });
    Ok((child, stdin))
}

/// Arranca hub, servidor y los dos repartidores. Se llama una vez, al iniciar la app.
pub fn setup(app: &AppHandle) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let (hub, mut to_agent) = Hub::with_store(data_dir.join("conversacion.jsonl"));
    let hub = Arc::new(hub);
    // Dictado del celular: con ElevenLabs si la persona lo activó; si no, con el de este PC (local).
    let voice_dir = data_dir.clone();
    let voice_hub = Arc::downgrade(&hub);
    hub.set_transcriber(Arc::new(move |wav: &[u8]| {
        let cloud = voice_hub.upgrade().is_some_and(|h| h.integration_ready(crate::elevenlabs::ID));
        dictate(&voice_dir, cloud, wav, "es")
    }));
    // Claves de las integraciones: del almacén de Windows, solo al armar cada turno.
    hub.set_secrets(Arc::new(|id: &str| if let Some(p) = signin(id) { crate::oauth::access_token(p, id) } else { crate::integration_keys::load(id) }));
    hub.set_secret_check(Arc::new(|id: &str| if signin(id).is_some() { crate::oauth::connected(id) } else { crate::integration_keys::load(id).is_some() }));
    // Los pases de las cuentas se renuevan ya, para que el primer mensaje no espere por ellos.
    hub.screen().install(Arc::new(crate::screen::PcScreen::new(app.clone())), data_dir.join("pantalla.txt"));
    let early = hub.clone();
    std::thread::spawn(move || early.renew_integrations());
    let preview_app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok(p) = excubia_server::preview::Preview::start().await {
            let _ = preview_app.state::<AgentState>().preview.set(p);
        }
    });
    let state = app.state::<AgentState>();
    let _ = state.hub.set(hub.clone());
    // La última carpeta usada: la que se propone para una conversación nueva.
    let _ = state.last_folder.set(data_dir.join("ultima-carpeta.txt"));
    let model_file = data_dir.join("modelo.txt");
    hub.set_model(std::fs::read_to_string(&model_file).ok().as_deref().map(str::trim));
    let _ = state.model_file.set(model_file);
    let mode_file = data_dir.join("permisos.txt");
    hub.set_mode(std::fs::read_to_string(&mode_file).ok().as_deref().map(str::trim));
    let _ = state.mode_file.set(mode_file);
    let judge_file = data_dir.join("juez.txt");
    hub.set_judge(std::fs::read_to_string(&judge_file).ok().as_deref().map(str::trim));
    let _ = state.judge_file.set(judge_file);
    let notify_file = data_dir.join("avisos.txt");
    let _ = state.notify_file.set(notify_file.clone());
    let engine_file = data_dir.join("motor-elegido.txt");
    hub.set_engine(std::fs::read_to_string(&engine_file).ok().as_deref().map(str::trim));
    let _ = state.engine_file.set(engine_file);

    // Hub → ventana, y un aviso de escritorio cuando algo necesita a la persona y no está mirando.
    let (_, mut rx) = hub.subscribe();
    let window = app.clone();
    let notify_hub = hub.clone();
    tauri::async_runtime::spawn(async move {
        let mut notifier = crate::notify::Notifier::default();
        loop {
            let event = match rx.recv().await {
                Ok(e) => e,
                // Si la ventana se quedó atrás, se salta lo perdido; no deja de escuchar.
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            };
            if let Some(n) = notifier.notice(&event) {
                notify(&window, &notify_hub, &notify_file, &event, n);
            }
            let _ = window.emit("agent", event);
        }
    });

    crate::security::watch(app.clone());

    // Hub → agente: lo arranca la primera vez y si se cerró.
    let agent_hub = hub.clone();
    let agent_dir = data_dir.clone();
    let installed = std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join("excubia-agent.exe")));
    let engine_spec = app.path().resource_dir().ok().and_then(|d| crate::engine::EngineSpec::load(&d.join("motor.json")));
    let how = launch(installed, None, Path::new(env!("CARGO_MANIFEST_DIR")));
    std::thread::spawn(move || {
        let child: Mutex<Option<(Child, ChildStdin)>> = Mutex::new(None);
        while let Some(message) = to_agent.blocking_recv() {
            let mut guard = child.lock().expect("agent lock");
            // Tras conectar con Claude: el agente se reinicia para recibir la credencial nueva.
            if message.get("type").and_then(Value::as_str) == Some("__reiniciar") {
                if let Some((mut c, _)) = guard.take() {
                    let _ = c.kill();
                }
                continue;
            }
            let alive = guard.as_mut().is_some_and(|(c, _)| c.try_wait().ok().flatten().is_none());
            if !alive {
                // En la app instalada el motor se descarga la primera vez (con su hash comprobado).
                let mut how = how.clone();
                if how.args.is_empty() {
                    if let Some(spec) = &engine_spec {
                        let progress_hub = agent_hub.clone();
                        match crate::engine::ensure(spec, &agent_dir, |p| progress_hub.publish(json!({ "type": "engine_download", "percent": p }))) {
                            Ok(exe) => how.claude = Some(exe),
                            Err(e) => {
                                agent_hub.publish(json!({ "type": "engine_error", "error": {
                                    "kind": "motor", "titulo": "No se pudo preparar el motor de Claude",
                                    "queHacer": "Comprueba la conexión a internet y pulsa Reintentar.", "detalle": e } }));
                                continue;
                            }
                        }
                    }
                }
                match spawn_agent(&agent_dir, &how, agent_hub.clone()) {
                    Ok(c) => *guard = Some(c),
                    Err(e) => {
                        agent_hub.publish(json!({ "type": "engine_error", "error": {
                            "kind": "motor", "titulo": "No se pudo arrancar el agente",
                            "queHacer": "Comprueba que Node está instalado y vuelve a intentarlo.", "detalle": e } }));
                        continue;
                    }
                }
            }
            let (_, stdin) = guard.as_mut().expect("agent running");
            if writeln!(stdin, "{message}").and_then(|_| stdin.flush()).is_err() {
                *guard = None;
            }
        }
    });

    // El servidor del móvil solo arranca si ya hay un móvil emparejado (y Windows ya lo deja entrar por
    // redes privadas) o al ir a emparejar uno: así Windows nunca saca su aviso, que ofrece también las
    // redes públicas. Sin la regla, la pantalla Móvil pide «Permitir conexión del móvil».
    let movil_dir = data_dir.join("movil");
    let has_devices = std::fs::read_to_string(movil_dir.join("dispositivos.json")).is_ok_and(|t| t.contains("device_id"));
    let _ = state.movil_dir.set(movil_dir);
    if has_devices {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            // Preguntar a Windows lanza un programa: fuera del arranque de la ventana.
            if tauri::async_runtime::spawn_blocking(crate::firewall::firewall_ok).await.unwrap_or(false) {
                let _ = ensure_server(&app2.state::<AgentState>()).await;
            }
        });
    }

    // Al arrancar, que el agente mande la lista de carpetas.
    let _ = hub.send_raw(json!({ "type": "list_grants" }));
    Ok(())
}

pub(crate) fn hub(state: &State<'_, AgentState>) -> Result<Arc<Hub>, String> {
    state.hub.get().cloned().ok_or_else(|| "el núcleo aún no ha arrancado".to_owned())
}

/// Lo que pide la ventana: mensajes y respuestas pasan por el hub, como los del móvil.
#[tauri::command(async)]
pub fn agent_send(state: State<'_, AgentState>, message: Value) -> Result<(), String> {
    let hub = hub(&state)?;
    match message.get("type").and_then(Value::as_str) {
        Some("approval") => {
            let id = message["id"].as_str().unwrap_or_default();
            hub.answer_edited(id, message["allow"].as_bool().unwrap_or(false), message["always"].as_bool().unwrap_or(false), message.get("edit").cloned(), "escritorio")
                .map_err(|e| e.to_string())
        }
        _ => hub.send_raw(message).map_err(|e| e.to_string()),
    }
}

/// Modelo de Alfred: `sonnet` (predeterminado, más barato) u `opus` (trabajos grandes). Se guarda.
/// Con `conversation_id`, el de esa conversación; sin él, el de las nuevas.
#[tauri::command]
pub fn agent_model(state: State<'_, AgentState>, model: Option<String>, conversation_id: Option<String>) -> Result<String, String> {
    let hub = hub(&state)?;
    if let Some(m) = model {
        // Claude: `sonnet` u `opus`. Otros motores: «proveedor/modelo», como los lista el propio motor.
        let valid_other = !m.is_empty() && m.len() <= 120 && m.chars().all(|c| c.is_ascii_alphanumeric() || "/._-:".contains(c));
        let m = if valid_other { m.as_str() } else if m == "opus" { "opus" } else { "sonnet" };
        if let Some(c) = &conversation_id {
            hub.set_model_of(c, m);
        } else {
            hub.set_model(Some(m));
            if let Some(path) = state.model_file.get() {
                let _ = std::fs::write(path, m);
            }
        }
    }
    Ok(conversation_id.map_or_else(|| hub.model(), |c| hub.model_of(&c)).unwrap_or_else(|| "sonnet".to_owned()))
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Cada motor: si está instalado (y si lo instaló Excubia), si su cuenta está conectada y si Excubia puede
/// instalarlo. Pregunta a cada motor, así que corre fuera de la ventana.
#[tauri::command]
pub async fn engines_status(app: AppHandle) -> Result<Vec<Value>, String> {
    let dir = data_dir(&app)?;
    // Claude se descarga solo al abrir Excubia: «instalado» cuando ya está en disco (en desarrollo, el del PATH).
    let claude_ready = app.path().resource_dir().ok().and_then(|d| crate::engine::EngineSpec::load(&d.join("motor.json"))).map_or(true, |s| s.exe_in(&dir).exists());
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = vec![json!({ "engine": "claude", "installed": claude_ready, "connected": crate::claude_auth::load().is_some(), "installable": false })];
        for e in ["chatgpt", "opencode", "antigravity"] {
            let exe = crate::engines::find(&dir, e);
            let managed = crate::engines::managed_exe(&dir, e).is_some_and(|m| exe.as_ref() == Some(&m));
            let connected = exe.as_ref().is_some_and(|x| crate::engines::connected(e, x));
            let accounts = exe.as_ref().filter(|_| e == "opencode" && connected).map(|x| crate::engines::opencode_accounts(x)).unwrap_or_default();
            out.push(json!({ "engine": e, "accounts": accounts, "installed": exe.is_some(), "managed": managed, "connected": connected, "installable": crate::engines::package(e).is_some(),
                "version": crate::engines::package(e).map(|p| p.version) }));
        }
        out
    })
    .await
    .map_err(|e| e.to_string())
}

/// Instalar un motor desde su publicación oficial (hash comprobado). Avisa del progreso con «engine_install».
#[tauri::command]
pub async fn engine_install(app: AppHandle, engine: String) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let window = app.clone();
    let name = engine.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::engines::install(&dir, &engine, |pct| {
            let _ = window.emit("engine_install", json!({ "engine": name, "percent": pct }));
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(())
}

/// Conectar la cuenta de un motor: abre su inicio de sesión en el navegador.
#[tauri::command(async)]
pub fn engine_login(app: AppHandle, state: State<'_, AgentState>, engine: String) -> Result<(), String> {
    let exe = crate::engines::find(&data_dir(&app)?, &engine).ok_or("Primero instala ese motor.")?;
    let hub = hub(&state)?;
    let opener = app.clone();
    let refresh = json!({ "type": "engine_refresh", "engine": engine });
    crate::engines::login(&engine, &exe, move |url| {
        use tauri_plugin_opener::OpenerExt;
        let _ = opener.opener().open_url(url, None::<&str>);
    }, move || {
        let _ = hub.send_raw(refresh);
    })
}

/// Usar otra de las cuentas guardadas en Opencode.
#[tauri::command]
pub async fn opencode_switch(app: AppHandle, service: String, id: String) -> Result<(), String> {
    let exe = crate::engines::find(&data_dir(&app)?, "opencode").ok_or("Primero instala ese motor.")?;
    tauri::async_runtime::spawn_blocking(move || crate::engines::opencode_switch(&exe, &service, &id)).await.map_err(|e| e.to_string())?
}

/// Cerrar la sesión de la cuenta de un motor, para entrar con otra.
#[tauri::command]
pub async fn engine_logout(app: AppHandle, engine: String) -> Result<(), String> {
    let exe = crate::engines::find(&data_dir(&app)?, &engine).ok_or("Primero instala ese motor.")?;
    tauri::async_runtime::spawn_blocking(move || crate::engines::logout(&engine, &exe)).await.map_err(|e| e.to_string())?
}

/// Conectar un motor con una clave de API: Opencode (la de un proveedor: NVIDIA, OpenRouter…) o ChatGPT (la de
/// OpenAI). La clave se guarda en el propio motor, no en Excubia.
#[tauri::command]
pub async fn opencode_key(app: AppHandle, provider: String, key: String) -> Result<(), String> {
    let engine = if provider == "openai-codex" { "chatgpt" } else { "opencode" };
    let exe = crate::engines::find(&data_dir(&app)?, engine).ok_or("Primero instala ese motor.")?;
    tauri::async_runtime::spawn_blocking(move || {
        if engine == "chatgpt" { crate::engines::codex_key(&exe, &key) } else { crate::engines::opencode_key(&exe, &provider, &key) }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Mostrar un aviso si la persona no está mirando Excubia y no los apagó.
fn notify(app: &AppHandle, hub: &Hub, file: &Path, event: &Value, n: crate::notify::Notice) {
    use tauri_plugin_notification::NotificationExt;
    if std::fs::read_to_string(file).is_ok_and(|v| v.trim() == "no") {
        return;
    }
    let window = app.get_webview_window("main");
    if window.as_ref().is_some_and(|w| w.is_focused().unwrap_or(false) && !w.is_minimized().unwrap_or(false)) {
        return;
    }
    let cid = event.get("conversationId").and_then(Value::as_str).unwrap_or_default();
    let title = hub.conversations().into_iter().find(|c| c["id"] == cid).and_then(|c| c["title"].as_str().map(str::to_owned));
    let head = match title {
        Some(t) => format!("{} · {t}", n.head),
        None => n.head.to_owned(),
    };
    let _ = app.notification().builder().title(head).body(n.body).show();
    // Y la barra de tareas parpadea hasta que la persona vuelve.
    if let Some(w) = window {
        let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
}

/// Avisos de escritorio: `true` (predeterminado) o `false`. Se guarda.
#[tauri::command]
pub fn agent_notify(state: State<'_, AgentState>, on: Option<bool>) -> bool {
    let Some(path) = state.notify_file.get() else { return true };
    if let Some(on) = on {
        let _ = std::fs::write(path, if on { "si" } else { "no" });
    }
    std::fs::read_to_string(path).map_or(true, |v| v.trim() != "no")
}

/// Resumen en voz alta al terminar cada petición: apagado de fábrica. Lo lee el agente en cada turno.
#[tauri::command(async)]
pub fn voice_summary(app: AppHandle, on: Option<bool>) -> Result<bool, String> {
    let path = data_dir(&app)?.join("resumen-hablado.txt");
    if let Some(on) = on {
        std::fs::write(&path, if on { "si" } else { "no" }).map_err(|e| e.to_string())?;
    }
    Ok(std::fs::read_to_string(path).is_ok_and(|v| v.trim() == "si"))
}

/// El juez: `auto` (otro motor revisa cada trabajo y lo grave vuelve a Alfred), `avisar` (solo revisa) o `no`. Se guarda.
#[tauri::command]
pub fn agent_judge(state: State<'_, AgentState>, judge: Option<String>) -> Result<String, String> {
    let hub = hub(&state)?;
    if let Some(j) = judge {
        let j = match j.as_str() { "no" => "no", "avisar" => "avisar", _ => "auto" };
        hub.set_judge(Some(j));
        if let Some(path) = state.judge_file.get() {
            let _ = std::fs::write(path, j);
        }
    }
    Ok(hub.judge())
}

/// Modo de permisos de Alfred: `importante` (pregunta solo lo importante, predeterminado) o `libre`
/// (no pregunta salvo push, publicar, desplegar, escribir en remoto y leer secretos). Se guarda.
#[tauri::command]
pub fn agent_mode(state: State<'_, AgentState>, mode: Option<String>) -> Result<String, String> {
    let hub = hub(&state)?;
    if let Some(m) = mode {
        let m = if m == "libre" { "libre" } else { "importante" };
        hub.set_mode(Some(m));
        if let Some(path) = state.mode_file.get() {
            let _ = std::fs::write(path, m);
        }
    }
    Ok(hub.mode())
}

/// Motor de Alfred: `claude` (predeterminado), `opencode`, `antigravity` o `chatgpt`. Se guarda.
/// Con `conversation_id`, el de esa conversación; sin él, el de las nuevas.
#[tauri::command]
pub fn agent_engine(state: State<'_, AgentState>, engine: Option<String>, conversation_id: Option<String>) -> Result<String, String> {
    let hub = hub(&state)?;
    if let Some(e) = engine {
        let e = match e.as_str() {
            "opencode" => "opencode",
            "antigravity" => "antigravity",
            "chatgpt" => "chatgpt",
            _ => "claude",
        };
        if let Some(c) = conversation_id {
            hub.set_engine_of(&c, e);
            return Ok(hub.engine_of(&c));
        }
        // Al cambiar de motor, el modelo elegido era del anterior: se olvida (la ventana pone el que recuerda de este).
        if hub.engine() != e {
            hub.set_model(None);
            if let Some(path) = state.model_file.get() {
                let _ = std::fs::remove_file(path);
            }
        }
        hub.set_engine(Some(e));
        if let Some(path) = state.engine_file.get() {
            let _ = std::fs::write(path, e);
        }
    }
    Ok(conversation_id.map_or_else(|| hub.engine(), |c| hub.engine_of(&c)))
}

/// Escribir a Alfred: en una conversación que ya existe, o en una nueva dentro de `folder`. Devuelve su id.
/// Varias conversaciones pueden trabajar a la vez.
/// Fuera del hilo de la ventana: el primer mensaje arranca el agente y la dejaba congelada unos segundos.
#[tauri::command]
pub async fn conversation_send(app: AppHandle, text: String, conversation_id: Option<String>, folder: Option<String>) -> Result<String, String> {
    let state = app.state::<AgentState>();
    let hub = hub(&state)?;
    // Una conversación sin carpeta (folder vacío) no cambia la última carpeta usada.
    if let (Some(f), Some(path)) = (folder.as_deref().filter(|f| !f.trim().is_empty()), state.last_folder.get()) {
        let _ = std::fs::write(path, f);
    }
    tauri::async_runtime::spawn_blocking(move || hub.send(text.trim(), conversation_id.as_deref(), folder.as_deref(), "escritorio").map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// Pasa un WAV a texto. Con ElevenLabs activo, allí; si falla (sin internet, sin créditos), con el dictado de este PC.
fn dictate(dir: &std::path::Path, cloud: bool, wav: &[u8], lang: &str) -> Result<String, String> {
    if !cloud {
        return crate::voice::transcribe(dir, wav, lang);
    }
    crate::elevenlabs::transcribe(dir, wav, lang).or_else(|why| if crate::voice::usable(dir) { crate::voice::transcribe(dir, wav, lang) } else { Err(why) })
}

/// Lo que habla con ElevenLabs: solo si la persona lo activó, y fuera del hilo de la ventana.
async fn with_voice<T: Send + 'static>(app: &AppHandle, work: impl FnOnce(std::path::PathBuf) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    if !hub(&app.state::<AgentState>())?.integration_ready(crate::elevenlabs::ID) {
        return Err("Activa ElevenLabs en Integraciones.".into());
    }
    let dir = data_dir(app)?;
    tauri::async_runtime::spawn_blocking(move || work(dir)).await.map_err(|e| e.to_string())?
}

/// Si la voz va con ElevenLabs (activa y con clave).
#[tauri::command(async)]
pub fn voice_cloud(state: State<'_, AgentState>) -> Result<bool, String> {
    Ok(hub(&state)?.integration_ready(crate::elevenlabs::ID))
}

/// El pase de un solo uso para dictar en vivo.
#[tauri::command]
pub async fn voice_live_token(app: AppHandle) -> Result<String, String> {
    with_voice(&app, |dir| crate::elevenlabs::live_token(&dir)).await
}

/// Lee un trozo de texto en voz alta: audio en base64. `local`: `true`, con la voz de este PC aunque haya
/// ElevenLabs; `false`, si ElevenLabs falla se dice, sin cambiar de voz por su cuenta.
#[tauri::command]
pub async fn voice_speak(app: AppHandle, text: String, local: Option<bool>) -> Result<String, String> {
    use base64::Engine;
    let dir = data_dir(&app)?;
    let cloud = local != Some(true) && hub(&app.state::<AgentState>())?.integration_ready(crate::elevenlabs::ID);
    let fallback = local.is_none();
    let audio = tauri::async_runtime::spawn_blocking(move || {
        let local = || crate::voice::speak_local(&dir, &text);
        if !cloud {
            return local();
        }
        crate::elevenlabs::speak(&dir, &text).or_else(|why| if fallback && crate::voice::can_speak(&dir) { local() } else { Err(why) })
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(base64::engine::general_purpose::STANDARD.encode(audio))
}

/// Las voces de la cuenta y la elegida.
#[tauri::command]
pub async fn voice_list(app: AppHandle) -> Result<serde_json::Value, String> {
    if hub(&app.state::<AgentState>())?.integration_ready(crate::elevenlabs::ID) {
        return with_voice(&app, |dir| Ok(json!({ "nube": true, "voces": crate::elevenlabs::voices(&dir)?, "elegida": crate::elevenlabs::voice(&dir) }))).await;
    }
    let dir = data_dir(&app)?;
    let voices: Vec<_> = crate::voice::voice_names(&dir).into_iter().map(|(id, name)| json!({ "id": id, "nombre": name })).collect();
    Ok(json!({ "nube": false, "voces": voices, "elegida": crate::voice::voice(&dir).id() }))
}

/// Entrar con la cuenta de ElevenLabs en el navegador; al volver queda activa.
#[tauri::command]
pub async fn voice_signin(app: AppHandle) -> Result<Vec<serde_json::Value>, String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || crate::elevenlabs::sign_in(&dir)).await.map_err(|e| e.to_string())??;
    let state = app.state::<AgentState>();
    let hub = hub(&state)?;
    hub.set_integration(crate::elevenlabs::ID, true);
    Ok(with_accounts(hub.integrations()))
}

#[tauri::command(async)]
pub fn voice_choose(app: AppHandle, state: State<'_, AgentState>, id: String) -> Result<(), String> {
    let dir = data_dir(&app)?;
    if hub(&state)?.integration_ready(crate::elevenlabs::ID) { crate::elevenlabs::choose_voice(&dir, &id) } else { crate::voice::choose_voice(&dir, &id) }
}

/// Si el dictado está instalado en este PC.
#[tauri::command(async)]
pub fn voice_status(app: AppHandle) -> Result<&'static str, String> {
    let dir = data_dir(&app)?;
    Ok(if crate::voice::ready(&dir) { "listo" } else if crate::voice::usable(&dir) { "anterior" } else { "falta" })
}

/// Al empezar a grabar: carga ya el dictado de este PC, para que el texto salga al terminar de hablar.
#[tauri::command]
pub async fn voice_prepare(app: AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || crate::voice::prepare(&dir)).await.map_err(|e| e.to_string())
}

/// La persona no quiso la descarga: se queda la voz de Windows. Falso si no hay ninguna en español.
#[tauri::command(async)]
pub fn voice_speech_decline(app: AppHandle) -> Result<bool, String> {
    crate::voice::use_windows_voice(&data_dir(&app)?)
}

/// Si la voz elegida de este PC puede hablar ya.
#[tauri::command(async)]
pub fn voice_speech_status(app: AppHandle) -> Result<bool, String> {
    Ok(crate::voice::can_speak(&data_dir(&app)?))
}

/// Descarga la voz de este PC (~130 MB, con hash comprobado). Avisa del progreso con «voice_speech_install».
#[tauri::command]
pub async fn voice_speech_install(app: AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let runtime = app.path().resource_dir().map_err(|e| e.to_string())?.join("vcrt");
    let window = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::voice::install_speech(&dir, &runtime, |pct| {
        let _ = window.emit("voice_speech_install", json!({ "percent": pct }));
    }))
    .await
    .map_err(|e| e.to_string())?
}

/// Descarga el dictado (programa y modelo, ~700 MB, con hash comprobado). Avisa del progreso con «voice_install».
#[tauri::command]
pub async fn voice_install(app: AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let runtime = app.path().resource_dir().map_err(|e| e.to_string())?.join("vcrt");
    let window = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::voice::install(&dir, &runtime, |pct| {
        let _ = window.emit("voice_install", json!({ "percent": pct }));
    }))
    .await
    .map_err(|e| e.to_string())?
}

/// Transcribe lo dictado (WAV 16 kHz mono en base64): en este PC, o con ElevenLabs si está activo.
#[tauri::command]
pub async fn voice_transcribe(app: AppHandle, data: String, lang: Option<String>) -> Result<String, String> {
    use base64::Engine;
    let wav = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| "El audio llegó dañado.".to_owned())?;
    let dir = data_dir(&app)?;
    let cloud = hub(&app.state::<AgentState>())?.integration_ready(crate::elevenlabs::ID);
    tauri::async_runtime::spawn_blocking(move || dictate(&dir, cloud, &wav, lang.as_deref().unwrap_or("es")))
        .await
        .map_err(|e| e.to_string())?
}

/// Un adjunto pegado (por ejemplo una captura): llega en base64 y se guarda en `adjuntos/`.
#[tauri::command(async)]
pub fn attachment_save(state: State<'_, AgentState>, name: String, data: String) -> Result<Value, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| "El adjunto llegó dañado.".to_owned())?;
    let path = hub(&state)?.save_attachment(&name, &bytes)?;
    Ok(json!({ "path": path, "name": path.file_name().map(|n| n.to_string_lossy().into_owned()), "size": bytes.len() }))
}

/// Un adjunto elegido con el clip o arrastrado a la ventana: se copia a `adjuntos/` (el original no se toca).
#[tauri::command(async)]
pub fn attachment_import(state: State<'_, AgentState>, path: String) -> Result<Value, String> {
    let src = std::path::Path::new(&path);
    if src.is_dir() {
        return Err(format!("«{}» es una carpeta; adjunta archivos sueltos.", src.display()));
    }
    let max = excubia_server::attachments::MAX_BYTES;
    let size = std::fs::metadata(src).map_err(|e| format!("No pude leer «{}»: {e}", src.display()))?.len() as usize;
    if size > max {
        return Err(format!("«{}» pesa {} MB; el máximo es {} MB.", src.display(), size / (1024 * 1024), max / (1024 * 1024)));
    }
    let bytes = std::fs::read(src).map_err(|e| format!("No pude leer «{}»: {e}", src.display()))?;
    let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "adjunto".into());
    let saved = hub(&state)?.save_attachment(&name, &bytes)?;
    Ok(json!({ "path": saved, "name": saved.file_name().map(|n| n.to_string_lossy().into_owned()), "size": size }))
}

/// Todas las conversaciones (la más reciente primero), con sus decisiones pendientes.
#[tauri::command(async)]
pub fn conversations_list(state: State<'_, AgentState>) -> Result<Vec<Value>, String> {
    Ok(hub(&state)?.conversations())
}

/// Lo ocurrido en una conversación, para abrirla.
#[tauri::command(async)]
pub fn conversation_history(state: State<'_, AgentState>, id: String) -> Result<Vec<Value>, String> {
    hub(&state)?.history_view(&id).map_err(|e| e.to_string())
}

/// Parar una conversación.
#[tauri::command(async)]
pub fn conversation_stop(state: State<'_, AgentState>, id: String) -> Result<(), String> {
    hub(&state)?.stop(Some(&id)).map_err(|e| e.to_string())
}

/// La carpeta que se propone para una conversación nueva (la última usada).
#[tauri::command]
pub fn last_folder(state: State<'_, AgentState>) -> Option<String> {
    state.last_folder.get().and_then(|p| std::fs::read_to_string(p).ok()).map(|f| f.trim().to_owned()).filter(|f| !f.is_empty())
}

/// Los proyectos con su objetivo, tablero y avance.
#[tauri::command(async)]
pub fn projects_list(state: State<'_, AgentState>) -> Result<Vec<Value>, String> {
    Ok(hub(&state)?.projects())
}

/// Convertir una conversación en proyecto, con el objetivo en palabras de la persona.
#[tauri::command(async)]
pub fn project_create(state: State<'_, AgentState>, conversation_id: String, goal: Option<String>) -> Result<(), String> {
    hub(&state)?.make_project(&conversation_id, goal.as_deref(), "escritorio").map(|_| ()).map_err(|e| e.to_string())
}

/// Cambiar el objetivo de un proyecto.
#[tauri::command(async)]
pub fn project_goal(state: State<'_, AgentState>, folder: String, goal: String) -> Result<(), String> {
    hub(&state)?.set_goal(&folder, &goal).map_err(|e| e.to_string())
}

/// Lo que gastan los motores: último turno y total de la conversación, hoy, este mes y las últimas ejecuciones.
#[tauri::command(async)]
pub fn costs_summary(state: State<'_, AgentState>, conversation_id: Option<String>) -> Result<serde_json::Value, String> {
    Ok(hub(&state)?.costs(conversation_id.as_deref()))
}

/// La diferencia de la hora local con UTC (segundos), para fechas y «hoy» locales.
#[tauri::command]
pub fn set_utc_offset(state: State<'_, AgentState>, secs: i64) -> Result<(), String> {
    hub(&state)?.set_utc_offset(secs);
    Ok(())
}

/// Lo que Alfred sabe de ti (país, ciudad, moneda, idioma, notas). Con `profile`, lo cambia.
#[tauri::command(async)]
pub fn profile(state: State<'_, AgentState>, profile: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    Ok(hub(&state)?.profile(profile.as_ref()))
}

/// Las integraciones (catálogo, cuáles están activas, si tienen clave y cómo fue la última conexión).
#[tauri::command(async)]
pub fn integrations(state: State<'_, AgentState>) -> Result<Vec<serde_json::Value>, String> {
    Ok(with_accounts(hub(&state)?.integrations()))
}

/// Las integraciones que se conectan entrando con una cuenta (Google, Microsoft) y no con una clave pegada.
fn signin(id: &str) -> Option<&'static crate::oauth::Provider> {
    excubia_server::integrations::catalog().iter().find(|i| i["id"] == id).and_then(|i| crate::oauth::provider(i["clave"]["tipo"].as_str()?))
}

/// Con qué cuenta está conectada cada integración de inicio de sesión (la pantalla lo muestra; nada secreto).
fn with_accounts(mut list: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    for i in &mut list {
        let Some(id) = i["id"].as_str().map(str::to_owned) else { continue };
        if id == crate::elevenlabs::ID && crate::elevenlabs::by_account() {
            i["cuenta"] = serde_json::json!("ElevenLabs");
        }
        if let Some(p) = signin(&id) {
            i["clienteIncluido"] = serde_json::json!(p.builtin().is_some() || p.registers());
            // Solo las que se usan o tienen algo guardado: no se busca en el almacén de Windows por todo el catálogo.
            let used = i["activa"] == true || i["conClave"] == true;
            if let Some(c) = used.then(|| crate::oauth::account(&id)).flatten() {
                i["cuenta"] = serde_json::json!(c);
            }
        }
    }
    list
}

/// Entrar con la cuenta (Google o Microsoft) de una integración: abre el navegador y espera. Con el cliente de Excubia
/// o con el de la persona. `disconnect`: la desconecta.
#[tauri::command]
pub async fn integration_signin(app: tauri::AppHandle, state: State<'_, AgentState>, id: String, client_id: Option<String>, client_secret: Option<String>, disconnect: Option<bool>) -> Result<Vec<serde_json::Value>, String> {
    let hub = hub(&state)?;
    let Some(p) = signin(&id) else {
        return Err("Esa integración no se conecta entrando con una cuenta.".into());
    };
    let job_id = id.clone();
    let client = match client_id {
        Some(c) if !c.trim().is_empty() => Some((c, client_secret.unwrap_or_default())),
        _ if p.registers() => Some(Default::default()),
        _ => p.builtin().map(|(c, s)| (c.to_owned(), s.to_owned())),
    };
    if disconnect != Some(true) && client.is_none() {
        return Err(format!("Pon el ID de cliente de tu registro en {}.", p.name));
    }
    tauri::async_runtime::spawn_blocking(move || match client.filter(|_| disconnect != Some(true)) {
        Some((c, s)) => crate::oauth::connect(p, &job_id, &c, &s, |url| {
            use tauri_plugin_opener::OpenerExt;
            let _ = app.opener().open_url(url, None::<&str>);
        })
        .map(|_| ()),
        None => {
            // ¿Queda otra integración conectada con el mismo proveedor (Gmail y Drive)?
            let shared = excubia_server::integrations::catalog().iter().filter_map(|i| i["id"].as_str()).any(|o| o != job_id && signin(o).is_some_and(|q| q.name == p.name) && crate::oauth::account(o).is_some());
            crate::oauth::disconnect(p, &job_id, shared)
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    hub.forget_integration_status(&id);
    Ok(with_accounts(hub.integrations()))
}

/// Activar o desactivar una integración. Vale desde el siguiente mensaje.
#[tauri::command(async)]
pub fn integration_set(state: State<'_, AgentState>, id: String, on: bool) -> Result<Vec<serde_json::Value>, String> {
    let hub = hub(&state)?;
    if !hub.set_integration(&id, on) {
        return Err("Esa integración no está en el catálogo.".into());
    }
    Ok(with_accounts(hub.integrations()))
}

/// Guardar (o borrar, sin clave) la clave de una integración. La clave no vuelve nunca a la pantalla.
#[tauri::command]
pub async fn integration_key(app: AppHandle, state: State<'_, AgentState>, id: String, key: Option<String>) -> Result<Vec<serde_json::Value>, String> {
    let hub = hub(&state)?;
    if id == crate::elevenlabs::ID {
        let dir = data_dir(&app)?;
        tauri::async_runtime::spawn_blocking(move || crate::elevenlabs::sign_out(&dir)).await.map_err(|e| e.to_string())?;
    }
    if !excubia_server::integrations::exists(&id) {
        return Err("Esa integración no está en el catálogo.".into());
    }
    crate::integration_keys::save(&id, key.as_deref())?;
    hub.forget_integration_status(&id);
    Ok(with_accounts(hub.integrations()))
}

/// Pasar una conversación a «Sin carpeta» (para hablar; Alfred ya no cambia archivos en ella).
#[tauri::command(async)]
pub fn conversation_general(state: State<'_, AgentState>, conversation_id: String) -> Result<(), String> {
    hub(&state)?.make_general(&conversation_id).map_err(|e| e.to_string())
}

/// Seguir una conversación sin carpeta en la carpeta elegida.
#[tauri::command(async)]
pub fn conversation_continue_in(state: State<'_, AgentState>, conversation_id: String, folder: String) -> Result<(), String> {
    hub(&state)?.continue_in(&conversation_id, &folder).map_err(|e| e.to_string())
}

/// Archivar una conversación (sale de la lista; su archivo se guarda).
#[tauri::command(async)]
pub fn conversation_archive(state: State<'_, AgentState>, conversation_id: String) -> Result<(), String> {
    hub(&state)?.archive(&conversation_id).map_err(|e| e.to_string())
}

/// Traer a la carpeta lo que Alfred hizo en su copia separada. `false`: chocaba; Alfred lo resuelve en su copia.
#[tauri::command(async)]
pub fn conversation_bring_copy(state: State<'_, AgentState>, conversation_id: String) -> Result<bool, String> {
    hub(&state)?.bring_copy(&conversation_id, "escritorio").map_err(|e| e.to_string())
}

/// Si la carpeta es un repositorio git (entonces dos conversaciones a la vez trabajan en copias separadas).
#[tauri::command(async)]
pub fn folder_is_git(folder: String) -> bool {
    excubia_server::worktree::repo_root(Path::new(&folder)).is_some()
}

/// Retirar lo que espera en cola sin mandárselo a Alfred.
#[tauri::command(async)]
pub fn conversation_queue_clear(state: State<'_, AgentState>, conversation_id: String) -> Result<(), String> {
    hub(&state)?.clear_queue(&conversation_id, "escritorio").map_err(|e| e.to_string())
}

/// Quitar un proyecto: archiva sus conversaciones; la carpeta no se toca.
#[tauri::command(async)]
pub fn project_remove(state: State<'_, AgentState>, folder: String) -> Result<usize, String> {
    hub(&state)?.remove_project(&folder).map_err(|e| e.to_string())
}

/// Aprobar el plan de un proyecto; con conversación, Alfred empieza allí.
#[tauri::command(async)]
pub fn project_approve_plan(state: State<'_, AgentState>, folder: String, conversation_id: Option<String>) -> Result<(), String> {
    hub(&state)?.approve_plan(&folder, conversation_id.as_deref(), "escritorio").map_err(|e| e.to_string())
}

/// Mandar ya a Alfred las respuestas guardadas de una conversación.
#[tauri::command(async)]
pub fn decisions_send(state: State<'_, AgentState>, conversation_id: String) -> Result<(), String> {
    hub(&state)?.send_answers(&conversation_id, "escritorio").map(|_| ()).map_err(|e| e.to_string())
}

/// Responder una decisión pendiente: se guarda y Alfred la recibe con las demás. Devuelve si ya se le mandaron.
#[tauri::command(async)]
pub fn decision_answer(state: State<'_, AgentState>, conversation_id: String, id: String, text: String) -> Result<bool, String> {
    hub(&state)?.decide(&conversation_id, &id, text.trim(), "escritorio").map_err(|e| e.to_string())
}

/// Quitar una decisión que sobra, sin mandarle nada a Alfred.
#[tauri::command(async)]
pub fn decision_dismiss(state: State<'_, AgentState>, conversation_id: String, id: String) -> Result<(), String> {
    hub(&state)?.dismiss(&conversation_id, &id, "escritorio").map_err(|e| e.to_string())
}

/// Archivos que nunca se abren en el visor: claves y credenciales.
fn is_secret(path: &Path) -> bool {
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let in_ssh = path.components().any(|c| c.as_os_str().to_string_lossy().eq_ignore_ascii_case(".ssh"));
    let env = name == ".env" || (name.starts_with(".env.") && !name.ends_with(".example") && !name.ends_with(".sample") && !name.ends_with(".template"));
    let keys = [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".kdbx"].iter().any(|ext| name.ends_with(ext));
    // La CLI de InsForge guarda aquí la clave del proyecto.
    let insforge = name == "project.json" && path.parent().and_then(Path::file_name).is_some_and(|d| d.to_string_lossy().eq_ignore_ascii_case(".insforge"));
    in_ssh || insforge || env || keys || name == "keystore.properties" || name.starts_with("id_rsa") || name.starts_with("id_ed25519") || name.contains("credentials")
}

/// Un archivo de un proyecto para verlo dentro de Excubia (los que nombran Alfred o sus decisiones).
/// Lo que se puede abrir: las carpetas concedidas y, si la tiene, la copia separada de la conversación
/// (sale de una carpeta concedida). Rutas canónicas.
fn allowed_roots(hub: &Hub, conversation_id: Option<&str>) -> Vec<PathBuf> {
    let copy = conversation_id.and_then(|c| hub.conversation_copy(c)).map(|(path, _)| path);
    hub.granted_folders().into_iter().chain(copy).map(PathBuf::from).chain(own_docs()).filter_map(|g| std::fs::canonicalize(g).ok()).collect()
}

/// Lo que Alfred crea sin carpeta: Documentos\Excubia y cada trabajo de dentro (así una página de un trabajo no ve los demás).
fn own_docs() -> Vec<PathBuf> {
    let Some(home) = std::env::var_os("USERPROFILE") else { return Vec::new() };
    let base = PathBuf::from(home).join("Documents").join("Excubia");
    let works = std::fs::read_dir(&base).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir());
    let mut all: Vec<PathBuf> = works.collect();
    all.push(base);
    all
}

/// La ruta canónica de un archivo que nombra Alfred, relativa a la conversación o absoluta.
fn resolve_file(hub: &Hub, path: &str, conversation_id: Option<&str>) -> Result<PathBuf, String> {
    let wanted = PathBuf::from(path.trim().trim_matches('`'));
    let full = if wanted.is_absolute() {
        wanted
    } else {
        // Si trabaja en una copia separada, las rutas relativas son de la copia.
        let copy = conversation_id.and_then(|c| hub.conversation_copy(c)).map(|(_, cwd)| cwd);
        let base = copy.or_else(|| conversation_id.and_then(|c| hub.conversation_folder(c))).ok_or("No hay ninguna conversación abierta.")?;
        PathBuf::from(base).join(wanted)
    };
    std::fs::canonicalize(&full).map_err(|e| open_error(&full, e.kind()))
}

/// Que un archivo nombrado no exista es normal (aún no se creó, se borró o es de otro sitio): se explica así.
fn open_error(full: &Path, kind: std::io::ErrorKind) -> String {
    let shown = full.display().to_string().replace('/', "\\");
    if kind == std::io::ErrorKind::NotFound {
        format!("Este archivo no existe en tu PC: {shown}. Alfred lo nombró, pero puede que aún no se haya creado, que se haya borrado o que esté en otra carpeta.")
    } else {
        format!("No se pudo abrir {shown}.")
    }
}

/// Una foto que Alfred enseñó, lista para pintarla.
#[tauri::command(async)]
pub fn photo_read(state: State<'_, AgentState>, file: String) -> Result<String, String> {
    use base64::Engine;
    let (bytes, mime) = hub(&state)?.photo(&file).ok_or("Esa foto ya no está en el PC.")?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Lo que hay en una carpeta: los archivos, del más nuevo al más viejo, y después las subcarpetas.
fn folder_items(dir: &Path) -> std::io::Result<(Vec<Value>, usize)> {
    const MAX: usize = 200;
    let mut all: Vec<(bool, std::time::SystemTime, String)> = std::fs::read_dir(dir)?
        .flatten()
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            Some((m.is_dir(), m.modified().unwrap_or(std::time::UNIX_EPOCH), e.file_name().to_string_lossy().into_owned()))
        })
        .collect();
    all.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)).then(a.2.cmp(&b.2)));
    let more = all.len().saturating_sub(MAX);
    Ok((all.into_iter().take(MAX).map(|(dir, _, name)| json!({ "name": name, "dir": dir })).collect(), more))
}

/// Ruta relativa al proyecto que se mira, o absoluta; solo dentro de carpetas concedidas, nunca claves.
#[tauri::command(async)]
pub fn project_file_read(state: State<'_, AgentState>, path: String, conversation_id: Option<String>) -> Result<Value, String> {
    let hub = hub(&state)?;
    let full = resolve_file(&hub, &path, conversation_id.as_deref())?;
    let inside = allowed_roots(&hub, conversation_id.as_deref()).iter().any(|g| full.starts_with(g));
    if !inside {
        return Err("Solo se abren archivos de las carpetas concedidas.".to_owned());
    }
    if is_secret(&full) {
        return Err("Ese archivo guarda claves o credenciales: no se muestra.".to_owned());
    }
    let shown = full.display().to_string().trim_start_matches(r"\\?\").to_owned();
    let meta = std::fs::metadata(&full).map_err(|e| e.to_string())?;
    if meta.is_dir() {
        let (items, more) = folder_items(&full).map_err(|e| open_error(&full, e.kind()))?;
        return Ok(json!({ "path": shown, "folder": items, "more": more }));
    }
    if meta.len() > 1_000_000 {
        return Err("Es demasiado grande para verlo aquí (más de 1 MB).".to_owned());
    }
    let text = String::from_utf8(std::fs::read(&full).map_err(|e| e.to_string())?).map_err(|_| "No es un archivo de texto.".to_owned())?;
    Ok(json!({ "path": shown, "text": text }))
}

/// Cómo va un trabajo largo, contado en los archivos de su carpeta (solo dentro de las concedidas).
#[tauri::command(async)]
pub fn progress_read(state: State<'_, AgentState>, job: Value, conversation_id: Option<String>) -> Result<Value, String> {
    let hub = hub(&state)?;
    let text = |k: &str| job.get(k).and_then(Value::as_str).unwrap_or_default();
    let roots = allowed_roots(&hub, conversation_id.as_deref());
    let inside = |p: &Path| std::fs::canonicalize(p).is_ok_and(|f| roots.iter().any(|g| f.starts_with(g)));
    let dir = PathBuf::from(text("carpeta"));
    if !inside(&dir) {
        return Err("La carpeta de este trabajo ya no está o no es de las concedidas.".to_owned());
    }
    // Si el resultado aún no existe, se mira su carpeta.
    let result = Some(PathBuf::from(text("resultado"))).filter(|r| r.is_absolute() && r.parent().is_some_and(&inside));
    let since = excubia_server::progress::since_ms(job.get("desde").and_then(Value::as_u64).unwrap_or(0));
    let total = job.get("total").and_then(Value::as_u64).unwrap_or(1).max(1) as usize;
    Ok(excubia_server::progress::measure(&excubia_server::progress::Job { dir, ext: text("extension").to_owned(), total, result, since }, std::time::SystemTime::now()))
}

/// Dirección de la vista previa de un archivo (una página web del proyecto), servida en 127.0.0.1 desde su
/// carpeta concedida: así cargan sus estilos, scripts e imágenes.
#[tauri::command(async)]
pub fn preview_url(state: State<'_, AgentState>, path: String, conversation_id: Option<String>) -> Result<String, String> {
    let hub = hub(&state)?;
    let full = resolve_file(&hub, &path, conversation_id.as_deref())?;
    let root = allowed_roots(&hub, conversation_id.as_deref())
        .into_iter()
        .filter(|g| full.starts_with(g))
        .max_by_key(|g| g.as_os_str().len())
        .ok_or("Solo hay vista previa de las carpetas concedidas.")?;
    let preview = state.preview.get().ok_or("La vista previa todavía está arrancando; prueba en un momento.")?;
    preview.url(&root, &full).ok_or_else(|| "No se pudo preparar la vista previa.".to_owned())
}

/// La conversación hasta ahora (al abrir o recargar la ventana).
#[tauri::command(async)]
pub fn agent_snapshot(state: State<'_, AgentState>) -> Result<Vec<Value>, String> {
    Ok(hub(&state)?.subscribe().0)
}

/// Arranca el servidor del móvil la primera vez que hace falta (en todas las interfaces: LAN y Tailscale).
async fn ensure_server(state: &AgentState) -> Result<ServerHandle, String> {
    let _guard = state.starting.lock().await;
    if let Some(s) = state.server.get() {
        return Ok(s.clone());
    }
    let hub = state.hub.get().cloned().ok_or("el núcleo aún no ha arrancado")?;
    let dir = state.movil_dir.get().cloned().ok_or("sin carpeta de datos")?;
    match excubia_server::start(dir, ([0, 0, 0, 0], DEFAULT_PORT).into(), hub).await {
        Ok(server) => {
            let _ = state.server.set(server.clone());
            Ok(server)
        }
        Err(e) => Err(e.to_string()),
    }
}

/** Si hay una credencial de Claude guardada en Excubia (si no, se usa la sesión de Claude Code del PC). */
#[tauri::command(async)]
pub fn claude_status() -> bool {
    crate::claude_auth::load().is_some()
}

/** Guarda el token o la clave que pega la persona y reinicia el agente para que la use. */
#[tauri::command(async)]
pub fn claude_connect(state: State<'_, AgentState>, text: String) -> Result<(), String> {
    let credential = crate::claude_auth::Credential::parse(&text)?;
    crate::claude_auth::save(&credential)?;
    close_login(&state);
    hub(&state)?.send_raw(json!({ "type": "__reiniciar" })).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn claude_disconnect(state: State<'_, AgentState>) -> Result<(), String> {
    crate::claude_auth::clear()?;
    hub(&state)?.send_raw(json!({ "type": "__reiniciar" })).map_err(|e| e.to_string())
}

/** Abre una consola con el inicio de sesión del motor (`claude setup-token`): al final muestra el token. */
#[tauri::command(async)]
pub fn claude_login(app: AppHandle, state: State<'_, AgentState>) -> Result<(), String> {
    close_login(&state); // una sola ventana: si ya había una, la nueva la sustituye
    // El motor descargado (app instalada) o, en desarrollo, el `claude` del PATH.
    let spec = app.path().resource_dir().ok().and_then(|d| crate::engine::EngineSpec::load(&d.join("motor.json")));
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let program = match spec {
        Some(spec) => {
            let exe = spec.exe_in(&data_dir);
            if !exe.exists() {
                return Err("El motor de Claude aún se está preparando; espera a que termine la descarga.".to_owned());
            }
            exe
        }
        None => PathBuf::from("claude"),
    };
    // La ventana se queda abierta al terminar, para que dé tiempo a copiar el token.
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("cmd.exe");
        c.raw_arg(format!(
            "/d /c \"\"{}\" setup-token & echo. & echo Copia el codigo de arriba (empieza por sk-ant-oat), pegalo en Excubia y pulsa Guardar: esta ventana se cerrara sola. & echo. & pause\"",
            program.display()
        ));
        c.creation_flags(0x0000_0010); // CREATE_NEW_CONSOLE: su propia ventana, visible
        c
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut c = Command::new(program);
        c.arg("setup-token");
        c
    };
    let child = command.spawn().map_err(|e| format!("No se pudo abrir el inicio de sesión: {e}"))?;
    *state.login.lock().map_err(|e| e.to_string())? = Some(child);
    Ok(())
}

/// Cierra la ventana de inicio de sesión con todo lo que cuelga de ella (la consola y el motor).
fn close_login(state: &AgentState) {
    let Some(mut child) = state.login.lock().ok().and_then(|mut l| l.take()) else { return };
    if child.try_wait().ok().flatten().is_some() {
        return; // la persona ya la cerró
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[tauri::command]
pub async fn mobile_pair(state: State<'_, AgentState>) -> Result<excubia_server::PairingOffer, String> {
    ensure_server(&state).await?.arm_pairing()
}

#[tauri::command(async)]
pub fn mobile_devices(state: State<'_, AgentState>) -> Result<Vec<excubia_server::DeviceInfo>, String> {
    Ok(state.server.get().map(ServerHandle::devices).unwrap_or_default())
}

#[tauri::command(async)]
pub fn mobile_revoke(state: State<'_, AgentState>, device_id: String) -> Result<bool, String> {
    state.server.get().ok_or("el servidor del móvil no está activo")?.revoke(&device_id)
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_folder_shows_what_is_inside_instead_of_access_denied() {
        let d = std::env::temp_dir().join(format!("excubia-carpeta-{}", std::process::id()));
        std::fs::create_dir_all(d.join("frames")).unwrap();
        std::fs::write(d.join("video.mp4"), b"x").unwrap();
        let (items, more) = super::folder_items(&d).unwrap();
        assert_eq!((items, more), (vec![serde_json::json!({ "name": "video.mp4", "dir": false }), serde_json::json!({ "name": "frames", "dir": true })], 0));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn el_visor_no_muestra_la_clave_de_insforge_y_explica_lo_que_no_existe() {
        assert!(super::is_secret(std::path::Path::new(r"D:\p\.insforge\project.json")));
        assert!(!super::is_secret(std::path::Path::new(r"D:\p\project.json")));
        let e = super::open_error(std::path::Path::new(r"D:\p\.insforge/project.json"), std::io::ErrorKind::NotFound);
        assert!(e.contains(r"no existe en tu PC: D:\p\.insforge\project.json"), "{e}");
    }

    use super::*;

    /// Una orden sin `async` corre en el hilo de la ventana y la congela mientras dura. Solo se libran las que
    /// cambian o leen un ajuste al momento y tienen que respetar su orden.
    #[test]
    fn ninguna_orden_lenta_corre_en_el_hilo_de_la_ventana() {
        let quick = ["agent_model", "agent_engine", "agent_mode", "agent_judge", "agent_notify", "set_utc_offset", "last_folder"];
        let sources = [include_str!("agent.rs"), include_str!("firewall.rs"), include_str!("installs.rs"), include_str!("mic.rs")];
        let mark = concat!("#[tauri::", "command]");
        for source in sources {
            let lines: Vec<&str> = source.lines().map(str::trim).collect();
            for pair in lines.windows(2).filter(|p| p[0] == mark) {
                let sync = pair[1].strip_prefix("pub fn ").and_then(|r| r.split('(').next());
                assert!(sync.is_none_or(|name| quick.contains(&name)), "congela la ventana: {}", pair[1]);
            }
        }
    }

    #[test]
    fn script_points_at_repo_agent() {
        let p = agent_script(Path::new("D:/r/app/src-tauri"));
        assert!(p.ends_with(Path::new("agent/src/main.ts")));
    }

    #[test]
    fn the_installed_agent_wins_and_dev_falls_back_to_node() {
        let dir = std::env::temp_dir().join(format!("excubia-launch-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let agent = dir.join("excubia-agent.exe");
        let claude = dir.join("claude.exe");
        let dev = launch(Some(agent.clone()), Some(claude.clone()), Path::new("D:/r/app/src-tauri"));
        assert_eq!(dev.program, PathBuf::from("node"));
        std::fs::write(&agent, b"").unwrap();
        std::fs::write(&claude, b"").unwrap();
        let installed = launch(Some(agent.clone()), Some(claude.clone()), Path::new("D:/r/app/src-tauri"));
        assert_eq!((installed.program, installed.claude), (agent, Some(claude)));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn only_typed_json_lines_are_forwarded() {
        assert!(parse_line(r#"{"type":"ready"}"#).is_some());
        assert!(parse_line("(node:123) ExperimentalWarning: strip types").is_none());
        assert!(parse_line(r#"{"no":"type"}"#).is_none());
    }

    #[test]
    fn the_viewer_never_shows_keys() {
        for p in [".env", ".env.local", "C:/u/.ssh/config", "keystores/excubia-release.jks", "keystore.properties", "id_ed25519", "cert.pem", "aws-credentials.json"] {
            assert!(super::is_secret(std::path::Path::new(p)), "{p}");
        }
        for p in ["README.md", ".env.example", "docs/plan.md", "src/main.ts"] {
            assert!(!super::is_secret(std::path::Path::new(p)), "{p}");
        }
    }
}
