use chrono::Local;
use rusqlite::types::ValueRef;
use rusqlite::Row;
use serde_json::{json, Map, Value};
use uuid::Uuid;

pub fn now_sqlite_date() -> String {
    Local::now().format("%Y-%m-%d %H:%M:%S:%3f").to_string()
}

pub fn new_uuid() -> String {
    Uuid::new_v4().to_string()
}

pub fn new_subscription_id() -> String {
    format!("scription_{}", Uuid::new_v4())
}

pub fn new_collection_id() -> String {
    format!("collection_{}", Uuid::new_v4())
}

pub fn new_message_id() -> String {
    format!("message_{}", Uuid::new_v4())
}

pub fn new_client_id() -> String {
    let hex = Uuid::new_v4().simple().to_string();
    format!("mqttx_{}", &hex[..8])
}

/// Converts a SQLite cell (integer, text "0"/"1"/"true"/"false", float) into bool.
pub fn sql_val_to_bool(v: ValueRef<'_>) -> bool {
    match v {
        ValueRef::Null => false,
        ValueRef::Integer(i) => i != 0,
        ValueRef::Real(f) => f != 0.0,
        ValueRef::Text(bytes) => {
            let s = std::str::from_utf8(bytes).unwrap_or("");
            !(s.is_empty() || s == "0" || s.eq_ignore_ascii_case("false"))
        }
        ValueRef::Blob(bytes) => !bytes.is_empty() && bytes[0] != 0,
    }
}

pub fn row_bool(row: &Row<'_>, idx: usize) -> rusqlite::Result<bool> {
    Ok(sql_val_to_bool(row.get_ref(idx)?))
}

pub fn row_opt_bool(row: &Row<'_>, idx: usize) -> rusqlite::Result<Option<bool>> {
    let v = row.get_ref(idx)?;
    if matches!(v, ValueRef::Null) {
        Ok(None)
    } else {
        Ok(Some(sql_val_to_bool(v)))
    }
}

pub fn row_i64_from_enum(row: &Row<'_>, idx: usize) -> rusqlite::Result<i64> {
    match row.get_ref(idx)? {
        ValueRef::Integer(i) => Ok(i),
        ValueRef::Real(f) => Ok(f as i64),
        ValueRef::Text(bytes) => Ok(std::str::from_utf8(bytes)
            .ok()
            .and_then(|s| s.trim().parse::<i64>().ok())
            .unwrap_or(0)),
        _ => Ok(0),
    }
}

pub fn row_opt_string_or_blob(row: &Row<'_>, idx: usize) -> rusqlite::Result<Option<String>> {
    match row.get_ref(idx)? {
        ValueRef::Null => Ok(None),
        ValueRef::Text(bytes) => Ok(Some(String::from_utf8_lossy(bytes).into_owned())),
        ValueRef::Blob(bytes) => Ok(Some(String::from_utf8_lossy(bytes).into_owned())),
        ValueRef::Integer(i) => Ok(Some(i.to_string())),
        ValueRef::Real(f) => Ok(Some(f.to_string())),
    }
}

pub fn row_string_or_empty(row: &Row<'_>, idx: usize) -> rusqlite::Result<String> {
    Ok(row_opt_string_or_blob(row, idx)?.unwrap_or_default())
}

pub fn row_opt_i64(row: &Row<'_>, idx: usize) -> rusqlite::Result<Option<i64>> {
    match row.get_ref(idx)? {
        ValueRef::Null => Ok(None),
        ValueRef::Integer(i) => Ok(Some(i)),
        ValueRef::Real(f) => Ok(Some(f as i64)),
        ValueRef::Text(bytes) => Ok(std::str::from_utf8(bytes)
            .ok()
            .and_then(|s| s.trim().parse::<i64>().ok())),
        _ => Ok(None),
    }
}

