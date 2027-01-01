//! Si Excubia falla y se cierra, que no desaparezca sin más: lo dice y deja apuntado el motivo.
use std::path::PathBuf;

fn log_file() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("APPDATA")?).join("dev.excubia.app").join("ultimo-fallo.txt"))
}

/// Lo que se apunta: el motivo y dónde, sin nada de las conversaciones.
fn report(reason: &str, place: &str) -> String {
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    format!("{at} Excubia {}\n{reason}\n{place}\n", env!("CARGO_PKG_VERSION"))
}

pub fn watch() {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        before(info);
        let reason = info.payload().downcast_ref::<String>().map(String::as_str).or_else(|| info.payload().downcast_ref::<&str>().copied()).unwrap_or("sin motivo");
        let place = info.location().map(ToString::to_string).unwrap_or_default();
        if let Some(f) = log_file() {
            // En el primer arranque la carpeta aún no existe.
            let _ = f.parent().map(std::fs::create_dir_all);
            let _ = std::fs::write(f, report(reason, &place));
        }
        if !cfg!(test) {
            tell();
        }
    }));
}

#[cfg(windows)]
fn tell() {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(owner: isize, text: *const u16, title: *const u16, kind: u32) -> i32;
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let text = wide("Excubia tuvo un fallo y se va a cerrar. Tus conversaciones están guardadas.\n\nVuelve a abrirla. Si el PC está muy cargado, espera un poco antes.");
    let title = wide("Excubia");
    // Aviso de error, por delante de las demás ventanas.
    unsafe { MessageBoxW(0, text.as_ptr(), title.as_ptr(), 0x10 | 0x1_0000 | 0x4_0000) };
}

#[cfg(not(windows))]
fn tell() {}

#[cfg(test)]
mod tests {
    #[test]
    fn the_report_says_why_and_where() {
        let r = super::report("Failed to setup app", "app.rs:1573:11");
        assert!(r.contains("Failed to setup app") && r.contains("app.rs:1573:11") && r.contains(env!("CARGO_PKG_VERSION")));
    }
}
