use crate::db::models::{
    json_bool, json_i64, json_opt_string, new_uuid, now_sqlite_date, opt_str_to_val, row_bool,
    row_i64_from_enum, row_opt_string_or_blob, row_string_or_empty,
};
use rusqlite::{params, Connection, Row};
use serde_json::{json, Value};

const MAX_REMAIN_COUNT: usize = 10;

// ---------------------------------------------------------------------------
// historyMessageHeaderService
// ---------------------------------------------------------------------------

fn row_to_header(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row_string_or_empty(row, 0)?,
        "retain": row_bool(row, 1)?,
        "topic": row_string_or_empty(row, 2)?,
        "qos": row_i64_from_enum(row, 3)?,
        "createAt": row_string_or_empty(row, 4)?,
        "connectionId": row_string_or_empty(row, 5)?,
        "batch": row_bool(row, 6)?,
    }))
}

pub fn header_get_all(conn: &Connection, connection_id: &str) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT \"id\", \"retain\", \"topic\", \"qos\", \"createAt\", \"connection_id\", \"batch\" \
             FROM \"historyMessageHeaderEntity\" \
             WHERE \"connection_id\" = ?1 \
             ORDER BY \"createAt\" ASC",
        )
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(params![connection_id], row_to_header)
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(rows))
}

fn header_get_one(conn: &Connection, id: &str) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT \"id\", \"retain\", \"topic\", \"qos\", \"createAt\", \"connection_id\", \"batch\" \
             FROM \"historyMessageHeaderEntity\" WHERE \"id\" = ?1 LIMIT 1",
        )
        .map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![id]).map_err(|err| err.to_string())?;
    if let Some(row) = rows.next().map_err(|err| err.to_string())? {
        row_to_header(row).map_err(|err| err.to_string())
    } else {
        Ok(Value::Null)
    }
}

pub fn header_create(conn: &Connection, data: &Value) -> Result<Value, String> {
    let obj = data.as_object().ok_or_else(|| "Invalid header history data".to_string())?;
    let connection_id = obj
        .get("connectionId")
        .and_then(Value::as_str)
        .ok_or_else(|| "connectionId is required".to_string())?;

    let mut stmt = conn
        .prepare(
            "SELECT \"id\" FROM \"historyMessageHeaderEntity\" \
             WHERE \"connection_id\" = ?1 ORDER BY \"createAt\" ASC",
        )
        .map_err(|err| err.to_string())?;
    let existing_ids: Vec<String> = stmt
        .query_map(params![connection_id], |r| r.get(0))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;

    if existing_ids.len() >= MAX_REMAIN_COUNT {
        let drop_count = existing_ids.len() - MAX_REMAIN_COUNT + 1;
        for old_id in existing_ids.iter().take(drop_count) {
            conn.execute(
                "DELETE FROM \"historyMessageHeaderEntity\" WHERE \"id\" = ?1",
                params![old_id],
            )
            .map_err(|err| err.to_string())?;
        }
    }

    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(new_uuid);
    let retain = if json_bool(obj.get("retain"), false) { 1 } else { 0 };
    let batch = if json_bool(obj.get("batch"), false) { 1 } else { 0 };
    let topic = obj.get("topic").and_then(Value::as_str).unwrap_or("");
    let qos = json_i64(obj.get("qos"), 0).clamp(0, 2).to_string();
    let create_at = obj
        .get("createAt")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(now_sqlite_date);

    conn.execute(
        "INSERT OR REPLACE INTO \"historyMessageHeaderEntity\" \
         (\"id\", \"retain\", \"topic\", \"qos\", \"createAt\", \"connection_id\", \"batch\") \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, retain, topic, qos, create_at, connection_id, batch],
    )
    .map_err(|err| format!("Failed to create header history: {}", err))?;

    header_get_one(conn, &id)
}

pub fn header_update_create_at(conn: &Connection, id: &str) -> Result<Value, String> {
    let existing = header_get_one(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    let now = now_sqlite_date();
    conn.execute(
        "UPDATE \"historyMessageHeaderEntity\" SET \"createAt\" = ?1 WHERE \"id\" = ?2",
        params![now, id],
    )
    .map_err(|err| err.to_string())?;
    header_get_one(conn, id)
}

pub fn header_delete(conn: &Connection, id: &str) -> Result<Value, String> {
    let existing = header_get_one(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    conn.execute(
        "DELETE FROM \"historyMessageHeaderEntity\" WHERE \"id\" = ?1",
        params![id],
    )
    .map_err(|err| err.to_string())?;
    Ok(existing)
}

pub fn header_clean(conn: &Connection) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT \"id\", \"retain\", \"topic\", \"qos\", \"createAt\", \"connection_id\", \"batch\" \
             FROM \"historyMessageHeaderEntity\"",
        )
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], row_to_header)
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    conn.execute("DELETE FROM \"historyMessageHeaderEntity\"", [])
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(rows))
}

