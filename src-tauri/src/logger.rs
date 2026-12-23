use crate::paths::ensure_dir;
use chrono::Local;
use parking_lot::{Mutex, RwLock};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum LogLevel {
    Debug = 1,
    Info = 2,
    Warn = 3,
    Error = 4,
}

impl LogLevel {
    pub fn parse(level: &str) -> Result<Self, String> {
        match level.trim().to_ascii_lowercase().as_str() {
            "debug" | "trace" => Ok(LogLevel::Debug),
            "info" => Ok(LogLevel::Info),
            "warn" | "warning" => Ok(LogLevel::Warn),
            "error" | "fatal" => Ok(LogLevel::Error),
            other => Err(format!("Unsupported log level: {}", other)),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            LogLevel::Debug => "debug",
            LogLevel::Info => "info",
            LogLevel::Warn => "warn",
            LogLevel::Error => "error",
        }
    }

    fn as_upper(self) -> &'static str {
        match self {
            LogLevel::Debug => "DEBUG",
            LogLevel::Info => "INFO",
            LogLevel::Warn => "WARN",
            LogLevel::Error => "ERROR",
        }
    }
}

pub struct Logger {
    log_dir: PathBuf,
    log_path: PathBuf,
    level: RwLock<LogLevel>,
    file_lock: Mutex<()>,
    watcher_stop: Mutex<Option<Arc<AtomicBool>>>,
}

impl Logger {
    pub fn open(log_dir: PathBuf) -> Result<Self, String> {
        ensure_dir(&log_dir)?;
        let log_path = log_dir.join("log");
        Ok(Self {
            log_dir,
            log_path,
            level: RwLock::new(LogLevel::Info),
            file_lock: Mutex::new(()),
            watcher_stop: Mutex::new(None),
        })
    }

    pub fn log_path(&self) -> &Path {
        &self.log_path
    }

    pub fn set_level(&self, level: &str) -> Result<(), String> {
        let parsed = LogLevel::parse(level)?;
        *self.level.write() = parsed;
        Ok(())
    }

