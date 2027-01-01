mod agent;
mod notify;
mod claude_auth;
mod crash;
mod engine;
mod elevenlabs;
mod engines;
mod firewall;
mod installs;
mod integration_keys;
mod oauth;
mod screen;
mod security;
mod mic;
mod voice;
mod winvoice;
mod webview_fix;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Excubia sigue en la bandeja al cerrar la ventana: así el móvil puede seguir hablando con Alfred.
fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "abrir", "Abrir Excubia", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "salir", "Salir de Excubia", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut builder = TrayIconBuilder::with_id("excubia")
        .tooltip("Excubia: Alfred sigue atento al móvil")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "abrir" => show_main(app),
            "salir" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Antes de cualquier hilo y de crear la ventana: WebView2 con el registro desfasado.
    webview_fix::apply();
    crash::watch();
    tauri::Builder::default()
        // El primero de todos: una segunda copia debe cerrarse antes de arrancar nada.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(agent::AgentState::default())
        .setup(|app| {
            if let Some(w) = app.get_webview_window("main") {
                mic::grant(&w);
            }
            agent::setup(app.handle())?;
            tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if window.label() == screen::NOTICE {
                    screen::cut(window.app_handle());
                    return;
                }
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            installs::installs_list,
            installs::install_remove,
            agent::agent_send,
            agent::agent_snapshot,
            agent::agent_model,
            agent::agent_mode,
            agent::agent_engine,
            agent::conversation_send,
            agent::attachment_save,
            agent::voice_status,
            agent::voice_prepare,
            agent::voice_speech_status,
            agent::voice_speech_decline,
            agent::voice_speech_install,
            agent::voice_install,
            agent::voice_transcribe,
            agent::voice_cloud,
            agent::voice_live_token,
            agent::voice_speak,
            agent::voice_list,
            agent::voice_choose,
            agent::voice_signin,
            agent::attachment_import,
            agent::conversations_list,
            agent::conversation_history,
            agent::conversation_stop,
            agent::last_folder,
            agent::projects_list,
            agent::project_create,
            agent::project_goal,
            agent::decision_answer,
            agent::decisions_send,
            agent::project_approve_plan,
            agent::costs_summary,
            agent::conversation_archive,
            agent::agent_notify,
            agent::voice_summary,
            agent::engines_status,
            agent::engine_install,
            agent::engine_login,
            agent::engine_logout,
            agent::opencode_switch,
            agent::opencode_key,
            agent::conversation_queue_clear,
            agent::conversation_bring_copy,
            agent::folder_is_git,
            agent::conversation_general,
            agent::conversation_continue_in,
            agent::preview_url,
            agent::profile,
            agent::integrations,
            agent::integration_set,
            agent::integration_key,
            agent::integration_signin,
            agent::agent_judge,
            agent::project_remove,
            agent::set_utc_offset,
            agent::decision_dismiss,
            agent::project_file_read,
            agent::photo_read,
            agent::claude_status,
            agent::claude_connect,
            agent::claude_disconnect,
            agent::claude_login,
            agent::mobile_pair,
            agent::mobile_devices,
            agent::mobile_revoke,
            screen::screen_status,
            screen::screen_set,
            security::security_state,
            security::security_scan,
            security::security_known,
            security::security_seen,
            security::security_watch,
            firewall::firewall_ok,
            firewall::firewall_allow,
            firewall::public_networks,
            firewall::open_network_settings,
            mic::mic_settings
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
