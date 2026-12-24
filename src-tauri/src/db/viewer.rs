use crate::db::connection::get_connection_row;
use crate::db::message::{get_one as get_message_one, push_msgs_in_tx};
use crate::db::models::{
    json_bool, json_i64, json_opt_bool, json_opt_f64, json_opt_i64, json_opt_string,
    json_stringify_opt, new_message_id, new_uuid, now_sqlite_date, row_to_dashboard,
    row_to_widget, DASHBOARD_COLUMNS, WIDGET_COLUMNS,
};
use crate::db::schema::upsert_closure_node;
use rusqlite::{params, params_from_iter, Connection};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

// ---------------------------------------------------------------------------
// topicNodeService
// ---------------------------------------------------------------------------

struct RawTopicNode {
    id: String,
    label: String,
    message_count: i64,
    sub_topic_count: i64,
    connection_id: Option<String>,
    parent_id: Option<String>,
    message_id: Option<String>,
}

pub fn topic_node_get_tree(conn: &Connection) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT \"id\", \"label\", \"messageCount\", \"subTopicCount\", \
             \"connectionId\", \"parentId\", \"messageId\" FROM \"TopicNodeEntity\"",
        )
        .map_err(|err| err.to_string())?;
    let raw_nodes: Vec<RawTopicNode> = stmt
        .query_map([], |r| {
            Ok(RawTopicNode {
                id: r.get(0)?,
                label: r.get(1)?,
                message_count: r.get(2)?,
                sub_topic_count: r.get(3)?,
                connection_id: r.get(4)?,
                parent_id: r.get(5)?,
                message_id: r.get(6)?,
            })
        })
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;

    let mut conn_cache: HashMap<String, Value> = HashMap::new();
    let mut children_by_parent: HashMap<String, Vec<String>> = HashMap::new();
    let mut roots: Vec<String> = Vec::new();
    let mut id_set: HashSet<String> = HashSet::new();
    for n in &raw_nodes {
        id_set.insert(n.id.clone());
    }

    let mut node_payloads: HashMap<String, Value> = HashMap::new();
    for n in raw_nodes {
        let conn_info = match n.connection_id {
            Some(ref cid) => {
                if !conn_cache.contains_key(cid) {
                    if let Some(model) = get_connection_row(conn, cid, false, false)? {
                        conn_cache.insert(cid.clone(), model);
                    }
                }
                conn_cache.get(cid).cloned()
            }
            None => None,
        };
        let message = match n.message_id {
            Some(ref mid) => {
                let m = get_message_one(conn, mid)?;
                if m.is_null() { None } else { Some(m) }
            }
            None => None,
        };

        let mut obj = serde_json::Map::new();
        obj.insert("id".into(), Value::String(n.id.clone()));
        obj.insert("label".into(), Value::String(n.label));
        obj.insert("messageCount".into(), Value::Number(n.message_count.into()));
        obj.insert("subTopicCount".into(), Value::Number(n.sub_topic_count.into()));
        if let Some(ci) = conn_info {
            obj.insert("connectionInfo".into(), ci);
        }
        if let Some(msg) = message {
            obj.insert("message".into(), msg);
        }
        obj.insert("children".into(), Value::Array(Vec::new()));
        node_payloads.insert(n.id.clone(), Value::Object(obj));

        match n.parent_id {
            Some(ref pid) if id_set.contains(pid) => {
                children_by_parent.entry(pid.clone()).or_default().push(n.id);
            }
            _ => roots.push(n.id),
        }
    }

    fn build(
        id: &str,
        node_payloads: &mut HashMap<String, Value>,
        children_by_parent: &HashMap<String, Vec<String>>,
        visited: &mut HashSet<String>,
    ) -> Option<Value> {
        if !visited.insert(id.to_string()) {
            return None;
        }
        let mut node = node_payloads.remove(id)?;
        let kids: Vec<Value> = children_by_parent
            .get(id)
            .map(|ids| {
                ids.iter()
                    .filter_map(|cid| build(cid, node_payloads, children_by_parent, visited))
                    .collect()
            })
            .unwrap_or_default();
        if let Some(obj) = node.as_object_mut() {
            obj.insert("children".into(), Value::Array(kids));
        }
        Some(node)
    }

    let mut visited = HashSet::new();
    let tree: Vec<Value> = roots
        .iter()
        .filter_map(|rid| build(rid, &mut node_payloads, &children_by_parent, &mut visited))
        .collect();
    Ok(Value::Array(tree))
}

