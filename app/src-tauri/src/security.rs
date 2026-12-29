//! Qué se ejecuta en este PC, qué arranca solo y qué se instala. Solo mira: ni bloquea ni cambia nada, y no es un
//! antivirus. Todo queda en el PC: `seguridad.json` (lo que ven la pantalla y Alfred) y `seguridad-memoria.json`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const COLLECT: &str = include_str!("seguridad/recoger.ps1");
const SIGN: &str = include_str!("seguridad/firmas.ps1");
const EVERY: Duration = Duration::from_secs(600);
const RECENT_DAYS: u64 = 30;
const HOSTS: [&str; 12] =
    ["powershell.exe", "pwsh.exe", "cmd.exe", "wscript.exe", "cscript.exe", "mshta.exe", "rundll32.exe", "regsvr32.exe", "node.exe", "python.exe", "pythonw.exe", "conhost.exe"];
const SCRIPTS: [&str; 12] = [".js", ".jse", ".vbs", ".vbe", ".wsf", ".ps1", ".bat", ".cmd", ".py", ".pyw", ".hta", ".dll"];
/// Nombres de Windows que el malware copia para pasar desapercibido.
const SYSTEM_NAMES: [&str; 12] = [
    "svchost.exe", "lsass.exe", "csrss.exe", "winlogon.exe", "services.exe", "smss.exe", "wininit.exe", "explorer.exe", "dwm.exe", "taskhostw.exe", "spoolsv.exe", "runtimebroker.exe",
];

#[derive(Deserialize, Default)]
struct Raw {
    #[serde(default)]
    procesos: Vec<Proc>,
    #[serde(default)]
    red: Vec<Conn>,
    #[serde(default)]
    arranque: Vec<Auto>,
    #[serde(default)]
    instalados: Vec<Installed>,
}
#[derive(Deserialize)]
struct Proc { i: u32, p: u32, n: String, r: String }
#[derive(Deserialize)]
struct Conn { i: u32, a: String }
#[derive(Deserialize)]
struct Auto { t: String, n: String, c: String, d: String }
#[derive(Deserialize)]
struct Installed { n: String, e: String, v: String }
#[derive(Deserialize)]
struct Signed { r: String, s: String, f: String, e: String, d: String }

/// Lo que se sabe de un archivo; vale mientras no cambien su tamaño ni su fecha.
#[derive(Serialize, Deserialize, Clone, Default)]
struct File {
    len: u64,
    mtime: u64,
    creado: u64,
    estado: String,
    firmante: String,
    empresa: String,
    descripcion: String,
    #[serde(default)]
    sha256: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default, Debug)]
