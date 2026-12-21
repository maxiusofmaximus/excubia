//! WebView2 con el registro desfasado. El cargador de WebView2 busca el runtime en la versión que dice el registro
//! (`pv`); si Edge se actualizó y el registro se quedó atrás (visto en Windows Sandbox: registro 158, en disco solo
//! 159), no lo encuentra y Excubia abre con «Could not find the WebView2 Runtime». Al arrancar: si la versión
//! registrada no está en disco pero hay otra instalada, se le indica esa a WebView2
//! (`WEBVIEW2_BROWSER_EXECUTABLE_FOLDER`). Si la registrada está, no se toca nada.

#[cfg(windows)]
use std::path::{Path, PathBuf};

const GUID: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
const ENV: &str = "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER";

/// La versión más alta («159.0.4402.72» > «159.0.4402.55» > «158.0.4370.61»).
pub fn newest(versions: &[String]) -> Option<String> {
    let key = |v: &String| v.split('.').map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    versions.iter().filter(|v| v.chars().next().is_some_and(|c| c.is_ascii_digit())).max_by_key(|v| key(v)).cloned()
}

/// El valor de `name` en la salida de `reg query` («    pv    REG_SZ    158.0.4370.61»).
pub fn reg_value(output: &str, name: &str) -> Option<String> {
    output.lines().find_map(|l| {
        let mut parts = l.split_whitespace();
        (parts.next()? .eq_ignore_ascii_case(name) && parts.next()?.starts_with("REG_")).then(|| parts.collect::<Vec<_>>().join(" ")).filter(|v| !v.is_empty())
    })
}

#[cfg(windows)]
fn reg_query(key: &str) -> String {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("reg")
        .args(["query", key])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default()
}

#[cfg(windows)]
fn installed(root: &Path) -> Vec<String> {
    std::fs::read_dir(root)
        .map(|d| d.flatten().filter(|e| e.path().join("msedgewebview2.exe").is_file()).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
        .unwrap_or_default()
}

/// Antes de crear la ventana.
#[cfg(windows)]
pub fn apply() {
    if std::env::var_os(ENV).is_some() {
        return;
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut registered_ok = false;
    for key in [format!(r"HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{GUID}"), format!(r"HKCU\SOFTWARE\Microsoft\EdgeUpdate\Clients\{GUID}")] {
        let out = reg_query(&key);
        let (Some(pv), Some(loc)) = (reg_value(&out, "pv"), reg_value(&out, "location")) else { continue };
        let root = PathBuf::from(loc);
        if pv != "0.0.0.0" && root.join(&pv).join("msedgewebview2.exe").is_file() {
            registered_ok = true;
        }
        roots.push(root);
    }
    if registered_ok || roots.is_empty() {
        return;
    }
    let found: Vec<(PathBuf, String)> = roots.iter().flat_map(|r| installed(r).into_iter().map(move |v| (r.clone(), v))).collect();
    if let Some(v) = newest(&found.iter().map(|(_, v)| v.clone()).collect::<Vec<_>>()) {
        if let Some((root, _)) = found.iter().find(|(_, x)| *x == v) {
            // SAFETY: se llama al principio de `run`, antes de que arranque ningún otro hilo.
            unsafe { std::env::set_var(ENV, root.join(v)) };
        }
    }
}

#[cfg(not(windows))]
pub fn apply() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_highest_version() {
        let v = |s: &[&str]| s.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(newest(&v(&["159.0.4402.55", "159.0.4402.72", "158.0.4370.61", "SetupMetrics"])), Some("159.0.4402.72".into()));
        assert_eq!(newest(&v(&["9.0.0.0", "10.0.0.0"])), Some("10.0.0.0".into()), "por número, no por texto");
        assert_eq!(newest(&v(&["SetupMetrics"])), None);
    }

    #[test]
    fn reads_reg_query_output() {
        let out = "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226}\r\n    pv    REG_SZ    158.0.4370.61\r\n    location    REG_SZ    C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\r\n";
        assert_eq!(reg_value(out, "pv").as_deref(), Some("158.0.4370.61"));
        assert_eq!(reg_value(out, "location").as_deref(), Some("C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application"));
        assert_eq!(reg_value(out, "name"), None);
    }
}
