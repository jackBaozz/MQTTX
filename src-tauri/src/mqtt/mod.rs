use serde_json::Value;
use tauri::AppHandle;

/// Stub MQTT connection manager for Stage A.
/// Stage B worker `rust-mqtt` replaces this module with full MQTT 3.1/3.1.1/5.0 over TCP/TLS/WS/WSS.
pub struct MqttManager;

impl Default for MqttManager {
    fn default() -> Self {
        Self::new()
    }
}

impl MqttManager {
    pub fn new() -> Self {
        Self
    }

    pub async fn connect(
        &self,
        _app: AppHandle,
        _connection_id: String,
        _config: Value,
    ) -> Result<(), String> {
        Err("mqtt_connect is not implemented in Stage A stub".to_string())
    }

    pub async fn disconnect(&self, _connection_id: &str, _force: bool) -> Result<(), String> {
        Err("mqtt_disconnect is not implemented in Stage A stub".to_string())
    }

    pub async fn force_close(&self, _connection_id: &str) -> Result<(), String> {
        Err("mqtt_force_close is not implemented in Stage A stub".to_string())
    }

    pub async fn publish(&self, _connection_id: &str, _req: Value) -> Result<(), String> {
        Err("mqtt_publish is not implemented in Stage A stub".to_string())
    }

    pub async fn subscribe(
        &self,
        _connection_id: &str,
        _subscriptions: Value,
        _properties: Option<Value>,
    ) -> Result<Value, String> {
        Err("mqtt_subscribe is not implemented in Stage A stub".to_string())
    }

    pub async fn unsubscribe(
        &self,
        _connection_id: &str,
        _topics: Vec<String>,
        _properties: Option<Value>,
    ) -> Result<Value, String> {
        Err("mqtt_unsubscribe is not implemented in Stage A stub".to_string())
    }

    pub async fn shutdown_all(&self) {}
}
