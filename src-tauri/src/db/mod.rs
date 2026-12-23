use serde_json::Value;
use std::path::{Path, PathBuf};

/// Stub database handle for Stage A.
/// Stage B worker `rust-db` replaces this module with the full SQLite/rusqlite implementation.
pub struct Database {
    path: PathBuf,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        Ok(Self {
            path: path.to_path_buf(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn call(
        &self,
        service: &str,
        method: &str,
        _args: Vec<Value>,
        _on_progress: &dyn Fn(u64, f64),
    ) -> Result<Value, String> {
        Err(format!(
            "Database service '{}.{}' is not implemented in Stage A stub",
            service, method
        ))
    }

    pub fn get_connections_for_export(
        &self,
        _connection_id: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        Err("Database get_connections_for_export is not implemented in Stage A stub".to_string())
    }

    pub fn get_collections_for_export(
        &self,
        _connection_id: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        Err("Database get_collections_for_export is not implemented in Stage A stub".to_string())
    }

    pub fn count_messages_by_connections(&self, _ids: &[String]) -> Result<u64, String> {
        Err("Database count_messages_by_connections is not implemented in Stage A stub".to_string())
    }

    pub fn fetch_messages_batch(
        &self,
        _connection_id: &str,
        _last_create_at: Option<&str>,
        _last_id: Option<&str>,
        _batch_size: usize,
    ) -> Result<Vec<Value>, String> {
        Err("Database fetch_messages_batch is not implemented in Stage A stub".to_string())
    }

    pub fn rebuild(&self) -> Result<(), String> {
        Err("Database rebuild is not implemented in Stage A stub".to_string())
    }
}
