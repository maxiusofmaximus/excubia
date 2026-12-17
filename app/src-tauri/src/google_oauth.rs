//! Conectar una cuenta de Google (Gmail) con su propio inicio de sesión: la persona pone el cliente OAuth que creó en
//! Google Cloud, entra en su navegador y Excubia guarda el permiso (refresh token) en el almacén de Windows.
//! En cada turno, el agente recibe solo una clave de acceso de una hora; el permiso y el secreto nunca salen de aquí.

use keyring::Entry;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const SERVICE: &str = "dev.excubia.app";
const AUTH: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN: &str = "https://oauth2.googleapis.com/token";
const REVOKE: &str = "https://oauth2.googleapis.com/revoke";
const PROFILE: &str = "https://gmail.googleapis.com/gmail/v1/users/me/profile";
/// Leer, redactar y enviar, y ordenar (etiquetas, papelera). Enviar o cambiar algo pasa siempre por la tarjeta de Excubia.
const SCOPES: &str = "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.modify";
const WAIT: Duration = Duration::from_secs(300);

/// El cliente de Excubia, puesto al compilar (EXCUBIA_GOOGLE_CLIENT_ID / _SECRET; nunca en el repositorio). Con él, la
/// persona solo pulsa «Entrar con Google». En una app de escritorio Google no trata ese secreto como secreto (PKCE protege).
pub fn builtin() -> Option<(&'static str, &'static str)> {
    match (option_env!("EXCUBIA_GOOGLE_CLIENT_ID"), option_env!("EXCUBIA_GOOGLE_CLIENT_SECRET")) {
        (Some(id), Some(secret)) if !id.trim().is_empty() && !secret.trim().is_empty() => Some((id, secret)),
        _ => None,
    }
}

/// La clave de acceso de esta hora, para no pedir otra en cada turno.
static ACCESS: Mutex<Option<(String, Instant)>> = Mutex::new(None);

fn entry(id: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, &format!("integracion:{id}")).map_err(|e| e.to_string())
}

fn stored(id: &str) -> Option<Value> {
    serde_json::from_str(&entry(id).ok()?.get_password().ok()?).ok()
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

/// Las llamadas a Google van en su propio hilo: el cliente bloqueante no puede correr dentro del runtime de tokio.
fn post(url: &'static str, body: String) -> Result<Value, String> {
    std::thread::spawn(move || {
        let r = reqwest::blocking::Client::new()
            .post(url)
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body)
            .timeout(Duration::from_secs(30))
            .send()
            .map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_str(&r.text().map_err(|e| e.to_string())?).unwrap_or(Value::Null);
        Ok(v)
    })
    .join()
    .map_err(|_| "falló la conexión con Google".to_string())?
}

fn email(access: String) -> Result<String, String> {
    std::thread::spawn(move || {
        let r = reqwest::blocking::Client::new().get(PROFILE).bearer_auth(access).timeout(Duration::from_secs(30)).send().map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_str(&r.text().map_err(|e| e.to_string())?).unwrap_or(Value::Null);
        v["emailAddress"].as_str().map(str::to_owned).ok_or_else(|| "Google no dio la cuenta: revisa que la Gmail API esté activada en tu proyecto.".to_string())
    })
    .join()
    .map_err(|_| "falló la conexión con Google".to_string())?
}

/// Lo que Google manda de vuelta al navegador: `GET /?code=…&state=…` (o `error=…`).
fn callback(line: &str) -> Option<Vec<(String, String)>> {
    let path = line.split_whitespace().nth(1)?;
    let query = path.split_once('?')?.1;
    Some(url::form_urlencoded::parse(query.as_bytes()).into_owned().collect())
}

