//! Micrófono sin el cuadro de WebView2 («http://tauri.localhost quiere usar los micrófonos»).
//!
//! El usuario ya pidió dictar al pulsar el micrófono de Excubia; preguntarle otra vez con un
//! nombre técnico que no reconoce asusta. Concedemos solo el micrófono y solo a la página
//! propia de Excubia; cualquier otro permiso u origen sigue el camino normal de WebView2.

/// ¿Es la página de Excubia? (instalada: tauri.localhost; en desarrollo: el servidor de Vite)
pub fn own_origin(uri: &str) -> bool {
    let rest = uri
        .strip_prefix("http://")
        .or_else(|| uri.strip_prefix("https://"))
        .or_else(|| uri.strip_prefix("tauri://"));
    let Some(rest) = rest else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    host == "tauri.localhost" || (cfg!(debug_assertions) && host == "localhost:1420")
}

#[cfg(windows)]
pub fn grant(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
        COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{PermissionRequestedEventHandler, take_pwstr};
    use windows::core::PWSTR;

    let _ = window.with_webview(|webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE && own_origin(&take_pwstr(uri)) {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

#[cfg(not(windows))]
pub fn grant(_window: &tauri::WebviewWindow) {}

/// Abre «Privacidad › Micrófono» de Windows, para que el usuario no tenga que buscarlo.
#[tauri::command(async)]
pub fn mic_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .arg("ms-settings:privacy-microphone")
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    Err("solo en Windows".into())
}

#[cfg(test)]
mod tests {
    use super::own_origin;

    #[test]
    fn solo_la_pagina_de_excubia() {
        assert!(own_origin("http://tauri.localhost/"));
        assert!(own_origin("https://tauri.localhost/index.html"));
        assert!(!own_origin("http://tauri.localhost.evil.com/"));
        assert!(!own_origin("https://example.com/tauri.localhost"));
        assert!(!own_origin("file:///C:/x.html"));
    }
}
