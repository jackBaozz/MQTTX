use crate::mqtt::codec::{ConnackPacket, DisconnectPacket, Packet, ProtocolVersion, PublishPacket};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter};

pub trait EventSink: Send + Sync {
    fn emit(&self, event: &str, payload: Value);
}

impl EventSink for AppHandle {
    fn emit(&self, event: &str, payload: Value) {
        let _ = Emitter::emit(self, event, payload);
    }
}

pub fn connack_to_json(pkt: &ConnackPacket, version: ProtocolVersion) -> Value {
    let mut map = Map::new();
    map.insert("cmd".into(), Value::String("connack".into()));
    map.insert("sessionPresent".into(), Value::Bool(pkt.session_present));
    map.insert("returnCode".into(), Value::from(pkt.code));
    map.insert("reasonCode".into(), Value::from(pkt.code));
    if version == ProtocolVersion::V5 && !pkt.properties.is_empty() {
        map.insert("properties".into(), pkt.properties.to_json());
    }
    Value::Object(map)
}

pub fn publish_to_json(pkt: &PublishPacket, version: ProtocolVersion) -> Value {
    let mut map = Map::new();
    map.insert("cmd".into(), Value::String("publish".into()));
    map.insert("topic".into(), Value::String(pkt.topic.clone()));
    map.insert("qos".into(), Value::from(pkt.qos));
    map.insert("dup".into(), Value::Bool(pkt.dup));
    map.insert("retain".into(), Value::Bool(pkt.retain));
    if let Some(id) = pkt.packet_id {
        map.insert("messageId".into(), Value::from(id));
    }
    if version == ProtocolVersion::V5 && !pkt.properties.is_empty() {
        map.insert("properties".into(), pkt.properties.to_json());
    }
    Value::Object(map)
}

pub fn disconnect_to_json(pkt: &DisconnectPacket, version: ProtocolVersion) -> Value {
    let mut map = Map::new();
    map.insert("cmd".into(), Value::String("disconnect".into()));
    map.insert("reasonCode".into(), Value::from(pkt.reason_code));
    if version == ProtocolVersion::V5 && !pkt.properties.is_empty() {
        map.insert("properties".into(), pkt.properties.to_json());
    }
    Value::Object(map)
}

pub fn packet_to_json(packet: &Packet, version: ProtocolVersion) -> Value {
    match packet {
        Packet::Connect(p) => {
            let mut map = Map::new();
            map.insert("cmd".into(), Value::String("connect".into()));
            map.insert(
                "protocolId".into(),
                Value::String(p.protocol_version.protocol_name().into()),
            );
            map.insert(
                "protocolVersion".into(),
                Value::from(p.protocol_version.level()),
            );
            map.insert("clean".into(), Value::Bool(p.clean_start));
            map.insert("keepalive".into(), Value::from(p.keep_alive));
            map.insert("clientId".into(), Value::String(p.client_id.clone()));
            if p.protocol_version == ProtocolVersion::V5 && !p.properties.is_empty() {
                let mut props = p.properties.to_json();
                if let Some(obj) = props.as_object_mut() {
                    obj.remove("authenticationData");
                }
                if props.as_object().map(|o| !o.is_empty()).unwrap_or(false) {
                    map.insert("properties".into(), props);
                }
            }
            Value::Object(map)
        }
        Packet::Connack(p) => connack_to_json(p, version),
        Packet::Publish(p) => publish_to_json(p, version),
        Packet::Puback(p) => ack_to_json("puback", p.packet_id, p.reason_code, &p.properties, version),
        Packet::Pubrec(p) => ack_to_json("pubrec", p.packet_id, p.reason_code, &p.properties, version),
        Packet::Pubrel(p) => ack_to_json("pubrel", p.packet_id, p.reason_code, &p.properties, version),
        Packet::Pubcomp(p) => ack_to_json("pubcomp", p.packet_id, p.reason_code, &p.properties, version),
        Packet::Subscribe(p) => {
            let subs: Vec<Value> = p
                .subscriptions
                .iter()
                .map(|s| {
                    let mut m = Map::new();
                    m.insert("topic".into(), Value::String(s.topic.clone()));
                    m.insert("qos".into(), Value::from(s.qos));
                    if version == ProtocolVersion::V5 {
                        m.insert("nl".into(), Value::Bool(s.no_local));
                        m.insert("rap".into(), Value::Bool(s.retain_as_published));
                        m.insert("rh".into(), Value::from(s.retain_handling));
                    }
                    Value::Object(m)
                })
                .collect();
            let mut map = Map::new();
            map.insert("cmd".into(), Value::String("subscribe".into()));
            map.insert("messageId".into(), Value::from(p.packet_id));
            map.insert("subscriptions".into(), Value::Array(subs));
            if version == ProtocolVersion::V5 && !p.properties.is_empty() {
                map.insert("properties".into(), p.properties.to_json());
            }
            Value::Object(map)
        }
        Packet::Suback(p) => {
            let mut map = Map::new();
            map.insert("cmd".into(), Value::String("suback".into()));
            map.insert("messageId".into(), Value::from(p.packet_id));
            map.insert(
                "granted".into(),
                Value::Array(p.codes.iter().copied().map(Value::from).collect()),
            );
            if version == ProtocolVersion::V5 && !p.properties.is_empty() {
                map.insert("properties".into(), p.properties.to_json());
            }
            Value::Object(map)
        }
        Packet::Unsubscribe(p) => {
            let mut map = Map::new();
            map.insert("cmd".into(), Value::String("unsubscribe".into()));
            map.insert("messageId".into(), Value::from(p.packet_id));
            map.insert(
                "unsubscriptions".into(),
                Value::Array(p.topics.iter().map(|t| Value::String(t.clone())).collect()),
            );
            if version == ProtocolVersion::V5 && !p.properties.is_empty() {
                map.insert("properties".into(), p.properties.to_json());
            }
            Value::Object(map)
        }
        Packet::Unsuback(p) => {
            let mut map = Map::new();
            map.insert("cmd".into(), Value::String("unsuback".into()));
            map.insert("messageId".into(), Value::from(p.packet_id));
            if version == ProtocolVersion::V5 {
                if !p.codes.is_empty() {
                    map.insert(
                        "granted".into(),
                        Value::Array(p.codes.iter().copied().map(Value::from).collect()),
                    );
                }
                if !p.properties.is_empty() {
                    map.insert("properties".into(), p.properties.to_json());
                }
            }
            Value::Object(map)
        }
        Packet::Pingreq => json!({ "cmd": "pingreq" }),
        Packet::Pingresp => json!({ "cmd": "pingresp" }),
        Packet::Disconnect(p) => disconnect_to_json(p, version),
        Packet::Auth(p) => {
            let mut map = Map::new();
            map.insert("cmd".into(), Value::String("auth".into()));
            map.insert("reasonCode".into(), Value::from(p.reason_code));
            if let Some(method) = &p.properties.authentication_method {
                map.insert(
                    "properties".into(),
                    json!({ "authenticationMethod": method }),
                );
            }
            Value::Object(map)
        }
    }
}

