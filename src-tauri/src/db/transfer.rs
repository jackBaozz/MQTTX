use crate::crypto::{is_strict_base64, CONNECTION_PACKAGE_FORMAT, CONNECTION_PACKAGE_VERSION};
use crate::db::connection::{
    collection_get_for_export, get_connection_row, update_subscriptions_in_tx, will_save_in_tx,
    write_connection_record_in_tx,
};
use crate::db::models::{
    json_bool, json_i64, json_opt_bool, json_opt_i64, json_opt_string, json_stringify_opt,
    new_client_id, new_collection_id, new_subscription_id, new_uuid, now_sqlite_date,
    opt_i64_to_val, opt_str_to_val, row_to_connection, CONNECTION_COLUMNS,
};
use crate::db::schema::rebuild_closure_table;
use crate::db::viewer::delete_topic_nodes_for_connection_tx;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::{NaiveDateTime, Utc};
use rusqlite::{params, params_from_iter, Connection};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

const CERT_FIELDS: &[&str] = &["ca", "cert", "key"];

fn is_non_empty_id(val: Option<&Value>) -> bool {
    val.and_then(Value::as_str)
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

fn is_valid_message_time(val: &Value) -> bool {
    let Some(s) = val.as_str() else {
        return false;
    };
    if s.len() == 23 {
        if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S:%3f") {
            return dt.format("%Y-%m-%d %H:%M:%S:%3f").to_string() == s;
        }
        false
    } else if s.len() == 19 {
        if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S") {
            return dt.format("%Y-%m-%d %H:%M:%S").to_string() == s;
        }
        false
    } else {
        false
    }
}

fn claim_id(seen: &mut HashSet<String>, val: Option<&Value>, label: &str) -> Result<(), String> {
    let Some(v) = val else {
        return Ok(());
    };
    if v.is_null() {
        return Ok(());
    }
    let Some(id) = v.as_str().filter(|s| !s.trim().is_empty()) else {
        return Err(format!("Invalid or duplicate {}", label));
    };
    if !seen.insert(id.to_string()) {
        return Err(format!("Invalid or duplicate {}", label));
    }
    Ok(())
}

/// Validates legacy connection arrays and flat JSON backups containing collections.
/// Faithful port of `readConnectionBackup` in `src/utils/connectionBackup.ts`.
pub fn read_connection_backup(data: &Value) -> Result<(Vec<Value>, Vec<Value>), String> {
    let Some(records) = data.as_array() else {
        return Err("Backup must be a nonempty array".to_string());
    };
    if records.is_empty() {
        return Err("Backup must be a nonempty array".to_string());
    }

    let mut collections = Vec::new();
    let mut connections = Vec::new();
    let mut ids = HashSet::new();
    let mut msg_ids = HashSet::new();
    let mut sub_ids = HashSet::new();
    let mut will_ids = HashSet::new();

    for record in records {
        let Some(obj) = record.as_object() else {
            return Err("Invalid backup record".to_string());
        };
        if !is_non_empty_id(obj.get("name")) {
            return Err("Invalid backup record".to_string());
        }
        if obj.contains_key("parent") || obj.contains_key("children") || obj.contains_key("connections") {
            return Err("Invalid backup relations".to_string());
        }
        claim_id(&mut ids, obj.get("id"), "backup ID")?;
        if let Some(pid) = obj.get("parentId").filter(|v| !v.is_null()) {
            if !is_non_empty_id(Some(pid)) {
                return Err("Invalid parent ID".to_string());
            }
        }
        if let Some(oid) = obj.get("orderId").filter(|v| !v.is_null()) {
            if oid.as_i64().is_none() {
                return Err("Invalid order ID".to_string());
            }
        }

        match obj.get("isCollection") {
            Some(Value::Bool(true)) => {
                if !is_non_empty_id(obj.get("id")) {
                    return Err("Collection ID is required".to_string());
                }
                collections.push(record.clone());
                continue;
            }
            Some(Value::Bool(false)) | None => {}
            Some(_) => return Err("Invalid record type".to_string()),
        }

        let port = obj.get("port").and_then(Value::as_i64);
        if !is_non_empty_id(obj.get("clientId"))
            || !is_non_empty_id(obj.get("host"))
            || !matches!(port, Some(p) if (1..=65535).contains(&p))
        {
            return Err("Invalid connection settings".to_string());
        }

        let ssl = json_bool(obj.get("ssl"), false);
        let cert_type = obj.get("certType").and_then(Value::as_str).unwrap_or("");
        let ca = obj.get("ca").and_then(Value::as_str).unwrap_or("");
        if (ssl && cert_type.is_empty()) || (cert_type == "self" && ca.is_empty()) {
            return Err("Invalid connection certificate settings".to_string());
        }

        for (key, seen) in [("messages", &mut msg_ids), ("subscriptions", &mut sub_ids)] {
            if let Some(v) = obj.get(key) {
                let Some(arr) = v.as_array() else {
                    return Err(format!("Invalid {}", key));
                };
                for child in arr {
                    let Some(co) = child.as_object() else {
                        return Err(format!("Invalid {} record", key));
                    };
                    if !co.get("topic").map(Value::is_string).unwrap_or(false) {
                        return Err(format!("Invalid {} record", key));
                    }
                    if co.contains_key("connection") {
                        return Err(format!("Invalid {} relation", key));
                    }
                    if key == "messages" {
                        if let Some(ca_val) = co.get("createAt") {
                            if !is_valid_message_time(ca_val) {
                                return Err("Invalid message timestamp".to_string());
                            }
                        }
                    }
                    if let Some(p) = co.get("properties").filter(|v| !v.is_null()) {
                        if !p.is_object() {
                            return Err("Invalid MQTT properties".to_string());
                        }
                    }
                    claim_id(seen, co.get("id"), &format!("{} ID", key))?;
                }
            }
        }

        if let Some(w) = obj.get("will").filter(|v| !v.is_null()) {
            let Some(wo) = w.as_object() else {
                return Err("Invalid will".to_string());
            };
            if wo.contains_key("connection") {
                return Err("Invalid will relation".to_string());
            }
            claim_id(&mut will_ids, wo.get("id"), "will ID")?;
            if let Some(wp) = wo.get("properties").filter(|v| !v.is_null()) {
                if !wp.is_object() {
                    return Err("Invalid MQTT properties".to_string());
                }
            }
        }
        if let Some(cp) = obj.get("properties").filter(|v| !v.is_null()) {
            if !cp.is_object() {
                return Err("Invalid MQTT properties".to_string());
            }
        }
        connections.push(record.clone());
    }

    // Order collections parent-first via BFS; detect missing parents and cycles.
    let by_id: HashMap<String, Value> = collections
        .iter()
        .filter_map(|c| {
            c.get("id")
                .and_then(Value::as_str)
                .map(|id| (id.to_string(), c.clone()))
        })
        .collect();
    let mut children: HashMap<String, Vec<Value>> = HashMap::new();
    let mut ordered: Vec<Value> = collections
        .iter()
        .filter(|c| c.get("parentId").and_then(Value::as_str).unwrap_or("").is_empty())
        .cloned()
        .collect();

    for col in &collections {
        let pid = col.get("parentId").and_then(Value::as_str).unwrap_or("");
        if pid.is_empty() {
            continue;
        }
        if !by_id.contains_key(pid) {
            return Err("Missing collection parent".to_string());
        }
        children.entry(pid.to_string()).or_default().push(col.clone());
    }

    let mut idx = 0;
    while idx < ordered.len() {
        let cid = ordered[idx].get("id").and_then(Value::as_str).unwrap_or("").to_string();
        if let Some(kids) = children.remove(&cid) {
            ordered.extend(kids);
        }
        idx += 1;
    }
    if ordered.len() != collections.len() {
        return Err("Cyclic collection hierarchy".to_string());
    }

    let has_collections = !ordered.is_empty();
    if has_collections {
        for c in &connections {
            let pid = c.get("parentId").and_then(Value::as_str).unwrap_or("");
            if !pid.is_empty() && !by_id.contains_key(pid) {
                return Err("Missing connection parent".to_string());
            }
        }
    }

    let normalized_conns = connections
        .into_iter()
        .map(|mut c| {
            if let Some(obj) = c.as_object_mut() {
                if !has_collections {
                    obj.insert("parentId".into(), Value::Null);
                } else if obj.get("parentId").is_none() {
                    obj.insert("parentId".into(), Value::Null);
                }
            }
            c
        })
        .collect();

    Ok((ordered, normalized_conns))
}

