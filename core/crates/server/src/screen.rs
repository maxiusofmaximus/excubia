//! La pantalla del PC en el móvil: solo ver. Apagado de fábrica; lo enciende la persona en el PC. Mientras
//! alguien mira hay un aviso en el PC: si el aviso no se puede mostrar, no se envía ni una imagen. Nada se guarda.
//!
//! Cada mensaje va numerado y el móvil confirma los que ya pintó. Con más de `WINDOW` sin confirmar se espera: así
//! una red lenta baja las imágenes por segundo en vez de acumular retraso, y un móvil que desaparece deja de mirar.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::mpsc;

/// Mensajes enviados y aún sin confirmar.
const WINDOW: u64 = 3;
/// Entre una imagen y la siguiente (unas 10 por segundo).
const PACE: Duration = Duration::from_millis(100);
/// Sin confirmar nada en este tiempo, el móvil ya no está.
const GONE: Duration = Duration::from_secs(8);
/// Con la pantalla quieta se manda un pulso, para saber que el móvil sigue ahí.
const PULSE: Duration = Duration::from_secs(2);
const MIN_WIDTH: u32 = 320;
const MAX_WIDTH: u32 = 3840;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Monitor {
    pub id: u32,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

/// Una imagen JPEG y la huella de sus píxeles, para no mandar dos veces la misma.
pub struct Shot {
    pub key: u64,
    pub jpeg: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ShotError {
    /// Pantalla bloqueada o un aviso de administrador: Windows no deja verla.
    Locked,
    Failed(String),
}

/// Lo que pone la app de escritorio. Se llama siempre fuera del bucle de tokio.
pub trait ScreenSource: Send + Sync + 'static {
    fn monitors(&self) -> Vec<Monitor>;
    /// `None` si no cambió nada desde `last`.
    fn shot(&self, monitor: u32, max_width: u32, last: Option<u64>) -> Result<Option<Shot>, ShotError>;
    /// Enseña el aviso con quién mira. `false` si no se pudo: entonces no se comparte.
    fn show_notice(&self, who: &str) -> bool;
    fn hide_notice(&self);
}

struct Viewer {
    id: u64,
    token: String,
    who: String,
    acked: u64,
    heard: Instant,
}

#[derive(Default)]
struct Inner {
    on: bool,
    viewer: Option<Viewer>,
    next: u64,
}

#[derive(Default)]
pub struct Screen {
    source: OnceLock<Arc<dyn ScreenSource>>,
    /// «si» cuando la persona lo encendió.
    file: OnceLock<PathBuf>,
    inner: Mutex<Inner>,
    /// Abrir y cerrar van de uno en uno: si no, el que sale podría quitar el aviso del que entra.
    gate: Mutex<()>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum OpenError {
    Off,
    NoNotice,
}

impl Screen {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn turn(&self) -> MutexGuard<'_, ()> {
        self.gate.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn install(&self, source: Arc<dyn ScreenSource>, file: PathBuf) {
        let on = std::fs::read_to_string(&file).is_ok_and(|t| t.trim() == "si");
        let _ = self.source.set(source);
        let _ = self.file.set(file);
        self.lock().on = on;
    }

    pub fn is_on(&self) -> bool {
        self.source.get().is_some() && self.lock().on
    }

    /// Quién está mirando ahora.
    pub fn watcher(&self) -> Option<String> {
        self.lock().viewer.as_ref().map(|v| v.who.clone())
    }

    /// Encender o apagar. Apagar corta a quien esté mirando en ese momento.
    pub fn set_on(&self, on: bool) -> Result<(), String> {
        if !on {
            // Primero se corta, sin esperar turno: aunque luego falle guardar, ya nadie ve nada.
            self.lock().on = false;
            let _turn = self.turn();
            let watched = {
                let mut s = self.lock();
                s.on = false;
                s.viewer.take().is_some()
            };
            if let (true, Some(source)) = (watched, self.source.get()) {
                source.hide_notice();
            }
        }
        if let Some(f) = self.file.get() {
            std::fs::write(f, if on { "si" } else { "no" }).map_err(|e| format!("no se pudo guardar: {e}"))?;
        }
        self.lock().on = on;
        Ok(())
    }

    pub fn monitors(&self) -> Vec<Monitor> {
        self.source.get().filter(|_| self.is_on()).map(|s| s.monitors()).unwrap_or_default()
    }

    /// El móvil ya pintó hasta el mensaje `n`.
    pub fn ack(&self, token: &str, n: u64) -> bool {
        let mut s = self.lock();
        let Some(v) = s.viewer.as_mut().filter(|v| v.token == token) else { return false };
        v.acked = v.acked.max(n);
        v.heard = Instant::now();
        true
    }

    /// Empieza a mirar. Solo mira uno a la vez: el último que entra sustituye al anterior.
    fn open(&self, who: &str) -> Result<(u64, String), OpenError> {
        let _turn = self.turn();
        let source = self.source.get().ok_or(OpenError::Off)?;
        if !self.is_on() {
            return Err(OpenError::Off);
        }
        if !source.show_notice(who) {
            self.lock().viewer = None;
            source.hide_notice();
            return Err(OpenError::NoNotice);
        }
        let mut bytes = [0u8; 16];
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut bytes);
        let token = URL_SAFE_NO_PAD.encode(bytes);
        let mut s = self.lock();
        if !s.on {
            drop(s);
            source.hide_notice();
            return Err(OpenError::Off);
        }
        s.next += 1;
        let id = s.next;
        s.viewer = Some(Viewer { id, token: token.clone(), who: who.to_owned(), acked: 0, heard: Instant::now() });
        Ok((id, token))
    }

    fn close(&self, id: u64) {
        let _turn = self.turn();
        let mut s = self.lock();
        if s.viewer.as_ref().is_some_and(|v| v.id == id) {
            s.viewer = None;
            drop(s);
            if let Some(source) = self.source.get() {
                source.hide_notice();
            }
        }
    }

    /// Lo confirmado y hace cuánto se oyó al móvil; `None` si ya no le toca mirar.
    fn progress(&self, id: u64) -> Option<(u64, Duration)> {
        let s = self.lock();
        s.viewer.as_ref().filter(|v| v.id == id && s.on).map(|v| (v.acked, v.heard.elapsed()))
    }
}

/// Cierra la sesión pase lo que pase con la tarea (también si se cancela).
struct Session {
    screen: Arc<Screen>,
    id: u64,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.screen.close(self.id);
    }
}

