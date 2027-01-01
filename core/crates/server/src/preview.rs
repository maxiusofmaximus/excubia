//! Vista previa: sirve en solo lectura, solo para este PC (127.0.0.1), las carpetas que el escritorio
//! registra, cada una bajo una clave aleatoria: otra web abierta en el navegador u otro programa del PC no
//! puede adivinarla para leer archivos. Lo que guarda claves (.env, .git, llaves) no se sirve nunca.
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use axum::extract::{Path as UrlPath, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use rand_core::{OsRng, RngCore};

type Roots = Arc<Mutex<HashMap<String, PathBuf>>>;

pub struct Preview {
    port: u16,
    roots: Roots,
}

impl Preview {
    /// Arranca el servidor en un puerto libre de 127.0.0.1.
    pub async fn start() -> std::io::Result<Self> {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = listener.local_addr()?.port();
        let roots: Roots = Arc::default();
        let app = Router::new()
            .route("/{token}/", get(index))
            .route("/{token}/{*rest}", get(file))
            .with_state(roots.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Ok(Self { port, roots })
    }

    /// La dirección de `file` dentro de `folder`, o `None` si el archivo no está dentro de la carpeta.
    pub fn url(&self, folder: &Path, file: &Path) -> Option<String> {
        let root = folder.canonicalize().ok()?;
        let target = file.canonicalize().ok()?;
        let rel = target.strip_prefix(&root).ok()?;
        let mut roots = self.roots.lock().unwrap_or_else(PoisonError::into_inner);
        let token = match roots.iter().find(|(_, r)| **r == root) {
            Some((t, _)) => t.clone(),
            None => {
                let mut bytes = [0u8; 16];
                OsRng.fill_bytes(&mut bytes);
                let t = hex::encode(bytes);
                roots.insert(t.clone(), root);
                t
            }
        };
        let rel: Vec<String> = rel.components().map(|c| encode(&c.as_os_str().to_string_lossy())).collect();
        Some(format!("http://127.0.0.1:{}/{token}/{}", self.port, rel.join("/")))
    }
}

/// Un nombre de archivo dentro de una dirección: «100% listo #1.mp4» no se corta ni se confunde.
fn encode(name: &str) -> String {
    name.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

/// Lo que nunca se sirve aunque esté en la carpeta.
fn private(rel: &str) -> bool {
    let lower = rel.replace('\\', "/").to_lowercase();
    lower.split('/').any(|part| part == ".git" || part == ".env" || part.starts_with(".env.") || part == ".ssh" || part == ".insforge" || part == "node_modules")
        || [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".kdbx"].iter().any(|ext| lower.ends_with(ext))
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("json" | "webmanifest") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("mp4" | "m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        Some("m4a") => "audio/mp4",
        Some("pdf") => "application/pdf",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

async fn index(State(roots): State<Roots>, UrlPath(token): UrlPath<String>) -> Response {
    serve(&roots, &token, "index.html", None)
}

async fn file(State(roots): State<Roots>, UrlPath((token, rest)): UrlPath<(String, String)>, headers: HeaderMap) -> Response {
    serve(&roots, &token, &rest, headers.get(header::RANGE).and_then(|r| r.to_str().ok()))
}

/// Lo más que se da de una vez cuando piden «desde aquí»: un video grande no se carga entero en memoria.
const PIECE: u64 = 4 * 1024 * 1024;

/// «bytes=100-199», «bytes=100-» o «bytes=-50» → primer y último byte. `None`: no se entiende o no existe.
fn range(spec: &str, size: u64) -> Option<(u64, u64)> {
    let (from, to) = spec.trim().strip_prefix("bytes=")?.split_once('-')?;
    let last = size.checked_sub(1)?;
    let (from, to) = match (from, to) {
        ("", n) => (size.saturating_sub(n.parse::<u64>().ok().filter(|n| *n > 0)?), last),
        (f, "") => (f.parse().ok()?, last),
        (f, t) => (f.parse().ok()?, t.parse::<u64>().ok()?.min(last)),
    };
    (from <= to).then(|| (from, to.min(from.saturating_add(PIECE - 1))))
}

/// Un trozo del archivo: así un video se puede adelantar.
fn piece(path: &Path, spec: &str) -> std::io::Result<Response> {
    let mut f = std::fs::File::open(path)?;
    let size = f.metadata()?.len();
    let Some((from, to)) = range(spec, size) else {
        return Ok((StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{size}"))]).into_response());
    };
    f.seek(SeekFrom::Start(from))?;
    let mut bytes = Vec::new();
    f.take(to - from + 1).read_to_end(&mut bytes)?;
    let head = [(header::CONTENT_TYPE, content_type(path).to_owned()), (header::CACHE_CONTROL, "no-store".to_owned()), (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_owned()), (header::ACCEPT_RANGES, "bytes".to_owned()), (header::CONTENT_RANGE, format!("bytes {from}-{to}/{size}"))];
    Ok((StatusCode::PARTIAL_CONTENT, head, bytes).into_response())
}

fn serve(roots: &Roots, token: &str, rel: &str, part: Option<&str>) -> Response {
    let Some(root) = roots.lock().unwrap_or_else(PoisonError::into_inner).get(token).cloned() else { return StatusCode::NOT_FOUND.into_response() };
    if private(rel) {
        return StatusCode::NOT_FOUND.into_response();
    }
    // Siempre dentro de la carpeta: «..» o enlaces que salen se quedan en 404.
    let Ok(mut path) = root.join(rel).canonicalize() else { return StatusCode::NOT_FOUND.into_response() };
    if !path.starts_with(&root) {
        return StatusCode::NOT_FOUND.into_response();
    }
    if path.is_dir() {
        path = path.join("index.html");
    }
    if let Some(part) = part {
        return piece(&path, part).unwrap_or_else(|_| StatusCode::NOT_FOUND.into_response());
    }
    match std::fs::read(&path) {
        Ok(bytes) => ([(header::CONTENT_TYPE, content_type(&path)), (header::CACHE_CONTROL, "no-store"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff"), (header::ACCEPT_RANGES, "bytes")], bytes).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_video_can_be_asked_for_in_pieces() {
        assert_eq!(range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(range("bytes=90-500", 100), Some((90, 99)));
        assert_eq!(range("bytes=-5", 100), Some((95, 99)));
        assert_eq!(range("bytes=0-", PIECE * 3), Some((0, PIECE - 1)));
        for bad in ["bytes=100-", "bytes=9-3", "bytes=-0", "bytes=a-b", "bytes=0-1,5-6", "x"] {
            assert_eq!(range(bad, 100), None, "{bad}");
        }
        assert_eq!(range("bytes=0-", 0), None);
        assert_eq!(encode("100% listo #1.mp4"), "100%25%20listo%20%231.mp4");
    }

    #[tokio::test]
    async fn serves_the_folder_read_only_and_nothing_else() {
        let dir = std::env::temp_dir().join(format!("excubia-preview-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("css")).unwrap();
        std::fs::write(dir.join("index.html"), "<h1>Hola</h1>").unwrap();
        std::fs::write(dir.join("css").join("a.css"), "h1{}").unwrap();
        std::fs::write(dir.join(".env"), "CLAVE=secreta").unwrap();
        std::fs::write(dir.with_file_name("fuera.txt"), "no").unwrap();
        let p = Preview::start().await.unwrap();
        assert!(p.url(&dir, &std::env::temp_dir().join("fuera.txt")).is_none(), "solo archivos de la carpeta");
        let url = p.url(&dir, &dir.join("index.html")).unwrap();
        assert!(url.starts_with("http://127.0.0.1:") && url.ends_with("/index.html"));
        let base = url.trim_end_matches("index.html").to_owned();
        let get = |u: String| async move {
            let addr = u.trim_start_matches("http://").split('/').next().unwrap().to_owned();
            let path = &u[u.find(&addr).unwrap() + addr.len()..];
            let mut s = tokio::net::TcpStream::connect(&addr).await.unwrap();
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            s.write_all(format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).await.unwrap();
            out
        };
        let page = get(url.clone()).await;
        assert!(page.starts_with("HTTP/1.1 200") && page.contains("text/html") && page.ends_with("<h1>Hola</h1>"));
        assert!(get(format!("{base}css/a.css")).await.contains("text/css"));
        let part = piece(&dir.join("index.html"), "bytes=4-7").unwrap();
        assert_eq!((part.status(), part.headers()[header::CONTENT_RANGE].to_str().unwrap()), (StatusCode::PARTIAL_CONTENT, "bytes 4-7/13"));
        assert_eq!(piece(&dir.join("index.html"), "bytes=99-").unwrap().status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(&axum::body::to_bytes(part.into_body(), 99).await.unwrap()[..], b"Hola");
        std::fs::write(dir.join("100% listo #1.html"), "raro").unwrap();
        assert!(get(p.url(&dir, &dir.join("100% listo #1.html")).unwrap()).await.ends_with("raro"));
        assert!(get(format!("{base}.env")).await.starts_with("HTTP/1.1 404"), "las claves no se sirven");
        assert!(get(format!("{base}..%2Ffuera.txt")).await.starts_with("HTTP/1.1 404"), "no se sale de la carpeta");
        assert!(get(base.replace(&base.split('/').nth(3).unwrap().to_owned(), "otraclave")).await.starts_with("HTTP/1.1 404"));
    }
}