pub fn row_opt_f64(row: &Row<'_>, idx: usize) -> rusqlite::Result<Option<f64>> {
    match row.get_ref(idx)? {
        ValueRef::Null => Ok(None),
        ValueRef::Real(f) => Ok(Some(f)),
        ValueRef::Integer(i) => Ok(Some(i as f64)),
        ValueRef::Text(bytes) => Ok(std::str::from_utf8(bytes)
            .ok()
            .and_then(|s| s.trim().parse::<f64>().ok())),
        _ => Ok(None),
    }
}

pub fn parse_json_opt(raw: Option<String>) -> Value {
    match raw {
        Some(s) if !s.is_empty() && s != "undefined" && s != "null" => {
            serde_json::from_str::<Value>(&s).unwrap_or(Value::Null)
        }
        _ => Value::Null,
    }
}

pub fn json_opt_string(val: Option<&Value>) -> Option<String> {
    match val {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Object(obj)) => {
            if let Some(b64) = obj.get("$binary").and_then(Value::as_str) {
                if obj.len() == 1 {
                    use base64::engine::general_purpose::STANDARD as BASE64;
                    use base64::Engine;
                    return BASE64
                        .decode(b64.as_bytes())
                        .ok()
                        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
                }
            }
            if obj.get("type").and_then(Value::as_str) == Some("Buffer") {
                if let Some(arr) = obj.get("data").and_then(Value::as_array) {
                    let bytes: Vec<u8> = arr
                        .iter()
                        .filter_map(|v| v.as_u64().map(|n| n as u8))
                        .collect();
                    return Some(String::from_utf8_lossy(&bytes).into_owned());
                }
            }
            serde_json::to_string(obj).ok()
        }
        Some(Value::Array(arr)) => {
            if arr.iter().all(|v| v.as_u64().map(|n| n <= 255).unwrap_or(false)) {
                let bytes: Vec<u8> = arr
                    .iter()
                    .filter_map(|v| v.as_u64().map(|n| n as u8))
                    .collect();
                Some(String::from_utf8_lossy(&bytes).into_owned())
            } else {
                serde_json::to_string(arr).ok()
            }
        }
        Some(other) => Some(other.to_string()),
    }
}

pub fn json_bool(val: Option<&Value>, default: bool) -> bool {
    match val {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().map(|i| i != 0).unwrap_or(default),
        Some(Value::String(s)) => match s.to_ascii_lowercase().as_str() {
            "true" | "1" => true,
            "false" | "0" => false,
            _ => default,
        },
        _ => default,
    }
}