// ---------------------------------------------------------------------------
// historyMessagePayloadService
// ---------------------------------------------------------------------------

fn row_to_payload(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row_string_or_empty(row, 0)?,
        "payload": row_string_or_empty(row, 1)?,
        "payloadType": row_opt_string_or_blob(row, 2)?.unwrap_or_else(|| "JSON".to_string()),
        "createAt": row_string_or_empty(row, 3)?,
        "connectionId": row_string_or_empty(row, 4)?,
    }))
}

pub fn payload_get_all(conn: &Connection, connection_id: &str) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT \"id\", \"payload\", \"payloadType\", \"createAt\", \"connection_id\" \
             FROM \"historyMessagePayloadEntity\" \
             WHERE \"connection_id\" = ?1 \
             ORDER BY \"createAt\" ASC",
        )
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(params![connection_id], row_to_payload)
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(rows))
}

fn payload_get_one(conn: &Connection, id: &str) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT \"id\", \"payload\", \"payloadType\", \"createAt\", \"connection_id\" \
             FROM \"historyMessagePayloadEntity\" WHERE \"id\" = ?1 LIMIT 1",
        )
        .map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![id]).map_err(|err| err.to_string())?;
    if let Some(row) = rows.next().map_err(|err| err.to_string())? {
        row_to_payload(row).map_err(|err| err.to_string())
    } else {
        Ok(Value::Null)
    }
}

pub fn payload_create(conn: &Connection, data: &Value) -> Result<Value, String> {
    let obj = data.as_object().ok_or_else(|| "Invalid payload history data".to_string())?;
    let connection_id = obj
        .get("connectionId")
        .and_then(Value::as_str)
        .ok_or_else(|| "connectionId is required".to_string())?;

    let mut stmt = conn
        .prepare(
            "SELECT \"id\" FROM \"historyMessagePayloadEntity\" \
             WHERE \"connection_id\" = ?1 ORDER BY \"createAt\" ASC",
        )
        .map_err(|err| err.to_string())?;
    let existing_ids: Vec<String> = stmt
        .query_map(params![connection_id], |r| r.get(0))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;

    if existing_ids.len() >= MAX_REMAIN_COUNT {
        let drop_count = existing_ids.len() - MAX_REMAIN_COUNT + 1;
        for old_id in existing_ids.iter().take(drop_count) {
            conn.execute(
                "DELETE FROM \"historyMessagePayloadEntity\" WHERE \"id\" = ?1",
                params![old_id],
            )
            .map_err(|err| err.to_string())?;
        }
    }

    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(new_uuid);
    let payload = obj
        .get("payload")
        .map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    let payload_type = obj
        .get("payloadType")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("JSON");
    let create_at = obj
        .get("createAt")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(now_sqlite_date);

    conn.execute(
        "INSERT OR REPLACE INTO \"historyMessagePayloadEntity\" \
         (\"id\", \"payload\", \"payloadType\", \"createAt\", \"connection_id\") \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, payload, payload_type, create_at, connection_id],
    )
    .map_err(|err| format!("Failed to create payload history: {}", err))?;

    payload_get_one(conn, &id)
}

pub fn payload_update_create_at(conn: &Connection, id: &str) -> Result<Value, String> {
    let existing = payload_get_one(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    let now = now_sqlite_date();
    conn.execute(
        "UPDATE \"historyMessagePayloadEntity\" SET \"createAt\" = ?1 WHERE \"id\" = ?2",
        params![now, id],
    )
    .map_err(|err| err.to_string())?;
    payload_get_one(conn, id)
}

pub fn payload_delete(conn: &Connection, id: &str) -> Result<Value, String> {
    let existing = payload_get_one(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    conn.execute(
        "DELETE FROM \"historyMessagePayloadEntity\" WHERE \"id\" = ?1",
        params![id],
    )
    .map_err(|err| err.to_string())?;
    Ok(existing)
}

pub fn payload_clean(conn: &Connection) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT \"id\", \"payload\", \"payloadType\", \"createAt\", \"connection_id\" \
             FROM \"historyMessagePayloadEntity\"",
        )
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], row_to_payload)
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    conn.execute("DELETE FROM \"historyMessagePayloadEntity\"", [])
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(rows))
}

