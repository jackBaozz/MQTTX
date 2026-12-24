use crate::db::connection::get_connection_row;
use crate::db::models::{
    json_bool, json_i64, json_opt_bool, json_opt_i64, json_opt_string, json_stringify_opt,
    new_uuid, prop_val, row_to_message, MESSAGE_COLUMNS,
};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const SQLITE_MAX_PARAMETERS: usize = 999;

/// Escapes `\`, `%`, and `_` for literal substring matching with `LIKE ? ESCAPE '\'`.
pub fn contains_pattern(term: &str) -> String {
    let mut out = String::with_capacity(term.len() + 2);
    out.push('%');
    for ch in term.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('%');
    out
}

/// Builds SQL WHERE fragments + bound parameters for MQTT topic filter matching.
/// Exact port of `MessageService.handleTopicQuery` in `src/database/services/MessageService.ts`.
pub fn build_topic_query_clauses(topic: Option<&str>, alias: &str) -> (Vec<String>, Vec<SqlValue>) {
    let mut clauses = Vec::new();
    let mut binds = Vec::new();

    let Some(raw_topic) = topic else {
        return (clauses, binds);
    };
    if raw_topic.is_empty() {
        return (clauses, binds);
    }

    let stripped = if let Some(rest) = raw_topic.strip_prefix("$share/") {
        rest.split('/').skip(1).collect::<Vec<_>>().join("/")
    } else {
        raw_topic.to_string()
    };

    let levels: Vec<&str> = stripped.split('/').collect();
    if levels.first() == Some(&"+") || levels.first() == Some(&"#") {
        clauses.push(format!("substr({}.\"topic\", 1, 1) != '$'", alias));
    }

    if !levels.contains(&"+") {
        if stripped == "#" {
            return (clauses, binds);
        }
        if levels.last() == Some(&"#") {
            let base_topic = if stripped.len() >= 2 {
                &stripped[..stripped.len() - 2]
            } else {
                ""
            };
            clauses.push(format!(
                "({}.\"topic\" = ? OR ({}.\"topic\" >= ? AND {}.\"topic\" < ?))",
                alias, alias, alias
            ));
            binds.push(SqlValue::Text(base_topic.to_string()));
            binds.push(SqlValue::Text(format!("{}/", base_topic)));
            binds.push(SqlValue::Text(format!("{}0", base_topic)));
        } else {
            clauses.push(format!("{}.\"topic\" = ?", alias));
            binds.push(SqlValue::Text(stripped));
        }
        return (clauses, binds);
    }

    let first_plus = levels.iter().position(|&l| l == "+").unwrap_or(0);
    let prefix = levels[..first_plus].join("/");
    if !prefix.is_empty() {
        clauses.push(format!("({}.\"topic\" >= ? AND {}.\"topic\" < ?)", alias, alias));
        binds.push(SqlValue::Text(format!("{}/", prefix)));
        binds.push(SqlValue::Text(format!("{}0", prefix)));
    }

    clauses.push(format!(
        "EXISTS ( \
          WITH RECURSIVE topic_levels(topic_rest, filter_rest) AS ( \
            SELECT {alias}.\"topic\" || '/', ? || '/' \
            UNION ALL \
            SELECT substr(topic_rest, instr(topic_rest, '/') + 1), \
                   substr(filter_rest, instr(filter_rest, '/') + 1) \
            FROM topic_levels \
            WHERE topic_rest != '' AND filter_rest != '' AND filter_rest != '#/' \
              AND (substr(filter_rest, 1, instr(filter_rest, '/') - 1) = '+' \
                OR substr(filter_rest, 1, instr(filter_rest, '/') - 1) \
                  = substr(topic_rest, 1, instr(topic_rest, '/') - 1)) \
          ) \
          SELECT 1 FROM topic_levels \
          WHERE filter_rest = '#/' OR (filter_rest = '' AND topic_rest = '') \
        )",
        alias = alias
    ));
    binds.push(SqlValue::Text(stripped));
    (clauses, binds)
}

