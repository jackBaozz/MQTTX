use crate::crypto;
use crate::export;
use crate::menu::rebuild_menu;
use crate::settings_store::{DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH};
use crate::state::{detect_os_dark, AppState};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;
use uuid::Uuid;

const CALLBACK_TOKEN_KEY: &str = "__mqttx_db_callback__";

fn callback_position(service: &str, method: &str) -> Option<usize> {
    match (service, method) {
        ("connectionService", "import") => Some(1),
        ("connectionTransferService", "importPackage") => Some(2),
        _ => None,
    }
}

fn validate_external_url(raw: &str) -> Result<String, String> {
    let parsed = url::Url::parse(raw).map_err(|err| format!("Invalid URL '{}': {}", raw, err))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        scheme => Err(format!("Blocked unsupported URL scheme '{}'", scheme)),
    }
}

pub fn open_external_url_checked(app: &AppHandle, raw: &str) -> Result<(), String> {
    let valid = validate_external_url(raw)?;
    app.opener()
        .open_url(valid, None::<&str>)
        .map_err(|err| format!("Failed to open external URL: {}", err))
}

fn file_path_to_string(fp: FilePath) -> String {
    match fp.into_path() {
        Ok(p) => p.to_string_lossy().into_owned(),
        Err(err) => err.to_string(),
    }
}

fn apply_dialog_options(
    mut builder: FileDialogBuilder<tauri::Wry>,
    options: &Value,
    parent: Option<&WebviewWindow>,
) -> FileDialogBuilder<tauri::Wry> {
    if let Some(win) = parent {
        builder = builder.set_parent(win);
    }
    if let Some(title) = options.get("title").and_then(Value::as_str) {
        builder = builder.set_title(title);
    }
    if let Some(default_path) = options.get("defaultPath").and_then(Value::as_str) {
        let p = PathBuf::from(default_path);
        if p.is_dir() {
            builder = builder.set_directory(p);
        } else {
            if let Some(parent_dir) = p.parent() {
                if !parent_dir.as_os_str().is_empty() && parent_dir.exists() {
                    builder = builder.set_directory(parent_dir);
                }
            }
            if let Some(file_name) = p.file_name().and_then(|s| s.to_str()) {
                builder = builder.set_file_name(file_name);
            }
        }
    }
    if let Some(filters) = options.get("filters").and_then(Value::as_array) {
        for filter in filters {
            let name = filter.get("name").and_then(Value::as_str).unwrap_or("Files");
            if let Some(exts) = filter.get("extensions").and_then(Value::as_array) {
                let ext_strs: Vec<&str> = exts.iter().filter_map(Value::as_str).collect();
                if !ext_strs.is_empty() {
                    builder = builder.add_filter(name, &ext_strs);
                }
            }
        }
    }
    builder
}

// ---------------------------------------------------------------------------
// Database commands
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "camelCase")]
pub async fn db_ready(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(err) = state.db_error.read().clone() {
        return Err(err);
    }
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn db_call(
    app: AppHandle,
    state: State<'_, AppState>,
    service: String,
    method: String,
    args: Vec<Value>,
) -> Result<Value, String> {
    let cb_pos = callback_position(&service, &method);
    let cb_id = cb_pos
        .and_then(|pos| args.get(pos))
        .and_then(Value::as_object)
        .and_then(|obj| obj.get(CALLBACK_TOKEN_KEY))
        .and_then(Value::as_u64);

    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let on_progress = move |id: u64, progress: f64| {
            let _ = app.emit("db:progress", json!({ "id": id, "progress": progress }));
        };
        let wrapped = move |id: u64, progress: f64| {
            let effective_id = cb_id.unwrap_or(id);
            on_progress(effective_id, progress);
        };
        db.call(&service, &method, args, &wrapped)
    })
    .await
    .map_err(|err| format!("Database task failed: {}", err))?
}

#[tauri::command(rename_all = "camelCase")]
pub async fn db_rebuild(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.rebuild())
        .await
        .map_err(|err| format!("Database rebuild task failed: {}", err))??;
    state.logger.rotate_on_quit().ok();
    app.restart();
}

