//! «Alfred necesita un programa de IA»: does this PC have a CLI that can answer Alfred? The local host
//! knows (`excubia-host engines`), and it knows it only at start-up, so a new user who installs one has
//! to get a fresh look at the PATH and a host that starts again. This module asks, and does both.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::app_state::lock;
use crate::chat_commands::{shared, Shared};

/// What `excubia-host engines` printed, as the screen reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineCheck {
    pub available: bool,
    #[serde(default)]
    pub found: Vec<FoundEngine>,
    #[serde(default)]
    pub outdated: Vec<String>,
    #[serde(default, rename(deserialize = "companion_missing"))]
    pub companion_missing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoundEngine {
    pub name: String,
    pub version: String,
}

/// The one JSON line of the host's answer: the last line that starts with `{`, so a warning printed
/// before it never hides it.
pub fn parse_engine_check(output: &str) -> Result<EngineCheck, String> {
    let line = output
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| line.starts_with('{'))
        .ok_or_else(|| "el host no contestó".to_string())?;
    serde_json::from_str(line).map_err(|error| error.to_string())
}

/// Checks whether Alfred can start. With `refresh` it first takes the PATH the user has now (a program
/// installed after the app opened is not in the PATH the app inherited) and, when the answer is yes,
/// starts the local host again so its seat picks the program up.
#[tauri::command]
pub async fn engine_check(
    app: AppHandle,
    state: State<'_, Shared>,
    refresh: bool,
) -> Result<EngineCheck, String> {
    let shared = shared(&state);
    if refresh {
        refresh_process_path();
    }
    let output = shared.run_host_cli(&["engines"]).await?;
    let check = parse_engine_check(&output)?;
    if refresh && check.available {
        lock(&shared.store()).clear();
        shared.start_local_host(app);
    }
    Ok(check)
}

/// The PATH of this process with the entries the machine and the user hold now added to it.
fn refresh_process_path() {
    #[cfg(windows)]
    {
        let current = std::env::var("PATH").unwrap_or_default();
        let fresh: Vec<String> = [
            r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
            r"HKCU\Environment",
        ]
        .iter()
        .filter_map(|key| registry_path(key))
        .collect();
        if !fresh.is_empty() {
            std::env::set_var("PATH", merge_paths(&fresh, &current));
        }
    }
}

#[cfg(windows)]
fn registry_path(key: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    let output = std::process::Command::new("reg")
        .args(["query", key, "/v", "Path"])
        .creation_flags(0x0800_0000)
        .output()
        .ok()?;
    let text = parse_reg_value(&String::from_utf8_lossy(&output.stdout))?;
    Some(expand_vars(&text, |name| std::env::var(name).ok()))
}

/// The data of the `Path` value in `reg query` output: `    Path    REG_EXPAND_SZ    C:\a;C:\b`.
pub fn parse_reg_value(output: &str) -> Option<String> {
    output.lines().find_map(|line| {
        let line = line.trim();
        if !line.to_ascii_lowercase().starts_with("path") {
            return None;
        }
        ["REG_EXPAND_SZ", "REG_SZ"].iter().find_map(|kind| {
            let at = line.find(kind)?;
            let data = line[at + kind.len()..].trim();
            (!data.is_empty()).then(|| data.to_string())
        })
    })
}

/// `%NAME%` replaced by its value; one that has no value stays as written.
pub fn expand_vars(text: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) => {
                let name = &after[..end];
                match (!name.is_empty()).then(|| lookup(name)).flatten() {
                    Some(value) => out.push_str(&value),
                    None => {
                        out.push('%');
                        out.push_str(name);
                        out.push('%');
                    }
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push_str(&rest[start..]);
                return out;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The fresh entries first, then what the process already had, each folder once (case apart).
pub fn merge_paths(fresh: &[String], current: &str) -> String {
    let mut seen = HashSet::new();
    let mut merged = Vec::new();
    for entry in fresh
        .iter()
        .flat_map(|path| path.split(';'))
        .chain(current.split(';'))
    {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        if seen.insert(entry.trim_end_matches('\\').to_ascii_lowercase()) {
            merged.push(entry.to_string());
        }
    }
    merged.join(";")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hosts_answer_is_read_even_after_a_warning() {
        let output = "host: aviso\n{\"available\":false,\"found\":[],\"outdated\":[],\"companion_missing\":false}\n";
        let check = parse_engine_check(output).expect("parses");
        assert!(!check.available);
        assert!(check.found.is_empty());
        assert!(parse_engine_check("sin json").is_err());
    }

    #[test]
    fn a_found_cli_and_a_missing_companion_are_read() {
        let output = r#"{"available":true,"found":[{"name":"claude","version":"2.1.3"}],"outdated":["opencode"],"companion_missing":true}"#;
        let check = parse_engine_check(output).expect("parses");
        assert!(check.available);
        assert_eq!(check.found[0].name, "claude");
        assert_eq!(check.outdated, vec!["opencode".to_string()]);
        assert!(check.companion_missing);
        let text = serde_json::to_string(&check).expect("serializes");
        assert!(text.contains("companionMissing"), "{text}");
    }

    #[test]
    fn the_path_value_is_read_from_reg_query() {
        let output = "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\.local\\bin;C:\\Tools\r\n\r\n";
        assert_eq!(
            parse_reg_value(output).as_deref(),
            Some("%USERPROFILE%\\.local\\bin;C:\\Tools")
        );
        assert_eq!(parse_reg_value("ERROR: no se encontró"), None);
    }

    #[test]
    fn variables_expand_and_unknown_ones_stay() {
        let lookup = |name: &str| (name == "USERPROFILE").then(|| "C:\\Users\\Ana".to_string());
        assert_eq!(
            expand_vars("%USERPROFILE%\\.local\\bin;%NOPE%\\x", lookup),
            "C:\\Users\\Ana\\.local\\bin;%NOPE%\\x"
        );
        assert_eq!(expand_vars("100%", |_| None), "100%");
    }

    #[test]
    fn fresh_folders_come_first_and_none_repeats() {
        let fresh = vec!["C:\\A;C:\\B\\".to_string(), "C:\\C".to_string()];
        assert_eq!(
            merge_paths(&fresh, "c:\\b;C:\\D;;C:\\a"),
            "C:\\A;C:\\B\\;C:\\C;C:\\D"
        );
    }
}