fn connection_exists(conn: &Connection, id: &str) -> Result<bool, String> {
    let found: Option<String> = conn
        .query_row(
            "SELECT \"id\" FROM \"ConnectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
            params![id],
            |r| r.get(0),
        )
        .ok();
    Ok(found.is_some())
}

fn message_exists(conn: &Connection, id: &str) -> Result<bool, String> {
    let found: Option<String> = conn
        .query_row(
            "SELECT \"id\" FROM \"MessageEntity\" WHERE \"id\" = ?1 LIMIT 1",
            params![id],
            |r| r.get(0),
        )
        .ok();
    Ok(found.is_some())
}

fn save_topic_node_row(
    conn: &Connection,
    node: &Value,
    known_ids: &HashSet<String>,
    msg_id_override: Option<&str>,
) -> Result<(), String> {
    let obj = node.as_object().ok_or_else(|| "Invalid topic node".to_string())?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Topic node id is required".to_string())?;
    let label = obj.get("label").and_then(Value::as_str).unwrap_or("");
    let message_count = json_i64(obj.get("messageCount"), 0);
    let sub_topic_count = json_i64(obj.get("subTopicCount"), 0);

    let raw_conn_id = obj
        .get("connectionInfo")
        .and_then(Value::as_object)
        .and_then(|c| c.get("id"))
        .and_then(Value::as_str);
    let conn_id = match raw_conn_id {
        Some(cid) if connection_exists(conn, cid)? => Some(cid.to_string()),
        _ => None,
    };

    let raw_parent_id = obj.get("parentId").and_then(Value::as_str);
    let parent_id = raw_parent_id.filter(|pid| *pid != id && known_ids.contains(*pid));

    let raw_msg_id = msg_id_override.or_else(|| {
        obj.get("message")
            .and_then(Value::as_object)
            .and_then(|m| m.get("id"))
            .and_then(Value::as_str)
    });
    let msg_id = match raw_msg_id {
        Some(mid) if message_exists(conn, mid)? => {
            // Clear any previous node pointing to this messageId to satisfy UNIQUE constraint.
            conn.execute(
                "UPDATE \"TopicNodeEntity\" SET \"messageId\" = NULL WHERE \"messageId\" = ?1 AND \"id\" != ?2",
                params![mid, id],
            )
            .map_err(|err| err.to_string())?;
            Some(mid.to_string())
        }
        _ => None,
    };

    // Use INSERT ... ON CONFLICT("id") DO UPDATE instead of INSERT OR REPLACE so updating
    // a parent TopicNodeEntity does not fail or cascade on child/closure FK references.
    conn.execute(
        "INSERT INTO \"TopicNodeEntity\" \
         (\"id\", \"label\", \"messageCount\", \"subTopicCount\", \"connectionId\", \"parentId\", \"messageId\") \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
         ON CONFLICT(\"id\") DO UPDATE SET \
           \"label\" = excluded.\"label\", \
           \"messageCount\" = excluded.\"messageCount\", \
           \"subTopicCount\" = excluded.\"subTopicCount\", \
           \"connectionId\" = excluded.\"connectionId\", \
           \"parentId\" = excluded.\"parentId\", \
           \"messageId\" = excluded.\"messageId\"",
        params![id, label, message_count, sub_topic_count, conn_id, parent_id, msg_id],
    )
    .map_err(|err| format!("Failed to save topic node '{}': {}", id, err))?;

    upsert_closure_node(conn, "TopicNodeEntity_closure", id, parent_id)?;
    Ok(())
}

/// Topologically orders nodes so parents are inserted before children under `foreign_keys = ON`.
fn sort_nodes_parent_first(nodes: Vec<Value>) -> Vec<Value> {
    let mut by_id: HashMap<String, Value> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for n in nodes {
        if let Some(id) = n.get("id").and_then(Value::as_str) {
            let id_s = id.to_string();
            if !by_id.contains_key(&id_s) {
                order.push(id_s.clone());
            }
            by_id.insert(id_s, n);
        }
    }

    let mut emitted: HashSet<String> = HashSet::new();
    let mut result: Vec<Value> = Vec::with_capacity(by_id.len());
    let mut visiting: HashSet<String> = HashSet::new();

    fn visit(
        id: &str,
        by_id: &HashMap<String, Value>,
        emitted: &mut HashSet<String>,
        visiting: &mut HashSet<String>,
        result: &mut Vec<Value>,
    ) {
        if emitted.contains(id) || !visiting.insert(id.to_string()) {
            return;
        }
        if let Some(node) = by_id.get(id) {
            if let Some(pid) = node.get("parentId").and_then(Value::as_str) {
                if by_id.contains_key(pid) {
                    visit(pid, by_id, emitted, visiting, result);
                }
            }
            emitted.insert(id.to_string());
            result.push(node.clone());
        }
        visiting.remove(id);
    }

    for id in &order {
        visit(id, &by_id, &mut emitted, &mut visiting, &mut result);
    }
    result
}

pub fn topic_node_save_with_messages(
    conn: &Connection,
    topic_nodes: &Value,
    options: Option<&Value>,
) -> Result<Value, String> {
    let nodes = topic_nodes
        .as_array()
        .ok_or_else(|| "topicNodes must be an array".to_string())?;
    let skip_messages = options
        .and_then(Value::as_object)
        .and_then(|o| json_opt_bool(o.get("skipMessages")))
        .unwrap_or(false);

    conn.execute_batch("SAVEPOINT sp_save_topic_nodes;")
        .map_err(|err| err.to_string())?;

    let result = (|| -> Result<Value, String> {
        let mut saved_messages_count = 0usize;
        let mut node_msg_ids: HashMap<String, String> = HashMap::new();

        // Keep last snapshot per id while remembering first-seen order.
        let mut deduped: Vec<Value> = Vec::new();
        let mut index_by_id: HashMap<String, usize> = HashMap::new();

        if !skip_messages {
            let mut msgs_by_conn: HashMap<String, Vec<Value>> = HashMap::new();
            for node in nodes {
                let Some(node_id) = node.get("id").and_then(Value::as_str) else {
                    continue;
                };
                if let Some(msg) = node.get("message").filter(|m| m.is_object()) {
                    let conn_id = node_id.split('_').next().unwrap_or("");
                    if !conn_id.is_empty() {
                        let mut m = msg.clone();
                        let new_mid = new_message_id();
                        if let Some(mo) = m.as_object_mut() {
                            mo.insert("id".into(), Value::String(new_mid.clone()));
                        }
                        node_msg_ids.insert(node_id.to_string(), new_mid);
                        msgs_by_conn.entry(conn_id.to_string()).or_default().push(m);
                    }
                }
            }
            for (cid, msgs) in &msgs_by_conn {
                if connection_exists(conn, cid)? {
                    push_msgs_in_tx(conn, &Value::Array(msgs.clone()), cid)?;
                    saved_messages_count += msgs.len();
                }
            }
        }

        for node in nodes {
            if let Some(id) = node.get("id").and_then(Value::as_str) {
                if let Some(&idx) = index_by_id.get(id) {
                    deduped[idx] = node.clone();
                } else {
                    index_by_id.insert(id.to_string(), deduped.len());
                    deduped.push(node.clone());
                }
            }
        }

        let ordered = sort_nodes_parent_first(deduped);
        // Known IDs = existing IDs in DB + all IDs in this batch.
        let mut known_ids: HashSet<String> = HashSet::new();
        {
            let mut stmt = conn
                .prepare("SELECT \"id\" FROM \"TopicNodeEntity\"")
                .map_err(|err| err.to_string())?;
            let existing = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|err| err.to_string())?;
            for id_res in existing {
                known_ids.insert(id_res.map_err(|err| err.to_string())?);
            }
        }
        for n in &ordered {
            if let Some(id) = n.get("id").and_then(Value::as_str) {
                known_ids.insert(id.to_string());
            }
        }

        let saved_entities_count = ordered.len();
        for node in &ordered {
            let mid_override = node
                .get("id")
                .and_then(Value::as_str)
                .and_then(|id| node_msg_ids.get(id))
                .map(String::as_str);
            save_topic_node_row(conn, node, &known_ids, mid_override)?;
        }

        Ok(json!({
            "savedEntitiesCount": saved_entities_count,
            "savedMessagesCount": saved_messages_count,
        }))
    })();

    match result {
        Ok(val) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_save_topic_nodes;")
                .map_err(|err| err.to_string())?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_save_topic_nodes; RELEASE SAVEPOINT sp_save_topic_nodes;");
            Err(err)
        }
    }
}