pub fn json_opt_bool(val: Option<&Value>) -> Option<bool> {
    match val {
        None | Some(Value::Null) => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(Value::Number(n)) => n.as_i64().map(|i| i != 0),
        Some(Value::String(s)) => match s.to_ascii_lowercase().as_str() {
            "true" | "1" => Some(true),
            "false" | "0" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

pub fn json_i64(val: Option<&Value>, default: i64) -> i64 {
    match val {
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)).unwrap_or(default),
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(default),
        Some(Value::Bool(b)) => if *b { 1 } else { 0 },
        _ => default,
    }
}

pub fn json_opt_i64(val: Option<&Value>) -> Option<i64> {
    match val {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Some(Value::String(s)) => s.trim().parse::<i64>().ok(),
        Some(Value::Bool(b)) => Some(if *b { 1 } else { 0 }),
        _ => None,
    }
}

pub fn json_opt_f64(val: Option<&Value>) -> Option<f64> {
    match val {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

pub fn json_stringify_opt(val: Option<&Value>) -> Option<String> {
    match val {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            if s.is_empty() || s == "undefined" {
                None
            } else {
                Some(s.clone())
            }
        }
        Some(other) => serde_json::to_string(other).ok(),
    }
}

pub fn opt_str_to_val(v: Option<String>) -> Value {
    v.map(Value::String).unwrap_or(Value::Null)
}

pub fn opt_bool_to_val(v: Option<bool>) -> Value {
    v.map(Value::Bool).unwrap_or(Value::Null)
}

pub fn opt_i64_to_val(v: Option<i64>) -> Value {
    v.map(|n| Value::Number(n.into())).unwrap_or(Value::Null)
}

pub fn prop_val(obj: Option<&Map<String, Value>>, props: Option<&Map<String, Value>>, key: &str) -> Option<Value> {
    if let Some(p) = props {
        if let Some(v) = p.get(key) {
            return Some(v.clone());
        }
    }
    obj.and_then(|o| o.get(key)).cloned()
}

pub const WILL_COLUMNS: &str = "\
    \"id\", \"lastWillTopic\", \"lastWillPayload\", \"lastWillPayloadType\", \
    \"lastWillQos\", \"lastWillRetain\", \"willDelayInterval\", \
    \"payloadFormatIndicator\", \"messageExpiryInterval\", \"contentType\", \
    \"responseTopic\", \"correlationData\", \"userProperties\"";

pub fn row_to_will(row: &Row<'_>, offset: usize) -> rusqlite::Result<Value> {
    let user_props = parse_json_opt(row_opt_string_or_blob(row, offset + 12)?);
    Ok(json!({
        "id": row_string_or_empty(row, offset)?,
        "lastWillTopic": row_string_or_empty(row, offset + 1)?,
        "lastWillPayload": row_string_or_empty(row, offset + 2)?,
        "lastWillPayloadType": row_opt_string_or_blob(row, offset + 3)?.unwrap_or_else(|| "Plaintext".to_string()),
        "lastWillQos": row_i64_from_enum(row, offset + 4)?,
        "lastWillRetain": row_bool(row, offset + 5)?,
        "properties": {
            "willDelayInterval": opt_i64_to_val(row_opt_i64(row, offset + 6)?),
            "payloadFormatIndicator": opt_bool_to_val(row_opt_bool(row, offset + 7)?),
            "messageExpiryInterval": opt_i64_to_val(row_opt_i64(row, offset + 8)?),
            "contentType": opt_str_to_val(row_opt_string_or_blob(row, offset + 9)?),
            "responseTopic": opt_str_to_val(row_opt_string_or_blob(row, offset + 10)?),
            "correlationData": opt_str_to_val(row_opt_string_or_blob(row, offset + 11)?),
            "userProperties": user_props,
        }
    }))
}

pub const SUBSCRIPTION_COLUMNS: &str = "\
    \"id\", \"topic\", \"qos\", \"alias\", \"retain\", \"color\", \"connection_id\", \
    \"createAt\", \"nl\", \"rap\", \"rh\", \"subscriptionIdentifier\", \"userProperties\", \"disabled\"";

pub fn row_to_subscription(row: &Row<'_>, parse_user_props: bool) -> rusqlite::Result<Value> {
    let raw_user_props = row_opt_string_or_blob(row, 12)?;
    let user_props_val = if parse_user_props {
        parse_json_opt(raw_user_props)
    } else {
        opt_str_to_val(raw_user_props)
    };
    Ok(json!({
        "id": row_string_or_empty(row, 0)?,
        "topic": row_string_or_empty(row, 1)?,
        "qos": row_i64_from_enum(row, 2)?,
        "alias": opt_str_to_val(row_opt_string_or_blob(row, 3)?),
        "retain": opt_bool_to_val(row_opt_bool(row, 4)?),
        "color": opt_str_to_val(row_opt_string_or_blob(row, 5)?),
        "connectionId": opt_str_to_val(row_opt_string_or_blob(row, 6)?),
        "createAt": row_string_or_empty(row, 7)?,
        "nl": opt_bool_to_val(row_opt_bool(row, 8)?),
        "rap": opt_bool_to_val(row_opt_bool(row, 9)?),
        "rh": row_i64_from_enum(row, 10)?,
        "subscriptionIdentifier": opt_i64_to_val(row_opt_i64(row, 11)?),
        "userProperties": user_props_val,
        "disabled": row_bool(row, 13)?,
    }))
}

pub const MESSAGE_COLUMNS: &str = "\
    \"id\", \"createAt\", \"out\", \"payload\", \"qos\", \"retain\", \"topic\", \
    \"connection_id\", \"payloadFormatIndicator\", \"messageExpiryInterval\", \
    \"topicAlias\", \"responseTopic\", \"correlationData\", \"userProperties\", \
    \"subscriptionIdentifier\", \"contentType\", \"meta\"";

pub fn row_to_message(row: &Row<'_>, offset: usize) -> rusqlite::Result<Value> {
    let user_props = parse_json_opt(row_opt_string_or_blob(row, offset + 13)?);
    let mut obj = Map::new();
    obj.insert("id".into(), Value::String(row_string_or_empty(row, offset)?));
    obj.insert("createAt".into(), Value::String(row_string_or_empty(row, offset + 1)?));
    obj.insert("out".into(), Value::Bool(row_bool(row, offset + 2)?));
    obj.insert("payload".into(), Value::String(row_string_or_empty(row, offset + 3)?));
    obj.insert("qos".into(), Value::Number(row_i64_from_enum(row, offset + 4)?.into()));
    obj.insert("retain".into(), Value::Bool(row_bool(row, offset + 5)?));
    obj.insert("topic".into(), Value::String(row_string_or_empty(row, offset + 6)?));
    obj.insert("connectionId".into(), opt_str_to_val(row_opt_string_or_blob(row, offset + 7)?));
    obj.insert("meta".into(), opt_str_to_val(row_opt_string_or_blob(row, offset + 16)?));
    obj.insert(
        "properties".into(),
        json!({
            "payloadFormatIndicator": opt_bool_to_val(row_opt_bool(row, offset + 8)?),
            "messageExpiryInterval": opt_i64_to_val(row_opt_i64(row, offset + 9)?),
            "topicAlias": opt_i64_to_val(row_opt_i64(row, offset + 10)?),
            "responseTopic": opt_str_to_val(row_opt_string_or_blob(row, offset + 11)?),
            "correlationData": opt_str_to_val(row_opt_string_or_blob(row, offset + 12)?),
            "subscriptionIdentifier": opt_i64_to_val(row_opt_i64(row, offset + 14)?),
            "contentType": opt_str_to_val(row_opt_string_or_blob(row, offset + 15)?),
            "userProperties": user_props,
        }),
    );
    Ok(Value::Object(obj))
}

pub const CONNECTION_COLUMNS: &str = "\
    \"id\", \"client_id\", \"name\", \"clean\", \"protocol\", \"host\", \"port\", \
    \"keepalive\", \"connectTimeout\", \"reconnect\", \"username\", \"password\", \
    \"path\", \"certType\", \"ssl\", \"mqttVersion\", \"unreadMessageCount\", \
    \"clientIdWithTime\", \"parent_id\", \"orderId\", \"rejectUnauthorized\", \
    \"ca\", \"cert\", \"key\", \"isCollection\", \"createAt\", \"updateAt\", \"willId\", \
    \"sessionExpiryInterval\", \"receiveMaximum\", \"maximumPacketSize\", \
    \"topicAliasMaximum\", \"requestResponseInformation\", \"requestProblemInformation\", \
    \"userProperties\", \"authenticationMethod\", \"authenticationData\", \
    \"pushPropsPayloadFormatIndicator\", \"pushPropsMessageExpiryInterval\", \
    \"pushPropsTopicAlias\", \"pushPropsResponseTopic\", \"pushPropsCorrelationData\", \
    \"pushPropsUserProperties\", \"pushPropsSubscriptionIdentifier\", \"pushPropsContentType\", \
    \"reconnectPeriod\", \"ALPNProtocols\", \"pushMessage\"";

pub fn row_to_connection(row: &Row<'_>, offset: usize) -> rusqlite::Result<(Value, Option<String>, Option<String>, Option<Value>)> {
    let will_id = row_opt_string_or_blob(row, offset + 27)?;
    let user_props = parse_json_opt(row_opt_string_or_blob(row, offset + 34)?);
    let push_msg_raw = row_opt_string_or_blob(row, offset + 47)?;
    let push_message = match push_msg_raw {
        Some(s) if !s.is_empty() => serde_json::from_str::<Value>(&s).ok(),
        _ => None,
    };

    let mut obj = Map::new();
    obj.insert("id".into(), Value::String(row_string_or_empty(row, offset)?));
    obj.insert("clientId".into(), Value::String(row_string_or_empty(row, offset + 1)?));
    obj.insert("name".into(), Value::String(row_string_or_empty(row, offset + 2)?));
    obj.insert("clean".into(), Value::Bool(row_bool(row, offset + 3)?));
    obj.insert("protocol".into(), opt_str_to_val(row_opt_string_or_blob(row, offset + 4)?));
    obj.insert("host".into(), Value::String(row_string_or_empty(row, offset + 5)?));
    obj.insert("port".into(), Value::Number(row_opt_i64(row, offset + 6)?.unwrap_or(1883).into()));
    obj.insert("keepalive".into(), Value::Number(row_opt_i64(row, offset + 7)?.unwrap_or(60).into()));
    obj.insert("connectTimeout".into(), Value::Number(row_opt_i64(row, offset + 8)?.unwrap_or(10).into()));
    obj.insert("reconnect".into(), Value::Bool(row_bool(row, offset + 9)?));
    obj.insert("username".into(), opt_str_to_val(row_opt_string_or_blob(row, offset + 10)?));
    obj.insert("password".into(), opt_str_to_val(row_opt_string_or_blob(row, offset + 11)?));
    obj.insert("path".into(), opt_str_to_val(row_opt_string_or_blob(row, offset + 12)?));
    obj.insert("certType".into(), opt_str_to_val(row_opt_string_or_blob(row, offset + 13)?));
    obj.insert("ssl".into(), Value::Bool(row_bool(row, offset + 14)?));
    obj.insert("mqttVersion".into(), Value::String(row_string_or_empty(row, offset + 15)?));
    obj.insert("unreadMessageCount".into(), Value::Number(row_opt_i64(row, offset + 16)?.unwrap_or(0).into()));
    obj.insert("clientIdWithTime".into(), opt_bool_to_val(row_opt_bool(row, offset + 17)?));
    obj.insert("parentId".into(), opt_str_to_val(row_opt_string_or_blob(row, offset + 18)?));
    obj.insert("orderId".into(), opt_i64_to_val(row_opt_i64(row, offset + 19)?));
    obj.insert("rejectUnauthorized".into(), opt_bool_to_val(row_opt_bool(row, offset + 20)?));
    obj.insert("ca".into(), Value::String(row_string_or_empty(row, offset + 21)?));
    obj.insert("cert".into(), Value::String(row_string_or_empty(row, offset + 22)?));
    obj.insert("key".into(), Value::String(row_string_or_empty(row, offset + 23)?));
    obj.insert("isCollection".into(), Value::Bool(false));
    obj.insert("createAt".into(), Value::String(row_string_or_empty(row, offset + 25)?));
    obj.insert("updateAt".into(), Value::String(row_string_or_empty(row, offset + 26)?));
    obj.insert("reconnectPeriod".into(), Value::Number(row_opt_i64(row, offset + 45)?.unwrap_or(4000).into()));
    obj.insert("ALPNProtocols".into(), opt_str_to_val(row_opt_string_or_blob(row, offset + 46)?));
    obj.insert("messages".into(), Value::Array(Vec::new()));
    obj.insert("subscriptions".into(), Value::Array(Vec::new()));
    obj.insert(
        "properties".into(),
        json!({
            "sessionExpiryInterval": opt_i64_to_val(row_opt_i64(row, offset + 28)?),
            "receiveMaximum": opt_i64_to_val(row_opt_i64(row, offset + 29)?),
            "maximumPacketSize": opt_i64_to_val(row_opt_i64(row, offset + 30)?),
            "topicAliasMaximum": opt_i64_to_val(row_opt_i64(row, offset + 31)?),
            "requestResponseInformation": opt_bool_to_val(row_opt_bool(row, offset + 32)?),
            "requestProblemInformation": opt_bool_to_val(row_opt_bool(row, offset + 33)?),
            "userProperties": user_props,
            "authenticationMethod": opt_str_to_val(row_opt_string_or_blob(row, offset + 35)?),
            "authenticationData": opt_str_to_val(row_opt_string_or_blob(row, offset + 36)?),
        }),
    );

    let push_props_any = !matches!(row.get_ref(offset + 37)?, ValueRef::Null)
        || !matches!(row.get_ref(offset + 38)?, ValueRef::Null)
        || !matches!(row.get_ref(offset + 39)?, ValueRef::Null)
        || !matches!(row.get_ref(offset + 40)?, ValueRef::Null)
        || !matches!(row.get_ref(offset + 41)?, ValueRef::Null)
        || !matches!(row.get_ref(offset + 42)?, ValueRef::Null)
        || !matches!(row.get_ref(offset + 43)?, ValueRef::Null)
        || !matches!(row.get_ref(offset + 44)?, ValueRef::Null);

    let push_props = if push_props_any {
        Some(json!({
            "payloadFormatIndicator": opt_bool_to_val(row_opt_bool(row, offset + 37)?),
            "messageExpiryInterval": opt_i64_to_val(row_opt_i64(row, offset + 38)?),
            "topicAlias": opt_i64_to_val(row_opt_i64(row, offset + 39)?),
            "responseTopic": opt_str_to_val(row_opt_string_or_blob(row, offset + 40)?),
            "correlationData": opt_str_to_val(row_opt_string_or_blob(row, offset + 41)?),
            "userProperties": parse_json_opt(row_opt_string_or_blob(row, offset + 42)?),
            "subscriptionIdentifier": opt_i64_to_val(row_opt_i64(row, offset + 43)?),
            "contentType": opt_str_to_val(row_opt_string_or_blob(row, offset + 44)?),
        }))
    } else {
        None
    };

    let push_props_encoded = push_props.map(|v| serde_json::to_string(&v).unwrap_or_default());
    Ok((Value::Object(obj), will_id, push_props_encoded, push_message))
}

pub const SETTING_COLUMNS: &str = "\
    \"id\", \"width\", \"height\", \"autoCheck\", \"currentLang\", \"currentTheme\", \
    \"maxReconnectTimes\", \"autoResub\", \"syncOsTheme\", \"multiTopics\", \"jsonHighlight\", \
    \"openAIAPIKey\", \"model\", \"enableAgent\", \"logLevel\", \"openAIAPIHost\", \"ignoreQoS0Message\"";

pub fn row_to_setting(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row_string_or_empty(row, 0)?,
        "width": row_opt_i64(row, 1)?.unwrap_or(1025),
        "height": row_opt_i64(row, 2)?.unwrap_or(749),
        "autoCheck": row_bool(row, 3)?,
        "currentLang": row_opt_string_or_blob(row, 4)?.unwrap_or_else(|| "en".to_string()),
        "currentTheme": row_opt_string_or_blob(row, 5)?.unwrap_or_else(|| "light".to_string()),
        "maxReconnectTimes": row_opt_i64(row, 6)?.unwrap_or(10),
        "autoResub": row_bool(row, 7)?,
        "syncOsTheme": row_bool(row, 8)?,
        "multiTopics": row_bool(row, 9)?,
        "jsonHighlight": row_bool(row, 10)?,
        "openAIAPIKey": row_string_or_empty(row, 11)?,
        "model": row_opt_string_or_blob(row, 12)?.unwrap_or_else(|| "gpt-4o".to_string()),
        "enableAgent": row_bool(row, 13)?,
        "logLevel": row_opt_string_or_blob(row, 14)?.unwrap_or_else(|| "info".to_string()),
        "openAIAPIHost": row_opt_string_or_blob(row, 15)?.unwrap_or_else(|| "https://api.openai.com/v1".to_string()),
        "ignoreQoS0Message": row_bool(row, 16)?,
    }))
}