// ---------------------------------------------------------------------------
// MQTT commands
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "camelCase")]
pub async fn mqtt_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    connection_id: String,
    config: Value,
) -> Result<(), String> {
    state.mqtt.connect(app, connection_id, config).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn mqtt_disconnect(
    state: State<'_, AppState>,
    connection_id: String,
    force: bool,
) -> Result<(), String> {
    state.mqtt.disconnect(&connection_id, force).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn mqtt_force_close(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<(), String> {
    state.mqtt.force_close(&connection_id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn mqtt_publish(
    state: State<'_, AppState>,
    connection_id: String,
    req: Value,
) -> Result<(), String> {
    state.mqtt.publish(&connection_id, req).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn mqtt_subscribe(
    state: State<'_, AppState>,
    connection_id: String,
    subscriptions: Value,
    properties: Option<Value>,
) -> Result<Value, String> {
    state
        .mqtt
        .subscribe(&connection_id, subscriptions, properties)
        .await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn mqtt_unsubscribe(
    state: State<'_, AppState>,
    connection_id: String,
    topics: Vec<String>,
    properties: Option<Value>,
) -> Result<Value, String> {
    state
        .mqtt
        .unsubscribe(&connection_id, topics, properties)
        .await
}

// ---------------------------------------------------------------------------
// App & Store commands
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "camelCase")]
pub async fn app_get_bootstrap(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let main_win = app.get_webview_window("main");
    Ok(state.bootstrap_payload(main_win.as_ref()))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn store_get(state: State<'_, AppState>, key: String) -> Result<Value, String> {
    Ok(state.store.get(&key))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn store_set(
    state: State<'_, AppState>,
    key: String,
    value: Value,
) -> Result<(), String> {
    state.store.set(&key, value)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn app_broadcast_setting(
    app: AppHandle,
    state: State<'_, AppState>,
    setting_type: String,
    value: Value,
    effective: Option<bool>,
) -> Result<(), String> {
    let mut emitted_effective = effective;
    match setting_type.as_str() {
        "lowGraphicsDetected" => {
            let detected = value.as_bool().unwrap_or(false);
            let (mode, _) = state.low_graphics.write().apply_detected(detected);
            emitted_effective = Some(mode);
        }
        "lowGraphics" => {
            let pref = value.as_str().unwrap_or("auto");
            let (mode, _) = state.low_graphics.write().apply_preference(pref);
            emitted_effective = Some(mode);
        }
        "lang" => {
            if let Some(lang) = value.as_str() {
                *state.current_lang.write() = lang.to_string();
                let _ = rebuild_menu(&app, lang);
            }
        }
        "logLevel" => {
            if let Some(level) = value.as_str() {
                let _ = state.logger.set_level(level);
            }
        }
        _ => {}
    }
    state.update_shared_setting(&setting_type, &value);
    app.emit(
        "app:setting",
        json!({
            "settingType": setting_type,
            "value": value,
            "effective": emitted_effective,
        }),
    )
    .map_err(|err| format!("Failed to broadcast setting: {}", err))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn app_get_os_dark(app: AppHandle) -> bool {
    let win = app.get_webview_window("main");
    detect_os_dark(win.as_ref())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn app_relaunch(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.logger.rotate_on_quit().ok();
    app.restart();
}

#[tauri::command(rename_all = "camelCase")]
pub async fn app_open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    open_external_url_checked(&app, &url)
}

// ---------------------------------------------------------------------------
// Window commands
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "camelCase")]
pub async fn window_open_connection(
    app: AppHandle,
    connection_id: String,
) -> Result<(), String> {
    let sanitized: String = connection_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let short_id = &Uuid::new_v4().simple().to_string()[..6];
    let label = format!("conn-{}-{}", sanitized, short_id);

    let (x, y) = app
        .webview_windows()
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .cloned()
        .or_else(|| app.get_webview_window("main"))
        .and_then(|w| {
            let scale = w.scale_factor().unwrap_or(1.0);
            w.outer_position()
                .ok()
                .map(|p| p.to_logical::<f64>(scale))
                .map(|p| (p.x + 30.0, p.y + 30.0))
        })
        .unwrap_or((80.0, 80.0));

    let route_hash = format!("#/new_window/{}", connection_id);
    let init_script = format!(
        "if (!window.location.hash || window.location.hash === '#/') {{ window.location.replace({}); }}",
        serde_json::to_string(&route_hash).map_err(|e| e.to_string())?
    );

    let mut builder = WebviewWindowBuilder::new(&app, label, WebviewUrl::App("index.html".into()))
        .title("MQTTX")
        .inner_size(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT)
        .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
        .position(x, y)
        .initialization_script(&init_script);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    builder
        .build()
        .map_err(|err| format!("Failed to open connection window: {}", err))?;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn window_get_bounds(window: WebviewWindow) -> Result<Value, String> {
    let scale = window.scale_factor().unwrap_or(1.0);
    let pos = window
        .outer_position()
        .map_err(|err| format!("Failed to get window position: {}", err))?
        .to_logical::<f64>(scale);
    let size = window
        .inner_size()
        .map_err(|err| format!("Failed to get window size: {}", err))?
        .to_logical::<f64>(scale);
    Ok(json!({
        "x": pos.x,
        "y": pos.y,
        "width": size.width,
        "height": size.height,
    }))
}

// ---------------------------------------------------------------------------
// Dialog & Filesystem commands
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "camelCase")]
pub async fn dialog_open_file(
    app: AppHandle,
    window: WebviewWindow,
    options: Value,
) -> Result<Value, String> {
    let props = options.get("properties").and_then(Value::as_array);
    let has_prop = |name: &str| {
        props
            .map(|arr| arr.iter().any(|v| v.as_str() == Some(name)))
            .unwrap_or(false)
    };
    let multiple = options
        .get("multiple")
        .and_then(Value::as_bool)
        .unwrap_or_else(|| has_prop("multiSelections"));
    let directory = options
        .get("directory")
        .and_then(Value::as_bool)
        .unwrap_or_else(|| has_prop("openDirectory"));

    let builder = apply_dialog_options(app.dialog().file(), &options, Some(&window));

    let file_paths: Vec<String> = match (directory, multiple) {
        (true, true) => {
            let (tx, rx) = oneshot::channel();
            builder.pick_folders(move |res| {
                let _ = tx.send(res);
            });
            rx.await
                .map_err(|_| "Dialog channel closed".to_string())?
                .unwrap_or_default()
                .into_iter()
                .map(file_path_to_string)
                .collect()
        }
        (true, false) => {
            let (tx, rx) = oneshot::channel();
            builder.pick_folder(move |res| {
                let _ = tx.send(res);
            });
            rx.await
                .map_err(|_| "Dialog channel closed".to_string())?
                .into_iter()
                .map(file_path_to_string)
                .collect()
        }
        (false, true) => {
            let (tx, rx) = oneshot::channel();
            builder.pick_files(move |res| {
                let _ = tx.send(res);
            });
            rx.await
                .map_err(|_| "Dialog channel closed".to_string())?
                .unwrap_or_default()
                .into_iter()
                .map(file_path_to_string)
                .collect()
        }
        (false, false) => {
            let (tx, rx) = oneshot::channel();
            builder.pick_file(move |res| {
                let _ = tx.send(res);
            });
            rx.await
                .map_err(|_| "Dialog channel closed".to_string())?
                .into_iter()
                .map(file_path_to_string)
                .collect()
        }
    };

    Ok(json!({
        "canceled": file_paths.is_empty(),
        "filePaths": file_paths,
    }))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn dialog_save_file(
    app: AppHandle,
    window: WebviewWindow,
    options: Value,
) -> Result<Value, String> {
    let builder = apply_dialog_options(app.dialog().file(), &options, Some(&window));
    let (tx, rx) = oneshot::channel();
    builder.save_file(move |res| {
        let _ = tx.send(res);
    });
    let chosen = rx
        .await
        .map_err(|_| "Dialog channel closed".to_string())?
        .map(file_path_to_string);
    Ok(json!({
        "canceled": chosen.is_none(),
        "filePath": chosen,
    }))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn fs_read_text_file(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        fs::read_to_string(&path).map_err(|err| format!("Failed to read '{}': {}", path, err))
    })
    .await
    .map_err(|err| format!("Read task failed: {}", err))?
}

#[tauri::command(rename_all = "camelCase")]
pub async fn fs_read_binary_file(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let bytes =
            fs::read(&path).map_err(|err| format!("Failed to read binary '{}': {}", path, err))?;
        Ok(BASE64.encode(bytes))
    })
    .await
    .map_err(|err| format!("Read binary task failed: {}", err))?
}

#[tauri::command(rename_all = "camelCase")]
pub async fn fs_write_text_file(path: String, content: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        fs::write(&path, content.as_bytes())
            .map_err(|err| format!("Failed to write '{}': {}", path, err))
    })
    .await
    .map_err(|err| format!("Write task failed: {}", err))?
}

// ---------------------------------------------------------------------------
// Export commands
// ---------------------------------------------------------------------------

async fn pick_save_path(
    app: &AppHandle,
    parent: Option<&WebviewWindow>,
    options: &Value,
) -> Result<Option<PathBuf>, String> {
    let builder = apply_dialog_options(app.dialog().file(), options, parent);
    let (tx, rx) = oneshot::channel();
    builder.save_file(move |res| {
        let _ = tx.send(res);
    });
    let chosen = rx
        .await
        .map_err(|_| "Dialog channel closed".to_string())?;
    Ok(chosen.map(|fp| PathBuf::from(file_path_to_string(fp))))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn export_connection_package(
    app: AppHandle,
    window: WebviewWindow,
    filename: String,
    payload: String,
) -> Result<Value, String> {
    let options = json!({
        "title": "Save file",
        "defaultPath": filename,
        "filters": [
            { "name": "MQTTX Connection Package", "extensions": ["json"] },
            { "name": "All Files", "extensions": ["*"] }
        ]
    });
    let chosen = match pick_save_path(&app, Some(&window), &options).await {
        Ok(Some(path)) => path,
        Ok(None) => return Ok(json!({ "status": "cancelled" })),
        Err(err) => return Ok(json!({ "status": "error", "error": err })),
    };
    let path_str = chosen.to_string_lossy().into_owned();
    match tokio::task::spawn_blocking(move || fs::write(&chosen, payload.as_bytes())).await {
        Ok(Ok(())) => Ok(json!({ "status": "saved", "filePath": path_str })),
        Ok(Err(err)) => Ok(json!({ "status": "error", "error": err.to_string() })),
        Err(err) => Ok(json!({ "status": "error", "error": err.to_string() })),
    }
}

#[tauri::command(rename_all = "camelCase")]
pub async fn export_text_data(
    app: AppHandle,
    window: WebviewWindow,
    filename: String,
    content: String,
    file_type: String,
) -> Result<Value, String> {
    let default_name = if file_type.is_empty() {
        filename
    } else {
        format!("{}.{}", filename, file_type)
    };
    let options = json!({
        "title": "Save file",
        "defaultPath": default_name,
    });
    let chosen = match pick_save_path(&app, Some(&window), &options).await {
        Ok(Some(path)) => path,
        Ok(None) => return Ok(json!({ "status": "cancelled" })),
        Err(err) => {
            let _ = window.emit("export:error", json!({ "error": err }));
            return Ok(json!({ "status": "error", "error": err }));
        }
    };
    let path_str = chosen.to_string_lossy().into_owned();
    match tokio::task::spawn_blocking(move || fs::write(&chosen, content.as_bytes())).await {
        Ok(Ok(())) => {
            let _ = window.emit("export:saved", json!({ "filePath": path_str }));
            Ok(json!({ "status": "saved", "filePath": path_str }))
        }
        Ok(Err(err)) => {
            let msg = err.to_string();
            let _ = window.emit("export:error", json!({ "error": msg }));
            Ok(json!({ "status": "error", "error": msg }))
        }
        Err(err) => {
            let msg = err.to_string();
            let _ = window.emit("export:error", json!({ "error": msg }));
            Ok(json!({ "status": "error", "error": msg }))
        }
    }
}

#[tauri::command(rename_all = "camelCase")]
pub async fn export_stream_data(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    filename: String,
    format: String,
    connection_id: Option<String>,
) -> Result<(), String> {
    let ext = export::export_format_extension(&format)?;
    let options = json!({
        "title": "Export Data",
        "defaultPath": format!("{}.{}", filename, ext),
    });
    let Some(target_path) = pick_save_path(&app, Some(&window), &options).await? else {
        return Ok(());
    };

    let db = state.db.clone();
    let app_for_emit = app.clone();
    let result = tokio::task::spawn_blocking(move || {
        export::write_export_to_path(
            &db,
            &target_path,
            &format,
            connection_id.as_deref(),
            |progress| {
                let _ = app_for_emit.emit("export:progress", json!({ "progress": progress }));
            },
        )
    })
    .await
    .map_err(|err| format!("Export task failed: {}", err))?;

    match result {
        Ok(()) => {
            let _ = window.emit("export:saved", json!({}));
            Ok(())
        }
        Err(err) => {
            let _ = window.emit("export:error", json!({ "error": err }));
            Err(err)
        }
    }
}

// ---------------------------------------------------------------------------
// Crypto commands
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "camelCase")]
pub async fn crypto_encrypt_package(pkg: Value, passphrase: String) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || crypto::encrypt_package(pkg, &passphrase))
        .await
        .map_err(|err| format!("Encrypt task failed: {}", err))?
}

#[tauri::command(rename_all = "camelCase")]
pub async fn crypto_decrypt_package(raw: Value, passphrase: String) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || crypto::decrypt_package(raw, &passphrase))
        .await
        .map_err(|err| format!("Decrypt task failed: {}", err))?
}

// ---------------------------------------------------------------------------
// Log commands
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "camelCase")]
pub async fn log_write(
    state: State<'_, AppState>,
    level: String,
    message: String,
) -> Result<(), String> {
    state.logger.write(&level, &message)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn log_set_level(state: State<'_, AppState>, level: String) -> Result<(), String> {
    state.logger.set_level(&level)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn log_read_tail(
    state: State<'_, AppState>,
    max_bytes: usize,
) -> Result<String, String> {
    state.logger.read_tail(max_bytes)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn log_watch_start(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.logger.start_watching(move |chunk| {
        let _ = app.emit("log:append", json!({ "chunk": chunk }));
    })
}

#[tauri::command(rename_all = "camelCase")]
pub async fn log_watch_stop(state: State<'_, AppState>) -> Result<(), String> {
    state.logger.stop_watching();
    Ok(())
}