fn flatten_topic_tree(root: &Value, parent_id: Option<&str>, out: &mut Vec<Value>) {
    let mut flat = root.clone();
    if let Some(obj) = flat.as_object_mut() {
        let children = obj
            .insert("children".into(), Value::Array(Vec::new()))
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        if let Some(pid) = parent_id {
            obj.insert("parentId".into(), Value::String(pid.to_string()));
        }
        let my_id = obj.get("id").and_then(Value::as_str).map(ToOwned::to_owned);
        out.push(flat);
        if let Some(ref pid) = my_id {
            for child in &children {
                flatten_topic_tree(child, Some(pid), out);
            }
        }
    }
}

pub fn topic_node_update_nodes(conn: &Connection, topic_tree: &Value) -> Result<Value, String> {
    let Some(connection_id) = topic_tree
        .get("connectionInfo")
        .and_then(Value::as_object)
        .and_then(|c| c.get("id"))
        .and_then(Value::as_str)
    else {
        return Ok(Value::Null);
    };

    conn.execute_batch("SAVEPOINT sp_update_topic_nodes;")
        .map_err(|err| err.to_string())?;

    let result = (|| -> Result<Value, String> {
        delete_topic_nodes_for_connection_tx(conn, connection_id)?;
        let mut flat = Vec::new();
        flatten_topic_tree(topic_tree, None, &mut flat);
        let ordered = sort_nodes_parent_first(flat);
        let known_ids: HashSet<String> = ordered
            .iter()
            .filter_map(|n| n.get("id").and_then(Value::as_str).map(ToOwned::to_owned))
            .collect();
        for node in &ordered {
            save_topic_node_row(conn, node, &known_ids, None)?;
        }
        Ok(Value::Null)
    })();

    match result {
        Ok(val) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_update_topic_nodes;")
                .map_err(|err| err.to_string())?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_update_topic_nodes; RELEASE SAVEPOINT sp_update_topic_nodes;");
            Err(err)
        }
    }
}

