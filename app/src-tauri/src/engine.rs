//! El motor de Claude (`claude.exe`, ~300 MB) no va en el instalador: se descarga la primera vez del
//! registro oficial de npm, se comprueba con el hash SHA-512 que viene dentro de Excubia (si no coincide
//! exactamente, no se usa) y se guarda en la carpeta de datos. Así el instalador es pequeño y Windows
//! tarda poco en revisarlo la primera vez.

use std::io::Read;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::Deserialize;
use sha2::{Digest, Sha512};

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct EngineSpec {
    pub version: String,
    pub url: String,
    /// `sha512-<base64>`, el mismo formato que el lockfile.
    pub integrity: String,
}

impl EngineSpec {
    pub fn load(path: &Path) -> Option<Self> {
        serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
    }

    pub fn exe_in(&self, data_dir: &Path) -> PathBuf {
        data_dir.join("motor").join(&self.version).join("claude.exe")
    }

    fn expected_digest(&self) -> Result<Vec<u8>, String> {
        let b64 = self.integrity.strip_prefix("sha512-").ok_or("hash del motor con formato desconocido")?;
        base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| e.to_string())
    }
}

/// Comprueba el hash y saca `package/claude.exe` del .tgz.
pub fn verify_and_extract(spec: &EngineSpec, tgz: &[u8], dest: &Path) -> Result<(), String> {
    if Sha512::digest(tgz).as_slice() != spec.expected_digest()?.as_slice() {
        return Err("El motor descargado no coincide con el esperado; no se usa.".to_owned());
    }
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(tgz));
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let is_exe = entry.path().map_err(|e| e.to_string())?.to_string_lossy() == "package/claude.exe";
        if is_exe {
            std::fs::create_dir_all(dest.parent().ok_or("ruta sin carpeta")?).map_err(|e| e.to_string())?;
            let tmp = dest.with_extension("exe.part");
            entry.unpack(&tmp).map_err(|e| e.to_string())?;
            std::fs::rename(&tmp, dest).map_err(|e| e.to_string())?;
            return Ok(());
        }
    }
    Err("El paquete del motor no contiene claude.exe.".to_owned())
}

/// Descarga el motor si hace falta, avisando del progreso (0-100).
pub fn ensure(spec: &EngineSpec, data_dir: &Path, progress: impl Fn(u8)) -> Result<PathBuf, String> {
    let exe = spec.exe_in(data_dir);
    if exe.exists() {
        return Ok(exe);
    }
    let response = reqwest::blocking::Client::builder()
        .timeout(None)
        .build()
        .map_err(|e| e.to_string())?
        .get(&spec.url)
        .send()
        .and_then(reqwest::blocking::Response::error_for_status)
        .map_err(|e| format!("No se pudo descargar el motor: {e}"))?;
    let total = response.content_length().unwrap_or(0);
    let mut reader = response;
    let mut data = Vec::with_capacity(total as usize);
    let mut buf = vec![0u8; 256 * 1024];
    let mut last = 255u8;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("La descarga del motor se cortó: {e}"))?;
        if n == 0 {
            break;
        }
        data.extend_from_slice(&buf[..n]);
        if total > 0 {
            let pct = ((data.len() as u64 * 100) / total).min(100) as u8;
            if pct != last {
                last = pct;
                progress(pct);
            }
        }
    }
    verify_and_extract(spec, &data, &exe)?;
    Ok(exe)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tgz_with(name: &str, body: &[u8]) -> Vec<u8> {
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
        let mut header = tar::Header::new_gnu();
        header.set_size(body.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        builder.append_data(&mut header, name, body).unwrap();
        builder.into_inner().unwrap().finish().unwrap()
    }

    fn spec_for(tgz: &[u8]) -> EngineSpec {
        let b64 = base64::engine::general_purpose::STANDARD.encode(Sha512::digest(tgz));
        EngineSpec { version: "0.0.1".into(), url: "x".into(), integrity: format!("sha512-{b64}") }
    }

    #[test]
    fn a_matching_package_gives_the_engine() {
        let dir = std::env::temp_dir().join(format!("excubia-engine-ok-{}", std::process::id()));
        let tgz = tgz_with("package/claude.exe", b"MZ motor");
        let spec = spec_for(&tgz);
        let exe = spec.exe_in(&dir);
        verify_and_extract(&spec, &tgz, &exe).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"MZ motor");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_tampered_package_is_refused() {
        let dir = std::env::temp_dir().join(format!("excubia-engine-bad-{}", std::process::id()));
        let good = tgz_with("package/claude.exe", b"MZ motor");
        let spec = spec_for(&good);
        let evil = tgz_with("package/claude.exe", b"MZ otro");
        assert!(verify_and_extract(&spec, &evil, &spec.exe_in(&dir)).is_err());
        assert!(!spec.exe_in(&dir).exists());
    }

    #[test]
    fn the_lockfile_hash_format_is_read() {
        let spec = EngineSpec { version: "v".into(), url: "u".into(), integrity: "sha512-tYSWg3jXclYsZMFszL03jt7MqnF4wRnu4tdqLoeAfJ7x+zLMZbR8QHkbU2I61vppWgAFRnDCb9O989C+zb8paQ==".into() };
        assert_eq!(spec.expected_digest().unwrap().len(), 64);
    }
}
