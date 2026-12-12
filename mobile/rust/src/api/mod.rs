//! Lo que la app Flutter llama en Rust: firma del dispositivo, enlace de emparejado, cliente TLS fijado
//! (con el emparejado PAKE) y el lector de eventos. Copiado del Excubia viejo (apk/mobile/rust) sin las
//! partes del equipo, el correo, el catálogo ni la agenda.

pub mod error;
pub mod pake_link;
pub mod pinned;
pub mod signing;
pub mod stream;
mod validate;

#[flutter_rust_bridge::frb(init)]
pub fn init_app() {
    flutter_rust_bridge::setup_default_user_utils();
}

#[flutter_rust_bridge::frb(sync)]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}