#[serde(rename_all = "lowercase")]
enum Level { Atencion, Revisar, #[default] Normal }

#[derive(Serialize, Deserialize, Clone, Default)]
struct Start { tipo: String, nombre: String, orden: String }

#[derive(Serialize, Deserialize, Clone, Default)]
struct Program {
    id: String,
    nombre: String,
    ruta: String,
    descripcion: String,
    empresa: String,
    firma: String,
    firmante: String,
    sha256: String,
    /// Cuándo apareció el archivo en el PC (segundos Unix; 0 si no se sabe).
    desde: u64,
    en_marcha: usize,
    lo_abrio: Vec<String>,
    arranca: Vec<Start>,
    conexiones: Vec<String>,
    windows: bool,
    nivel: Level,
    motivos: Vec<String>,
    /// Es una orden que lanza un intérprete: la firma es del intérprete, no de lo que ejecuta.
    #[serde(default)]
    lanzador: bool,
    /// Solo se ve con permisos de administrador: es de la última revisión completa.
    #[serde(default)]
    solo_admin: bool,
}

#[derive(Serialize, Deserialize, Clone)]
struct News { cuando: u64, titulo: String, detalle: String, #[serde(default)] programa: String, #[serde(default)] vista: bool }

#[derive(Serialize, Deserialize)]
#[serde(default)]
struct Memory {
    vigilar: bool,
    /// Cuándo fue la última revisión completa (0: nunca).
    completa: u64,
    /// Lo que ya arrancaba solo (por id) y lo instalado: lo que no esté aquí es nuevo.
    vistos: BTreeSet<String>,
    instalados: BTreeSet<String>,
    conocidos: BTreeSet<String>,
    novedades: Vec<News>,
    archivos: HashMap<String, File>,
}
impl Default for Memory {
    fn default() -> Self {
        Self { vigilar: true, completa: 0, vistos: BTreeSet::new(), instalados: BTreeSet::new(), conocidos: BTreeSet::new(), novedades: Vec::new(), archivos: HashMap::new() }
    }
}

/// Una revisión a la vez, y nadie escribe la memoria mientras otro la cambia.
static BUSY: Mutex<()> = Mutex::new(());

fn secs(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

// ---------------------------------------------------------------- PowerShell

#[cfg(windows)]
fn powershell(script: &str, input: Option<&str>, limit: Duration) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const HIDDEN_AND_LOW: u32 = 0x0800_0000 | 0x0000_4000;
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let mut child = Command::new(format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe"))
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(HIDDEN_AND_LOW)
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("sin entrada")?;
    let text = input.unwrap_or_default().to_owned();
    std::thread::spawn(move || drop(stdin.write_all(text.as_bytes())));
    let mut stdout = child.stdout.take().ok_or("sin salida")?;
    let reader = std::thread::spawn(move || {
        let mut b = Vec::new();
        stdout.read_to_end(&mut b).map(|_| b)
    });
    let start = std::time::Instant::now();
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        if start.elapsed() > limit {
            let _ = child.kill();
            return Err("La revisión tardó demasiado. Vuelve a intentarlo.".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let b = reader.join().map_err(|_| "no se pudo leer la respuesta")?.map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&b).trim().to_owned())
}
#[cfg(not(windows))]
fn powershell(_: &str, _: Option<&str>, _: Duration) -> Result<String, String> {
    Err("Solo en Windows.".into())
}

const PRINT: &str = "\n$b = [Text.Encoding]::UTF8.GetBytes($todo); $o = [Console]::OpenStandardOutput(); $o.Write($b, 0, $b.Length); $o.Flush()";

/// La misma recogida con permisos de administrador: Windows pregunta cada vez. El resultado vuelve por una tubería de
/// un solo uso (nada que otro programa pueda cambiar en disco) y ese proceso termina al acabar.
fn admin_script(pipe: &str) -> String {
    let inner = format!(
        "{COLLECT}\n$c = New-Object IO.Pipes.NamedPipeClientStream('.', '{pipe}', 'Out'); $c.Connect(15000); $b = [Text.Encoding]::UTF8.GetBytes($todo); $c.Write($b, 0, $b.Length); $c.Flush(); $c.Dispose()"
    );
    let args = format!("-NoProfile -NonInteractive -WindowStyle Hidden -Command \"{}\"", inner.replace('\r', ""));
    format!(
        "$ErrorActionPreference = 'Stop'\n$s = New-Object IO.Pipes.NamedPipeServerStream('{pipe}', 'In', 1, 'Byte', 'Asynchronous')\n\
         try {{ $h = Start-Process ($PSHOME + '\\powershell.exe') -Verb RunAs -WindowStyle Hidden -PassThru -ArgumentList '{}' }} catch {{ [Console]::Out.Write('NO'); exit }}\n\
         $w = $s.BeginWaitForConnection($null, $null)\nif (-not $w.AsyncWaitHandle.WaitOne(60000)) {{ [Console]::Out.Write('TARDE'); exit }}\n\
         $s.EndWaitForConnection($w); $m = New-Object IO.MemoryStream; $s.CopyTo($m); $b = $m.ToArray(); $o = [Console]::OpenStandardOutput(); $o.Write($b, 0, $b.Length); $o.Flush()",
        args.replace('\'', "''")
    )
}

fn collect(admin: bool) -> Result<Raw, String> {
    let out = if admin {
        let pipe = format!("excubia-{}", uuid_like());
        powershell(&admin_script(&pipe), None, Duration::from_secs(180))?
    } else {
        powershell(&format!("{COLLECT}{PRINT}"), None, Duration::from_secs(90))?
    };
    match out.as_str() {
        "NO" => Err("No diste permiso de administrador: no se hizo la revisión completa.".into()),
        "TARDE" | "" => Err("Windows no devolvió la revisión. Vuelve a intentarlo.".into()),
        s => serde_json::from_str(s).map_err(|e| format!("No se entendió la revisión: {e}")),
    }
}

fn uuid_like() -> String {
    use sha2::{Digest, Sha256};
    use std::hash::{BuildHasher, Hasher};
    let mut h = Sha256::new();
    for _ in 0..4 {
        h.update(std::collections::hash_map::RandomState::new().build_hasher().finish().to_le_bytes());
    }
    hex(&h.finalize()[..16])
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

// ---------------------------------------------------------------- entender una orden de arranque

fn base(p: &str) -> String {
    p.rsplit(['\\', '/']).next().unwrap_or(p).to_lowercase()
}

/// El programa y sus argumentos. Windows acepta rutas con espacios sin comillas: se prueba hasta dar con un archivo.
fn split_command(cmd: &str, is_file: &dyn Fn(&str) -> bool, root: &str) -> (String, String) {
    let c = cmd.trim().trim_start_matches(r"\??\");
    let (exe, args) = if let Some(rest) = c.strip_prefix('"') {
        rest.split_once('"').unwrap_or((rest, ""))
    } else {
        let mut cuts: Vec<usize> = c.match_indices([' ', ',']).map(|(i, _)| i).collect();
        cuts.push(c.len());
        let hit = cuts.iter().find(|&&i| {
            let p = full(&c[..i], root);
            is_file(&p) || is_file(&format!("{p}.exe"))
        });
        let at = hit.or_else(|| cuts.iter().find(|&&i| base(&c[..i]).contains('.'))).copied().unwrap_or(cuts[0]);
        c.split_at(at)
    };
    let mut p = full(exe, root);
    if !is_file(&p) && is_file(&format!("{p}.exe")) {
        p.push_str(".exe");
    }
    (p, args.trim_start_matches(',').trim().to_owned())
}

fn full(p: &str, root: &str) -> String {
    let p = p.trim();
    let low = p.to_lowercase();
    if let Some(r) = low.strip_prefix(r"\systemroot\") {
        return format!(r"{root}\{}", &p[p.len() - r.len()..]);
    }
    if low.starts_with(r"system32\") || low.starts_with(r"syswow64\") {
        return format!(r"{root}\{p}");
    }
    if !p.is_empty() && !p.contains(['\\', '/']) {
        return if low == "explorer.exe" { format!(r"{root}\{p}") } else if low.starts_with("powershell") { format!(r"{root}\System32\WindowsPowerShell\v1.0\{p}") } else { format!(r"{root}\System32\{p}") };
    }
    p.to_owned()
}

/// El guion que lanza un intérprete (`node "C:\…\x.js"`).
fn script_of(args: &str) -> Option<String> {
    let mut words = Vec::new();
    let (mut cur, mut quoted) = (String::new(), false);
    for ch in args.chars() {
        match ch {
            '"' => quoted = !quoted,
            ' ' | ',' if !quoted => words.push(std::mem::take(&mut cur)),
            _ => cur.push(ch),
        }
    }
    words.push(cur);
    words.into_iter().find(|w| SCRIPTS.iter().any(|e| w.to_lowercase().ends_with(e)))
}

/// Las claves que algunos programas llevan en su orden no se guardan ni las ve Alfred.
fn redact(cmd: &str) -> String {
    let mut hide = false;
    let out: Vec<String> = cmd
        .split(' ')
        .map(|w| {
            let low = w.to_lowercase();
            let secret = ["token", "secret", "password", "passwd", "apikey", "api-key", "api_key", "auth"].iter().any(|k| low.contains(k)) && low.starts_with(['-', '/']);
            if std::mem::take(&mut hide) && !low.starts_with('-') {
                return "•••".into();
            }
            match (secret, w.split_once(['=', ':'])) {
                (true, Some((k, _))) => format!("{k}=•••"),
                (true, None) => { hide = true; w.to_owned() }
                _ => w.to_owned(),
            }
        })
        .collect();
    clean(&out.join(" "), 400)
}

/// Texto que escribió otro programa: sin saltos ni caracteres invisibles, y corto.
fn clean(s: &str, max: usize) -> String {
    s.chars().filter(|c| !c.is_control() && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')).take(max).collect::<String>().trim().to_owned()
}

// ---------------------------------------------------------------- juzgar

#[derive(PartialEq, Clone, Copy)]
enum Place { Windows, Programs, Temp, User, Other }

fn place(path: &str, root: &str) -> Place {
    let p = path.to_lowercase().replace('/', "\\");
    if [r"\temp\", r"\downloads\", r"\descargas\", r"\users\public\", r"\$recycle.bin\"].iter().any(|t| p.contains(t)) {
        Place::Temp
    } else if p.starts_with(&format!(r"{}\", root.to_lowercase())) {
        Place::Windows
    } else if p.contains(r":\program files") || p.contains(r":\programdata\microsoft\windows defender\") {
        Place::Programs
    } else if p.contains(r":\users\") || p.contains(r":\programdata\") {
        Place::User
    } else {
        Place::Other
    }
}

fn microsoft(f: &File) -> bool {
    f.estado == "Valid" && f.firmante.starts_with("Microsoft ")
}

/// Por qué merece una mirada. Ninguna señal prueba nada por sí sola: por eso siempre se dice el motivo.
fn judge(p: &Program, f: &File, now: u64, root: &str) -> (Level, Vec<String>) {
    let mut out: Vec<(Level, String)> = Vec::new();
    let auto = !p.arranca.is_empty();
    let new = p.desde > 0 && now.saturating_sub(p.desde) < RECENT_DAYS * 86400;
    let at = place(&p.ruta, root);
    let loose = matches!(at, Place::Temp | Place::User);
    let name = base(&p.ruta);
    match f.estado.as_str() {
        "HashMismatch" => out.push((Level::Atencion, "El archivo cambió después de que lo firmaran.".into())),
        "NotTrusted" => out.push((Level::Atencion, "Windows ya no confía en quien lo firmó.".into())),
        "NotSigned" | "UnknownError" if auto && loose && new => out.push((Level::Atencion, "Sin firma válida, reciente y arranca solo desde una carpeta donde cualquier programa puede escribir.".into())),
        "NotSigned" | "UnknownError" if auto => out.push((Level::Revisar, "Arranca solo y no tiene una firma válida.".into())),
        "NotSigned" | "UnknownError" if at == Place::Temp => out.push((Level::Revisar, "Sin firma válida y se ejecuta desde una carpeta temporal o de descargas.".into())),
        "Valid" if auto && loose && new && !microsoft(f) => out.push((Level::Revisar, "Reciente, y arranca solo desde tu carpeta de usuario. Tiene firma, pero eso solo dice quién lo firmó, no que sea bueno.".into())),
        _ => {}
    }
    if SYSTEM_NAMES.contains(&name.as_str()) && at != Place::Windows {
        out.push((Level::Atencion, "Se llama como un programa de Windows, pero no está en la carpeta de Windows.".into()));
    }
    if [".pdf.exe", ".docx.exe", ".jpg.exe", ".png.exe", ".txt.exe", ".mp4.exe"].iter().any(|e| name.ends_with(e)) {
        out.push((Level::Atencion, "Se hace pasar por un documento.".into()));
    }
    for a in &p.arranca {
        let low = a.orden.to_lowercase();
        let ps = low.contains("powershell") || low.contains("pwsh");
        if (ps && low.split(' ').any(|w| w.len() > 2 && "-encodedcommand".starts_with(w))) || low.contains("frombase64string") {
            out.push((Level::Atencion, "Arranca una orden codificada, que no se puede leer a simple vista.".into()));
        }
        if low.contains("mshta") && low.contains("http") || (ps && ["downloadstring", "invoke-webrequest", "iwr ", "| iex", "invoke-expression"].iter().any(|k| low.contains(k))) {
            out.push((Level::Atencion, "Al arrancar descarga y ejecuta algo de internet.".into()));
        }
        if a.tipo == "wmi" {
            out.push((Level::Atencion, "Arranca por un sitio poco habitual de Windows (WMI), donde se suele esconder el malware.".into()));
        }
        if let Some(s) = script_of(&a.orden).filter(|s| !s.to_lowercase().ends_with(".dll")) {
            if matches!(place(&s, root), Place::User | Place::Temp) {
                out.push((if new { Level::Atencion } else { Level::Revisar }, "Arranca solo un guion que está en una carpeta de usuario.".into()));
            }
        }
    }
    out.sort_by_key(|(l, _)| *l);
    out.dedup_by(|a, b| a.1 == b.1);
    (out.first().map_or(Level::Normal, |(l, _)| *l), out.into_iter().map(|(_, m)| m).collect())
}

/// Números de versión e identificadores fuera: una actualización no convierte un programa en otro.
fn steady(s: &str) -> String {
    let mut out = String::new();
    let mut in_guid = false;
    for ch in s.to_lowercase().chars() {
        match ch {
            '{' => { in_guid = true; out.push_str("{}") }
            '}' => in_guid = false,
            _ if in_guid => {}
            '0'..='9' => if !out.ends_with('#') { out.push('#') },
            '.' | '_' | '-' if out.ends_with('#') => {}
            _ => out.push(ch),
        }
    }
    out
}

/// Quién es: archivo, firmante (o su huella, si no tiene firma) y cómo arranca. Si algo de eso cambia, vuelve a contar como nuevo.
fn identity(p: &Program) -> String {
    use sha2::{Digest, Sha256};
    let who = if p.firma == "Valid" { p.firmante.clone() } else { p.sha256.clone() };
    let starts: BTreeSet<String> = p.arranca.iter().map(|a| format!("{}:{}:{}", a.tipo, steady(&a.nombre), if HOSTS.contains(&base(&p.ruta).as_str()) { steady(&a.orden) } else { String::new() })).collect();
    let h = Sha256::digest(format!("{}|{who}|{}", steady(&p.ruta), starts.into_iter().collect::<Vec<_>>().join("|")).as_bytes());
    hex(&h[..10])
}

fn build(raw: &Raw, files: &HashMap<String, File>, now: u64, root: &str) -> Vec<Program> {
    let names: HashMap<u32, &str> = raw.procesos.iter().map(|p| (p.i, p.n.as_str())).collect();
    let mut nets: HashMap<u32, BTreeSet<&str>> = HashMap::new();
    for c in &raw.red {
        nets.entry(c.i).or_default().insert(&c.a);
    }
    let mut all: BTreeMap<String, Program> = BTreeMap::new();
    for p in raw.procesos.iter().filter(|p| !p.r.is_empty()) {
        let e = all.entry(p.r.to_lowercase()).or_insert_with(|| Program { nombre: clean(&p.n, 120), ruta: p.r.clone(), ..Default::default() });
        e.en_marcha += 1;
        if let Some(n) = names.get(&p.p).map(|n| clean(n, 60)).filter(|n| !e.lo_abrio.contains(n) && e.lo_abrio.len() < 5) {
            e.lo_abrio.push(n);
        }
        for a in nets.get(&p.i).into_iter().flatten() {
            if e.conexiones.len() < 8 && !e.conexiones.iter().any(|x| x == a) {
                e.conexiones.push((*a).to_owned());
            }
        }
    }
    let exists = |p: &str| Path::new(p).is_file();
    for a in &raw.arranque {
        let (ruta, args) = split_command(&a.c, &exists, root);
        // Un intérprete no dice nada por sí mismo: cada orden que lanza va aparte.
        let own = a.t == "wmi" || (HOSTS.contains(&base(&ruta).as_str()) && !args.is_empty());
        let key = if own { format!("orden:{}", a.c.to_lowercase()) } else { ruta.to_lowercase() };
        let label = clean(if a.d.is_empty() { a.n.rsplit('\\').next().unwrap_or(&a.n) } else { &a.d }, 120);
        let e = all.entry(key).or_insert_with(|| Program { nombre: if own { label.clone() } else { clean(ruta.rsplit('\\').next().unwrap_or(&ruta), 120) }, ruta, lanzador: own, ..Default::default() });
        e.arranca.push(Start { tipo: a.t.clone(), nombre: label, orden: redact(&a.c) });
    }
    let unknown = File { estado: "NoSeSabe".into(), ..Default::default() };
    let mut list: Vec<Program> = all
        .into_values()
        .map(|mut p| {
            let f = files.get(&p.ruta.to_lowercase()).unwrap_or(&unknown);
            (p.firma, p.firmante, p.empresa, p.sha256, p.desde) = (f.estado.clone(), clean(&f.firmante, 120), clean(&f.empresa, 120), f.sha256.clone(), f.creado);
            p.descripcion = clean(&f.descripcion, 160);
            // Lo que cuenta en un intérprete es la edad de su guion, no la suya.
            if let Some(s) = p.arranca.iter().find_map(|a| script_of(&a.orden)) {
                p.desde = std::fs::metadata(&s).and_then(|m| m.created()).map(secs).unwrap_or(p.desde);
            }
            (p.nivel, p.motivos) = judge(&p, f, now, root);
            p.windows = p.nivel == Level::Normal && microsoft(f);
            p.id = identity(&p);
            p
        })
        .collect();
    order(&mut list);
    list
}

/// Lo nuevo desde la última vez. Lo de Microsoft se apunta sin avisar: Windows se actualiza solo.
fn news(list: &[Program], installed: &[Installed], m: &mut Memory, now: u64, root: &str) -> Vec<News> {
    let first = m.vistos.is_empty();
    let first_full = m.completa == 0;
    let mut out = Vec::new();
    for p in list.iter().filter(|p| !p.arranca.is_empty()) {
        if m.vistos.insert(p.id.clone()) && !first && !(p.solo_admin && first_full) && !(p.windows && place(&p.ruta, root) == Place::Windows) {
            let how = match p.arranca[0].tipo.as_str() { "servicio" => "un servicio", "controlador" => "un controlador", "tarea" => "una tarea programada", "wmi" => "WMI", _ => "el inicio de sesión" };
            let who = match p.motivos.first() {
                Some(m) => m.clone(),
                None if p.lanzador => format!("Lo lanza {}.", base(&p.ruta)),
                None if p.firma == "Valid" => format!("Firmado por {}.", p.firmante),
                None => "Sin firma válida.".into(),
            };
            out.push(News { cuando: now, titulo: format!("{} ahora arranca solo", p.nombre), detalle: format!("Por {how}. {who}"), programa: p.id.clone(), vista: false });
        }
    }
    let first = m.instalados.is_empty();
    for i in installed {
        if m.instalados.insert(steady(&format!("{}|{}", i.n, i.e))) && !first {
            let who = if i.e.is_empty() { "No dice de quién es.".into() } else { format!("De {}.", clean(&i.e, 120)) };
            out.push(News { cuando: now, titulo: format!("Se instaló {}", clean(&i.n, 120)), detalle: format!("{who} Versión {}.", if i.v.is_empty() { "desconocida".into() } else { clean(&i.v, 40) }), programa: String::new(), vista: false });
        }
    }
    m.novedades.splice(0..0, out.iter().cloned());
    m.novedades.truncate(100);
    out
}

// ---------------------------------------------------------------- revisar

fn load<T: serde::de::DeserializeOwned>(p: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(p).ok()?).ok()
}
fn save(p: &Path, v: &impl Serialize) -> Result<(), String> {
    let tmp = p.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec(v).map_err(|e| e.to_string())?).and_then(|()| std::fs::rename(&tmp, p)).map_err(|e| e.to_string())
}
fn paths(dir: &Path) -> (PathBuf, PathBuf) {
    (dir.join("seguridad.json"), dir.join("seguridad-memoria.json"))
}

fn sha_of(p: &str) -> String {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let Ok(mut f) = std::fs::File::open(p) else { return String::new() };
    let (mut h, mut buf) = (Sha256::new(), vec![0u8; 1 << 16]);
    loop {
        match f.read(&mut buf) {
            Ok(0) => return hex(&h.finalize()),
            Ok(n) => h.update(&buf[..n]),
            Err(_) => return String::new(),
        }
    }
}

/// Mira solo los archivos nuevos o cambiados: la primera vez son cientos; después, casi ninguno.
fn read_files(list: &BTreeSet<String>, known: &mut HashMap<String, File>) -> Result<(), String> {
    let mut todo = Vec::new();
    known.retain(|k, _| list.iter().any(|r| r.to_lowercase() == *k));
    for r in list {
        let key = r.to_lowercase();
        match std::fs::metadata(r) {
            Ok(m) if m.is_file() => {
                let (len, mtime) = (m.len(), m.modified().map(secs).unwrap_or(0));
                if !known.get(&key).is_some_and(|f| f.len == len && f.mtime == mtime && f.estado != "NoSeSabe") {
                    known.insert(key, File { len, mtime, creado: m.created().map(secs).unwrap_or(0), estado: "NoSeSabe".into(), ..Default::default() });
                    todo.push(r.clone());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => { known.insert(key, File { estado: "NoExiste".into(), ..Default::default() }); }
            _ => { known.insert(key, File { estado: "NoSeSabe".into(), ..Default::default() }); }
        }
    }
    let half = todo.len().div_ceil(2).max(1);
    let done: Vec<Result<String, String>> = std::thread::scope(|s| {
        let jobs: Vec<_> = todo.chunks(half).map(|c| { let input = c.join("\n"); s.spawn(move || powershell(&format!("{SIGN}{PRINT}"), Some(&input), Duration::from_secs(240))) }).collect();
        jobs.into_iter().map(|j| j.join().unwrap_or_else(|_| Err("falló la lectura de firmas".into()))).collect()
    });
    for out in done {
        for s in serde_json::from_str::<Vec<Signed>>(&out?).map_err(|e| format!("No se entendieron las firmas: {e}"))? {
            if let Some(f) = known.get_mut(&s.r.to_lowercase()) {
                (f.estado, f.firmante, f.empresa, f.descripcion) = (s.s, s.f, s.e, s.d);
                if f.estado != "Valid" && f.len < 500_000_000 {
                    f.sha256 = sha_of(&s.r);
                }
            }
        }
    }
    Ok(())
}

/// Una revisión normal no borra lo que solo vio la completa.
fn carry(list: &mut Vec<Program>, old: Vec<Program>) {
    let ids: BTreeSet<String> = list.iter().map(|p| p.id.clone()).collect();
    list.extend(old.into_iter().filter(|p| p.solo_admin && !ids.contains(&p.id)));
    order(list);
}

fn order(list: &mut [Program]) {
    list.sort_by_key(|p| (p.nivel, p.windows, p.nombre.to_lowercase()));
}

fn scan(dir: &Path, admin: bool) -> Result<Vec<News>, String> {
    let _one = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    let (public, memory) = paths(dir);
    let raw = collect(admin)?;
    // Con la completa se recoge también la normal, para saber qué se ve solo como administrador.
    let plain = if admin { Some(collect(false)?) } else { None };
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let exists = |p: &str| Path::new(p).is_file();
    let files: BTreeSet<String> = raw.procesos.iter().filter(|p| !p.r.is_empty()).map(|p| p.r.clone()).chain(raw.arranque.iter().map(|a| split_command(&a.c, &exists, &root).0)).collect();
    let mut m: Memory = load(&memory).unwrap_or_default();
    read_files(&files, &mut m.archivos)?;
    let now = secs(SystemTime::now());
    let mut list = build(&raw, &m.archivos, now, &root);
    if let Some(plain) = plain {
        let seen: BTreeSet<String> = build(&plain, &m.archivos, now, &root).into_iter().map(|p| p.id).collect();
        list.iter_mut().for_each(|p| p.solo_admin = !seen.contains(&p.id));
    } else if let Some(old) = load::<Value>(&public).and_then(|mut v| serde_json::from_value::<Vec<Program>>(v["programas"].take()).ok()) {
        carry(&mut list, old);
    }
    let found = news(&list, &raw.instalados, &mut m, now, &root);
    if admin {
        m.completa = now;
    }
    let hidden = raw.procesos.iter().filter(|p| p.r.is_empty() && p.i > 4).count();
    save(&memory, &m)?;
    save(&public, &json!({ "revisado": now, "completa": m.completa, "ocultos": hidden, "procesos": raw.procesos.len(), "programas": list }))?;
    Ok(found)
}

fn state(dir: &Path) -> Value {
    let (public, memory) = paths(dir);
    let mut v: Value = load(&public).unwrap_or_else(|| json!({ "revisado": 0, "programas": [] }));
    let m: Memory = load(&memory).unwrap_or_default();
    if let Some(l) = v["programas"].as_array_mut() {
        for p in l {
            p["conocido"] = json!(p["id"].as_str().is_some_and(|id| m.conocidos.contains(id)));
        }
    }
    v["vigilar"] = json!(m.vigilar);
    v["novedades"] = json!(m.novedades);
    v
}

fn change(dir: &Path, f: impl FnOnce(&mut Memory)) -> Result<Value, String> {
    let _one = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    let file = paths(dir).1;
    let mut m: Memory = load(&file).unwrap_or_default();
    f(&mut m);
    save(&file, &m)?;
    Ok(state(dir))
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn security_state(app: AppHandle) -> Result<Value, String> {
    Ok(state(&dir(&app)?))
}

/// Revisa ahora. La primera vez la pide la persona, y desde entonces Excubia vigila lo nuevo.
#[tauri::command(async)]
pub fn security_scan(app: AppHandle, admin: bool) -> Result<Value, String> {
    let d = dir(&app)?;
    scan(&d, admin)?;
    Ok(state(&d))
}

/// «Lo conozco»: deja de salir entre lo que hay que mirar, mientras siga siendo el mismo programa.
#[tauri::command(async)]
pub fn security_known(app: AppHandle, id: String, known: bool) -> Result<Value, String> {
    change(&dir(&app)?, |m| {
        if known { m.conocidos.insert(id); } else { m.conocidos.remove(&id); }
    })
}

#[tauri::command(async)]
pub fn security_seen(app: AppHandle) -> Result<Value, String> {
    change(&dir(&app)?, |m| m.novedades.iter_mut().for_each(|n| n.vista = true))
}

#[tauri::command(async)]
pub fn security_watch(app: AppHandle, on: bool) -> Result<Value, String> {
    change(&dir(&app)?, |m| m.vigilar = on)
}

/// Mira cada diez minutos si algo nuevo arranca solo o se instaló. No empieza hasta la primera revisión de la persona.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let Ok(d) = dir(&app) else { return };
        std::thread::sleep(Duration::from_secs(90));
        loop {
            let (public, memory) = paths(&d);
            if public.exists() && load::<Memory>(&memory).unwrap_or_default().vigilar {
                if let Ok(found) = scan(&d, false) {
                    if !found.is_empty() {
                        tell(&app, &found);
                    }
                    let _ = app.emit("security", ());
                }
            }
            std::thread::sleep(EVERY);
        }
    });
}

fn tell(app: &AppHandle, found: &[News]) {
    use tauri_plugin_notification::NotificationExt;
    if dir(app).is_ok_and(|d| std::fs::read_to_string(d.join("avisos.txt")).is_ok_and(|v| v.trim() == "no")) {
        return;
    }
    let (title, body) = match found {
        [n] => (n.titulo.clone(), n.detalle.clone()),
        _ => (format!("{} novedades en tu PC", found.len()), found.iter().take(3).map(|n| n.titulo.as_str()).collect::<Vec<_>>().join(" · ")),
    };
    let _ = app.notification().builder().title(title).body(body).show();
}

#[cfg(test)]
mod tests {
    use super::*;
    const ROOT: &str = r"C:\Windows";

    fn file(estado: &str, firmante: &str) -> File {
        File { estado: estado.into(), firmante: firmante.into(), ..Default::default() }
    }
    fn program(ruta: &str, tipo: &str, orden: &str, desde: u64) -> Program {
        let arranca = if tipo.is_empty() { vec![] } else { vec![Start { tipo: tipo.into(), nombre: "x".into(), orden: orden.into() }] };
        Program { ruta: ruta.into(), nombre: "x".into(), arranca, desde, ..Default::default() }
    }
    const NOW: u64 = 2_000_000_000;

    #[test]
    fn los_guiones_no_llevan_comillas_dobles() {
        assert!(!COLLECT.contains('"') && !SIGN.contains('"'));
    }

    #[test]
    fn separa_el_programa_de_sus_argumentos() {
        let f = |p: &str| p == r"C:\Program Files\Mi App\a.exe" || p == r"C:\Windows\System32\drivers\x.sys";
        assert_eq!(split_command(r#""C:\Program Files\Mi App\a.exe" --oculto"#, &f, ROOT), (r"C:\Program Files\Mi App\a.exe".into(), "--oculto".into()));
        assert_eq!(split_command(r"C:\Program Files\Mi App\a.exe --oculto", &f, ROOT), (r"C:\Program Files\Mi App\a.exe".into(), "--oculto".into()));
        assert_eq!(split_command(r"\SystemRoot\System32\drivers\x.sys", &f, ROOT).0, r"C:\Windows\System32\drivers\x.sys");
        assert_eq!(split_command(r"system32\drivers\x.sys", &f, ROOT).0, r"C:\Windows\system32\drivers\x.sys");
        assert_eq!(split_command("rundll32.exe a.dll,Entrada", &|_| false, ROOT), (r"C:\Windows\System32\rundll32.exe".into(), "a.dll,Entrada".into()));
        assert_eq!(split_command("", &|_| false, ROOT).0, "");
    }

    #[test]
    fn una_firma_valida_no_basta_si_es_reciente_y_arranca_solo_desde_tu_carpeta() {
        let p = program(r"C:\Users\ana\AppData\Local\PdfFacil\pdf.exe", "tarea", "pdf.exe", NOW - 86400);
        assert_eq!(judge(&p, &file("Valid", "Marketing Digital LLC"), NOW, ROOT).0, Level::Revisar);
        assert_eq!(judge(&p, &file("Valid", "Microsoft Corporation"), NOW, ROOT).0, Level::Normal);
        assert_eq!(judge(&p, &file("NotSigned", ""), NOW, ROOT).0, Level::Atencion);
        let old = Program { desde: NOW - 90 * 86400, ..p };
        assert_eq!(judge(&old, &file("Valid", "Marketing Digital LLC"), NOW, ROOT).0, Level::Normal);
        assert_eq!(judge(&old, &file("NotSigned", ""), NOW, ROOT).0, Level::Revisar);
    }

    #[test]
    fn disfraces_y_ordenes_raras_piden_atencion() {
        let ok = file("Valid", "Microsoft Windows");
        let of = |ruta: &str, tipo: &str, orden: &str| judge(&program(ruta, tipo, orden, 0), &ok, NOW, ROOT).0;
        assert_eq!(of(r"C:\Users\ana\svchost.exe", "", ""), Level::Atencion);
        assert_eq!(of(r"C:\Windows\System32\svchost.exe", "", ""), Level::Normal);
        let ps = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
        assert_eq!(of(ps, "tarea", "powershell.exe -w hidden -enc SQBFAFgA"), Level::Atencion);
        assert_eq!(of(ps, "tarea", "powershell.exe -ExecutionPolicy Bypass -File C:\\Windows\\x.ps1"), Level::Normal);
        assert_eq!(of(r"C:\Program Files\nodejs\node.exe", "tarea", r#"node.exe "C:\Users\ana\AppData\Roaming\a b\x.js""#), Level::Revisar);
        assert_eq!(of(r"C:\Windows\System32\cmd.exe", "wmi", "cmd /c x"), Level::Atencion);
        // Un programa de desarrollo sin firma que solo está abierto no es motivo de alarma.
        assert_eq!(judge(&program(r"C:\Users\ana\.cargo\bin\cargo.exe", "", "", NOW), &file("NotSigned", ""), NOW, ROOT).0, Level::Normal);
    }

    #[test]
    fn actualizarse_no_es_ser_otro_pero_cambiar_de_firmante_o_de_arranque_si() {
        let mut p = program(r"C:\Program Files\App\1.2.3\app.exe", "tarea", "", 0);
        (p.firma, p.firmante) = ("Valid".into(), "App SA".into());
        let id = identity(&p);
        let next = Program { ruta: r"C:\Program Files\App\1.10\app.exe".into(), ..p.clone() };
        assert_eq!(identity(&next), id);
        assert_ne!(identity(&Program { firmante: "Otra LLC".into(), ..p.clone() }), id);
        let mut more = p.clone();
        more.arranca.push(Start { tipo: "servicio".into(), nombre: "nuevo".into(), orden: String::new() });
        assert_ne!(identity(&more), id);
    }

    #[test]
    fn la_primera_revision_no_avisa_y_despues_solo_lo_nuevo() {
        let mut m = Memory::default();
        let mut a = program(r"C:\Program Files\A\a.exe", "servicio", "", 0);
        a.id = "a".into();
        let inst = |n: &str| Installed { n: n.into(), e: "E".into(), v: "1.0".into() };
        assert!(news(&[a.clone()], &[inst("Uno 1.0")], &mut m, NOW, ROOT).is_empty());
        let b = Program { id: "b".into(), nombre: "b.exe".into(), ..a.clone() };
        let w = Program { id: "w".into(), ruta: r"C:\Windows\System32\w.exe".into(), windows: true, ..a.clone() };
        let found = news(&[a.clone(), b, w], &[inst("Uno 1.1"), inst("Dos")], &mut m, NOW, ROOT);
        assert_eq!(found.iter().map(|n| n.titulo.as_str()).collect::<Vec<_>>(), ["b.exe ahora arranca solo", "Se instaló Dos"]);
        // Lo que solo se ve como administrador no es nuevo la primera vez que se mira así.
        let hidden = Program { id: "h".into(), solo_admin: true, ..a.clone() };
        assert!(news(&[hidden.clone()], &[], &mut m, NOW, ROOT).is_empty());
        let mut list = vec![a.clone()];
        carry(&mut list, vec![hidden, Program { id: "viejo".into(), ..a.clone() }]);
        assert_eq!(list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["a", "h"]);
        // La firma de wscript no es la del guion que lanza.
        let script = Program { id: "s".into(), nombre: "Ayuda".into(), lanzador: true, firma: "Valid".into(), firmante: "Microsoft Windows".into(), ruta: r"C:\Windows\System32\wscript.exe".into(), ..a.clone() };
        assert!(news(&[script], &[], &mut m, NOW, ROOT)[0].detalle.ends_with("Lo lanza wscript.exe."));
        assert!(news(&[a], &[inst("Dos")], &mut m, NOW, ROOT).is_empty());
    }

    #[test]
    fn las_claves_y_los_caracteres_invisibles_no_se_guardan() {
        assert_eq!(redact("app.exe --token=abc --password hola --puerto 80"), "app.exe --token=••• --password ••• --puerto 80");
        assert_eq!(clean("a\u{202e}b\nc", 10), "abc");
    }

    /// Con el PC de verdad: `cargo test --lib revision_real -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn revision_real() {
        let d = std::env::temp_dir().join("excubia-seguridad-prueba");
        std::fs::create_dir_all(&d).unwrap();
        for _ in 0..2 {
            let t = std::time::Instant::now();
            let n = scan(&d, false).unwrap();
            let v = state(&d);
            println!("{} ms, {} novedades, {} programas, {} ocultos", t.elapsed().as_millis(), n.len(), v["programas"].as_array().unwrap().len(), v["ocultos"]);
        }
        for p in state(&d)["programas"].as_array().unwrap().iter().filter(|p| p["nivel"] != "normal") {
            println!("{} | {} | {} | {} | {}", p["nivel"], p["nombre"], p["firma"], p["ruta"], p["motivos"]);
        }
    }
}