/// Entrar con Google: abre el navegador, espera la respuesta (cinco minutos) y guarda el permiso. Devuelve la cuenta.
pub fn connect(id: &str, client_id: &str, client_secret: &str, open: impl FnOnce(&str)) -> Result<String, String> {
    let (client_id, client_secret) = (client_id.trim(), client_secret.trim());
    if client_id.is_empty() || client_secret.is_empty() || !client_id.ends_with(".apps.googleusercontent.com") {
        return Err("Pon el ID de cliente (termina en .apps.googleusercontent.com) y su secreto.".into());
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let redirect = format!("http://127.0.0.1:{}", listener.local_addr().map_err(|e| e.to_string())?.port());
    let verifier = random(48)?;
    let state = random(16)?;
    let challenge = {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
    };
    let url = format!(
        "{AUTH}?{}",
        form(&[
            ("client_id", client_id),
            ("redirect_uri", &redirect),
            ("response_type", "code"),
            ("scope", SCOPES),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("state", &state),
            ("access_type", "offline"),
            ("prompt", "consent"),
        ])
    );
    open(&url);

    // La respuesta del navegador; otras visitas (favicon…) se ignoran.
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let until = Instant::now() + WAIT;
    let params = loop {
        if Instant::now() > until {
            return Err("No llegó la respuesta de Google en cinco minutos. Vuelve a intentarlo.".into());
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
        return Err(if e == "access_denied" { "No diste el permiso en Google (o la cuenta no está entre los usuarios de prueba del proyecto).".into() } else { format!("Google respondió: {e}") });
    }
    if get("state").as_deref() != Some(state.as_str()) {
        return Err("La respuesta no era de este intento de conexión. Vuelve a intentarlo.".into());
    }
    let code = get("code").ok_or("Google no mandó el código.")?;
    let tok = post(TOKEN, form(&[("code", &code), ("client_id", client_id), ("client_secret", client_secret), ("redirect_uri", &redirect), ("grant_type", "authorization_code"), ("code_verifier", &verifier)]))?;
    let (Some(access), Some(refresh)) = (tok["access_token"].as_str(), tok["refresh_token"].as_str()) else {
        return Err(format!("Google no dio el permiso: {}", tok["error_description"].as_str().or(tok["error"].as_str()).unwrap_or("respuesta inesperada")));
    };
    let cuenta = email(access.to_owned())?;
    let blob = json!({ "cliente": client_id, "secreto": client_secret, "refresh": refresh, "cuenta": cuenta });
    entry(id)?.set_password(&blob.to_string()).map_err(|e| e.to_string())?;
    let secs = tok["expires_in"].as_u64().unwrap_or(3600);
    *ACCESS.lock().unwrap_or_else(|e| e.into_inner()) = Some((access.to_owned(), Instant::now() + Duration::from_secs(secs.saturating_sub(120))));
    Ok(cuenta)
}

/// La clave de acceso de esta hora (la renueva con el permiso guardado). Sin conexión o con el permiso retirado, nada.
pub fn access_token(id: &str) -> Option<String> {
    if let Some((t, until)) = ACCESS.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        if Instant::now() < until {
            return Some(t);
        }
    }
    let s = stored(id)?;
    let tok = post(TOKEN, form(&[("client_id", s["cliente"].as_str()?), ("client_secret", s["secreto"].as_str()?), ("refresh_token", s["refresh"].as_str()?), ("grant_type", "refresh_token")])).ok()?;
    let access = tok["access_token"].as_str()?.to_owned();
    let secs = tok["expires_in"].as_u64().unwrap_or(3600);
    *ACCESS.lock().unwrap_or_else(|e| e.into_inner()) = Some((access.clone(), Instant::now() + Duration::from_secs(secs.saturating_sub(120))));
    Some(access)
}

/// Desconectar: retira el permiso en Google y lo borra de este PC.
pub fn disconnect(id: &str) -> Result<(), String> {
    if let Some(r) = stored(id).and_then(|s| s["refresh"].as_str().map(str::to_owned)) {
        let _ = post(REVOKE, form(&[("token", &r)]));
    }
    *ACCESS.lock().unwrap_or_else(|e| e.into_inner()) = None;
    match entry(id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lee_la_respuesta_del_navegador() {
        let p = callback("GET /?state=abc&code=4%2F0Ab&scope=x HTTP/1.1").unwrap();
        assert!(p.contains(&("code".into(), "4/0Ab".into())) && p.contains(&("state".into(), "abc".into())));
        assert!(callback("GET /favicon.ico HTTP/1.1").is_none());
    }

    #[test]
    fn rechaza_un_cliente_que_no_es_de_google() {
        assert!(connect("gmail", "cualquier-cosa", "x", |_| panic!("no abre el navegador")).is_err());
        assert!(connect("gmail", "1-a.apps.googleusercontent.com", " ", |_| panic!("no abre el navegador")).is_err());
    }
}