// ---------------------------------------------------------------------------
// scriptService
// ---------------------------------------------------------------------------

fn row_to_script(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row_string_or_empty(row, 0)?,
        "name": row_string_or_empty(row, 1)?,
        "script": row_string_or_empty(row, 2)?,
        "type": opt_str_to_val(row_opt_string_or_blob(row, 3)?),
    }))
}

pub fn script_create(conn: &Connection, data: &Value) -> Result<Value, String> {
    let obj = data.as_object().ok_or_else(|| "Invalid script data".to_string())?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(new_uuid);
    let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
    let script = obj.get("script").and_then(Value::as_str).unwrap_or("");
    let script_type = json_opt_string(obj.get("type"));

    conn.execute(
        "INSERT OR REPLACE INTO \"ScriptEntity\" (\"id\", \"name\", \"script\", \"type\") \
         VALUES (?1, ?2, ?3, ?4)",
        params![id, name, script, script_type],
    )
    .map_err(|err| format!("Failed to create script: {}", err))?;

    script_get(conn, &id)
}

pub fn script_get(conn: &Connection, id: &str) -> Result<Value, String> {
    let mut stmt = conn
        .prepare("SELECT \"id\", \"name\", \"script\", \"type\" FROM \"ScriptEntity\" WHERE \"id\" = ?1 LIMIT 1")
        .map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![id]).map_err(|err| err.to_string())?;
    if let Some(row) = rows.next().map_err(|err| err.to_string())? {
        row_to_script(row).map_err(|err| err.to_string())
    } else {
        Ok(Value::Null)
    }
}

pub fn script_get_all(conn: &Connection) -> Result<Value, String> {
    let mut stmt = conn
        .prepare("SELECT \"id\", \"name\", \"script\", \"type\" FROM \"ScriptEntity\"")
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], row_to_script)
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(rows))
}

pub fn script_get_all_function(conn: &Connection) -> Result<Value, String> {
    // Matches TypeORM `type: Not(In(['protobuf', 'avro']))`.
    let mut stmt = conn
        .prepare(
            "SELECT \"id\", \"name\", \"script\", \"type\" FROM \"ScriptEntity\" \
             WHERE \"type\" NOT IN ('protobuf', 'avro')",
        )
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], row_to_script)
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(rows))
}

pub fn script_get_all_schema(conn: &Connection) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT \"id\", \"name\", \"script\", \"type\" FROM \"ScriptEntity\" \
             WHERE \"type\" IN ('protobuf', 'avro')",
        )
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], row_to_script)
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(rows))
}

pub fn script_update(conn: &Connection, id: &str, data: &Value) -> Result<Value, String> {
    let existing = script_get(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    let obj = data.as_object().ok_or_else(|| "Invalid script data".to_string())?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .or_else(|| existing.get("name").and_then(Value::as_str))
        .unwrap_or("");
    let script = obj
        .get("script")
        .and_then(Value::as_str)
        .or_else(|| existing.get("script").and_then(Value::as_str))
        .unwrap_or("");
    let script_type = if obj.contains_key("type") {
        json_opt_string(obj.get("type"))
    } else {
        json_opt_string(existing.get("type"))
    };

    conn.execute(
        "UPDATE \"ScriptEntity\" SET \"name\" = ?1, \"script\" = ?2, \"type\" = ?3 WHERE \"id\" = ?4",
        params![name, script, script_type, id],
    )
    .map_err(|err| format!("Failed to update script '{}': {}", id, err))?;

    script_get(conn, id)
}

pub fn script_delete(conn: &Connection, id: &str) -> Result<Value, String> {
    let existing = script_get(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    conn.execute("DELETE FROM \"ScriptEntity\" WHERE \"id\" = ?1", params![id])
        .map_err(|err| err.to_string())?;
    Ok(existing)
}

pub fn script_delete_all(conn: &Connection) -> Result<Value, String> {
    conn.execute("DELETE FROM \"ScriptEntity\"", [])
        .map_err(|err| err.to_string())?;
    Ok(Value::Null)
}