/// Deletes all topic nodes owned by `connection_id` and all of their descendants safely under FK=ON.
pub fn delete_topic_nodes_for_connection_tx(
    conn: &Connection,
    connection_id: &str,
) -> Result<(), String> {
    let mut stmt = conn
        .prepare(
            "WITH RECURSIVE tree AS (\
               SELECT \"id\", \"parentId\" FROM \"TopicNodeEntity\" WHERE \"connectionId\" = ?1 \
               UNION \
               SELECT t.\"id\", t.\"parentId\" FROM \"TopicNodeEntity\" t \
               JOIN tree ON t.\"parentId\" = tree.\"id\"\
             ) SELECT \"id\" FROM tree",
        )
        .map_err(|err| err.to_string())?;
    let ids: Vec<String> = stmt
        .query_map(params![connection_id], |r| r.get(0))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;

    if ids.is_empty() {
        return Ok(());
    }

    // Break self-referential parentId FKs (ON DELETE NO ACTION) before deleting rows.
    for chunk in ids.chunks(999) {
        let placeholders = std::iter::repeat("?").take(chunk.len()).collect::<Vec<_>>().join(",");
        let upd_sql = format!(
            "UPDATE \"TopicNodeEntity\" SET \"parentId\" = NULL WHERE \"parentId\" IN ({})",
            placeholders
        );
        conn.execute(&upd_sql, params_from_iter(chunk.iter()))
            .map_err(|err| format!("Failed to unlink topic node children: {}", err))?;
    }
    for chunk in ids.chunks(999) {
        let placeholders = std::iter::repeat("?").take(chunk.len()).collect::<Vec<_>>().join(",");
        let del_sql = format!(
            "DELETE FROM \"TopicNodeEntity\" WHERE \"id\" IN ({})",
            placeholders
        );
        conn.execute(&del_sql, params_from_iter(chunk.iter()))
            .map_err(|err| format!("Failed to delete topic nodes: {}", err))?;
    }
    Ok(())
}

