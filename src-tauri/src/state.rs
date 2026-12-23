use crate::db::Database;
use crate::logger::Logger;
use crate::mqtt::MqttManager;
use crate::paths;
use crate::settings_store::{clamp_bounds, SettingsStore, WindowBounds, WindowState};
use parking_lot::RwLock;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{LogicalPosition, LogicalSize, Position, Size, Theme, WebviewWindow, Window};

#[derive(Debug, Clone)]
pub struct LowGraphicsState {
    pub mode: bool,
    pub detected: bool,
    pub preference: String,
    pub override_value: Option<bool>,
    pub hw_accel_enabled: bool,
}

impl LowGraphicsState {
    pub fn from_store(store: &SettingsStore) -> Self {
        let hw_accel_enabled = match store.get("settings.enableHardwareAcceleration") {
            Value::Bool(b) => b,
            _ => true,
        };
        let preference = match store.get("settings.lowGraphicsPreference") {
            Value::String(s) if s == "on" || s == "off" => s,
            _ => "auto".to_string(),
        };
        let override_value = read_low_graphics_override();
        let detected = !hw_accel_enabled;
        let mode = resolve_low_graphics(override_value, &preference, detected);
        Self {
            mode,
            detected,
            preference,
            override_value,
            hw_accel_enabled,
        }
    }

    pub fn apply_detected(&mut self, detected: bool) -> (bool, bool) {
        let effective_detected = !self.hw_accel_enabled || detected;
        self.detected = effective_detected;
        self.mode = resolve_low_graphics(self.override_value, &self.preference, effective_detected);
        (self.mode, self.detected)
    }

    pub fn apply_preference(&mut self, preference: &str) -> (bool, bool) {
        self.preference = match preference {
            "on" => "on".to_string(),
            "off" => "off".to_string(),
            _ => "auto".to_string(),
        };
        self.mode = resolve_low_graphics(self.override_value, &self.preference, self.detected);
        (self.mode, self.detected)
    }
}

fn read_low_graphics_override() -> Option<bool> {
    if std::env::var("MQTTX_DISABLE_GPU").ok().as_deref() == Some("1") {
        return Some(true);
    }
    if std::env::args().any(|a| a == "--low-graphics")
        || std::env::var("MQTTX_LOW_GRAPHICS").ok().as_deref() == Some("1")
    {
        return Some(true);
    }
    if std::env::args().any(|a| a == "--no-low-graphics")
        || std::env::var("MQTTX_LOW_GRAPHICS").ok().as_deref() == Some("0")
    {
        return Some(false);
    }
    None
}

fn resolve_low_graphics(override_value: Option<bool>, preference: &str, detected: bool) -> bool {
    if let Some(forced) = override_value {
        return forced;
    }
    match preference {
        "on" => true,
        "off" => false,
        _ => detected,
    }
}

pub struct AppState {
    pub db: Arc<Database>,
    pub db_error: RwLock<Option<String>>,
    pub mqtt: Arc<MqttManager>,
    pub store: Arc<SettingsStore>,
    pub logger: Arc<Logger>,
    pub low_graphics: RwLock<LowGraphicsState>,
    pub shared_data: RwLock<Value>,
    pub current_lang: RwLock<String>,
}

