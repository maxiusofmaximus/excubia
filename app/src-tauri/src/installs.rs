//! Lo que Alfred instaló en el PC con permiso (el agente lo apunta en `instalaciones.json`): verlo en Ajustes y
//! quitarlo. Quitar ejecuta el desinstalador del gestor directamente, sin shell, y solo con nombres de paquete
//! válidos: nada del archivo puede colar otra orden.
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::Value;
use tauri::{AppHandle, Manager};

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("instalaciones.json"))
}

fn read(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok()).unwrap_or_default()
}

/// Un nombre de paquete sin nada que un programa pueda tomar por otra cosa (ni espacios, ni comillas, ni `;&|$`).
fn valid_package(p: &str) -> bool {
    !p.is_empty() && !p.starts_with('-') && p.len() <= 200 && p.chars().all(|c| c.is_ascii_alphanumeric() || "@._/+-".contains(c))
}

/// El nombre sin versión: «typescript@5» → «typescript», «@scope/x@1» → «@scope/x», «requests==2» → «requests».
fn bare(p: &str) -> String {
    let p = p.split("==").next().unwrap_or(p);
    // La primera «@» de un paquete con ámbito (@scope/x) no es la versión: se busca a partir del segundo carácter.
    let first = p.chars().next().map_or(0, char::len_utf8);
    match p[first..].find('@') {
        Some(i) => p[..first + i].to_owned(),
        None => p.to_owned(),
    }
}

