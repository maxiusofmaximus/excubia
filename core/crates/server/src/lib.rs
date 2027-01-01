//! Servidor del móvil, dentro de la app de escritorio. Escucha TLS en la LAN con un certificado propio que
//! el móvil fija por su huella; el móvil se empareja con un código PAKE que se muestra en el escritorio y
//! después firma cada petición con su clave. Las piezas de seguridad vienen del Excubia viejo
//! (`excubia-old/core/crates/api`: `tls.rs`, `pake_slot.rs`, `routes/pake.rs`, `middleware.rs`).

pub mod attachments;
pub mod hub;
pub mod integrations;
pub mod preview;
pub mod progress;
pub mod screen;
pub mod worktree;
mod pake_slot;
mod tls;

use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::body::{to_bytes, Body, Bytes};
use axum::extract::{ConnectInfo, Path as UrlPath, Query, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use excubia_auth::{
    p256_public_key_is_valid, Curve, DeviceStore, HeaderSource, Permission, RequestVerifier, SignedRequest, VerifiedDevice,
};
use excubia_pake::{Role, Session, MESSAGE_LEN};
use excubia_pin::{server_config, unix_now, Fingerprint, Identity, PakeLink};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt as _;

pub use hub::{Hub, HubError};
use pake_slot::{PakeSlot, PAKE_CODE_TTL};

/// Puerto por defecto. El Excubia viejo usa 8443; este no choca con él.
pub const DEFAULT_PORT: u16 = 8543;
const MAX_BODY: usize = 64 * 1024;
const TAG_LEN: usize = 32;

/// Desde dónde llegó una petición y con qué canal TLS (para atar el emparejado a esa conexión).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PeerAddr {
    pub addr: SocketAddr,
    pub binding: Option<[u8; 32]>,
}

struct AppState {
    devices: Arc<DeviceStore>,
    verifier: RequestVerifier,
    pin: Fingerprint,
    pake: PakeSlot,
    hub: Arc<Hub>,
}

/// Lo que la app de escritorio necesita del servidor.
#[derive(Clone)]
pub struct ServerHandle {
    state: Arc<AppState>,
    pub port: u16,
}

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("identidad TLS: {0}")]
    Identity(String),
    #[error("no se pudo escuchar en el puerto {0}: {1}")]
    Bind(u16, std::io::Error),
}

/// El certificado del PC se crea una vez y se guarda: si cambiara, los móviles emparejados dejarían de fiarse.
fn load_identity(dir: &Path) -> Result<Identity, StartError> {
    let (cert, key) = (dir.join("tls-cert.der"), dir.join("tls-key.der"));
    if let (Ok(c), Ok(k)) = (std::fs::read(&cert), std::fs::read(&key)) {
        return Ok(Identity::from_parts(c, k));
    }
    let identity = Identity::generate().map_err(|e| StartError::Identity(e.to_string()))?;
    std::fs::create_dir_all(dir).map_err(|e| StartError::Identity(e.to_string()))?;
    std::fs::write(&cert, identity.cert_der()).map_err(|e| StartError::Identity(e.to_string()))?;
    std::fs::write(&key, identity.key_der()).map_err(|e| StartError::Identity(e.to_string()))?;
    Ok(identity)
}

/// Arranca el servidor en segundo plano (dentro de un runtime de tokio).
pub async fn start(data_dir: PathBuf, bind: SocketAddr, hub: Arc<Hub>) -> Result<ServerHandle, StartError> {
    let identity = load_identity(&data_dir)?;
    let pin = identity.fingerprint().map_err(|e| StartError::Identity(e.to_string()))?;
    let config = server_config(&identity).map_err(|e| StartError::Identity(e.to_string()))?;
    let devices = Arc::new(DeviceStore::open(Some(data_dir.join("dispositivos.json"))));
    let state = Arc::new(AppState {
        verifier: RequestVerifier::new(devices.clone()),
        devices,
        pin,
        pake: PakeSlot::new(),
        hub,
    });
    let listener = tls::TlsListener::bind(bind, Arc::new(config)).await.map_err(|e| StartError::Bind(bind.port(), e))?;
    let port = axum::serve::Listener::local_addr(&listener).map(|a| a.port()).unwrap_or(bind.port());
    let app = router(state.clone());
    tokio::spawn(tls::serve_connections(listener, app));
    Ok(ServerHandle { state, port })
}