impl AppState {
    pub fn initialize() -> Result<Self, String> {
        let data_dir = paths::app_data_dir()?;
        paths::ensure_dir(&data_dir)?;

        let store = Arc::new(SettingsStore::open(paths::config_path_for(&data_dir))?);
        let logger = Arc::new(Logger::open(paths::log_dir_for(&data_dir))?);
        let low_graphics_state = LowGraphicsState::from_store(&store);

        let db_file = paths::db_path_for(&data_dir);
        let (db, db_error) = match Database::open(&db_file) {
            Ok(db) => (Arc::new(db), None),
            Err(err) => {
                let _ = logger.write("error", &format!("Failed to open database: {}", err));
                let fallback = Database::open(&db_file).unwrap_or_else(|_| panic!("Unable to initialize database handle: {}", err));
                (Arc::new(fallback), Some(err))
            }
        };

        let mut shared_data = default_shared_data(&store, low_graphics_state.hw_accel_enabled, db_error.as_deref());
        let mut current_lang = "en".to_string();
        if db_error.is_none() {
            if let Ok(setting) = db.call("settingService", "get", vec![], &|_, _| {}) {
                if let Some(obj) = setting.as_object() {
                    if let Some(shared_obj) = shared_data.as_object_mut() {
                        for key in [
                            "currentTheme",
                            "currentLang",
                            "autoCheck",
                            "autoResub",
                            "maxReconnectTimes",
                            "syncOsTheme",
                            "multiTopics",
                            "jsonHighlight",
                            "logLevel",
                            "ignoreQoS0Message",
                        ] {
                            if let Some(val) = obj.get(key) {
                                shared_obj.insert(key.to_string(), val.clone());
                            }
                        }
                    }
                    if let Some(lang) = obj.get("currentLang").and_then(Value::as_str) {
                        current_lang = lang.to_string();
                    }
                    if let Some(level) = obj.get("logLevel").and_then(Value::as_str) {
                        let _ = logger.set_level(level);
                    }
                }
            }
        }

        Ok(Self {
            db,
            db_error: RwLock::new(db_error),
            mqtt: Arc::new(MqttManager::new()),
            store,
            logger,
            low_graphics: RwLock::new(low_graphics_state),
            shared_data: RwLock::new(shared_data),
            current_lang: RwLock::new(current_lang),
        })
    }

    pub fn bootstrap_payload(&self, window: Option<&WebviewWindow>) -> Value {
        let lg = self.low_graphics.read().clone();
        let mut shared = self.shared_data.read().clone();
        if let Some(obj) = shared.as_object_mut() {
            obj.insert("lowGraphicsMode".to_string(), Value::Bool(lg.mode));
            obj.insert("lowGraphicsDetected".to_string(), Value::Bool(lg.detected));
            obj.insert(
                "topicWhitespaceDetection".to_string(),
                match self.store.get("settings.topicWhitespaceDetection") {
                    Value::Bool(b) => Value::Bool(b),
                    _ => Value::Bool(false),
                },
            );
            obj.insert(
                "decompressGzip".to_string(),
                match self.store.get("settings.decompressGzip") {
                    Value::Bool(b) => Value::Bool(b),
                    _ => Value::Bool(false),
                },
            );
        }
        let os_dark = detect_os_dark(window);
        json!({
            "sharedData": shared,
            "store": self.store.snapshot(),
            "platform": node_platform_name(),
            "arch": node_arch_name(),
            "version": env!("CARGO_PKG_VERSION"),
            "osDark": os_dark,
            "lowGraphicsMode": lg.mode,
            "lowGraphicsDetected": lg.detected,
        })
    }

    pub fn update_shared_setting(&self, setting_type: &str, value: &Value) {
        let mut shared = self.shared_data.write();
        if let Some(obj) = shared.as_object_mut() {
            let key = match setting_type {
                "theme" => Some("currentTheme"),
                "lang" => Some("currentLang"),
                "autoCheck" => Some("autoCheck"),
                "autoResub" => Some("autoResub"),
                "maxReconnectTimes" => Some("maxReconnectTimes"),
                "syncOsTheme" => Some("syncOsTheme"),
                "multiTopics" => Some("multiTopics"),
                "jsonHighlight" => Some("jsonHighlight"),
                "logLevel" => Some("logLevel"),
                "ignoreQoS0Message" => Some("ignoreQoS0Message"),
                "topicWhitespaceDetection" => Some("topicWhitespaceDetection"),
                "decompressGzip" => Some("decompressGzip"),
                _ => None,
            };
            if let Some(k) = key {
                obj.insert(k.to_string(), value.clone());
            }
        }
    }
}

