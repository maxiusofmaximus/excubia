//! Voz con ElevenLabs (opcional, con la cuenta de la persona): dictado en vivo y leer respuestas en voz alta.
//! Se conecta entrando con la cuenta (con el CLI oficial, que guarda la sesión en Windows) o pegando una clave API.
//! Ni la sesión ni la clave llegan a la pantalla: la ventana recibe un pase de un solo uso para el dictado en vivo.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const ID: &str = "elevenlabs";
const API: &str = "https://api.elevenlabs.io";
/// El más preciso para lo grabado; el dictado en vivo usa `scribe_v3_live` (en la ventana).
const LISTEN_MODEL: &str = "scribe_v3";
/// El rápido: cuesta la mitad y empieza a sonar antes.
const SPEAK_MODEL: &str = "eleven_flash_v2_5";
const SPEAK_FORMAT: &str = "mp3_44100_64";
/// «George», una de las voces que trae cualquier cuenta. Si la cuenta no la tiene, se usa la primera suya.
const DEFAULT_VOICE: &str = "JBFqnCBsd6RMkjVDRZzb";
const VOICE_FILE: &str = "voz-elevenlabs.txt";
/// Tope por petición: la ventana parte lo largo en trozos.
const MAX_SPEAK_CHARS: usize = 2_000;

/// El CLI oficial (github.com/elevenlabs/cli, MIT), en una versión fija y con su huella.
const CLI_URL: &str = "https://github.com/elevenlabs/cli/releases/download/v1.20.0/elevenlabs-cli-x86_64-pc-windows-msvc.zip";
const CLI_SHA256: &str = "d8f30a69a589496951a14a2fa21976f8bcd19829c8222665135ff033d5f0dac0";
/// Lo que se guarda en vez de una clave cuando se entró con la cuenta. La segunda: la sesión del CLI ya estaba en este
/// PC, la abrió la persona por su cuenta, y al desconectar no se le cierra.
const VIA_CLI: &str = "cuenta";
const VIA_CLI_SHARED: &str = "cuenta-del-pc";

enum Way {
    Key(String),
    Account,
}

fn stored() -> String {
    crate::integration_keys::load(ID).map(|k| k.trim().to_owned()).unwrap_or_default()
}

fn way() -> Result<Way, String> {
    match stored().as_str() {
        "" => Err("Conecta ElevenLabs en Integraciones.".into()),
        VIA_CLI | VIA_CLI_SHARED => Ok(Way::Account),
        k => Ok(Way::Key(k.to_owned())),
    }
}

/// Si está conectada entrando con la cuenta (y no con una clave).
pub fn by_account() -> bool {
    matches!(way(), Ok(Way::Account))
}

fn cli_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("elevenlabs")
}

fn cli(data_dir: &Path) -> PathBuf {
    cli_dir(data_dir).join("elevenlabs.exe")
}

fn install_cli(data_dir: &Path) -> Result<(), String> {
    if cli(data_dir).is_file() {
        return Ok(());
    }
    let base = cli_dir(data_dir);
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let (part, staging) = (base.join("cli.descarga"), base.join("cli.nuevo"));
    crate::engines::download(CLI_URL, CLI_SHA256, &part, |_| ())?;
    let _ = std::fs::remove_dir_all(&staging);
    let unzipped = crate::engines::unzip(&part, &staging);
    let _ = std::fs::remove_file(&part);
    unzipped?;
    let moved = std::fs::rename(staging.join("elevenlabs.exe"), cli(data_dir)).map_err(|_| "El paquete de ElevenLabs no trae el programa esperado.".to_owned());
    let _ = std::fs::remove_dir_all(&staging);
    moved
}

fn command(data_dir: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new(cli(data_dir));
    // La sesión de la cuenta, no una clave que hubiera en el entorno; y sin estadísticas.
    cmd.args(args).env_remove("ELEVENLABS_API_KEY").env("DO_NOT_TRACK", "1").stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // sin abrir una consola
    }
    cmd
}

/// Ejecuta el CLI y devuelve lo que responde (JSON).
fn run_cli(data_dir: &Path, args: &[&str]) -> Result<Value, (u16, String)> {
    let mut full = args.to_vec();
    full.extend(["--format", "json"]);
    let out = command(data_dir, &full).output().map_err(|_| (0, "Falta el programa de ElevenLabs: vuelve a conectar la cuenta en Integraciones.".to_owned()))?;
    let text = String::from_utf8_lossy(&out.stdout);
    if out.status.success() {
        return Ok(serde_json::from_str(&text).unwrap_or(Value::Null));
    }
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    Err(cli_error(&v["error"]))
}