pub fn topic_node_delete_for_connection(conn: &Connection, connection_id: &str) -> Result<Value, String> {
    conn.execute_batch("SAVEPOINT sp_del_topic_nodes;")
        .map_err(|err| err.to_string())?;
    let res = delete_topic_nodes_for_connection_tx(conn, connection_id);
    match res {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_del_topic_nodes;")
                .map_err(|err| err.to_string())?;
            Ok(Value::Null)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_del_topic_nodes; RELEASE SAVEPOINT sp_del_topic_nodes;");
            Err(err)
        }
    }
}

pub fn topic_node_update_by_message_id(conn: &Connection, message_id: &str) -> Result<Value, String> {
    conn.execute(
        "UPDATE \"TopicNodeEntity\" SET \"messageId\" = NULL WHERE \"messageId\" = ?1",
        params![message_id],
    )
    .map_err(|err| format!("Failed to clear topic node messageId '{}': {}", message_id, err))?;
    Ok(Value::Null)
}

pub fn topic_node_clear_tree(conn: &Connection) -> Result<Value, String> {
    conn.execute("UPDATE \"TopicNodeEntity\" SET \"parentId\" = NULL", [])
        .map_err(|err| err.to_string())?;
    conn.execute("DELETE FROM \"TopicNodeEntity\"", [])
        .map_err(|err| err.to_string())?;
    Ok(Value::Null)
}

// ---------------------------------------------------------------------------
// dashboardService
// ---------------------------------------------------------------------------

pub fn dashboard_create(conn: &Connection, data: &Value) -> Result<Value, String> {
    let obj = data.as_object().ok_or_else(|| "Invalid dashboard data".to_string())?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(new_uuid);
    let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
    let description = json_opt_string(obj.get("description"));
    let order_id = match json_opt_i64(obj.get("orderId")) {
        Some(n) => n,
        None => {
            let max_order: Option<i64> = conn
                .query_row("SELECT MAX(\"orderId\") FROM \"DashboardEntity\"", [], |r| r.get(0))
                .ok()
                .flatten();
            max_order.unwrap_or(0) + 1
        }
    };
    let global_settings = json_stringify_opt(obj.get("globalSettings"));
    let now = now_sqlite_date();

    // Use INSERT ... ON CONFLICT("id") DO UPDATE instead of INSERT OR REPLACE so
    // saving an existing DashboardEntity does not cascade-delete its WidgetEntity rows.
    conn.execute(
        "INSERT INTO \"DashboardEntity\" \
         (\"id\", \"name\", \"description\", \"orderId\", \"globalSettings\", \"createAt\", \"updateAt\") \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
         ON CONFLICT(\"id\") DO UPDATE SET \
           \"name\" = excluded.\"name\", \
           \"description\" = excluded.\"description\", \
           \"orderId\" = excluded.\"orderId\", \
           \"globalSettings\" = excluded.\"globalSettings\", \
           \"updateAt\" = excluded.\"updateAt\"",
        params![id, name, description, order_id, global_settings, now, now],
    )
    .map_err(|err| format!("Failed to create dashboard: {}", err))?;

    if let Some(widgets) = obj.get("widgets").and_then(Value::as_array) {
        for w in widgets {
            let mut wc = w.clone();
            if let Some(wo) = wc.as_object_mut() {
                wo.insert("dashboardId".into(), Value::String(id.clone()));
            }
            let _ = widget_create(conn, &wc)?;
        }
    }

    dashboard_get(conn, &id)
}

pub fn dashboard_get(conn: &Connection, id: &str) -> Result<Value, String> {
    let sql = format!(
        "SELECT {} FROM \"DashboardEntity\" WHERE \"id\" = ?1 LIMIT 1",
        DASHBOARD_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![id]).map_err(|err| err.to_string())?;
    let Some(row) = rows.next().map_err(|err| err.to_string())? else {
        return Ok(Value::Null);
    };
    let mut dashboard = row_to_dashboard(row).map_err(|err| err.to_string())?;
    let widgets = widget_get_all(conn, Some(id))?;
    if let Some(obj) = dashboard.as_object_mut() {
        obj.insert("widgets".into(), widgets);
    }
    Ok(dashboard)
}

pub fn dashboard_get_all(conn: &Connection) -> Result<Value, String> {
    let sql = format!(
        "SELECT {} FROM \"DashboardEntity\" ORDER BY COALESCE(\"orderId\", 999999) ASC, \"createAt\" ASC",
        DASHBOARD_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], row_to_dashboard)
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(Value::Array(rows))
}

