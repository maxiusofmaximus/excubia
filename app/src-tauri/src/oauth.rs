//! Conectar una cuenta (Gmail con Google, Outlook con Microsoft, Vercel, AWS) con su propio inicio de sesión: la persona entra en su
//! navegador con el cliente de Excubia (o con el suyo) y Excubia guarda el permiso (refresh token) en el almacén de
//! Windows. En cada turno, el agente recibe solo una clave de acceso de una hora; el permiso nunca sale de aquí.

use crate::integration_keys;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Lo que se espera a que la persona termine en el navegador: crear la cuenta o recibir un código por correo tarda.
const WAIT: Duration = Duration::from_secs(30 * 60);

/// El intento de conexión en curso de cada integración: si la persona vuelve a pulsar, el anterior se retira.
static ATTEMPTS: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);

fn new_attempt(id: &str) -> u64 {
    let mut all = ATTEMPTS.lock().unwrap_or_else(|e| e.into_inner());
    let n = all.get_or_insert_default().entry(id.to_owned()).or_default();
    *n += 1;
    *n
}

fn is_current(id: &str, attempt: u64) -> bool {
    ATTEMPTS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|a| a.get(id)) == Some(&attempt)
}

/// Con quién se entra y qué se pide.
pub struct Provider {
    /// Para los mensajes: «Google», «Microsoft».
    pub name: &'static str,
    auth: &'static str,
    token: &'static str,
    revoke: Option<&'static str>,
    profile: &'static str,
    /// Dónde viene la cuenta en la respuesta del perfil (la primera que haya).
    profile_fields: &'static [&'static str],
    scopes: &'static str,
    extra: &'static [(&'static str, &'static str)],
    /// Google pide el secreto del cliente también en una app de escritorio; Microsoft (cliente público) no.
    needs_secret: bool,
    /// El servicio da un cliente a cada app que se registra sola (RFC 7591): la persona no crea ninguno.
    register: Option<&'static str>,
    /// El servidor MCP para el que vale el permiso (RFC 8707).
    resource: Option<&'static str>,
    /// Al desconectar, Supabase pide un JSON con el cliente y su secreto, no el formulario de los demás.
    revoke_json: bool,
    client_suffix: Option<&'static str>,
    builtin: fn() -> Option<(&'static str, &'static str)>,
    denied: &'static str,
}

const GOOGLE_BASE: Provider = Provider {
    name: "Google",
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    revoke: Some("https://oauth2.googleapis.com/revoke"),
    profile: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    profile_fields: &["emailAddress"],
    // Leer, redactar y enviar, y ordenar (etiquetas, papelera). Enviar o cambiar algo pasa siempre por la tarjeta de Excubia.
    scopes: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.modify",
    extra: &[("access_type", "offline"), ("prompt", "consent")],
    needs_secret: true,
    register: None,
    resource: None,
    revoke_json: false,
    client_suffix: Some(".apps.googleusercontent.com"),
    // El cliente de Excubia, puesto al compilar (nunca en el repositorio). En una app de escritorio Google no trata ese
    // secreto como secreto (PKCE protege).
    builtin: || match (option_env!("EXCUBIA_GOOGLE_CLIENT_ID"), option_env!("EXCUBIA_GOOGLE_CLIENT_SECRET")) {
        (Some(id), Some(secret)) if !id.trim().is_empty() && !secret.trim().is_empty() => Some((id, secret)),
        _ => None,
    },
    denied: "No diste el permiso en Google (o la cuenta no está entre los usuarios de prueba del proyecto).",
};

pub static GOOGLE: Provider = GOOGLE_BASE;

/// Drive con el mismo cliente de Google, pero con su propia entrada: quien solo quiere el correo no da permiso sobre sus archivos.
pub static GOOGLE_DRIVE: Provider = Provider {
    profile: "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
    profile_fields: &["user/emailAddress"],
    // Leer todo; cambiar, solo los archivos que creó Excubia.
    scopes: "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file",
    ..GOOGLE_BASE
};