fn router(state: Arc<AppState>) -> Router {
    let signed = Router::new()
        .route("/v1/events", get(events))
        .route("/v1/state", get(app_state))
        .route("/v1/messages", post(message))
        // Un adjunto en base64 ocupa un tercio más que el archivo.
        // Dictado desde el celular: el WAV se transcribe en el PC (no sale de casa).
        .route("/v1/transcribe", post(transcribe).layer(axum::extract::DefaultBodyLimit::max(30 * 1024 * 1024)))
        .route("/v1/attachments", post(attachment).layer(axum::extract::DefaultBodyLimit::max(crate::attachments::MAX_BYTES / 3 * 4 + 64 * 1024)))
        .route("/v1/photos/{file}", get(photo))
        .route("/v1/screen", get(screen_info))
        .route("/v1/screen/live", get(screen_live))
        .route("/v1/approvals/{id}", post(approval))
        .route("/v1/conversations", get(conversations))
        .route("/v1/conversations/{id}", get(conversation))
        .route("/v1/conversations/{id}/stop", post(stop))
        .route("/v1/conversations/{id}/project", post(make_project))
        .route("/v1/projects", get(projects))
        .route("/v1/conversations/{id}/decisions/{decision}", post(decision))
        .route("/v1/conversations/{id}/decisions/{decision}/dismiss", post(dismiss_decision))
        .route("/v1/conversations/{id}/answers", post(send_answers))
        .route("/v1/conversations/{id}/plan", post(approve_plan))
        .route("/v1/conversations/{id}/archive", post(archive))
        .route("/v1/conversations/{id}/queue/clear", post(clear_queue))
        .route("/v1/conversations/{id}/costs", get(costs))
        .route("/v1/conversations/{id}/copy/bring", post(bring_copy))
        .route("/v1/profile", get(profile).post(set_profile))
        .route("/v1/rules/remove", post(remove_rule))
        .layer(middleware::from_fn_with_state(state.clone(), authenticate));
    Router::new()
        .route("/v1/health", get(|| async { Json(json!({ "ok": true, "app": "excubia" })) }))
        .route("/v1/pair/pake/start", post(pake_start))
        .route("/v1/pair/pake/finish", post(pake_finish))
        // Sin firma: el pase (128 bits) solo lo conoce quien recibe la imagen, y solo sirve para decir «ya la pinté».
        // Firmar 10 por segundo llenaría la memoria de firmas usadas, que protege las aprobaciones.
        .route("/v1/screen/ack/{token}/{n}", post(screen_ack))
        .merge(signed)
        .with_state(state)
}

// ---- emparejado (de excubia-old/core/crates/api/src/routes/pake.rs) ----------------------------------------

#[derive(Debug, Clone, serde::Serialize)]
pub struct PairingOffer {
    pub code: String,
    pub uri: String,
    pub expires_at: i64,
    pub addresses: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DeviceInfo {
    pub device_id: String,
    pub label: Option<String>,
    pub created_at: f64,
    pub last_seen_at: Option<f64>,
}

/// IPv4 de este PC por las que un móvil puede llegar: la LAN y Tailscale (100.64.0.0/10).
pub fn reachable_addresses(port: u16) -> Vec<SocketAddr> {
    let mut out: Vec<SocketAddr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.ip() {
            IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_link_local() && (v4.is_private() || is_tailnet(v4)) => {
                Some(SocketAddr::new(IpAddr::V4(v4), port))
            }
            _ => None,
        })
        .collect();
    out.sort();
    out.dedup();
    out
}

fn is_tailnet(ip: std::net::Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 100 && (64..128).contains(&b)
}

impl ServerHandle {
    pub fn hub(&self) -> Arc<Hub> {
        self.state.hub.clone()
    }