pub fn dashboard_cascade_get_all(conn: &Connection) -> Result<Value, String> {
    let dashboards = dashboard_get_all(conn)?;
    let all_widgets = widget_get_all(conn, None)?;
    let mut by_dashboard: HashMap<String, Vec<Value>> = HashMap::new();
    if let Some(arr) = all_widgets.as_array() {
        for w in arr {
            if let Some(did) = w.get("dashboardId").and_then(Value::as_str) {
                by_dashboard.entry(did.to_string()).or_default().push(w.clone());
            }
        }
    }
    let out: Vec<Value> = dashboards
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|mut d| {
            let id = d.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let widgets = by_dashboard.remove(&id).unwrap_or_default();
            if let Some(obj) = d.as_object_mut() {
                obj.insert("widgets".into(), Value::Array(widgets));
            }
            d
        })
        .collect();
    Ok(Value::Array(out))
}

pub fn dashboard_update(conn: &Connection, id: &str, data: &Value) -> Result<Value, String> {
    let existing = dashboard_get(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    let obj = data.as_object().ok_or_else(|| "Invalid dashboard update".to_string())?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .or_else(|| existing.get("name").and_then(Value::as_str))
        .unwrap_or("");
    let description = if obj.contains_key("description") {
        json_opt_string(obj.get("description"))
    } else {
        json_opt_string(existing.get("description"))
    };
    let order_id = if obj.contains_key("orderId") {
        json_opt_i64(obj.get("orderId"))
    } else {
        json_opt_i64(existing.get("orderId"))
    };
    let global_settings = if obj.contains_key("globalSettings") {
        json_stringify_opt(obj.get("globalSettings"))
    } else {
        json_stringify_opt(existing.get("globalSettings"))
    };
    let now = now_sqlite_date();

    conn.execute(
        "UPDATE \"DashboardEntity\" \
         SET \"name\" = ?1, \"description\" = ?2, \"orderId\" = ?3, \"globalSettings\" = ?4, \"updateAt\" = ?5 \
         WHERE \"id\" = ?6",
        params![name, description, order_id, global_settings, now, id],
    )
    .map_err(|err| format!("Failed to update dashboard '{}': {}", id, err))?;

    dashboard_get(conn, id)
}

pub fn dashboard_delete(conn: &Connection, id: &str) -> Result<Value, String> {
    let existing = dashboard_get(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    conn.execute("DELETE FROM \"DashboardEntity\" WHERE \"id\" = ?1", params![id])
        .map_err(|err| err.to_string())?;
    Ok(existing)
}

pub fn dashboard_update_orders(conn: &Connection, updates: &Value) -> Result<Value, String> {
    let Some(arr) = updates.as_array() else {
        return Ok(Value::Bool(false));
    };
    let now = now_sqlite_date();
    conn.execute_batch("SAVEPOINT sp_dash_orders;")
        .map_err(|err| err.to_string())?;
    let res: Result<(), String> = (|| {
        for item in arr {
            let Some(id) = item.get("id").and_then(Value::as_str) else {
                continue;
            };
            let order_id = json_i64(item.get("orderId"), 0);
            conn.execute(
                "UPDATE \"DashboardEntity\" SET \"orderId\" = ?1, \"updateAt\" = ?2 WHERE \"id\" = ?3",
                params![order_id, now, id],
            )
            .map_err(|err| err.to_string())?;
        }
        Ok(())
    })();
    match res {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_dash_orders;")
                .map_err(|err| err.to_string())?;
            Ok(Value::Bool(true))
        }
        Err(_) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_dash_orders; RELEASE SAVEPOINT sp_dash_orders;");
            Ok(Value::Bool(false))
        }
    }
}

