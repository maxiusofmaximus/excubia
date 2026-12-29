//! Voz en este PC, sin enviar nada a internet: dictado (Parakeet v3, de NVIDIA, CC-BY-4.0) y lectura en voz alta
//! (Supertonic 3, OpenRAIL-M). Los ejecuta sherpa-onnx (Apache-2.0). Todo se descarga la primera vez que se usa, en
//! versiones fijas comprobadas por su huella.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const ENGINE_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-v2.0.4-win-x64-shared-MD-MinSizeRel.tar.bz2";
const ENGINE_SHA256: &str = "c4c9189610fdde0eea60420412f2e7563f1c6a55a85d2a644832fca23477f467";
const ENGINE_ROOT: &str = "sherpa-onnx-v2.0.4-win-x64-shared-MD-MinSizeRel";
const LISTEN_EXE: &str = "sherpa-onnx-offline.exe";
const SPEAK_EXE: &str = "sherpa-onnx-offline-tts.exe";

/// Parakeet v3 (int8), en una revisión fija: en español se equivoca cerca de la mitad que Whisper «small».
const LISTEN_URL: &str = "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/47ae16ffe8296c615b38407145d645adf5f9e8c0/";
const LISTEN_FILES: [(&str, &str); 4] = [
    ("tokens.txt", "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"),
    ("joiner.int8.onnx", "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98"),
    ("decoder.int8.onnx", "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5"),
    ("encoder.int8.onnx", "269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8"),
];

const SPEAK_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2";
const SPEAK_SHA256: &str = "82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427";
const SPEAK_ROOT: &str = "sherpa-onnx-supertonic-3-tts-int8-2026-05-11";
/// Voces que trae Supertonic 3.
pub const VOICES: u8 = 10;

/// El modelo anterior (Whisper «small»): sirve hasta que se baje el nuevo.
const OLD_MODEL: &str = "ggml-small-q5_1.bin";

/// Tope de una grabación (unos 10 minutos de WAV 16 kHz mono 16 bits).
pub const MAX_WAV_BYTES: usize = 20 * 1024 * 1024;
/// Las grabaciones largas se parten: el motor gasta mucha memoria con audios de varios minutos.
const PART_SECONDS: usize = 60;

pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("motores").join("voz")
}

/// El runtime de Visual C++ que necesita el motor (un Windows limpio no lo trae; va en el instalador).
pub const VC_RUNTIME: [&str; 4] = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "msvcp140_1.dll"];

fn engine_ready(base: &Path) -> bool {
    let e = base.join("motor");
    [LISTEN_EXE, SPEAK_EXE, "onnxruntime.dll"].iter().chain(VC_RUNTIME.iter()).all(|f| e.join(f).is_file())
}

/// Si el dictado nuevo está listo (programa, su runtime y modelo).
pub fn ready(data_dir: &Path) -> bool {
    let base = dir(data_dir);
    engine_ready(&base) && LISTEN_FILES.iter().all(|(f, _)| base.join("parakeet").join(f).is_file())
}

fn old_ready(data_dir: &Path) -> bool {
    let base = dir(data_dir);
    base.join("Release").join("whisper-cli.exe").is_file() && base.join(OLD_MODEL).is_file()
}

/// Si se puede dictar en este PC, con el modelo nuevo o con el anterior.
pub fn usable(data_dir: &Path) -> bool {
    ready(data_dir) || old_ready(data_dir)
}

/// Si la lectura en voz alta está lista.
pub fn speech_ready(data_dir: &Path) -> bool {
    let base = dir(data_dir);
    engine_ready(&base) && base.join("supertonic").join("voice.bin").is_file()
}

/// Un programa de la carpeta del motor. Trabaja desde la carpeta de voz con rutas relativas: así no importa si el
/// usuario de Windows tiene tildes en el nombre.
fn command(base: &Path, exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.current_dir(base).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // sin abrir una consola
        // Si al motor le falta una pieza, que falle: sin esto, Windows lo deja parado hasta que alguien cierre un aviso.
        // SAFETY: solo cambia una opción del proceso, que heredan los programas que abre.
        unsafe {
            use windows::Win32::System::Diagnostics::Debug::{SEM_FAILCRITICALERRORS, SetErrorMode};
            SetErrorMode(SEM_FAILCRITICALERRORS);
        }
    }
    cmd
}