fn default_shared_data(
    store: &SettingsStore,
    hw_accel_enabled: bool,
    db_error: Option<&str>,
) -> Value {
    let mut obj = json!({
        "currentTheme": "light",
        "currentLang": "en",
        "autoCheck": true,
        "autoResub": true,
        "maxReconnectTimes": 10,
        "syncOsTheme": false,
        "multiTopics": true,
        "jsonHighlight": true,
        "logLevel": "info",
        "ignoreQoS0Message": false,
        "topicWhitespaceDetection": matches!(store.get("settings.topicWhitespaceDetection"), Value::Bool(true)),
        "decompressGzip": matches!(store.get("settings.decompressGzip"), Value::Bool(true)),
        "enableHardwareAcceleration": hw_accel_enabled,
    });
    if let Some(err) = db_error {
        if let Some(map) = obj.as_object_mut() {
            map.insert(
                "connectDatabaseFailMessage".to_string(),
                Value::String(err.to_string()),
            );
        }
    }
    obj
}

pub fn node_platform_name() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        "linux" => "linux",
        other => other,
    }
}

pub fn node_arch_name() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        "x86" => "ia32",
        other => other,
    }
}

pub fn detect_os_dark(window: Option<&WebviewWindow>) -> bool {
    if let Some(win) = window {
        if let Ok(theme) = win.theme() {
            return matches!(theme, Theme::Dark);
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("defaults")
            .args(["read", "-g", "AppleInterfaceStyle"])
            .output()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            return text.trim().eq_ignore_ascii_case("Dark");
        }
    }
    false
}

pub fn read_window_bounds(window: &Window) -> Result<WindowBounds, String> {
    let scale = window.scale_factor().unwrap_or(1.0);
    let pos = window
        .outer_position()
        .map_err(|err| format!("Failed to read window position: {}", err))?
        .to_logical::<f64>(scale);
    let size = window
        .inner_size()
        .map_err(|err| format!("Failed to read window size: {}", err))?
        .to_logical::<f64>(scale);
    Ok(WindowBounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    })
}

pub fn save_window_state(window: &Window, store: &SettingsStore) {
    let is_full_screen = window.is_fullscreen().unwrap_or(false);
    let is_maximized = window.is_maximized().unwrap_or(false);
    if is_full_screen {
        // Avoid overwriting normal bounds with full-screen dimensions.
        if let Some(mut existing) = store.get_window_state() {
            existing.is_full_screen = true;
            existing.is_maximized = is_maximized;
            let _ = store.save_window_state(&existing);
        }
        return;
    }
    if let Ok(bounds) = read_window_bounds(window) {
        let state = WindowState {
            bounds,
            is_maximized,
            is_full_screen: false,
        };
        if let Err(err) = store.save_window_state(&state) {
            log::warn!("Failed to save window state: {}", err);
        }
    }
}

pub fn restore_window_state(window: &WebviewWindow, store: &SettingsStore) {
    let Some(saved) = store.get_window_state() else {
        return;
    };
    let bounds = if let Ok(Some(monitor)) = window
        .current_monitor()
        .or_else(|_| window.primary_monitor())
    {
        let scale = monitor.scale_factor();
        let pos = monitor.position().to_logical::<f64>(scale);
        let size = monitor.size().to_logical::<f64>(scale);
        clamp_bounds(&saved.bounds, pos.x, pos.y, size.width, size.height)
    } else {
        saved.bounds
    };
    let _ = window.set_size(Size::Logical(LogicalSize::new(bounds.width, bounds.height)));
    let _ = window.set_position(Position::Logical(LogicalPosition::new(bounds.x, bounds.y)));
    if saved.is_maximized {
        let _ = window.maximize();
    }
    if saved.is_full_screen {
        let _ = window.set_fullscreen(true);
    }
}
