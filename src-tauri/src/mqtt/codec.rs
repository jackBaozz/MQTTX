use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{Map, Value};
use std::collections::HashMap;
use thiserror::Error;

pub const MAX_REMAINING_LENGTH: usize = 268_435_455; // 0x0FFF_FFFF

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtocolVersion {
    V3_1 = 3,
    V3_1_1 = 4,
    V5 = 5,
}

impl ProtocolVersion {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            3 => Some(Self::V3_1),
            4 => Some(Self::V3_1_1),
            5 => Some(Self::V5),
            _ => None,
        }
    }

    pub fn protocol_name(self) -> &'static str {
        match self {
            Self::V3_1 => "MQIsdp",
            Self::V3_1_1 | Self::V5 => "MQTT",
        }
    }

    pub fn level(self) -> u8 {
        self as u8
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::V3_1 => "3.1",
            Self::V3_1_1 => "3.1.1",
            Self::V5 => "5.0",
        }
    }
}

#[derive(Debug, Error)]
pub enum CodecError {
    #[error("Malformed variable-byte integer")]
    MalformedVarint,
    #[error("Packet size {0} exceeds maximum allowed {1}")]
    PacketTooLarge(usize, usize),
    #[error("Unexpected end of packet while reading {0}")]
    UnexpectedEof(&'static str),
    #[error("Invalid UTF-8 string: {0}")]
    InvalidUtf8(#[from] std::string::FromUtf8Error),
    #[error("Unsupported protocol name '{0}' or version {1}")]
    UnsupportedProtocol(String, u8),
    #[error("Invalid MQTT packet type: {0}")]
    InvalidPacketType(u8),
    #[error("Invalid fixed header flags 0x{1:x} for packet type {0}")]
    InvalidFlags(u8, u8),
    #[error("Invalid boolean byte 0x{0:02x} for property 0x{1:02x}")]
    InvalidBoolProperty(u8, u8),
    #[error("Unknown MQTT 5.0 property identifier: 0x{0:02x}")]
    UnknownProperty(u8),
    #[error("Invalid QoS level: {0}")]
    InvalidQos(u8),
    #[error("Packet identifier cannot be zero")]
    ZeroPacketId,
    #[error("Trailing bytes ({0}) in packet body")]
    TrailingBytes(usize),
    #[error("String length {0} exceeds u16::MAX")]
    StringTooLong(usize),
    #[error("Binary data length {0} exceeds u16::MAX")]
    BinaryTooLong(usize),
    #[error("Protocol error: {0}")]
    Protocol(&'static str),
}

// ---------------------------------------------------------------------------
// MQTT 5.0 Properties
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MqttProperties {
    pub payload_format_indicator: Option<u8>,
    pub message_expiry_interval: Option<u32>,
    pub content_type: Option<String>,
    pub response_topic: Option<String>,
    pub correlation_data: Option<Vec<u8>>,
    pub subscription_identifiers: Vec<u32>,
    pub session_expiry_interval: Option<u32>,
    pub assigned_client_identifier: Option<String>,
    pub server_keep_alive: Option<u16>,
    pub authentication_method: Option<String>,
    pub authentication_data: Option<Vec<u8>>,
    pub request_problem_information: Option<u8>,
    pub will_delay_interval: Option<u32>,
    pub request_response_information: Option<u8>,
    pub response_information: Option<String>,
    pub server_reference: Option<String>,
    pub reason_string: Option<String>,
    pub receive_maximum: Option<u16>,
    pub topic_alias_maximum: Option<u16>,
    pub topic_alias: Option<u16>,
    pub maximum_qos: Option<u8>,
    pub retain_available: Option<u8>,
    pub user_properties: Vec<(String, String)>,
    pub maximum_packet_size: Option<u32>,
    pub wildcard_subscription_available: Option<u8>,
    pub subscription_identifier_available: Option<u8>,
    pub shared_subscription_available: Option<u8>,
}

impl MqttProperties {
    pub fn is_empty(&self) -> bool {
        self.payload_format_indicator.is_none()
            && self.message_expiry_interval.is_none()
            && self.content_type.is_none()
            && self.response_topic.is_none()
            && self.correlation_data.is_none()
            && self.subscription_identifiers.is_empty()
            && self.session_expiry_interval.is_none()
            && self.assigned_client_identifier.is_none()
            && self.server_keep_alive.is_none()
            && self.authentication_method.is_none()
            && self.authentication_data.is_none()
            && self.request_problem_information.is_none()
            && self.will_delay_interval.is_none()
            && self.request_response_information.is_none()
            && self.response_information.is_none()
            && self.server_reference.is_none()
            && self.reason_string.is_none()
            && self.receive_maximum.is_none()
            && self.topic_alias_maximum.is_none()
            && self.topic_alias.is_none()
            && self.maximum_qos.is_none()
            && self.retain_available.is_none()
            && self.user_properties.is_empty()
            && self.maximum_packet_size.is_none()
            && self.wildcard_subscription_available.is_none()
            && self.subscription_identifier_available.is_none()
            && self.shared_subscription_available.is_none()
    }

    pub fn encode(&self, out: &mut Vec<u8>) -> Result<(), CodecError> {
        let mut body = Vec::new();
        if let Some(v) = self.payload_format_indicator {
            body.push(0x01);
            body.push(if v != 0 { 1 } else { 0 });
        }
        if let Some(v) = self.message_expiry_interval {
            body.push(0x02);
            body.extend_from_slice(&v.to_be_bytes());
        }
        if let Some(v) = &self.content_type {
            body.push(0x03);
            write_string(&mut body, v)?;
        }
        if let Some(v) = &self.response_topic {
            body.push(0x08);
            write_string(&mut body, v)?;
        }
        if let Some(v) = &self.correlation_data {
            body.push(0x09);
            write_binary(&mut body, v)?;
        }
        for id in &self.subscription_identifiers {
            body.push(0x0B);
            encode_varint(&mut body, *id as usize)?;
        }
        if let Some(v) = self.session_expiry_interval {
            body.push(0x11);
            body.extend_from_slice(&v.to_be_bytes());
        }
        if let Some(v) = &self.assigned_client_identifier {
            body.push(0x12);
            write_string(&mut body, v)?;
        }
        if let Some(v) = self.server_keep_alive {
            body.push(0x13);
            body.extend_from_slice(&v.to_be_bytes());
        }
        if let Some(v) = &self.authentication_method {
            body.push(0x15);
            write_string(&mut body, v)?;
        }
        if let Some(v) = &self.authentication_data {
            body.push(0x16);
            write_binary(&mut body, v)?;
        }
        if let Some(v) = self.request_problem_information {
            body.push(0x17);
            body.push(if v != 0 { 1 } else { 0 });
        }
        if let Some(v) = self.will_delay_interval {
            body.push(0x18);
            body.extend_from_slice(&v.to_be_bytes());
        }
        if let Some(v) = self.request_response_information {
            body.push(0x19);
            body.push(if v != 0 { 1 } else { 0 });
        }
        if let Some(v) = &self.response_information {
            body.push(0x1A);
            write_string(&mut body, v)?;
        }
        if let Some(v) = &self.server_reference {
            body.push(0x1C);
            write_string(&mut body, v)?;
        }
        if let Some(v) = &self.reason_string {
            body.push(0x1F);
            write_string(&mut body, v)?;
        }
        if let Some(v) = self.receive_maximum {
            body.push(0x21);
            body.extend_from_slice(&v.to_be_bytes());
        }
        if let Some(v) = self.topic_alias_maximum {
            body.push(0x22);
            body.extend_from_slice(&v.to_be_bytes());
        }
        if let Some(v) = self.topic_alias {
            body.push(0x23);
            body.extend_from_slice(&v.to_be_bytes());
        }
        if let Some(v) = self.maximum_qos {
            body.push(0x24);
            body.push(v);
        }
        if let Some(v) = self.retain_available {
            body.push(0x25);
            body.push(if v != 0 { 1 } else { 0 });
        }
        for (k, v) in &self.user_properties {
            body.push(0x26);
            write_string(&mut body, k)?;
            write_string(&mut body, v)?;
        }
        if let Some(v) = self.maximum_packet_size {
            body.push(0x27);
            body.extend_from_slice(&v.to_be_bytes());
        }
        if let Some(v) = self.wildcard_subscription_available {
            body.push(0x28);
            body.push(if v != 0 { 1 } else { 0 });
        }
        if let Some(v) = self.subscription_identifier_available {
            body.push(0x29);
            body.push(if v != 0 { 1 } else { 0 });
        }
        if let Some(v) = self.shared_subscription_available {
            body.push(0x2A);
            body.push(if v != 0 { 1 } else { 0 });
        }
        encode_varint(out, body.len())?;
        out.extend_from_slice(&body);
        Ok(())
    }

    pub fn decode(cur: &mut Cursor<'_>) -> Result<Self, CodecError> {
        let len = cur.read_varint()?;
        let slice = cur.read_slice(len, "properties")?;
        let mut pcur = Cursor::new(slice);
        let mut props = Self::default();
        while pcur.remaining() > 0 {
            let id = pcur.read_u8("property id")?;
            match id {
                0x01 => props.payload_format_indicator = Some(read_bool_byte(&mut pcur, id)?),
                0x02 => props.message_expiry_interval = Some(pcur.read_u32("messageExpiryInterval")?),
                0x03 => props.content_type = Some(pcur.read_string("contentType")?),
                0x08 => props.response_topic = Some(pcur.read_string("responseTopic")?),
                0x09 => props.correlation_data = Some(pcur.read_binary("correlationData")?),
                0x0B => props.subscription_identifiers.push(pcur.read_varint()? as u32),
                0x11 => props.session_expiry_interval = Some(pcur.read_u32("sessionExpiryInterval")?),
                0x12 => props.assigned_client_identifier = Some(pcur.read_string("assignedClientIdentifier")?),
                0x13 => props.server_keep_alive = Some(pcur.read_u16("serverKeepAlive")?),
                0x15 => props.authentication_method = Some(pcur.read_string("authenticationMethod")?),
                0x16 => props.authentication_data = Some(pcur.read_binary("authenticationData")?),
                0x17 => props.request_problem_information = Some(read_bool_byte(&mut pcur, id)?),
                0x18 => props.will_delay_interval = Some(pcur.read_u32("willDelayInterval")?),
                0x19 => props.request_response_information = Some(read_bool_byte(&mut pcur, id)?),
                0x1A => props.response_information = Some(pcur.read_string("responseInformation")?),
                0x1C => props.server_reference = Some(pcur.read_string("serverReference")?),
                0x1F => props.reason_string = Some(pcur.read_string("reasonString")?),
                0x21 => props.receive_maximum = Some(pcur.read_u16("receiveMaximum")?),
                0x22 => props.topic_alias_maximum = Some(pcur.read_u16("topicAliasMaximum")?),
                0x23 => props.topic_alias = Some(pcur.read_u16("topicAlias")?),
                0x24 => {
                    let v = pcur.read_u8("maximumQoS")?;
                    if v > 1 {
                        return Err(CodecError::InvalidQos(v));
                    }
                    props.maximum_qos = Some(v);
                }
                0x25 => props.retain_available = Some(read_bool_byte(&mut pcur, id)?),
                0x26 => {
                    let k = pcur.read_string("userProperty key")?;
                    let v = pcur.read_string("userProperty value")?;
                    props.user_properties.push((k, v));
                }
                0x27 => props.maximum_packet_size = Some(pcur.read_u32("maximumPacketSize")?),
                0x28 => props.wildcard_subscription_available = Some(read_bool_byte(&mut pcur, id)?),
                0x29 => props.subscription_identifier_available = Some(read_bool_byte(&mut pcur, id)?),
                0x2A => props.shared_subscription_available = Some(read_bool_byte(&mut pcur, id)?),
                other => return Err(CodecError::UnknownProperty(other)),
            }
        }
        Ok(props)
    }

    pub fn to_json(&self) -> Value {
        let mut map = Map::new();
        if let Some(v) = self.payload_format_indicator {
            map.insert("payloadFormatIndicator".into(), Value::Bool(v != 0));
        }
        if let Some(v) = self.message_expiry_interval {
            map.insert("messageExpiryInterval".into(), Value::from(v));
        }
        if let Some(v) = &self.content_type {
            map.insert("contentType".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.response_topic {
            map.insert("responseTopic".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.correlation_data {
            let s = match std::str::from_utf8(v) {
                Ok(text) => text.to_string(),
                Err(_) => BASE64.encode(v),
            };
            map.insert("correlationData".into(), Value::String(s));
        }
        if self.subscription_identifiers.len() == 1 {
            map.insert(
                "subscriptionIdentifier".into(),
                Value::from(self.subscription_identifiers[0]),
            );
        } else if self.subscription_identifiers.len() > 1 {
            map.insert(
                "subscriptionIdentifier".into(),
                Value::Array(
                    self.subscription_identifiers
                        .iter()
                        .copied()
                        .map(Value::from)
                        .collect(),
                ),
            );
        }
        if let Some(v) = self.session_expiry_interval {
            map.insert("sessionExpiryInterval".into(), Value::from(v));
        }
        if let Some(v) = &self.assigned_client_identifier {
            map.insert("assignedClientIdentifier".into(), Value::String(v.clone()));
        }
        if let Some(v) = self.server_keep_alive {
            map.insert("serverKeepAlive".into(), Value::from(v));
        }
        if let Some(v) = &self.authentication_method {
            map.insert("authenticationMethod".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.authentication_data {
            map.insert("authenticationData".into(), Value::String(BASE64.encode(v)));
        }
        if let Some(v) = self.request_problem_information {
            map.insert("requestProblemInformation".into(), Value::Bool(v != 0));
        }
        if let Some(v) = self.will_delay_interval {
            map.insert("willDelayInterval".into(), Value::from(v));
        }
        if let Some(v) = self.request_response_information {
            map.insert("requestResponseInformation".into(), Value::Bool(v != 0));
        }
        if let Some(v) = &self.response_information {
            map.insert("responseInformation".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.server_reference {
            map.insert("serverReference".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.reason_string {
            map.insert("reasonString".into(), Value::String(v.clone()));
        }
        if let Some(v) = self.receive_maximum {
            map.insert("receiveMaximum".into(), Value::from(v));
        }
        if let Some(v) = self.topic_alias_maximum {
            map.insert("topicAliasMaximum".into(), Value::from(v));
        }
        if let Some(v) = self.topic_alias {
            map.insert("topicAlias".into(), Value::from(v));
        }
        if let Some(v) = self.maximum_qos {
            map.insert("maximumQoS".into(), Value::from(v));
        }
        if let Some(v) = self.retain_available {
            map.insert("retainAvailable".into(), Value::Bool(v != 0));
        }
        if !self.user_properties.is_empty() {
            let mut grouped: HashMap<&str, Vec<&str>> = HashMap::new();
            let mut order: Vec<&str> = Vec::new();
            for (k, v) in &self.user_properties {
                if !grouped.contains_key(k.as_str()) {
                    order.push(k.as_str());
                }
                grouped.entry(k.as_str()).or_default().push(v.as_str());
            }
            let mut user_map = Map::new();
            for k in order {
                let vals = &grouped[k];
                if vals.len() == 1 {
                    user_map.insert(k.to_string(), Value::String(vals[0].to_string()));
                } else {
                    user_map.insert(
                        k.to_string(),
                        Value::Array(vals.iter().map(|s| Value::String((*s).to_string())).collect()),
                    );
                }
            }
            map.insert("userProperties".into(), Value::Object(user_map));
        }
        if let Some(v) = self.maximum_packet_size {
            map.insert("maximumPacketSize".into(), Value::from(v));
        }
        if let Some(v) = self.wildcard_subscription_available {
            map.insert("wildcardSubscriptionAvailable".into(), Value::Bool(v != 0));
        }
        if let Some(v) = self.subscription_identifier_available {
            map.insert("subscriptionIdentifierAvailable".into(), Value::Bool(v != 0));
        }
        if let Some(v) = self.shared_subscription_available {
            map.insert("sharedSubscriptionAvailable".into(), Value::Bool(v != 0));
        }
        Value::Object(map)
    }

    pub fn from_json(val: &Value) -> Result<Self, String> {
        let Some(obj) = val.as_object() else {
            return Ok(Self::default());
        };
        let mut p = Self::default();
        p.payload_format_indicator = parse_opt_bool_u8(obj.get("payloadFormatIndicator"));
        p.message_expiry_interval = parse_opt_u32(obj.get("messageExpiryInterval"));
        p.content_type = parse_opt_non_empty_string(obj.get("contentType"));
        p.response_topic = parse_opt_non_empty_string(obj.get("responseTopic"));
        if let Some(v) = obj.get("correlationDataBase64") {
            p.correlation_data = parse_opt_base64(v)?;
        } else if let Some(v) = obj.get("correlationData") {
            p.correlation_data = parse_opt_binary(v)?;
        }
        if let Some(v) = obj.get("subscriptionIdentifier") {
            if let Some(n) = parse_opt_u32(Some(v)) {
                p.subscription_identifiers.push(n);
            } else if let Some(arr) = v.as_array() {
                for item in arr {
                    if let Some(n) = parse_opt_u32(Some(item)) {
                        p.subscription_identifiers.push(n);
                    }
                }
            }
        }
        p.session_expiry_interval = parse_opt_u32(obj.get("sessionExpiryInterval"));
        p.assigned_client_identifier = parse_opt_non_empty_string(obj.get("assignedClientIdentifier"));
        p.server_keep_alive = parse_opt_u16(obj.get("serverKeepAlive"));
        p.authentication_method = parse_opt_non_empty_string(obj.get("authenticationMethod"));
        if let Some(v) = obj.get("authenticationDataBase64") {
            p.authentication_data = parse_opt_base64(v)?;
        } else if let Some(v) = obj.get("authenticationData") {
            p.authentication_data = parse_opt_binary(v)?;
        }
        p.request_problem_information = parse_opt_bool_u8(obj.get("requestProblemInformation"));
        p.will_delay_interval = parse_opt_u32(obj.get("willDelayInterval"));
        p.request_response_information = parse_opt_bool_u8(obj.get("requestResponseInformation"));
        p.response_information = parse_opt_non_empty_string(obj.get("responseInformation"));
        p.server_reference = parse_opt_non_empty_string(obj.get("serverReference"));
        p.reason_string = parse_opt_non_empty_string(obj.get("reasonString"));
        p.receive_maximum = parse_opt_u16(obj.get("receiveMaximum"));
        p.topic_alias_maximum = parse_opt_u16(obj.get("topicAliasMaximum"));
        p.topic_alias = parse_opt_u16(obj.get("topicAlias"));
        p.maximum_qos = parse_opt_u16(obj.get("maximumQoS")).map(|v| v.min(1) as u8);
        p.retain_available = parse_opt_bool_u8(obj.get("retainAvailable"));
        if let Some(up) = obj.get("userProperties") {
            if let Some(map) = up.as_object() {
                for (k, v) in map {
                    match v {
                        Value::String(s) => p.user_properties.push((k.clone(), s.clone())),
                        Value::Array(arr) => {
                            for item in arr {
                                if let Some(s) = item.as_str() {
                                    p.user_properties.push((k.clone(), s.to_string()));
                                }
                            }
                        }
                        Value::Null => {}
                        other => p.user_properties.push((k.clone(), other.to_string())),
                    }
                }
            } else if let Some(arr) = up.as_array() {
                for item in arr {
                    if let (Some(k), Some(v)) = (
                        item.get("key").and_then(Value::as_str),
                        item.get("value").and_then(Value::as_str),
                    ) {
                        p.user_properties.push((k.to_string(), v.to_string()));
                    }
                }
            }
        }
        p.maximum_packet_size = parse_opt_u32(obj.get("maximumPacketSize"));
        p.wildcard_subscription_available = parse_opt_bool_u8(obj.get("wildcardSubscriptionAvailable"));
        p.subscription_identifier_available = parse_opt_bool_u8(obj.get("subscriptionIdentifierAvailable"));
        p.shared_subscription_available = parse_opt_bool_u8(obj.get("sharedSubscriptionAvailable"));
        Ok(p)
    }
}

fn parse_opt_bool_u8(v: Option<&Value>) -> Option<u8> {
    match v? {
        Value::Bool(b) => Some(if *b { 1 } else { 0 }),
        Value::Number(n) => n.as_u64().map(|u| if u != 0 { 1 } else { 0 }),
        _ => None,
    }
}

fn parse_opt_u32(v: Option<&Value>) -> Option<u32> {
    match v? {
        Value::Number(n) => n.as_u64().and_then(|u| u32::try_from(u).ok()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else if let Some(hex) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
                u32::from_str_radix(hex, 16).ok()
            } else {
                trimmed.parse::<u32>().ok()
            }
        }
        _ => None,
    }
}

fn parse_opt_u16(v: Option<&Value>) -> Option<u16> {
    parse_opt_u32(v).and_then(|u| u16::try_from(u).ok())
}

fn parse_opt_non_empty_string(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn parse_opt_base64(v: &Value) -> Result<Option<Vec<u8>>, String> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) if s.is_empty() => Ok(None),
        Value::String(s) => BASE64
            .decode(s)
            .map(Some)
            .map_err(|e| format!("Invalid base64 property value: {}", e)),
        _ => Ok(None),
    }
}

pub fn parse_opt_binary(v: &Value) -> Result<Option<Vec<u8>>, String> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) if s.is_empty() => Ok(None),
        Value::String(s) => Ok(Some(s.as_bytes().to_vec())),
        Value::Array(arr) => {
            let mut bytes = Vec::with_capacity(arr.len());
            for item in arr {
                let n = item
                    .as_u64()
                    .ok_or_else(|| "Binary property array must contain integers 0..=255".to_string())?;
                let b = u8::try_from(n)
                    .map_err(|_| "Binary property array element out of range 0..=255".to_string())?;
                bytes.push(b);
            }
            Ok(Some(bytes))
        }
        Value::Object(obj) => {
            if let Some(b64) = obj.get("$base64").and_then(Value::as_str) {
                if b64.is_empty() {
                    return Ok(None);
                }
                return BASE64
                    .decode(b64)
                    .map(Some)
                    .map_err(|e| format!("Invalid $base64 binary value: {}", e));
            }
            if obj.get("type").and_then(Value::as_str) == Some("Buffer") {
                if let Some(data) = obj.get("data") {
                    return parse_opt_binary(data);
                }
            }
            Ok(None)
        }
        _ => Ok(None),
    }
}

// ---------------------------------------------------------------------------
// Packet structures
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WillMessage {
    pub topic: String,
    pub payload: Vec<u8>,
    pub qos: u8,
    pub retain: bool,
    pub properties: MqttProperties,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectPacket {
    pub protocol_version: ProtocolVersion,
    pub clean_start: bool,
    pub keep_alive: u16,
    pub client_id: String,
    pub will: Option<WillMessage>,
    pub username: Option<String>,
    pub password: Option<Vec<u8>>,
    pub properties: MqttProperties,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnackPacket {
    pub session_present: bool,
    pub code: u8,
    pub properties: MqttProperties,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishPacket {
    pub dup: bool,
    pub qos: u8,
    pub retain: bool,
    pub topic: String,
    pub packet_id: Option<u16>,
    pub payload: Vec<u8>,
    pub properties: MqttProperties,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AckPacket {
    pub packet_id: u16,
    pub reason_code: u8,
    pub properties: MqttProperties,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Subscription {
    pub topic: String,
    pub qos: u8,
    pub no_local: bool,
    pub retain_as_published: bool,
    pub retain_handling: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubscribePacket {
    pub packet_id: u16,
    pub properties: MqttProperties,
    pub subscriptions: Vec<Subscription>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubackPacket {
    pub packet_id: u16,
    pub properties: MqttProperties,
    pub codes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnsubscribePacket {
    pub packet_id: u16,
    pub properties: MqttProperties,
    pub topics: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnsubackPacket {
    pub packet_id: u16,
    pub properties: MqttProperties,
    pub codes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisconnectPacket {
    pub reason_code: u8,
    pub properties: MqttProperties,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthPacket {
    pub reason_code: u8,
    pub properties: MqttProperties,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Packet {
    Connect(ConnectPacket),
    Connack(ConnackPacket),
    Publish(PublishPacket),
    Puback(AckPacket),
    Pubrec(AckPacket),
    Pubrel(AckPacket),
    Pubcomp(AckPacket),
    Subscribe(SubscribePacket),
    Suback(SubackPacket),
    Unsubscribe(UnsubscribePacket),
    Unsuback(UnsubackPacket),
    Pingreq,
    Pingresp,
    Disconnect(DisconnectPacket),
    Auth(AuthPacket),
}

// ---------------------------------------------------------------------------
// Wire encoding / decoding primitives
// ---------------------------------------------------------------------------

pub fn encode_varint(out: &mut Vec<u8>, mut value: usize) -> Result<(), CodecError> {
    if value > MAX_REMAINING_LENGTH {
        return Err(CodecError::PacketTooLarge(value, MAX_REMAINING_LENGTH));
    }
    loop {
        let mut byte = (value % 128) as u8;
        value /= 128;
        if value > 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
    Ok(())
}

/// Attempts to decode a variable-byte integer from `buf`.
/// Returns `Ok(None)` when more bytes are needed.
pub fn try_decode_varint(buf: &[u8]) -> Result<Option<(usize, usize)>, CodecError> {
    let mut multiplier: usize = 1;
    let mut value: usize = 0;
    for i in 0..4 {
        let Some(&byte) = buf.get(i) else {
            return Ok(None);
        };
        if i > 0 && byte == 0 {
            // Non-canonical overlong varint per MQTT 5.0 §1.5.5
            return Err(CodecError::MalformedVarint);
        }
        value += ((byte & 0x7F) as usize) * multiplier;
        if (byte & 0x80) == 0 {
            return Ok(Some((value, i + 1)));
        }
        multiplier *= 128;
    }
    Err(CodecError::MalformedVarint)
}

fn write_string(out: &mut Vec<u8>, s: &str) -> Result<(), CodecError> {
    let bytes = s.as_bytes();
    if bytes.len() > u16::MAX as usize {
        return Err(CodecError::StringTooLong(bytes.len()));
    }
    out.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
    out.extend_from_slice(bytes);
    Ok(())
}

fn write_binary(out: &mut Vec<u8>, b: &[u8]) -> Result<(), CodecError> {
    if b.len() > u16::MAX as usize {
        return Err(CodecError::BinaryTooLong(b.len()));
    }
    out.extend_from_slice(&(b.len() as u16).to_be_bytes());
    out.extend_from_slice(b);
    Ok(())
}

fn read_bool_byte(cur: &mut Cursor<'_>, prop_id: u8) -> Result<u8, CodecError> {
    let b = cur.read_u8("boolean property")?;
    if b > 1 {
        return Err(CodecError::InvalidBoolProperty(b, prop_id));
    }
    Ok(b)
}

pub struct Cursor<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    pub fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    pub fn read_u8(&mut self, ctx: &'static str) -> Result<u8, CodecError> {
        let b = *self.buf.get(self.pos).ok_or(CodecError::UnexpectedEof(ctx))?;
        self.pos += 1;
        Ok(b)
    }

    pub fn read_u16(&mut self, ctx: &'static str) -> Result<u16, CodecError> {
        let s = self.read_slice(2, ctx)?;
        Ok(u16::from_be_bytes([s[0], s[1]]))
    }

    pub fn read_u32(&mut self, ctx: &'static str) -> Result<u32, CodecError> {
        let s = self.read_slice(4, ctx)?;
        Ok(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
    }

    pub fn read_slice(&mut self, len: usize, ctx: &'static str) -> Result<&'a [u8], CodecError> {
        let end = self
            .pos
            .checked_add(len)
            .ok_or(CodecError::UnexpectedEof(ctx))?;
        if end > self.buf.len() {
            return Err(CodecError::UnexpectedEof(ctx));
        }
        let s = &self.buf[self.pos..end];
        self.pos = end;
        Ok(s)
    }

    pub fn read_varint(&mut self) -> Result<usize, CodecError> {
        let (val, consumed) = try_decode_varint(&self.buf[self.pos..])?
            .ok_or(CodecError::UnexpectedEof("varint"))?;
        self.pos += consumed;
        Ok(val)
    }

    pub fn read_binary(&mut self, ctx: &'static str) -> Result<Vec<u8>, CodecError> {
        let len = self.read_u16(ctx)? as usize;
        Ok(self.read_slice(len, ctx)?.to_vec())
    }

    pub fn read_string(&mut self, ctx: &'static str) -> Result<String, CodecError> {
        let bytes = self.read_binary(ctx)?;
        Ok(String::from_utf8(bytes)?)
    }

    pub fn read_rest(&mut self) -> Vec<u8> {
        let s = &self.buf[self.pos..];
        self.pos = self.buf.len();
        s.to_vec()
    }
}

// ---------------------------------------------------------------------------
// Packet encoding
// ---------------------------------------------------------------------------

pub fn encode_packet(packet: &Packet, version: ProtocolVersion) -> Result<Vec<u8>, CodecError> {
    let mut body = Vec::new();
    let header_byte = match packet {
        Packet::Connect(p) => {
            write_string(&mut body, p.protocol_version.protocol_name())?;
            body.push(p.protocol_version.level());

            let mut flags: u8 = 0;
            if p.clean_start {
                flags |= 0x02;
            }
            if let Some(will) = &p.will {
                if will.qos > 2 {
                    return Err(CodecError::InvalidQos(will.qos));
                }
                flags |= 0x04;
                flags |= (will.qos & 0x03) << 3;
                if will.retain {
                    flags |= 0x20;
                }
            }
            if p.password.is_some() {
                flags |= 0x40;
            }
            if p.username.is_some() {
                flags |= 0x80;
            }
            body.push(flags);
            body.extend_from_slice(&p.keep_alive.to_be_bytes());
            if p.protocol_version == ProtocolVersion::V5 {
                p.properties.encode(&mut body)?;
            }
            write_string(&mut body, &p.client_id)?;
            if let Some(will) = &p.will {
                if p.protocol_version == ProtocolVersion::V5 {
                    will.properties.encode(&mut body)?;
                }
                write_string(&mut body, &will.topic)?;
                write_binary(&mut body, &will.payload)?;
            }
            if let Some(u) = &p.username {
                write_string(&mut body, u)?;
            }
            if let Some(pw) = &p.password {
                write_binary(&mut body, pw)?;
            }
            0x10
        }
        Packet::Connack(p) => {
            body.push(if p.session_present { 0x01 } else { 0x00 });
            body.push(p.code);
            if version == ProtocolVersion::V5 {
                p.properties.encode(&mut body)?;
            }
            0x20
        }
        Packet::Publish(p) => {
            if p.qos > 2 {
                return Err(CodecError::InvalidQos(p.qos));
            }
            let mut flags: u8 = (p.qos & 0x03) << 1;
            if p.dup {
                flags |= 0x08;
            }
            if p.retain {
                flags |= 0x01;
            }
            write_string(&mut body, &p.topic)?;
            if p.qos > 0 {
                let id = p.packet_id.ok_or(CodecError::ZeroPacketId)?;
                if id == 0 {
                    return Err(CodecError::ZeroPacketId);
                }
                body.extend_from_slice(&id.to_be_bytes());
            }
            if version == ProtocolVersion::V5 {
                p.properties.encode(&mut body)?;
            }
            body.extend_from_slice(&p.payload);
            0x30 | flags
        }
        Packet::Puback(p) => {
            encode_ack(&mut body, p, version)?;
            0x40
        }
        Packet::Pubrec(p) => {
            encode_ack(&mut body, p, version)?;
            0x50
        }
        Packet::Pubrel(p) => {
            encode_ack(&mut body, p, version)?;
            0x62
        }
        Packet::Pubcomp(p) => {
            encode_ack(&mut body, p, version)?;
            0x70
        }
        Packet::Subscribe(p) => {
            if p.packet_id == 0 {
                return Err(CodecError::ZeroPacketId);
            }
            body.extend_from_slice(&p.packet_id.to_be_bytes());
            if version == ProtocolVersion::V5 {
                p.properties.encode(&mut body)?;
            }
            for sub in &p.subscriptions {
                if sub.qos > 2 {
                    return Err(CodecError::InvalidQos(sub.qos));
                }
                write_string(&mut body, &sub.topic)?;
                let mut opts = sub.qos & 0x03;
                if version == ProtocolVersion::V5 {
                    if sub.no_local {
                        opts |= 0x04;
                    }
                    if sub.retain_as_published {
                        opts |= 0x08;
                    }
                    opts |= (sub.retain_handling & 0x03) << 4;
                }
                body.push(opts);
            }
            0x82
        }
        Packet::Suback(p) => {
            if p.packet_id == 0 {
                return Err(CodecError::ZeroPacketId);
            }
            body.extend_from_slice(&p.packet_id.to_be_bytes());
            if version == ProtocolVersion::V5 {
                p.properties.encode(&mut body)?;
            }
            body.extend_from_slice(&p.codes);
            0x90
        }
        Packet::Unsubscribe(p) => {
            if p.packet_id == 0 {
                return Err(CodecError::ZeroPacketId);
            }
            body.extend_from_slice(&p.packet_id.to_be_bytes());
            if version == ProtocolVersion::V5 {
                p.properties.encode(&mut body)?;
            }
            for topic in &p.topics {
                write_string(&mut body, topic)?;
            }
            0xA2
        }
        Packet::Unsuback(p) => {
            if p.packet_id == 0 {
                return Err(CodecError::ZeroPacketId);
            }
            body.extend_from_slice(&p.packet_id.to_be_bytes());
            if version == ProtocolVersion::V5 {
                p.properties.encode(&mut body)?;
                body.extend_from_slice(&p.codes);
            }
            0xB0
        }
        Packet::Pingreq => 0xC0,
        Packet::Pingresp => 0xD0,
        Packet::Disconnect(p) => {
            if version == ProtocolVersion::V5 && (p.reason_code != 0 || !p.properties.is_empty()) {
                body.push(p.reason_code);
                if !p.properties.is_empty() {
                    p.properties.encode(&mut body)?;
                }
            }
            0xE0
        }
        Packet::Auth(p) => {
            if version != ProtocolVersion::V5 {
                return Err(CodecError::Protocol("AUTH packet is only valid in MQTT 5.0"));
            }
            if p.reason_code != 0 || !p.properties.is_empty() {
                body.push(p.reason_code);
                if !p.properties.is_empty() {
                    p.properties.encode(&mut body)?;
                }
            }
            0xF0
        }
    };

    let mut frame = Vec::with_capacity(1 + 4 + body.len());
    frame.push(header_byte);
    encode_varint(&mut frame, body.len())?;
    frame.extend_from_slice(&body);
    Ok(frame)
}

fn encode_ack(
    body: &mut Vec<u8>,
    p: &AckPacket,
    version: ProtocolVersion,
) -> Result<(), CodecError> {
    if p.packet_id == 0 {
        return Err(CodecError::ZeroPacketId);
    }
    body.extend_from_slice(&p.packet_id.to_be_bytes());
    if version == ProtocolVersion::V5 && (p.reason_code != 0 || !p.properties.is_empty()) {
        body.push(p.reason_code);
        if !p.properties.is_empty() {
            p.properties.encode(body)?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Packet decoding
// ---------------------------------------------------------------------------

/// Attempts to decode one MQTT packet from the front of `buf`.
/// Returns `Ok(None)` if `buf` does not yet hold a complete frame.
pub fn try_decode_packet(
    buf: &[u8],
    version: ProtocolVersion,
    max_packet_size: Option<usize>,
) -> Result<Option<(Packet, usize)>, CodecError> {
    if buf.len() < 2 {
        return Ok(None);
    }
    let header = buf[0];
    let packet_type = header >> 4;
    let flags = header & 0x0F;

    let Some((remaining_len, varint_len)) = try_decode_varint(&buf[1..])? else {
        return Ok(None);
    };
    let total_len = 1 + varint_len + remaining_len;
    if let Some(max_size) = max_packet_size {
        if max_size > 0 && total_len > max_size {
            return Err(CodecError::PacketTooLarge(total_len, max_size));
        }
    }
    if buf.len() < total_len {
        return Ok(None);
    }
    let body = &buf[1 + varint_len..total_len];
    let mut cur = Cursor::new(body);

    let packet = match packet_type {
        1 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(1, flags));
            }
            let proto_name = cur.read_string("protocol name")?;
            let level = cur.read_u8("protocol level")?;
            let pv = match (proto_name.as_str(), level) {
                ("MQIsdp", 3) => ProtocolVersion::V3_1,
                ("MQTT", 4) => ProtocolVersion::V3_1_1,
                ("MQTT", 5) => ProtocolVersion::V5,
                _ => return Err(CodecError::UnsupportedProtocol(proto_name, level)),
            };
            let connect_flags = cur.read_u8("connect flags")?;
            let clean_start = (connect_flags & 0x02) != 0;
            let will_flag = (connect_flags & 0x04) != 0;
            let will_qos = (connect_flags >> 3) & 0x03;
            let will_retain = (connect_flags & 0x20) != 0;
            let password_flag = (connect_flags & 0x40) != 0;
            let username_flag = (connect_flags & 0x80) != 0;
            let keep_alive = cur.read_u16("keep alive")?;
            let properties = if pv == ProtocolVersion::V5 {
                MqttProperties::decode(&mut cur)?
            } else {
                MqttProperties::default()
            };
            let client_id = cur.read_string("client id")?;
            let will = if will_flag {
                if will_qos > 2 {
                    return Err(CodecError::InvalidQos(will_qos));
                }
                let will_props = if pv == ProtocolVersion::V5 {
                    MqttProperties::decode(&mut cur)?
                } else {
                    MqttProperties::default()
                };
                let topic = cur.read_string("will topic")?;
                let payload = cur.read_binary("will payload")?;
                Some(WillMessage {
                    topic,
                    payload,
                    qos: will_qos,
                    retain: will_retain,
                    properties: will_props,
                })
            } else {
                None
            };
            let username = if username_flag {
                Some(cur.read_string("username")?)
            } else {
                None
            };
            let password = if password_flag {
                Some(cur.read_binary("password")?)
            } else {
                None
            };
            Packet::Connect(ConnectPacket {
                protocol_version: pv,
                clean_start,
                keep_alive,
                client_id,
                will,
                username,
                password,
                properties,
            })
        }
        2 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(2, flags));
            }
            let ack_flags = cur.read_u8("connack flags")?;
            let session_present = (ack_flags & 0x01) != 0;
            let code = cur.read_u8("connack code")?;
            let properties = if version == ProtocolVersion::V5 && cur.remaining() > 0 {
                MqttProperties::decode(&mut cur)?
            } else {
                MqttProperties::default()
            };
            Packet::Connack(ConnackPacket {
                session_present,
                code,
                properties,
            })
        }
        3 => {
            let dup = (flags & 0x08) != 0;
            let qos = (flags >> 1) & 0x03;
            let retain = (flags & 0x01) != 0;
            if qos > 2 {
                return Err(CodecError::InvalidQos(qos));
            }
            let topic = cur.read_string("publish topic")?;
            let packet_id = if qos > 0 {
                let id = cur.read_u16("publish packet id")?;
                if id == 0 {
                    return Err(CodecError::ZeroPacketId);
                }
                Some(id)
            } else {
                None
            };
            let properties = if version == ProtocolVersion::V5 {
                MqttProperties::decode(&mut cur)?
            } else {
                MqttProperties::default()
            };
            let payload = cur.read_rest();
            Packet::Publish(PublishPacket {
                dup,
                qos,
                retain,
                topic,
                packet_id,
                payload,
                properties,
            })
        }
        4 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(4, flags));
            }
            Packet::Puback(decode_ack(&mut cur, version)?)
        }
        5 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(5, flags));
            }
            Packet::Pubrec(decode_ack(&mut cur, version)?)
        }
        6 => {
            if flags != 0x02 {
                return Err(CodecError::InvalidFlags(6, flags));
            }
            Packet::Pubrel(decode_ack(&mut cur, version)?)
        }
        7 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(7, flags));
            }
            Packet::Pubcomp(decode_ack(&mut cur, version)?)
        }
        8 => {
            if flags != 0x02 {
                return Err(CodecError::InvalidFlags(8, flags));
            }
            let packet_id = cur.read_u16("subscribe packet id")?;
            if packet_id == 0 {
                return Err(CodecError::ZeroPacketId);
            }
            let properties = if version == ProtocolVersion::V5 {
                MqttProperties::decode(&mut cur)?
            } else {
                MqttProperties::default()
            };
            let mut subscriptions = Vec::new();
            while cur.remaining() > 0 {
                let topic = cur.read_string("subscribe topic")?;
                let opts = cur.read_u8("subscribe options")?;
                let qos = opts & 0x03;
                if qos > 2 {
                    return Err(CodecError::InvalidQos(qos));
                }
                subscriptions.push(Subscription {
                    topic,
                    qos,
                    no_local: (opts & 0x04) != 0,
                    retain_as_published: (opts & 0x08) != 0,
                    retain_handling: (opts >> 4) & 0x03,
                });
            }
            Packet::Subscribe(SubscribePacket {
                packet_id,
                properties,
                subscriptions,
            })
        }
        9 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(9, flags));
            }
            let packet_id = cur.read_u16("suback packet id")?;
            if packet_id == 0 {
                return Err(CodecError::ZeroPacketId);
            }
            let properties = if version == ProtocolVersion::V5 {
                MqttProperties::decode(&mut cur)?
            } else {
                MqttProperties::default()
            };
            let codes = cur.read_rest();
            Packet::Suback(SubackPacket {
                packet_id,
                properties,
                codes,
            })
        }
        10 => {
            if flags != 0x02 {
                return Err(CodecError::InvalidFlags(10, flags));
            }
            let packet_id = cur.read_u16("unsubscribe packet id")?;
            if packet_id == 0 {
                return Err(CodecError::ZeroPacketId);
            }
            let properties = if version == ProtocolVersion::V5 {
                MqttProperties::decode(&mut cur)?
            } else {
                MqttProperties::default()
            };
            let mut topics = Vec::new();
            while cur.remaining() > 0 {
                topics.push(cur.read_string("unsubscribe topic")?);
            }
            Packet::Unsubscribe(UnsubscribePacket {
                packet_id,
                properties,
                topics,
            })
        }
        11 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(11, flags));
            }
            let packet_id = cur.read_u16("unsuback packet id")?;
            if packet_id == 0 {
                return Err(CodecError::ZeroPacketId);
            }
            let properties = if version == ProtocolVersion::V5 && cur.remaining() > 0 {
                MqttProperties::decode(&mut cur)?
            } else {
                MqttProperties::default()
            };
            let codes = if version == ProtocolVersion::V5 {
                cur.read_rest()
            } else {
                Vec::new()
            };
            Packet::Unsuback(UnsubackPacket {
                packet_id,
                properties,
                codes,
            })
        }
        12 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(12, flags));
            }
            Packet::Pingreq
        }
        13 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(13, flags));
            }
            Packet::Pingresp
        }
        14 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(14, flags));
            }
            let (reason_code, properties) = if version == ProtocolVersion::V5 && cur.remaining() > 0 {
                let code = cur.read_u8("disconnect reason code")?;
                let props = if cur.remaining() > 0 {
                    MqttProperties::decode(&mut cur)?
                } else {
                    MqttProperties::default()
                };
                (code, props)
            } else {
                (0, MqttProperties::default())
            };
            Packet::Disconnect(DisconnectPacket {
                reason_code,
                properties,
            })
        }
        15 => {
            if flags != 0 {
                return Err(CodecError::InvalidFlags(15, flags));
            }
            if version != ProtocolVersion::V5 {
                return Err(CodecError::Protocol("AUTH packet is only valid in MQTT 5.0"));
            }
            let (reason_code, properties) = if cur.remaining() > 0 {
                let code = cur.read_u8("auth reason code")?;
                let props = if cur.remaining() > 0 {
                    MqttProperties::decode(&mut cur)?
                } else {
                    MqttProperties::default()
                };
                (code, props)
            } else {
                (0, MqttProperties::default())
            };
            Packet::Auth(AuthPacket {
                reason_code,
                properties,
            })
        }
        other => return Err(CodecError::InvalidPacketType(other)),
    };

    if cur.remaining() > 0 {
        return Err(CodecError::TrailingBytes(cur.remaining()));
    }

    Ok(Some((packet, total_len)))
}

