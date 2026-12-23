pub mod commands;
pub mod crypto;
pub mod db;
pub mod export;
pub mod logger;
pub mod menu;
pub mod mqtt;
pub mod paths;
pub mod settings_store;
pub mod state;

use state::{restore_window_state, save_window_state, AppState};
use tauri::{Manager, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = AppState::initialize().expect("Failed to initialize MQTTX application state");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .manage(app_state)
        .setup(|app| {
            let handle = app.handle().clone();
            let state = app.state::<AppState>();
            let lang = state.current_lang.read().clone();

            if let Ok(app_menu) = menu::build_menu(&handle, &lang) {
                let _ = app.set_menu(app_menu);
            }

            if let Some(main_win) = app.get_webview_window("main") {
                restore_window_state(&main_win, &state.store);
                let _ = main_win.show();
            }

            Ok(())
        })
        .on_menu_event(|app, event| {
            menu::handle_menu_event(app, event.id().as_ref());
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                if window.label() == "main" {
                    let state = window.state::<AppState>();
                    save_window_state(window, &state.store);
                    let _ = state.logger.rotate_on_quit();
                    let mqtt = state.mqtt.clone();
                    tauri::async_runtime::block_on(async move {
                        mqtt.shutdown_all().await;
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::db_ready,
            commands::db_call,
            commands::db_rebuild,
            commands::mqtt_connect,
            commands::mqtt_disconnect,
            commands::mqtt_force_close,
            commands::mqtt_publish,
            commands::mqtt_subscribe,
            commands::mqtt_unsubscribe,
            commands::app_get_bootstrap,
            commands::store_get,
            commands::store_set,
            commands::app_broadcast_setting,
            commands::app_get_os_dark,
            commands::app_relaunch,
            commands::app_open_external_url,
            commands::window_open_connection,
            commands::window_get_bounds,
            commands::dialog_open_file,
            commands::dialog_save_file,
            commands::fs_read_text_file,
            commands::fs_read_binary_file,
            commands::fs_write_text_file,
            commands::export_connection_package,
            commands::export_text_data,
            commands::export_stream_data,
            commands::crypto_encrypt_package,
            commands::crypto_decrypt_package,
            commands::log_write,
            commands::log_set_level,
            commands::log_read_tail,
            commands::log_watch_start,
            commands::log_watch_stop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MQTTX Tauri application");
}