fn cli_error(e: &Value) -> (u16, String) {
    let status = e["code"].as_u64().and_then(|c| u16::try_from(c).ok()).unwrap_or(0);
    let detail = &e["details"]["detail"];
    if status == 401 && e["reason"] == "authError" {
        return (status, "La sesión de ElevenLabs caducó. Vuelve a entrar en Integraciones.".into());
    }
    if status == 0 {
        return (0, "No se pudo hablar con ElevenLabs. Revisa tu conexión a internet.".into());
    }
    let body = json!({ "detail": { "status": detail["status"], "code": detail["code"], "message": e["message"] } }).to_string();
    (status, explain(status, &body))
}

fn logged_in(data_dir: &Path) -> bool {
    run_cli(data_dir, &["auth", "status"]).is_ok_and(|v| session_open(&v))
}

fn session_open(v: &Value) -> bool {
    v["schemes"].as_array().is_some_and(|s| s.iter().any(|x| x["logged_in"] == true))
}

/// Entrar con la cuenta: prepara el CLI, abre el navegador y espera (diez minutos).
pub fn sign_in(data_dir: &Path) -> Result<(), String> {
    install_cli(data_dir)?;
    if logged_in(data_dir) {
        // Una sesión que ya estaba: si la abrió Excubia, sigue siendo suya.
        let mark = if stored() == VIA_CLI { VIA_CLI } else { VIA_CLI_SHARED };
        return crate::integration_keys::store(ID, mark);
    }
    let mut child = command(data_dir, &["auth", "login"]).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| format!("No se pudo abrir el inicio de sesión: {e}"))?;
    let until = Instant::now() + Duration::from_secs(600);
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(_) => break,
            None if Instant::now() > until => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("No llegó la respuesta de ElevenLabs en diez minutos. Vuelve a intentarlo.".into());
            }
            None => std::thread::sleep(Duration::from_millis(300)),
        }
    }
    if !logged_in(data_dir) {
        return Err("No se conectó con ElevenLabs. Vuelve a intentarlo y pulsa «Autorizar» en el navegador.".into());
    }
    crate::integration_keys::store(ID, VIA_CLI)
}