// ---------------------------------------------------------------------------
// Package binary & validation helpers
// ---------------------------------------------------------------------------

fn encode_binary(val: Option<&Value>) -> Result<Value, String> {
    let Some(v) = val else {
        return Ok(Value::Null);
    };
    match v {
        Value::Null => Ok(Value::Null),
        Value::String(s) => Ok(json!({ "$binary": BASE64.encode(s.as_bytes()) })),
        Value::Object(obj) => {
            if obj.len() == 1 {
                if let Some(b64) = obj.get("$binary").and_then(Value::as_str) {
                    if !is_strict_base64(b64) {
                        return Err("Invalid base64 value in $binary field".to_string());
                    }
                    return Ok(json!({ "$binary": b64 }));
                }
            }
            if obj.get("type").and_then(Value::as_str) == Some("Buffer") {
                if let Some(arr) = obj.get("data").and_then(Value::as_array) {
                    let bytes: Vec<u8> = arr
                        .iter()
                        .filter_map(|x| x.as_u64().map(|n| n as u8))
                        .collect();
                    return Ok(json!({ "$binary": BASE64.encode(bytes) }));
                }
            }
            Err("Unsupported binary field value".to_string())
        }
        _ => Err("Unsupported binary field value".to_string()),
    }
}

fn validate_binary_value(val: Option<&Value>, field_name: &str) -> Result<(), String> {
    let Some(v) = val else {
        return Ok(());
    };
    match v {
        Value::Null | Value::String(_) => Ok(()),
        Value::Object(obj) if obj.len() == 1 && obj.get("$binary").map(Value::is_string).unwrap_or(false) => {
            let b64 = obj.get("$binary").and_then(Value::as_str).unwrap_or("");
            if !is_strict_base64(b64) {
                return Err(format!("Invalid base64 in {}", field_name));
            }
            Ok(())
        }
        _ => Err(format!(
            "Invalid binary encoding in {}; expected {{\"$binary\": \"<base64>\"}}",
            field_name
        )),
    }
}

fn decode_binary_to_utf8(val: Option<&Value>, field_name: &str) -> Result<Option<String>, String> {
    let Some(v) = val else {
        return Ok(None);
    };
    match v {
        Value::Null => Ok(None),
        Value::String(s) => Ok(Some(s.clone())),
        Value::Object(obj) if obj.len() == 1 && obj.get("$binary").map(Value::is_string).unwrap_or(false) => {
            let b64 = obj.get("$binary").and_then(Value::as_str).unwrap_or("");
            if !is_strict_base64(b64) {
                return Err(format!("Invalid base64 in {}", field_name));
            }
            let bytes = BASE64
                .decode(b64.as_bytes())
                .map_err(|_| format!("Invalid base64 in {}", field_name))?;
            Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
        }
        _ => Err(format!(
            "Invalid binary encoding in {}; expected {{\"$binary\": \"<base64>\"}}",
            field_name
        )),
    }
}

fn validate_cert_entry(entry: Option<&Value>, label: &str) -> Result<(), String> {
    let Some(v) = entry else {
        return Ok(());
    };
    if v.is_null() {
        return Ok(());
    }
    let Some(obj) = v.as_object() else {
        return Err(format!("Invalid certificate entry: {}", label));
    };
    if !is_non_empty_id(obj.get("fileName")) {
        return Err(format!("Invalid certificate fileName: {}", label));
    }
    if !obj.get("sourcePath").map(Value::is_string).unwrap_or(false) {
        return Err(format!("Invalid certificate sourcePath: {}", label));
    }
    if let Some(c) = obj.get("content").filter(|x| !x.is_null()) {
        let Some(s) = c.as_str() else {
            return Err(format!("Invalid certificate base64 content: {}", label));
        };
        if !is_strict_base64(s) {
            return Err(format!("Invalid certificate base64 content: {}", label));
        }
    }
    if let Some(m) = obj.get("missing") {
        if !m.is_boolean() {
            return Err(format!("Invalid certificate missing flag: {}", label));
        }
    }
    Ok(())
}

fn get_package_conn_key(conn: &Value, index: usize) -> String {
    conn.get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("__idx_{}", index))
}

fn validate_package(pkg: &Value) -> Result<Value, String> {
    let Some(obj) = pkg.as_object() else {
        return Err("Connection package must be an object".to_string());
    };
    if obj.get("format").and_then(Value::as_str) != Some(CONNECTION_PACKAGE_FORMAT) {
        return Err("Unrecognized file format".to_string());
    }
    let fv = obj.get("formatVersion").and_then(Value::as_u64);
    if fv != Some(CONNECTION_PACKAGE_VERSION) {
        return Err(format!(
            "Unsupported connection package version: {}. Please upgrade MQTTX.",
            obj.get("formatVersion").unwrap_or(&Value::Null)
        ));
    }
    let Some(options) = obj.get("options").and_then(Value::as_object) else {
        return Err("Invalid package options".to_string());
    };
    for key in ["includesSecrets", "includesCertificates", "includesDrafts", "encrypted"] {
        if !options.get(key).map(Value::is_boolean).unwrap_or(false) {
            return Err(format!("Invalid package option: options.{}", key));
        }
    }
    if options.get("encrypted").and_then(Value::as_bool) == Some(true) {
        return Err("Connection package is encrypted; decrypt it before validating".to_string());
    }
    if !obj.get("appVersion").map(Value::is_string).unwrap_or(false)
        || !obj.get("exportedAt").map(Value::is_string).unwrap_or(false)
    {
        return Err("Invalid package metadata".to_string());
    }
    let Some(raw_cols) = obj.get("collections").and_then(Value::as_array) else {
        return Err("Invalid package collections or connections".to_string());
    };
    let Some(raw_conns) = obj.get("connections").and_then(Value::as_array) else {
        return Err("Invalid package collections or connections".to_string());
    };
    let Some(counts) = obj.get("counts").and_then(Value::as_object) else {
        return Err("Invalid package counts".to_string());
    };
    for key in ["collections", "connections", "subscriptions"] {
        if counts.get(key).and_then(Value::as_u64).is_none() {
            return Err(format!("Invalid package count: counts.{}", key));
        }
    }
    if let Some(rs) = counts.get("redactedSecrets") {
        if rs.as_u64().is_none() {
            return Err("Invalid package count: counts.redactedSecrets".to_string());
        }
    }

    for (i, c) in raw_conns.iter().enumerate() {
        let Some(co) = c.as_object() else {
            return Err(format!("Invalid connection record at index {}", i));
        };
        let label = co
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("#{}", i));
        if let Some(p) = co.get("properties").filter(|v| !v.is_null()) {
            let Some(po) = p.as_object() else {
                return Err(format!("Invalid properties for connection \"{}\"", label));
            };
            validate_binary_value(
                po.get("authenticationData"),
                &format!("connections[{}].properties.authenticationData", label),
            )?;
        }
        if let Some(w) = co.get("will").filter(|v| !v.is_null()) {
            let Some(wo) = w.as_object() else {
                return Err(format!("Invalid will for connection \"{}\"", label));
            };
            if let Some(wp) = wo.get("properties").filter(|v| !v.is_null()) {
                let Some(wpo) = wp.as_object() else {
                    return Err(format!("Invalid will.properties for connection \"{}\"", label));
                };
                validate_binary_value(
                    wpo.get("correlationData"),
                    &format!("connections[{}].will.properties.correlationData", label),
                )?;
            }
        }
        if let Some(pd) = co.get("publishDraft").filter(|v| !v.is_null()) {
            if !pd.is_object() || !pd.get("topic").map(Value::is_string).unwrap_or(false) {
                return Err(format!("Invalid publishDraft for connection \"{}\"", label));
            }
        }
        if let Some(pp) = co.get("publishProperties").filter(|v| !v.is_null()) {
            let Some(ppo) = pp.as_object() else {
                return Err(format!("Invalid publishProperties for connection \"{}\"", label));
            };
            validate_binary_value(
                ppo.get("correlationData"),
                &format!("connections[{}].publishProperties.correlationData", label),
            )?;
        }
        if let Some(certs) = co.get("certificates").filter(|v| !v.is_null()) {
            let Some(cert_obj) = certs.as_object() else {
                return Err(format!("Invalid certificates for connection \"{}\"", label));
            };
            for field in CERT_FIELDS {
                validate_cert_entry(
                    cert_obj.get(*field),
                    &format!("connections[{}].certificates.{}", label, field),
                )?;
            }
        }
        if let Some(subs) = co.get("subscriptions") {
            if !subs.is_array() {
                return Err(format!("Invalid subscriptions for connection \"{}\"", label));
            }
        }
    }

    let mut combined = Vec::with_capacity(raw_cols.len() + raw_conns.len());
    combined.extend(raw_cols.iter().cloned());
    combined.extend(raw_conns.iter().cloned());

    let (ordered_cols, norm_conns) = if combined.is_empty() {
        (Vec::new(), Vec::new())
    } else {
        let (cols, conns) = read_connection_backup(&Value::Array(combined))?;
        let cleaned = conns
            .into_iter()
            .map(|mut c| {
                if let Some(co) = c.as_object_mut() {
                    co.remove("messages");
                    if co.get("password").is_none() {
                        co.insert("password".into(), Value::Null);
                    }
                    co.insert("unreadMessageCount".into(), Value::Number(0.into()));
                    co.insert("isCollection".into(), Value::Bool(false));
                    if !co.get("subscriptions").map(Value::is_array).unwrap_or(false) {
                        co.insert("subscriptions".into(), Value::Array(Vec::new()));
                    }
                }
                c
            })
            .collect();
        (cols, cleaned)
    };

    let actual_subs: u64 = norm_conns
        .iter()
        .map(|c| {
            c.get("subscriptions")
                .and_then(Value::as_array)
                .map(|a| a.len() as u64)
                .unwrap_or(0)
        })
        .sum();
    let expected_cols = counts.get("collections").and_then(Value::as_u64).unwrap_or(0);
    let expected_conns = counts.get("connections").and_then(Value::as_u64).unwrap_or(0);
    let expected_subs = counts.get("subscriptions").and_then(Value::as_u64).unwrap_or(0);

    if expected_cols != ordered_cols.len() as u64 {
        return Err(format!(
            "Collection count mismatch: expected {}, got {}",
            expected_cols,
            ordered_cols.len()
        ));
    }
    if expected_conns != norm_conns.len() as u64 {
        return Err(format!(
            "Connection count mismatch: expected {}, got {}",
            expected_conns,
            norm_conns.len()
        ));
    }
    if expected_subs != actual_subs {
        return Err(format!(
            "Subscription count mismatch: expected {}, got {}",
            expected_subs, actual_subs
        ));
    }

    let mut out_counts = json!({
        "collections": ordered_cols.len(),
        "connections": norm_conns.len(),
        "subscriptions": actual_subs,
    });
    if let Some(rs) = counts.get("redactedSecrets") {
        out_counts["redactedSecrets"] = rs.clone();
    }

    Ok(json!({
        "format": CONNECTION_PACKAGE_FORMAT,
        "formatVersion": CONNECTION_PACKAGE_VERSION,
        "appVersion": obj["appVersion"],
        "exportedAt": obj["exportedAt"],
        "counts": out_counts,
        "options": {
            "includesSecrets": options["includesSecrets"],
            "includesCertificates": options["includesCertificates"],
            "includesDrafts": options["includesDrafts"],
            "encrypted": false,
        },
        "collections": ordered_cols,
        "connections": norm_conns,
    }))
}

