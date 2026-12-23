pub mod codec;
pub mod events;
pub mod scram;
pub mod transport;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use codec::{
    parse_opt_binary, reason_code_message, AckPacket, AuthPacket, ConnectPacket, DisconnectPacket,
    MqttProperties, Packet, ProtocolVersion, PublishPacket, SubscribePacket, Subscription,
    UnsubscribePacket, WillMessage,
};
use events::EventSink;
use parking_lot::Mutex;
use scram::{ScramAlgorithm, ScramClient};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use transport::{connect_transport, MqttReader, MqttWriter, TransportConfig};
use url::Url;

const DEFAULT_CONNECT_TIMEOUT_MS: u64 = 10_000;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const DISCONNECT_WAIT_TIMEOUT: Duration = Duration::from_secs(3);

// ---------------------------------------------------------------------------
// Parsed connection config
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ParsedConfig {
    transport: TransportConfig,
    protocol_version: ProtocolVersion,
    client_id: String,
    clean_start: bool,
    keep_alive: u16,
    username: Option<String>,
    password: Option<Vec<u8>>,
    will: Option<WillMessage>,
    properties: MqttProperties,
    reconnect_period: Duration,
    max_reconnect_times: Option<u32>,
    scram_algorithm: Option<ScramAlgorithm>,
}

fn read_pem_bytes(val: &Value) -> Result<Option<Vec<u8>>, String> {
    match val {
        Value::Null => Ok(None),
        Value::String(s) => {
            if s.is_empty() {
                return Ok(None);
            }
            if s.contains("-----BEGIN ") {
                Ok(Some(s.as_bytes().to_vec()))
            } else if Path::new(s).is_file() {
                fs::read(s)
                    .map(Some)
                    .map_err(|e| format!("Failed to read PEM file '{}': {}", s, e))
            } else {
                Err(format!("PEM content is invalid and file '{}' was not found", s))
            }
        }
        Value::Array(arr) => {
            let mut bytes = Vec::with_capacity(arr.len());
            for item in arr {
                let b = item
                    .as_u64()
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| "PEM byte array element must be 0..=255".to_string())?;
                bytes.push(b);
            }
            if bytes.is_empty() {
                Ok(None)
            } else {
                Ok(Some(bytes))
            }
        }
        Value::Object(obj) => {
            if obj.get("type").and_then(Value::as_str) == Some("Buffer") {
                if let Some(data) = obj.get("data") {
                    return read_pem_bytes(data);
                }
            }
            Ok(None)
        }
        _ => Ok(None),
    }
}

fn read_pem_list(val: Option<&Value>) -> Result<Vec<Vec<u8>>, String> {
    let Some(val) = val else {
        return Ok(Vec::new());
    };
    if let Value::Array(arr) = val {
        // Distinguish byte array (Buffer serialized as number[]) from list of PEM items
        if arr.first().map(|v| v.is_u64()).unwrap_or(false) {
            return Ok(read_pem_bytes(val)?.into_iter().collect());
        }
        let mut out = Vec::new();
        for item in arr {
            if let Some(bytes) = read_pem_bytes(item)? {
                out.push(bytes);
            }
        }
        Ok(out)
    } else {
        Ok(read_pem_bytes(val)?.into_iter().collect())
    }
}

fn parse_alpn(val: Option<&Value>) -> Vec<String> {
    match val {
        Some(Value::String(s)) => s
            .replace(['[', ']', ' '], "")
            .split(',')
            .filter(|p| !p.is_empty())
            .map(|p| p.to_string())
            .collect(),
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect(),
        _ => Vec::new(),
    }
}

fn parse_payload_bytes(obj: &serde_json::Map<String, Value>) -> Result<Vec<u8>, String> {
    let is_binary = obj
        .get("isBinary")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if let Some(b64) = obj.get("payloadBase64").and_then(Value::as_str) {
        if is_binary || obj.get("payload").is_none() {
            return BASE64
                .decode(b64)
                .map_err(|e| format!("Invalid payloadBase64: {}", e));
        }
    }
    if let Some(val) = obj.get("payload") {
        match val {
            Value::Null => return Ok(Vec::new()),
            Value::String(s) => return Ok(s.as_bytes().to_vec()),
            other => {
                if let Some(bytes) = parse_opt_binary(other)? {
                    return Ok(bytes);
                }
            }
        }
    }
    if let Some(b64) = obj.get("payloadBase64").and_then(Value::as_str) {
        return BASE64
            .decode(b64)
            .map_err(|e| format!("Invalid payloadBase64: {}", e));
    }
    Ok(Vec::new())
}

fn lookup<'a>(opts: &'a Value, root: &'a Value, key: &str) -> Option<&'a Value> {
    opts.get(key).or_else(|| root.get(key))
}

fn parse_url(opts: &Value, root: &Value) -> Result<Url, String> {
    if let Some(raw) = lookup(opts, root, "url").and_then(Value::as_str) {
        return Url::parse(raw).map_err(|e| format!("Invalid MQTT URL '{}': {}", raw, e));
    }
    let ssl = lookup(opts, root, "ssl")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let scheme = lookup(opts, root, "protocol")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(if ssl { "mqtts" } else { "mqtt" });
    let host = lookup(opts, root, "host")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "MQTT connection config is missing 'url' or 'host'".to_string())?;
    let port = lookup(opts, root, "port").and_then(|v| {
        v.as_u64()
            .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
    });
    let host_formatted = if host.contains(':') && !host.starts_with('[') {
        format!("[{}]", host)
    } else {
        host.to_string()
    };
    let mut url_str = match port {
        Some(p) => format!("{}://{}:{}", scheme, host_formatted, p),
        None => format!("{}://{}", scheme, host_formatted),
    };
    if matches!(scheme, "ws" | "wss") {
        let path = lookup(opts, root, "path")
            .and_then(Value::as_str)
            .unwrap_or("");
        if !path.is_empty() {
            if !path.starts_with('/') {
                url_str.push('/');
            }
            url_str.push_str(path);
        }
    }
    Url::parse(&url_str).map_err(|e| format!("Invalid constructed MQTT URL '{}': {}", url_str, e))
}

fn parse_protocol_version(opts: &Value, root: &Value) -> Result<ProtocolVersion, String> {
    if let Some(v) = lookup(opts, root, "protocolVersion").and_then(Value::as_u64) {
        return ProtocolVersion::from_u8(v as u8)
            .ok_or_else(|| format!("Unsupported MQTT protocolVersion {}", v));
    }
    if let Some(s) = lookup(opts, root, "mqttVersion").and_then(Value::as_str) {
        return match s {
            "3.1" => Ok(ProtocolVersion::V3_1),
            "3.1.1" => Ok(ProtocolVersion::V3_1_1),
            "5.0" => Ok(ProtocolVersion::V5),
            other => Err(format!("Unsupported mqttVersion '{}'", other)),
        };
    }
    Ok(ProtocolVersion::V5)
}