    /// Un código nuevo para emparejar (dura 3 minutos) y su enlace para el QR.
    pub fn arm_pairing(&self) -> Result<PairingOffer, String> {
        let shown = self.state.pake.arm(PAKE_CODE_TTL, &hex::encode(self.state.pin.as_bytes())).map_err(|e| e.to_string())?;
        let addresses = reachable_addresses(self.port);
        let link = PakeLink {
            code: shown.reveal().to_owned(),
            host: self.state.pin,
            expires_at: unix_now() + PAKE_CODE_TTL.as_secs() as i64,
            addresses: addresses.clone(),
        };
        Ok(PairingOffer {
            code: shown.reveal().to_owned(),
            uri: link.to_uri(),
            expires_at: link.expires_at,
            addresses: addresses.iter().map(ToString::to_string).collect(),
        })
    }

    pub fn devices(&self) -> Vec<DeviceInfo> {
        self.state.devices.reload_if_changed();
        self.state
            .devices
            .list()
            .into_iter()
            .filter(|d| !d.revoked)
            .map(|d| DeviceInfo { device_id: d.device_id, label: d.label, created_at: d.created_at, last_seen_at: d.last_seen_at })
            .collect()
    }

    pub fn revoke(&self, device_id: &str) -> Result<bool, String> {
        self.state.devices.revoke(device_id).map_err(|e| e.to_string())
    }
}

fn refuse(status: StatusCode, detail: &str) -> Response {
    (status, Json(json!({ "detail": detail }))).into_response()
}

fn tls_gate(state: &AppState, peer: &PeerAddr) -> Result<([u8; 32], [u8; 32]), Response> {
    let binding = peer.binding.ok_or_else(|| refuse(StatusCode::FORBIDDEN, "pake_requires_tls"))?;
    Ok((binding, *state.pin.as_bytes()))
}

#[derive(Deserialize)]
struct StartBody {
    device_pubkey: String,
    message: String,
    #[serde(default)]
    label: Option<String>,
}

async fn pake_start(
    State(state): State<Arc<AppState>>,
    Extension(ConnectInfo(peer)): Extension<ConnectInfo<PeerAddr>>,
    body: Bytes,
) -> Response {
    let (binding, spki) = match tls_gate(&state, &peer) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let Ok(payload) = serde_json::from_slice::<StartBody>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    let (Ok(device_pubkey), Ok(message)) = (STANDARD.decode(&payload.device_pubkey), STANDARD.decode(&payload.message)) else {
        return refuse(StatusCode::BAD_REQUEST, "invalid_body");
    };
    if !p256_public_key_is_valid(&device_pubkey) || message.len() != MESSAGE_LEN {
        return refuse(StatusCode::BAD_REQUEST, "invalid_body");
    }
    let Some((code, host_id)) = state.pake.take() else { return refuse(StatusCode::GONE, "no_live_code") };
    let Ok((session, own_message)) = Session::start(Role::Host, &code, &host_id, &device_pubkey) else {
        return refuse(StatusCode::INTERNAL_SERVER_ERROR, "pake_internal");
    };
    drop(code);
    let Ok(key) = session.finish(&message) else { return refuse(StatusCode::BAD_REQUEST, "pake_invalid_message") };
    let Ok(tag) = key.confirm_tag(Role::Host, &binding, &spki) else {
        return refuse(StatusCode::INTERNAL_SERVER_ERROR, "pake_internal");
    };
    state.pake.hold_pending(key, device_pubkey, payload.label);
    Json(json!({ "message": STANDARD.encode(own_message), "tag": STANDARD.encode(tag) })).into_response()
}

#[derive(Deserialize)]
struct FinishBody {
    tag: String,
}

