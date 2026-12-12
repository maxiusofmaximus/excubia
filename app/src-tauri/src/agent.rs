//! Puente con el proceso del agente (`agent/`): lo arranca, le pasa mensajes por stdin
//! y reenvía a la interfaz cada línea JSON que escribe por stdout, como evento `agent`.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct AgentState {
    child: Mutex<Option<(Child, ChildStdin)>>,
}

/// En desarrollo el agente vive en `<repo>/agent/src/main.ts`; `EXCUBIA_AGENT` lo sobrescribe.
pub fn agent_script(manifest_dir: &Path) -> PathBuf {
    std::env::var_os("EXCUBIA_AGENT")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            manifest_dir
                .join("..")
                .join("..")
                .join("agent")
                .join("src")
                .join("main.ts")
        })
}

/// Una línea del agente se reenvía solo si es JSON válido; lo demás (avisos de Node) se descarta.
pub fn parse_line(line: &str) -> Option<serde_json::Value> {
    serde_json::from_str::<serde_json::Value>(line.trim())
        .ok()
        .filter(|v| v.get("type").is_some())
}

fn spawn(app: &AppHandle) -> Result<(Child, ChildStdin), String> {
    let script = agent_script(Path::new(env!("CARGO_MANIFEST_DIR")));
    // Datos propios del Excubia nuevo; nunca los del viejo (dev.excubia.desktop).
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let mut child = Command::new("node")
        .env("EXCUBIA_DATA_DIR", &data_dir)
        .arg("--experimental-strip-types")
        .arg(&script)
        .current_dir(
            script
                .parent()
                .and_then(Path::parent)
                .unwrap_or(Path::new(".")),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("No se pudo arrancar el agente ({}): {e}", script.display()))?;
    let stdin = child.stdin.take().ok_or("sin stdin")?;
    let stdout = child.stdout.take().ok_or("sin stdout")?;
    let app = app.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(v) = parse_line(&line) {
                let _ = app.emit("agent", v);
            }
        }
        let _ = app.emit("agent", serde_json::json!({ "type": "exited" }));
    });
    Ok((child, stdin))
}

#[tauri::command]
pub fn agent_send(
    app: AppHandle,
    state: State<'_, AgentState>,
    message: serde_json::Value,
) -> Result<(), String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    let alive = guard
        .as_mut()
        .is_some_and(|(c, _)| c.try_wait().ok().flatten().is_none());
    if !alive {
        *guard = Some(spawn(&app)?);
    }
    let (_, stdin) = guard.as_mut().expect("agent running");
    writeln!(stdin, "{message}")
        .and_then(|_| stdin.flush())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_points_at_repo_agent() {
        let p = agent_script(Path::new("D:/r/app/src-tauri"));
        assert!(p.ends_with(Path::new("agent/src/main.ts")));
    }

    #[test]
    fn only_typed_json_lines_are_forwarded() {
        assert!(parse_line(r#"{"type":"ready"}"#).is_some());
        assert!(parse_line("(node:123) ExperimentalWarning: strip types").is_none());
        assert!(parse_line(r#"{"no":"type"}"#).is_none());
    }
}