/// Calendar, también con su propia entrada: ver los calendarios y los eventos, y cambiarlos (cada cambio con su tarjeta).
pub static GOOGLE_CALENDAR: Provider = Provider {
    profile: "https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1&fields=summary",
    profile_fields: &["summary"],
    scopes: "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.freebusy https://www.googleapis.com/auth/calendar.events",
    ..GOOGLE_BASE
};

const MICROSOFT_BASE: Provider = Provider {
    name: "Microsoft",
    // «common»: cuentas personales (Outlook.com, Hotmail) y de trabajo o estudios, si el registro de la app las admite.
    auth: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    revoke: None,
    profile: "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName",
    profile_fields: &["mail", "userPrincipalName"],
    scopes: "offline_access User.Read Mail.ReadWrite Mail.Send",
    extra: &[("prompt", "select_account")],
    needs_secret: false,
    register: None,
    resource: None,
    revoke_json: false,
    client_suffix: None,
    builtin: || option_env!("EXCUBIA_MICROSOFT_CLIENT_ID").filter(|id| !id.trim().is_empty()).map(|id| (id, "")),
    denied: "No diste el permiso en Microsoft.",
};

pub static MICROSOFT: Provider = MICROSOFT_BASE;

/// OneDrive con el mismo registro de Microsoft, pero con su propia entrada: quien solo quiere el correo no da permiso sobre sus archivos.
pub static MICROSOFT_ONEDRIVE: Provider = Provider { scopes: "offline_access User.Read Files.ReadWrite", ..MICROSOFT_BASE };

/// Vercel y AWS: servidores MCP oficiales con registro automático. No dicen la cuenta: se muestra el nombre del servicio.
const REGISTERED_BASE: Provider = Provider {
    name: "",
    auth: "",
    token: "",
    revoke: None,
    profile: "",
    profile_fields: &[],
    scopes: "",
    extra: &[],
    needs_secret: false,
    register: None,
    resource: None,
    revoke_json: false,
    client_suffix: None,
    builtin: || None,
    denied: "No diste el permiso en el navegador.",
};

pub static VERCEL: Provider = Provider {
    name: "Vercel",
    auth: "https://vercel.com/oauth/authorize",
    token: "https://api.vercel.com/login/oauth/token",
    revoke: Some("https://api.vercel.com/login/oauth/token/revoke"),
    scopes: "openid offline_access",
    register: Some("https://api.vercel.com/login/oauth/register"),
    resource: Some("https://mcp.vercel.com/"),
    ..REGISTERED_BASE
};

pub static AWS: Provider = Provider {
    name: "AWS",
    auth: "https://us-east-1.oauth.signin.aws/v1/authorize",
    token: "https://us-east-1.oauth.signin.aws/v1/token",
    register: Some("https://us-east-1.oauth.signin.aws/v1/register"),
    resource: Some("https://aws-mcp.us-east-1.api.aws/mcp"),
    ..REGISTERED_BASE
};

pub static NOTION: Provider = Provider {
    name: "Notion",
    auth: "https://mcp.notion.com/authorize",
    token: "https://mcp.notion.com/token",
    revoke: Some("https://mcp.notion.com/token"),
    register: Some("https://mcp.notion.com/register"),
    resource: Some("https://mcp.notion.com/mcp"),
    ..REGISTERED_BASE
};

pub static CANVA: Provider = Provider {
    name: "Canva",
    auth: "https://mcp.canva.com/authorize",
    token: "https://mcp.canva.com/token",
    revoke: Some("https://mcp.canva.com/token"),
    scopes: "profile:read design:meta:read design:content:read design:content:write folder:read folder:write asset:read asset:write brandkit:read brandtemplate:meta:read brandtemplate:content:read comment:read comment:write",
    register: Some("https://mcp.canva.com/register"),
    resource: Some("https://mcp.canva.com/mcp"),
    ..REGISTERED_BASE
};