async fn pake_finish(
    State(state): State<Arc<AppState>>,
    Extension(ConnectInfo(peer)): Extension<ConnectInfo<PeerAddr>>,
    body: Bytes,
) -> Response {
    let (binding, spki) = match tls_gate(&state, &peer) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let Ok(payload) = serde_json::from_slice::<FinishBody>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    let Ok(tag) = STANDARD.decode(&payload.tag) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    if tag.len() != TAG_LEN {
        return refuse(StatusCode::BAD_REQUEST, "invalid_body");
    }
    let Some(pending) = state.pake.take_pending() else { return refuse(StatusCode::GONE, "pake_session_gone") };
    if pending.key.verify_confirm(Role::Device, &binding, &spki, &tag).is_err() {
        return refuse(StatusCode::FORBIDDEN, "confirmation_failed");
    }
    state.devices.reload_if_changed();
    let Ok(device) = state.devices.add_device(Curve::P256, &STANDARD.encode(&pending.device_pubkey), pending.label, "") else {
        return refuse(StatusCode::INTERNAL_SERVER_ERROR, "store");
    };
    // El código lo vio la persona en su propio escritorio: emparejar ya es su visto bueno.
    for permission in [Permission::ReadState, Permission::Respond, Permission::Approve] {
        if state.devices.grant(&device.device_id, permission).is_err() {
            return refuse(StatusCode::INTERNAL_SERVER_ERROR, "store");
        }
    }
    let Ok(Some(recovery)) = state.devices.issue_recovery_code(&device.device_id) else {
        return refuse(StatusCode::INTERNAL_SERVER_ERROR, "store");
    };
    state.hub.publish(json!({ "type": "device_paired", "deviceId": device.device_id }));
    Json(json!({ "device_id": device.device_id, "recovery_code": recovery })).into_response()
}

// ---- peticiones firmadas (de excubia-old/core/crates/api/src/middleware.rs) --------------------------------

struct Headers<'a>(&'a HeaderMap);

impl HeaderSource for Headers<'_> {
    fn header(&self, name: &str) -> Option<&str> {
        self.0.get(name).and_then(|v| v.to_str().ok())
    }
}

async fn authenticate(State(state): State<Arc<AppState>>, request: Request, next: Next) -> Response {
    let (mut parts, body) = request.into_parts();
    let target = parts.uri.path_and_query().map(|p| p.as_str().to_owned()).unwrap_or_else(|| parts.uri.path().to_owned());
    state.devices.reload_if_changed();
    if let Err(e) = state.verifier.precheck(&Headers(&parts.headers)) {
        return refuse(StatusCode::UNAUTHORIZED, e.reason.label());
    }
    let Ok(bytes) = tokio::time::timeout(Duration::from_secs(10), to_bytes(body, MAX_BODY)).await.unwrap_or(Err(axum::Error::new("timeout")))
    else {
        return refuse(StatusCode::PAYLOAD_TOO_LARGE, "body");
    };
    let verified = match state.verifier.verify(&SignedRequest {
        method: parts.method.as_str(),
        target: &target,
        body: &bytes,
        headers: &Headers(&parts.headers),
    }) {
        Ok(v) => v,
        Err(e) => return refuse(StatusCode::UNAUTHORIZED, e.reason.label()),
    };
    let needed = match (parts.method.as_str(), parts.uri.path()) {
        ("POST", "/v1/messages") => Permission::Respond,
        ("POST", p) if p.starts_with("/v1/conversations/") => Permission::Respond,
        ("POST", p) if p.starts_with("/v1/approvals/") => Permission::Approve,
        _ => Permission::ReadState,
    };
    if !verified.has(needed) {
        return refuse(StatusCode::FORBIDDEN, "forbidden");
    }
    let _ = state.devices.touch(&verified.device_id);
    parts.extensions.insert(verified);
    next.run(Request::from_parts(parts, Body::from(bytes))).await
}

fn still_trusted(devices: &DeviceStore, device_id: &str) -> bool {
    devices.list().iter().any(|d| d.device_id == device_id && !d.revoked)
}

