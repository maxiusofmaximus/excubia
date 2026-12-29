//! Regla del firewall de Windows para que el móvil llegue a Excubia: solo en redes privadas (Tailscale lo es)
//! y solo para este programa. Crearla necesita permisos de administrador: Windows pide confirmación una vez.

const RULE: &str = "Excubia (móvil, redes privadas)";

#[cfg(windows)]
fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000)
}

/// Si la regla ya existe (no necesita permisos).
#[tauri::command(async)]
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
#[tauri::command(async)]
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

/// Redes en las que Windows está como «pública»: ahí la regla no deja entrar al móvil (pasa, por ejemplo,
/// cuando Windows olvida el perfil del Wi-Fi tras un apagado inesperado).
#[tauri::command(async)]
pub fn public_networks() -> Vec<String> {
    #[cfg(windows)]
    {
        let out = hidden(std::process::Command::new("powershell").args([
            "-NoProfile",
            "-Command",
            "Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Public' | ForEach-Object { $_.Name }",
        ]))
        .output();
        if let Ok(o) = out {
            return String::from_utf8_lossy(&o.stdout).lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_owned).collect();
        }
    }
    Vec::new()
}

/// Abre la página de Windows donde se elige si la red es privada.
#[tauri::command(async)]
pub fn open_network_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe").arg("ms-settings:network-status").spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}
