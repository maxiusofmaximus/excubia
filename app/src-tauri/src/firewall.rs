//! Regla del firewall de Windows para que el móvil llegue a Excubia: solo en redes privadas (Tailscale lo es)
//! y solo para este programa. Crearla necesita permisos de administrador: Windows pide confirmación una vez.

const RULE: &str = "Excubia (móvil, redes privadas)";

#[cfg(windows)]
fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000)
}

/// Si la regla ya existe (no necesita permisos).
#[tauri::command]
pub fn firewall_ok() -> bool {
    #[cfg(windows)]
    {
        let out = hidden(std::process::Command::new("netsh").args(["advfirewall", "firewall", "show", "rule", &format!("name={RULE}")]))
            .output();
        return out.is_ok_and(|o| o.status.success());
    }
    #[allow(unreachable_code)]
    true
}

/// Crea la regla con una ventana de permisos de Windows (UAC). Devuelve si quedó creada.
#[tauri::command]
pub fn firewall_allow() -> Result<bool, String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let netsh = format!(
            "advfirewall firewall add rule name=\"{RULE}\" dir=in action=allow program=\"{}\" protocol=TCP localport={} profile=private",
            exe.display(),
            excubia_server::DEFAULT_PORT
        );
        let script = format!("Start-Process netsh -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '{}'", netsh.replace('\'', "''"));
        hidden(std::process::Command::new("powershell").args(["-NoProfile", "-Command", &script]))
            .status()
            .map_err(|e| e.to_string())?;
        return Ok(firewall_ok());
    }
    #[allow(unreachable_code)]
    Ok(true)
}