/// Descarga un paquete, lo descomprime con el tar de Windows y deja `inner` en `dest`.
fn package(base: &Path, url: &str, sha256: &str, inner: &str, dest: &str, progress: impl Fn(u8)) -> Result<(), String> {
    let (part, staging) = (format!("{dest}.descarga"), format!("{dest}.nuevo"));
    crate::engines::download(url, sha256, &base.join(&part), progress)?;
    let _ = std::fs::remove_dir_all(base.join(&staging));
    std::fs::create_dir_all(base.join(&staging)).map_err(|e| e.to_string())?;
    let tar = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32").join("tar.exe");
    let out = command(base, &tar).args(["-xjf", &part, "-C", &staging]).output();
    let _ = std::fs::remove_file(base.join(&part));
    let done = match out {
        Ok(o) if o.status.success() => {
            let _ = std::fs::remove_dir_all(base.join(dest));
            std::fs::rename(base.join(&staging).join(inner), base.join(dest)).map_err(|e| format!("El paquete de voz no trae lo esperado: {e}"))
        }
        Ok(o) => Err(format!("No se pudo descomprimir la voz: {}", String::from_utf8_lossy(&o.stderr).trim())),
        Err(e) => Err(format!("No se pudo descomprimir la voz: {e}")),
    };
    let _ = std::fs::remove_dir_all(base.join(&staging));
    done
}

/// El motor y, junto a él, el runtime de Visual C++ que trae el instalador de Excubia (`runtime`).
fn install_engine(base: &Path, runtime: &Path, progress: impl Fn(u8)) -> Result<(), String> {
    std::fs::create_dir_all(base).map_err(|e| e.to_string())?;
    let engine = base.join("motor");
    if !engine.join(LISTEN_EXE).is_file() || !engine.join(SPEAK_EXE).is_file() {
        package(base, ENGINE_URL, ENGINE_SHA256, &format!("{ENGINE_ROOT}/bin"), "motor", progress)?;
    }
    for f in VC_RUNTIME {
        if !engine.join(f).is_file() {
            std::fs::copy(runtime.join(f), engine.join(f)).map_err(|e| format!("Falta {f} en la instalación de Excubia ({e}); reinstala Excubia."))?;
        }
    }
    Ok(())
}

/// Una instalación a la vez: dictado y lectura comparten el motor.
static INSTALLING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Dictado: el motor (0-5 %) y el modelo (5-100 %). Si algo no coincide con su huella, no queda nada a medias.
pub fn install(data_dir: &Path, runtime: &Path, progress: impl Fn(u8)) -> Result<(), String> {
    let _one = INSTALLING.lock().unwrap_or_else(|e| e.into_inner());
    let base = dir(data_dir);
    install_engine(&base, runtime, |p| progress(p / 20))?;
    let model = base.join("parakeet");
    std::fs::create_dir_all(&model).map_err(|e| e.to_string())?;
    for (file, sha) in LISTEN_FILES {
        if model.join(file).is_file() {
            continue;
        }
        let part = model.join(format!("{file}.descarga"));
        // El codificador es casi todo el peso; los demás pasan sin mover la barra.
        crate::engines::download(&format!("{LISTEN_URL}{file}"), sha, &part, |p| if file.starts_with("encoder") { progress(5 + (u16::from(p) * 95 / 100) as u8) })?;
        std::fs::rename(&part, model.join(file)).map_err(|e| e.to_string())?;
    }
    // El dictado anterior ya no hace falta: libera su espacio.
    let _ = std::fs::remove_dir_all(base.join("Release"));
    let _ = std::fs::remove_file(base.join(OLD_MODEL));
    progress(100);
    Ok(())
}

/// Lectura en voz alta: el motor (0-15 %) y las voces (15-100 %).
pub fn install_speech(data_dir: &Path, runtime: &Path, progress: impl Fn(u8)) -> Result<(), String> {
    let _one = INSTALLING.lock().unwrap_or_else(|e| e.into_inner());
    let base = dir(data_dir);
    install_engine(&base, runtime, |p| progress((u16::from(p) * 15 / 100) as u8))?;
    if !speech_ready(data_dir) {
        package(&base, SPEAK_URL, SPEAK_SHA256, SPEAK_ROOT, "supertonic", |p| progress(15 + (u16::from(p) * 85 / 100) as u8))?;
    }
    progress(100);
    Ok(())
}

