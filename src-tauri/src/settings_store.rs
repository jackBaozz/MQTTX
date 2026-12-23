use crate::paths::ensure_dir;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const DEFAULT_WINDOW_WIDTH: f64 = 1025.0;
pub const DEFAULT_WINDOW_HEIGHT: f64 = 749.0;
pub const MIN_WINDOW_WIDTH: f64 = 997.0;
pub const MIN_WINDOW_HEIGHT: f64 = 650.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub bounds: WindowBounds,
    #[serde(default)]
    pub is_maximized: bool,
    #[serde(default)]
    pub is_full_screen: bool,
}

pub fn clamp_bounds(
    bounds: &WindowBounds,
    work_x: f64,
    work_y: f64,
    work_width: f64,
    work_height: f64,
) -> WindowBounds {
    let mut width = bounds.width.max(MIN_WINDOW_WIDTH);
    let mut height = bounds.height.max(MIN_WINDOW_HEIGHT);
    if work_width > 0.0 && width > work_width {
        width = work_width;
    }
    if work_height > 0.0 && height > work_height {
        height = work_height;
    }
    let mut x = bounds.x;
    let mut y = bounds.y;
    if work_width > 0.0 {
        if x < work_x {
            x = work_x;
        }
        if x + width > work_x + work_width {
            x = (work_x + work_width - width).max(work_x);
        }
    }
    if work_height > 0.0 {
        if y < work_y {
            y = work_y;
        }
        if y + height > work_y + work_height {
            y = (work_y + work_height - height).max(work_y);
        }
    }
    WindowBounds {
        x,
        y,
        width,
        height,
    }
}

pub struct SettingsStore {
    path: PathBuf,
    data: RwLock<Value>,
}