fn append_common_filters(
    clauses: &mut Vec<String>,
    binds: &mut Vec<SqlValue>,
    alias: &str,
    msg_type: &str,
    topic: Option<&str>,
    search_params: Option<&Value>,
) {
    if msg_type != "all" {
        clauses.push(format!("{}.\"out\" = ?", alias));
        binds.push(SqlValue::Integer(if msg_type == "publish" { 1 } else { 0 }));
    }
    let (topic_clauses, topic_binds) = build_topic_query_clauses(topic, alias);
    clauses.extend(topic_clauses);
    binds.extend(topic_binds);

    if let Some(sp) = search_params.and_then(Value::as_object) {
        if let Some(st) = sp.get("topic").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            clauses.push(format!("{}.\"topic\" LIKE ? ESCAPE '\\'", alias));
            binds.push(SqlValue::Text(contains_pattern(st)));
        }
        if let Some(pl) = sp.get("payload").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            clauses.push(format!("{}.\"payload\" LIKE ? ESCAPE '\\'", alias));
            binds.push(SqlValue::Text(contains_pattern(pl)));
        }
    }
}

pub fn get_messages(
    conn: &Connection,
    connection_id: &str,
    options: Option<&Value>,
) -> Result<Value, String> {
    let opts = options.and_then(Value::as_object);
    let page = opts
        .and_then(|o| json_opt_i64(o.get("page")))
        .unwrap_or(1)
        .max(1);
    let limit = opts
        .and_then(|o| json_opt_i64(o.get("limit")))
        .unwrap_or(20)
        .max(0);
    let msg_type = opts
        .and_then(|o| o.get("msgType"))
        .and_then(Value::as_str)
        .unwrap_or("all");
    let topic = opts.and_then(|o| o.get("topic")).and_then(Value::as_str);
    let preserve_order = opts
        .and_then(|o| json_opt_bool(o.get("preserveOrder")))
        .unwrap_or(false);
    let include_counts = opts
        .and_then(|o| json_opt_bool(o.get("includeCounts")))
        .unwrap_or(true);
    let search_params = opts.and_then(|o| o.get("searchParams"));

    let mut total = 0i64;
    let mut published_total = 0i64;
    let mut received_total = 0i64;
    if include_counts {
        let (t, p): (i64, Option<i64>) = conn
            .query_row(
                "SELECT COUNT(*), SUM(\"out\") FROM \"MessageEntity\" WHERE \"connection_id\" = ?1",
                params![connection_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|err| format!("Failed to count messages: {}", err))?;
        total = t;
        published_total = p.unwrap_or(0);
        received_total = total - published_total;
    }

    let mut clauses = vec!["msg.\"connection_id\" = ?".to_string()];
    let mut binds = vec![SqlValue::Text(connection_id.to_string())];
    append_common_filters(&mut clauses, &mut binds, "msg", msg_type, topic, search_params);

    let offset = (page - 1) * limit;
    let cols = MESSAGE_COLUMNS
        .split(',')
        .map(|c| format!("msg.{}", c.trim()))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {} FROM \"MessageEntity\" msg WHERE {} \
         ORDER BY msg.\"createAt\" DESC, msg.\"id\" DESC LIMIT ? OFFSET ?",
        cols,
        clauses.join(" AND ")
    );
    binds.push(SqlValue::Integer(limit));
    binds.push(SqlValue::Integer(offset));

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| format!("Failed to prepare message query: {}", err))?;
    let mut rows: Vec<Value> = stmt
        .query_map(params_from_iter(binds.iter()), |row| row_to_message(row, 0))
        .map_err(|err| format!("Failed to query messages: {}", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| format!("Failed to read message row: {}", err))?;

    if !preserve_order {
        rows.reverse();
    }

    Ok(json!({
        "list": rows,
        "total": total,
        "publishedTotal": published_total,
        "receivedTotal": received_total,
        "limit": limit,
        "page": page,
    }))
}

