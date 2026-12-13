//! El único punto de verdad de la conversación: reparte cada evento del agente a la ventana y a los
//! móviles, guarda lo de la conversación actual para quien se conecte tarde, y lleva al agente lo que
//! piden la ventana o el móvil. La primera respuesta a una tarjeta es la que vale.

use std::collections::HashSet;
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
}

pub struct Hub {
    events: broadcast::Sender<Value>,
    inbound: mpsc::UnboundedSender<Value>,
    state: Mutex<State>,
}

impl Hub {
    /// El receptor es lo que hay que escribir al agente, en orden.
    pub fn new() -> (Self, mpsc::UnboundedReceiver<Value>) {
        let (events, _) = broadcast::channel(256);
        let (inbound, rx) = mpsc::unbounded_channel();
        (Self { events, inbound, state: Mutex::default() }, rx)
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
            if event.get("type").and_then(Value::as_str) == Some("grants") {
                s.grants = Some(event.clone());
            } else {
                s.history.push(event.clone());
                let over = s.history.len().saturating_sub(HISTORY_LIMIT);
                s.history.drain(..over);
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
        let (folder, session_id, model) = {
            let mut s = self.lock();
            let folder = folder.map(str::to_owned).or_else(|| s.folder.clone()).ok_or(HubError::NoFolder)?;
            if s.folder.as_deref() != Some(folder.as_str()) {
                s.session_id = None;
                s.history.clear();
            }
            s.folder = Some(folder.clone());
            (folder, s.session_id.clone(), s.model.clone())
        };
        self.publish(json!({ "type": "user", "text": text, "origin": origin, "folder": folder }));
        let mut msg = json!({ "type": "prompt", "text": text, "folder": folder });
        if let Some(id) = session_id {
            msg["sessionId"] = json!(id);
        }
        if let Some(m) = model {
            msg["model"] = json!(m);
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