// ---------------------------------------------------------------------------
// widgetService
// ---------------------------------------------------------------------------

pub fn widget_create(conn: &Connection, data: &Value) -> Result<Value, String> {
    let obj = data.as_object().ok_or_else(|| "Invalid widget data".to_string())?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(new_uuid);
    let dashboard_id = obj
        .get("dashboardId")
        .and_then(Value::as_str)
        .ok_or_else(|| "dashboardId is required".to_string())?;
    let now = now_sqlite_date();

    conn.execute(
        &format!(
            "INSERT OR REPLACE INTO \"WidgetEntity\" ({}) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25)",
            WIDGET_COLUMNS
        ),
        params![
            id,
            dashboard_id,
            json_i64(obj.get("x"), 0),
            json_i64(obj.get("y"), 0),
            json_i64(obj.get("w"), 1),
            json_i64(obj.get("h"), 1),
            if json_bool(obj.get("static"), false) { 1 } else { 0 },
            json_opt_i64(obj.get("minW")),
            json_opt_i64(obj.get("minH")),
            json_opt_i64(obj.get("maxW")),
            json_opt_i64(obj.get("maxH")),
            obj.get("type").and_then(Value::as_str).unwrap_or(""),
            json_opt_string(obj.get("title")),
            json_opt_string(obj.get("connectionId")),
            json_opt_string(obj.get("topicPattern")),
            json_opt_string(obj.get("valueField")),
            json_opt_f64(obj.get("fallbackValue")).unwrap_or(0.0),
            json_opt_string(obj.get("schemaType")),
            json_opt_string(obj.get("schemaId")),
            json_opt_string(obj.get("schemaMessageName")),
            json_opt_string(obj.get("schemaValidationState")),
            json_opt_string(obj.get("schemaValidationError")),
            json_stringify_opt(obj.get("widgetOptions")),
            now,
            now,
        ],
    )
    .map_err(|err| format!("Failed to create widget: {}", err))?;

    widget_get(conn, &id)
}

pub fn widget_get(conn: &Connection, id: &str) -> Result<Value, String> {
    let sql = format!(
        "SELECT {} FROM \"WidgetEntity\" WHERE \"id\" = ?1 LIMIT 1",
        WIDGET_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![id]).map_err(|err| err.to_string())?;
    if let Some(row) = rows.next().map_err(|err| err.to_string())? {
        row_to_widget(row).map_err(|err| err.to_string())
    } else {
        Ok(Value::Null)
    }
}

pub fn widget_get_all(conn: &Connection, dashboard_id: Option<&str>) -> Result<Value, String> {
    let rows = match dashboard_id {
        Some(did) if !did.is_empty() => {
            let sql = format!(
                "SELECT {} FROM \"WidgetEntity\" WHERE \"dashboard_id\" = ?1 \
                 ORDER BY \"dashboard_id\" ASC, \"y\" ASC, \"x\" ASC",
                WIDGET_COLUMNS
            );
            let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
            let out = stmt
                .query_map(params![did], row_to_widget)
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            out
        }
        _ => {
            let sql = format!(
                "SELECT {} FROM \"WidgetEntity\" \
                 ORDER BY \"dashboard_id\" ASC, \"y\" ASC, \"x\" ASC",
                WIDGET_COLUMNS
            );
            let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
            let out = stmt
                .query_map([], row_to_widget)
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            out
        }
    };
    Ok(Value::Array(rows))
}