pub fn load_more(
    conn: &Connection,
    connection_id: &str,
    create_at: &str,
    mode: &str,
    options: Option<&Value>,
) -> Result<Value, String> {
    let eff_mode = if mode == "after" { "after" } else { "before" };
    let opts = options.and_then(Value::as_object);
    let limit = opts
        .and_then(|o| json_opt_i64(o.get("limit")))
        .unwrap_or(20)
        .max(0);
    let msg_type = opts
        .and_then(|o| o.get("msgType"))
        .and_then(Value::as_str)
        .unwrap_or("all");
    let topic = opts.and_then(|o| o.get("topic")).and_then(Value::as_str);
    let cursor_id = opts
        .and_then(|o| o.get("cursorId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let search_params = opts.and_then(|o| o.get("searchParams"));

    let mut clauses = vec!["msg.\"connection_id\" = ?".to_string()];
    let mut binds = vec![SqlValue::Text(connection_id.to_string())];
    append_common_filters(&mut clauses, &mut binds, "msg", msg_type, topic, search_params);

    let (op, dir) = if eff_mode == "before" {
        ("<", "DESC")
    } else {
        (">", "ASC")
    };
    if let Some(cid) = cursor_id {
        clauses.push(format!("(msg.\"createAt\", msg.\"id\") {} (?, ?)", op));
        binds.push(SqlValue::Text(create_at.to_string()));
        binds.push(SqlValue::Text(cid.to_string()));
    } else {
        clauses.push(format!("msg.\"createAt\" {} ?", op));
        binds.push(SqlValue::Text(create_at.to_string()));
    }

    let cols = MESSAGE_COLUMNS
        .split(',')
        .map(|c| format!("msg.{}", c.trim()))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {} FROM \"MessageEntity\" msg WHERE {} \
         ORDER BY msg.\"createAt\" {}, msg.\"id\" {} LIMIT ?",
        cols,
        clauses.join(" AND "),
        dir,
        dir
    );
    binds.push(SqlValue::Integer(limit + 1));

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| format!("Failed to prepare loadMore query: {}", err))?;
    let mut rows: Vec<Value> = stmt
        .query_map(params_from_iter(binds.iter()), |row| row_to_message(row, 0))
        .map_err(|err| format!("Failed to execute loadMore query: {}", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| format!("Failed to read loadMore row: {}", err))?;

    let has_more = rows.len() > limit as usize;
    if has_more {
        rows.pop();
    }
    if eff_mode == "before" {
        rows.reverse();
    }

    let more_msg = if has_more {
        Value::String(eff_mode.to_string())
    } else {
        Value::Bool(false)
    };

    Ok(json!({
        "list": rows,
        "moreMsg": more_msg,
    }))
}

struct MessageRowParams {
    id: String,
    create_at: String,
    out: i64,
    payload: String,
    qos: String,
    retain: i64,
    topic: String,
    connection_id: String,
    payload_format_indicator: Option<i64>,
    message_expiry_interval: Option<i64>,
    topic_alias: Option<i64>,
    response_topic: Option<String>,
    correlation_data: Option<String>,
    user_properties: Option<String>,
    subscription_identifier: Option<i64>,
    content_type: Option<String>,
    meta: Option<String>,
    original_model: Value,
}

fn message_val_to_params(val: &Value, connection_id: &str) -> MessageRowParams {
    let obj = val.as_object();
    let props = obj.and_then(|o| o.get("properties")).and_then(Value::as_object);
    let id = obj
        .and_then(|o| o.get("id"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(new_uuid);
    let create_at = obj
        .and_then(|o| o.get("createAt"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let out = if json_bool(obj.and_then(|o| o.get("out")), false) { 1 } else { 0 };
    let payload = obj
        .and_then(|o| o.get("payload"))
        .map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    let qos = json_i64(obj.and_then(|o| o.get("qos")), 0).clamp(0, 2).to_string();
    let retain = if json_bool(obj.and_then(|o| o.get("retain")), false) { 1 } else { 0 };
    let topic = obj
        .and_then(|o| o.get("topic"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let meta = json_opt_string(obj.and_then(|o| o.get("meta")));

    let pfi = json_opt_bool(prop_val(obj, props, "payloadFormatIndicator").as_ref()).map(|b| if b { 1 } else { 0 });
    let mei = json_opt_i64(prop_val(obj, props, "messageExpiryInterval").as_ref());
    let ta = json_opt_i64(prop_val(obj, props, "topicAlias").as_ref());
    let rt = json_opt_string(prop_val(obj, props, "responseTopic").as_ref());
    let cd = json_opt_string(prop_val(obj, props, "correlationData").as_ref());
    let up_raw = prop_val(obj, props, "userProperties");
    let up = json_stringify_opt(up_raw.as_ref());
    let si = json_opt_i64(prop_val(obj, props, "subscriptionIdentifier").as_ref());
    let ct = json_opt_string(prop_val(obj, props, "contentType").as_ref());

    let mut out_model = val.clone();
    if let Some(m) = out_model.as_object_mut() {
        m.insert("id".into(), Value::String(id.clone()));
        m.insert("connectionId".into(), Value::String(connection_id.to_string()));
    }

    MessageRowParams {
        id,
        create_at,
        out,
        payload,
        qos,
        retain,
        topic,
        connection_id: connection_id.to_string(),
        payload_format_indicator: pfi,
        message_expiry_interval: mei,
        topic_alias: ta,
        response_topic: rt,
        correlation_data: cd,
        user_properties: up,
        subscription_identifier: si,
        content_type: ct,
        meta,
        original_model: out_model,
    }
}

fn insert_message_chunk(
    conn: &Connection,
    rows: &[MessageRowParams],
    replace: bool,
) -> Result<(), String> {
    if rows.is_empty() {
        return Ok(());
    }
    const COLS_PER_ROW: usize = 17;
    let chunk_size = (SQLITE_MAX_PARAMETERS / COLS_PER_ROW).max(1);
    let on_conflict = if replace {
        " ON CONFLICT(\"id\") DO UPDATE SET \
           \"createAt\" = excluded.\"createAt\", \
           \"out\" = excluded.\"out\", \
           \"payload\" = excluded.\"payload\", \
           \"qos\" = excluded.\"qos\", \
           \"retain\" = excluded.\"retain\", \
           \"topic\" = excluded.\"topic\", \
           \"connection_id\" = excluded.\"connection_id\", \
           \"payloadFormatIndicator\" = excluded.\"payloadFormatIndicator\", \
           \"messageExpiryInterval\" = excluded.\"messageExpiryInterval\", \
           \"topicAlias\" = excluded.\"topicAlias\", \
           \"responseTopic\" = excluded.\"responseTopic\", \
           \"correlationData\" = excluded.\"correlationData\", \
           \"userProperties\" = excluded.\"userProperties\", \
           \"subscriptionIdentifier\" = excluded.\"subscriptionIdentifier\", \
           \"contentType\" = excluded.\"contentType\", \
           \"meta\" = excluded.\"meta\""
    } else {
        ""
    };

    for chunk in rows.chunks(chunk_size) {
        let placeholders = std::iter::repeat("(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "INSERT INTO \"MessageEntity\" ({}) VALUES {}{}",
            MESSAGE_COLUMNS, placeholders, on_conflict
        );
        let mut binds: Vec<SqlValue> = Vec::with_capacity(chunk.len() * COLS_PER_ROW);
        for r in chunk {
            binds.push(SqlValue::Text(r.id.clone()));
            binds.push(SqlValue::Text(r.create_at.clone()));
            binds.push(SqlValue::Integer(r.out));
            binds.push(SqlValue::Text(r.payload.clone()));
            binds.push(SqlValue::Text(r.qos.clone()));
            binds.push(SqlValue::Integer(r.retain));
            binds.push(SqlValue::Text(r.topic.clone()));
            binds.push(SqlValue::Text(r.connection_id.clone()));
            binds.push(r.payload_format_indicator.map(SqlValue::Integer).unwrap_or(SqlValue::Null));
            binds.push(r.message_expiry_interval.map(SqlValue::Integer).unwrap_or(SqlValue::Null));
            binds.push(r.topic_alias.map(SqlValue::Integer).unwrap_or(SqlValue::Null));
            binds.push(r.response_topic.clone().map(SqlValue::Text).unwrap_or(SqlValue::Null));
            binds.push(r.correlation_data.clone().map(SqlValue::Text).unwrap_or(SqlValue::Null));
            binds.push(r.user_properties.clone().map(SqlValue::Text).unwrap_or(SqlValue::Null));
            binds.push(r.subscription_identifier.map(SqlValue::Integer).unwrap_or(SqlValue::Null));
            binds.push(r.content_type.clone().map(SqlValue::Text).unwrap_or(SqlValue::Null));
            binds.push(r.meta.clone().map(SqlValue::Text).unwrap_or(SqlValue::Null));
        }
        conn.execute(&sql, params_from_iter(binds.iter()))
            .map_err(|err| format!("Failed to bulk insert messages: {}", err))?;
    }
    Ok(())
}

/// Inserts one or more messages in a transaction/savepoint. Can be called inside an outer transaction.
pub fn push_msgs_in_tx(
    conn: &Connection,
    message: &Value,
    connection_id: &str,
) -> Result<Value, String> {
    let items: Vec<Value> = match message {
        Value::Array(arr) => arr.clone(),
        Value::Null => Vec::new(),
        single => vec![single.clone()],
    };
    if items.is_empty() {
        return Ok(Value::Array(Vec::new()));
    }
    let rows: Vec<MessageRowParams> = items
        .iter()
        .map(|m| message_val_to_params(m, connection_id))
        .collect();
    insert_message_chunk(conn, &rows, false)?;
    Ok(Value::Array(rows.into_iter().map(|r| r.original_model).collect()))
}

pub fn push_msgs_to_connection(
    conn: &Connection,
    message: &Value,
    connection_id: &str,
) -> Result<Value, String> {
    let items: Vec<Value> = match message {
        Value::Array(arr) => arr.clone(),
        Value::Null => Vec::new(),
        single => vec![single.clone()],
    };
    if items.is_empty() {
        return Ok(Value::Array(Vec::new()));
    }
    conn.execute_batch("SAVEPOINT sp_push_msgs;")
        .map_err(|err| err.to_string())?;
    let res = push_msgs_in_tx(conn, message, connection_id);
    match res {
        Ok(val) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_push_msgs;")
                .map_err(|err| err.to_string())?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_push_msgs; RELEASE SAVEPOINT sp_push_msgs;");
            Err(err)
        }
    }
}

pub fn import_msgs_in_tx(
    conn: &Connection,
    message: &Value,
    connection_id: &str,
    on_progress: &dyn Fn(f64),
) -> Result<Value, String> {
    let items: Vec<Value> = match message {
        Value::Array(arr) => arr.clone(),
        Value::Null => Vec::new(),
        single => vec![single.clone()],
    };
    if items.is_empty() {
        on_progress(1.0);
        return Ok(Value::Array(Vec::new()));
    }
    const BATCH_SIZE: usize = 999;
    let total = items.len();
    let mut results = Vec::with_capacity(total);

    for (batch_idx, batch) in items.chunks(BATCH_SIZE).enumerate() {
        let rows: Vec<MessageRowParams> = batch
            .iter()
            .map(|m| message_val_to_params(m, connection_id))
            .collect();

        // Split into existing IDs (INSERT OR REPLACE) and new IDs (INSERT) matching TS semantics.
        let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        let mut existing = HashSet::new();
        for id_chunk in ids.chunks(SQLITE_MAX_PARAMETERS) {
            let placeholders = std::iter::repeat("?")
                .take(id_chunk.len())
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "SELECT \"id\" FROM \"MessageEntity\" WHERE \"id\" IN ({})",
                placeholders
            );
            let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
            let found = stmt
                .query_map(params_from_iter(id_chunk.iter()), |r| r.get::<_, String>(0))
                .map_err(|err| err.to_string())?;
            for id_res in found {
                existing.insert(id_res.map_err(|err| err.to_string())?);
            }
        }

        let mut updates = Vec::new();
        let mut inserts = Vec::new();
        for r in rows {
            results.push(r.original_model.clone());
            if existing.contains(&r.id) {
                updates.push(r);
            } else {
                inserts.push(r);
            }
        }
        if !updates.is_empty() {
            insert_message_chunk(conn, &updates, true)?;
        }
        if !inserts.is_empty() {
            insert_message_chunk(conn, &inserts, false)?;
        }

        let processed = ((batch_idx + 1) * BATCH_SIZE).min(total);
        on_progress(processed as f64 / total as f64);
    }

    on_progress(1.0);
    Ok(Value::Array(results))
}

pub fn import_msgs_to_connection(
    conn: &Connection,
    message: &Value,
    connection_id: &str,
    on_progress: &dyn Fn(f64),
) -> Result<Value, String> {
    conn.execute_batch("SAVEPOINT sp_import_msgs;")
        .map_err(|err| err.to_string())?;
    let res = import_msgs_in_tx(conn, message, connection_id, on_progress);
    match res {
        Ok(val) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_import_msgs;")
                .map_err(|err| err.to_string())?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_import_msgs; RELEASE SAVEPOINT sp_import_msgs;");
            Err(err)
        }
    }
}

pub fn delete_message(conn: &Connection, id: &str) -> Result<Value, String> {
    let existing = get_one(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    conn.execute(
        "UPDATE \"TopicNodeEntity\" SET \"messageId\" = NULL WHERE \"messageId\" = ?1",
        params![id],
    )
    .map_err(|err| format!("Failed to unlink topic node from message '{}': {}", id, err))?;
    conn.execute(
        "DELETE FROM \"MessageEntity\" WHERE \"id\" = ?1",
        params![id],
    )
    .map_err(|err| format!("Failed to delete message '{}': {}", id, err))?;
    Ok(existing)
}

pub fn clean_in_connection(conn: &Connection, connection_id: &str) -> Result<Value, String> {
    conn.execute(
        "UPDATE \"TopicNodeEntity\" SET \"messageId\" = NULL WHERE \"messageId\" IN \
         (SELECT \"id\" FROM \"MessageEntity\" WHERE \"connection_id\" = ?1)",
        params![connection_id],
    )
    .map_err(|err| format!("Failed to unlink topic nodes before clean: {}", err))?;
    conn.execute(
        "DELETE FROM \"MessageEntity\" WHERE \"connection_id\" = ?1",
        params![connection_id],
    )
    .map_err(|err| format!("Failed to clean messages for '{}': {}", connection_id, err))?;
    Ok(Value::Null)
}

pub fn clean_all(conn: &Connection) -> Result<Value, String> {
    conn.execute(
        "UPDATE \"TopicNodeEntity\" SET \"messageId\" = NULL WHERE \"messageId\" IS NOT NULL",
        [],
    )
    .map_err(|err| format!("Failed to unlink topic nodes before cleanAll: {}", err))?;
    conn.execute("DELETE FROM \"MessageEntity\"", [])
        .map_err(|err| format!("Failed to clean all messages: {}", err))?;
    Ok(Value::Null)
}

pub fn get_one(conn: &Connection, id: &str) -> Result<Value, String> {
    let sql = format!(
        "SELECT {} FROM \"MessageEntity\" WHERE \"id\" = ?1 LIMIT 1",
        MESSAGE_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![id]).map_err(|err| err.to_string())?;
    if let Some(row) = rows.next().map_err(|err| err.to_string())? {
        row_to_message(row, 0).map_err(|err| err.to_string())
    } else {
        Ok(Value::Null)
    }
}

pub fn get_all_messages_by_full_topic(
    conn: &Connection,
    full_topic: &str,
    options: Option<&Value>,
) -> Result<Value, String> {
    let limit = options
        .and_then(Value::as_object)
        .and_then(|o| json_opt_i64(o.get("limit")))
        .unwrap_or(20)
        .max(0);
    let sql = format!(
        "SELECT {} FROM \"MessageEntity\" WHERE \"topic\" = ?1 LIMIT ?2",
        MESSAGE_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(params![full_topic, limit], |row| row_to_message(row, 0))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(rows))
}

pub fn count_by_connection_ids(conn: &Connection, ids: &[String]) -> Result<u64, String> {
    if ids.is_empty() {
        return Ok(0);
    }
    let mut total: u64 = 0;
    for chunk in ids.chunks(SQLITE_MAX_PARAMETERS) {
        let placeholders = std::iter::repeat("?")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT COUNT(*) FROM \"MessageEntity\" WHERE \"connection_id\" IN ({})",
            placeholders
        );
        let count: i64 = conn
            .query_row(&sql, params_from_iter(chunk.iter()), |r| r.get(0))
            .map_err(|err| format!("Failed to count messages by connections: {}", err))?;
        total += count.max(0) as u64;
    }
    Ok(total)
}

pub fn fetch_messages_batch(
    conn: &Connection,
    connection_id: &str,
    last_create_at: Option<&str>,
    last_id: Option<&str>,
    batch_size: usize,
) -> Result<Vec<Value>, String> {
    let limit = batch_size as i64;
    let cols = MESSAGE_COLUMNS
        .split(',')
        .map(|c| format!("msg.{}", c.trim()))
        .collect::<Vec<_>>()
        .join(", ");

    let (sql, binds): (String, Vec<SqlValue>) = match (last_create_at, last_id) {
        (Some(ca), Some(id)) => (
            format!(
                "SELECT {} FROM \"MessageEntity\" msg \
                 WHERE msg.\"connection_id\" = ? AND (msg.\"createAt\", msg.\"id\") > (?, ?) \
                 ORDER BY msg.\"createAt\" ASC, msg.\"id\" ASC LIMIT ?",
                cols
            ),
            vec![
                SqlValue::Text(connection_id.to_string()),
                SqlValue::Text(ca.to_string()),
                SqlValue::Text(id.to_string()),
                SqlValue::Integer(limit),
            ],
        ),
        _ => (
            format!(
                "SELECT {} FROM \"MessageEntity\" msg \
                 WHERE msg.\"connection_id\" = ? \
                 ORDER BY msg.\"createAt\" ASC, msg.\"id\" ASC LIMIT ?",
                cols
            ),
            vec![
                SqlValue::Text(connection_id.to_string()),
                SqlValue::Integer(limit),
            ],
        ),
    };

    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(params_from_iter(binds.iter()), |row| row_to_message(row, 0))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(rows)
}

pub fn get_messages_by_topic_pattern(
    conn: &Connection,
    connection_id: &str,
    topic_pattern: &str,
    options: Option<&Value>,
) -> Result<Value, String> {
    let opts = options.and_then(Value::as_object);
    let limit = opts
        .and_then(|o| json_opt_i64(o.get("limit")))
        .unwrap_or(1000)
        .max(0);
    let start_time = opts.and_then(|o| o.get("startTime")).and_then(Value::as_str);
    let end_time = opts.and_then(|o| o.get("endTime")).and_then(Value::as_str);

    let mut clauses = vec!["msg.\"connection_id\" = ?".to_string()];
    let mut binds = vec![SqlValue::Text(connection_id.to_string())];
    let (tc, tb) = build_topic_query_clauses(Some(topic_pattern), "msg");
    clauses.extend(tc);
    binds.extend(tb);

    if let (Some(st), Some(et)) = (start_time, end_time) {
        if !st.is_empty() && !et.is_empty() {
            clauses.push("msg.\"createAt\" BETWEEN ? AND ?".to_string());
            binds.push(SqlValue::Text(st.to_string()));
            binds.push(SqlValue::Text(et.to_string()));
        }
    }

    let cols = MESSAGE_COLUMNS
        .split(',')
        .map(|c| format!("msg.{}", c.trim()))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {} FROM \"MessageEntity\" msg WHERE {} \
         ORDER BY msg.\"createAt\" DESC, msg.\"id\" DESC LIMIT ?",
        cols,
        clauses.join(" AND ")
    );
    binds.push(SqlValue::Integer(limit));

    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let mut rows: Vec<Value> = stmt
        .query_map(params_from_iter(binds.iter()), |row| row_to_message(row, 0))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    rows.reverse();
    Ok(Value::Array(rows))
}

pub fn get_all_topics_from_connection(conn: &Connection, connection_id: &str) -> Result<Value, String> {
    let mut stmt = conn
        .prepare("SELECT DISTINCT \"topic\" FROM \"MessageEntity\" WHERE \"connection_id\" = ?1")
        .map_err(|err| err.to_string())?;
    let topics: Vec<Value> = stmt
        .query_map(params![connection_id], |r| Ok(Value::String(r.get::<_, String>(0)?)))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(topics))
}

pub fn get_message_topic_node_stats(conn: &Connection, connection_id: &str) -> Result<Value, String> {
    let Some(connection_model) = get_connection_row(conn, connection_id, false, false)? else {
        return Ok(Value::Null);
    };

    let mut stats_stmt = conn
        .prepare(
            "SELECT \"topic\", COUNT(\"id\"), MAX(\"createAt\") \
             FROM \"MessageEntity\" \
             WHERE \"connection_id\" = ?1 AND \"out\" = 0 \
             GROUP BY \"topic\" \
             ORDER BY MAX(\"createAt\") DESC",
        )
        .map_err(|err| err.to_string())?;
    let raw_stats: Vec<(String, i64, String)> = stats_stmt
        .query_map(params![connection_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;

    let cols = MESSAGE_COLUMNS
        .split(',')
        .map(|c| format!("msg.{}", c.trim()))
        .collect::<Vec<_>>()
        .join(", ");
    let latest_sql = format!(
        "SELECT {} FROM \"MessageEntity\" msg \
         INNER JOIN (\
           SELECT sub.\"topic\" AS topic, MAX(sub.\"createAt\") AS maxTime \
           FROM \"MessageEntity\" sub \
           WHERE sub.\"connection_id\" = ?1 AND sub.\"out\" = 0 \
           GROUP BY sub.\"topic\"\
         ) latest ON msg.\"topic\" = latest.topic AND msg.\"createAt\" = latest.maxTime \
         WHERE msg.\"connection_id\" = ?1 AND msg.\"out\" = 0",
        cols
    );
    let mut latest_stmt = conn.prepare(&latest_sql).map_err(|err| err.to_string())?;
    let latest_msgs = latest_stmt
        .query_map(params![connection_id], |r| row_to_message(r, 0))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;

    let mut latest_by_topic: HashMap<String, Value> = HashMap::new();
    for msg in latest_msgs {
        if let Some(t) = msg.get("topic").and_then(Value::as_str) {
            latest_by_topic.entry(t.to_string()).or_insert(msg);
        }
    }

    let topic_stats: Vec<Value> = raw_stats
        .into_iter()
        .map(|(topic, count, last_time)| {
            let latest = latest_by_topic.remove(&topic).unwrap_or(Value::Null);
            json!({
                "msgTopic": topic,
                "msgCount": count,
                "lastTime": last_time,
                "latestMessage": latest,
            })
        })
        .collect();

    Ok(json!({
        "connection": connection_model,
        "topicStats": topic_stats,
    }))
}