    pub fn level(&self) -> &'static str {
        self.level.read().as_str()
    }

    pub fn write(&self, level: &str, message: &str) -> Result<(), String> {
        let parsed = LogLevel::parse(level).unwrap_or(LogLevel::Info);
        if parsed < *self.level.read() {
            return Ok(());
        }
        let timestamp = Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        let line = format!("[{}] [{}] {}\n", timestamp, parsed.as_upper(), message);
        let _guard = self.file_lock.lock();
        ensure_dir(&self.log_dir)?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.log_path)
            .map_err(|err| format!("Failed to open log file '{}': {}", self.log_path.display(), err))?;
        file.write_all(line.as_bytes())
            .map_err(|err| format!("Failed to write log file '{}': {}", self.log_path.display(), err))?;
        Ok(())
    }

    pub fn read_tail(&self, max_bytes: usize) -> Result<String, String> {
        let _guard = self.file_lock.lock();
        if !self.log_path.exists() || max_bytes == 0 {
            return Ok(String::new());
        }
        let mut file = File::open(&self.log_path)
            .map_err(|err| format!("Failed to open log file '{}': {}", self.log_path.display(), err))?;
        let file_len = file
            .metadata()
            .map_err(|err| format!("Failed to stat log file '{}': {}", self.log_path.display(), err))?
            .len();
        let read_len = file_len.min(max_bytes as u64);
        let start = file_len - read_len;
        file.seek(SeekFrom::Start(start))
            .map_err(|err| format!("Failed to seek log file '{}': {}", self.log_path.display(), err))?;
        let mut buf = Vec::with_capacity(read_len as usize);
        file.read_to_end(&mut buf)
            .map_err(|err| format!("Failed to read log file '{}': {}", self.log_path.display(), err))?;
        // If we started mid-character in UTF-8, skip leading continuation bytes (0b10xxxxxx).
        let mut slice = buf.as_slice();
        if start > 0 {
            while let Some(&first) = slice.first() {
                if (first & 0xC0) == 0x80 {
                    slice = &slice[1..];
                } else {
                    break;
                }
            }
        }
        Ok(String::from_utf8_lossy(slice).into_owned())
    }

    pub fn start_watching<F>(&self, on_chunk: F) -> Result<(), String>
    where
        F: Fn(String) + Send + 'static,
    {
        self.stop_watching();
        ensure_dir(&self.log_dir)?;
        let stop = Arc::new(AtomicBool::new(false));
        *self.watcher_stop.lock() = Some(stop.clone());
        let path = self.log_path.clone();
        let mut offset = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);

        thread::Builder::new()
            .name("mqttx-log-watcher".to_string())
            .spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    thread::sleep(Duration::from_millis(100));
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    let meta = match fs::metadata(&path) {
                        Ok(m) => m,
                        Err(_) => {
                            offset = 0;
                            continue;
                        }
                    };
                    let len = meta.len();
                    if len < offset {
                        offset = 0;
                    }
                    if len > offset {
                        if let Ok(mut file) = File::open(&path) {
                            if file.seek(SeekFrom::Start(offset)).is_ok() {
                                let mut buf = Vec::with_capacity((len - offset) as usize);
                                if let Ok(bytes_read) = file.read_to_end(&mut buf) {
                                    if bytes_read > 0 {
                                        offset += bytes_read as u64;
                                        let chunk = String::from_utf8_lossy(&buf).into_owned();
                                        on_chunk(chunk);
                                    }
                                }
                            }
                        }
                    }
                }
            })
            .map_err(|err| format!("Failed to spawn log watcher thread: {}", err))?;

        Ok(())
    }

    pub fn stop_watching(&self) {
        if let Some(flag) = self.watcher_stop.lock().take() {
            flag.store(true, Ordering::Relaxed);
        }
    }

    pub fn rotate_on_quit(&self) -> Result<(), String> {
        self.stop_watching();
        let _guard = self.file_lock.lock();
        if !self.log_path.exists() {
            return Ok(());
        }
        let stamp = chrono::Utc::now().format("%Y-%m-%dT%H-%M-%S");
        let rotated = self.log_dir.join(format!("{}.log", stamp));
        fs::rename(&self.log_path, &rotated).map_err(|err| {
            format!(
                "Failed to rotate log file '{}' -> '{}': {}",
                self.log_path.display(),
                rotated.display(),
                err
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use uuid::Uuid;

    fn temp_log_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!("mqttx-log-test-{}-{}", label, Uuid::new_v4()))
    }

    #[test]
    fn filters_levels_and_reads_tail() {
        let dir = temp_log_dir("tail");
        let logger = Logger::open(dir.clone()).expect("open logger");
        logger.set_level("warn").expect("set level");
        logger.write("info", "ignored-info").expect("write info");
        logger.write("warn", "kept-warn").expect("write warn");
        logger.write("error", "kept-error").expect("write error");

        let full = logger.read_tail(4096).expect("read tail");
        assert!(!full.contains("ignored-info"));
        assert!(full.contains("kept-warn"));
        assert!(full.contains("kept-error"));

        let small = logger.read_tail(16).expect("read small tail");
        assert!(small.len() <= 16);
        assert!(small.contains("kept-error") || full.ends_with(&small));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn watcher_emits_appended_chunk_and_stops() {
        let dir = temp_log_dir("watch");
        let logger = Logger::open(dir.clone()).expect("open logger");
        let (tx, rx) = mpsc::channel();
        logger
            .start_watching(move |chunk| {
                let _ = tx.send(chunk);
            })
            .expect("start watcher");

        thread::sleep(Duration::from_millis(50));
        logger.write("info", "hello-watcher").expect("write");

        let received = rx
            .recv_timeout(Duration::from_secs(2))
            .expect("watcher should emit chunk");
        assert!(received.contains("hello-watcher"));

        logger.stop_watching();
        let _ = fs::remove_dir_all(&dir);
    }
}