async fn events(State(state): State<Arc<AppState>>, Extension(device): Extension<VerifiedDevice>) -> impl IntoResponse {
    let (snapshot, rx) = state.hub.subscribe();
    let devices = state.devices.clone();
    let id = device.device_id.clone();
    let past = tokio_stream::iter(snapshot.into_iter().map(Ok::<Value, ()>));
    let live = BroadcastStream::new(rx).filter_map(|r| r.ok().map(Ok::<Value, ()>));
    let stream = past
        .chain(live)
        .take_while(move |_| still_trusted(&devices, &id))
        .map(|r| Ok::<Event, std::convert::Infallible>(Event::default().data(r.map(|v| v.to_string()).unwrap_or_default())));
    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(20)))
}

/// Si se puede ver la pantalla del PC y qué monitores hay.
async fn screen_info(State(state): State<Arc<AppState>>) -> Json<Value> {
    let screen = state.hub.screen();
    let monitors = tokio::task::spawn_blocking(move || screen.monitors()).await.unwrap_or_default();
    Json(json!({ "on": state.hub.screen().is_on(), "monitors": monitors }))
}

#[derive(Deserialize)]
struct ScreenQuery {
    monitor: u32,
    width: u32,
}

async fn screen_live(State(state): State<Arc<AppState>>, Extension(device): Extension<VerifiedDevice>, Query(q): Query<ScreenQuery>) -> Response {
    let id = device.device_id.clone();
    let who = state.devices.list().into_iter().find(|d| d.device_id == id).and_then(|d| d.label).unwrap_or_else(|| "Un móvil".into());
    let devices = state.devices.clone();
    match screen::watch(state.hub.screen(), who, q.monitor, q.width, move || still_trusted(&devices, &id)).await {
        Ok(rx) => {
            let live = tokio_stream::wrappers::ReceiverStream::new(rx).map(|m| Ok::<Event, std::convert::Infallible>(Event::default().data(m.to_string())));
            Sse::new(live).into_response()
        }
        Err(screen::OpenError::Off) => refuse(StatusCode::CONFLICT, "screen_off"),
        Err(screen::OpenError::NoNotice) => refuse(StatusCode::SERVICE_UNAVAILABLE, "screen_notice"),
    }
}

async fn screen_ack(State(state): State<Arc<AppState>>, UrlPath((token, n)): UrlPath<(String, u64)>) -> StatusCode {
    if state.hub.screen().ack(&token, n) { StatusCode::NO_CONTENT } else { StatusCode::GONE }
}

async fn app_state(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "folders": state.hub.granted_folders() }))
}

#[derive(Deserialize)]
struct MessageBody {
    text: String,
    /// Seguir una conversación que ya existe…
    #[serde(default, rename = "conversationId")]
    conversation_id: Option<String>,
    /// …o empezar una nueva en una carpeta ya concedida en el PC.
    #[serde(default)]
    folder: Option<String>,
}

fn hub_error(e: &HubError) -> Response {
    match e {
        HubError::NoFolder => refuse(StatusCode::CONFLICT, "no_folder"),
        HubError::NoConversation => refuse(StatusCode::NOT_FOUND, "no_conversation"),
        HubError::NotPending => refuse(StatusCode::CONFLICT, "already_answered"),
        HubError::Busy => refuse(StatusCode::CONFLICT, "busy"),
        HubError::HasFolder => refuse(StatusCode::CONFLICT, "has_folder"),
        HubError::AgentGone => refuse(StatusCode::SERVICE_UNAVAILABLE, "agent_gone"),
        HubError::NoProject => refuse(StatusCode::NOT_FOUND, "no_project"),
        HubError::Copy(m) => (StatusCode::CONFLICT, Json(json!({ "error": "copy", "message": m }))).into_response(),
    }
}

async fn message(State(state): State<Arc<AppState>>, body: Bytes) -> Response {
    let Ok(m) = serde_json::from_slice::<MessageBody>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    if m.text.trim().is_empty() {
        return refuse(StatusCode::BAD_REQUEST, "empty");
    }
    if m.conversation_id.is_none() {
        match &m.folder {
            // Carpeta vacía: conversación sin carpeta (para hablar), en la carpeta propia de Excubia.
            Some(f) if f.trim().is_empty() || state.hub.is_granted(f) => {}
            Some(_) => return refuse(StatusCode::FORBIDDEN, "folder_not_granted"),
            None => return refuse(StatusCode::CONFLICT, "no_folder"),
        }
    }
    match state.hub.send(m.text.trim(), m.conversation_id.as_deref(), m.folder.as_deref(), "movil") {
        Ok(id) => (StatusCode::ACCEPTED, Json(json!({ "conversationId": id }))).into_response(),
        Err(e) => hub_error(&e),
    }
}

