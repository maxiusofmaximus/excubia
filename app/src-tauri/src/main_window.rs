//! La ventana principal. En un PC lento (primer arranque, disco ocupado) Windows agota su propio
//! tiempo de espera al crear la parte web (0x800705B4); eso no es un fallo de Excubia: se reintenta y,
//! si sigue igual, se explica y decide la persona.
use tauri::{App, WebviewWindow, WebviewWindowBuilder};

/// Windows espera unos dos minutos y medio en cada intento.
const TRIES: u32 = 2;
const TIMEOUT: &str = "0x800705B4";
const BUSY: &str = "Tu PC está muy ocupado ahora mismo (por ejemplo, con un análisis del antivirus) y Excubia todavía no puede abrirse. Tus conversaciones están guardadas.\n\nEspera un momento y pulsa «Reintentar».";

fn retry<T, E>(tries: u32, mut f: impl FnMut() -> Result<T, E>) -> Result<T, E> {
    for _ in 1..tries {
        if let Ok(done) = f() {
            return Ok(done);
        }
        std::thread::sleep(std::time::Duration::from_millis(if cfg!(test) { 0 } else { 1000 }));
    }
    f()
}

fn busy(error: &str) -> bool {
    error.contains(TIMEOUT)
}

pub fn open(app: &App) -> Result<WebviewWindow, Box<dyn std::error::Error>> {
    let config = app.config().app.windows.first().ok_or("falta la ventana principal en la configuración")?;
    // El título dice que está abriendo: hasta que carga, la ventana sale en blanco.
    let window = loop {
        match retry(TRIES, || WebviewWindowBuilder::from_config(app.handle(), config)?.title("Excubia (abriéndose…)").build()) {
            Ok(w) => break w,
            Err(e) if busy(&e.to_string()) => {
                // Aún no hay nada en marcha: cerrar aquí no deja trabajo a medias.
                if !crate::crash::message(BUSY, crate::crash::RETRY) {
                    std::process::exit(0);
                }
            }
            Err(e) => return Err(e.into()),
        }
    };
    let _ = window.set_title(&config.title);
    Ok(window)
}

#[cfg(test)]
mod tests {
    use super::{busy, retry};

    #[test]
    fn only_the_windows_timeout_means_a_busy_pc() {
        assert!(busy("failed to create webview: WebView2 error: WindowsError(Error { code: HRESULT(0x800705B4) })"));
        assert!(!busy("WebView2 error: WindowsError(Error { code: HRESULT(0x80070002) })"));
    }

    #[test]
    fn a_slow_pc_gets_more_than_one_chance() {
        let mut n = 0;
        let r: Result<u32, &str> = retry(5, || {
            n += 1;
            if n < 3 { Err("tiempo agotado") } else { Ok(n) }
        });
        assert_eq!(r, Ok(3));
    }

    #[test]
    fn it_gives_up_with_the_reason() {
        let mut n = 0;
        let r: Result<(), &str> = retry(5, || {
            n += 1;
            Err("tiempo agotado")
        });
        assert_eq!((r, n), (Err("tiempo agotado"), 5));
    }

    #[test]
    fn tauri_does_not_open_it_on_its_own() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["app"]["windows"][0]["create"], false);
    }
}