/// Programa y argumentos para quitar una instalación, o nada si no se sabe hacerlo con seguridad.
pub fn uninstall_args(gestor: &str, donde: &str, paquetes: &[String]) -> Option<(String, Vec<String>)> {
    let names: Vec<String> = paquetes.iter().map(|p| bare(p)).collect();
    if names.is_empty() || !names.iter().all(|n| valid_package(n)) {
        return None;
    }
    // Un módulo de PowerShell: Uninstall-Module con nombres de módulo estrictos (letras, números, «.», «-», «_»), así
    // el texto de la orden no puede llevar nada más.
    if gestor == "PowerShell" {
        if !names.iter().all(|n| n.chars().all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c))) {
            return None;
        }
        let list = names.join(",");
        return Some(("powershell".into(), vec!["-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), format!("Uninstall-Module -Name {list} -AllVersions -Force -ErrorAction Stop")]));
    }
    let win = cfg!(windows);
    let exe = |n: &str| if win { format!("{n}.cmd") } else { n.to_owned() };
    let (program, mut args): (String, Vec<String>) = match (gestor, donde) {
        ("npm", "sistema") => (exe("npm"), vec!["uninstall".into(), "-g".into()]),
        ("pnpm", "sistema") => (exe("pnpm"), vec!["remove".into(), "-g".into()]),
        ("bun", "sistema") => ("bun".into(), vec!["remove".into(), "-g".into()]),
        ("yarn", "sistema") => (exe("yarn"), vec!["global".into(), "remove".into()]),
        ("pip", _) => ("python".into(), vec!["-m".into(), "pip".into(), "uninstall".into(), "-y".into()]),
        ("pipx", _) => ("pipx".into(), vec!["uninstall".into()]),
        ("uv tool", _) => ("uv".into(), vec!["tool".into(), "uninstall".into()]),
        ("winget", _) => ("winget".into(), vec!["uninstall".into(), "--silent".into(), "--id".into()]),
        ("choco", _) => ("choco".into(), vec!["uninstall".into(), "-y".into()]),
        ("scoop", _) => (exe("scoop"), vec!["uninstall".into()]),
        ("cargo", _) => ("cargo".into(), vec!["uninstall".into()]),
        ("gem", _) => (exe("gem"), vec!["uninstall".into(), "-x".into()]),
        ("dotnet tool", _) => ("dotnet".into(), vec!["tool".into(), "uninstall".into(), "-g".into()]),
        _ => return None,
    };
    // winget y dotnet quitan uno por vez.
    if matches!(gestor, "winget" | "dotnet tool") && names.len() != 1 {
        return None;
    }
    args.extend(names);
    Some((program, args))
}

/// Lo instalado, lo más reciente primero, con si Excubia sabe quitarlo.
#[tauri::command(async)]
pub fn installs_list(app: AppHandle) -> Result<Vec<Value>, String> {
    let mut all = read(&file(&app)?);
    for v in all.iter_mut() {
        let paquetes: Vec<String> = v["paquetes"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default();
        let can = uninstall_args(v["gestor"].as_str().unwrap_or(""), v["donde"].as_str().unwrap_or(""), &paquetes).is_some();
        v["sePuedeQuitar"] = Value::Bool(can);
    }
    all.reverse();
    Ok(all)
}

/// Quitar una instalación (por su fecha, que es única): ejecuta el desinstalador y, si sale bien, la marca quitada.
/// «olvidar» solo la saca de la lista (lo de la carpeta temporal, o lo que la persona quitó a mano).
#[tauri::command]
pub async fn install_remove(app: AppHandle, fecha: String, olvidar: bool) -> Result<String, String> {
    let path = file(&app)?;
    let mut all = read(&path);
    let Some(i) = all.iter().position(|v| v["fecha"].as_str() == Some(fecha.as_str())) else {
        return Err("Esa instalación ya no está en la lista.".into());
    };
    if !olvidar {
        let v = &all[i];
        let paquetes: Vec<String> = v["paquetes"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default();
        let (program, args) = uninstall_args(v["gestor"].as_str().unwrap_or(""), v["donde"].as_str().unwrap_or(""), &paquetes)
            .ok_or("Excubia no sabe quitar esta instalación por su cuenta: usa el comando que aparece.")?;
        let out = tauri::async_runtime::spawn_blocking(move || {
            let mut c = Command::new(&program);
            c.args(&args);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            }
            c.output()
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("No se pudo ejecutar el desinstalador: {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            let msg = if err.trim().is_empty() { String::from_utf8_lossy(&out.stdout).into_owned() } else { err.into_owned() };
            return Err(format!("El desinstalador falló: {}", msg.trim().chars().take(400).collect::<String>()));
        }
    }
    all.remove(i);
    std::fs::write(&path, serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(if olvidar { "Quitado de la lista.".into() } else { "Desinstalado.".into() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quitar_con_el_gestor_y_solo_nombres_validos() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let (p, a) = uninstall_args("npm", "sistema", &s(&["typescript@5", "@scope/cli@1.2"])).unwrap();
        assert!(p.starts_with("npm"));
        assert_eq!(a, s(&["uninstall", "-g", "typescript", "@scope/cli"]));
        assert_eq!(uninstall_args("pip", "sistema", &s(&["requests==2.31"])).unwrap().1, s(&["-m", "pip", "uninstall", "-y", "requests"]));
        // Nada que pueda colar otra orden, ni instalaciones locales de npm (se borran con su carpeta).
        assert!(uninstall_args("npm", "sistema", &s(&["x;calc"])).is_none());
        assert!(uninstall_args("pip", "sistema", &s(&["$(evil)"])).is_none());
        assert!(uninstall_args("npm", "fuera", &s(&["playwright"])).is_none());
        assert!(uninstall_args("winget", "sistema", &s(&["A.B", "C.D"])).is_none());
        let (p, a) = uninstall_args("PowerShell", "sistema", &s(&["PSWriteColor"])).unwrap();
        assert_eq!(p, "powershell");
        assert_eq!(a.last().unwrap(), "Uninstall-Module -Name PSWriteColor -AllVersions -Force -ErrorAction Stop");
        assert!(uninstall_args("PowerShell", "sistema", &s(&["x/y"])).is_none());
        assert!(uninstall_args("PowerShell", "sistema", &s(&["a;b"])).is_none());
    }
}
