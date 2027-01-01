//! La ventana principal. En un PC lento (primer arranque, disco ocupado) Windows agota su propio
//! tiempo de espera al crear la parte web (0x800705B4); eso no es un fallo de Excubia: se reintenta.
use tauri::{App, WebviewWindow, WebviewWindowBuilder};

const TRIES: u32 = 5;

fn retry<T, E>(tries: u32, mut f: impl FnMut() -> Result<T, E>) -> Result<T, E> {
    for _ in 1..tries {
        if let Ok(done) = f() {
            return Ok(done);
        }
        std::thread::sleep(std::time::Duration::from_millis(if cfg!(test) { 0 } else { 1000 }));
    }
    f()
}

pub fn open(app: &App) -> Result<WebviewWindow, Box<dyn std::error::Error>> {
    let config = app.config().app.windows.first().ok_or("falta la ventana principal en la configuración")?;
    // El título dice que está abriendo: hasta que carga, la ventana sale en blanco.
    let window = retry(TRIES, || WebviewWindowBuilder::from_config(app.handle(), config)?.title("Excubia (abriéndose…)").build())?;
    let _ = window.set_title(&config.title);
    Ok(window)
}

#[cfg(test)]
mod tests {
    use super::retry;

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
