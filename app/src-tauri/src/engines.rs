//! Los otros motores de Alfred: ChatGPT (Codex), Opencode y Antigravity. Excubia los instala desde sus
//! publicaciones oficiales, con el hash SHA-256 fijado aquí (si no coincide exactamente, no se usa), y conecta
//! la cuenta sin consola: el inicio de sesión de cada motor abre el navegador y Excubia comprueba el estado.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use sha2::{Digest, Sha256};

/// Lo que Excubia sabe instalar de cada motor.
pub struct Package {
    pub version: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    /// Dónde queda el ejecutable dentro del paquete.
    pub exe: &'static str,
    pub zip: bool,
}

pub fn package(engine: &str) -> Option<Package> {
    match engine {
        "chatgpt" => Some(Package {
            version: "0.177.4",
            url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-x86_64-pc-windows-msvc.tar.gz",
            sha256: "16e5d6075f1df947e1df994eef322f18b5fadba095ea61ad60b70d4553c8526a",
            exe: "bin/codex.exe",
            zip: false,
        }),
        "opencode" => Some(Package {
            version: "2.5.1",
            url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-windows-x64.zip",
            sha256: "0072544b2a8bc9c8abbd866c7989bf41e70e8ff003b077acec8edbe63e7fe430",
            exe: "opencode.exe",
            zip: true,
        }),
        _ => None,
    }
}

/// Donde Excubia instala un motor (una sola versión: al actualizar se sustituye).
pub fn managed_exe(data_dir: &Path, engine: &str) -> Option<PathBuf> {
    package(engine).map(|p| data_dir.join("motores").join(engine).join(p.exe))
}

/// El nombre del programa de cada motor.
fn program(engine: &str) -> &'static str {
    match engine {
        "chatgpt" => "codex",
        "opencode" => "opencode",
        _ => "agy",
    }
}

/// El ejecutable que se usará: el que instaló Excubia, el que ya tenga la persona, o ninguno.
pub fn find(data_dir: &Path, engine: &str) -> Option<PathBuf> {
    if let Some(p) = managed_exe(data_dir, engine).filter(|p| p.exists()) {
        return Some(p);
    }
    if engine == "antigravity" {
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
        let agy = local.join("agy").join("bin").join("agy.exe");
        if agy.exists() {
            return Some(agy);
        }
    }
    // En el PATH (instalado a mano): .exe, o el lanzador .cmd de npm.
    let name = program(engine);
    std::env::split_paths(&std::env::var_os("PATH")?).flat_map(|d| [d.join(format!("{name}.exe")), d.join(format!("{name}.cmd"))]).find(|p| p.exists())
}

fn command(exe: &Path) -> Command {
    let mut c = if exe.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd")) {
        let mut c = Command::new(std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into()));
        c.arg("/d").arg("/c").arg(exe);
        c
    } else {
        Command::new(exe)
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // sin consola
    }
    c
}

/// Si la cuenta del motor está conectada (lo pregunta al propio motor).
pub fn connected(engine: &str, exe: &Path) -> bool {
    let out = match engine {
        "chatgpt" => command(exe).args(["login", "status"]).output(),
        "antigravity" => command(exe).args(["login", "--status"]).output(),
        // --standalone: un servidor propio que se cierra al acabar (si no, Opencode deja uno en segundo plano).
        _ => command(exe).args(["auth", "list", "--standalone"]).output(),
    };
    match out {
        Ok(o) if engine == "opencode" => o.status.success() && !String::from_utf8_lossy(&o.stdout).contains("No authenticated"),
        Ok(o) => o.status.success(),
        Err(_) => false,
    }
}

/// Las cuentas y claves guardadas en Opencode (sin sus secretos). La primera de cada servicio es la activa.
pub fn opencode_accounts(exe: &Path) -> Vec<serde_json::Value> {
    let out = command(exe).args(["auth", "list", "--standalone", "--format", "json"]).stdin(Stdio::null()).output();
    out.ok().filter(|o| o.status.success()).map(|o| parse_accounts(&String::from_utf8_lossy(&o.stdout))).unwrap_or_default()
}