/// Dictado desde el celular: llega un WAV en base64 y vuelve el texto.
async fn transcribe(State(state): State<Arc<AppState>>, body: Bytes) -> Response {
    #[derive(serde::Deserialize)]
    struct Body {
        data: String,
    }
    use base64::Engine;
    let Ok(b) = serde_json::from_slice::<Body>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    let Ok(wav) = base64::engine::general_purpose::STANDARD.decode(b.data.trim()) else { return refuse(StatusCode::BAD_REQUEST, "invalid_data") };
    let hub = state.hub.clone();
    match tokio::task::spawn_blocking(move || hub.transcribe(&wav)).await {
        Ok(Ok(text)) => Json(json!({ "text": text })).into_response(),
        Ok(Err(e)) => (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "error": "transcribe", "message": e }))).into_response(),
        Err(_) => refuse(StatusCode::INTERNAL_SERVER_ERROR, "transcribe_panicked"),
    }
}

/// Un adjunto desde el celular: se guarda en el PC y vuelve su ruta, que el mensaje lleva en su bloque «📎 Adjuntos».
async fn attachment(State(state): State<Arc<AppState>>, body: Bytes) -> Response {
    #[derive(serde::Deserialize)]
    struct Body {
        name: String,
        data: String,
    }
    use base64::Engine;
    let Ok(b) = serde_json::from_slice::<Body>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b.data.trim()) else { return refuse(StatusCode::BAD_REQUEST, "invalid_data") };
    match state.hub.save_attachment(&b.name, &bytes) {
        Ok(path) => (StatusCode::CREATED, Json(json!({ "path": path, "name": path.file_name().map(|n| n.to_string_lossy().into_owned()), "size": bytes.len() }))).into_response(),
        Err(e) => (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "error": "attachment", "message": e }))).into_response(),
    }
}

/// Una foto de las que Alfred enseñó, para verla en el móvil.
async fn photo(State(state): State<Arc<AppState>>, UrlPath(file): UrlPath<String>) -> Response {
    match state.hub.photo(&file) {
        Some((bytes, mime)) => ([(axum::http::header::CONTENT_TYPE, mime)], bytes).into_response(),
        None => refuse(StatusCode::NOT_FOUND, "photo"),
    }
}

/// Las conversaciones, la más reciente primero, con lo que espera a la persona.
async fn conversations(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "conversations": state.hub.conversations(), "folders": state.hub.granted_folders() }))
}

/// Lo ocurrido en una conversación, para abrirla en el móvil.
async fn conversation(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    match state.hub.history_view(&id) {
        Ok(events) => Json(json!({ "id": id, "folder": state.hub.conversation_folder(&id), "events": events })).into_response(),
        Err(e) => hub_error(&e),
    }
}

async fn stop(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    match state.hub.stop(Some(&id)) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => hub_error(&e),
    }
}

/// Los proyectos con su objetivo, tablero y avance.
async fn projects(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "projects": state.hub.projects() }))
}

#[derive(Deserialize, Default)]
struct ProjectBody {
    #[serde(default)]
    goal: Option<String>,
}

/// Convertir una conversación en proyecto (objetivo opcional: si no, su primer mensaje).
async fn make_project(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>, body: Bytes) -> Response {
    let p = if body.is_empty() { ProjectBody::default() } else {
        let Ok(p) = serde_json::from_slice::<ProjectBody>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
        p
    };
    match state.hub.make_project(&id, p.goal.as_deref(), "movil") {
        Ok(_) => StatusCode::ACCEPTED.into_response(),
        Err(e) => hub_error(&e),
    }
}

#[derive(Deserialize)]
struct DecisionBody {
    text: String,
}