/// Empieza a enviar la pantalla. `trusted` dice si el móvil sigue emparejado.
pub async fn watch(
    screen: Arc<Screen>,
    who: String,
    monitor: u32,
    width: u32,
    trusted: impl Fn() -> bool + Send + 'static,
) -> Result<mpsc::Receiver<Value>, OpenError> {
    let opening = screen.clone();
    let (id, token) = tokio::task::spawn_blocking(move || opening.open(&who)).await.unwrap_or(Err(OpenError::NoNotice))?;
    let session = Session { screen, id };
    let (tx, rx) = mpsc::channel(1);
    let width = width.clamp(MIN_WIDTH, MAX_WIDTH);
    tokio::spawn(async move {
        let end = run(&session, &tx, &token, monitor, width, trusted).await;
        if let Some(why) = end {
            let _ = tokio::time::timeout(GONE, tx.send(json!({ "end": why }))).await;
        }
    });
    Ok(rx)
}

/// Devuelve por qué se cortó, o `None` si el móvil ya no escucha.
async fn run(session: &Session, tx: &mpsc::Sender<Value>, token: &str, monitor: u32, width: u32, trusted: impl Fn() -> bool) -> Option<&'static str> {
    let source = session.screen.source.get().cloned()?;
    let (mut sent, mut last, mut locked) = (0u64, None, false);
    let mut spoke: Option<Instant> = None;
    loop {
        let started = Instant::now();
        let Some((acked, silent)) = session.screen.progress(session.id) else { return Some("cortado") };
        if !trusted() {
            return Some("cortado");
        }
        if sent.saturating_sub(acked) >= WINDOW {
            if silent > GONE {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
            continue;
        }
        let eye = source.clone();
        let shot = tokio::task::spawn_blocking(move || eye.shot(monitor, width, last)).await.unwrap_or_else(|_| Err(ShotError::Failed("la captura falló".into())));
        let quiet = spoke.is_none_or(|t| t.elapsed() >= PULSE);
        let message = match shot {
            Ok(Some(s)) => {
                last = Some(s.key);
                locked = false;
                Some(json!({ "img": STANDARD.encode(&s.jpeg) }))
            }
            Ok(None) if locked => {
                locked = false;
                Some(json!({ "locked": false }))
            }
            Ok(None) => quiet.then(|| json!({})),
            Err(ShotError::Locked) => {
                let news = !locked;
                locked = true;
                (news || quiet).then(|| json!({ "locked": true }))
            }
            Err(ShotError::Failed(e)) => quiet.then(|| json!({ "error": e })),
        };
        if let Some(mut m) = message {
            // Pudo cortarse mientras se capturaba: esa imagen ya no sale.
            if session.screen.progress(session.id).is_none() {
                return Some("cortado");
            }
            sent += 1;
            m["n"] = json!(sent);
            m["token"] = json!(token);
            match tokio::time::timeout(GONE, tx.send(m)).await {
                Ok(Ok(())) => spoke = Some(Instant::now()),
                _ => return None,
            }
        } else if tx.is_closed() {
            return None;
        }
        tokio::time::sleep(PACE.saturating_sub(started.elapsed())).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

    #[derive(Default)]
    struct Fake {
        shots: AtomicU64,
        still: AtomicBool,
        locked: AtomicBool,
        no_notice: AtomicBool,
        notice: AtomicBool,
    }

    impl ScreenSource for Fake {
        fn monitors(&self) -> Vec<Monitor> {
            vec![Monitor { id: 1, name: "Principal".into(), width: 1920, height: 1080, primary: true }]
        }
        fn shot(&self, _: u32, _: u32, last: Option<u64>) -> Result<Option<Shot>, ShotError> {
            if self.locked.load(Ordering::SeqCst) {
                return Err(ShotError::Locked);
            }
            if last.is_some() && self.still.load(Ordering::SeqCst) {
                return Ok(None);
            }
            let key = self.shots.fetch_add(1, Ordering::SeqCst);
            Ok(Some(Shot { key, jpeg: vec![0xFF, 0xD8, 0xFF] }))
        }
        fn show_notice(&self, _: &str) -> bool {
            let ok = !self.no_notice.load(Ordering::SeqCst);
            self.notice.store(ok, Ordering::SeqCst);
            ok
        }
        fn hide_notice(&self) {
            self.notice.store(false, Ordering::SeqCst);
        }
    }

    fn setup(name: &str) -> (Arc<Screen>, Arc<Fake>, PathBuf) {
        let file = std::env::temp_dir().join(format!("excubia-pantalla-{name}-{}.txt", std::process::id()));
        let _ = std::fs::write(&file, "");
        let (screen, fake) = (Arc::new(Screen::default()), Arc::new(Fake::default()));
        screen.install(fake.clone(), file.clone());
        (screen, fake, file)
    }

    async fn next(rx: &mut mpsc::Receiver<Value>) -> Option<Value> {
        tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("a tiempo")
    }

    #[tokio::test]
    async fn apagada_de_fabrica_y_sin_aviso_no_se_ve_nada() {
        let (screen, fake, file) = setup("fabrica");
        assert!(!screen.is_on() && screen.monitors().is_empty());
        assert_eq!(watch(screen.clone(), "Pixel".into(), 1, 1280, || true).await.err(), Some(OpenError::Off));
        screen.set_on(true).unwrap();
        fake.no_notice.store(true, Ordering::SeqCst);
        assert_eq!(watch(screen.clone(), "Pixel".into(), 1, 1280, || true).await.err(), Some(OpenError::NoNotice));
        assert_eq!((fake.shots.load(Ordering::SeqCst), screen.watcher()), (0, None));
        // Se recuerda al volver a abrir la app.
        let again = Screen::default();
        again.install(fake, file);
        assert!(again.is_on());
    }

    #[tokio::test]
    async fn sin_confirmar_no_se_acumula_y_al_confirmar_sigue() {
        let (screen, fake, _) = setup("ritmo");
        screen.set_on(true).unwrap();
        let mut rx = watch(screen.clone(), "Pixel".into(), 1, 1280, || true).await.unwrap();
        let mut m = Value::Null;
        for _ in 0..WINDOW {
            m = next(&mut rx).await.unwrap();
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(rx.try_recv().is_err() && fake.shots.load(Ordering::SeqCst) == WINDOW);
        assert!(!screen.ack("otro", 99));
        assert!(screen.ack(m["token"].as_str().unwrap(), m["n"].as_u64().unwrap()));
        assert_eq!(next(&mut rx).await.unwrap()["n"], json!(WINDOW + 1));
    }

    #[tokio::test]
    async fn cortar_desde_el_pc_acaba_con_la_imagen_y_con_el_aviso() {
        let (screen, fake, _) = setup("cortar");
        screen.set_on(true).unwrap();
        let mut rx = watch(screen.clone(), "Pixel".into(), 1, 1280, || true).await.unwrap();
        assert!(next(&mut rx).await.unwrap()["img"].is_string());
        assert!(fake.notice.load(Ordering::SeqCst) && screen.watcher().as_deref() == Some("Pixel"));
        screen.set_on(false).unwrap();
        assert!(!fake.notice.load(Ordering::SeqCst));
        let mut last = Value::Null;
        while let Some(m) = next(&mut rx).await {
            last = m;
        }
        assert_eq!(last, json!({ "end": "cortado" }));
        assert!(!screen.is_on() && screen.watcher().is_none());
    }

    #[tokio::test]
    async fn si_el_movil_se_va_o_deja_de_estar_emparejado_se_quita_el_aviso() {
        let (screen, fake, _) = setup("irse");
        screen.set_on(true).unwrap();
        let mut rx = watch(screen.clone(), "Pixel".into(), 1, 1280, || true).await.unwrap();
        next(&mut rx).await;
        drop(rx);
        tokio::time::sleep(Duration::from_millis(600)).await;
        assert!(screen.watcher().is_none() && !fake.notice.load(Ordering::SeqCst));

        let mut rx = watch(screen.clone(), "Pixel".into(), 1, 1280, || false).await.unwrap();
        assert_eq!(next(&mut rx).await, Some(json!({ "end": "cortado" })));
        assert_eq!(next(&mut rx).await, None);
        assert!(screen.watcher().is_none());
    }

    #[tokio::test]
    async fn quien_entra_sustituye_al_anterior_sin_perder_el_aviso() {
        let (screen, fake, _) = setup("sustituye");
        screen.set_on(true).unwrap();
        let mut first = watch(screen.clone(), "Pixel".into(), 1, 1280, || true).await.unwrap();
        next(&mut first).await;
        let mut second = watch(screen.clone(), "Tablet".into(), 1, 1280, || true).await.unwrap();
        while next(&mut first).await.is_some() {}
        assert!(next(&mut second).await.is_some());
        assert!(fake.notice.load(Ordering::SeqCst) && screen.watcher().as_deref() == Some("Tablet"));
    }

    #[tokio::test]
    async fn con_la_pantalla_bloqueada_se_dice() {
        let (screen, fake, _) = setup("bloqueada");
        screen.set_on(true).unwrap();
        fake.still.store(true, Ordering::SeqCst);
        let mut rx = watch(screen.clone(), "Pixel".into(), 1, 1280, || true).await.unwrap();
        assert!(next(&mut rx).await.unwrap()["img"].is_string());
        fake.locked.store(true, Ordering::SeqCst);
        assert_eq!(next(&mut rx).await.unwrap()["locked"], json!(true));
        fake.locked.store(false, Ordering::SeqCst);
        assert_eq!(next(&mut rx).await.unwrap()["locked"], json!(false));
    }
}
