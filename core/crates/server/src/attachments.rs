//! Adjuntos: lo que la persona arrastra, pega o elige se copia a `adjuntos/` (junto a las conversaciones),
//! con un nombre seguro y comprobando que una imagen lo sea de verdad. El mensaje lleva al final un bloque
//! «📎 Adjuntos» con las rutas: los tres motores leen archivos, y en la conversación se ven como fichas.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Tope por archivo (un PDF largo o una foto del celular caben; un video no).
pub const MAX_BYTES: usize = 25 * 1024 * 1024;
/// Cuántos adjuntos por mensaje.
pub const MAX_FILES: usize = 10;
/// Comienzo del bloque de adjuntos en el texto del mensaje (lo reconocen el escritorio y el celular).
pub const BLOCK_HEAD: &str = "📎 Adjuntos (léelos antes de responder):";

/// Un nombre de archivo sin rutas ni caracteres que Windows no acepta, con la extensión original.
pub fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let clean: String = base.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_matches('.').to_owned();
    let clean = if clean.is_empty() { "adjunto".to_owned() } else { clean };
    // Nombres reservados de Windows (con o sin extensión).
    let stem = clean.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit());
    let clean = if reserved { format!("_{clean}") } else { clean };
    clean.chars().take(120).collect()
}

/// El tipo de imagen por sus primeros bytes (no por la extensión).
pub fn image_kind(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("jpg"),
        [b'G', b'I', b'F', b'8', ..] => Some("gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("webp"),
        [b'B', b'M', ..] => Some("bmp"),
        _ => None,
    }
}

fn is_image_name(name: &str) -> bool {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    ["png", "jpg", "jpeg", "gif", "webp", "bmp"].contains(&ext.as_str())
}

/// Guarda un adjunto en `root/<marca>/<nombre>` y devuelve su ruta.
pub fn save(root: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.is_empty() {
        return Err("El archivo está vacío.".into());
    }
    if bytes.len() > MAX_BYTES {
        return Err(format!("«{name}» pesa {} MB; el máximo es {} MB.", bytes.len() / (1024 * 1024), MAX_BYTES / (1024 * 1024)));
    }
    let mut file = safe_name(name);
    match (is_image_name(&file), image_kind(bytes)) {
        (true, None) => return Err(format!("«{file}» dice ser una imagen pero no lo es.")),
        // Una imagen pegada sin nombre o con otra extensión: se le pone la suya.
        (false, Some(kind)) if !file.contains('.') => file = format!("{file}.{kind}"),
        _ => {}
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
    let dir = root.join(format!("{stamp:x}"));
    std::fs::create_dir_all(&dir).map_err(|e| format!("No pude guardar el adjunto: {e}"))?;
    let path = dir.join(&file);
    std::fs::write(&path, bytes).map_err(|e| format!("No pude guardar el adjunto: {e}"))?;
    Ok(path)
}

/// El bloque que va al final del mensaje con las rutas de los adjuntos.
pub fn block(paths: &[PathBuf]) -> String {
    if paths.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = paths.iter().map(|p| format!("- {}", p.display())).collect();
    format!("\n\n{BLOCK_HEAD}\n{}", lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("excubia-adjuntos-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn names_are_safe_on_windows() {
        assert_eq!(safe_name("C:\\Users\\x\\foto final.png"), "foto final.png");
        assert_eq!(safe_name("../../secreto?.txt"), "secreto_.txt");
        assert_eq!(safe_name("CON.txt"), "_CON.txt");
        assert_eq!(safe_name("..."), "adjunto");
    }

    #[test]
    fn an_image_must_be_an_image() {
        let root = tmp("imagen");
        assert!(save(&root, "foto.png", b"MZ\x90\x00 no es png").unwrap_err().contains("no lo es"));
        let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0];
        let p = save(&root, "foto.png", &png).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), png);
        // Pegada sin nombre: se le pone la extensión que es.
        assert!(save(&root, "captura", &png).unwrap().to_string_lossy().ends_with("captura.png"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn limits_and_block() {
        let root = tmp("limites");
        assert!(save(&root, "vacio.txt", b"").is_err());
        assert!(save(&root, "grande.bin", &vec![0u8; MAX_BYTES + 1]).unwrap_err().contains("máximo"));
        let a = save(&root, "notas.txt", b"hola").unwrap();
        let b = save(&root, "notas.txt", b"otra").unwrap();
        assert_ne!(a, b, "dos adjuntos con el mismo nombre no se pisan");
        let text = block(&[a.clone()]);
        assert!(text.starts_with("\n\n📎 Adjuntos"));
        assert!(text.contains(&a.display().to_string()));
        assert_eq!(block(&[]), "");
        let _ = std::fs::remove_dir_all(root);
    }
}