fn decode_ack(cur: &mut Cursor<'_>, version: ProtocolVersion) -> Result<AckPacket, CodecError> {
    let packet_id = cur.read_u16("ack packet id")?;
    if packet_id == 0 {
        return Err(CodecError::ZeroPacketId);
    }
    let (reason_code, properties) = if version == ProtocolVersion::V5 && cur.remaining() > 0 {
        let code = cur.read_u8("ack reason code")?;
        let props = if cur.remaining() > 0 {
            MqttProperties::decode(cur)?
        } else {
            MqttProperties::default()
        };
        (code, props)
    } else {
        (0, MqttProperties::default())
    };
    Ok(AckPacket {
        packet_id,
        reason_code,
        properties,
    })
}

pub fn reason_code_message(version: ProtocolVersion, code: u8) -> &'static str {
    if version != ProtocolVersion::V5 {
        return match code {
            0 => "Connection Accepted",
            1 => "Connection Refused, unacceptable protocol version",
            2 => "Connection Refused, identifier rejected",
            3 => "Connection Refused, Server unavailable",
            4 => "Connection Refused, bad user name or password",
            5 => "Connection Refused, not authorized",
            _ => "Unknown return code",
        };
    }
    match code {
        0x00 => "Success",
        0x01 => "Granted QoS 1",
        0x02 => "Granted QoS 2",
        0x04 => "Disconnect with Will Message",
        0x10 => "No matching subscribers",
        0x11 => "No subscription existed",
        0x18 => "Continue authentication",
        0x19 => "Re-authenticate",
        0x80 => "Unspecified error",
        0x81 => "Malformed Packet",
        0x82 => "Protocol Error",
        0x83 => "Implementation specific error",
        0x84 => "Unsupported Protocol Version",
        0x85 => "Client Identifier not valid",
        0x86 => "Bad User Name or Password",
        0x87 => "Not authorized",
        0x88 => "Server unavailable",
        0x89 => "Server busy",
        0x8A => "Banned",
        0x8B => "Server shutting down",
        0x8C => "Bad authentication method",
        0x8D => "Keep Alive timeout",
        0x8E => "Session taken over",
        0x8F => "Topic Filter invalid",
        0x90 => "Topic Name invalid",
        0x91 => "Packet Identifier in use",
        0x92 => "Packet Identifier not found",
        0x93 => "Receive Maximum exceeded",
        0x94 => "Topic Alias invalid",
        0x95 => "Packet too large",
        0x96 => "Message rate too high",
        0x97 => "Quota exceeded",
        0x98 => "Administrative action",
        0x99 => "Payload format invalid",
        0x9A => "Retain not supported",
        0x9B => "QoS not supported",
        0x9C => "Use another server",
        0x9D => "Server moved",
        0x9E => "Shared Subscriptions not supported",
        0x9F => "Connection rate exceeded",
        0xA0 => "Maximum connect time",
        0xA1 => "Subscription Identifiers not supported",
        0xA2 => "Wildcard Subscriptions not supported",
        _ => "Unknown reason code",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn roundtrip(packet: Packet, version: ProtocolVersion) -> Packet {
        let bytes = encode_packet(&packet, version).expect("encode");
        // Verify incremental decoding returns None for every truncated prefix
        for prefix in 0..bytes.len() {
            assert!(
                try_decode_packet(&bytes[..prefix], version, None)
                    .expect("prefix decode")
                    .is_none(),
                "expected None for prefix len {} of {}",
                prefix,
                bytes.len()
            );
        }
        let (decoded, consumed) = try_decode_packet(&bytes, version, None)
            .expect("decode")
            .expect("complete");
        assert_eq!(consumed, bytes.len());
        decoded
    }

    fn all_v5_properties() -> MqttProperties {
        MqttProperties {
            payload_format_indicator: Some(1),
            message_expiry_interval: Some(120),
            content_type: Some("application/json".into()),
            response_topic: Some("reply/topic".into()),
            correlation_data: Some(vec![0xDE, 0xAD, 0xBE, 0xEF]),
            subscription_identifiers: vec![1, 16_384, 268_435_455],
            session_expiry_interval: Some(0xFFFF_FFFF),
            assigned_client_identifier: Some("assigned-123".into()),
            server_keep_alive: Some(45),
            authentication_method: Some("SCRAM-SHA-256".into()),
            authentication_data: Some(b"auth-bytes".to_vec()),
            request_problem_information: Some(1),
            will_delay_interval: Some(30),
            request_response_information: Some(0),
            response_information: Some("resp/info".into()),
            server_reference: Some("other.broker".into()),
            reason_string: Some("all good".into()),
            receive_maximum: Some(32),
            topic_alias_maximum: Some(10),
            topic_alias: Some(3),
            maximum_qos: Some(1),
            retain_available: Some(1),
            user_properties: vec![
                ("k1".into(), "v1".into()),
                ("k1".into(), "v2".into()),
                ("env".into(), "prod".into()),
            ],
            maximum_packet_size: Some(65_536),
            wildcard_subscription_available: Some(1),
            subscription_identifier_available: Some(1),
            shared_subscription_available: Some(0),
        }
    }

    #[test]
    fn varint_edge_cases() {
        let cases = [
            (0usize, vec![0x00]),
            (127, vec![0x7F]),
            (128, vec![0x80, 0x01]),
            (16_383, vec![0xFF, 0x7F]),
            (16_384, vec![0x80, 0x80, 0x01]),
            (2_097_151, vec![0xFF, 0xFF, 0x7F]),
            (2_097_152, vec![0x80, 0x80, 0x80, 0x01]),
            (268_435_455, vec![0xFF, 0xFF, 0xFF, 0x7F]),
        ];
        for (val, expected) in cases {
            let mut out = Vec::new();
            encode_varint(&mut out, val).unwrap();
            assert_eq!(out, expected);
            let (decoded, used) = try_decode_varint(&out).unwrap().unwrap();
            assert_eq!((decoded, used), (val, expected.len()));
        }
        assert!(encode_varint(&mut Vec::new(), 268_435_456).is_err());
        assert!(matches!(
            try_decode_varint(&[0xFF, 0xFF, 0xFF, 0x80]),
            Err(CodecError::MalformedVarint)
        ));
        assert!(matches!(
            try_decode_varint(&[0x80, 0x00]),
            Err(CodecError::MalformedVarint)
        ));
        assert!(try_decode_varint(&[0x80]).unwrap().is_none());
    }

    #[test]
    fn roundtrip_v31_and_v311_packets() {
        for pv in [ProtocolVersion::V3_1, ProtocolVersion::V3_1_1] {
            let connect = Packet::Connect(ConnectPacket {
                protocol_version: pv,
                clean_start: true,
                keep_alive: 60,
                client_id: "cid-1".into(),
                will: Some(WillMessage {
                    topic: "last/will".into(),
                    payload: vec![0, 1, 2, 255],
                    qos: 1,
                    retain: true,
                    properties: MqttProperties::default(),
                }),
                username: Some("alice".into()),
                password: Some(b"secret".to_vec()),
                properties: MqttProperties::default(),
            });
            assert_eq!(roundtrip(connect, pv), Packet::Connect(ConnectPacket {
                protocol_version: pv,
                clean_start: true,
                keep_alive: 60,
                client_id: "cid-1".into(),
                will: Some(WillMessage {
                    topic: "last/will".into(),
                    payload: vec![0, 1, 2, 255],
                    qos: 1,
                    retain: true,
                    properties: MqttProperties::default(),
                }),
                username: Some("alice".into()),
                password: Some(b"secret".to_vec()),
                properties: MqttProperties::default(),
            }));

            let connack = Packet::Connack(ConnackPacket {
                session_present: pv == ProtocolVersion::V3_1_1,
                code: 0,
                properties: MqttProperties::default(),
            });
            assert_eq!(roundtrip(connack.clone(), pv), connack);

            let pub0 = Packet::Publish(PublishPacket {
                dup: false,
                qos: 0,
                retain: true,
                topic: "a/b".into(),
                packet_id: None,
                payload: b"hello".to_vec(),
                properties: MqttProperties::default(),
            });
            assert_eq!(roundtrip(pub0.clone(), pv), pub0);

            let pub2 = Packet::Publish(PublishPacket {
                dup: true,
                qos: 2,
                retain: false,
                topic: "bin/data".into(),
                packet_id: Some(42),
                payload: vec![0x00, 0xFF, 0x10],
                properties: MqttProperties::default(),
            });
            assert_eq!(roundtrip(pub2.clone(), pv), pub2);

            for ack in [
                Packet::Puback(AckPacket { packet_id: 1, reason_code: 0, properties: MqttProperties::default() }),
                Packet::Pubrec(AckPacket { packet_id: 2, reason_code: 0, properties: MqttProperties::default() }),
                Packet::Pubrel(AckPacket { packet_id: 3, reason_code: 0, properties: MqttProperties::default() }),
                Packet::Pubcomp(AckPacket { packet_id: 4, reason_code: 0, properties: MqttProperties::default() }),
            ] {
                assert_eq!(roundtrip(ack.clone(), pv), ack);
            }

            let sub = Packet::Subscribe(SubscribePacket {
                packet_id: 7,
                properties: MqttProperties::default(),
                subscriptions: vec![
                    Subscription { topic: "t/#".into(), qos: 2, no_local: false, retain_as_published: false, retain_handling: 0 },
                ],
            });
            assert_eq!(roundtrip(sub.clone(), pv), sub);

            let suback = Packet::Suback(SubackPacket {
                packet_id: 7,
                properties: MqttProperties::default(),
                codes: vec![2],
            });
            assert_eq!(roundtrip(suback.clone(), pv), suback);

            let unsub = Packet::Unsubscribe(UnsubscribePacket {
                packet_id: 8,
                properties: MqttProperties::default(),
                topics: vec!["t/#".into(), "x/+".into()],
            });
            assert_eq!(roundtrip(unsub.clone(), pv), unsub);

            let unsuback = Packet::Unsuback(UnsubackPacket {
                packet_id: 8,
                properties: MqttProperties::default(),
                codes: vec![],
            });
            assert_eq!(roundtrip(unsuback.clone(), pv), unsuback);

            assert_eq!(roundtrip(Packet::Pingreq, pv), Packet::Pingreq);
            assert_eq!(roundtrip(Packet::Pingresp, pv), Packet::Pingresp);

            let disc = Packet::Disconnect(DisconnectPacket {
                reason_code: 0,
                properties: MqttProperties::default(),
            });
            assert_eq!(roundtrip(disc.clone(), pv), disc);
        }
    }

    #[test]
    fn roundtrip_v5_all_packets_and_properties() {
        let pv = ProtocolVersion::V5;
        let props = all_v5_properties();

        let connect = Packet::Connect(ConnectPacket {
            protocol_version: pv,
            clean_start: false,
            keep_alive: 30,
            client_id: "".into(),
            will: Some(WillMessage {
                topic: "will/v5".into(),
                payload: b"bye".to_vec(),
                qos: 2,
                retain: false,
                properties: MqttProperties {
                    will_delay_interval: Some(10),
                    payload_format_indicator: Some(1),
                    message_expiry_interval: Some(60),
                    content_type: Some("text/plain".into()),
                    response_topic: Some("will/reply".into()),
                    correlation_data: Some(b"corr".to_vec()),
                    user_properties: vec![("role".into(), "sensor".into())],
                    ..Default::default()
                },
            }),
            username: None,
            password: Some(b"token-only".to_vec()),
            properties: props.clone(),
        });
        assert_eq!(roundtrip(connect.clone(), pv), connect);

        let connack = Packet::Connack(ConnackPacket {
            session_present: true,
            code: 0,
            properties: props.clone(),
        });
        assert_eq!(roundtrip(connack.clone(), pv), connack);

        let publish = Packet::Publish(PublishPacket {
            dup: false,
            qos: 1,
            retain: true,
            topic: "sensors/1".into(),
            packet_id: Some(99),
            payload: b"{\"t\":23.5}".to_vec(),
            properties: props.clone(),
        });
        assert_eq!(roundtrip(publish.clone(), pv), publish);

        let ack_props = MqttProperties {
            reason_string: Some("ok".into()),
            user_properties: vec![("x".into(), "1".into())],
            ..Default::default()
        };
        for ack in [
            Packet::Puback(AckPacket { packet_id: 1, reason_code: 0, properties: MqttProperties::default() }),
            Packet::Puback(AckPacket { packet_id: 2, reason_code: 0x10, properties: ack_props.clone() }),
            Packet::Pubrec(AckPacket { packet_id: 3, reason_code: 0x80, properties: ack_props.clone() }),
            Packet::Pubrel(AckPacket { packet_id: 4, reason_code: 0x92, properties: MqttProperties::default() }),
            Packet::Pubcomp(AckPacket { packet_id: 5, reason_code: 0, properties: ack_props.clone() }),
        ] {
            assert_eq!(roundtrip(ack.clone(), pv), ack);
        }

        let sub = Packet::Subscribe(SubscribePacket {
            packet_id: 10,
            properties: MqttProperties {
                subscription_identifiers: vec![42],
                user_properties: vec![("sub".into(), "yes".into())],
                ..Default::default()
            },
            subscriptions: vec![Subscription {
                topic: "a/+/c".into(),
                qos: 2,
                no_local: true,
                retain_as_published: true,
                retain_handling: 2,
            }],
        });
        assert_eq!(roundtrip(sub.clone(), pv), sub);

        let suback = Packet::Suback(SubackPacket {
            packet_id: 10,
            properties: ack_props.clone(),
            codes: vec![2],
        });
        assert_eq!(roundtrip(suback.clone(), pv), suback);

        let unsub = Packet::Unsubscribe(UnsubscribePacket {
            packet_id: 11,
            properties: ack_props.clone(),
            topics: vec!["a/+/c".into()],
        });
        assert_eq!(roundtrip(unsub.clone(), pv), unsub);

        let unsuback = Packet::Unsuback(UnsubackPacket {
            packet_id: 11,
            properties: ack_props.clone(),
            codes: vec![0x00],
        });
        assert_eq!(roundtrip(unsuback.clone(), pv), unsuback);

        let disc = Packet::Disconnect(DisconnectPacket {
            reason_code: 0x04,
            properties: ack_props.clone(),
        });
        assert_eq!(roundtrip(disc.clone(), pv), disc);

        let auth = Packet::Auth(AuthPacket {
            reason_code: 0x18,
            properties: MqttProperties {
                authentication_method: Some("SCRAM-SHA-256".into()),
                authentication_data: Some(b"client-first".to_vec()),
                ..Default::default()
            },
        });
        assert_eq!(roundtrip(auth.clone(), pv), auth);

        // Minimal v5 ACK with omitted reason code and properties (remaining length == 2)
        let minimal_puback = [0x40, 0x02, 0x00, 0x09];
        let (pkt, used) = try_decode_packet(&minimal_puback, pv, None).unwrap().unwrap();
        assert_eq!(used, 4);
        assert_eq!(
            pkt,
            Packet::Puback(AckPacket {
                packet_id: 9,
                reason_code: 0,
                properties: MqttProperties::default()
            })
        );
    }

    #[test]
    fn properties_json_conversion() {
        let input = json!({
            "payloadFormatIndicator": true,
            "messageExpiryInterval": 60,
            "contentType": "application/json",
            "responseTopic": "resp",
            "correlationData": "abc123",
            "subscriptionIdentifier": 7,
            "sessionExpiryInterval": 0xFFFFFFFFu32,
            "requestProblemInformation": true,
            "requestResponseInformation": false,
            "receiveMaximum": 100,
            "topicAliasMaximum": 16,
            "topicAlias": 2,
            "maximumPacketSize": 4096,
            "userProperties": {
                "a": "1",
                "b": ["x", "y"]
            }
        });
        let props = MqttProperties::from_json(&input).unwrap();
        assert_eq!(props.payload_format_indicator, Some(1));
        assert_eq!(props.correlation_data, Some(b"abc123".to_vec()));
        assert_eq!(props.user_properties.len(), 3);
        let out = props.to_json();
        assert_eq!(out["payloadFormatIndicator"], json!(true));
        assert_eq!(out["correlationData"], json!("abc123"));
        assert_eq!(out["subscriptionIdentifier"], json!(7));
        assert_eq!(out["userProperties"]["a"], json!("1"));
        assert_eq!(out["userProperties"]["b"], json!(["x", "y"]));

        let binary_input = json!({
            "correlationData": { "$base64": BASE64.encode([0x00u8, 0xFE, 0xFF, 0x10]) },
            "authenticationData": { "type": "Buffer", "data": [1, 2, 3, 4] },
        });
        let binary_props = MqttProperties::from_json(&binary_input).unwrap();
        assert_eq!(binary_props.correlation_data, Some(vec![0x00, 0xFE, 0xFF, 0x10]));
        assert_eq!(binary_props.authentication_data, Some(vec![1, 2, 3, 4]));
        assert_eq!(
            MqttProperties::from_json(&json!({ "correlationData": { "$base64": "" } }))
                .unwrap()
                .correlation_data,
            None
        );
    }
}