/// Supabase: sin permiso para leer los secretos de las funciones. La persona elige la organización en su página.
pub static SUPABASE: Provider = Provider {
    name: "Supabase",
    auth: "https://api.supabase.com/v1/oauth/authorize",
    token: "https://api.supabase.com/v1/oauth/token",
    revoke: Some("https://api.supabase.com/v1/oauth/revoke"),
    revoke_json: true,
    scopes: "organizations:read projects:read projects:write database:read database:write analytics:read edge_functions:read edge_functions:write environment:read environment:write storage:read storage:write",
    register: Some("https://api.supabase.com/platform/oauth/apps/register"),
    resource: Some("https://mcp.supabase.com/mcp"),
    ..REGISTERED_BASE
};

/// El proveedor de un tipo de clave del catálogo («google», «microsoft»).
pub fn provider(tipo: &str) -> Option<&'static Provider> {
    match tipo {
        "google" => Some(&GOOGLE),
        "google-drive" => Some(&GOOGLE_DRIVE),
        "google-calendar" => Some(&GOOGLE_CALENDAR),
        "microsoft" => Some(&MICROSOFT),
        "microsoft-onedrive" => Some(&MICROSOFT_ONEDRIVE),
        "registro-vercel" => Some(&VERCEL),
        "registro-aws" => Some(&AWS),
        "registro-notion" => Some(&NOTION),
        "registro-canva" => Some(&CANVA),
        "registro-supabase" => Some(&SUPABASE),
        _ => None,
    }
}

impl Provider {
    /// El cliente de Excubia para este proveedor, si se compiló con él.
    pub fn builtin(&self) -> Option<(&'static str, &'static str)> {
        (self.builtin)()
    }
    /// Excubia se registra sola: no hay cliente que pedir a la persona.
    pub fn registers(&self) -> bool {
        self.register.is_some()
    }
}

/// La clave de acceso de esta hora de cada integración, para no pedir otra en cada turno.
static ACCESS: Mutex<Option<HashMap<String, (String, Instant)>>> = Mutex::new(None);

fn cache(id: &str, value: Option<(String, Instant)>) {
    let mut g = ACCESS.lock().unwrap_or_else(|e| e.into_inner());
    let map = g.get_or_insert_with(HashMap::new);
    match value {
        Some(v) => map.insert(id.to_owned(), v),
        None => map.remove(id),
    };
}

fn cached(id: &str) -> Option<String> {
    let g = ACCESS.lock().unwrap_or_else(|e| e.into_inner());
    g.as_ref()?.get(id).filter(|(_, until)| Instant::now() < *until).map(|(t, _)| t.clone())
}

fn stored(id: &str) -> Option<Value> {
    serde_json::from_str(&integration_keys::load(id)?).ok()
}

/// Un token pegado antes de que el servicio se conectara con la cuenta: sigue valiendo hasta que la persona entre o lo quite.
fn pasted(raw: &str) -> Option<String> {
    let raw = raw.trim();
    (!raw.is_empty() && !raw.starts_with('{')).then(|| raw.to_owned())
}

/// Las que el servicio ya no acepta (la persona retiró el permiso o caducó): hay que volver a entrar.
static DENIED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

fn set_denied(id: &str, denied: bool) {
    let mut g = DENIED.lock().unwrap_or_else(|e| e.into_inner());
    if denied { g.insert(id.to_owned()) } else { g.remove(id) };
}

/// El servicio dice que el permiso ya no vale; estar sin internet o que el servicio falle no cuenta.
fn is_denied(answer: &Value) -> bool {
    matches!(answer["error"].as_str(), Some("invalid_grant" | "invalid_client" | "unauthorized_client"))
}

/// Si hay una cuenta guardada que siga valiendo, sin preguntar por internet: la pantalla lo pide de todas a la vez.
pub fn connected(id: &str) -> bool {
    !DENIED.lock().unwrap_or_else(|e| e.into_inner()).contains(id) && integration_keys::load(id).is_some()
}

/// Con qué cuenta está conectada (para la pantalla), si lo está.
pub fn account(id: &str) -> Option<String> {
    stored(id)?["cuenta"].as_str().map(str::to_owned)
}

fn random(bytes: usize) -> Result<String, String> {
    use base64::Engine;
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buf))
}