/// Antes de quitar o cambiar la conexión: cierra la sesión que abrió Excubia (la que abrió la persona, no).
pub fn sign_out(data_dir: &Path) {
    if stored() == VIA_CLI {
        let _ = run_cli(data_dir, &["auth", "logout"]);
    }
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

fn send(key: &str, req: reqwest::blocking::RequestBuilder) -> Result<reqwest::blocking::Response, (u16, String)> {
    let r = req.header("xi-api-key", key).send().map_err(|_| (0, "No se pudo hablar con ElevenLabs. Revisa tu conexión a internet.".to_owned()))?;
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

/// Una petición sin cuerpo tiene que decir que mide cero: si no, ElevenLabs la rechaza (411).
fn empty_post(r: reqwest::blocking::RequestBuilder) -> reqwest::blocking::RequestBuilder {
    r.header("content-length", "0").body("")
}

/// Un pase de un solo uso para que la ventana transcriba en vivo sin ver la clave.
pub fn live_token(data_dir: &Path) -> Result<String, String> {
    let v = match way()? {
        Way::Key(k) => json_of(send(&k, empty_post(client(15)?.post(format!("{API}/v1/single-use-token/realtime_scribe")))).map_err(|e| e.1)?)?,
        Way::Account => run_cli(data_dir, &["tokens", "single-use", "create", "--token-type", "realtime_scribe"]).map_err(|e| e.1)?,
    };
    v["token"].as_str().map(str::to_owned).ok_or_else(|| "ElevenLabs no dio el pase para dictar.".into())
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
pub fn transcribe(data_dir: &Path, wav: &[u8], lang: &str) -> Result<String, String> {
    if wav.len() < 44 || &wav[..4] != b"RIFF" {
        return Err("El audio no llegó bien.".into());
    }
    let v = match way()? {
        Way::Key(k) => {
            let boundary = "excubia-7f3a9c51d2e84b60";
            let req = client(90)?
                .post(format!("{API}/v1/speech-to-text"))
                .header("content-type", format!("multipart/form-data; boundary={boundary}"))
                .body(form(wav, lang, boundary));
            json_of(send(&k, req).map_err(|e| e.1)?)?
        }
        Way::Account => {
            let file = scratch(data_dir, "wav");
            std::fs::write(&file, wav).map_err(|e| e.to_string())?;
            let path = file.to_string_lossy();
            let r = run_cli(data_dir, &["speech-to-text", "convert", "--file", &path, "--model-id", LISTEN_MODEL, "--language-code", lang, "--tag-audio-events", "false"]);
            let _ = std::fs::remove_file(&file);
            r.map_err(|e| e.1)?
        }
    };
    Ok(v["text"].as_str().unwrap_or_default().trim().to_owned())
}

/// Un archivo de paso para el CLI, con nombre propio (puede haber dos a la vez).
fn scratch(data_dir: &Path, ext: &str) -> PathBuf {
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    cli_dir(data_dir).join(format!("paso-{}-{n}.{ext}", std::process::id()))
}

/// Las voces de la cuenta: `[{ id, nombre }]`.
pub fn voices(data_dir: &Path) -> Result<Vec<Value>, String> {
    let v = match way()? {
        Way::Key(k) => json_of(send(&k, client(20)?.get(format!("{API}/v2/voices?page_size=100"))).map_err(|e| e.1)?)?,
        Way::Account => run_cli(data_dir, &["voices", "search", "--page-size", "100"]).map_err(|e| e.1)?,
    };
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

fn say(data_dir: &Path, voice: &str, text: &str) -> Result<Vec<u8>, (u16, String)> {
    let key = match way().map_err(|e| (0, e))? {
        Way::Key(k) => k,
        Way::Account => {
            let file = scratch(data_dir, "mp3");
            let (path, said) = (file.to_string_lossy(), format!("--text={text}")); // con «=»: el texto puede empezar por guion
            let r = run_cli(data_dir, &["text-to-speech", "convert", "--voice-id", voice, "--model-id", SPEAK_MODEL, &said, "--output-format", SPEAK_FORMAT, "--output", &path]);
            let audio = std::fs::read(&file).map_err(|_| (0, "El audio no llegó.".to_owned()));
            let _ = std::fs::remove_file(&file);
            return r.and(audio);
        }
    };
    let req = client(60)
        .map_err(|e| (0, e))?
        .post(format!("{API}/v1/text-to-speech/{voice}?output_format={SPEAK_FORMAT}"))
        .header("content-type", "application/json")
        .body(json!({ "text": text, "model_id": SPEAK_MODEL }).to_string());
    let audio = send(&key, req)?.bytes().map_err(|_| (0, "El audio llegó cortado.".to_owned()))?;
    Ok(audio.to_vec())
}

/// Lee un trozo de texto en voz alta (MP3).
pub fn speak(data_dir: &Path, text: &str) -> Result<Vec<u8>, String> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > MAX_SPEAK_CHARS {
        return Err("No hay texto para leer, o es demasiado largo de una vez.".into());
    }
    let chosen = voice(data_dir);
    match say(data_dir, &chosen, text) {
        // Esa voz ya no está en la cuenta: la primera que tenga, y queda elegida.
        Err((400 | 404, why)) => {
            let other = voices(data_dir)?.into_iter().filter_map(|v| v["id"].as_str().map(str::to_owned)).find(|id| *id != chosen).ok_or(why)?;
            let audio = say(data_dir, &other, text).map_err(|e| e.1)?;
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
    fn el_cli_se_entiende_igual_que_la_clave() {
        let open = json!({ "schemes": [{ "scheme": "OAuth", "logged_in": true }] });
        assert!(session_open(&open) && !session_open(&json!({ "schemes": [{ "logged_in": false }] })) && !session_open(&Value::Null));
        assert!(cli_error(&json!({ "code": 401, "reason": "authError", "message": "Access denied." })).1.contains("caducó"));
        let sin_creditos = json!({ "code": 401, "reason": "unauthorized", "message": "x", "details": { "detail": { "status": "quota_exceeded" } } });
        assert!(cli_error(&sin_creditos).1.contains("créditos"));
        assert_eq!(cli_error(&json!({ "code": 404, "message": "x" })).0, 404);
        assert!(cli_error(&Value::Null).1.contains("conexión"));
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