fn parse_accounts(text: &str) -> Vec<serde_json::Value> {
    let Ok(list) = serde_json::from_str::<Vec<serde_json::Value>>(text) else { return Vec::new() };
    let mut out = Vec::new();
    for it in &list {
        let saved = it["connections"].as_array().into_iter().flatten().filter(|c| c["type"] == "credential");
        for (i, c) in saved.enumerate() {
            out.push(serde_json::json!({ "id": c["id"], "service": it["id"], "name": it["name"], "label": c["label"], "active": i == 0 }));
        }
    }
    out
}

/// Pasar a otra cuenta ya guardada en Opencode.
pub fn opencode_switch(exe: &Path, service: &str, id: &str) -> Result<(), String> {
    // Solo una de las que hay: nada escrito a mano llega a la línea de órdenes.
    if !opencode_accounts(exe).iter().any(|a| a["service"] == service && a["id"] == id) {
        return Err("Esa cuenta ya no está guardada en Opencode.".to_owned());
    }
    let out = command(exe).args(["auth", "switch", service, id, "--standalone"]).stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err("Opencode no pudo cambiar de cuenta. Inténtalo otra vez.".to_owned()) }
}

/// Cierra la sesión de la cuenta del motor (para entrar con otra). Es la del programa del motor: vale para todo el PC.
pub fn logout(engine: &str, exe: &Path) -> Result<(), String> {
    if !matches!(engine, "chatgpt" | "antigravity") {
        return Err("Ese motor no cambia de cuenta desde aquí.".to_owned());
    }
    let _ = command(exe).arg("logout").stdin(Stdio::null()).output().map_err(|e| format!("No se pudo cerrar la sesión: {e}"))?;
    // Lo que cuenta es que ya no esté conectada, no lo que diga el programa.
    if connected(engine, exe) { Err("No se pudo cerrar la sesión de esa cuenta. Inténtalo otra vez.".to_owned()) } else { Ok(()) }
}

/// Inicio de sesión con la cuenta del motor en el navegador. Devuelve en cuanto empieza; la ventana de
/// Excubia comprueba el estado hasta que queda conectada. `open` abre un enlace (Opencode solo lo imprime).
/// `done` se llama si termina bien, aunque la persona ya no esté en Ajustes.
pub fn login(engine: &str, exe: &Path, open: impl Fn(&str) + Send + 'static, done: impl FnOnce() + Send + 'static) -> Result<(), String> {
    let mut c = command(exe);
    match engine {
        "chatgpt" => c.arg("login"),
        "antigravity" => c.arg("login"),
        _ => c.args(["auth", "login", "opencode", "--method", "device", "--standalone"]),
    };
    let mut child = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("No se pudo iniciar la sesión: {e}"))?;
    let stdout = child.stdout.take();
    let opens = engine == "opencode";
    std::thread::spawn(move || {
        if let Some(mut out) = stdout {
            let mut text = String::new();
            let mut buf = [0u8; 4096];
            let mut opened = false;
            while let Ok(n) = out.read(&mut buf) {
                if n == 0 {
                    break;
                }
                text.push_str(&String::from_utf8_lossy(&buf[..n]));
                if opens && !opened {
                    if let Some(url) = first_url(&text) {
                        opened = true;
                        open(&url);
                    }
                }
            }
        }
        // Que no quede un proceso de inicio de sesión colgado para siempre.
        if child.wait().is_ok_and(|s| s.success()) {
            done();
        }
    });
    Ok(())
}

/// El primer enlace https completo de un texto (sin los códigos de color de la consola).
fn first_url(text: &str) -> Option<String> {
    let start = text.find("https://")?;
    let rest = &text[start..];
    let end = rest.find(|c: char| c.is_whitespace() || c == '\u{1b}' || c == '"' || c == '\'').unwrap_or(rest.len());
    let url = &rest[..end];
    // Solo si ya llegó entero (seguido de un espacio o fin de línea).
    (end < rest.len()).then(|| url.to_owned())
}

/// Prefijo con el que empiezan siempre las claves de los proveedores que lo tienen.
pub fn key_prefix(provider: &str) -> Option<&'static str> {
    match provider {
        "nvidia" => Some("nvapi-"),
        "openai" => Some("sk-"),
        "anthropic" => Some("sk-ant-"),
        "openrouter" => Some("sk-or-"),
        "groq" => Some("gsk_"),
        _ => None,
    }
}