fn collect_ancestor_collection_ids(
    collections: &[Value],
    connections: &[Value],
) -> HashSet<String> {
    let by_id: HashMap<&str, Option<&str>> = collections
        .iter()
        .filter_map(|c| {
            let id = c.get("id").and_then(Value::as_str)?;
            let pid = c.get("parentId").and_then(Value::as_str).filter(|s| !s.is_empty());
            Some((id, pid))
        })
        .collect();
    let mut needed = HashSet::new();
    for conn in connections {
        let mut cursor = conn.get("parentId").and_then(Value::as_str).filter(|s| !s.is_empty());
        while let Some(cid) = cursor {
            if !needed.insert(cid.to_string()) {
                break;
            }
            cursor = by_id.get(cid).copied().flatten();
        }
    }
    needed
}

fn order_collections_parent_first(collections: Vec<Value>) -> Vec<Value> {
    let by_id: HashSet<String> = collections
        .iter()
        .filter_map(|c| c.get("id").and_then(Value::as_str).map(ToOwned::to_owned))
        .collect();
    let mut children: HashMap<String, Vec<Value>> = HashMap::new();
    let mut ordered = Vec::new();
    for col in collections {
        let pid = col.get("parentId").and_then(Value::as_str).unwrap_or("");
        if pid.is_empty() || !by_id.contains(pid) {
            ordered.push(col);
        } else {
            children.entry(pid.to_string()).or_default().push(col);
        }
    }
    let mut i = 0;
    while i < ordered.len() {
        let id = ordered[i].get("id").and_then(Value::as_str).unwrap_or("").to_string();
        if let Some(kids) = children.remove(&id) {
            ordered.extend(kids);
        }
        i += 1;
    }
    ordered
}

fn sanitize_cert_file_name(file_name: &str, field: &str) -> String {
    let normalized = file_name.replace('\\', "/");
    let base = normalized.rsplit('/').next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if (c as u32) < 0x20 || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        format!("{}.pem", field)
    } else {
        cleaned
    }
}

fn managed_certs_root(db_path: &Path) -> PathBuf {
    db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.join("certs"))
        .unwrap_or_else(|| {
            dirs::home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join(".mqttx")
                .join("certs")
        })
}

fn read_single_cert(source_path: &str, file_name: &str) -> Value {
    match fs::read(source_path) {
        Ok(bytes) => json!({
            "fileName": file_name,
            "content": BASE64.encode(bytes),
            "sourcePath": source_path,
        }),
        Err(_) => json!({
            "fileName": file_name,
            "content": null,
            "sourcePath": source_path,
            "missing": true,
        }),
    }
}

// ---------------------------------------------------------------------------
// buildConnectionPackage
// ---------------------------------------------------------------------------