pub fn widget_update(conn: &Connection, id: &str, data: &Value) -> Result<Value, String> {
    let existing = widget_get(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    let mut merged = existing.as_object().cloned().unwrap_or_default();
    if let Some(patch) = data.as_object() {
        for (k, v) in patch {
            if k != "id" {
                merged.insert(k.clone(), v.clone());
            }
        }
    }
    let now = now_sqlite_date();

    conn.execute(
        "UPDATE \"WidgetEntity\" SET \
         \"dashboard_id\" = ?1, \"x\" = ?2, \"y\" = ?3, \"w\" = ?4, \"h\" = ?5, \"static\" = ?6, \
         \"minW\" = ?7, \"minH\" = ?8, \"maxW\" = ?9, \"maxH\" = ?10, \"type\" = ?11, \
         \"title\" = ?12, \"connectionId\" = ?13, \"topicPattern\" = ?14, \"valueField\" = ?15, \
         \"fallbackValue\" = ?16, \"schemaType\" = ?17, \"schemaId\" = ?18, \"schemaMessageName\" = ?19, \
         \"schemaValidationState\" = ?20, \"schemaValidationError\" = ?21, \"widgetOptions\" = ?22, \
         \"updateAt\" = ?23 \
         WHERE \"id\" = ?24",
        params![
            merged.get("dashboardId").and_then(Value::as_str).unwrap_or(""),
            json_i64(merged.get("x"), 0),
            json_i64(merged.get("y"), 0),
            json_i64(merged.get("w"), 1),
            json_i64(merged.get("h"), 1),
            if json_bool(merged.get("static"), false) { 1 } else { 0 },
            json_opt_i64(merged.get("minW")),
            json_opt_i64(merged.get("minH")),
            json_opt_i64(merged.get("maxW")),
            json_opt_i64(merged.get("maxH")),
            merged.get("type").and_then(Value::as_str).unwrap_or(""),
            json_opt_string(merged.get("title")),
            json_opt_string(merged.get("connectionId")),
            json_opt_string(merged.get("topicPattern")),
            json_opt_string(merged.get("valueField")),
            json_opt_f64(merged.get("fallbackValue")).unwrap_or(0.0),
            json_opt_string(merged.get("schemaType")),
            json_opt_string(merged.get("schemaId")),
            json_opt_string(merged.get("schemaMessageName")),
            json_opt_string(merged.get("schemaValidationState")),
            json_opt_string(merged.get("schemaValidationError")),
            json_stringify_opt(merged.get("widgetOptions")),
            now,
            id,
        ],
    )
    .map_err(|err| format!("Failed to update widget '{}': {}", id, err))?;

    widget_get(conn, id)
}

pub fn widget_delete(conn: &Connection, id: &str) -> Result<Value, String> {
    let existing = widget_get(conn, id)?;
    if existing.is_null() {
        return Ok(Value::Null);
    }
    conn.execute("DELETE FROM \"WidgetEntity\" WHERE \"id\" = ?1", params![id])
        .map_err(|err| err.to_string())?;
    Ok(existing)
}

pub fn widget_update_many(conn: &Connection, updates: &Value) -> Result<Value, String> {
    let Some(arr) = updates.as_array() else {
        return Ok(Value::Bool(true));
    };
    if arr.is_empty() {
        return Ok(Value::Bool(true));
    }
    let now = now_sqlite_date();
    conn.execute_batch("SAVEPOINT sp_widget_many;")
        .map_err(|err| err.to_string())?;
    let res: Result<(), String> = (|| {
        for item in arr {
            let Some(id) = item.get("id").and_then(Value::as_str) else {
                continue;
            };
            conn.execute(
                "UPDATE \"WidgetEntity\" SET \"x\" = ?1, \"y\" = ?2, \"w\" = ?3, \"h\" = ?4, \"updateAt\" = ?5 WHERE \"id\" = ?6",
                params![
                    json_i64(item.get("x"), 0),
                    json_i64(item.get("y"), 0),
                    json_i64(item.get("w"), 1),
                    json_i64(item.get("h"), 1),
                    now,
                    id,
                ],
            )
            .map_err(|err| err.to_string())?;
        }
        Ok(())
    })();
    match res {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_widget_many;")
                .map_err(|err| err.to_string())?;
            Ok(Value::Bool(true))
        }
        Err(_) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_widget_many; RELEASE SAVEPOINT sp_widget_many;");
            Ok(Value::Bool(false))
        }
    }
}