fn parse_will(opts: &Value, root: &Value, version: ProtocolVersion) -> Result<Option<WillMessage>, String> {
    let Some(will_val) = lookup(opts, root, "will").and_then(Value::as_object) else {
        return Ok(None);
    };
    let topic = will_val
        .get("topic")
        .or_else(|| will_val.get("lastWillTopic"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if topic.is_empty() {
        return Ok(None);
    }
    let qos = will_val
        .get("qos")
        .or_else(|| will_val.get("lastWillQos"))
        .and_then(Value::as_u64)
        .unwrap_or(0) as u8;
    if qos > 2 {
        return Err(format!("Invalid will QoS {}", qos));
    }
    let retain = will_val
        .get("retain")
        .or_else(|| will_val.get("lastWillRetain"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let payload = if will_val.contains_key("payload") || will_val.contains_key("payloadBase64") {
        parse_payload_bytes(will_val)?
    } else if let Some(s) = will_val.get("lastWillPayload").and_then(Value::as_str) {
        s.as_bytes().to_vec()
    } else {
        Vec::new()
    };

    let properties = if version == ProtocolVersion::V5 {
        match will_val.get("properties") {
            Some(pv) => MqttProperties::from_json(pv)?,
            None => MqttProperties::default(),
        }
    } else {
        MqttProperties::default()
    };

    Ok(Some(WillMessage {
        topic: topic.to_string(),
        payload,
        qos,
        retain,
        properties,
    }))
}

fn parse_config(config: &Value) -> Result<ParsedConfig, String> {
    let opts = config.get("options").unwrap_or(config);
    let url = parse_url(opts, config)?;
    let protocol_version = parse_protocol_version(opts, config)?;

    let scheme = url.scheme();
    if !matches!(scheme, "mqtt" | "tcp" | "mqtts" | "ssl" | "tls" | "ws" | "wss") {
        return Err(format!("Unsupported MQTT protocol scheme '{}'", scheme));
    }

    let connect_timeout_ms = lookup(opts, config, "connectTimeout")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_CONNECT_TIMEOUT_MS);
    let connect_timeout = Duration::from_millis(connect_timeout_ms.max(100));

    let client_id = lookup(opts, config, "clientId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let clean_start = lookup(opts, config, "clean")
        .or_else(|| lookup(opts, config, "cleanStart"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let keep_alive = lookup(opts, config, "keepalive")
        .or_else(|| lookup(opts, config, "keepAlive"))
        .and_then(Value::as_u64)
        .unwrap_or(60)
        .min(u16::MAX as u64) as u16;

    let username = lookup(opts, config, "username")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let password = match lookup(opts, config, "password") {
        Some(Value::String(s)) if !s.is_empty() => Some(s.as_bytes().to_vec()),
        Some(Value::Null) | None => None,
        Some(other) => parse_opt_binary(other)?.filter(|b| !b.is_empty()),
    };

    if password.is_some() && username.is_none() && protocol_version != ProtocolVersion::V5 {
        return Err("MQTT 3.1.1 requires a Username if a Password is set".to_string());
    }

    let will = parse_will(opts, config, protocol_version)?;
    let properties = if protocol_version == ProtocolVersion::V5 {
        match lookup(opts, config, "properties") {
            Some(pv) => MqttProperties::from_json(pv)?,
            None => MqttProperties::default(),
        }
    } else {
        MqttProperties::default()
    };

    let scram_algorithm = if protocol_version == ProtocolVersion::V5 {
        match (properties.authentication_method.as_deref(), &username, &password) {
            (Some(method), Some(_), Some(_)) => ScramAlgorithm::from_method(method),
            _ => None,
        }
    } else {
        None
    };

    let reconnect_period_ms = lookup(opts, config, "reconnectPeriod")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let reconnect_period = Duration::from_millis(reconnect_period_ms);

    let max_reconnect_times = lookup(opts, config, "maxReconnectTimes")
        .and_then(Value::as_u64)
        .map(|v| v.min(u32::MAX as u64) as u32);

    let reject_unauthorized = lookup(opts, config, "rejectUnauthorized")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let alpn_protocols = parse_alpn(lookup(opts, config, "ALPNProtocols"));
    let ca_pems = read_pem_list(lookup(opts, config, "ca"))?;
    let client_cert_pem = lookup(opts, config, "cert")
        .map(read_pem_bytes)
        .transpose()?
        .flatten();
    let client_key_pem = lookup(opts, config, "key")
        .map(read_pem_bytes)
        .transpose()?
        .flatten();

    let mut ws_headers = Vec::new();
    if let Some(headers) = lookup(opts, config, "wsOptions")
        .and_then(|w| w.get("headers"))
        .and_then(Value::as_object)
    {
        for (k, v) in headers {
            if let Some(s) = v.as_str() {
                ws_headers.push((k.clone(), s.to_string()));
            }
        }
    }

    let transport = TransportConfig {
        url,
        protocol_version,
        connect_timeout,
        reject_unauthorized,
        alpn_protocols,
        ca_pems,
        client_cert_pem,
        client_key_pem,
        ws_headers,
    };

    // Eagerly validate TLS config for mqtts/wss so bad PEMs fail synchronously on connect()
    if matches!(transport.url.scheme(), "mqtts" | "ssl" | "tls" | "wss") {
        let _ = transport::build_tls_config(&transport)?;
    }

    Ok(ParsedConfig {
        transport,
        protocol_version,
        client_id,
        clean_start,
        keep_alive,
        username,
        password,
        will,
        properties,
        reconnect_period,
        max_reconnect_times,
        scram_algorithm,
    })
}

fn parse_publish_req(req: &Value, version: ProtocolVersion) -> Result<PublishPacket, String> {
    let obj = req
        .as_object()
        .ok_or_else(|| "Publish request must be an object".to_string())?;
    let topic = obj
        .get("topic")
        .and_then(Value::as_str)
        .ok_or_else(|| "Publish request is missing 'topic'".to_string())?
        .to_string();
    let qos = obj.get("qos").and_then(Value::as_u64).unwrap_or(0) as u8;
    if qos > 2 {
        return Err(format!("Invalid publish QoS {}", qos));
    }
    let retain = obj.get("retain").and_then(Value::as_bool).unwrap_or(false);
    let dup = obj.get("dup").and_then(Value::as_bool).unwrap_or(false);
    let payload = parse_payload_bytes(obj)?;
    let properties = if version == ProtocolVersion::V5 {
        match obj.get("properties") {
            Some(pv) => MqttProperties::from_json(pv)?,
            None => MqttProperties::default(),
        }
    } else {
        MqttProperties::default()
    };
    Ok(PublishPacket {
        dup,
        qos,
        retain,
        topic,
        packet_id: None,
        payload,
        properties,
    })
}

fn parse_subscriptions(val: &Value, version: ProtocolVersion) -> Result<Vec<Subscription>, String> {
    let arr = match val {
        Value::Array(a) => a.clone(),
        Value::Object(_) | Value::String(_) => vec![val.clone()],
        _ => return Err("Subscriptions must be an array or object".to_string()),
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        match item {
            Value::String(topic) => out.push(Subscription {
                topic,
                qos: 0,
                no_local: false,
                retain_as_published: false,
                retain_handling: 0,
            }),
            Value::Object(map) => {
                let topic = map
                    .get("topic")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "Subscription entry is missing 'topic'".to_string())?
                    .to_string();
                let qos = map.get("qos").and_then(Value::as_u64).unwrap_or(0) as u8;
                if qos > 2 {
                    return Err(format!("Invalid subscription QoS {}", qos));
                }
                let (no_local, retain_as_published, retain_handling) =
                    if version == ProtocolVersion::V5 {
                        (
                            map.get("nl").and_then(Value::as_bool).unwrap_or(false),
                            map.get("rap").and_then(Value::as_bool).unwrap_or(false),
                            map.get("rh").and_then(Value::as_u64).unwrap_or(0).min(2) as u8,
                        )
                    } else {
                        (false, false, 0)
                    };
                out.push(Subscription {
                    topic,
                    qos,
                    no_local,
                    retain_as_published,
                    retain_handling,
                });
            }
            _ => return Err("Invalid subscription entry".to_string()),
        }
    }
    if out.is_empty() {
        return Err("Subscriptions list cannot be empty".to_string());
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Commands & manager state
// ---------------------------------------------------------------------------

enum SessionCommand {
    Publish {
        packet: PublishPacket,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Subscribe {
        subscriptions: Vec<Subscription>,
        properties: MqttProperties,
        reply: oneshot::Sender<Result<Value, String>>,
    },
    Unsubscribe {
        topics: Vec<String>,
        properties: MqttProperties,
        reply: oneshot::Sender<Result<Value, String>>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ShutdownSignal {
    None,
    Graceful,
    Force,
}

struct ConnectionEntry {
    generation: u64,
    protocol_version: ProtocolVersion,
    cmd_tx: mpsc::Sender<SessionCommand>,
    shutdown_tx: watch::Sender<ShutdownSignal>,
    task: JoinHandle<()>,
}

pub struct MqttManager {
    connections: Arc<Mutex<HashMap<String, ConnectionEntry>>>,
    next_gen: AtomicU64,
}

impl Default for MqttManager {
    fn default() -> Self {
        Self::new()
    }
}

impl MqttManager {
    pub fn new() -> Self {
        Self {
            connections: Arc::new(Mutex::new(HashMap::new())),
            next_gen: AtomicU64::new(1),
        }
    }

    pub async fn connect(
        &self,
        app: AppHandle,
        connection_id: String,
        config: Value,
    ) -> Result<(), String> {
        self.connect_with_sink(Arc::new(app), connection_id, config)
            .await
    }

    pub(crate) async fn connect_with_sink(
        &self,
        sink: Arc<dyn EventSink>,
        connection_id: String,
        config: Value,
    ) -> Result<(), String> {
        let parsed = parse_config(&config)?;
        // Force-stop any previous session sharing this connection_id
        let previous = self.connections.lock().remove(&connection_id);
        if let Some(prev) = previous {
            let _ = prev.shutdown_tx.send(ShutdownSignal::Force);
            let mut task = prev.task;
            if tokio::time::timeout(Duration::from_millis(500), &mut task)
                .await
                .is_err()
            {
                task.abort();
                let _ = task.await;
            }
        }

        let generation = self.next_gen.fetch_add(1, Ordering::Relaxed);
        let protocol_version = parsed.protocol_version;
        let (cmd_tx, cmd_rx) = mpsc::channel(256);
        let (shutdown_tx, shutdown_rx) = watch::channel(ShutdownSignal::None);
        let connections = self.connections.clone();
        let conn_id_for_task = connection_id.clone();

        let task = tokio::spawn(async move {
            run_connection_loop(
                sink,
                conn_id_for_task.clone(),
                parsed,
                cmd_rx,
                shutdown_rx,
            )
            .await;
            let mut guard = connections.lock();
            if guard
                .get(&conn_id_for_task)
                .map(|e| e.generation == generation)
                .unwrap_or(false)
            {
                guard.remove(&conn_id_for_task);
            }
        });

        self.connections.lock().insert(
            connection_id,
            ConnectionEntry {
                generation,
                protocol_version,
                cmd_tx,
                shutdown_tx,
                task,
            },
        );
        Ok(())
    }

    pub async fn disconnect(&self, connection_id: &str, force: bool) -> Result<(), String> {
        let entry = self.connections.lock().remove(connection_id);
        let Some(entry) = entry else {
            return Ok(());
        };
        let signal = if force {
            ShutdownSignal::Force
        } else {
            ShutdownSignal::Graceful
        };
        let _ = entry.shutdown_tx.send(signal);
        let wait_dur = if force {
            Duration::from_millis(500)
        } else {
            DISCONNECT_WAIT_TIMEOUT
        };
        let mut task = entry.task;
        if tokio::time::timeout(wait_dur, &mut task).await.is_err() {
            task.abort();
            let _ = task.await;
        }
        Ok(())
    }

    pub async fn force_close(&self, connection_id: &str) -> Result<(), String> {
        self.disconnect(connection_id, true).await
    }

    pub async fn publish(&self, connection_id: &str, req: Value) -> Result<(), String> {
        let (cmd_tx, version) = {
            let guard = self.connections.lock();
            let entry = guard
                .get(connection_id)
                .ok_or_else(|| "MQTT connection is not active".to_string())?;
            (entry.cmd_tx.clone(), entry.protocol_version)
        };
        let packet = parse_publish_req(&req, version)?;
        let (reply_tx, reply_rx) = oneshot::channel();
        cmd_tx
            .send(SessionCommand::Publish {
                packet,
                reply: reply_tx,
            })
            .await
            .map_err(|_| "MQTT connection is closed".to_string())?;
        tokio::time::timeout(REQUEST_TIMEOUT, reply_rx)
            .await
            .map_err(|_| "MQTT publish timed out waiting for acknowledgment".to_string())?
            .map_err(|_| "MQTT connection closed before publish acknowledged".to_string())?
    }

    pub async fn subscribe(
        &self,
        connection_id: &str,
        subscriptions: Value,
        properties: Option<Value>,
    ) -> Result<Value, String> {
        let (cmd_tx, version) = {
            let guard = self.connections.lock();
            let entry = guard
                .get(connection_id)
                .ok_or_else(|| "MQTT connection is not active".to_string())?;
            (entry.cmd_tx.clone(), entry.protocol_version)
        };
        let subs = parse_subscriptions(&subscriptions, version)?;
        let props = if version == ProtocolVersion::V5 {
            match properties {
                Some(ref v) => MqttProperties::from_json(v)?,
                None => MqttProperties::default(),
            }
        } else {
            MqttProperties::default()
        };
        let (reply_tx, reply_rx) = oneshot::channel();
        cmd_tx
            .send(SessionCommand::Subscribe {
                subscriptions: subs,
                properties: props,
                reply: reply_tx,
            })
            .await
            .map_err(|_| "MQTT connection is closed".to_string())?;
        tokio::time::timeout(REQUEST_TIMEOUT, reply_rx)
            .await
            .map_err(|_| "MQTT subscribe timed out waiting for SUBACK".to_string())?
            .map_err(|_| "MQTT connection closed before SUBACK".to_string())?
    }

    pub async fn unsubscribe(
        &self,
        connection_id: &str,
        topics: Vec<String>,
        properties: Option<Value>,
    ) -> Result<Value, String> {
        if topics.is_empty() {
            return Err("Topics list cannot be empty".to_string());
        }
        let (cmd_tx, version) = {
            let guard = self.connections.lock();
            let entry = guard
                .get(connection_id)
                .ok_or_else(|| "MQTT connection is not active".to_string())?;
            (entry.cmd_tx.clone(), entry.protocol_version)
        };
        let props = if version == ProtocolVersion::V5 {
            match properties {
                Some(ref v) => MqttProperties::from_json(v)?,
                None => MqttProperties::default(),
            }
        } else {
            MqttProperties::default()
        };
        let (reply_tx, reply_rx) = oneshot::channel();
        cmd_tx
            .send(SessionCommand::Unsubscribe {
                topics,
                properties: props,
                reply: reply_tx,
            })
            .await
            .map_err(|_| "MQTT connection is closed".to_string())?;
        tokio::time::timeout(REQUEST_TIMEOUT, reply_rx)
            .await
            .map_err(|_| "MQTT unsubscribe timed out waiting for UNSUBACK".to_string())?
            .map_err(|_| "MQTT connection closed before UNSUBACK".to_string())?
    }

    pub async fn shutdown_all(&self) {
        let entries: Vec<ConnectionEntry> = {
            let mut guard = self.connections.lock();
            guard.drain().map(|(_, e)| e).collect()
        };
        for entry in entries {
            let _ = entry.shutdown_tx.send(ShutdownSignal::Graceful);
            let mut task = entry.task;
            if tokio::time::timeout(Duration::from_secs(1), &mut task)
                .await
                .is_err()
            {
                task.abort();
                let _ = task.await;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Session actor & reconnect loop
// ---------------------------------------------------------------------------

struct PendingRequests {
    puback: HashMap<u16, oneshot::Sender<Result<(), String>>>,
    pubrec: HashMap<u16, oneshot::Sender<Result<(), String>>>,
    pubcomp: HashMap<u16, oneshot::Sender<Result<(), String>>>,
    suback: HashMap<u16, (Vec<String>, oneshot::Sender<Result<Value, String>>)>,
    unsuback: HashMap<u16, (Vec<String>, oneshot::Sender<Result<Value, String>>)>,
    next_id: u16,
}

impl PendingRequests {
    fn new() -> Self {
        Self {
            puback: HashMap::new(),
            pubrec: HashMap::new(),
            pubcomp: HashMap::new(),
            suback: HashMap::new(),
            unsuback: HashMap::new(),
            next_id: 1,
        }
    }

    fn is_in_use(&self, id: u16) -> bool {
        self.puback.contains_key(&id)
            || self.pubrec.contains_key(&id)
            || self.pubcomp.contains_key(&id)
            || self.suback.contains_key(&id)
            || self.unsuback.contains_key(&id)
    }

    fn alloc_id(&mut self) -> Result<u16, String> {
        for _ in 0..u16::MAX {
            let id = self.next_id;
            self.next_id = if self.next_id == u16::MAX {
                1
            } else {
                self.next_id + 1
            };
            if id != 0 && !self.is_in_use(id) {
                return Ok(id);
            }
        }
        Err("No free MQTT packet identifiers available".to_string())
    }

    fn fail_all(&mut self, msg: &str) {
        for (_, tx) in self.puback.drain() {
            let _ = tx.send(Err(msg.to_string()));
        }
        for (_, tx) in self.pubrec.drain() {
            let _ = tx.send(Err(msg.to_string()));
        }
        for (_, tx) in self.pubcomp.drain() {
            let _ = tx.send(Err(msg.to_string()));
        }
        for (_, (_, tx)) in self.suback.drain() {
            let _ = tx.send(Err(msg.to_string()));
        }
        for (_, (_, tx)) in self.unsuback.drain() {
            let _ = tx.send(Err(msg.to_string()));
        }
    }
}

enum SessionOutcome {
    Shutdown,
    ConnectionLost,
    FatalError(String),
}

fn is_shutdown(rx: &watch::Receiver<ShutdownSignal>) -> bool {
    !matches!(*rx.borrow(), ShutdownSignal::None)
}

fn fail_queued_commands(cmd_rx: &mut mpsc::Receiver<SessionCommand>, msg: &str) {
    while let Ok(cmd) = cmd_rx.try_recv() {
        match cmd {
            SessionCommand::Publish { reply, .. } => {
                let _ = reply.send(Err(msg.to_string()));
            }
            SessionCommand::Subscribe { reply, .. } => {
                let _ = reply.send(Err(msg.to_string()));
            }
            SessionCommand::Unsubscribe { reply, .. } => {
                let _ = reply.send(Err(msg.to_string()));
            }
        }
    }
}

async fn run_connection_loop(
    sink: Arc<dyn EventSink>,
    conn_id: String,
    cfg: ParsedConfig,
    mut cmd_rx: mpsc::Receiver<SessionCommand>,
    mut shutdown_rx: watch::Receiver<ShutdownSignal>,
) {
    let mut attempts: u32 = 0;
    let mut had_connected = false;
    let can_reconnect = !cfg.reconnect_period.is_zero();

    loop {
        if is_shutdown(&shutdown_rx) {
            fail_queued_commands(&mut cmd_rx, "MQTT connection closed");
            events::emit_close(sink.as_ref(), &conn_id, false);
            return;
        }

        let outcome = run_single_session(
            &sink,
            &conn_id,
            &cfg,
            &mut cmd_rx,
            &mut shutdown_rx,
            &mut had_connected,
        )
        .await;

        match outcome {
            SessionOutcome::Shutdown => {
                fail_queued_commands(&mut cmd_rx, "MQTT connection closed");
                events::emit_close(sink.as_ref(), &conn_id, false);
                return;
            }
            SessionOutcome::FatalError(err) => {
                fail_queued_commands(&mut cmd_rx, &err);
                events::emit_error(sink.as_ref(), &conn_id, err);
                events::emit_close(sink.as_ref(), &conn_id, false);
                return;
            }
            SessionOutcome::ConnectionLost => {
                fail_queued_commands(&mut cmd_rx, "MQTT connection offline");
                if !can_reconnect {
                    events::emit_offline(sink.as_ref(), &conn_id);
                    events::emit_close(sink.as_ref(), &conn_id, false);
                    return;
                }
                attempts = attempts.saturating_add(1);
                if let Some(max) = cfg.max_reconnect_times {
                    if attempts > max {
                        events::emit_offline(sink.as_ref(), &conn_id);
                        events::emit_close(sink.as_ref(), &conn_id, false);
                        return;
                    }
                }
                events::emit_offline(sink.as_ref(), &conn_id);
                events::emit_close(sink.as_ref(), &conn_id, true);

                let sleep = tokio::time::sleep(cfg.reconnect_period);
                tokio::pin!(sleep);
                let cancelled = tokio::select! {
                    _ = &mut sleep => false,
                    _ = shutdown_rx.changed() => is_shutdown(&shutdown_rx),
                };
                if cancelled {
                    events::emit_close(sink.as_ref(), &conn_id, false);
                    return;
                }
                events::emit_reconnect(sink.as_ref(), &conn_id);
            }
        }
    }
}

async fn perform_handshake(
    sink: &Arc<dyn EventSink>,
    conn_id: &str,
    cfg: &ParsedConfig,
    reader: &mut MqttReader,
    writer: &mut MqttWriter,
) -> Result<codec::ConnackPacket, String> {
    let mut connect_props = cfg.properties.clone();
    let mut scram = match (
        cfg.scram_algorithm,
        cfg.username.as_deref(),
        cfg.password.as_deref(),
    ) {
        (Some(alg), Some(user), Some(pw_bytes)) => {
            let pw = std::str::from_utf8(pw_bytes)
                .map_err(|_| "SCRAM password must be valid UTF-8".to_string())?;
            let mut client = ScramClient::new(user.to_string(), pw.to_string(), alg);
            let client_first = client.client_first();
            connect_props.authentication_method = Some(alg.method_name().to_string());
            connect_props.authentication_data = Some(client_first);
            Some(client)
        }
        _ => None,
    };

    let connect_pkt = Packet::Connect(ConnectPacket {
        protocol_version: cfg.protocol_version,
        clean_start: cfg.clean_start,
        keep_alive: cfg.keep_alive,
        client_id: cfg.client_id.clone(),
        will: cfg.will.clone(),
        username: cfg.username.clone(),
        password: cfg.password.clone(),
        properties: connect_props,
    });
    writer
        .write_packet(&connect_pkt, cfg.protocol_version, None)
        .await?;
    events::emit_packet_send(sink.as_ref(), conn_id, &connect_pkt, cfg.protocol_version);

    let deadline = tokio::time::Instant::now() + cfg.transport.connect_timeout;
    loop {
        let packet_opt = tokio::time::timeout_at(
            deadline,
            reader.read_packet(cfg.protocol_version, None),
        )
        .await
        .map_err(|_| "Timed out waiting for CONNACK".to_string())??;

        let Some(packet) = packet_opt else {
            return Err("Connection closed by broker before CONNACK".to_string());
        };
        events::emit_packet_receive(sink.as_ref(), conn_id, &packet, cfg.protocol_version);

        match packet {
            Packet::Auth(auth) => {
                let Some(client) = scram.as_mut() else {
                    return Err("Unexpected AUTH packet received from broker".to_string());
                };
                if auth.reason_code != 0x18 {
                    return Err(format!(
                        "AUTH failed ({}): {}",
                        auth.reason_code,
                        reason_code_message(cfg.protocol_version, auth.reason_code)
                    ));
                }
                let server_data = auth
                    .properties
                    .authentication_data
                    .as_deref()
                    .ok_or_else(|| "Missing authenticationData in broker AUTH packet".to_string())?;
                let client_final = client.client_final(server_data)?;
                let resp = Packet::Auth(AuthPacket {
                    reason_code: 0x18,
                    properties: MqttProperties {
                        authentication_method: Some(client.method_name().to_string()),
                        authentication_data: Some(client_final),
                        ..Default::default()
                    },
                });
                writer
                    .write_packet(&resp, cfg.protocol_version, None)
                    .await?;
                events::emit_packet_send(sink.as_ref(), conn_id, &resp, cfg.protocol_version);
            }
            Packet::Connack(connack) => {
                if connack.code != 0 {
                    let reason = connack
                        .properties
                        .reason_string
                        .as_deref()
                        .unwrap_or_else(|| reason_code_message(cfg.protocol_version, connack.code));
                    return Err(format!(
                        "Connection refused (code {}): {}",
                        connack.code, reason
                    ));
                }
                if let Some(client) = scram.as_ref() {
                    let server_final = connack
                        .properties
                        .authentication_data
                        .as_deref()
                        .ok_or_else(|| "Missing SCRAM server-final authenticationData in CONNACK".to_string())?;
                    client.verify_server_final(server_final)?;
                }
                return Ok(connack);
            }
            Packet::Disconnect(disc) => {
                events::emit_disconnect(sink.as_ref(), conn_id, &disc, cfg.protocol_version);
                let reason = disc
                    .properties
                    .reason_string
                    .as_deref()
                    .unwrap_or_else(|| reason_code_message(cfg.protocol_version, disc.reason_code));
                return Err(format!(
                    "Broker disconnected during handshake (code {}): {}",
                    disc.reason_code, reason
                ));
            }
            _ => {
                return Err("Unexpected packet received before CONNACK".to_string());
            }
        }
    }
}

async fn run_single_session(
    sink: &Arc<dyn EventSink>,
    conn_id: &str,
    cfg: &ParsedConfig,
    cmd_rx: &mut mpsc::Receiver<SessionCommand>,
    shutdown_rx: &mut watch::Receiver<ShutdownSignal>,
    had_connected: &mut bool,
) -> SessionOutcome {
    let connect_res = tokio::select! {
        res = connect_transport(&cfg.transport) => res,
        _ = shutdown_rx.changed() => {
            if is_shutdown(shutdown_rx) {
                return SessionOutcome::Shutdown;
            }
            return SessionOutcome::ConnectionLost;
        }
    };
    let (mut reader, mut writer) = match connect_res {
        Ok(pair) => pair,
        Err(err) => {
            if *had_connected && !cfg.reconnect_period.is_zero() {
                return SessionOutcome::ConnectionLost;
            }
            return SessionOutcome::FatalError(err);
        }
    };

    let connack = match tokio::select! {
        res = perform_handshake(sink, conn_id, cfg, &mut reader, &mut writer) => res,
        _ = shutdown_rx.changed() => {
            writer.close().await;
            return SessionOutcome::Shutdown;
        }
    } {
        Ok(c) => c,
        Err(err) => {
            writer.close().await;
            return SessionOutcome::FatalError(err);
        }
    };

    *had_connected = true;
    let version = cfg.protocol_version;
    let max_packet_size = if version == ProtocolVersion::V5 {
        connack.properties.maximum_packet_size.map(|v| v as usize)
    } else {
        None
    };
    let keep_alive_secs = if version == ProtocolVersion::V5 {
        connack.properties.server_keep_alive.unwrap_or(cfg.keep_alive)
    } else {
        cfg.keep_alive
    };

    events::emit_connect(sink.as_ref(), conn_id, &connack, version);

    let mut pending = PendingRequests::new();
    let mut incoming_qos2: HashSet<u16> = HashSet::new();
    let mut inbound_topic_aliases: HashMap<u16, String> = HashMap::new();
    let mut last_send = Instant::now();
    let mut awaiting_pingresp: Option<Instant> = None;

    let keepalive_interval = if keep_alive_secs > 0 {
        Duration::from_secs(keep_alive_secs as u64)
    } else {
        Duration::from_secs(3600)
    };
    let ping_timeout = if keep_alive_secs > 0 {
        Duration::from_secs_f64((keep_alive_secs as f64) * 1.5).max(Duration::from_secs(2))
    } else {
        Duration::from_secs(3600)
    };
    let mut keepalive_timer = tokio::time::interval(if keep_alive_secs > 0 {
        Duration::from_millis((keep_alive_secs as u64 * 250).clamp(200, 1000))
    } else {
        Duration::from_secs(3600)
    });
    keepalive_timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    // Consume immediate initial tick
    keepalive_timer.tick().await;

    let outcome = loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                let signal = *shutdown_rx.borrow();
                match signal {
                    ShutdownSignal::Graceful => {
                        let disc = Packet::Disconnect(DisconnectPacket {
                            reason_code: 0,
                            properties: MqttProperties::default(),
                        });
                        if writer.write_packet(&disc, version, max_packet_size).await.is_ok() {
                            events::emit_packet_send(sink.as_ref(), conn_id, &disc, version);
                        }
                        writer.close().await;
                        break SessionOutcome::Shutdown;
                    }
                    ShutdownSignal::Force => {
                        writer.close().await;
                        break SessionOutcome::Shutdown;
                    }
                    ShutdownSignal::None => {}
                }
            }
            _ = keepalive_timer.tick(), if keep_alive_secs > 0 => {
                if let Some(sent_at) = awaiting_pingresp {
                    if sent_at.elapsed() >= ping_timeout {
                        break SessionOutcome::ConnectionLost;
                    }
                } else if last_send.elapsed() >= keepalive_interval {
                    let ping = Packet::Pingreq;
                    if writer.write_packet(&ping, version, max_packet_size).await.is_err() {
                        break SessionOutcome::ConnectionLost;
                    }
                    events::emit_packet_send(sink.as_ref(), conn_id, &ping, version);
                    last_send = Instant::now();
                    awaiting_pingresp = Some(Instant::now());
                }
            }
            Some(cmd) = cmd_rx.recv() => {
                match cmd {
                    SessionCommand::Publish { mut packet, reply } => {
                        if packet.qos == 0 {
                            packet.packet_id = None;
                            let res = writer.write_packet(&Packet::Publish(packet.clone()), version, max_packet_size).await;
                            match res {
                                Ok(()) => {
                                    last_send = Instant::now();
                                    events::emit_packet_send(sink.as_ref(), conn_id, &Packet::Publish(packet), version);
                                    let _ = reply.send(Ok(()));
                                }
                                Err(err) => {
                                    let _ = reply.send(Err(err));
                                    break SessionOutcome::ConnectionLost;
                                }
                            }
                        } else {
                            let id = match pending.alloc_id() {
                                Ok(id) => id,
                                Err(err) => {
                                    let _ = reply.send(Err(err));
                                    continue;
                                }
                            };
                            packet.packet_id = Some(id);
                            let pkt = Packet::Publish(packet);
                            if let Err(err) = writer.write_packet(&pkt, version, max_packet_size).await {
                                let _ = reply.send(Err(err));
                                break SessionOutcome::ConnectionLost;
                            }
                            last_send = Instant::now();
                            events::emit_packet_send(sink.as_ref(), conn_id, &pkt, version);
                            if let Packet::Publish(p) = pkt {
                                if p.qos == 1 {
                                    pending.puback.insert(id, reply);
                                } else {
                                    pending.pubrec.insert(id, reply);
                                }
                            }
                        }
                    }
                    SessionCommand::Subscribe { subscriptions, properties, reply } => {
                        let id = match pending.alloc_id() {
                            Ok(id) => id,
                            Err(err) => {
                                let _ = reply.send(Err(err));
                                continue;
                            }
                        };
                        let topics: Vec<String> = subscriptions.iter().map(|s| s.topic.clone()).collect();
                        let pkt = Packet::Subscribe(SubscribePacket {
                            packet_id: id,
                            properties,
                            subscriptions,
                        });
                        if let Err(err) = writer.write_packet(&pkt, version, max_packet_size).await {
                            let _ = reply.send(Err(err));
                            break SessionOutcome::ConnectionLost;
                        }
                        last_send = Instant::now();
                        events::emit_packet_send(sink.as_ref(), conn_id, &pkt, version);
                        pending.suback.insert(id, (topics, reply));
                    }
                    SessionCommand::Unsubscribe { topics, properties, reply } => {
                        let id = match pending.alloc_id() {
                            Ok(id) => id,
                            Err(err) => {
                                let _ = reply.send(Err(err));
                                continue;
                            }
                        };
                        let pkt = Packet::Unsubscribe(UnsubscribePacket {
                            packet_id: id,
                            properties,
                            topics: topics.clone(),
                        });
                        if let Err(err) = writer.write_packet(&pkt, version, max_packet_size).await {
                            let _ = reply.send(Err(err));
                            break SessionOutcome::ConnectionLost;
                        }
                        last_send = Instant::now();
                        events::emit_packet_send(sink.as_ref(), conn_id, &pkt, version);
                        pending.unsuback.insert(id, (topics, reply));
                    }
                }
            }
            read_res = reader.read_packet(version, None) => {
                let pkt = match read_res {
                    Ok(Some(p)) => p,
                    Ok(None) => break SessionOutcome::ConnectionLost,
                    Err(err) => {
                        events::emit_error(sink.as_ref(), conn_id, err);
                        break SessionOutcome::ConnectionLost;
                    }
                };
                awaiting_pingresp = None;
                events::emit_packet_receive(sink.as_ref(), conn_id, &pkt, version);

                match pkt {
                    Packet::Publish(mut pub_pkt) => {
                        if version == ProtocolVersion::V5 {
                            if let Some(alias) = pub_pkt.properties.topic_alias {
                                if alias > 0 {
                                    if !pub_pkt.topic.is_empty() {
                                        inbound_topic_aliases.insert(alias, pub_pkt.topic.clone());
                                    } else if let Some(resolved) = inbound_topic_aliases.get(&alias) {
                                        pub_pkt.topic = resolved.clone();
                                    }
                                }
                            }
                        }
                        match pub_pkt.qos {
                            0 => {
                                events::emit_message(sink.as_ref(), conn_id, &pub_pkt, version);
                            }
                            1 => {
                                events::emit_message(sink.as_ref(), conn_id, &pub_pkt, version);
                                if let Some(id) = pub_pkt.packet_id {
                                    let ack = Packet::Puback(AckPacket {
                                        packet_id: id,
                                        reason_code: 0,
                                        properties: MqttProperties::default(),
                                    });
                                    if writer.write_packet(&ack, version, max_packet_size).await.is_err() {
                                        break SessionOutcome::ConnectionLost;
                                    }
                                    last_send = Instant::now();
                                    events::emit_packet_send(sink.as_ref(), conn_id, &ack, version);
                                }
                            }
                            2 => {
                                if let Some(id) = pub_pkt.packet_id {
                                    if incoming_qos2.insert(id) || !pub_pkt.dup {
                                        events::emit_message(sink.as_ref(), conn_id, &pub_pkt, version);
                                    }
                                    let rec = Packet::Pubrec(AckPacket {
                                        packet_id: id,
                                        reason_code: 0,
                                        properties: MqttProperties::default(),
                                    });
                                    if writer.write_packet(&rec, version, max_packet_size).await.is_err() {
                                        break SessionOutcome::ConnectionLost;
                                    }
                                    last_send = Instant::now();
                                    events::emit_packet_send(sink.as_ref(), conn_id, &rec, version);
                                }
                            }
                            _ => {}
                        }
                    }
                    Packet::Puback(ack) => {
                        if let Some(tx) = pending.puback.remove(&ack.packet_id) {
                            if version == ProtocolVersion::V5 && ack.reason_code >= 0x80 {
                                let msg = ack.properties.reason_string.clone().unwrap_or_else(|| {
                                    format!(
                                        "PUBACK error ({}): {}",
                                        ack.reason_code,
                                        reason_code_message(version, ack.reason_code)
                                    )
                                });
                                let _ = tx.send(Err(msg));
                            } else {
                                let _ = tx.send(Ok(()));
                            }
                        }
                    }
                    Packet::Pubrec(rec) => {
                        if let Some(tx) = pending.pubrec.remove(&rec.packet_id) {
                            if version == ProtocolVersion::V5 && rec.reason_code >= 0x80 {
                                let msg = rec.properties.reason_string.clone().unwrap_or_else(|| {
                                    format!(
                                        "PUBREC error ({}): {}",
                                        rec.reason_code,
                                        reason_code_message(version, rec.reason_code)
                                    )
                                });
                                let _ = tx.send(Err(msg));
                            } else {
                                let rel = Packet::Pubrel(AckPacket {
                                    packet_id: rec.packet_id,
                                    reason_code: 0,
                                    properties: MqttProperties::default(),
                                });
                                if let Err(err) = writer.write_packet(&rel, version, max_packet_size).await {
                                    let _ = tx.send(Err(err));
                                    break SessionOutcome::ConnectionLost;
                                }
                                last_send = Instant::now();
                                events::emit_packet_send(sink.as_ref(), conn_id, &rel, version);
                                pending.pubcomp.insert(rec.packet_id, tx);
                            }
                        }
                    }
                    Packet::Pubrel(rel) => {
                        incoming_qos2.remove(&rel.packet_id);
                        let comp = Packet::Pubcomp(AckPacket {
                            packet_id: rel.packet_id,
                            reason_code: 0,
                            properties: MqttProperties::default(),
                        });
                        if writer.write_packet(&comp, version, max_packet_size).await.is_err() {
                            break SessionOutcome::ConnectionLost;
                        }
                        last_send = Instant::now();
                        events::emit_packet_send(sink.as_ref(), conn_id, &comp, version);
                    }
                    Packet::Pubcomp(comp) => {
                        if let Some(tx) = pending.pubcomp.remove(&comp.packet_id) {
                            if version == ProtocolVersion::V5 && comp.reason_code >= 0x80 {
                                let msg = comp.properties.reason_string.clone().unwrap_or_else(|| {
                                    format!(
                                        "PUBCOMP error ({}): {}",
                                        comp.reason_code,
                                        reason_code_message(version, comp.reason_code)
                                    )
                                });
                                let _ = tx.send(Err(msg));
                            } else {
                                let _ = tx.send(Ok(()));
                            }
                        }
                    }
                    Packet::Suback(suback) => {
                        if let Some((topics, tx)) = pending.suback.remove(&suback.packet_id) {
                            let granted: Vec<Value> = topics
                                .into_iter()
                                .enumerate()
                                .map(|(i, topic)| {
                                    let qos = suback.codes.get(i).copied().unwrap_or(0x80);
                                    json!({ "topic": topic, "qos": qos })
                                })
                                .collect();
                            let _ = tx.send(Ok(Value::Array(granted)));
                        }
                    }
                    Packet::Unsuback(unsuback) => {
                        if let Some((topics, tx)) = pending.unsuback.remove(&unsuback.packet_id) {
                            let result = if version == ProtocolVersion::V5 {
                                Value::Array(
                                    topics
                                        .into_iter()
                                        .enumerate()
                                        .map(|(i, topic)| {
                                            let code = unsuback.codes.get(i).copied().unwrap_or(0);
                                            json!({ "topic": topic, "reasonCode": code })
                                        })
                                        .collect(),
                                )
                            } else {
                                Value::Null
                            };
                            let _ = tx.send(Ok(result));
                        }
                    }
                    Packet::Pingresp => {}
                    Packet::Disconnect(disc) => {
                        events::emit_disconnect(sink.as_ref(), conn_id, &disc, version);
                        break SessionOutcome::ConnectionLost;
                    }
                    _ => {}
                }
            }
        }
    };

    pending.fail_all("MQTT connection closed");
    writer.close().await;
    outcome
}

// ---------------------------------------------------------------------------
// Integration tests against in-process mock TCP & WebSocket MQTT brokers
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mqtt::codec::{encode_packet, try_decode_packet, SubackPacket, UnsubackPacket};
    use crate::mqtt::scram::test_helpers::MockScramServer;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    struct CollectingSink {
        tx: mpsc::UnboundedSender<(String, Value)>,
    }

    impl EventSink for CollectingSink {
        fn emit(&self, event: &str, payload: Value) {
            let _ = self.tx.send((event.to_string(), payload));
        }
    }

    fn make_sink() -> (Arc<CollectingSink>, mpsc::UnboundedReceiver<(String, Value)>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (Arc::new(CollectingSink { tx }), rx)
    }

    async fn wait_for_event(
        rx: &mut mpsc::UnboundedReceiver<(String, Value)>,
        name: &str,
    ) -> Value {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let (ev, payload) = rx.recv().await.expect("event channel closed");
                if ev == name {
                    return payload;
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("timed out waiting for event '{}'", name))
    }

    async fn broker_read(
        stream: &mut tokio::net::TcpStream,
        buf: &mut Vec<u8>,
        version: ProtocolVersion,
    ) -> Option<Packet> {
        loop {
            if let Some((pkt, used)) = try_decode_packet(buf, version, None).unwrap() {
                buf.drain(..used);
                return Some(pkt);
            }
            let mut tmp = [0u8; 4096];
            let n = stream.read(&mut tmp).await.unwrap();
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&tmp[..n]);
        }
    }

    async fn broker_write(
        stream: &mut tokio::net::TcpStream,
        pkt: &Packet,
        version: ProtocolVersion,
    ) {
        let bytes = encode_packet(pkt, version).unwrap();
        stream.write_all(&bytes).await.unwrap();
        stream.flush().await.unwrap();
    }

    #[tokio::test]
    async fn tcp_v311_full_flow() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let broker = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let pv = ProtocolVersion::V3_1_1;

            let connect = broker_read(&mut sock, &mut buf, pv).await.unwrap();
            let Packet::Connect(c) = connect else {
                panic!("expected CONNECT");
            };
            assert_eq!(c.protocol_version, pv);
            assert_eq!(c.client_id, "client-311");
            assert_eq!(c.username.as_deref(), Some("u"));
            assert_eq!(c.password.as_deref(), Some(&b"p"[..]));
            let will = c.will.unwrap();
            assert_eq!(will.topic, "will/t");
            assert_eq!(will.payload, vec![0xDE, 0xAD]);
            assert_eq!(will.qos, 1);
            assert!(will.retain);

            broker_write(
                &mut sock,
                &Packet::Connack(codec::ConnackPacket {
                    session_present: false,
                    code: 0,
                    properties: MqttProperties::default(),
                }),
                pv,
            )
            .await;

            // SUBSCRIBE
            let Packet::Subscribe(sub) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected SUBSCRIBE");
            };
            assert_eq!(sub.subscriptions.len(), 2);
            broker_write(
                &mut sock,
                &Packet::Suback(SubackPacket {
                    packet_id: sub.packet_id,
                    properties: MqttProperties::default(),
                    codes: vec![1, 2],
                }),
                pv,
            )
            .await;

            // Outbound QoS 0
            let Packet::Publish(p0) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected QoS 0 PUBLISH");
            };
            assert_eq!((p0.topic.as_str(), p0.qos, p0.payload.as_slice()), ("out/0", 0, &b"hello"[..]));

            // Outbound QoS 1
            let Packet::Publish(p1) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected QoS 1 PUBLISH");
            };
            assert_eq!(p1.qos, 1);
            broker_write(
                &mut sock,
                &Packet::Puback(AckPacket {
                    packet_id: p1.packet_id.unwrap(),
                    reason_code: 0,
                    properties: MqttProperties::default(),
                }),
                pv,
            )
            .await;

            // Outbound QoS 2
            let Packet::Publish(p2) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected QoS 2 PUBLISH");
            };
            let pid = p2.packet_id.unwrap();
            assert_eq!(p2.payload, vec![1, 2, 3]);
            broker_write(
                &mut sock,
                &Packet::Pubrec(AckPacket {
                    packet_id: pid,
                    reason_code: 0,
                    properties: MqttProperties::default(),
                }),
                pv,
            )
            .await;
            let Packet::Pubrel(rel) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected PUBREL");
            };
            assert_eq!(rel.packet_id, pid);
            broker_write(
                &mut sock,
                &Packet::Pubcomp(AckPacket {
                    packet_id: pid,
                    reason_code: 0,
                    properties: MqttProperties::default(),
                }),
                pv,
            )
            .await;

            // Inbound QoS 0, 1, 2 (plus duplicate QoS 2)
            broker_write(
                &mut sock,
                &Packet::Publish(PublishPacket {
                    dup: false,
                    qos: 0,
                    retain: false,
                    topic: "in/0".into(),
                    packet_id: None,
                    payload: b"m0".to_vec(),
                    properties: MqttProperties::default(),
                }),
                pv,
            )
            .await;
            broker_write(
                &mut sock,
                &Packet::Publish(PublishPacket {
                    dup: false,
                    qos: 1,
                    retain: false,
                    topic: "in/1".into(),
                    packet_id: Some(50),
                    payload: b"m1".to_vec(),
                    properties: MqttProperties::default(),
                }),
                pv,
            )
            .await;
            let Packet::Puback(in_ack) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected inbound PUBACK");
            };
            assert_eq!(in_ack.packet_id, 50);

            let in_q2 = PublishPacket {
                dup: false,
                qos: 2,
                retain: false,
                topic: "in/2".into(),
                packet_id: Some(51),
                payload: b"m2".to_vec(),
                properties: MqttProperties::default(),
            };
            broker_write(&mut sock, &Packet::Publish(in_q2.clone()), pv).await;
            let Packet::Pubrec(rec1) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected PUBREC");
            };
            assert_eq!(rec1.packet_id, 51);
            // Duplicate retry should NOT emit a second mqtt:message
            let mut dup_q2 = in_q2;
            dup_q2.dup = true;
            broker_write(&mut sock, &Packet::Publish(dup_q2), pv).await;
            let _ = broker_read(&mut sock, &mut buf, pv).await.unwrap();
            broker_write(
                &mut sock,
                &Packet::Pubrel(AckPacket {
                    packet_id: 51,
                    reason_code: 0,
                    properties: MqttProperties::default(),
                }),
                pv,
            )
            .await;
            let Packet::Pubcomp(comp) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected PUBCOMP");
            };
            assert_eq!(comp.packet_id, 51);

            // Wait for PINGREQ and answer PINGRESP
            let Packet::Pingreq = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected PINGREQ");
            };
            broker_write(&mut sock, &Packet::Pingresp, pv).await;

            // UNSUBSCRIBE
            let Packet::Unsubscribe(unsub) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected UNSUBSCRIBE");
            };
            assert_eq!(unsub.topics, vec!["a/b"]);
            broker_write(
                &mut sock,
                &Packet::Unsuback(UnsubackPacket {
                    packet_id: unsub.packet_id,
                    properties: MqttProperties::default(),
                    codes: vec![],
                }),
                pv,
            )
            .await;

            // Graceful DISCONNECT
            let Packet::Disconnect(_) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected DISCONNECT");
            };
        });

        let mgr = MqttManager::new();
        let (sink, mut rx) = make_sink();
        mgr.connect_with_sink(
            sink,
            "c1".into(),
            json!({
                "url": format!("mqtt://{}", addr),
                "options": {
                    "protocolVersion": 4,
                    "clientId": "client-311",
                    "username": "u",
                    "password": "p",
                    "keepalive": 1,
                    "clean": true,
                    "reconnectPeriod": 0,
                    "will": {
                        "topic": "will/t",
                        "payloadBase64": BASE64.encode([0xDEu8, 0xADu8]),
                        "isBinary": true,
                        "qos": 1,
                        "retain": true
                    }
                }
            }),
        )
        .await
        .unwrap();

        let conn_ev = wait_for_event(&mut rx, "mqtt:connect").await;
        assert_eq!(conn_ev["connack"]["returnCode"], json!(0));

        let granted = mgr
            .subscribe("c1", json!([{ "topic": "a/b", "qos": 1 }, { "topic": "c/d", "qos": 2 }]), None)
            .await
            .unwrap();
        assert_eq!(
            granted,
            json!([{ "topic": "a/b", "qos": 1 }, { "topic": "c/d", "qos": 2 }])
        );

        mgr.publish("c1", json!({ "topic": "out/0", "payload": "hello", "qos": 0 })).await.unwrap();
        mgr.publish("c1", json!({ "topic": "out/1", "payload": "world", "qos": 1 })).await.unwrap();
        mgr.publish(
            "c1",
            json!({
                "topic": "out/2",
                "payloadBase64": BASE64.encode([1u8, 2u8, 3u8]),
                "isBinary": true,
                "qos": 2
            }),
        )
        .await
        .unwrap();

        let mut received = Vec::new();
        for _ in 0..3 {
            let msg = wait_for_event(&mut rx, "mqtt:message").await;
            received.push((
                msg["topic"].as_str().unwrap().to_string(),
                BASE64.decode(msg["payloadBase64"].as_str().unwrap()).unwrap(),
            ));
        }
        assert_eq!(
            received,
            vec![
                ("in/0".into(), b"m0".to_vec()),
                ("in/1".into(), b"m1".to_vec()),
                ("in/2".into(), b"m2".to_vec()),
            ]
        );

        // Verify keepalive PINGRESP arrives
        tokio::time::timeout(Duration::from_secs(4), async {
            loop {
                let (ev, payload) = rx.recv().await.unwrap();
                if ev == "mqtt:packetreceive" && payload["packet"]["cmd"] == json!("pingresp") {
                    break;
                }
            }
        })
        .await
        .expect("timed out waiting for pingresp");

        mgr.unsubscribe("c1", vec!["a/b".into()], None).await.unwrap();
        mgr.disconnect("c1", false).await.unwrap();

        let close_ev = wait_for_event(&mut rx, "mqtt:close").await;
        assert_eq!(close_ev["willReconnect"], json!(false));
        broker.await.unwrap();
    }

    #[tokio::test]
    async fn tcp_v5_scram_properties_alias_and_server_disconnect() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let broker = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let pv = ProtocolVersion::V5;
            let mut scram_srv =
                MockScramServer::new("s3cret", ScramAlgorithm::Sha256, b"mock-salt", 100);

            let Packet::Connect(c) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected CONNECT");
            };
            assert_eq!(
                c.properties.authentication_method.as_deref(),
                Some("SCRAM-SHA-256")
            );
            assert_eq!(c.properties.session_expiry_interval, Some(300));
            let s_first = scram_srv
                .handle_client_first(c.properties.authentication_data.as_deref().unwrap())
                .unwrap();

            broker_write(
                &mut sock,
                &Packet::Auth(AuthPacket {
                    reason_code: 0x18,
                    properties: MqttProperties {
                        authentication_method: Some("SCRAM-SHA-256".into()),
                        authentication_data: Some(s_first),
                        ..Default::default()
                    },
                }),
                pv,
            )
            .await;

            let Packet::Auth(c_auth) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected client AUTH");
            };
            assert_eq!(c_auth.reason_code, 0x18);
            let s_final = scram_srv
                .handle_client_final(c_auth.properties.authentication_data.as_deref().unwrap())
                .unwrap();

            broker_write(
                &mut sock,
                &Packet::Connack(codec::ConnackPacket {
                    session_present: false,
                    code: 0,
                    properties: MqttProperties {
                        authentication_method: Some("SCRAM-SHA-256".into()),
                        authentication_data: Some(s_final),
                        response_information: Some("resp/base".into()),
                        maximum_packet_size: Some(4096),
                        user_properties: vec![("broker".into(), "mock".into())],
                        ..Default::default()
                    },
                }),
                pv,
            )
            .await;

            let Packet::Subscribe(sub) = broker_read(&mut sock, &mut buf, pv).await.unwrap() else {
                panic!("expected SUBSCRIBE");
            };
            assert!(sub.subscriptions[0].no_local);
            assert!(sub.subscriptions[0].retain_as_published);
            assert_eq!(sub.subscriptions[0].retain_handling, 1);
            assert_eq!(sub.properties.subscription_identifiers, vec![7]);
            broker_write(
                &mut sock,
                &Packet::Suback(SubackPacket {
                    packet_id: sub.packet_id,
                    properties: MqttProperties::default(),
                    codes: vec![2],
                }),
                pv,
            )
            .await;

            // Send topic-alias definition followed by aliased empty-topic publish
            broker_write(
                &mut sock,
                &Packet::Publish(PublishPacket {
                    dup: false,
                    qos: 0,
                    retain: false,
                    topic: "alias/topic".into(),
                    packet_id: None,
                    payload: b"first".to_vec(),
                    properties: MqttProperties {
                        topic_alias: Some(3),
                        content_type: Some("text/plain".into()),
                        correlation_data: Some(b"cid-1".to_vec()),
                        user_properties: vec![("k".into(), "v".into())],
                        ..Default::default()
                    },
                }),
                pv,
            )
            .await;
            broker_write(
                &mut sock,
                &Packet::Publish(PublishPacket {
                    dup: false,
                    qos: 0,
                    retain: false,
                    topic: "".into(),
                    packet_id: None,
                    payload: b"second".to_vec(),
                    properties: MqttProperties {
                        topic_alias: Some(3),
                        ..Default::default()
                    },
                }),
                pv,
            )
            .await;

            // Server-initiated DISCONNECT
            broker_write(
                &mut sock,
                &Packet::Disconnect(DisconnectPacket {
                    reason_code: 0x8E,
                    properties: MqttProperties {
                        reason_string: Some("Session taken over".into()),
                        ..Default::default()
                    },
                }),
                pv,
            )
            .await;
        });

        let mgr = MqttManager::new();
        let (sink, mut rx) = make_sink();
        mgr.connect_with_sink(
            sink,
            "v5".into(),
            json!({
                "url": format!("mqtt://{}", addr),
                "options": {
                    "protocolVersion": 5,
                    "clientId": "c-v5",
                    "username": "alice",
                    "password": "s3cret",
                    "keepalive": 60,
                    "reconnectPeriod": 0,
                    "properties": {
                        "sessionExpiryInterval": 300,
                        "authenticationMethod": "SCRAM-SHA-256"
                    }
                }
            }),
        )
        .await
        .unwrap();

        let conn = wait_for_event(&mut rx, "mqtt:connect").await;
        assert_eq!(conn["connack"]["properties"]["responseInformation"], json!("resp/base"));
        assert_eq!(conn["connack"]["properties"]["userProperties"]["broker"], json!("mock"));

        let granted = mgr
            .subscribe(
                "v5",
                json!([{ "topic": "alias/#", "qos": 2, "nl": true, "rap": true, "rh": 1 }]),
                Some(json!({ "subscriptionIdentifier": 7 })),
            )
            .await
            .unwrap();
        assert_eq!(granted, json!([{ "topic": "alias/#", "qos": 2 }]));

        let m1 = wait_for_event(&mut rx, "mqtt:message").await;
        assert_eq!(m1["topic"], json!("alias/topic"));
        assert_eq!(m1["packet"]["properties"]["correlationData"], json!("cid-1"));
        assert_eq!(m1["packet"]["properties"]["userProperties"]["k"], json!("v"));

        let m2 = wait_for_event(&mut rx, "mqtt:message").await;
        assert_eq!(m2["topic"], json!("alias/topic"));
        assert_eq!(BASE64.decode(m2["payloadBase64"].as_str().unwrap()).unwrap(), b"second");

        let disc = wait_for_event(&mut rx, "mqtt:disconnect").await;
        assert_eq!(disc["packet"]["reasonCode"], json!(0x8E));
        let close = wait_for_event(&mut rx, "mqtt:close").await;
        assert_eq!(close["willReconnect"], json!(false));

        broker.await.unwrap();
    }

    #[tokio::test]
    async fn auto_reconnect_and_force_close() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let broker = tokio::spawn(async move {
            let pv = ProtocolVersion::V3_1_1;
            // Session 1: accept then immediately drop TCP
            let (mut s1, _) = listener.accept().await.unwrap();
            let mut b1 = Vec::new();
            let _ = broker_read(&mut s1, &mut b1, pv).await.unwrap();
            broker_write(
                &mut s1,
                &Packet::Connack(codec::ConnackPacket {
                    session_present: false,
                    code: 0,
                    properties: MqttProperties::default(),
                }),
                pv,
            )
            .await;
            drop(s1);

            // Session 2: accept and keep open until client force-closes
            let (mut s2, _) = listener.accept().await.unwrap();
            let mut b2 = Vec::new();
            let _ = broker_read(&mut s2, &mut b2, pv).await.unwrap();
            broker_write(
                &mut s2,
                &Packet::Connack(codec::ConnackPacket {
                    session_present: false,
                    code: 0,
                    properties: MqttProperties::default(),
                }),
                pv,
            )
            .await;
            let _ = broker_read(&mut s2, &mut b2, pv).await;
        });

        let mgr = MqttManager::new();
        let (sink, mut rx) = make_sink();
        mgr.connect_with_sink(
            sink,
            "rc".into(),
            json!({
                "url": format!("mqtt://{}", addr),
                "options": {
                    "protocolVersion": 4,
                    "clientId": "rc-client",
                    "reconnectPeriod": 150,
                    "keepalive": 60
                }
            }),
        )
        .await
        .unwrap();

        let _ = wait_for_event(&mut rx, "mqtt:connect").await;
        let _ = wait_for_event(&mut rx, "mqtt:offline").await;
        let c1 = wait_for_event(&mut rx, "mqtt:close").await;
        assert_eq!(c1["willReconnect"], json!(true));
        let _ = wait_for_event(&mut rx, "mqtt:reconnect").await;
        let _ = wait_for_event(&mut rx, "mqtt:connect").await;

        mgr.force_close("rc").await.unwrap();
        let c2 = wait_for_event(&mut rx, "mqtt:close").await;
        assert_eq!(c2["willReconnect"], json!(false));
        broker.await.unwrap();
    }

    #[tokio::test]
    async fn ws_transport_roundtrip() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::accept_hdr_async;
        use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
        use tokio_tungstenite::tungstenite::Message;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let broker = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = accept_hdr_async(tcp, |req: &Request, mut resp: Response| {
                assert_eq!(
                    req.headers()
                        .get("sec-websocket-protocol")
                        .and_then(|v| v.to_str().ok()),
                    Some("mqtt")
                );
                resp.headers_mut().insert(
                    "sec-websocket-protocol",
                    http::HeaderValue::from_static("mqtt"),
                );
                Ok(resp)
            })
            .await
            .unwrap();

            let msg = ws.next().await.unwrap().unwrap();
            let Message::Binary(data) = msg else {
                panic!("expected binary CONNECT");
            };
            let (pkt, _) = try_decode_packet(&data, ProtocolVersion::V3_1_1, None)
                .unwrap()
                .unwrap();
            assert!(matches!(pkt, Packet::Connect(_)));

            let ack = encode_packet(
                &Packet::Connack(codec::ConnackPacket {
                    session_present: false,
                    code: 0,
                    properties: MqttProperties::default(),
                }),
                ProtocolVersion::V3_1_1,
            )
            .unwrap();
            ws.send(Message::Binary(ack.into())).await.unwrap();

            let msg2 = ws.next().await.unwrap().unwrap();
            let Message::Binary(data2) = msg2 else {
                panic!("expected binary PUBLISH");
            };
            let (pub_pkt, _) = try_decode_packet(&data2, ProtocolVersion::V3_1_1, None)
                .unwrap()
                .unwrap();
            let Packet::Publish(p) = pub_pkt else {
                panic!("expected PUBLISH");
            };
            assert_eq!(p.topic, "ws/hello");
            assert_eq!(p.payload, b"world");
        });

        let mgr = MqttManager::new();
        let (sink, mut rx) = make_sink();
        mgr.connect_with_sink(
            sink,
            "ws1".into(),
            json!({
                "url": format!("ws://{}/mqtt", addr),
                "options": {
                    "protocolVersion": 4,
                    "clientId": "ws-client",
                    "reconnectPeriod": 0,
                    "keepalive": 60
                }
            }),
        )
        .await
        .unwrap();

        let _ = wait_for_event(&mut rx, "mqtt:connect").await;
        mgr.publish("ws1", json!({ "topic": "ws/hello", "payload": "world", "qos": 0 }))
            .await
            .unwrap();
        mgr.disconnect("ws1", false).await.unwrap();
        broker.await.unwrap();
    }

    #[test]
    fn rejects_v311_password_without_username() {
        let res = parse_config(&json!({
            "url": "mqtt://127.0.0.1:1883",
            "options": {
                "protocolVersion": 4,
                "clientId": "x",
                "password": "pw"
            }
        }));
        assert!(res.is_err());
        // MQTT 5 allows password without username
        let res5 = parse_config(&json!({
            "url": "mqtt://127.0.0.1:1883",
            "options": {
                "protocolVersion": 5,
                "clientId": "x",
                "password": "pw"
            }
        }));
        assert!(res5.is_ok());
    }
}