pub fn build_connection_package(
    conn: &Connection,
    connection_ids: Option<&Value>,
    options: Option<&Value>,
) -> Result<Value, String> {
    let opts = options.and_then(Value::as_object);
    let include_secrets = opts
        .and_then(|o| json_opt_bool(o.get("includeSecrets")))
        .unwrap_or(true);
    let include_certs = opts
        .and_then(|o| json_opt_bool(o.get("includeCertificates")))
        .unwrap_or(true);
    let include_drafts = opts
        .and_then(|o| json_opt_bool(o.get("includeDrafts")))
        .unwrap_or(true);

    let filter_ids: Option<Vec<String>> = match connection_ids {
        Some(Value::Array(arr)) => Some(
            arr.iter()
                .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                .collect(),
        ),
        _ => None,
    };

    if let Some(ref ids) = filter_ids {
        if ids.is_empty() {
            let mut counts = json!({
                "collections": 0,
                "connections": 0,
                "subscriptions": 0,
            });
            if !include_secrets {
                counts["redactedSecrets"] = json!(0);
            }
            return Ok(json!({
                "format": CONNECTION_PACKAGE_FORMAT,
                "formatVersion": CONNECTION_PACKAGE_VERSION,
                "appVersion": env!("CARGO_PKG_VERSION"),
                "exportedAt": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                "counts": counts,
                "options": {
                    "includesSecrets": include_secrets,
                    "includesCertificates": include_certs,
                    "includesDrafts": include_drafts,
                    "encrypted": false,
                },
                "collections": [],
                "connections": [],
            }));
        }
    }

    let raw_conns: Vec<(String, Option<String>, Option<Value>)> = match filter_ids {
        Some(ref ids) => {
            let mut found = Vec::new();
            for chunk in ids.chunks(999) {
                let ph = std::iter::repeat("?").take(chunk.len()).collect::<Vec<_>>().join(",");
                let sql = format!(
                    "SELECT {} FROM \"ConnectionEntity\" WHERE \"id\" IN ({})",
                    CONNECTION_COLUMNS, ph
                );
                let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
                let iter = stmt
                    .query_map(params_from_iter(chunk.iter()), |r| {
                        let (m, _, pp, pm) = row_to_connection(r, 0)?;
                        let id = m.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                        Ok((id, pp, pm))
                    })
                    .map_err(|err| err.to_string())?;
                for item in iter {
                    found.push(item.map_err(|err| err.to_string())?);
                }
            }
            found
        }
        None => {
            let sql = format!("SELECT {} FROM \"ConnectionEntity\"", CONNECTION_COLUMNS);
            let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
            let iter = stmt
                .query_map([], |r| {
                    let (m, _, pp, pm) = row_to_connection(r, 0)?;
                    let id = m.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                    Ok((id, pp, pm))
                })
                .map_err(|err| err.to_string())?;
            iter.collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?
        }
    };

    let all_collections = collection_get_for_export(conn, None)?;
    let mut redacted_secrets = 0u64;
    let mut pkg_connections = Vec::with_capacity(raw_conns.len());
    let mut total_subs = 0u64;

    for (cid, push_props_json, push_msg) in raw_conns {
        let Some(mut model) = get_connection_row(conn, &cid, true, true)? else {
            continue;
        };
        let Some(obj) = model.as_object_mut() else {
            continue;
        };
        obj.remove("messages");
        obj.insert("unreadMessageCount".into(), Value::Number(0.into()));
        obj.insert("isCollection".into(), Value::Bool(false));

        // Password redaction
        let pw = obj.get("password").and_then(Value::as_str).unwrap_or("").to_string();
        if !include_secrets {
            if !pw.is_empty() {
                redacted_secrets += 1;
            }
            obj.insert("password".into(), Value::Null);
        } else if obj.get("password").is_none() {
            obj.insert("password".into(), Value::Null);
        }

        // Properties authenticationData encoding / redaction
        if let Some(Value::Object(props)) = obj.get_mut("properties") {
            let auth_data = props.get("authenticationData").cloned();
            if !include_secrets {
                if let Some(Value::String(ref s)) = auth_data {
                    if !s.is_empty() {
                        redacted_secrets += 1;
                    }
                }
                props.insert("authenticationData".into(), Value::Null);
            } else {
                props.insert("authenticationData".into(), encode_binary(auth_data.as_ref())?);
            }
        }

        // Strip will id and encode correlationData
        if let Some(Value::Object(will)) = obj.get_mut("will") {
            will.remove("id");
            if let Some(Value::Object(wp)) = will.get_mut("properties") {
                let cd = wp.get("correlationData").cloned();
                wp.insert("correlationData".into(), encode_binary(cd.as_ref())?);
            }
        }

        // Strip subscription id & connectionId
        if let Some(Value::Array(subs)) = obj.get_mut("subscriptions") {
            for s in subs.iter_mut() {
                if let Some(so) = s.as_object_mut() {
                    so.remove("id");
                    so.remove("connectionId");
                }
            }
            total_subs += subs.len() as u64;
        } else {
            obj.insert("subscriptions".into(), Value::Array(Vec::new()));
        }

        // Drafts & publish properties
        if include_drafts {
            if let Some(pm) = push_msg {
                obj.insert("publishDraft".into(), pm);
            }
            if let Some(pp_raw) = push_props_json {
                if let Ok(mut pp_val) = serde_json::from_str::<Value>(&pp_raw) {
                    if let Some(ppo) = pp_val.as_object_mut() {
                        let cd = ppo.get("correlationData").cloned();
                        ppo.insert("correlationData".into(), encode_binary(cd.as_ref())?);
                    }
                    obj.insert("publishProperties".into(), pp_val);
                }
            }
        }

        // Certificates embedding
        if include_certs {
            let ca = obj.get("ca").and_then(Value::as_str).unwrap_or("").to_string();
            let cert = obj.get("cert").and_then(Value::as_str).unwrap_or("").to_string();
            let key = obj.get("key").and_then(Value::as_str).unwrap_or("").to_string();
            if !ca.is_empty() || !cert.is_empty() || !key.is_empty() {
                let mut cert_map = Map::new();
                for (field, src) in [("ca", ca), ("cert", cert), ("key", key)] {
                    if src.is_empty() {
                        cert_map.insert(field.into(), Value::Null);
                        continue;
                    }
                    let file_name = src.replace('\\', "/").rsplit('/').next().unwrap_or(&src).to_string();
                    if !include_secrets && field == "key" {
                        // Match TS: key content redacted without inflating count if already absent.
                        let entry = read_single_cert(&src, &file_name);
                        if entry.get("content").and_then(Value::as_str).is_some() {
                            redacted_secrets += 1;
                        }
                        cert_map.insert(
                            field.into(),
                            json!({
                                "fileName": file_name,
                                "content": null,
                                "sourcePath": src,
                            }),
                        );
                    } else {
                        cert_map.insert(field.into(), read_single_cert(&src, &file_name));
                    }
                }
                obj.insert("certificates".into(), Value::Object(cert_map));
            }
        }

        pkg_connections.push(model);
    }

    let selected_cols = if filter_ids.is_none() {
        order_collections_parent_first(all_collections)
    } else {
        let needed = collect_ancestor_collection_ids(&all_collections, &pkg_connections);
        let filtered = all_collections
            .into_iter()
            .filter(|c| {
                c.get("id")
                    .and_then(Value::as_str)
                    .map(|id| needed.contains(id))
                    .unwrap_or(false)
            })
            .collect();
        order_collections_parent_first(filtered)
    };

    let mut counts = json!({
        "collections": selected_cols.len(),
        "connections": pkg_connections.len(),
        "subscriptions": total_subs,
    });
    if !include_secrets {
        counts["redactedSecrets"] = json!(redacted_secrets);
    }

    Ok(json!({
        "format": CONNECTION_PACKAGE_FORMAT,
        "formatVersion": CONNECTION_PACKAGE_VERSION,
        "appVersion": env!("CARGO_PKG_VERSION"),
        "exportedAt": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "counts": counts,
        "options": {
            "includesSecrets": include_secrets,
            "includesCertificates": include_certs,
            "includesDrafts": include_drafts,
            "encrypted": false,
        },
        "collections": selected_cols,
        "connections": pkg_connections,
    }))
}

// ---------------------------------------------------------------------------
// Matching, planning, and previewImport
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct LocalConnSnap {
    id: String,
    name: String,
    host: String,
    port: i64,
    client_id: String,
}

struct LocalIndex {
    by_id: HashMap<String, LocalConnSnap>,
    by_name: HashMap<String, LocalConnSnap>,
    by_endpoint: HashMap<String, LocalConnSnap>,
    taken_ids: HashSet<String>,
    taken_names: HashSet<String>,
    active_ids: HashSet<String>,
    collection_ids: HashSet<String>,
    connection_ids: HashSet<String>,
}

fn endpoint_key(host: &str, port: i64, client_id: &str) -> String {
    format!("{}:{}\0{}", host, port, client_id)
}