fn form(pairs: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs).finish()
}

/// Las llamadas van en su propio hilo: el cliente bloqueante no puede correr dentro del runtime de tokio.
fn post(url: &'static str, body: String) -> Result<Value, String> {
    post_as(url, "application/x-www-form-urlencoded", body)
}

fn post_as(url: &'static str, kind: &'static str, body: String) -> Result<Value, String> {
    std::thread::spawn(move || {
        let r = reqwest::blocking::Client::new()
            .post(url)
            .header("content-type", kind)
            .body(body)
            .timeout(Duration::from_secs(30))
            .send()
            .map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_str(&r.text().map_err(|e| e.to_string())?).unwrap_or(Value::Null);
        Ok(v)
    })
    .join()
    .map_err(|_| "falló la conexión".to_string())?
}

/// Lo que devuelve el registro: el ID de cliente y, si el servicio da uno (Supabase), su secreto.
fn registration(v: &Value) -> Option<(String, String)> {
    Some((v["client_id"].as_str()?.to_owned(), v["client_secret"].as_str().unwrap_or_default().to_owned()))
}

/// Registra esta conexión en el servicio. PKCE protege; el secreto, si lo hay, se guarda con el permiso.
fn register(p: &'static Provider, url: &'static str, redirect: String) -> Result<(String, String), String> {
    let body = json!({ "client_name": "Excubia", "redirect_uris": [redirect], "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"], "token_endpoint_auth_method": "none" });
    std::thread::spawn(move || {
        let r = reqwest::blocking::Client::new().post(url).header("content-type", "application/json").body(body.to_string()).timeout(Duration::from_secs(30)).send().map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_str(&r.text().map_err(|e| e.to_string())?).unwrap_or(Value::Null);
        registration(&v).ok_or_else(|| format!("{} no aceptó el registro de Excubia: {}", p.name, v["error_description"].as_str().or(v["error"].as_str()).unwrap_or("respuesta inesperada")))
    })
    .join()
    .map_err(|_| "falló la conexión".to_string())?
}

fn email(p: &'static Provider, access: String) -> Result<String, String> {
    if p.profile.is_empty() {
        return Ok(format!("tu cuenta de {}", p.name));
    }
    std::thread::spawn(move || {
        let r = reqwest::blocking::Client::new().get(p.profile).bearer_auth(access).timeout(Duration::from_secs(30)).send().map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_str(&r.text().map_err(|e| e.to_string())?).unwrap_or(Value::Null);
        p.profile_fields
            .iter()
            .find_map(|f| v.pointer(&format!("/{f}")).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned))
            .ok_or_else(|| format!("{} no dio la cuenta: revisa que la API de ese servicio esté activada para el cliente.", p.name))
    })
    .join()
    .map_err(|_| "falló la conexión".to_string())?
}

/// Lo que el proveedor manda de vuelta al navegador: `GET /?code=…&state=…` (o `error=…`).
fn callback(line: &str) -> Option<Vec<(String, String)>> {
    let path = line.split_whitespace().nth(1)?;
    let query = path.split_once('?')?.1;
    Some(url::form_urlencoded::parse(query.as_bytes()).into_owned().collect())
}

fn check_client(p: &Provider, client_id: &str, client_secret: &str) -> Result<(), String> {
    let bad_id = client_id.is_empty() || p.client_suffix.is_some_and(|s| !client_id.ends_with(s));
    if bad_id || (p.needs_secret && client_secret.is_empty()) {
        return Err(match p.client_suffix {
            Some(s) => format!("Pon el ID de cliente (termina en {s}) y su secreto."),
            None => "Pon el ID de aplicación (cliente) de tu registro.".into(),
        });
    }
    Ok(())
}