pub const HISTORY_CONNECTION_COLUMNS: &str = "\
    \"id\", \"client_id\", \"name\", \"clean\", \"protocol\", \"host\", \"port\", \
    \"keepalive\", \"connectTimeout\", \"reconnect\", \"username\", \"password\", \
    \"path\", \"certType\", \"ssl\", \"mqttVersion\", \"unreadMessageCount\", \
    \"clientIdWithTime\", \"orderId\", \"rejectUnauthorized\", \"ca\", \"cert\", \"key\", \
    \"createAt\", \"updateAt\", \"lastWillTopic\", \"lastWillPayload\", \"lastWillPayloadType\", \
    \"lastWillQos\", \"lastWillRetain\", \"willDelayInterval\", \"payloadFormatIndicator\", \
    \"messageExpiryInterval\", \"contentType\", \"reconnectPeriod\", \"ALPNProtocols\"";

pub fn row_to_history_connection(row: &Row<'_>) -> rusqlite::Result<Value> {
    let last_will_topic = row_string_or_empty(row, 25)?;
    let last_will_payload = row_string_or_empty(row, 26)?;
    let last_will_payload_type = row_opt_string_or_blob(row, 27)?.unwrap_or_else(|| "Plaintext".to_string());
    let last_will_qos = row_i64_from_enum(row, 28)?;
    let last_will_retain = row_bool(row, 29)?;
    let will_delay = opt_i64_to_val(row_opt_i64(row, 30)?);
    let payload_fmt = opt_bool_to_val(row_opt_bool(row, 31)?);
    let expiry = opt_i64_to_val(row_opt_i64(row, 32)?);
    let content_type = opt_str_to_val(row_opt_string_or_blob(row, 33)?);

    Ok(json!({
        "clientId": row_string_or_empty(row, 1)?,
        "name": row_string_or_empty(row, 2)?,
        "clean": row_bool(row, 3)?,
        "protocol": opt_str_to_val(row_opt_string_or_blob(row, 4)?),
        "host": row_string_or_empty(row, 5)?,
        "port": row_opt_i64(row, 6)?.unwrap_or(1883),
        "keepalive": row_opt_i64(row, 7)?.unwrap_or(60),
        "connectTimeout": row_opt_i64(row, 8)?.unwrap_or(10),
        "reconnect": row_bool(row, 9)?,
        "username": opt_str_to_val(row_opt_string_or_blob(row, 10)?),
        "password": opt_str_to_val(row_opt_string_or_blob(row, 11)?),
        "path": opt_str_to_val(row_opt_string_or_blob(row, 12)?),
        "certType": opt_str_to_val(row_opt_string_or_blob(row, 13)?),
        "ssl": row_bool(row, 14)?,
        "mqttVersion": row_string_or_empty(row, 15)?,
        "unreadMessageCount": row_opt_i64(row, 16)?.unwrap_or(0),
        "clientIdWithTime": opt_bool_to_val(row_opt_bool(row, 17)?),
        "orderId": opt_i64_to_val(row_opt_i64(row, 18)?),
        "rejectUnauthorized": opt_bool_to_val(row_opt_bool(row, 19)?),
        "ca": row_string_or_empty(row, 20)?,
        "cert": row_string_or_empty(row, 21)?,
        "key": row_string_or_empty(row, 22)?,
        "createAt": row_opt_string_or_blob(row, 23)?.unwrap_or_else(now_sqlite_date),
        "updateAt": row_opt_string_or_blob(row, 24)?.unwrap_or_else(now_sqlite_date),
        "reconnectPeriod": row_opt_i64(row, 34)?.unwrap_or(4000),
        "ALPNProtocols": opt_str_to_val(row_opt_string_or_blob(row, 35)?),
        "isCollection": false,
        "messages": [],
        "subscriptions": [],
        "will": {
            "lastWillTopic": last_will_topic,
            "lastWillPayload": last_will_payload,
            "lastWillPayloadType": last_will_payload_type,
            "lastWillQos": last_will_qos,
            "lastWillRetain": last_will_retain,
            "properties": {
                "willDelayInterval": will_delay,
                "payloadFormatIndicator": payload_fmt,
                "messageExpiryInterval": expiry,
                "contentType": content_type,
            }
        }
    }))
}