/// Una clave es una sola palabra: sin espacios ni saltos de línea y de largo razonable. Así no se guarda
/// por error otro texto pegado (pasó: se guardó el portapapeles con un mensaje entero).
pub fn check_key<'a>(provider: &str, key: &'a str) -> Result<&'a str, String> {
    let key = key.trim();
    if key.len() < 8 {
        return Err("Esa clave es demasiado corta.".to_owned());
    }
    if key.chars().any(|c| c.is_whitespace() || !c.is_ascii_graphic()) || key.len() > 400 {
        return Err(format!("Eso no parece una clave: tiene {} caracteres con espacios o saltos de línea. ¿Pegaste otro texto? Copia de nuevo solo la clave.", key.chars().count()));
    }
    if let Some(p) = key_prefix(provider) {
        if !key.starts_with(p) {
            return Err(format!("Las claves de este proveedor empiezan por «{p}» y esta no. Copia de nuevo la clave completa."));
        }
    }
    Ok(key)
}

/// Guardar en Opencode la clave de un proveedor (p. ej. NVIDIA): sin consola, con su propio importador.
pub fn opencode_key(exe: &Path, provider: &str, key: &str) -> Result<(), String> {
    let provider = provider.trim().to_lowercase();
    if provider.is_empty() || !provider.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Ese proveedor no es válido.".to_owned());
    }
    let key = check_key(&provider, key)?;
    let entry = serde_json::json!([{ "id": format!("cred_excubia_{provider}"), "integrationID": provider, "label": provider, "active": true, "value": { "type": "key", "key": key } }]);
    let mut child = command(exe).args(["auth", "import", "--standalone"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    child.stdin.take().ok_or("sin entrada")?.write_all(entry.to_string().as_bytes()).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        // El error de Opencode, sin repetir la clave.
        Err(format!("Opencode no aceptó la clave: {}", String::from_utf8_lossy(&out.stderr).replace(key, "***").trim()))
    }
}

/// Conectar ChatGPT (Codex) con una clave de API de OpenAI en vez de la cuenta: la recibe por la entrada.
pub fn codex_key(exe: &Path, key: &str) -> Result<(), String> {
    let key = check_key("openai", key)?;
    let mut child = command(exe).args(["login", "--with-api-key"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    child.stdin.take().ok_or("sin entrada")?.write_all(key.as_bytes()).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("Codex no aceptó la clave: {}", String::from_utf8_lossy(&out.stderr).replace(key, "***").trim()))
    }
}

/// Descargar e instalar un motor, avisando del progreso (0-100). Si el hash no coincide, no se instala nada.
pub fn install(data_dir: &Path, engine: &str, progress: impl Fn(u8)) -> Result<PathBuf, String> {
    let p = package(engine).ok_or("Ese motor no se instala desde Excubia.")?;
    let base = data_dir.join("motores");
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let part = base.join(format!("{engine}.descarga"));
    download(p.url, p.sha256, &part, progress)?;
    let staging = base.join(format!("{engine}.nuevo"));
    let _ = std::fs::remove_dir_all(&staging);
    let extracted = if p.zip { unzip(&part, &staging) } else { untar(&part, &staging) };
    let _ = std::fs::remove_file(&part);
    extracted?;
    if !staging.join(p.exe).exists() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err("El paquete no trae el programa esperado.".to_owned());
    }
    let dest = base.join(engine);
    let _ = std::fs::remove_dir_all(&dest);
    std::fs::rename(&staging, &dest).map_err(|e| format!("No se pudo dejar instalado (¿está en uso?): {e}"))?;
    Ok(dest.join(p.exe))
}

/// Descarga `url` a `dest` avisando del progreso (0-100); si el hash no es `sha256`, borra lo bajado y falla.
pub fn download(url: &str, sha256: &str, dest: &Path, progress: impl Fn(u8)) -> Result<(), String> {
    let mut response = reqwest::blocking::Client::builder()
        .timeout(None)
        .build()
        .map_err(|e| e.to_string())?
        .get(url)
        .send()
        .and_then(reqwest::blocking::Response::error_for_status)
        .map_err(|e| format!("No se pudo descargar: {e}"))?;
    let total = response.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let (mut done, mut last) = (0u64, 255u8);
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = response.read(&mut buf).map_err(|e| format!("La descarga se cortó: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if total > 0 {
            let pct = ((done * 100) / total).min(100) as u8;
            if pct != last {
                last = pct;
                progress(pct);
            }
        }
    }
    drop(file);
    let got: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if got != sha256 {
        let _ = std::fs::remove_file(dest);
        return Err("Lo descargado no coincide con lo esperado; no se instala.".to_owned());
    }
    Ok(())
}