/// Entrar: abre el navegador, espera la respuesta (media hora) y guarda el permiso. Devuelve la cuenta.
/// Si otro intento de la misma integración lo sustituye, el error va vacío: no hay nada que contar.
pub fn connect(p: &'static Provider, id: &str, client_id: &str, client_secret: &str, open: impl FnOnce(&str)) -> Result<String, String> {
    let (client_id, client_secret) = (client_id.trim(), client_secret.trim());
    if !p.registers() {
        check_client(p, client_id, client_secret)?;
    }
    let attempt = new_attempt(id);
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let redirect = format!("http://127.0.0.1:{}", listener.local_addr().map_err(|e| e.to_string())?.port());
    let (redirect, registered) = match p.register {
        Some(url) => {
            let r = format!("{redirect}/callback");
            let client = register(p, url, r.clone())?;
            (r, Some(client))
        }
        None => (redirect, None),
    };
    let (client_id, client_secret) = registered.as_ref().map_or((client_id, client_secret), |(i, s)| (i.as_str(), s.as_str()));
    let verifier = random(48)?;
    let state = random(16)?;
    let challenge = {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
    };
    let mut pairs = vec![
        ("client_id", client_id),
        ("redirect_uri", redirect.as_str()),
        ("response_type", "code"),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
        ("state", state.as_str()),
    ];
    if !p.scopes.is_empty() {
        pairs.push(("scope", p.scopes));
    }
    pairs.extend(p.resource.map(|r| ("resource", r)));
    pairs.extend_from_slice(p.extra);
    open(&format!("{}?{}", p.auth, form(&pairs)));

    // La respuesta del navegador; otras visitas (favicon…) se ignoran.
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let until = Instant::now() + WAIT;
    let params = loop {
        if !is_current(id, attempt) {
            return Err(String::new());
        }
        if Instant::now() > until {
            return Err(format!("No llegó la respuesta de {} en media hora. Vuelve a intentarlo.", p.name));
        }
        let Ok((mut stream, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(200));
            continue;
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut line = String::new();
        let _ = BufReader::new(&stream).read_line(&mut line);
        let Some(params) = callback(&line) else {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
            continue;
        };
        let ok = params.iter().any(|(k, _)| k == "code");
        let text = if ok { "Listo: ya puedes cerrar esta pestaña y volver a Excubia." } else { "No se conectó. Vuelve a Excubia para intentarlo de nuevo." };
        let body = format!("<!doctype html><meta charset=utf-8><title>Excubia</title><p style=\"font:18px system-ui;margin:3em\">{text}</p>");
        let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes());
        break params;
    };
    let get = |k: &str| params.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    if let Some(e) = get("error") {
        return Err(if e == "access_denied" { p.denied.into() } else { format!("{} respondió: {}", p.name, get("error_description").unwrap_or(e)) });
    }
    if get("state").as_deref() != Some(state.as_str()) {
        return Err("La respuesta no era de este intento de conexión. Vuelve a intentarlo.".into());
    }
    let code = get("code").ok_or(format!("{} no mandó el código.", p.name))?;
    let mut body = vec![("code", code.as_str()), ("client_id", client_id), ("redirect_uri", redirect.as_str()), ("grant_type", "authorization_code"), ("code_verifier", verifier.as_str())];
    if p.needs_secret || (p.registers() && !client_secret.is_empty()) {
        body.push(("client_secret", client_secret));
    }
    body.extend(p.resource.map(|r| ("resource", r)));
    let tok = post(p.token, form(&body))?;
    let (Some(access), Some(refresh)) = (tok["access_token"].as_str(), tok["refresh_token"].as_str()) else {
        return Err(format!("{} no dio el permiso: {}", p.name, tok["error_description"].as_str().or(tok["error"].as_str()).unwrap_or("respuesta inesperada")));
    };
    let cuenta = email(p, access.to_owned())?;
    let blob = json!({ "cliente": client_id, "secreto": client_secret, "refresh": refresh, "cuenta": cuenta });
    integration_keys::store(id, &blob.to_string())?;
    set_denied(id, false);
    let secs = tok["expires_in"].as_u64().unwrap_or(3600);
    cache(id, Some((access.to_owned(), Instant::now() + Duration::from_secs(secs.saturating_sub(120)))));
    Ok(cuenta)
}