pub const DASHBOARD_COLUMNS: &str = "\
    \"id\", \"name\", \"description\", \"orderId\", \"globalSettings\", \"createAt\", \"updateAt\"";

pub fn row_to_dashboard(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row_string_or_empty(row, 0)?,
        "name": row_string_or_empty(row, 1)?,
        "description": opt_str_to_val(row_opt_string_or_blob(row, 2)?),
        "orderId": opt_i64_to_val(row_opt_i64(row, 3)?),
        "globalSettings": parse_json_opt(row_opt_string_or_blob(row, 4)?),
        "createAt": row_string_or_empty(row, 5)?,
        "updateAt": row_string_or_empty(row, 6)?,
        "widgets": [],
    }))
}

pub const WIDGET_COLUMNS: &str = "\
    \"id\", \"dashboard_id\", \"x\", \"y\", \"w\", \"h\", \"static\", \
    \"minW\", \"minH\", \"maxW\", \"maxH\", \"type\", \"title\", \"connectionId\", \
    \"topicPattern\", \"valueField\", \"fallbackValue\", \"schemaType\", \"schemaId\", \
    \"schemaMessageName\", \"schemaValidationState\", \"schemaValidationError\", \
    \"widgetOptions\", \"createAt\", \"updateAt\"";

pub fn row_to_widget(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row_string_or_empty(row, 0)?,
        "dashboardId": row_string_or_empty(row, 1)?,
        "x": row_opt_i64(row, 2)?.unwrap_or(0),
        "y": row_opt_i64(row, 3)?.unwrap_or(0),
        "w": row_opt_i64(row, 4)?.unwrap_or(1),
        "h": row_opt_i64(row, 5)?.unwrap_or(1),
        "static": row_bool(row, 6)?,
        "minW": opt_i64_to_val(row_opt_i64(row, 7)?),
        "minH": opt_i64_to_val(row_opt_i64(row, 8)?),
        "maxW": opt_i64_to_val(row_opt_i64(row, 9)?),
        "maxH": opt_i64_to_val(row_opt_i64(row, 10)?),
        "type": row_string_or_empty(row, 11)?,
        "title": opt_str_to_val(row_opt_string_or_blob(row, 12)?),
        "connectionId": opt_str_to_val(row_opt_string_or_blob(row, 13)?),
        "topicPattern": opt_str_to_val(row_opt_string_or_blob(row, 14)?),
        "valueField": opt_str_to_val(row_opt_string_or_blob(row, 15)?),
        "fallbackValue": row_opt_f64(row, 16)?.unwrap_or(0.0),
        "schemaType": opt_str_to_val(row_opt_string_or_blob(row, 17)?),
        "schemaId": opt_str_to_val(row_opt_string_or_blob(row, 18)?),
        "schemaMessageName": opt_str_to_val(row_opt_string_or_blob(row, 19)?),
        "schemaValidationState": opt_str_to_val(row_opt_string_or_blob(row, 20)?),
        "schemaValidationError": opt_str_to_val(row_opt_string_or_blob(row, 21)?),
        "widgetOptions": parse_json_opt(row_opt_string_or_blob(row, 22)?),
        "createAt": row_string_or_empty(row, 23)?,
        "updateAt": row_string_or_empty(row, 24)?,
    }))
}