/// Ruta segura dentro de `dest` (nada de `..` ni rutas absolutas en el paquete).
fn inside(dest: &Path, name: &Path) -> Option<PathBuf> {
    use std::path::Component;
    name.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)).then(|| dest.join(name))
}

fn untar(file: &Path, dest: &Path) -> Result<(), String> {
    let f = std::fs::File::open(file).map_err(|e| e.to_string())?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(f));
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let name = entry.path().map_err(|e| e.to_string())?.into_owned();
        let Some(out) = inside(dest, &name) else { return Err("El paquete trae rutas fuera de su carpeta.".to_owned()) };
        if entry.header().entry_type().is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else if entry.header().entry_type().is_file() {
            std::fs::create_dir_all(out.parent().unwrap_or(dest)).map_err(|e| e.to_string())?;
            entry.unpack(&out).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub fn unzip(file: &Path, dest: &Path) -> Result<(), String> {
    let f = std::fs::File::open(file).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(name) = entry.enclosed_name() else { return Err("El paquete trae rutas fuera de su carpeta.".to_owned()) };
        let out = dest.join(name);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else {
            std::fs::create_dir_all(out.parent().unwrap_or(dest)).map_err(|e| e.to_string())?;
            let mut w = std::fs::File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut w).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn rechaza_texto_que_no_es_clave() {
        assert!(check_key("nvidia", "Quiero una app web para gestionar citas").is_err());
        assert!(check_key("nvidia", "abc123defg").is_err()); // sin nvapi-
        assert_eq!(check_key("nvidia", "  nvapi-abcdefgh12345 \n"), Ok("nvapi-abcdefgh12345"));
        assert!(check_key("together", "tok_1234567890").is_ok()); // proveedor sin prefijo conocido
        assert!(check_key("openai", "sk-abc def ghi").is_err());
    }

    use super::*;

    #[test]
    fn opencode_accounts_marks_the_first_as_active() {
        let a = parse_accounts(r#"[{"id":"opencode","name":"OpenCode","connections":[{"type":"env","name":"X"},{"type":"credential","id":"b","label":"dos"},{"type":"credential","id":"a","label":"uno"}]}]"#);
        assert_eq!(a.len(), 2);
        assert_eq!((a[0]["id"].as_str(), a[0]["active"].as_bool()), (Some("b"), Some(true)));
        assert_eq!((a[1]["service"].as_str(), a[1]["active"].as_bool()), (Some("opencode"), Some(false)));
        assert!(parse_accounts("No authenticated integrations").is_empty());
    }

    #[test]
    fn el_enlace_del_inicio_de_sesion_se_saca_entero() {
        let out = "●  Enter code: ABCD-EFGH\n│\n●  https://opencode.ai/console/device?user_code=ABCD-EFGH&client_id=opencode-cli\n│";
        assert_eq!(first_url(out).unwrap(), "https://opencode.ai/console/device?user_code=ABCD-EFGH&client_id=opencode-cli");
        assert_eq!(first_url("●  https://opencode.ai/console/dev"), None, "a medias, todavía no");
    }

    #[test]
    fn un_paquete_no_escribe_fuera_de_su_carpeta() {
        let d = Path::new("C:/x");
        assert!(inside(d, Path::new("bin/codex.exe")).is_some());
        assert!(inside(d, Path::new("../evil.exe")).is_none());
        assert!(inside(d, Path::new("/etc/x")).is_none());
    }

    #[test]
    fn cada_motor_tiene_hash_y_programa() {
        for e in ["chatgpt", "opencode"] {
            let p = package(e).unwrap();
            assert_eq!(p.sha256.len(), 64);
            assert!(p.url.starts_with("https://github.com/"));
        }
        assert!(package("antigravity").is_none(), "Antigravity se instala con su propio instalador");
    }
}
