//! Voz con ElevenLabs (opcional, con la clave de la persona): dictado en vivo y leer respuestas en voz alta.
//! La clave no sale de aquí hacia la pantalla: la ventana recibe un pase de un solo uso para el dictado en vivo.

use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

pub const ID: &str = "elevenlabs";
const API: &str = "https://api.elevenlabs.io";
/// El más preciso para lo grabado; el dictado en vivo usa `scribe_v3_live` (en la ventana).
const LISTEN_MODEL: &str = "scribe_v3";
/// El rápido: cuesta la mitad y empieza a sonar antes.
const SPEAK_MODEL: &str = "eleven_flash_v2_5";
/// «George», una de las voces que trae cualquier cuenta. Si la cuenta no la tiene, se usa la primera suya.
const DEFAULT_VOICE: &str = "JBFqnCBsd6RMkjVDRZzb";
const VOICE_FILE: &str = "voz-elevenlabs.txt";
/// Tope por petición: la ventana parte lo largo en trozos.
const MAX_SPEAK_CHARS: usize = 2_000;

fn key() -> Result<String, String> {
    crate::integration_keys::load(ID).filter(|k| !k.trim().is_empty()).ok_or_else(|| "Falta la clave de ElevenLabs (Integraciones).".into())
}

/// El error de ElevenLabs en palabras de la persona. Nunca lleva la clave ni la respuesta entera.
fn explain(status: u16, body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let d = &v["detail"];
    let code = d["status"].as_str().or(d["code"].as_str()).unwrap_or_default();
    let message = d["message"].as_str().unwrap_or_default();
    if code.contains("quota") || status == 402 {
        return "Se acabaron los créditos de tu cuenta de ElevenLabs, o este uso pide un plan de pago.".into();
    }
    if code.contains("permission") || message.contains("missing the permission") {
        return "A tu clave de ElevenLabs le falta un permiso. Necesita «Text to Speech», «Speech to Text» y «Voices» (leer).".into();
    }
    match status {
        401 | 403 => "ElevenLabs no aceptó la clave. Pon una nueva en Integraciones.".into(),
        429 => "ElevenLabs está ocupado o llegaste a su límite de usos a la vez. Prueba en un momento.".into(),
        _ => format!("ElevenLabs respondió con un error ({status})."),
    }
}

fn client(secs: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder().connect_timeout(Duration::from_secs(8)).timeout(Duration::from_secs(secs)).build().map_err(|e| e.to_string())
}

fn send(req: reqwest::blocking::RequestBuilder) -> Result<reqwest::blocking::Response, (u16, String)> {
    let key = key().map_err(|e| (0, e))?;
    let r = req.header("xi-api-key", key.trim()).send().map_err(|_| (0, "No se pudo hablar con ElevenLabs. Revisa tu conexión a internet.".to_owned()))?;
    let status = r.status().as_u16();
    if r.status().is_success() {
        return Ok(r);
    }
    Err((status, explain(status, &r.text().unwrap_or_default())))
}

fn json_of(r: reqwest::blocking::Response) -> Result<Value, String> {
    let text = r.text().map_err(|_| "La respuesta de ElevenLabs llegó cortada.".to_owned())?;
    serde_json::from_str(&text).map_err(|_| "No entendí la respuesta de ElevenLabs.".to_owned())
}

/// Un pase de un solo uso para que la ventana transcriba en vivo sin ver la clave.
pub fn live_token() -> Result<String, String> {
    let r = send(client(15)?.post(format!("{API}/v1/single-use-token/realtime_scribe"))).map_err(|e| e.1)?;
    json_of(r)?["token"].as_str().map(str::to_owned).ok_or_else(|| "ElevenLabs no dio el pase para dictar.".into())
}

/// El cuerpo multipart con el WAV y sus datos.
fn form(wav: &[u8], lang: &str, boundary: &str) -> Vec<u8> {
    let mut body = Vec::with_capacity(wav.len() + 600);
    for (name, value) in [("model_id", LISTEN_MODEL), ("language_code", lang), ("tag_audio_events", "false")] {
        body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes());
    }
    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"dictado.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes());
    body.extend_from_slice(wav);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

/// Transcribe un WAV ya grabado (el celular, o el PC si el dictado en vivo se cortó).
pub fn transcribe(wav: &[u8], lang: &str) -> Result<String, String> {
    if wav.len() < 44 || &wav[..4] != b"RIFF" {
        return Err("El audio no llegó bien.".into());
    }
    let boundary = "excubia-7f3a9c51d2e84b60";
    let req = client(90)?
        .post(format!("{API}/v1/speech-to-text"))
        .header("content-type", format!("multipart/form-data; boundary={boundary}"))
        .body(form(wav, lang, boundary));
    let v = json_of(send(req).map_err(|e| e.1)?)?;
    Ok(v["text"].as_str().unwrap_or_default().trim().to_owned())
}