fn ack_to_json(
    cmd: &str,
    packet_id: u16,
    reason_code: u8,
    properties: &crate::mqtt::codec::MqttProperties,
    version: ProtocolVersion,
) -> Value {
    let mut map = Map::new();
    map.insert("cmd".into(), Value::String(cmd.into()));
    map.insert("messageId".into(), Value::from(packet_id));
    if version == ProtocolVersion::V5 {
        map.insert("reasonCode".into(), Value::from(reason_code));
        if !properties.is_empty() {
            map.insert("properties".into(), properties.to_json());
        }
    }
    Value::Object(map)
}

pub fn emit_connect(sink: &dyn EventSink, connection_id: &str, pkt: &ConnackPacket, version: ProtocolVersion) {
    sink.emit(
        "mqtt:connect",
        json!({
            "connectionId": connection_id,
            "connack": connack_to_json(pkt, version),
        }),
    );
}

pub fn emit_message(sink: &dyn EventSink, connection_id: &str, pkt: &PublishPacket, version: ProtocolVersion) {
    sink.emit(
        "mqtt:message",
        json!({
            "connectionId": connection_id,
            "topic": pkt.topic,
            "payloadBase64": BASE64.encode(&pkt.payload),
            "packet": publish_to_json(pkt, version),
        }),
    );
}

pub fn emit_packet_receive(sink: &dyn EventSink, connection_id: &str, pkt: &Packet, version: ProtocolVersion) {
    sink.emit(
        "mqtt:packetreceive",
        json!({
            "connectionId": connection_id,
            "packet": packet_to_json(pkt, version),
        }),
    );
}

pub fn emit_packet_send(sink: &dyn EventSink, connection_id: &str, pkt: &Packet, version: ProtocolVersion) {
    sink.emit(
        "mqtt:packetsend",
        json!({
            "connectionId": connection_id,
            "packet": packet_to_json(pkt, version),
        }),
    );
}

pub fn emit_reconnect(sink: &dyn EventSink, connection_id: &str) {
    sink.emit("mqtt:reconnect", json!({ "connectionId": connection_id }));
}

pub fn emit_close(sink: &dyn EventSink, connection_id: &str, will_reconnect: bool) {
    sink.emit(
        "mqtt:close",
        json!({
            "connectionId": connection_id,
            "willReconnect": will_reconnect,
        }),
    );
}

pub fn emit_offline(sink: &dyn EventSink, connection_id: &str) {
    sink.emit("mqtt:offline", json!({ "connectionId": connection_id }));
}

pub fn emit_disconnect(sink: &dyn EventSink, connection_id: &str, pkt: &DisconnectPacket, version: ProtocolVersion) {
    sink.emit(
        "mqtt:disconnect",
        json!({
            "connectionId": connection_id,
            "packet": disconnect_to_json(pkt, version),
        }),
    );
}

pub fn emit_error(sink: &dyn EventSink, connection_id: &str, message: impl Into<String>) {
    sink.emit(
        "mqtt:error",
        json!({
            "connectionId": connection_id,
            "message": message.into(),
        }),
    );
}
