//! El único punto de verdad de la conversación: reparte cada evento del agente a la ventana y a los
//! móviles, guarda lo de la conversación actual para quien se conecte tarde, y lleva al agente lo que
//! piden la ventana o el móvil. La primera respuesta a una tarjeta es la que vale.

use std::collections::HashSet;
use std::io::Write as _;
use std::path::PathBuf;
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
}

#[derive(Default)]
struct State {
    history: Vec<Value>,
    pending: HashSet<String>,
    folder: Option<String>,
    session_id: Option<String>,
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
    /// Dónde se guarda la conversación (una línea JSON por evento) para no perderla al reiniciar.
    store: Option<PathBuf>,
}

/// Eventos que no forman parte de la conversación: ni se guardan ni se repiten a quien llega tarde.
fn is_noise(kind: Option<&str>) -> bool {
    matches!(kind, Some("ready") | Some("grants") | Some("device_paired") | Some("context"))
}

impl Hub {
    /// El receptor es lo que hay que escribir al agente, en orden.
    pub fn new() -> (Self, mpsc::UnboundedReceiver<Value>) {
        let (events, _) = broadcast::channel(256);
        let (inbound, rx) = mpsc::unbounded_channel();
        (Self { events, inbound, state: Mutex::default(), store: None }, rx)
    }

    /// Como `new`, pero guarda la conversación en `path` y la recupera al arrancar.
    pub fn with_store(path: PathBuf) -> (Self, mpsc::UnboundedReceiver<Value>) {
        let (mut hub, rx) = Self::new();
        {
            let mut s = hub.lock();
            for line in std::fs::read_to_string(&path).unwrap_or_default().lines() {
                let Ok(event) = serde_json::from_str::<Value>(line) else { continue };
                match event.get("type").and_then(Value::as_str) {
                    Some("user") => {
                        if let Some(f) = event.get("folder").and_then(Value::as_str) {
                            s.folder = Some(f.to_owned());
                        }
                    }
                    Some("session") => s.session_id = event.get("sessionId").and_then(Value::as_str).map(str::to_owned),
                    _ => {}
                }
                s.history.push(event);
            }
            // Si Excubia se cerró a medias, las tarjetas de entonces ya no valen: se cierra ese turno.
            let last = s.history.last().and_then(|e| e.get("type")).and_then(Value::as_str);
            if !matches!(last, None | Some("done") | Some("exited") | Some("engine_error")) {
                s.history.push(json!({ "type": "exited" }));
            }
        }
        hub.store = Some(path);
        (hub, rx)
    }