/// Responder una decisión pendiente de una conversación.
async fn decision(State(state): State<Arc<AppState>>, UrlPath((id, decision)): UrlPath<(String, String)>, body: Bytes) -> Response {
    let Ok(d) = serde_json::from_slice::<DecisionBody>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    if d.text.trim().is_empty() {
        return refuse(StatusCode::BAD_REQUEST, "empty");
    }
    match state.hub.decide(&id, &decision, d.text.trim(), "movil") {
        Ok(_) => StatusCode::ACCEPTED.into_response(),
        Err(e) => hub_error(&e),
    }
}

/// Mandar ya a Alfred las respuestas guardadas, aunque queden decisiones sin contestar.
async fn send_answers(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    match state.hub.send_answers(&id, "movil") {
        Ok(_) => StatusCode::ACCEPTED.into_response(),
        Err(e) => hub_error(&e),
    }
}

/// Aprobar el plan del proyecto de la conversación: Alfred empieza allí.
async fn approve_plan(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    let Some(folder) = state.hub.conversation_folder(&id) else { return refuse(StatusCode::NOT_FOUND, "no_conversation") };
    match state.hub.approve_plan(&folder, Some(&id), "movil") {
        Ok(()) => StatusCode::ACCEPTED.into_response(),
        Err(e) => hub_error(&e),
    }
}

/// Archivar una conversación desde el móvil.
async fn archive(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    match state.hub.archive(&id) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => hub_error(&e),
    }
}

/// Traer a la carpeta lo que Alfred hizo en su copia separada. `merged: false`: chocaba y Alfred lo resuelve.
async fn bring_copy(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    match state.hub.bring_copy(&id, "movil") {
        Ok(merged) => Json(json!({ "merged": merged })).into_response(),
        Err(e) => hub_error(&e),
    }
}

/// Lo que costó el último turno, la conversación, hoy y este mes (precio de API equivalente).
async fn costs(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Json<Value> {
    Json(state.hub.costs(Some(&id)))
}

/// Lo que Alfred sabe de la persona (país, ciudad, moneda, idioma, notas).
async fn profile(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(state.hub.profile(None))
}

/// Retirar un «permitir siempre» desde el móvil. Solo quita permisos; concederlos es cosa del PC o de la tarjeta.
async fn remove_rule(State(state): State<Arc<AppState>>, body: Bytes) -> Response {
    #[derive(serde::Deserialize)]
    struct Body {
        /// Vacía: las conversaciones sin carpeta.
        folder: String,
        rule: String,
    }
    let Ok(b) = serde_json::from_slice::<Body>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    match state.hub.send_raw(json!({ "type": "remove_rule", "folder": b.folder, "rule": b.rule })) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => hub_error(&e),
    }
}

async fn set_profile(State(state): State<Arc<AppState>>, body: Bytes) -> Response {
    let Ok(p) = serde_json::from_slice::<Value>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    if !p.is_object() {
        return refuse(StatusCode::BAD_REQUEST, "invalid_body");
    }
    Json(state.hub.profile(Some(&p))).into_response()
}

/// Retirar lo que espera en cola (escrito mientras Alfred trabajaba).
async fn clear_queue(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    match state.hub.clear_queue(&id, "movil") {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => hub_error(&e),
    }
}

/// Quitar una decisión que sobra.
async fn dismiss_decision(State(state): State<Arc<AppState>>, UrlPath((id, decision)): UrlPath<(String, String)>) -> Response {
    match state.hub.dismiss(&id, &decision, "movil") {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => hub_error(&e),
    }
}

#[derive(Deserialize)]
struct ApprovalBody {
    allow: bool,
    #[serde(default)]
    always: bool,
    #[serde(default)]
    edit: Option<serde_json::Value>,
}

async fn approval(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>, body: Bytes) -> Response {
    let Ok(a) = serde_json::from_slice::<ApprovalBody>(&body) else { return refuse(StatusCode::BAD_REQUEST, "invalid_body") };
    match state.hub.answer_edited(&id, a.allow, a.always, a.edit, "movil") {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => hub_error(&e),
    }
}