/// La clave de acceso de esta hora (la renueva con el permiso guardado). Sin conexión o con el permiso retirado, nada.
pub fn access_token(p: &'static Provider, id: &str) -> Option<String> {
    if let Some(t) = cached(id) {
        return Some(t);
    }
    // Cada cuenta, de una en una: si dos conexiones la renuevan a la vez, el servicio cambia el permiso y la segunda lo
    // perdería. Cuentas distintas sí van a la vez: en fila, con catorce, eran más de diez segundos.
    static RENEWING: Mutex<BTreeMap<String, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());
    let mine = RENEWING.lock().unwrap_or_else(|e| e.into_inner()).entry(id.to_owned()).or_default().clone();
    let _one = mine.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(t) = cached(id) {
        return Some(t);
    }
    let raw = integration_keys::load(id)?;
    if let Some(t) = pasted(&raw) {
        return Some(t);
    }
    let mut s: Value = serde_json::from_str(&raw).ok()?;
    let mut body = vec![("client_id", s["cliente"].as_str()?), ("refresh_token", s["refresh"].as_str()?), ("grant_type", "refresh_token")];
    let secret = s["secreto"].as_str().unwrap_or_default();
    if p.needs_secret || (p.registers() && !secret.is_empty()) {
        body.push(("client_secret", secret));
    } else if p.resource.is_none() {
        body.push(("scope", p.scopes));
    }
    body.extend(p.resource.map(|r| ("resource", r)));
    let tok = post(p.token, form(&body)).ok()?;
    set_denied(id, is_denied(&tok));
    let access = tok["access_token"].as_str()?.to_owned();
    // Microsoft (y los de registro automático) cambia el permiso en cada renovación: se guarda el nuevo.
    if let Some(r) = tok["refresh_token"].as_str().filter(|r| Some(*r) != s["refresh"].as_str()) {
        s["refresh"] = json!(r);
        let _ = integration_keys::store(id, &s.to_string());
    }
    let secs = tok["expires_in"].as_u64().unwrap_or(3600);
    cache(id, Some((access.clone(), Instant::now() + Duration::from_secs(secs.saturating_sub(120)))));
    Some(access)
}

