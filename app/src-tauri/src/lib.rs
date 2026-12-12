mod agent;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(agent::AgentState::default())
        .setup(|app| {
            agent::setup(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            agent::agent_send,
            agent::agent_snapshot,
            agent::mobile_pair,
            agent::mobile_devices,
            agent::mobile_revoke
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