/// Las voces de la cuenta: `[{ id, nombre }]`.
pub fn voices() -> Result<Vec<Value>, String> {
    let v = json_of(send(client(20)?.get(format!("{API}/v2/voices?page_size=100"))).map_err(|e| e.1)?)?;
    Ok(voice_list(&v))
}

fn voice_list(v: &Value) -> Vec<Value> {
    v["voices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| Some(json!({ "id": x["voice_id"].as_str().filter(|id| valid_voice(id))?, "nombre": x["name"].as_str()? })))
        .collect()
}

/// Un id de voz va dentro de la dirección: solo letras y números.
fn valid_voice(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric())
}

pub fn voice(data_dir: &Path) -> String {
    std::fs::read_to_string(data_dir.join(VOICE_FILE)).ok().map(|s| s.trim().to_owned()).filter(|v| valid_voice(v)).unwrap_or_else(|| DEFAULT_VOICE.into())
}

pub fn choose_voice(data_dir: &Path, id: &str) -> Result<(), String> {
    if !valid_voice(id) {
        return Err("Esa voz no es válida.".into());
    }
    std::fs::write(data_dir.join(VOICE_FILE), id).map_err(|e| e.to_string())
}

fn say(voice: &str, text: &str) -> Result<Vec<u8>, (u16, String)> {
    let req = client(60)
        .map_err(|e| (0, e))?
        .post(format!("{API}/v1/text-to-speech/{voice}?output_format=mp3_44100_64"))
        .header("content-type", "application/json")
        .body(json!({ "text": text, "model_id": SPEAK_MODEL }).to_string());
    let audio = send(req)?.bytes().map_err(|_| (0, "El audio llegó cortado.".to_owned()))?;
    Ok(audio.to_vec())
}

/// Lee un trozo de texto en voz alta (MP3).
pub fn speak(data_dir: &Path, text: &str) -> Result<Vec<u8>, String> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > MAX_SPEAK_CHARS {
        return Err("No hay texto para leer, o es demasiado largo de una vez.".into());
    }
    let chosen = voice(data_dir);
    match say(&chosen, text) {
        // Esa voz ya no está en la cuenta: la primera que tenga, y queda elegida.
        Err((400 | 404, why)) => {
            let other = voices()?.into_iter().filter_map(|v| v["id"].as_str().map(str::to_owned)).find(|id| *id != chosen).ok_or(why)?;
            let audio = say(&other, text).map_err(|e| e.1)?;
            let _ = choose_voice(data_dir, &other);
            Ok(audio)
        }
        r => r.map_err(|e| e.1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn los_errores_se_entienden_y_no_llevan_la_respuesta() {
        assert!(explain(401, r#"{"detail":{"status":"quota_exceeded","message":"x"}}"#).contains("créditos"));
        assert!(explain(401, r#"{"detail":{"status":"missing_permissions","message":"x"}}"#).contains("permiso"));
        assert!(explain(401, r#"{"detail":{"status":"invalid_api_key","message":"sk_x"}}"#).contains("no aceptó la clave"));
        let raro = explain(500, "<html>sk_secreto</html>");
        assert!(raro.contains("500") && !raro.contains("sk_"), "{raro}");
    }

    #[test]
    fn el_formulario_lleva_el_modelo_y_el_audio_entero() {
        let f = form(b"RIFFdatos", "es", "LIM");
        let s = String::from_utf8_lossy(&f);
        assert!(s.contains("name=\"model_id\"\r\n\r\nscribe_v3\r\n") && s.contains("name=\"language_code\"\r\n\r\nes\r\n"));
        assert!(s.contains("Content-Type: audio/wav\r\n\r\nRIFFdatos\r\n--LIM--\r\n"));
    }

    #[test]
    fn las_voces_y_la_elegida() {
        let v = json!({ "voices": [{ "voice_id": "JBFqnCBsd6RMkjVDRZzb", "name": "George" }, { "voice_id": "../otra", "name": "Mala" }] });
        assert_eq!(voice_list(&v), vec![json!({ "id": "JBFqnCBsd6RMkjVDRZzb", "nombre": "George" })]);
        let dir = std::env::temp_dir().join(format!("excubia-voz-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(voice(&dir), DEFAULT_VOICE);
        assert!(choose_voice(&dir, "../../x").is_err());
        choose_voice(&dir, "abcdefgh1234").unwrap();
        assert_eq!(voice(&dir), "abcdefgh1234");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