fn load_local_index(conn: &Connection, active_ids: &[String]) -> Result<LocalIndex, String> {
    let mut c_stmt = conn
        .prepare("SELECT \"id\", \"name\", \"host\", \"port\", \"client_id\" FROM \"ConnectionEntity\"")
        .map_err(|err| err.to_string())?;
    let conns: Vec<LocalConnSnap> = c_stmt
        .query_map([], |r| {
            Ok(LocalConnSnap {
                id: r.get(0)?,
                name: r.get(1)?,
                host: r.get(2)?,
                port: r.get(3)?,
                client_id: r.get(4)?,
            })
        })
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;

    let mut col_stmt = conn
        .prepare("SELECT \"id\" FROM \"CollectionEntity\"")
        .map_err(|err| err.to_string())?;
    let col_ids: HashSet<String> = col_stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|err| err.to_string())?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(|err| err.to_string())?;

    let mut by_id = HashMap::new();
    let mut by_name = HashMap::new();
    let mut by_endpoint = HashMap::new();
    let mut taken_ids = col_ids.clone();
    let mut taken_names = HashSet::new();
    let mut connection_ids = HashSet::new();

    for snap in conns {
        connection_ids.insert(snap.id.clone());
        taken_ids.insert(snap.id.clone());
        taken_names.insert(snap.name.clone());
        by_id.insert(snap.id.clone(), snap.clone());
        by_name.entry(snap.name.clone()).or_insert_with(|| snap.clone());
        if !snap.client_id.is_empty() {
            let ek = endpoint_key(&snap.host, snap.port, &snap.client_id);
            by_endpoint.entry(ek).or_insert(snap);
        }
    }

    Ok(LocalIndex {
        by_id,
        by_name,
        by_endpoint,
        taken_ids,
        taken_names,
        active_ids: active_ids.iter().cloned().collect(),
        collection_ids: col_ids,
        connection_ids,
    })
}

fn resolve_match<'a>(rec: &Value, index: &'a LocalIndex) -> Option<(&'a LocalConnSnap, &'static str)> {
    if let Some(id) = rec.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        if let Some(target) = index.by_id.get(id) {
            return Some((target, "id"));
        }
    }
    if let Some(name) = rec.get("name").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        if let Some(target) = index.by_name.get(name) {
            return Some((target, "name"));
        }
    }
    let client_id = rec.get("clientId").and_then(Value::as_str).unwrap_or("");
    if !client_id.is_empty() {
        let host = rec.get("host").and_then(Value::as_str).unwrap_or("");
        let port = json_i64(rec.get("port"), 1883);
        let ek = endpoint_key(host, port, client_id);
        if let Some(target) = index.by_endpoint.get(&ek) {
            return Some((target, "host-port-clientId"));
        }
    }
    None
}

fn make_unique_name(name: &str, taken: &HashSet<String>) -> String {
    if !taken.contains(name) {
        return name.to_string();
    }
    let mut suffix = 2usize;
    loop {
        let candidate = format!("{} ({})", name, suffix);
        if !taken.contains(&candidate) {
            return candidate;
        }
        suffix += 1;
    }
}

fn next_unique_id(taken: &HashSet<String>, gen: fn() -> String) -> String {
    loop {
        let c = gen();
        if !taken.contains(&c) {
            return c;
        }
    }
}

fn get_cert_warnings(conn: &Value, pkg: &Value) -> Vec<&'static str> {
    if conn.get("certType").and_then(Value::as_str) != Some("self") {
        return Vec::new();
    }
    let includes_certs = pkg
        .get("options")
        .and_then(|o| o.get("includesCertificates"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let Some(certs) = conn.get("certificates").and_then(Value::as_object) else {
        return vec!["certificate-not-embedded"];
    };
    if !includes_certs {
        return vec!["certificate-not-embedded"];
    }
    for field in CERT_FIELDS {
        if certs
            .get(*field)
            .and_then(|e| e.get("missing"))
            .and_then(Value::as_bool)
            == Some(true)
        {
            return vec!["missing-certificate"];
        }
    }
    for field in CERT_FIELDS {
        let path_val = conn.get(*field).and_then(Value::as_str).unwrap_or("");
        if !path_val.is_empty() {
            let has_content = certs
                .get(*field)
                .and_then(|e| e.get("content"))
                .and_then(Value::as_str)
                .is_some();
            if !has_content {
                return vec!["certificate-not-embedded"];
            }
        }
    }
    Vec::new()
}

pub fn preview_import(
    conn: &Connection,
    pkg: &Value,
    mode: &str,
    options: Option<&Value>,
) -> Result<Value, String> {
    let validated = validate_package(pkg)?;
    let opts = options.and_then(Value::as_object);
    let active_ids: Vec<String> = opts
        .and_then(|o| o.get("activeConnectionIds"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(ToOwned::to_owned)).collect())
        .unwrap_or_default();
    let selection: Option<HashSet<String>> = opts
        .and_then(|o| o.get("selectedIds"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(ToOwned::to_owned)).collect());

    let index = load_local_index(conn, &active_ids)?;
    let mut working_names = index.taken_names.clone();
    let mut claimed = HashSet::new();
    let includes_secrets = validated["options"]["includesSecrets"].as_bool().unwrap_or(true);

    let mut rows = Vec::new();
    if let Some(conns) = validated.get("connections").and_then(Value::as_array) {
        for (i, c) in conns.iter().enumerate() {
            let source_id = get_package_conn_key(c, i);
            let is_selected = selection.as_ref().map(|s| s.contains(&source_id)).unwrap_or(true);
            let name = c.get("name").and_then(Value::as_str).unwrap_or("");
            let host = c.get("host").and_then(Value::as_str).unwrap_or("");
            let port = json_i64(c.get("port"), 1883);
            let client_id = c.get("clientId").and_then(Value::as_str).unwrap_or("");
            let sub_count = c.get("subscriptions").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
            let parent_id = c.get("parentId").cloned().unwrap_or(Value::Null);

            let mut warnings: Vec<&str> = Vec::new();
            if !includes_secrets {
                warnings.push("redacted-secrets");
            }
            warnings.extend(get_cert_warnings(c, &validated));

            if !is_selected {
                if mode == "overwrite" {
                    if let Some((target, reason)) = resolve_match(c, &index) {
                        warnings.push("existing-connection");
                        rows.push(json!({
                            "sourceId": source_id,
                            "targetId": target.id,
                            "name": name,
                            "resolvedName": name,
                            "host": host,
                            "port": port,
                            "clientId": client_id,
                            "subscriptionCount": sub_count,
                            "parentId": parent_id,
                            "action": "skip",
                            "matchReason": reason,
                            "warnings": warnings,
                            "selected": false,
                        }));
                        continue;
                    }
                }
                rows.push(json!({
                    "sourceId": source_id,
                    "name": name,
                    "resolvedName": name,
                    "host": host,
                    "port": port,
                    "clientId": client_id,
                    "subscriptionCount": sub_count,
                    "parentId": parent_id,
                    "action": "skip",
                    "matchReason": null,
                    "warnings": warnings,
                    "selected": false,
                }));
                continue;
            }

            if mode == "overwrite" {
                if let Some((target, reason)) = resolve_match(c, &index) {
                    if claimed.insert(target.id.clone()) {
                        if index.active_ids.contains(&target.id) {
                            warnings.push("active-connection");
                            rows.push(json!({
                                "sourceId": source_id,
                                "targetId": target.id,
                                "name": name,
                                "resolvedName": name,
                                "host": host,
                                "port": port,
                                "clientId": client_id,
                                "subscriptionCount": sub_count,
                                "parentId": parent_id,
                                "action": "blocked",
                                "matchReason": reason,
                                "warnings": warnings,
                                "selected": true,
                            }));
                            continue;
                        }
                        warnings.push("existing-connection");
                        rows.push(json!({
                            "sourceId": source_id,
                            "targetId": target.id,
                            "name": name,
                            "resolvedName": name,
                            "host": host,
                            "port": port,
                            "clientId": client_id,
                            "subscriptionCount": sub_count,
                            "parentId": parent_id,
                            "action": "overwrite",
                            "matchReason": reason,
                            "warnings": warnings,
                            "selected": true,
                        }));
                        continue;
                    }
                }
            }

            let resolved_name = make_unique_name(name, &working_names);
            if resolved_name != name {
                warnings.push("duplicate-name");
            }
            working_names.insert(resolved_name.clone());
            rows.push(json!({
                "sourceId": source_id,
                "name": name,
                "resolvedName": resolved_name,
                "host": host,
                "port": port,
                "clientId": client_id,
                "subscriptionCount": sub_count,
                "parentId": parent_id,
                "action": "add",
                "matchReason": null,
                "warnings": warnings,
                "selected": true,
            }));
        }
    }

    Ok(Value::Array(rows))
}

// ---------------------------------------------------------------------------
// importPackage with certificate embedding & rollback
// ---------------------------------------------------------------------------

struct CertRollback {
    path: PathBuf,
    prev_content: Option<Vec<u8>>,
    #[cfg(unix)]
    prev_mode: Option<u32>,
}

fn rollback_certs(entries: &[CertRollback]) {
    for entry in entries.iter().rev() {
        match &entry.prev_content {
            None => {
                let _ = fs::remove_file(&entry.path);
            }
            Some(bytes) => {
                let _ = fs::write(&entry.path, bytes);
                #[cfg(unix)]
                if let Some(mode) = entry.prev_mode {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&entry.path, fs::Permissions::from_mode(mode));
                }
            }
        }
    }
}