impl SettingsStore {
    pub fn open(path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            ensure_dir(parent)?;
        }
        let data = if path.exists() {
            match fs::read_to_string(&path) {
                Ok(raw) if !raw.trim().is_empty() => match serde_json::from_str::<Value>(&raw) {
                    Ok(Value::Object(map)) => Value::Object(map),
                    Ok(_) => {
                        log::warn!(
                            "Settings store '{}' did not contain a JSON object; resetting to empty object",
                            path.display()
                        );
                        Value::Object(Map::new())
                    }
                    Err(err) => {
                        log::warn!(
                            "Failed to parse settings store '{}': {}; resetting to empty object",
                            path.display(),
                            err
                        );
                        Value::Object(Map::new())
                    }
                },
                Ok(_) => Value::Object(Map::new()),
                Err(err) => {
                    log::warn!(
                        "Failed to read settings store '{}': {}; starting with empty object",
                        path.display(),
                        err
                    );
                    Value::Object(Map::new())
                }
            }
        } else {
            Value::Object(Map::new())
        };
        Ok(Self {
            path,
            data: RwLock::new(data),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn get(&self, key: &str) -> Value {
        if key.is_empty() {
            return Value::Null;
        }
        let guard = self.data.read();
        let mut cursor = &*guard;
        for segment in key.split('.') {
            match cursor.as_object().and_then(|map| map.get(segment)) {
                Some(next) => cursor = next,
                None => return Value::Null,
            }
        }
        cursor.clone()
    }

    pub fn set(&self, key: &str, value: Value) -> Result<(), String> {
        if key.is_empty() {
            return Err("Store key cannot be empty".to_string());
        }
        let serialized = {
            let mut guard = self.data.write();
            if !guard.is_object() {
                *guard = Value::Object(Map::new());
            }
            let segments: Vec<&str> = key.split('.').collect();
            let mut cursor = guard.as_object_mut().expect("object checked above");
            for segment in &segments[..segments.len() - 1] {
                let entry = cursor
                    .entry((*segment).to_string())
                    .or_insert_with(|| Value::Object(Map::new()));
                if !entry.is_object() {
                    *entry = Value::Object(Map::new());
                }
                cursor = entry.as_object_mut().expect("entry ensured to be object");
            }
            let last = segments[segments.len() - 1];
            if value.is_null() {
                cursor.remove(last);
            } else {
                cursor.insert(last.to_string(), value);
            }
            serde_json::to_string_pretty(&*guard)
                .map_err(|err| format!("Failed to serialize settings store: {}", err))?
        };
        atomic_write(&self.path, serialized.as_bytes())
    }

    pub fn snapshot(&self) -> Value {
        self.data.read().clone()
    }

    pub fn get_window_state(&self) -> Option<WindowState> {
        let value = self.get("windowState");
        if value.is_null() {
            return None;
        }
        serde_json::from_value::<WindowState>(value).ok()
    }

    pub fn save_window_state(&self, state: &WindowState) -> Result<(), String> {
        let value = serde_json::to_value(state)
            .map_err(|err| format!("Failed to serialize windowState: {}", err))?;
        self.set("windowState", value)
    }
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid file path '{}'", path.display()))?;
    ensure_dir(parent)?;
    let tmp_name = format!(
        ".{}.tmp-{}",
        path.file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("config"),
        Uuid::new_v4()
    );
    let tmp_path = parent.join(tmp_name);
    {
        let mut file = File::create(&tmp_path)
            .map_err(|err| format!("Failed to create temp file '{}': {}", tmp_path.display(), err))?;
        file.write_all(bytes)
            .map_err(|err| format!("Failed to write temp file '{}': {}", tmp_path.display(), err))?;
        file.sync_all()
            .map_err(|err| format!("Failed to sync temp file '{}': {}", tmp_path.display(), err))?;
    }
    fs::rename(&tmp_path, path).map_err(|err| {
        let _ = fs::remove_file(&tmp_path);
        format!(
            "Failed to replace '{}' with '{}': {}",
            path.display(),
            tmp_path.display(),
            err
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_config_path(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mqttx-store-test-{}-{}", label, Uuid::new_v4()));
        dir.join("config.json")
    }

    #[test]
    fn dot_path_get_set_and_persist() {
        let path = temp_config_path("dot-path");
        let store = SettingsStore::open(path.clone()).expect("open store");
        assert_eq!(store.get("settings.lowGraphicsPreference"), Value::Null);

        store
            .set("settings.lowGraphicsPreference", json!("on"))
            .expect("set nested key");
        store
            .set("settings.maxPayloadDisplaySize", json!(1024))
            .expect("set second nested key");
        assert_eq!(store.get("settings.lowGraphicsPreference"), json!("on"));
        assert_eq!(store.get("settings.maxPayloadDisplaySize"), json!(1024));

        // Reopen from disk and confirm atomic persistence.
        let reopened = SettingsStore::open(path.clone()).expect("reopen store");
        assert_eq!(reopened.get("settings.lowGraphicsPreference"), json!("on"));
        assert_eq!(reopened.get("settings.maxPayloadDisplaySize"), json!(1024));

        // Setting null deletes the key.
        reopened
            .set("settings.lowGraphicsPreference", Value::Null)
            .expect("delete key");
        assert_eq!(reopened.get("settings.lowGraphicsPreference"), Value::Null);

        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn window_state_roundtrip_and_clamp() {
        let path = temp_config_path("window-state");
        let store = SettingsStore::open(path.clone()).expect("open store");
        let state = WindowState {
            bounds: WindowBounds {
                x: 100.0,
                y: 80.0,
                width: 1200.0,
                height: 800.0,
            },
            is_maximized: false,
            is_full_screen: true,
        };
        store.save_window_state(&state).expect("save window state");
        assert_eq!(store.get_window_state(), Some(state));

        let clamped = clamp_bounds(
            &WindowBounds {
                x: -50.0,
                y: 900.0,
                width: 2000.0,
                height: 1200.0,
            },
            0.0,
            25.0,
            1440.0,
            875.0,
        );
        assert_eq!(clamped.x, 0.0);
        assert_eq!(clamped.y, 25.0);
        assert_eq!(clamped.width, 1440.0);
        assert_eq!(clamped.height, 875.0);

        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
