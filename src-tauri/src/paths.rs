use std::fs;
use std::path::{Path, PathBuf};

/// Unified MQTTX application data directory:
/// - macOS: `~/Library/Application Support/MQTTX`
/// - Windows: `%APPDATA%\MQTTX`
/// - Linux: `~/.config/MQTTX`
pub fn app_data_dir() -> Result<PathBuf, String> {
    let base = if cfg!(target_os = "macos") {
        dirs::data_dir()
    } else {
        dirs::config_dir()
    };
    base.map(|dir| dir.join("MQTTX"))
        .ok_or_else(|| "Unable to resolve platform application data directory".to_string())
}

pub fn ensure_dir(path: &Path) -> Result<(), String> {
    if !path.exists() {
        fs::create_dir_all(path)
            .map_err(|err| format!("Failed to create directory '{}': {}", path.display(), err))?;
    }
    Ok(())
}

pub fn db_path_for(dir: &Path) -> PathBuf {
    dir.join("MQTTX.db")
}

pub fn config_path_for(dir: &Path) -> PathBuf {
    dir.join("config.json")
}

pub fn log_dir_for(dir: &Path) -> PathBuf {
    dir.join("logs")
}

pub fn log_file_path_for(dir: &Path) -> PathBuf {
    log_dir_for(dir).join("log")
}

pub fn db_path() -> Result<PathBuf, String> {
    Ok(db_path_for(&app_data_dir()?))
}

pub fn config_path() -> Result<PathBuf, String> {
    Ok(config_path_for(&app_data_dir()?))
}

pub fn log_dir() -> Result<PathBuf, String> {
    Ok(log_dir_for(&app_data_dir()?))
}

pub fn log_file_path() -> Result<PathBuf, String> {
    Ok(log_file_path_for(&app_data_dir()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_unified_app_data_dir() {
        let dir = app_data_dir().expect("app_data_dir should succeed");
        assert_eq!(dir.file_name().and_then(|s| s.to_str()), Some("MQTTX"));
        #[cfg(target_os = "macos")]
        assert!(dir.to_string_lossy().contains("Library/Application Support/MQTTX"));
        #[cfg(target_os = "linux")]
        assert!(dir.to_string_lossy().ends_with("/MQTTX"));
        #[cfg(target_os = "windows")]
        assert!(dir.to_string_lossy().ends_with("\\MQTTX"));
    }

    #[test]
    fn derives_expected_child_paths() {
        let base = Path::new("/tmp/mqttx-test-root");
        assert_eq!(db_path_for(base), base.join("MQTTX.db"));
        assert_eq!(config_path_for(base), base.join("config.json"));
        assert_eq!(log_dir_for(base), base.join("logs"));
        assert_eq!(log_file_path_for(base), base.join("logs").join("log"));
    }
}