fn apply_certificates(
    db_path: &Path,
    conn: &Value,
    pkg: &Value,
    target_conn_id: &str,
    rollbacks: &mut Vec<CertRollback>,
) -> Result<(String, String, String, Vec<String>), String> {
    let mut ca = conn.get("ca").and_then(Value::as_str).unwrap_or("").to_string();
    let mut cert = conn.get("cert").and_then(Value::as_str).unwrap_or("").to_string();
    let mut key = conn.get("key").and_then(Value::as_str).unwrap_or("").to_string();
    let mut warnings = Vec::new();

    let includes_certs = pkg
        .get("options")
        .and_then(|o| o.get("includesCertificates"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let Some(certs) = conn.get("certificates").and_then(Value::as_object) else {
        return Ok((ca, cert, key, warnings));
    };
    if !includes_certs {
        return Ok((ca, cert, key, warnings));
    }

    let conn_name = conn.get("name").and_then(Value::as_str).unwrap_or("");
    let target_dir = managed_certs_root(db_path).join(sanitize_cert_file_name(target_conn_id, "ca"));

    for field in CERT_FIELDS {
        let Some(entry) = certs.get(*field).and_then(Value::as_object) else {
            continue;
        };
        if entry.get("missing").and_then(Value::as_bool) == Some(true) {
            warnings.push(format!("{}: missing certificate ({})", conn_name, field));
            continue;
        }
        let Some(content_b64) = entry.get("content").and_then(Value::as_str) else {
            continue;
        };
        let bytes = BASE64
            .decode(content_b64.as_bytes())
            .map_err(|_| format!("Invalid certificate base64 for '{}' ({})", conn_name, field))?;
        fs::create_dir_all(&target_dir)
            .map_err(|err| format!("Failed to create cert dir '{}': {}", target_dir.display(), err))?;

        let raw_name = entry.get("fileName").and_then(Value::as_str).unwrap_or("");
        let safe_name = sanitize_cert_file_name(raw_name, field);
        let dest = target_dir.join(safe_name);

        let prev_content = if dest.exists() { fs::read(&dest).ok() } else { None };
        #[cfg(unix)]
        let prev_mode = {
            use std::os::unix::fs::PermissionsExt;
            if dest.exists() {
                fs::metadata(&dest).ok().map(|m| m.permissions().mode())
            } else {
                None
            }
        };
        rollbacks.push(CertRollback {
            path: dest.clone(),
            prev_content,
            #[cfg(unix)]
            prev_mode,
        });

        fs::write(&dest, &bytes)
            .map_err(|err| format!("Failed to write cert file '{}': {}", dest.display(), err))?;
        #[cfg(unix)]
        if *field == "key" {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dest, fs::Permissions::from_mode(0o600));
        }

        let dest_str = dest.to_string_lossy().into_owned();
        match *field {
            "ca" => ca = dest_str,
            "cert" => cert = dest_str,
            "key" => key = dest_str,
            _ => {}
        }
    }
    Ok((ca, cert, key, warnings))
}

fn build_will_for_transfer(will: &Value) -> Result<Value, String> {
    let wo = will.as_object();
    let wp = wo.and_then(|o| o.get("properties")).and_then(Value::as_object);
    let cd = decode_binary_to_utf8(wp.and_then(|p| p.get("correlationData")), "will.properties.correlationData")?;
    Ok(json!({
        "lastWillTopic": wo.and_then(|o| o.get("lastWillTopic")).and_then(Value::as_str).unwrap_or(""),
        "lastWillPayload": wo.and_then(|o| o.get("lastWillPayload")).and_then(Value::as_str).unwrap_or(""),
        "lastWillPayloadType": wo.and_then(|o| o.get("lastWillPayloadType")).and_then(Value::as_str).unwrap_or("Plaintext"),
        "lastWillQos": json_i64(wo.and_then(|o| o.get("lastWillQos")), 0),
        "lastWillRetain": json_bool(wo.and_then(|o| o.get("lastWillRetain")), false),
        "properties": {
            "willDelayInterval": wp.and_then(|p| p.get("willDelayInterval")).cloned().unwrap_or(Value::Null),
            "payloadFormatIndicator": wp.and_then(|p| p.get("payloadFormatIndicator")).cloned().unwrap_or(Value::Null),
            "messageExpiryInterval": wp.and_then(|p| p.get("messageExpiryInterval")).cloned().unwrap_or(Value::Null),
            "contentType": wp.and_then(|p| p.get("contentType")).and_then(Value::as_str).unwrap_or(""),
            "responseTopic": wp.and_then(|p| p.get("responseTopic")).cloned().unwrap_or(Value::Null),
            "correlationData": opt_str_to_val(cd),
            "userProperties": wp.and_then(|p| p.get("userProperties")).cloned().unwrap_or(Value::Null),
        }
    }))
}

fn build_conn_value_for_transfer(
    conn: &Value,
    pkg: &Value,
    id: &str,
    name: &str,
    client_id: &str,
    parent_id: Option<&str>,
    certs: (&str, &str, &str),
    unread_count: i64,
    order_id: Option<i64>,
) -> Result<Value, String> {
    let co = conn.as_object().ok_or_else(|| "Invalid connection".to_string())?;
    let props = co.get("properties").and_then(Value::as_object);
    let auth_data = if let Some(p) = props {
        decode_binary_to_utf8(
            p.get("authenticationData"),
            &format!("connections[{}].properties.authenticationData", name),
        )?
    } else {
        None
    };

    let mut out = Map::new();
    out.insert("id".into(), Value::String(id.to_string()));
    out.insert("name".into(), Value::String(name.to_string()));
    out.insert("clientId".into(), Value::String(client_id.to_string()));
    out.insert("clean".into(), Value::Bool(json_bool(co.get("clean"), true)));
    out.insert("protocol".into(), co.get("protocol").cloned().unwrap_or_else(|| json!("mqtt")));
    out.insert("host".into(), co.get("host").cloned().unwrap_or_else(|| json!("")));
    out.insert("port".into(), json!(json_i64(co.get("port"), 1883)));
    out.insert("keepalive".into(), json!(json_i64(co.get("keepalive"), 60)));
    out.insert("connectTimeout".into(), json!(json_i64(co.get("connectTimeout"), 10)));
    out.insert("reconnect".into(), Value::Bool(json_bool(co.get("reconnect"), false)));
    out.insert("reconnectPeriod".into(), json!(json_i64(co.get("reconnectPeriod"), 4000)));
    out.insert("username".into(), opt_str_to_val(json_opt_string(co.get("username"))));
    out.insert("password".into(), opt_str_to_val(json_opt_string(co.get("password"))));
    out.insert("path".into(), opt_str_to_val(json_opt_string(co.get("path"))));
    out.insert("certType".into(), co.get("certType").cloned().unwrap_or_else(|| json!("")));
    out.insert("ssl".into(), Value::Bool(json_bool(co.get("ssl"), false)));
    out.insert("mqttVersion".into(), co.get("mqttVersion").cloned().unwrap_or_else(|| json!("4.0")));
    out.insert("clientIdWithTime".into(), Value::Bool(json_bool(co.get("clientIdWithTime"), false)));
    out.insert("parentId".into(), opt_str_to_val(parent_id.map(ToOwned::to_owned)));
    out.insert("orderId".into(), opt_i64_to_val(order_id));
    out.insert("rejectUnauthorized".into(), Value::Bool(json_opt_bool(co.get("rejectUnauthorized")).unwrap_or(true)));
    out.insert("ALPNProtocols".into(), opt_str_to_val(json_opt_string(co.get("ALPNProtocols"))));
    out.insert("ca".into(), Value::String(certs.0.to_string()));
    out.insert("cert".into(), Value::String(certs.1.to_string()));
    out.insert("key".into(), Value::String(certs.2.to_string()));
    out.insert("unreadMessageCount".into(), json!(unread_count));
    out.insert("isCollection".into(), Value::Bool(false));
    out.insert(
        "properties".into(),
        json!({
            "sessionExpiryInterval": props.and_then(|p| p.get("sessionExpiryInterval")).cloned().unwrap_or(Value::Null),
            "receiveMaximum": props.and_then(|p| p.get("receiveMaximum")).cloned().unwrap_or(Value::Null),
            "maximumPacketSize": props.and_then(|p| p.get("maximumPacketSize")).cloned().unwrap_or(Value::Null),
            "topicAliasMaximum": props.and_then(|p| p.get("topicAliasMaximum")).cloned().unwrap_or(Value::Null),
            "requestResponseInformation": props.and_then(|p| p.get("requestResponseInformation")).cloned().unwrap_or(Value::Null),
            "requestProblemInformation": props.and_then(|p| p.get("requestProblemInformation")).cloned().unwrap_or(Value::Null),
            "userProperties": props.and_then(|p| p.get("userProperties")).cloned().unwrap_or(Value::Null),
            "authenticationMethod": props.and_then(|p| p.get("authenticationMethod")).cloned().unwrap_or(Value::Null),
            "authenticationData": opt_str_to_val(auth_data),
        }),
    );

    if pkg["options"]["includesDrafts"].as_bool().unwrap_or(false) {
        out.insert("pushMessage".into(), co.get("publishDraft").cloned().unwrap_or(Value::Null));
        if let Some(pp) = co.get("publishProperties").and_then(Value::as_object) {
            let cd = decode_binary_to_utf8(
                pp.get("correlationData"),
                &format!("connections[{}].publishProperties.correlationData", name),
            )?;
            out.insert("pushPropsPayloadFormatIndicator".into(), pp.get("payloadFormatIndicator").cloned().unwrap_or(Value::Null));
            out.insert("pushPropsMessageExpiryInterval".into(), pp.get("messageExpiryInterval").cloned().unwrap_or(Value::Null));
            out.insert("pushPropsTopicAlias".into(), pp.get("topicAlias").cloned().unwrap_or(Value::Null));
            out.insert("pushPropsResponseTopic".into(), pp.get("responseTopic").cloned().unwrap_or(Value::Null));
            out.insert("pushPropsCorrelationData".into(), opt_str_to_val(cd));
            out.insert("pushPropsUserProperties".into(), opt_str_to_val(json_stringify_opt(pp.get("userProperties"))));
            out.insert("pushPropsSubscriptionIdentifier".into(), pp.get("subscriptionIdentifier").cloned().unwrap_or(Value::Null));
            out.insert("pushPropsContentType".into(), pp.get("contentType").cloned().unwrap_or(Value::Null));
        } else {
            out.insert("pushPropsPayloadFormatIndicator".into(), Value::Null);
            out.insert("pushPropsMessageExpiryInterval".into(), Value::Null);
            out.insert("pushPropsTopicAlias".into(), Value::Null);
            out.insert("pushPropsResponseTopic".into(), Value::Null);
            out.insert("pushPropsCorrelationData".into(), Value::Null);
            out.insert("pushPropsUserProperties".into(), Value::Null);
            out.insert("pushPropsSubscriptionIdentifier".into(), Value::Null);
            out.insert("pushPropsContentType".into(), Value::Null);
        }
    }

    Ok(Value::Object(out))
}

pub fn import_package(
    conn: &Connection,
    db_path: &Path,
    pkg: &Value,
    plan: Option<&Value>,
    on_progress: &dyn Fn(f64),
) -> Result<Value, String> {
    let validated = validate_package(pkg)?;
    let plan_obj = plan.and_then(Value::as_object);
    let mode = plan_obj
        .and_then(|p| p.get("mode"))
        .and_then(Value::as_str)
        .unwrap_or("append-all");
    let regenerate_client_id = plan_obj
        .and_then(|p| json_opt_bool(p.get("regenerateClientId")))
        .unwrap_or(true);
    let clear_messages = plan_obj
        .and_then(|p| json_opt_bool(p.get("clearMessages")))
        .unwrap_or(false);
    let active_ids: Vec<String> = plan_obj
        .and_then(|p| p.get("activeConnectionIds"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(ToOwned::to_owned)).collect())
        .unwrap_or_default();
    let active_set: HashSet<String> = active_ids.iter().cloned().collect();
    let selection: Option<HashSet<String>> = plan_obj
        .and_then(|p| p.get("selectedIds"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(ToOwned::to_owned)).collect());

    let all_conns = validated["connections"].as_array().cloned().unwrap_or_default();
    let selected_conns: Vec<Value> = all_conns
        .iter()
        .enumerate()
        .filter(|(idx, c)| {
            let key = get_package_conn_key(c, *idx);
            selection.as_ref().map(|s| s.contains(&key)).unwrap_or(true)
        })
        .map(|(_, c)| c.clone())
        .collect();

    if selected_conns.is_empty() {
        on_progress(1.0);
        return Ok(json!({
            "added": 0,
            "overwritten": 0,
            "skipped": all_conns.len(),
            "addedIds": [],
            "overwrittenIds": [],
            "warnings": [],
        }));
    }

    let all_cols = validated["collections"].as_array().cloned().unwrap_or_default();
    let needed_col_ids = collect_ancestor_collection_ids(&all_cols, &selected_conns);
    let selected_cols: Vec<Value> = all_cols
        .into_iter()
        .filter(|c| {
            c.get("id")
                .and_then(Value::as_str)
                .map(|id| needed_col_ids.contains(id))
                .unwrap_or(false)
        })
        .collect();

    let total_steps = selected_cols.len()
        + selected_conns
            .iter()
            .map(|c| 1 + c.get("subscriptions").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0))
            .sum::<usize>();
    let mut completed_steps = 0usize;
    let mut advance = |n: usize| {
        completed_steps += n;
        if total_steps > 0 {
            on_progress((completed_steps as f64 / total_steps as f64).min(1.0));
        }
    };

    let mut rollbacks: Vec<CertRollback> = Vec::new();
    let mut added_ids: Vec<String> = Vec::new();
    let mut overwritten_ids: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    conn.execute_batch("SAVEPOINT sp_import_pkg;")
        .map_err(|err| err.to_string())?;

    let tx_res = (|| -> Result<(), String> {
        let index = load_local_index(conn, &active_ids)?;
        let mut local_col_ids = index.collection_ids.clone();
        let mut taken_ids = index.taken_ids.clone();
        let mut working_names = index.taken_names.clone();
        let mut claimed_targets = HashSet::new();
        let mut col_id_map: HashMap<String, String> = HashMap::new();
        let now = now_sqlite_date();

        if mode == "overwrite" {
            let mut taken_for_cols = index.connection_ids.clone();
            for col in &selected_cols {
                let src_id = col.get("id").and_then(Value::as_str).unwrap_or("");
                if local_col_ids.contains(src_id) {
                    col_id_map.insert(src_id.to_string(), src_id.to_string());
                    continue;
                }
                let next_id = if taken_for_cols.contains(src_id) {
                    next_unique_id(&taken_for_cols, new_collection_id)
                } else {
                    src_id.to_string()
                };
                taken_for_cols.insert(next_id.clone());
                local_col_ids.insert(next_id.clone());
                taken_ids.insert(next_id.clone());
                col_id_map.insert(src_id.to_string(), next_id.clone());
                let mapped_parent = col
                    .get("parentId")
                    .and_then(Value::as_str)
                    .and_then(|pid| col_id_map.get(pid))
                    .map(String::as_str);
                let name = col.get("name").and_then(Value::as_str).unwrap_or("");
                let order_id = json_opt_i64(col.get("orderId")).unwrap_or(0);
                conn.execute(
                    "INSERT INTO \"CollectionEntity\" (\"id\", \"name\", \"orderId\", \"isCollection\", \"parentId\") \
                     VALUES (?1, ?2, ?3, 1, ?4)",
                    params![next_id, name, order_id, mapped_parent],
                )
                .map_err(|err| format!("Failed to create collection '{}': {}", name, err))?;
                advance(1);
            }
        } else {
            for col in &selected_cols {
                let src_id = col.get("id").and_then(Value::as_str).unwrap_or("");
                let next_id = if taken_ids.contains(src_id) {
                    next_unique_id(&taken_ids, new_collection_id)
                } else {
                    src_id.to_string()
                };
                taken_ids.insert(next_id.clone());
                col_id_map.insert(src_id.to_string(), next_id.clone());
                let mapped_parent = col
                    .get("parentId")
                    .and_then(Value::as_str)
                    .and_then(|pid| col_id_map.get(pid))
                    .map(String::as_str);
                let name = col.get("name").and_then(Value::as_str).unwrap_or("");
                let order_id = json_opt_i64(col.get("orderId")).unwrap_or(0);
                conn.execute(
                    "INSERT INTO \"CollectionEntity\" (\"id\", \"name\", \"orderId\", \"isCollection\", \"parentId\") \
                     VALUES (?1, ?2, ?3, 1, ?4)",
                    params![next_id, name, order_id, mapped_parent],
                )
                .map_err(|err| format!("Failed to create collection '{}': {}", name, err))?;
                advance(1);
            }
        }

        if !selected_cols.is_empty() {
            rebuild_closure_table(conn, "CollectionEntity", "CollectionEntity_closure")?;
        }

        for c in &selected_conns {
            let mapped_parent = c
                .get("parentId")
                .and_then(Value::as_str)
                .and_then(|pid| col_id_map.get(pid))
                .map(String::as_str);
            let sub_count = c.get("subscriptions").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);

            let matched = if mode == "overwrite" {
                resolve_match(c, &index)
            } else {
                None
            };

            if let Some((target, _)) = matched {
                if claimed_targets.insert(target.id.clone()) {
                    let target_id = target.id.clone();
                    if active_set.contains(&target_id) {
                        return Err(format!(
                            "Cannot overwrite active connection \"{}\"; please stop it first",
                            target.name
                        ));
                    }
                    let existing_row = get_connection_row(conn, &target_id, false, false)?
                        .ok_or_else(|| format!("Matched connection \"{}\" no longer exists", target.name))?;
                    let existing_will_id: Option<String> = conn
                        .query_row(
                            "SELECT \"willId\" FROM \"ConnectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
                            params![target_id],
                            |r| r.get(0),
                        )
                        .ok()
                        .flatten();

                    let (ca, cert, key, cert_warns) =
                        apply_certificates(db_path, c, &validated, &target_id, &mut rollbacks)?;
                    warnings.extend(cert_warns);

                    let next_will_id = match c.get("will").filter(|w| w.is_object()) {
                        Some(w) => {
                            let mut built = build_will_for_transfer(w)?;
                            if let Some(ref ewid) = existing_will_id {
                                if let Some(wo) = built.as_object_mut() {
                                    wo.insert("id".into(), Value::String(ewid.clone()));
                                }
                            }
                            let (wid, _) = will_save_in_tx(conn, &built)?;
                            Some(wid)
                        }
                        None => {
                            if let Some(ref ewid) = existing_will_id {
                                // Clear FK BEFORE deleting WillEntity to avoid ON DELETE CASCADE.
                                conn.execute(
                                    "UPDATE \"ConnectionEntity\" SET \"willId\" = NULL WHERE \"id\" = ?1",
                                    params![target_id],
                                )
                                .map_err(|err| err.to_string())?;
                                conn.execute("DELETE FROM \"WillEntity\" WHERE \"id\" = ?1", params![ewid])
                                    .map_err(|err| err.to_string())?;
                            }
                            None
                        }
                    };

                    let name = c.get("name").and_then(Value::as_str).unwrap_or("");
                    let client_id = c.get("clientId").and_then(Value::as_str).unwrap_or("");
                    let unread = if clear_messages {
                        0
                    } else {
                        json_i64(existing_row.get("unreadMessageCount"), 0)
                    };
                    let order_id = json_opt_i64(existing_row.get("orderId"));
                    let create_at = existing_row
                        .get("createAt")
                        .and_then(Value::as_str)
                        .unwrap_or(&now);

                    let conn_val = build_conn_value_for_transfer(
                        c,
                        &validated,
                        &target_id,
                        name,
                        client_id,
                        mapped_parent,
                        (&ca, &cert, &key),
                        unread,
                        order_id,
                    )?;
                    write_connection_record_in_tx(
                        conn,
                        &target_id,
                        &conn_val,
                        next_will_id.as_deref(),
                        Some(mapped_parent),
                        create_at,
                        &now,
                    )?;

                    let clean_subs = clean_subscriptions_for_transfer(c.get("subscriptions"), &now);
                    update_subscriptions_in_tx(conn, &target_id, &clean_subs)?;

                    if clear_messages {
                        delete_topic_nodes_for_connection_tx(conn, &target_id)?;
                        conn.execute(
                            "DELETE FROM \"MessageEntity\" WHERE \"connection_id\" = ?1",
                            params![target_id],
                        )
                        .map_err(|err| err.to_string())?;
                    }

                    overwritten_ids.push(target_id);
                    advance(1 + sub_count);
                    continue;
                }
            }

            // Append new connection
            let raw_id = c.get("id").and_then(Value::as_str).unwrap_or("");
            let new_id = if !raw_id.is_empty() && !taken_ids.contains(raw_id) {
                raw_id.to_string()
            } else {
                next_unique_id(&taken_ids, new_uuid)
            };
            taken_ids.insert(new_id.clone());

            let orig_name = c.get("name").and_then(Value::as_str).unwrap_or("");
            let resolved_name = make_unique_name(orig_name, &working_names);
            working_names.insert(resolved_name.clone());

            let client_id = if regenerate_client_id {
                new_client_id()
            } else {
                c.get("clientId").and_then(Value::as_str).unwrap_or("").to_string()
            };

            let (ca, cert, key, cert_warns) =
                apply_certificates(db_path, c, &validated, &new_id, &mut rollbacks)?;
            warnings.extend(cert_warns);

            let saved_will_id = if let Some(w) = c.get("will").filter(|w| w.is_object()) {
                let built = build_will_for_transfer(w)?;
                let (wid, _) = will_save_in_tx(conn, &built)?;
                Some(wid)
            } else {
                None
            };

            let conn_val = build_conn_value_for_transfer(
                c,
                &validated,
                &new_id,
                &resolved_name,
                &client_id,
                mapped_parent,
                (&ca, &cert, &key),
                0,
                None,
            )?;
            write_connection_record_in_tx(
                conn,
                &new_id,
                &conn_val,
                saved_will_id.as_deref(),
                Some(mapped_parent),
                &now,
                &now,
            )?;

            let clean_subs = clean_subscriptions_for_transfer(c.get("subscriptions"), &now);
            update_subscriptions_in_tx(conn, &new_id, &clean_subs)?;

            added_ids.push(new_id);
            advance(1 + sub_count);
        }

        Ok(())
    })();

    match tx_res {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_import_pkg;")
                .map_err(|err| err.to_string())?;
            on_progress(1.0);
            Ok(json!({
                "added": added_ids.len(),
                "overwritten": overwritten_ids.len(),
                "skipped": all_conns.len() - selected_conns.len(),
                "addedIds": added_ids,
                "overwrittenIds": overwritten_ids,
                "warnings": warnings,
            }))
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_import_pkg; RELEASE SAVEPOINT sp_import_pkg;");
            rollback_certs(&rollbacks);
            Err(err)
        }
    }
}

fn clean_subscriptions_for_transfer(subs: Option<&Value>, now: &str) -> Value {
    let Some(arr) = subs.and_then(Value::as_array) else {
        return Value::Array(Vec::new());
    };
    let out: Vec<Value> = arr
        .iter()
        .filter_map(|s| {
            let mut obj = s.as_object()?.clone();
            obj.insert("id".into(), Value::String(new_subscription_id()));
            obj.remove("connectionId");
            if !obj.get("createAt").and_then(Value::as_str).map(|s| !s.is_empty()).unwrap_or(false) {
                obj.insert("createAt".into(), Value::String(now.to_string()));
            }
            Some(Value::Object(obj))
        })
        .collect();
    Value::Array(out)
}