/// Desconectar: retira el permiso en el proveedor (si se puede) y lo borra de este PC. `shared`: otra integración sigue
/// conectada con el mismo proveedor; Google retira el permiso de toda la app a la vez, así que entonces solo se borra aquí.
pub fn disconnect(p: &'static Provider, id: &str, shared: bool) -> Result<(), String> {
    if let (Some(revoke), Some(s)) = (p.revoke.filter(|_| !shared), stored(id)) {
        if p.revoke_json {
            let body = json!({ "client_id": s["cliente"], "client_secret": s["secreto"], "refresh_token": s["refresh"] });
            let _ = post_as(revoke, "application/json", body.to_string());
        } else if let Some(r) = s["refresh"].as_str() {
            let _ = post(revoke, form(&[("token", r)]));
        }
    }
    cache(id, None);
    set_denied(id, false);
    integration_keys::remove(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_y_gmail_piden_cada_uno_lo_suyo() {
        let (g, d) = (provider("google").unwrap(), provider("google-drive").unwrap());
        assert!(g.scopes.contains("gmail") && !g.scopes.contains("drive"));
        assert!(d.scopes.contains("drive.readonly") && !d.scopes.contains("gmail"));
        assert_eq!((d.name, d.token), (g.name, g.token));
        let c = provider("google-calendar").unwrap();
        assert!(c.scopes.split(' ').all(|s| s.contains("/auth/calendar.")) && !g.scopes.contains("calendar"));
        let v = serde_json::json!({ "user": { "emailAddress": "a@b.c" } });
        assert_eq!(v.pointer(&format!("/{}", d.profile_fields[0])).and_then(Value::as_str), Some("a@b.c"));
    }

    #[test]
    fn lee_la_respuesta_del_navegador() {
        let p = callback("GET /?state=abc&code=4%2F0Ab&scope=x HTTP/1.1").unwrap();
        assert!(p.contains(&("code".into(), "4/0Ab".into())) && p.contains(&("state".into(), "abc".into())));
        assert!(callback("GET /favicon.ico HTTP/1.1").is_none());
    }

    #[test]
    fn rechaza_un_cliente_que_no_es_de_google() {
        assert!(connect(&GOOGLE, "gmail", "cualquier-cosa", "x", |_| panic!("no abre el navegador")).is_err());
        assert!(connect(&GOOGLE, "gmail", "1-a.apps.googleusercontent.com", " ", |_| panic!("no abre el navegador")).is_err());
    }

    #[test]
    fn onedrive_y_outlook_piden_cada_uno_lo_suyo() {
        let (o, d) = (provider("microsoft").unwrap(), provider("microsoft-onedrive").unwrap());
        assert!(o.scopes.contains("Mail.") && !o.scopes.contains("Files."));
        assert!(d.scopes.contains("Files.ReadWrite") && !d.scopes.contains("Mail."));
        assert_eq!((d.name, d.token, d.needs_secret), (o.name, o.token, false));
    }

    #[test]
    fn volver_a_pulsar_retira_el_intento_anterior() {
        let first = new_attempt("prueba-intentos");
        assert!(is_current("prueba-intentos", first));
        let second = new_attempt("prueba-intentos");
        assert!(!is_current("prueba-intentos", first));
        assert!(is_current("prueba-intentos", second));
        new_attempt("prueba-otra");
        assert!(is_current("prueba-intentos", second));
    }

    #[test]
    fn vercel_y_aws_se_registran_solas_y_piden_permiso_para_su_servidor() {
        for (tipo, host) in [("registro-vercel", "https://mcp.vercel.com"), ("registro-aws", "https://aws-mcp."), ("registro-notion", "https://mcp.notion.com"), ("registro-canva", "https://mcp.canva.com"), ("registro-supabase", "https://mcp.supabase.com/mcp")] {
            let p = provider(tipo).unwrap();
            assert!(p.registers() && !p.needs_secret && p.builtin().is_none());
            assert!(p.resource.unwrap().starts_with(host));
            assert_eq!(email(p, "x".into()).unwrap(), format!("tu cuenta de {}", p.name));
        }
        assert!(!provider("google").unwrap().registers() && !provider("microsoft").unwrap().registers());
    }

    #[test]
    fn supabase_da_un_secreto_y_el_token_pegado_antes_sigue_valiendo() {
        assert_eq!(registration(&json!({ "client_id": "a", "client_secret": "b" })), Some(("a".into(), "b".into())));
        assert_eq!(registration(&json!({ "client_id": "a" })), Some(("a".into(), String::new())));
        assert!(registration(&json!({ "error": "x" })).is_none());
        assert_eq!(pasted(" sbp_x ").as_deref(), Some("sbp_x"));
        assert!(pasted("{\"refresh\":\"r\"}").is_none() && pasted(" ").is_none());
        assert!(!SUPABASE.scopes.contains("secrets"));
    }

    #[test]
    fn solo_un_permiso_rechazado_pide_volver_a_entrar() {
        assert!(super::is_denied(&serde_json::json!({ "error": "invalid_grant" })));
        for other in [serde_json::json!(null), serde_json::json!({ "error": "temporarily_unavailable" }), serde_json::json!({ "access_token": "x" })] {
            assert!(!super::is_denied(&other), "{other}");
        }
    }

    #[test]
    fn microsoft_no_pide_secreto() {
        assert!(check_client(&MICROSOFT, "11111111-2222-3333-4444-555555555555", "").is_ok());
        assert!(check_client(&MICROSOFT, "", "").is_err());
    }

    #[test]
    fn cada_integracion_tiene_su_clave_de_acceso() {
        cache("a", Some(("ta".into(), Instant::now() + Duration::from_secs(60))));
        cache("b", Some(("tb".into(), Instant::now() + Duration::from_secs(60))));
        assert_eq!(cached("a").as_deref(), Some("ta"));
        assert_eq!(cached("b").as_deref(), Some("tb"));
        cache("a", None);
        assert!(cached("a").is_none());
    }
}