    fn save(&self, event: &Value) {
        if let Some(path) = &self.store {
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(f, "{event}");
            }
        }
    }

    fn clear_store(&self) {
        if let Some(path) = &self.store {
            let _ = std::fs::write(path, "");
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Un evento salido del agente (o del propio hub) para todos.
    pub fn publish(&self, event: Value) {
        {
            let mut s = self.lock();
            match event.get("type").and_then(Value::as_str) {
                Some("approval_request") => {
                    if let Some(id) = event.get("id").and_then(Value::as_str) {
                        s.pending.insert(id.to_owned());
                    }
                }
                Some("session") => s.session_id = event.get("sessionId").and_then(Value::as_str).map(str::to_owned),
                Some("done") | Some("exited") => s.pending.clear(),
                _ => {}
            }
            let kind = event.get("type").and_then(Value::as_str);
            if kind == Some("grants") {
                s.grants = Some(event.clone());
            } else if !is_noise(kind) {
                s.history.push(event.clone());
                let over = s.history.len().saturating_sub(HISTORY_LIMIT);
                s.history.drain(..over);
                self.save(&event);
            }
        }
        let _ = self.events.send(event);
    }

    /// Lo ya ocurrido en esta conversación y el canal de lo que vendrá, sin huecos entre ambos.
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

    /// Motor para los próximos mensajes: `claude` u `opencode`.
    pub fn set_engine(&self, engine: Option<&str>) {
        self.lock().engine = engine.filter(|e| matches!(*e, "claude" | "opencode" | "antigravity" | "chatgpt")).map(str::to_owned);
    }

    pub fn engine(&self) -> String {
        self.lock().engine.clone().unwrap_or_else(|| "claude".to_owned())
    }

    /// Si una carpeta está entre las concedidas (según la última lista que mandó el agente).
    pub fn is_granted(&self, folder: &str) -> bool {
        let norm = |p: &str| p.trim_end_matches(['\\', '/']).to_lowercase();
        self.lock().grants.as_ref().and_then(|g| g.get("grants")).and_then(Value::as_array).is_some_and(|list| {
            list.iter().filter_map(|g| g.get("folder").and_then(Value::as_str)).any(|f| norm(f) == norm(folder))
        })
    }

    pub fn folder(&self) -> Option<String> {
        self.lock().folder.clone()
    }

    /// La carpeta de la última conversación, recordada entre arranques: el móvil sigue en ella.
    pub fn set_folder(&self, folder: &str) {
        let mut s = self.lock();
        if s.folder.is_none() {
            s.folder = Some(folder.to_owned());
        }
    }

    /// Pedir algo al agente. Sin carpeta se usa la última conversación (el móvil no elige carpetas).
    pub fn prompt(&self, text: &str, folder: Option<&str>, origin: &str) -> Result<(), HubError> {
        let (folder, session_id, model, mode, engine) = {
            let mut s = self.lock();
            let folder = folder.map(str::to_owned).or_else(|| s.folder.clone()).ok_or(HubError::NoFolder)?;
            if s.folder.as_deref() != Some(folder.as_str()) {
                s.session_id = None;
                s.history.clear();
                self.clear_store();
            }
            s.folder = Some(folder.clone());
            (folder, s.session_id.clone(), s.model.clone(), s.mode.clone(), s.engine.clone())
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

    /// Cualquier otro mensaje para el agente (parar, carpetas).
    pub fn send_raw(&self, msg: Value) -> Result<(), HubError> {
        self.inbound.send(msg).map_err(|_| HubError::AgentGone)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("excubia-hub-{name}-{}.jsonl", std::process::id()));
        let _ = std::fs::remove_file(&p);
        p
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
        let kinds: Vec<String> = hub.subscribe().0.iter().map(|e| e["type"].as_str().unwrap().to_owned()).collect();
        assert_eq!(kinds, ["context", "user", "session", "text", "done"]);
        hub.prompt("sigue", None, "movil").unwrap();
        let msg = rx.try_recv().unwrap();
        assert_eq!((msg["folder"].as_str(), msg["sessionId"].as_str()), (Some("D:\\a"), Some("s1")));
        let _ = std::fs::remove_file(path);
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
        assert_eq!(hub.subscribe().0.last().unwrap()["type"], json!("exited"));
        assert_eq!(hub.answer("a1", true, false, "movil"), Err(HubError::NotPending));
        let _ = std::fs::remove_file(path);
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
        let (snapshot, _) = hub.subscribe();
        let kinds: Vec<_> = snapshot.iter().map(|e| e["type"].as_str().unwrap().to_owned()).collect();
        assert_eq!(kinds, ["context", "user", "text"]);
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

    #[test]
    fn a_new_folder_starts_a_new_conversation() {
        let (hub, mut rx) = Hub::new();
        hub.prompt("hola", Some("D:\\a"), "escritorio").unwrap();
        hub.publish(json!({ "type": "session", "sessionId": "s1" }));
        hub.prompt("otra", Some("D:\\b"), "escritorio").unwrap();
        let _ = rx.try_recv();
        assert!(rx.try_recv().unwrap().get("sessionId").is_none());
        assert_eq!(hub.subscribe().0.len(), 2);
    }
}