fn threads() -> String {
    std::thread::available_parallelism().map(|n| n.get().clamp(1, 8)).unwrap_or(4).to_string()
}

fn listener(base: &Path) -> Command {
    let mut cmd = command(base, &base.join("motor").join(LISTEN_EXE));
    cmd.args([
        "--encoder=parakeet/encoder.int8.onnx",
        "--decoder=parakeet/decoder.int8.onnx",
        "--joiner=parakeet/joiner.int8.onnx",
        "--tokens=parakeet/tokens.txt",
        "--model-type=nemo_transducer",
    ])
    .arg(format!("--num-threads={}", threads()));
    cmd
}

/// Lo que se oyó, de la salida del motor: una línea JSON por audio.
pub fn heard(output: &str) -> String {
    output
        .lines()
        .filter(|l| l.starts_with('{'))
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter_map(|v| v["text"].as_str().map(|t| t.trim().to_owned()))
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Por qué falló un programa: su última línea o, si no llegó a decir nada, cómo terminó.
fn why(output: &str, status: std::process::ExitStatus) -> String {
    output.lines().rfind(|l| !l.trim().is_empty()).map_or_else(|| format!("el motor de voz no arrancó ({status})"), |l| l.trim().to_owned())
}

fn result(out: std::process::Output) -> Result<String, String> {
    let all = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if !out.status.success() {
        return Err(format!("El dictado falló: {}", why(&all, out.status)));
    }
    Ok(heard(&all))
}

/// Un WAV de 16 kHz, mono y 16 bits, como el que graban Excubia y el móvil: devuelve sus muestras.
fn samples(wav: &[u8]) -> Option<&[u8]> {
    if wav.len() < 44 || &wav[..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return None;
    }
    let mut at = 12;
    while at + 8 <= wav.len() {
        let size = u32::from_le_bytes(wav[at + 4..at + 8].try_into().ok()?) as usize;
        if &wav[at..at + 4] == b"data" {
            let end = (at + 8).saturating_add(size).min(wav.len());
            return Some(&wav[at + 8..end - (end - at) % 2]);
        }
        at = at.checked_add(8 + size + size % 2)?;
    }
    None
}

fn wav_of(pcm: &[u8]) -> Vec<u8> {
    let mut w = Vec::with_capacity(44 + pcm.len());
    w.extend(b"RIFF");
    w.extend((36 + pcm.len() as u32).to_le_bytes());
    w.extend(b"WAVEfmt ");
    w.extend(16u32.to_le_bytes());
    w.extend([1, 0, 1, 0]); // PCM, un canal
    w.extend(16_000u32.to_le_bytes());
    w.extend(32_000u32.to_le_bytes());
    w.extend([2, 0, 16, 0]);
    w.extend(b"data");
    w.extend((pcm.len() as u32).to_le_bytes());
    w.extend(pcm);
    w
}

/// Parte una grabación larga por el sitio más callado de los últimos diez segundos de cada tramo.
fn parts(pcm: &[u8]) -> Vec<&[u8]> {
    const STEP: usize = 6400; // 200 ms
    let (max, back) = (PART_SECONDS * 32_000, 10 * 32_000);
    let mut out = Vec::new();
    let mut rest = pcm;
    while rest.len() > max {
        let quiet = (0..back / STEP)
            .map(|i| max - (i + 1) * STEP)
            .min_by_key(|&at| rest[at..at + STEP].chunks_exact(2).map(|s| u64::from(i16::from_le_bytes([s[0], s[1]]).unsigned_abs())).sum::<u64>())
            .unwrap_or(max - STEP);
        let cut = quiet + STEP / 2;
        out.push(&rest[..cut]);
        rest = &rest[cut..];
    }
    out.push(rest);
    out
}

/// Transcribe un WAV (16 kHz mono). Si el motor ya estaba cargado (`prepare`), tarda menos de un segundo.
/// Parakeet reconoce solo el idioma; `lang` es para el modelo anterior.
pub fn transcribe(data_dir: &Path, wav: &[u8], lang: &str) -> Result<String, String> {
    if !usable(data_dir) {
        return Err("El dictado todavía no está instalado.".into());
    }
    if wav.len() > MAX_WAV_BYTES {
        return Err("La grabación es demasiado larga para dictar (máximo unos 10 minutos).".into());
    }
    let pcm = samples(wav).ok_or("El audio no llegó bien.")?;
    let base = dir(data_dir);
    if !ready(data_dir) {
        return old_transcribe(&base, wav, lang);
    }
    let pieces = parts(pcm);
    #[cfg(windows)]
    if let (Some(warm), [one]) = (warm::take(), pieces.as_slice()) {
        if let Ok(text) = warm.finish(wav_of(one)).and_then(result) {
            return Ok(text);
        }
    }
    let files: Vec<String> = pieces.iter().map(|_| scratch("dictado", "wav")).collect();
    let run = pieces
        .iter()
        .zip(&files)
        .try_for_each(|(p, f)| std::fs::write(base.join(f), wav_of(p)))
        .and_then(|()| listener(&base).args(&files).output());
    for f in &files {
        let _ = std::fs::remove_file(base.join(f));
    }
    result(run.map_err(|e| format!("No se pudo ejecutar el dictado: {e}"))?)
}

fn old_transcribe(base: &Path, wav: &[u8], lang: &str) -> Result<String, String> {
    let file = scratch("dictado", "wav");
    std::fs::write(base.join(&file), wav).map_err(|e| e.to_string())?;
    let lang = if lang.chars().all(|c| c.is_ascii_alphabetic()) && (2..=4).contains(&lang.len()) { lang } else { "es" };
    let out = command(base, &base.join("Release").join("whisper-cli.exe")).args(["-m", OLD_MODEL, "-l", lang, "-nt", "-np", "-t", &threads(), "-f", &file]).output();
    let _ = std::fs::remove_file(base.join(&file));
    let out = out.map_err(|e| format!("No se pudo ejecutar el dictado: {e}"))?;
    if !out.status.success() {
        return Err("El dictado falló.".into());
    }
    Ok(clean(&String::from_utf8_lossy(&out.stdout)))
}

/// El texto de whisper-cli: líneas unidas y sin los avisos entre corchetes.
fn clean(stdout: &str) -> String {
    stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !(l.starts_with('[') && l.ends_with(']')) && !(l.starts_with('(') && l.ends_with(')')))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Lee un texto con la voz elegida (0 a 9) y devuelve el WAV.
pub fn speak(data_dir: &Path, text: &str, voice: u8) -> Result<Vec<u8>, String> {
    if !speech_ready(data_dir) {
        return Err("La voz todavía no está instalada.".into());
    }
    let base = dir(data_dir);
    // Un texto que empieza por guion se tomaría por una opción.
    let text: String = text.trim_start_matches(|c: char| c == '-' || c.is_whitespace()).chars().take(2000).collect();
    if text.is_empty() {
        return Err("No hay nada que leer.".into());
    }
    let file = scratch("voz", "wav");
    let out = command(&base, &base.join("motor").join(SPEAK_EXE))
        .args([
            "--supertonic-duration-predictor=supertonic/duration_predictor.int8.onnx",
            "--supertonic-text-encoder=supertonic/text_encoder.int8.onnx",
            "--supertonic-vector-estimator=supertonic/vector_estimator.int8.onnx",
            "--supertonic-vocoder=supertonic/vocoder.int8.onnx",
            "--supertonic-tts-json=supertonic/tts.json",
            "--supertonic-unicode-indexer=supertonic/unicode_indexer.bin",
            "--supertonic-voice-style=supertonic/voice.bin",
            "--lang=es",
            "--num-steps=8",
        ])
        .arg(format!("--num-threads={}", threads()))
        .arg(format!("--sid={}", voice.min(VOICES - 1)))
        .arg(format!("--output-filename={file}"))
        .arg(&text)
        .output();
    let audio = std::fs::read(base.join(&file));
    let _ = std::fs::remove_file(base.join(&file));
    match (out, audio) {
        (Ok(o), Ok(a)) if o.status.success() && a.len() > 44 => Ok(a),
        (Err(e), _) => Err(format!("No se pudo leer en voz alta: {e}")),
        (Ok(o), _) => Err(format!("No se pudo leer en voz alta: {}", why(&String::from_utf8_lossy(&o.stderr), o.status))),
    }
}

/// Con qué lee este PC: una de las naturales, que se descargan (0 a 9; de fábrica, la primera), o una de Windows.
#[derive(Debug, PartialEq)]
pub enum Voice {
    Windows(String),
    Model(u8),
}

const WINDOWS: &str = "windows:";

impl Voice {
    pub fn id(&self) -> String {
        match self {
            Voice::Windows(name) => format!("{WINDOWS}{name}"),
            Voice::Model(v) => v.to_string(),
        }
    }

    fn parse(id: &str, windows: &[crate::winvoice::Voice]) -> Option<Self> {
        match id.strip_prefix(WINDOWS) {
            Some(name) => windows.iter().any(|v| v.name == name).then(|| Voice::Windows(name.to_owned())),
            None => id.parse().ok().filter(|v| *v < VOICES).map(Voice::Model),
        }
    }
}

/// La voz de este PC: la que eligió la persona; si no eligió, la primera de las naturales.
pub fn voice(data_dir: &Path) -> Voice {
    let id = std::fs::read_to_string(dir(data_dir).join("voz-elegida.txt")).unwrap_or_default();
    Voice::parse(id.trim(), &crate::winvoice::voices()).unwrap_or(Voice::Model(0))
}

/// La voz de Windows en español que toca a esta persona, si hay alguna.
fn windows_voice() -> Option<String> {
    crate::winvoice::pick(&crate::winvoice::voices(), &crate::winvoice::region()).map(|v| v.name.clone())
}

/// La persona no quiso descargar la natural: queda elegida la de Windows. Falso si este Windows no tiene en español.
pub fn use_windows_voice(data_dir: &Path) -> Result<bool, String> {
    let Some(name) = windows_voice() else { return Ok(false) };
    choose_voice(data_dir, &Voice::Windows(name).id()).map(|()| true)
}

/// Si la voz elegida puede hablar ya, sin descargar nada.
pub fn can_speak(data_dir: &Path) -> bool {
    matches!(voice(data_dir), Voice::Windows(_)) || speech_ready(data_dir)
}

/// Lee un texto con la voz de este PC. Si la natural aún no está descargada, con la de Windows, para no quedarse mudo.
pub fn speak_local(data_dir: &Path, text: &str) -> Result<Vec<u8>, String> {
    match voice(data_dir) {
        Voice::Windows(name) => crate::winvoice::speak(&name, text),
        Voice::Model(v) => match windows_voice() {
            Some(name) if !speech_ready(data_dir) => crate::winvoice::speak(&name, text),
            _ => speak(data_dir, text, v),
        },
    }
}

/// Las voces de este PC, con su nombre: primero las naturales.
pub fn voice_names(data_dir: &Path) -> Vec<(String, String)> {
    let extra = if speech_ready(data_dir) { "" } else { " (se descarga)" };
    let windows = crate::winvoice::voices().into_iter().map(|v| {
        let short = v.name.trim_start_matches("Microsoft ").to_owned();
        (Voice::Windows(v.name).id(), format!("{short}, de Windows ({})", v.language))
    });
    (0..VOICES).map(|v| (v.to_string(), format!("Voz {}{extra}", v + 1))).chain(windows).collect()
}

pub fn choose_voice(data_dir: &Path, id: &str) -> Result<(), String> {
    let v = Voice::parse(id, &crate::winvoice::voices()).ok_or("Esa voz no existe.")?;
    std::fs::create_dir_all(dir(data_dir)).map_err(|e| e.to_string())?;
    std::fs::write(dir(data_dir).join("voz-elegida.txt"), v.id()).map_err(|e| e.to_string())
}

/// Nombre de un archivo de paso que no choca con otro.
fn scratch(kind: &str, ext: &str) -> String {
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    format!("{kind}-{}-{}.{ext}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

/// Al empezar a hablar: carga ya el modelo (unos cuatro segundos) para que el texto salga al terminar.
pub fn prepare(data_dir: &Path) {
    #[cfg(windows)]
    if ready(data_dir) {
        warm::start(&dir(data_dir));
    }
    #[cfg(not(windows))]
    let _ = data_dir;
}

/// El motor cargado de antemano. Su «archivo» de audio es una tubería de Windows, solo de este PC: el programa carga el
/// modelo, la abre y se queda esperando hasta que se le da la grabación.
#[cfg(windows)]
mod warm {
    use std::io::Write;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};
    use std::path::Path;
    use std::process::{Child, Stdio};
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;
    use windows::Win32::Foundation::{ERROR_NO_DATA, ERROR_PIPE_CONNECTED, HANDLE};
    use windows::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAGS_AND_ATTRIBUTES, PIPE_ACCESS_OUTBOUND};
    use windows::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT};
    use windows::core::HSTRING;

    pub struct Warm {
        id: u64,
        child: Child,
        name: String,
        /// El programa la abre dos veces: una para ver que existe y otra para leer.
        ends: Option<[std::fs::File; 2]>,
    }

    static WARM: Mutex<Option<Warm>> = Mutex::new(None);
    static NEXT: AtomicU64 = AtomicU64::new(0);

    fn slot() -> std::sync::MutexGuard<'static, Option<Warm>> {
        WARM.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn pipe(name: &str, first: bool) -> std::io::Result<std::fs::File> {
        let access = if first { PIPE_ACCESS_OUTBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE } else { PIPE_ACCESS_OUTBOUND };
        // SAFETY: el nombre vive durante la llamada; el identificador nuevo pasa a ser de `File`, que lo cierra.
        unsafe {
            let h = CreateNamedPipeW(&HSTRING::from(name), FILE_FLAGS_AND_ATTRIBUTES(access.0), PIPE_TYPE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 2, 65_536, 0, 0, None);
            if h.is_invalid() {
                return Err(std::io::Error::last_os_error());
            }
            Ok(std::fs::File::from_raw_handle(h.0 as RawHandle))
        }
    }

    /// Espera a que el programa abra la tubería (o vuelve enseguida si ya lo hizo).
    fn opened(end: &std::fs::File) -> bool {
        // SAFETY: el identificador es de `end`, abierto mientras dura la llamada.
        match unsafe { ConnectNamedPipe(HANDLE(end.as_raw_handle()), None) } {
            Ok(()) => true,
            Err(e) => e.code() == ERROR_PIPE_CONNECTED.to_hresult() || e.code() == ERROR_NO_DATA.to_hresult(),
        }
    }

    pub fn start(base: &Path) {
        let mut slot = slot();
        if let Some(w) = slot.as_mut() {
            if matches!(w.child.try_wait(), Ok(None)) {
                return; // ya hay uno esperando
            }
        }
        *slot = open(base);
        let Some(id) = slot.as_ref().map(|w| w.id) else { return };
        // Si no se llega a usar, no se queda ocupando memoria.
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(12 * 60));
            let mut slot = self::slot();
            if slot.as_ref().is_some_and(|w| w.id == id) {
                *slot = None;
            }
        });
    }

    fn open(base: &Path) -> Option<Warm> {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).ok()?;
        let name = format!(r"\\.\pipe\excubia-voz-{}", random.iter().map(|b| format!("{b:02x}")).collect::<String>());
        let ends = [pipe(&name, true).ok()?, pipe(&name, false).ok()?];
        let child = super::listener(base).arg(&name).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
        Some(Warm { id: NEXT.fetch_add(1, Ordering::Relaxed), child, name, ends: Some(ends) })
    }

    pub fn take() -> Option<Warm> {
        slot().take()
    }

    impl Drop for Warm {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    impl Warm {
        pub fn finish(mut self, wav: Vec<u8>) -> Result<std::process::Output, String> {
            let ends = self.ends.take().ok_or("sin tubería")?;
            let feed = std::thread::spawn(move || {
                // No se sabe cuál abre para leer: se ofrece en las dos, y la que solo sirvió para mirar da error y ya está.
                if ends.iter().all(opened) {
                    for mut end in &ends {
                        if end.write_all(&wav).is_ok() {
                            let _ = end.sync_all(); // hasta que lo haya leído todo
                        }
                    }
                }
            });
            // Se leen las dos salidas a la vez para que ninguna se llene y lo bloquee.
            let mut err = self.child.stderr.take().ok_or("sin salida")?;
            let errors = std::thread::spawn(move || {
                let mut b = Vec::new();
                let _ = std::io::Read::read_to_end(&mut err, &mut b);
                b
            });
            let mut stdout = Vec::new();
            if let Some(mut o) = self.child.stdout.take() {
                let _ = std::io::Read::read_to_end(&mut o, &mut stdout);
            }
            let status = self.child.wait().map_err(|e| e.to_string())?;
            // Si murió sin abrirla, `feed` seguiría esperando: se abre aquí para soltarlo.
            while !feed.is_finished() {
                let _ = std::fs::File::open(&self.name);
                std::thread::sleep(Duration::from_millis(20));
            }
            Ok(std::process::Output { status, stdout, stderr: errors.join().unwrap_or_default() })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn se_queda_con_el_texto_de_cada_audio() {
        let out = "Started\n{\"lang\": \"\", \"text\": \" Hola, Alfred.\", \"tokens\":[]}\n----\n{\"text\": \"\"}\n{\"text\": \"¿Qué tal?\"}\n";
        assert_eq!(heard(out), "Hola, Alfred. ¿Qué tal?");
        assert_eq!(heard("nada"), "");
        assert_eq!(clean("[BLANK_AUDIO]\n Hola.\n(música)\n"), "Hola.");
    }

    #[test]
    fn rechaza_lo_que_no_es_un_wav() {
        let d = std::env::temp_dir().join("excubia-voz-prueba");
        assert!(transcribe(&d, b"hola", "es").unwrap_err().contains("no está instalado"));
        assert!(speak(&d, "hola", 0).unwrap_err().contains("no está instalada"));
        assert!(samples(b"hola").is_none());
        assert_eq!(samples(&wav_of(&[1, 2, 3, 4])), Some(&[1u8, 2, 3, 4][..]));
    }

    #[test]
    fn parte_las_grabaciones_largas_por_el_silencio() {
        let second = |v: i16| v.to_le_bytes().repeat(16_000);
        let mut pcm = second(900).repeat(55);
        pcm.extend(second(0));
        pcm.extend(second(900).repeat(30));
        let p = parts(&pcm);
        assert_eq!(p.len(), 2);
        assert!((55 * 32_000..56 * 32_000).contains(&p[0].len()));
        assert_eq!(p.concat(), pcm);
        assert_eq!(parts(&pcm[..32_000]).len(), 1);
    }

    #[test]
    fn el_instalador_lleva_todo_el_runtime() {
        let bundled = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/vcrt");
        for f in VC_RUNTIME {
            assert!(bundled.join(f).is_file(), "falta {f}");
        }
    }

    #[test]
    fn las_huellas_estan_completas() {
        for h in [ENGINE_SHA256, SPEAK_SHA256].into_iter().chain(LISTEN_FILES.map(|f| f.1)) {
            assert_eq!(h.len(), 64);
        }
    }

    /// Con los modelos de verdad: `EXCUBIA_VOZ` es una carpeta de datos con la voz instalada.
    #[test]
    fn de_fabrica_la_natural_y_sin_descarga_la_de_windows() {
        let data = std::env::temp_dir().join(format!("excubia-voz-prueba-{}", std::process::id()));
        assert_eq!(voice(&data), Voice::Model(0));
        assert!(!can_speak(&data), "la natural aún no está descargada");
        // Con una voz de Windows en español, habla ya; y si no se quiere la descarga, queda elegida.
        if let Some(name) = windows_voice() {
            assert!(speak_local(&data, "Hola.").unwrap().starts_with(b"RIFF"));
            assert!(use_windows_voice(&data).unwrap());
            assert_eq!(voice(&data), Voice::Windows(name));
            assert!(can_speak(&data));
            let _ = std::fs::remove_dir_all(&data);
        }
    }

    #[test]
    #[ignore = "necesita la voz instalada"]
    fn habla_y_se_entiende() {
        let d = PathBuf::from(std::env::var_os("EXCUBIA_VOZ").expect("EXCUBIA_VOZ"));
        let runtime = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/vcrt");
        install_speech(&d, &runtime, |_| ()).unwrap();
        install(&d, &runtime, |_| ()).unwrap();
        let said = speak(&d, "- Hola, soy Alfred. Encontré tres archivos repetidos.", 0).unwrap();
        // Supertonic habla a 44,1 kHz; para dictar se baja a 16 kHz, como hace la ventana.
        let rate = u32::from_le_bytes(said[24..28].try_into().unwrap()) as usize;
        let s: Vec<[u8; 2]> = samples(&said).unwrap().chunks_exact(2).map(|b| [b[0], b[1]]).collect();
        let pcm: Vec<u8> = (0..s.len() * 16_000 / rate).flat_map(|i| s[i * rate / 16_000]).collect();
        for warm in [false, true] {
            if warm {
                prepare(&d);
                std::thread::sleep(std::time::Duration::from_secs(8));
            }
            let t = std::time::Instant::now();
            let text = transcribe(&d, &wav_of(&pcm), "es").unwrap();
            println!("cargado={warm} {:?} {text}", t.elapsed());
            assert!(text.contains("tres archivos repetidos"), "{text}");
        }
    }
}
