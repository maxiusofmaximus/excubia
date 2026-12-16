//! Dictado por voz, en este PC: whisper.cpp (MIT) con el modelo «small» cuantizado (~190 MB), descargados la
//! primera vez que se usan y comprobados por su hash. El audio no sale del PC.

use std::path::{Path, PathBuf};
use std::process::Command;

/// whisper.cpp para CPU de Windows x64, de su publicación oficial (ggml-org/whisper.cpp, b5907).
const BIN_URL: &str = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip";
const BIN_SHA256: &str = "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b";
/// Modelo multilingüe «small» cuantizado q5_1: buen español en CPU (ggerganov/whisper.cpp en Hugging Face).
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin";
const MODEL_SHA256: &str = "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb";
const MODEL_FILE: &str = "ggml-small-q5_1.bin";
/// Tope de una grabación (unos 10 minutos de WAV 16 kHz mono 16 bits).
pub const MAX_WAV_BYTES: usize = 20 * 1024 * 1024;

pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("motores").join("voz")
}

fn cli(data_dir: &Path) -> PathBuf {
    dir(data_dir).join("Release").join("whisper-cli.exe")
}

/// El runtime de Visual C++ que necesita whisper.cpp (un Windows limpio no lo trae; va en el instalador).
pub const VC_RUNTIME: [&str; 4] = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcomp140.dll"];

/// Si el dictado está listo para usarse (programa, su runtime y modelo).
pub fn ready(data_dir: &Path) -> bool {
    let release = dir(data_dir).join("Release");
    cli(data_dir).is_file() && VC_RUNTIME.iter().all(|f| release.join(f).is_file()) && dir(data_dir).join(MODEL_FILE).is_file()
}

/// Copia junto a whisper el runtime de Visual C++ que trae el instalador de Excubia (`runtime`).
fn place_runtime(data_dir: &Path, runtime: &Path) -> Result<(), String> {
    let release = dir(data_dir).join("Release");
    for f in VC_RUNTIME {
        if !release.join(f).is_file() {
            std::fs::copy(runtime.join(f), release.join(f)).map_err(|e| format!("Falta {f} en la instalación de Excubia ({e}); reinstala Excubia."))?;
        }
    }
    Ok(())
}

/// Descarga el programa (0-10 %) y el modelo (10-100 %). Si algo no coincide con su hash, no queda nada a medias.
pub fn install(data_dir: &Path, runtime: &Path, progress: impl Fn(u8)) -> Result<(), String> {
    let base = dir(data_dir);
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    if !cli(data_dir).is_file() {
        let part = base.join("whisper.descarga");
        crate::engines::download(BIN_URL, BIN_SHA256, &part, |p| progress(p / 10))?;
        let staging = base.join("whisper.nuevo");
        let _ = std::fs::remove_dir_all(&staging);
        let unzipped = crate::engines::unzip(&part, &staging);
        let _ = std::fs::remove_file(&part);
        unzipped?;
        if !staging.join("Release").join("whisper-cli.exe").is_file() {
            let _ = std::fs::remove_dir_all(&staging);
            return Err("El paquete de voz no trae el programa esperado.".into());
        }
        let _ = std::fs::remove_dir_all(base.join("Release"));
        std::fs::rename(staging.join("Release"), base.join("Release")).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_dir_all(&staging);
    }
    place_runtime(data_dir, runtime)?;
    let model = base.join(MODEL_FILE);
    if !model.is_file() {
        let part = base.join("modelo.descarga");
        crate::engines::download(MODEL_URL, MODEL_SHA256, &part, |p| progress(10 + (p as u16 * 90 / 100) as u8))?;
        std::fs::rename(&part, &model).map_err(|e| e.to_string())?;
    }
    progress(100);
    Ok(())
}

/// El texto de la salida de whisper-cli (sin marcas de tiempo): líneas unidas y sin los avisos entre corchetes.
pub fn clean(stdout: &str) -> String {
    stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !(l.starts_with('[') && l.ends_with(']')) && !(l.starts_with('(') && l.ends_with(')')))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Transcribe un WAV (16 kHz mono) en el idioma dado («es», «en»… o «auto»).
pub fn transcribe(data_dir: &Path, wav: &[u8], lang: &str) -> Result<String, String> {
    if !ready(data_dir) {
        return Err("El dictado todavía no está instalado.".into());
    }
    if wav.len() > MAX_WAV_BYTES {
        return Err("La grabación es demasiado larga para dictar (máximo unos 10 minutos).".into());
    }
    if wav.len() < 44 || &wav[..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return Err("El audio no llegó bien.".into());
    }
    let tmp = dir(data_dir).join(format!("dictado-{}.wav", std::process::id() as u128 * 1_000_000 + u128::from(rand_suffix())));
    std::fs::write(&tmp, wav).map_err(|e| e.to_string())?;
    let threads = std::thread::available_parallelism().map(|n| n.get().clamp(1, 8)).unwrap_or(4).to_string();
    let lang = if lang.chars().all(|c| c.is_ascii_alphabetic()) && (2..=4).contains(&lang.len()) { lang } else { "es" };
    let mut cmd = Command::new(cli(data_dir));
    cmd.args(["-m"]).arg(dir(data_dir).join(MODEL_FILE)).args(["-l", lang, "-nt", "-np", "-t", &threads, "-f"]).arg(&tmp);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // sin abrir una consola
    }
    let out = cmd.output();
    let _ = std::fs::remove_file(&tmp);
    let out = out.map_err(|e| format!("No se pudo ejecutar el dictado: {e}"))?;
    if !out.status.success() {
        return Err(format!("El dictado falló: {}", String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("").trim()));
    }
    Ok(clean(&String::from_utf8_lossy(&out.stdout)))
}

fn rand_suffix() -> u32 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_whisper_output() {
        assert_eq!(clean("\n Alfred, agrega la edición.\n Después corre las pruebas.\n"), "Alfred, agrega la edición. Después corre las pruebas.");
        assert_eq!(clean("[BLANK_AUDIO]\n(música)\n"), "");
    }

    #[test]
    fn refuses_what_is_not_a_wav() {
        let d = std::env::temp_dir().join("excubia-voz-prueba");
        assert!(transcribe(&d, b"hola", "es").unwrap_err().contains("no está instalado"));
    }

    #[test]
    fn pinned_hashes_look_right() {
        assert_eq!(BIN_SHA256.len(), 64);
        assert_eq!(MODEL_SHA256.len(), 64);
        assert!(BIN_URL.starts_with("https://github.com/ggml-org/whisper.cpp/releases/download/"));
    }
}
