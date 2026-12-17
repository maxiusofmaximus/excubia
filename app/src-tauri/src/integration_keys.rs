//! Claves de las integraciones, en el almacén de credenciales de Windows (nunca en archivos de Excubia).

use keyring::Entry;

const SERVICE: &str = "dev.excubia.app";

fn entry(id: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, &format!("integracion:{id}")).map_err(|e| e.to_string())
}

pub fn load(id: &str) -> Option<String> {
    entry(id).ok()?.get_password().ok().filter(|k| !k.trim().is_empty())
}

/// Guarda la clave (sin espacios alrededor); vacía o `None`, la borra.
pub fn save(id: &str, key: Option<&str>) -> Result<(), String> {
    match key.map(str::trim).filter(|k| !k.is_empty()) {
        Some(k) if k.len() > 4096 || k.chars().any(char::is_control) => Err("Esa clave no parece válida: pégala de nuevo, sin saltos de línea.".into()),
        Some(k) => entry(id)?.set_password(k).map_err(|e| e.to_string()),
        None => match entry(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        },
    }
}
