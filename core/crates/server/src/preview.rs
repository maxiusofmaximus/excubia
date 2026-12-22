//! Vista previa: sirve en solo lectura, solo para este PC (127.0.0.1), las carpetas que el escritorio
//! registra, cada una bajo una clave aleatoria: otra web abierta en el navegador u otro programa del PC no
//! puede adivinarla para leer archivos. Lo que guarda claves (.env, .git, llaves) no se sirve nunca.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use axum::extract::{Path as UrlPath, State};
use axum::http::{header, StatusCode};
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
        let rel: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
        Some(format!("http://127.0.0.1:{}/{token}/{}", self.port, rel.join("/")))
    }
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
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

async fn index(State(roots): State<Roots>, UrlPath(token): UrlPath<String>) -> Response {
    serve(&roots, &token, "index.html")
}

async fn file(State(roots): State<Roots>, UrlPath((token, rest)): UrlPath<(String, String)>) -> Response {
    serve(&roots, &token, &rest)
}

fn serve(roots: &Roots, token: &str, rel: &str) -> Response {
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
    match std::fs::read(&path) {
        Ok(bytes) => ([(header::CONTENT_TYPE, content_type(&path)), (header::CACHE_CONTROL, "no-store"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")], bytes).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!(get(format!("{base}.env")).await.starts_with("HTTP/1.1 404"), "las claves no se sirven");
        assert!(get(format!("{base}..%2Ffuera.txt")).await.starts_with("HTTP/1.1 404"), "no se sale de la carpeta");
        assert!(get(base.replace(&base.split('/').nth(3).unwrap().to_owned(), "otraclave")).await.starts_with("HTTP/1.1 404"));
    }
}
