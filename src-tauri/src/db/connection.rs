use crate::db::models::{
    json_bool, json_i64, json_opt_bool, json_opt_i64, json_opt_string, json_stringify_opt,
    new_collection_id, new_subscription_id, new_uuid, now_sqlite_date, opt_bool_to_val,
    opt_i64_to_val, opt_str_to_val, parse_json_opt, prop_val, row_to_connection,
    row_to_history_connection, row_to_setting, row_to_subscription, row_to_will,
    CONNECTION_COLUMNS, HISTORY_CONNECTION_COLUMNS, SETTING_COLUMNS, SUBSCRIPTION_COLUMNS,
    WILL_COLUMNS,
};
use crate::db::schema::{
    ensure_default_setting, get_meta, rebuild_closure_table, set_meta, upsert_closure_node,
};
use crate::db::viewer::delete_topic_nodes_for_connection_tx;
use rusqlite::{params, params_from_iter, Connection};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const LEATEST_ID_META_KEY: &str = "leatestId";

// ---------------------------------------------------------------------------
// Will service helpers
// ---------------------------------------------------------------------------

pub fn will_get(conn: &Connection, id: &str) -> Result<Value, String> {
    let sql = format!(
        "SELECT {} FROM \"WillEntity\" WHERE \"id\" = ?1 LIMIT 1",
        WILL_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![id]).map_err(|err| err.to_string())?;
    if let Some(row) = rows.next().map_err(|err| err.to_string())? {
        row_to_will(row, 0).map_err(|err| err.to_string())
    } else {
        Ok(Value::Null)
    }
}

pub fn will_save_in_tx(conn: &Connection, will: &Value) -> Result<(String, Value), String> {
    let obj = will.as_object();
    let props = obj.and_then(|o| o.get("properties")).and_then(Value::as_object);
    let id = obj
        .and_then(|o| o.get("id"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(new_uuid);

    let last_will_topic = obj
        .and_then(|o| o.get("lastWillTopic"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let last_will_payload = obj
        .and_then(|o| o.get("lastWillPayload"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let last_will_payload_type = obj
        .and_then(|o| o.get("lastWillPayloadType"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("Plaintext");
    let last_will_qos = json_i64(obj.and_then(|o| o.get("lastWillQos")), 0)
        .clamp(0, 2)
        .to_string();
    let last_will_retain = if json_bool(obj.and_then(|o| o.get("lastWillRetain")), false) {
        1
    } else {
        0
    };

    let will_delay = json_opt_i64(prop_val(obj, props, "willDelayInterval").as_ref());
    let pfi = json_opt_bool(prop_val(obj, props, "payloadFormatIndicator").as_ref())
        .map(|b| if b { 1 } else { 0 });
    let mei = json_opt_i64(prop_val(obj, props, "messageExpiryInterval").as_ref());
    let content_type = json_opt_string(prop_val(obj, props, "contentType").as_ref())
        .unwrap_or_default();
    let response_topic = json_opt_string(prop_val(obj, props, "responseTopic").as_ref());
    let correlation_data = json_opt_string(prop_val(obj, props, "correlationData").as_ref());
    let user_props_val = prop_val(obj, props, "userProperties");
    let user_props = json_stringify_opt(user_props_val.as_ref());

    // Use INSERT ... ON CONFLICT("id") DO UPDATE instead of INSERT OR REPLACE,
    // because OR REPLACE deletes the existing WillEntity row and triggers ON DELETE CASCADE
    // on ConnectionEntity (which either wipes messages/subscriptions or fails on TopicNodeEntity FK).
    conn.execute(
        &format!(
            "INSERT INTO \"WillEntity\" ({}) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) \
             ON CONFLICT(\"id\") DO UPDATE SET \
               \"lastWillTopic\" = excluded.\"lastWillTopic\", \
               \"lastWillPayload\" = excluded.\"lastWillPayload\", \
               \"lastWillPayloadType\" = excluded.\"lastWillPayloadType\", \
               \"lastWillQos\" = excluded.\"lastWillQos\", \
               \"lastWillRetain\" = excluded.\"lastWillRetain\", \
               \"willDelayInterval\" = excluded.\"willDelayInterval\", \
               \"payloadFormatIndicator\" = excluded.\"payloadFormatIndicator\", \
               \"messageExpiryInterval\" = excluded.\"messageExpiryInterval\", \
               \"contentType\" = excluded.\"contentType\", \
               \"responseTopic\" = excluded.\"responseTopic\", \
               \"correlationData\" = excluded.\"correlationData\", \
               \"userProperties\" = excluded.\"userProperties\"",
            WILL_COLUMNS
        ),
        params![
            id,
            last_will_topic,
            last_will_payload,
            last_will_payload_type,
            last_will_qos,
            last_will_retain,
            will_delay,
            pfi,
            mei,
            content_type,
            response_topic,
            correlation_data,
            user_props,
        ],
    )
    .map_err(|err| format!("Failed to save WillEntity: {}", err))?;

    let saved = will_get(conn, &id)?;
    Ok((id, saved))
}

pub fn will_save(conn: &Connection, will: &Value) -> Result<Value, String> {
    let (_, saved) = will_save_in_tx(conn, will)?;
    Ok(saved)
}

// ---------------------------------------------------------------------------
// Subscription service
// ---------------------------------------------------------------------------

pub fn get_subscriptions_raw(
    conn: &Connection,
    connection_id: &str,
    parse_user_props: bool,
    order_dir: &str,
) -> Result<Vec<Value>, String> {
    let sql = format!(
        "SELECT {} FROM \"SubscriptionEntity\" WHERE \"connection_id\" = ?1 ORDER BY \"createAt\" {}",
        SUBSCRIPTION_COLUMNS, order_dir
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(params![connection_id], |r| row_to_subscription(r, parse_user_props))
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(rows)
}

pub fn subscription_get_all(conn: &Connection, connection_id: &str) -> Result<Value, String> {
    Ok(Value::Array(get_subscriptions_raw(
        conn,
        connection_id,
        false,
        "DESC",
    )?))
}

pub fn update_subscriptions_in_tx(
    conn: &Connection,
    connection_id: &str,
    subs: &Value,
) -> Result<(), String> {
    conn.execute(
        "DELETE FROM \"SubscriptionEntity\" WHERE \"connection_id\" = ?1",
        params![connection_id],
    )
    .map_err(|err| format!("Failed to clear subscriptions for '{}': {}", connection_id, err))?;

    let Some(arr) = subs.as_array() else {
        return Ok(());
    };

    let sql = format!(
        "INSERT OR REPLACE INTO \"SubscriptionEntity\" ({}) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
        SUBSCRIPTION_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;

    for sub in arr {
        let Some(obj) = sub.as_object() else {
            continue;
        };
        let id = obj
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(new_subscription_id);
        let topic = obj.get("topic").and_then(Value::as_str).unwrap_or("");
        let qos = json_i64(obj.get("qos"), 0).clamp(0, 2).to_string();
        let alias = json_opt_string(obj.get("alias"));
        let retain = json_opt_bool(obj.get("retain")).map(|b| if b { 1 } else { 0 });
        let color = json_opt_string(obj.get("color"));
        let create_at = obj
            .get("createAt")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(now_sqlite_date);
        let nl = json_opt_bool(obj.get("nl")).map(|b| if b { 1 } else { 0 });
        let rap = json_opt_bool(obj.get("rap")).map(|b| if b { 1 } else { 0 });
        let rh = json_i64(obj.get("rh"), 0).clamp(0, 2).to_string();
        let sub_id = json_opt_i64(obj.get("subscriptionIdentifier"));
        let user_props = json_stringify_opt(obj.get("userProperties"));
        let disabled = if json_bool(obj.get("disabled"), false) { 1 } else { 0 };

        stmt.execute(params![
            id,
            topic,
            qos,
            alias,
            retain,
            color,
            connection_id,
            create_at,
            nl,
            rap,
            rh,
            sub_id,
            user_props,
            disabled,
        ])
        .map_err(|err| format!("Failed to insert subscription '{}': {}", topic, err))?;
    }
    Ok(())
}

pub fn subscription_update(
    conn: &Connection,
    connection_id: &str,
    subs: &Value,
) -> Result<Value, String> {
    conn.execute_batch("SAVEPOINT sp_update_subs;")
        .map_err(|err| err.to_string())?;
    let res = update_subscriptions_in_tx(conn, connection_id, subs);
    match res {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_update_subs;")
                .map_err(|err| err.to_string())?;
            Ok(Value::Null)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_update_subs; RELEASE SAVEPOINT sp_update_subs;");
            Err(err)
        }
    }
}

// ---------------------------------------------------------------------------
// Connection service
// ---------------------------------------------------------------------------

pub fn get_connection_row(
    conn: &Connection,
    id: &str,
    with_subscriptions: bool,
    with_will: bool,
) -> Result<Option<Value>, String> {
    let sql = format!(
        "SELECT {} FROM \"ConnectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
        CONNECTION_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![id]).map_err(|err| err.to_string())?;
    let Some(row) = rows.next().map_err(|err| err.to_string())? else {
        return Ok(None);
    };
    let (mut model, will_id, _, _) = row_to_connection(row, 0).map_err(|err| err.to_string())?;
    drop(rows);
    drop(stmt);

    if with_subscriptions {
        let subs = get_subscriptions_raw(conn, id, true, "ASC")?;
        if let Some(obj) = model.as_object_mut() {
            obj.insert("subscriptions".into(), Value::Array(subs));
        }
    }
    if with_will {
        if let Some(wid) = will_id {
            let will = will_get(conn, &wid)?;
            if !will.is_null() {
                if let Some(obj) = model.as_object_mut() {
                    obj.insert("will".into(), will);
                }
            }
        }
    }
    Ok(Some(model))
}

pub fn connection_get(
    conn: &Connection,
    id: &str,
    options: Option<&Value>,
) -> Result<Value, String> {
    let Some(model) = get_connection_row(conn, id, true, true)? else {
        return Ok(Value::Null);
    };
    let remember = options
        .and_then(Value::as_object)
        .and_then(|o| json_opt_bool(o.get("remember")))
        .unwrap_or(true);
    if remember {
        let current = get_meta(conn, LEATEST_ID_META_KEY)?;
        if current.as_deref() != Some(id) {
            set_meta(conn, LEATEST_ID_META_KEY, Some(id))?;
        }
    }
    Ok(model)
}

pub fn connection_get_all(conn: &Connection, options: Option<&Value>) -> Result<Value, String> {
    let with_subs = options
        .and_then(Value::as_object)
        .and_then(|o| json_opt_bool(o.get("withSubscriptions")))
        .unwrap_or(false);

    let sql = format!("SELECT {} FROM \"ConnectionEntity\"", CONNECTION_COLUMNS);
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let rows: Vec<(Value, Option<String>)> = stmt
        .query_map([], |r| {
            let (m, wid, _, _) = row_to_connection(r, 0)?;
            Ok((m, wid))
        })
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;

    let mut subs_by_conn: HashMap<String, Vec<Value>> = HashMap::new();
    if with_subs {
        let s_sql = format!(
            "SELECT {} FROM \"SubscriptionEntity\" ORDER BY \"createAt\" ASC",
            SUBSCRIPTION_COLUMNS
        );
        let mut s_stmt = conn.prepare(&s_sql).map_err(|err| err.to_string())?;
        let s_rows = s_stmt
            .query_map([], |r| row_to_subscription(r, true))
            .map_err(|err| err.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| err.to_string())?;
        for s in s_rows {
            if let Some(cid) = s.get("connectionId").and_then(Value::as_str) {
                subs_by_conn.entry(cid.to_string()).or_default().push(s);
            }
        }
    }

    let out: Vec<Value> = rows
        .into_iter()
        .map(|(mut m, _)| {
            if with_subs {
                let id = m.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                let subs = subs_by_conn.remove(&id).unwrap_or_default();
                if let Some(obj) = m.as_object_mut() {
                    obj.insert("subscriptions".into(), Value::Array(subs));
                }
            }
            m
        })
        .collect();
    Ok(Value::Array(out))
}

pub fn connection_get_for_export(
    conn: &Connection,
    connection_id: Option<&str>,
) -> Result<Vec<Value>, String> {
    let sql = if connection_id.is_some() {
        format!(
            "SELECT {} FROM \"ConnectionEntity\" WHERE \"id\" = ?1",
            CONNECTION_COLUMNS
        )
    } else {
        format!("SELECT {} FROM \"ConnectionEntity\"", CONNECTION_COLUMNS)
    };
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let rows: Vec<(Value, Option<String>)> = if let Some(cid) = connection_id {
        stmt.query_map(params![cid], |r| {
            let (m, wid, _, _) = row_to_connection(r, 0)?;
            Ok((m, wid))
        })
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?
    } else {
        stmt.query_map([], |r| {
            let (m, wid, _, _) = row_to_connection(r, 0)?;
            Ok((m, wid))
        })
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?
    };

    let mut out = Vec::with_capacity(rows.len());
    for (mut model, will_id) in rows {
        let id = model.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let subs = get_subscriptions_raw(conn, &id, true, "ASC")?;
        if let Some(obj) = model.as_object_mut() {
            obj.insert("subscriptions".into(), Value::Array(subs));
            obj.insert("messages".into(), Value::Array(Vec::new()));
            if let Some(wid) = will_id {
                let will = will_get(conn, &wid)?;
                if !will.is_null() {
                    obj.insert("will".into(), will);
                }
            }
        }
        out.push(model);
    }
    Ok(out)
}

pub fn connection_exists_name(conn: &Connection, name: &str) -> Result<Value, String> {
    let found: Option<String> = conn
        .query_row(
            "SELECT \"id\" FROM \"ConnectionEntity\" WHERE \"name\" = ?1 LIMIT 1",
            params![name],
            |r| r.get(0),
        )
        .ok();
    Ok(Value::Bool(found.is_some()))
}

fn collection_exists(conn: &Connection, id: &str) -> Result<bool, String> {
    let found: Option<String> = conn
        .query_row(
            "SELECT \"id\" FROM \"CollectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
            params![id],
            |r| r.get(0),
        )
        .ok();
    Ok(found.is_some())
}

pub fn write_connection_record_in_tx(
    conn: &Connection,
    id: &str,
    data: &Value,
    will_id: Option<&str>,
    parent_id_override: Option<Option<&str>>,
    create_at: &str,
    update_at: &str,
) -> Result<(), String> {
    let obj = data.as_object().ok_or_else(|| "Invalid connection data".to_string())?;
    let props = obj.get("properties").and_then(Value::as_object);

    let parent_id = match parent_id_override {
        Some(p) => p.map(ToOwned::to_owned),
        None => {
            let pid = obj.get("parentId").and_then(Value::as_str).filter(|s| !s.is_empty());
            match pid {
                Some(p) if collection_exists(conn, p)? => Some(p.to_string()),
                _ => None,
            }
        }
    };

    let client_id = obj.get("clientId").and_then(Value::as_str).unwrap_or("");
    let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
    let clean = if json_bool(obj.get("clean"), true) { 1 } else { 0 };
    let protocol = obj
        .get("protocol")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "ws" | "wss" | "mqtt" | "mqtts"))
        .unwrap_or("mqtt");
    let host = obj.get("host").and_then(Value::as_str).unwrap_or("");
    let port = json_i64(obj.get("port"), 1883);
    let keepalive = json_i64(obj.get("keepalive"), 60);
    let connect_timeout = json_i64(obj.get("connectTimeout"), 10);
    let reconnect = if json_bool(obj.get("reconnect"), false) { 1 } else { 0 };
    let reconnect_period = json_i64(obj.get("reconnectPeriod"), 4000);
    let username = json_opt_string(obj.get("username"));
    let password = json_opt_string(obj.get("password"));
    let path = json_opt_string(obj.get("path"));
    let cert_type = obj.get("certType").and_then(Value::as_str).unwrap_or("");
    let ssl = if json_bool(obj.get("ssl"), false) { 1 } else { 0 };
    let mqtt_version = obj.get("mqttVersion").and_then(Value::as_str).unwrap_or("5.0");
    let unread = json_i64(obj.get("unreadMessageCount"), 0);
    let client_id_with_time = json_opt_bool(obj.get("clientIdWithTime")).map(|b| if b { 1 } else { 0 });
    let order_id = json_opt_i64(obj.get("orderId"));
    let reject_unauthorized = json_opt_bool(obj.get("rejectUnauthorized"))
        .unwrap_or(true);
    let alpn = json_opt_string(obj.get("ALPNProtocols"));
    let ca = obj.get("ca").and_then(Value::as_str).unwrap_or("");
    let cert = obj.get("cert").and_then(Value::as_str).unwrap_or("");
    let key = obj.get("key").and_then(Value::as_str).unwrap_or("");

    let session_expiry = json_opt_i64(prop_val(Some(obj), props, "sessionExpiryInterval").as_ref());
    let receive_max = json_opt_i64(prop_val(Some(obj), props, "receiveMaximum").as_ref());
    let max_packet = json_opt_i64(prop_val(Some(obj), props, "maximumPacketSize").as_ref());
    let topic_alias_max = json_opt_i64(prop_val(Some(obj), props, "topicAliasMaximum").as_ref());
    let req_resp = json_opt_bool(prop_val(Some(obj), props, "requestResponseInformation").as_ref())
        .map(|b| if b { 1 } else { 0 });
    let req_prob = json_opt_bool(prop_val(Some(obj), props, "requestProblemInformation").as_ref())
        .map(|b| if b { 1 } else { 0 });
    let user_props_val = prop_val(Some(obj), props, "userProperties");
    let user_props = json_stringify_opt(user_props_val.as_ref());
    let auth_method = json_opt_string(prop_val(Some(obj), props, "authenticationMethod").as_ref());
    let auth_data = json_opt_string(prop_val(Some(obj), props, "authenticationData").as_ref());

    // Push props + pushMessage: preserve existing DB values unless explicitly provided on obj.
    let existing_push: Option<(
        Option<i64>,
        Option<i64>,
        Option<i64>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<i64>,
        Option<String>,
        Option<String>,
    )> = conn
        .query_row(
            "SELECT \"pushPropsPayloadFormatIndicator\", \"pushPropsMessageExpiryInterval\", \
             \"pushPropsTopicAlias\", \"pushPropsResponseTopic\", \"pushPropsCorrelationData\", \
             \"pushPropsUserProperties\", \"pushPropsSubscriptionIdentifier\", \
             \"pushPropsContentType\", \"pushMessage\" \
             FROM \"ConnectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
            params![id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            },
        )
        .ok();

    let (ep_pfi, ep_mei, ep_ta, ep_rt, ep_cd, ep_up, ep_si, ep_ct, ep_pm) =
        existing_push.unwrap_or((None, None, None, None, None, None, None, None, None));

    let push_pfi = if obj.contains_key("pushPropsPayloadFormatIndicator") {
        json_opt_bool(obj.get("pushPropsPayloadFormatIndicator")).map(|b| if b { 1 } else { 0 })
    } else {
        ep_pfi
    };
    let push_mei = if obj.contains_key("pushPropsMessageExpiryInterval") {
        json_opt_i64(obj.get("pushPropsMessageExpiryInterval"))
    } else {
        ep_mei
    };
    let push_ta = if obj.contains_key("pushPropsTopicAlias") {
        json_opt_i64(obj.get("pushPropsTopicAlias"))
    } else {
        ep_ta
    };
    let push_rt = if obj.contains_key("pushPropsResponseTopic") {
        json_opt_string(obj.get("pushPropsResponseTopic"))
    } else {
        ep_rt
    };
    let push_cd = if obj.contains_key("pushPropsCorrelationData") {
        json_opt_string(obj.get("pushPropsCorrelationData"))
    } else {
        ep_cd
    };
    let push_up = if obj.contains_key("pushPropsUserProperties") {
        json_stringify_opt(obj.get("pushPropsUserProperties"))
    } else {
        ep_up
    };
    let push_si = if obj.contains_key("pushPropsSubscriptionIdentifier") {
        json_opt_i64(obj.get("pushPropsSubscriptionIdentifier"))
    } else {
        ep_si
    };
    let push_ct = if obj.contains_key("pushPropsContentType") {
        json_opt_string(obj.get("pushPropsContentType"))
    } else {
        ep_ct
    };
    let push_msg = if obj.contains_key("pushMessage") {
        json_stringify_opt(obj.get("pushMessage"))
    } else {
        ep_pm
    };

    // IMPORTANT: use INSERT ... ON CONFLICT("id") DO UPDATE instead of INSERT OR REPLACE,
    // because OR REPLACE deletes the existing ConnectionEntity row and triggers ON DELETE CASCADE
    // on MessageEntity, SubscriptionEntity, historyMessageHeaderEntity, and historyMessagePayloadEntity!
    let sql = format!(
        "INSERT INTO \"ConnectionEntity\" ({cols}) \
         VALUES (\
           ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,\
           ?21,?22,?23,?24,?25,?26,?27,?28,?29,?30,?31,?32,?33,?34,?35,?36,?37,?38,\
           ?39,?40,?41,?42,?43,?44,?45,?46,?47,?48\
         ) ON CONFLICT(\"id\") DO UPDATE SET \
           \"client_id\" = excluded.\"client_id\", \
           \"name\" = excluded.\"name\", \
           \"clean\" = excluded.\"clean\", \
           \"protocol\" = excluded.\"protocol\", \
           \"host\" = excluded.\"host\", \
           \"port\" = excluded.\"port\", \
           \"keepalive\" = excluded.\"keepalive\", \
           \"connectTimeout\" = excluded.\"connectTimeout\", \
           \"reconnect\" = excluded.\"reconnect\", \
           \"username\" = excluded.\"username\", \
           \"password\" = excluded.\"password\", \
           \"path\" = excluded.\"path\", \
           \"certType\" = excluded.\"certType\", \
           \"ssl\" = excluded.\"ssl\", \
           \"mqttVersion\" = excluded.\"mqttVersion\", \
           \"unreadMessageCount\" = excluded.\"unreadMessageCount\", \
           \"clientIdWithTime\" = excluded.\"clientIdWithTime\", \
           \"parent_id\" = excluded.\"parent_id\", \
           \"orderId\" = excluded.\"orderId\", \
           \"rejectUnauthorized\" = excluded.\"rejectUnauthorized\", \
           \"ca\" = excluded.\"ca\", \
           \"cert\" = excluded.\"cert\", \
           \"key\" = excluded.\"key\", \
           \"isCollection\" = excluded.\"isCollection\", \
           \"updateAt\" = excluded.\"updateAt\", \
           \"willId\" = excluded.\"willId\", \
           \"sessionExpiryInterval\" = excluded.\"sessionExpiryInterval\", \
           \"receiveMaximum\" = excluded.\"receiveMaximum\", \
           \"maximumPacketSize\" = excluded.\"maximumPacketSize\", \
           \"topicAliasMaximum\" = excluded.\"topicAliasMaximum\", \
           \"requestResponseInformation\" = excluded.\"requestResponseInformation\", \
           \"requestProblemInformation\" = excluded.\"requestProblemInformation\", \
           \"userProperties\" = excluded.\"userProperties\", \
           \"authenticationMethod\" = excluded.\"authenticationMethod\", \
           \"authenticationData\" = excluded.\"authenticationData\", \
           \"pushPropsPayloadFormatIndicator\" = excluded.\"pushPropsPayloadFormatIndicator\", \
           \"pushPropsMessageExpiryInterval\" = excluded.\"pushPropsMessageExpiryInterval\", \
           \"pushPropsTopicAlias\" = excluded.\"pushPropsTopicAlias\", \
           \"pushPropsResponseTopic\" = excluded.\"pushPropsResponseTopic\", \
           \"pushPropsCorrelationData\" = excluded.\"pushPropsCorrelationData\", \
           \"pushPropsUserProperties\" = excluded.\"pushPropsUserProperties\", \
           \"pushPropsSubscriptionIdentifier\" = excluded.\"pushPropsSubscriptionIdentifier\", \
           \"pushPropsContentType\" = excluded.\"pushPropsContentType\", \
           \"reconnectPeriod\" = excluded.\"reconnectPeriod\", \
           \"ALPNProtocols\" = excluded.\"ALPNProtocols\", \
           \"pushMessage\" = excluded.\"pushMessage\"",
        cols = CONNECTION_COLUMNS
    );

    let mut params_vec: Vec<rusqlite::types::Value> = Vec::with_capacity(48);
    use rusqlite::types::Value as Sv;
    params_vec.push(Sv::Text(id.to_string()));
    params_vec.push(Sv::Text(client_id.to_string()));
    params_vec.push(Sv::Text(name.to_string()));
    params_vec.push(Sv::Integer(clean));
    params_vec.push(Sv::Text(protocol.to_string()));
    params_vec.push(Sv::Text(host.to_string()));
    params_vec.push(Sv::Integer(port));
    params_vec.push(Sv::Integer(keepalive));
    params_vec.push(Sv::Integer(connect_timeout));
    params_vec.push(Sv::Integer(reconnect));
    params_vec.push(username.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(password.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(path.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(Sv::Text(cert_type.to_string()));
    params_vec.push(Sv::Integer(ssl));
    params_vec.push(Sv::Text(mqtt_version.to_string()));
    params_vec.push(Sv::Integer(unread));
    params_vec.push(client_id_with_time.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(parent_id.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(order_id.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(Sv::Integer(if reject_unauthorized { 1 } else { 0 }));
    params_vec.push(Sv::Text(ca.to_string()));
    params_vec.push(Sv::Text(cert.to_string()));
    params_vec.push(Sv::Text(key.to_string()));
    params_vec.push(Sv::Integer(0)); // isCollection = false
    params_vec.push(Sv::Text(create_at.to_string()));
    params_vec.push(Sv::Text(update_at.to_string()));
    params_vec.push(will_id.map(|s| Sv::Text(s.to_string())).unwrap_or(Sv::Null));
    params_vec.push(session_expiry.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(receive_max.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(max_packet.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(topic_alias_max.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(req_resp.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(req_prob.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(user_props.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(auth_method.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(auth_data.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(push_pfi.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(push_mei.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(push_ta.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(push_rt.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(push_cd.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(push_up.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(push_si.map(Sv::Integer).unwrap_or(Sv::Null));
    params_vec.push(push_ct.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(Sv::Integer(reconnect_period));
    params_vec.push(alpn.map(Sv::Text).unwrap_or(Sv::Null));
    params_vec.push(push_msg.map(Sv::Text).unwrap_or(Sv::Null));

    conn.execute(&sql, params_from_iter(params_vec.iter()))
        .map_err(|err| format!("Failed to save ConnectionEntity '{}': {}", id, err))?;
    Ok(())
}

fn insert_history_connection(conn: &Connection, data: &Value, will: &Value) -> Result<String, String> {
    let obj = data.as_object().ok_or_else(|| "Invalid connection data".to_string())?;
    let wobj = will.as_object();
    let wprops = wobj.and_then(|o| o.get("properties")).and_then(Value::as_object);
    let hist_id = new_uuid();
    let now = now_sqlite_date();

    use rusqlite::types::Value as Sv;
    let params_vec: Vec<Sv> = vec![
        Sv::Text(hist_id.clone()),
        Sv::Text(obj.get("clientId").and_then(Value::as_str).unwrap_or("").to_string()),
        Sv::Text(obj.get("name").and_then(Value::as_str).unwrap_or("").to_string()),
        Sv::Integer(if json_bool(obj.get("clean"), true) { 1 } else { 0 }),
        Sv::Text(
            obj.get("protocol")
                .and_then(Value::as_str)
                .filter(|s| matches!(*s, "ws" | "wss" | "mqtt" | "mqtts"))
                .unwrap_or("mqtt")
                .to_string(),
        ),
        Sv::Text(obj.get("host").and_then(Value::as_str).unwrap_or("").to_string()),
        Sv::Integer(json_i64(obj.get("port"), 1883)),
        Sv::Integer(json_i64(obj.get("keepalive"), 60)),
        Sv::Integer(json_i64(obj.get("connectTimeout"), 10)),
        Sv::Integer(if json_bool(obj.get("reconnect"), false) { 1 } else { 0 }),
        json_opt_string(obj.get("username")).map(Sv::Text).unwrap_or(Sv::Null),
        json_opt_string(obj.get("password")).map(Sv::Text).unwrap_or(Sv::Null),
        json_opt_string(obj.get("path")).map(Sv::Text).unwrap_or(Sv::Null),
        Sv::Text(obj.get("certType").and_then(Value::as_str).unwrap_or("").to_string()),
        Sv::Integer(if json_bool(obj.get("ssl"), false) { 1 } else { 0 }),
        Sv::Text(obj.get("mqttVersion").and_then(Value::as_str).unwrap_or("5.0").to_string()),
        Sv::Integer(json_i64(obj.get("unreadMessageCount"), 0)),
        json_opt_bool(obj.get("clientIdWithTime"))
            .map(|b| Sv::Integer(if b { 1 } else { 0 }))
            .unwrap_or(Sv::Null),
        json_opt_i64(obj.get("orderId")).map(Sv::Integer).unwrap_or(Sv::Null),
        Sv::Integer(if json_opt_bool(obj.get("rejectUnauthorized")).unwrap_or(true) { 1 } else { 0 }),
        Sv::Text(obj.get("ca").and_then(Value::as_str).unwrap_or("").to_string()),
        Sv::Text(obj.get("cert").and_then(Value::as_str).unwrap_or("").to_string()),
        Sv::Text(obj.get("key").and_then(Value::as_str).unwrap_or("").to_string()),
        Sv::Text(now.clone()),
        Sv::Text(now),
        Sv::Text(wobj.and_then(|o| o.get("lastWillTopic")).and_then(Value::as_str).unwrap_or("").to_string()),
        Sv::Text(wobj.and_then(|o| o.get("lastWillPayload")).and_then(Value::as_str).unwrap_or("").to_string()),
        Sv::Text(
            wobj.and_then(|o| o.get("lastWillPayloadType"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("Plaintext")
                .to_string(),
        ),
        Sv::Text(json_i64(wobj.and_then(|o| o.get("lastWillQos")), 0).clamp(0, 2).to_string()),
        Sv::Integer(if json_bool(wobj.and_then(|o| o.get("lastWillRetain")), false) { 1 } else { 0 }),
        json_opt_i64(prop_val(wobj, wprops, "willDelayInterval").as_ref()).map(Sv::Integer).unwrap_or(Sv::Null),
        json_opt_bool(prop_val(wobj, wprops, "payloadFormatIndicator").as_ref())
            .map(|b| Sv::Integer(if b { 1 } else { 0 }))
            .unwrap_or(Sv::Null),
        json_opt_i64(prop_val(wobj, wprops, "messageExpiryInterval").as_ref()).map(Sv::Integer).unwrap_or(Sv::Null),
        Sv::Text(json_opt_string(prop_val(wobj, wprops, "contentType").as_ref()).unwrap_or_default()),
        Sv::Integer(json_i64(obj.get("reconnectPeriod"), 4000)),
        json_opt_string(obj.get("ALPNProtocols")).map(Sv::Text).unwrap_or(Sv::Null),
    ];

    let sql = format!(
        "INSERT INTO \"HistoryConnectionEntity\" ({}) VALUES (\
         ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,\
         ?19,?20,?21,?22,?23,?24,?25,?26,?27,?28,?29,?30,?31,?32,?33,?34,?35,?36)",
        HISTORY_CONNECTION_COLUMNS
    );
    conn.execute(&sql, params_from_iter(params_vec.iter()))
        .map_err(|err| format!("Failed to insert HistoryConnectionEntity: {}", err))?;
    Ok(hist_id)
}

pub fn connection_create(conn: &Connection, data: &Value) -> Result<Value, String> {
    let obj = data.as_object().ok_or_else(|| "Invalid connection data".to_string())?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(new_uuid);
    let now = now_sqlite_date();

    conn.execute_batch("SAVEPOINT sp_conn_create;")
        .map_err(|err| err.to_string())?;
    let res = (|| -> Result<Value, String> {
        let default_will = json!({
            "lastWillTopic": "",
            "lastWillPayload": "",
            "lastWillPayloadType": "Plaintext",
            "lastWillQos": 0,
            "lastWillRetain": false,
            "properties": { "contentType": "" }
        });
        let will_input = obj.get("will").filter(|v| v.is_object()).unwrap_or(&default_will);
        let (will_id, saved_will) = will_save_in_tx(conn, will_input)?;

        let _ = insert_history_connection(conn, data, &saved_will)?;
        write_connection_record_in_tx(conn, &id, data, Some(&will_id), None, &now, &now)?;
        set_meta(conn, LEATEST_ID_META_KEY, Some(&id))?;
        get_connection_row(conn, &id, true, true).map(|o| o.unwrap_or(Value::Null))
    })();

    match res {
        Ok(val) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_conn_create;")
                .map_err(|err| err.to_string())?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_conn_create; RELEASE SAVEPOINT sp_conn_create;");
            Err(err)
        }
    }
}

pub fn save_connection_in_tx(conn: &Connection, id: &str, data: &Value) -> Result<(), String> {
    let existing = get_connection_row(conn, id, false, false)?;
    let existing_will_id: Option<String> = conn
        .query_row(
            "SELECT \"willId\" FROM \"ConnectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
            params![id],
            |r| r.get(0),
        )
        .ok()
        .flatten();

    let now = now_sqlite_date();
    let create_at = existing
        .as_ref()
        .and_then(|e| e.get("createAt"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| data.get("createAt").and_then(Value::as_str).filter(|s| !s.is_empty()))
        .unwrap_or(&now)
        .to_string();

    // Merge patch over existing record when present so partial updates preserve fields.
    let merged = if let Some(Value::Object(mut base)) = existing {
        if let Some(patch) = data.as_object() {
            for (k, v) in patch {
                if k != "messages" && k != "subscriptions" {
                    base.insert(k.clone(), v.clone());
                }
            }
        }
        Value::Object(base)
    } else {
        data.clone()
    };

    let will_id = match data.as_object().and_then(|o| o.get("will")) {
        Some(w) if w.is_object() => {
            let mut wc = w.clone();
            if wc.get("id").and_then(Value::as_str).unwrap_or("").is_empty() {
                if let Some(ref ewid) = existing_will_id {
                    if let Some(wo) = wc.as_object_mut() {
                        wo.insert("id".into(), Value::String(ewid.clone()));
                    }
                }
            }
            let (wid, _) = will_save_in_tx(conn, &wc)?;
            Some(wid)
        }
        Some(Value::Null) => {
            if let Some(ref ewid) = existing_will_id {
                conn.execute(
                    "UPDATE \"ConnectionEntity\" SET \"willId\" = NULL WHERE \"id\" = ?1",
                    params![id],
                )
                .map_err(|err| err.to_string())?;
                conn.execute("DELETE FROM \"WillEntity\" WHERE \"id\" = ?1", params![ewid])
                    .map_err(|err| err.to_string())?;
            }
            None
        }
        None => existing_will_id,
        _ => existing_will_id,
    };

    write_connection_record_in_tx(conn, id, &merged, will_id.as_deref(), None, &create_at, &now)
}

pub fn connection_update(conn: &Connection, id: &str, data: &Value) -> Result<Value, String> {
    conn.execute_batch("SAVEPOINT sp_conn_update;")
        .map_err(|err| err.to_string())?;
    let res = (|| -> Result<Value, String> {
        save_connection_in_tx(conn, id, data)?;
        connection_get(conn, id, None)
    })();
    match res {
        Ok(val) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_conn_update;")
                .map_err(|err| err.to_string())?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_conn_update; RELEASE SAVEPOINT sp_conn_update;");
            Err(err)
        }
    }
}

pub fn connection_delete(conn: &Connection, id: &str) -> Result<Value, String> {
    let existing = get_connection_row(conn, id, false, true)?;
    let Some(model) = existing else {
        return Ok(Value::Null);
    };
    let will_id: Option<String> = conn
        .query_row(
            "SELECT \"willId\" FROM \"ConnectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
            params![id],
            |r| r.get(0),
        )
        .ok()
        .flatten();

    conn.execute_batch("SAVEPOINT sp_conn_delete;")
        .map_err(|err| err.to_string())?;
    let res = (|| -> Result<(), String> {
        delete_topic_nodes_for_connection_tx(conn, id)?;
        conn.execute(
            "DELETE FROM \"ConnectionEntity\" WHERE \"id\" = ?1",
            params![id],
        )
        .map_err(|err| format!("Failed to delete connection '{}': {}", id, err))?;
        if let Some(wid) = will_id {
            conn.execute("DELETE FROM \"WillEntity\" WHERE \"id\" = ?1", params![wid])
                .map_err(|err| format!("Failed to delete will '{}': {}", wid, err))?;
        }
        if get_meta(conn, LEATEST_ID_META_KEY)?.as_deref() == Some(id) {
            set_meta(conn, LEATEST_ID_META_KEY, Some(""))?;
        }
        Ok(())
    })();

    match res {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_conn_delete;")
                .map_err(|err| err.to_string())?;
            Ok(model)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_conn_delete; RELEASE SAVEPOINT sp_conn_delete;");
            Err(err)
        }
    }
}

pub fn connection_get_history_by_client_id(conn: &Connection, client_id: &str) -> Result<Value, String> {
    let sql = format!(
        "SELECT {} FROM \"HistoryConnectionEntity\" WHERE \"client_id\" = ?1 LIMIT 1",
        HISTORY_CONNECTION_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![client_id]).map_err(|err| err.to_string())?;
    if let Some(row) = rows.next().map_err(|err| err.to_string())? {
        row_to_history_connection(row).map_err(|err| err.to_string())
    } else {
        Ok(Value::Null)
    }
}

pub fn connection_get_leatests(conn: &Connection, take: Option<&Value>) -> Result<Value, String> {
    let limit = json_opt_i64(take).unwrap_or(10).max(0);
    let sql = format!(
        "SELECT {} FROM \"HistoryConnectionEntity\" ORDER BY \"createAt\" ASC LIMIT ?1",
        HISTORY_CONNECTION_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(params![limit], row_to_history_connection)
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    if rows.is_empty() {
        Ok(Value::Null)
    } else {
        Ok(Value::Array(rows))
    }
}

pub fn connection_clean_leatest(conn: &Connection) -> Result<Value, String> {
    conn.execute("DELETE FROM \"HistoryConnectionEntity\"", [])
        .map_err(|err| err.to_string())?;
    Ok(Value::Null)
}

pub fn connection_length(conn: &Connection) -> Result<Value, String> {
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM \"ConnectionEntity\"", [], |r| r.get(0))
        .map_err(|err| err.to_string())?;
    Ok(json!(count))
}

pub fn connection_get_leatest_id(conn: &Connection) -> Result<Value, String> {
    if let Some(id) = get_meta(conn, LEATEST_ID_META_KEY)? {
        if !id.is_empty() {
            return Ok(Value::String(id));
        }
    }
    let first: Option<String> = conn
        .query_row(
            "SELECT \"id\" FROM \"ConnectionEntity\" ORDER BY \"createAt\" ASC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .ok();
    Ok(opt_str_to_val(first))
}

pub fn connection_update_collection_id(
    conn: &Connection,
    id: Option<&str>,
    updated_collection_id: Option<&str>,
) -> Result<Value, String> {
    let Some(id) = id.filter(|s| !s.is_empty()) else {
        return Ok(Value::Null);
    };
    let Some(_) = get_connection_row(conn, id, false, false)? else {
        return Ok(Value::Null);
    };
    let parent_id = updated_collection_id.filter(|s| !s.is_empty());
    let now = now_sqlite_date();
    conn.execute(
        "UPDATE \"ConnectionEntity\" SET \"parent_id\" = ?1, \"updateAt\" = ?2 WHERE \"id\" = ?3",
        params![parent_id, now, id],
    )
    .map_err(|err| format!("Failed to update connection parentId: {}", err))?;
    get_connection_row(conn, id, false, false).map(|o| o.unwrap_or(Value::Null))
}

pub fn connection_update_sequence_id(
    conn: &Connection,
    id: Option<&str>,
    updated_order: i64,
) -> Result<Value, String> {
    let Some(id) = id.filter(|s| !s.is_empty()) else {
        return Ok(Value::Null);
    };
    let Some(_) = get_connection_row(conn, id, false, false)? else {
        return Ok(Value::Null);
    };
    conn.execute(
        "UPDATE \"ConnectionEntity\" SET \"orderId\" = ?1 WHERE \"id\" = ?2",
        params![updated_order, id],
    )
    .map_err(|err| format!("Failed to update connection orderId: {}", err))?;
    get_connection_row(conn, id, false, false).map(|o| o.unwrap_or(Value::Null))
}

pub fn connection_add_push_prop(
    conn: &Connection,
    properties: Option<&Value>,
    connection_id: &str,
) -> Result<Value, String> {
    let Some(props) = properties.and_then(Value::as_object) else {
        return Ok(Value::Null);
    };
    if get_connection_row(conn, connection_id, false, false)?.is_none() {
        return Ok(Value::Null);
    }
    let now = now_sqlite_date();
    conn.execute(
        "UPDATE \"ConnectionEntity\" SET \
         \"pushPropsPayloadFormatIndicator\" = ?1, \
         \"pushPropsMessageExpiryInterval\" = ?2, \
         \"pushPropsTopicAlias\" = ?3, \
         \"pushPropsResponseTopic\" = ?4, \
         \"pushPropsCorrelationData\" = ?5, \
         \"pushPropsUserProperties\" = ?6, \
         \"pushPropsSubscriptionIdentifier\" = ?7, \
         \"pushPropsContentType\" = ?8, \
         \"updateAt\" = ?9 \
         WHERE \"id\" = ?10",
        params![
            json_opt_bool(props.get("payloadFormatIndicator")).map(|b| if b { 1 } else { 0 }),
            json_opt_i64(props.get("messageExpiryInterval")),
            json_opt_i64(props.get("topicAlias")),
            json_opt_string(props.get("responseTopic")),
            json_opt_string(props.get("correlationData")),
            json_stringify_opt(props.get("userProperties")),
            json_opt_i64(props.get("subscriptionIdentifier")),
            json_opt_string(props.get("contentType")),
            now,
            connection_id,
        ],
    )
    .map_err(|err| format!("Failed to update push properties: {}", err))?;
    Ok(Value::Null)
}

pub fn connection_get_push_prop(conn: &Connection, connection_id: &str) -> Result<Value, String> {
    let sql = format!(
        "SELECT {} FROM \"ConnectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
        CONNECTION_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![connection_id]).map_err(|err| err.to_string())?;
    let Some(row) = rows.next().map_err(|err| err.to_string())? else {
        return Ok(Value::Null);
    };
    let (_, _, push_props_json, _) = row_to_connection(row, 0).map_err(|err| err.to_string())?;
    match push_props_json {
        Some(raw) => Ok(serde_json::from_str(&raw).unwrap_or(Value::Null)),
        None => Ok(json!({
            "payloadFormatIndicator": null,
            "messageExpiryInterval": null,
            "topicAlias": null,
            "responseTopic": null,
            "correlationData": null,
            "userProperties": null,
            "subscriptionIdentifier": null,
            "contentType": null,
        })),
    }
}

pub fn connection_get_push_message(conn: &Connection, connection_id: &str) -> Result<Value, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT \"pushMessage\" FROM \"ConnectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
            params![connection_id],
            |r| r.get(0),
        )
        .ok()
        .flatten();
    Ok(parse_json_opt(raw))
}

pub fn connection_update_push_message(
    conn: &Connection,
    connection_id: &str,
    push_message: &Value,
) -> Result<Value, String> {
    let encoded = json_stringify_opt(Some(push_message));
    conn.execute(
        "UPDATE \"ConnectionEntity\" SET \"pushMessage\" = ?1 WHERE \"id\" = ?2",
        params![encoded, connection_id],
    )
    .map_err(|err| format!("Failed to update pushMessage: {}", err))?;
    Ok(Value::Null)
}

// ---------------------------------------------------------------------------
// Connection backup import (`connectionService.import`)
// ---------------------------------------------------------------------------

fn assert_no_import_conflicts(
    conn: &Connection,
    collections: &[Value],
    connections: &[Value],
) -> Result<(), String> {
    let col_ids: Vec<&str> = collections
        .iter()
        .filter_map(|c| c.get("id").and_then(Value::as_str))
        .collect();
    for chunk in col_ids.chunks(999) {
        let ph = std::iter::repeat("?").take(chunk.len()).collect::<Vec<_>>().join(",");
        let sql = format!("SELECT \"id\" FROM \"ConnectionEntity\" WHERE \"id\" IN ({}) LIMIT 1", ph);
        if let Ok(taken) = conn.query_row(&sql, params_from_iter(chunk.iter()), |r| r.get::<_, String>(0)) {
            return Err(format!("Conflicting collection ID: {}", taken));
        }
    }

    let conn_ids: Vec<&str> = connections
        .iter()
        .filter_map(|c| c.get("id").and_then(Value::as_str))
        .collect();
    for chunk in conn_ids.chunks(999) {
        let ph = std::iter::repeat("?").take(chunk.len()).collect::<Vec<_>>().join(",");
        let sql = format!("SELECT \"id\" FROM \"CollectionEntity\" WHERE \"id\" IN ({}) LIMIT 1", ph);
        if let Ok(taken) = conn.query_row(&sql, params_from_iter(chunk.iter()), |r| r.get::<_, String>(0)) {
            return Err(format!("Conflicting connection ID: {}", taken));
        }
    }

    for (table, key) in [("MessageEntity", "messages"), ("SubscriptionEntity", "subscriptions")] {
        let mut owners: HashMap<&str, &str> = HashMap::new();
        for c in connections {
            let cid = c.get("id").and_then(Value::as_str).unwrap_or("");
            if let Some(arr) = c.get(key).and_then(Value::as_array) {
                for child in arr {
                    if let Some(child_id) = child.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        owners.insert(child_id, cid);
                    }
                }
            }
        }
        let keys: Vec<&str> = owners.keys().copied().collect();
        for chunk in keys.chunks(999) {
            let ph = std::iter::repeat("?").take(chunk.len()).collect::<Vec<_>>().join(",");
            let sql = format!(
                "SELECT \"id\", \"connection_id\" FROM \"{}\" WHERE \"id\" IN ({})",
                table, ph
            );
            let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
            let found = stmt
                .query_map(params_from_iter(chunk.iter()), |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                })
                .map_err(|err| err.to_string())?;
            for row in found {
                let (rid, owner) = row.map_err(|err| err.to_string())?;
                if owner.as_deref() != owners.get(rid.as_str()).copied() {
                    return Err(format!("Conflicting child ID: {}", rid));
                }
            }
        }
    }

    for c in connections {
        let cid = c.get("id").and_then(Value::as_str).unwrap_or("");
        if let Some(wid) = c
            .get("will")
            .and_then(Value::as_object)
            .and_then(|w| w.get("id"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            let owner: Option<String> = conn
                .query_row(
                    "SELECT \"id\" FROM \"ConnectionEntity\" WHERE \"willId\" = ?1 LIMIT 1",
                    params![wid],
                    |r| r.get(0),
                )
                .ok();
            if let Some(ref existing_cid) = owner {
                if existing_cid != cid {
                    return Err(format!("Conflicting will ID: {}", wid));
                }
            }
        }
    }
    Ok(())
}

pub fn connection_import(
    conn: &Connection,
    data: &Value,
    on_progress: &dyn Fn(f64),
) -> Result<Value, String> {
    let total_records = data.as_array().map(|a| a.len()).unwrap_or(0);
    let outcome = (|| -> Result<(), String> {
        let (collections, raw_connections) = crate::db::transfer::read_connection_backup(data)?;
        let records: Vec<Value> = raw_connections
            .into_iter()
            .map(|mut c| {
                if let Some(obj) = c.as_object_mut() {
                    let has_id = obj
                        .get("id")
                        .and_then(Value::as_str)
                        .map(|s| !s.is_empty())
                        .unwrap_or(false);
                    if !has_id {
                        obj.insert("id".into(), Value::String(new_uuid()));
                    }
                }
                c
            })
            .collect();

        conn.execute_batch("SAVEPOINT sp_conn_import;")
            .map_err(|err| err.to_string())?;
        let tx_res = (|| -> Result<(), String> {
            assert_no_import_conflicts(conn, &collections, &records)?;
            let denom = total_records.max(1) as f64;
            let mut completed = 0usize;

            for col in &collections {
                let id = col.get("id").and_then(Value::as_str).unwrap_or("");
                let name = col.get("name").and_then(Value::as_str).unwrap_or("");
                let order_id = json_opt_i64(col.get("orderId")).unwrap_or(0);
                let parent_id = col.get("parentId").and_then(Value::as_str).filter(|s| !s.is_empty());
                conn.execute(
                    "INSERT INTO \"CollectionEntity\" (\"id\", \"name\", \"orderId\", \"isCollection\", \"parentId\") \
                     VALUES (?1, ?2, ?3, 1, ?4) \
                     ON CONFLICT(\"id\") DO UPDATE SET \
                       \"name\" = excluded.\"name\", \
                       \"orderId\" = excluded.\"orderId\", \
                       \"isCollection\" = 1, \
                       \"parentId\" = excluded.\"parentId\"",
                    params![id, name, order_id, parent_id],
                )
                .map_err(|err| format!("Failed to import collection '{}': {}", id, err))?;
                completed += 1;
                on_progress(completed as f64 / denom);
            }
            if !collections.is_empty() {
                rebuild_closure_table(conn, "CollectionEntity", "CollectionEntity_closure")?;
            }

            for c in &records {
                let cid = c.get("id").and_then(Value::as_str).unwrap_or("");
                save_connection_in_tx(conn, cid, c)?;
                on_progress((completed as f64 + 1.0 / 3.0) / denom);

                if let Some(subs) = c.get("subscriptions").filter(|v| v.is_array()) {
                    update_subscriptions_in_tx(conn, cid, subs)?;
                }
                on_progress((completed as f64 + 2.0 / 3.0) / denom);

                if let Some(msgs) = c.get("messages").filter(|v| v.as_array().map(|a| !a.is_empty()).unwrap_or(false)) {
                    let base = completed;
                    crate::db::message::import_msgs_in_tx(conn, msgs, cid, &|p| {
                        on_progress((base as f64 + (2.0 + p) / 3.0) / denom);
                    })?;
                } else {
                    on_progress((completed + 1) as f64 / denom);
                }
                completed += 1;
            }
            Ok(())
        })();

        match tx_res {
            Ok(()) => {
                conn.execute_batch("RELEASE SAVEPOINT sp_conn_import;")
                    .map_err(|err| err.to_string())?;
                on_progress(1.0);
                Ok(())
            }
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_conn_import; RELEASE SAVEPOINT sp_conn_import;");
                Err(err)
            }
        }
    })();

    // TS `ConnectionService.import` returns 'ok' on success or error message string on failure.
    match outcome {
        Ok(()) => Ok(Value::String("ok".to_string())),
        Err(msg) => Ok(Value::String(msg)),
    }
}

// ---------------------------------------------------------------------------
// Collection service (2-query tree assembly)
// ---------------------------------------------------------------------------

struct RawCollection {
    id: String,
    name: String,
    order_id: Option<i64>,
    parent_id: Option<String>,
}

fn load_all_collections_raw(conn: &Connection) -> Result<Vec<RawCollection>, String> {
    let mut stmt = conn
        .prepare("SELECT \"id\", \"name\", \"orderId\", \"parentId\" FROM \"CollectionEntity\"")
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(RawCollection {
                id: r.get(0)?,
                name: r.get(1)?,
                order_id: r.get(2)?,
                parent_id: r.get(3)?,
            })
        })
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(rows)
}

pub fn collection_get_all(conn: &Connection) -> Result<Value, String> {
    // Exactly 2 SQL queries: all collections + all connections, partitioned in memory.
    let raw_collections = load_all_collections_raw(conn)?;
    let all_connections = {
        let sql = format!("SELECT {} FROM \"ConnectionEntity\"", CONNECTION_COLUMNS);
        let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
        let res = stmt
            .query_map([], |r| {
                let (m, _, _, _) = row_to_connection(r, 0)?;
                Ok(m)
            })
            .map_err(|err| err.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| err.to_string())?;
        res
    };

    let mut top_connections: Vec<Value> = Vec::new();
    let mut conns_by_parent: HashMap<String, Vec<Value>> = HashMap::new();
    for c in all_connections {
        match c.get("parentId").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            Some(pid) => conns_by_parent.entry(pid.to_string()).or_default().push(c),
            None => top_connections.push(c),
        }
    }

    let col_ids: HashSet<String> = raw_collections.iter().map(|c| c.id.clone()).collect();
    let mut col_by_id: HashMap<String, RawCollection> = HashMap::new();
    let mut child_cols_by_parent: HashMap<String, Vec<String>> = HashMap::new();
    let mut roots: Vec<String> = Vec::new();
    for col in raw_collections {
        match col.parent_id {
            Some(ref pid) if col_ids.contains(pid) => {
                child_cols_by_parent.entry(pid.clone()).or_default().push(col.id.clone());
            }
            _ => roots.push(col.id.clone()),
        }
        col_by_id.insert(col.id.clone(), col);
    }

    fn build_layer(
        ids: &[String],
        col_by_id: &HashMap<String, RawCollection>,
        child_cols_by_parent: &HashMap<String, Vec<String>>,
        conns_by_parent: &mut HashMap<String, Vec<Value>>,
        visited: &mut HashSet<String>,
    ) -> Vec<Value> {
        let mut res = Vec::new();
        for id in ids {
            if !visited.insert(id.clone()) {
                continue;
            }
            let Some(col) = col_by_id.get(id) else {
                continue;
            };
            let sub_cols = child_cols_by_parent
                .get(id)
                .map(|kids| build_layer(kids, col_by_id, child_cols_by_parent, conns_by_parent, visited))
                .unwrap_or_default();
            let sub_conns = conns_by_parent.remove(id).unwrap_or_default();
            let mut children = Vec::with_capacity(sub_cols.len() + sub_conns.len());
            children.extend(sub_cols);
            children.extend(sub_conns);

            res.push(json!({
                "id": col.id,
                "name": col.name,
                "children": children,
                "isCollection": true,
                "isEdit": false,
                "orderId": opt_i64_to_val(col.order_id),
            }));
        }
        res
    }

    let mut visited = HashSet::new();
    let mut result = build_layer(
        &roots,
        &col_by_id,
        &child_cols_by_parent,
        &mut conns_by_parent,
        &mut visited,
    );
    result.extend(top_connections);
    Ok(Value::Array(result))
}

fn travel_collection_tree(
    conn: &Connection,
    nodes: &[Value],
    parent_id: Option<&str>,
) -> Result<(Vec<Value>, Vec<Value>), String> {
    let mut collections = Vec::new();
    let mut connections = Vec::new();

    for (idx, node) in nodes.iter().enumerate() {
        let Some(obj) = node.as_object() else {
            continue;
        };
        if json_bool(obj.get("isCollection"), false) {
            let col_id = obj
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(new_collection_id);
            let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
            let order_id = idx as i64;
            conn.execute(
                "INSERT INTO \"CollectionEntity\" (\"id\", \"name\", \"orderId\", \"isCollection\", \"parentId\") \
                 VALUES (?1, ?2, ?3, 1, ?4) \
                 ON CONFLICT(\"id\") DO UPDATE SET \
                   \"name\" = excluded.\"name\", \
                   \"orderId\" = excluded.\"orderId\", \
                   \"isCollection\" = 1, \
                   \"parentId\" = excluded.\"parentId\"",
                params![col_id, name, order_id, parent_id],
            )
            .map_err(|err| format!("Failed to save collection '{}': {}", col_id, err))?;

            let kids = obj.get("children").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
            let (sub_cols, sub_conns) = travel_collection_tree(conn, kids, Some(&col_id))?;
            let mut item = obj.clone();
            item.insert("id".into(), Value::String(col_id));
            item.insert("orderId".into(), Value::Number(order_id.into()));
            item.insert("parentId".into(), opt_str_to_val(parent_id.map(ToOwned::to_owned)));
            item.insert("children".into(), Value::Array(sub_cols));
            item.insert("connections".into(), Value::Array(sub_conns));
            collections.push(Value::Object(item));
        } else {
            let client_id = obj.get("clientId").and_then(Value::as_str).unwrap_or("");
            let existing_id: Option<String> = conn
                .query_row(
                    "SELECT \"id\" FROM \"ConnectionEntity\" WHERE \"client_id\" = ?1 LIMIT 1",
                    params![client_id],
                    |r| r.get(0),
                )
                .ok();
            let cid = existing_id
                .or_else(|| {
                    obj.get("id")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(ToOwned::to_owned)
                })
                .unwrap_or_else(new_uuid);

            let mut conn_val = Value::Object(obj.clone());
            if let Some(m) = conn_val.as_object_mut() {
                m.insert("id".into(), Value::String(cid.clone()));
                m.insert("orderId".into(), Value::Number((idx as i64).into()));
                m.insert("parentId".into(), opt_str_to_val(parent_id.map(ToOwned::to_owned)));
            }
            if !conn_val.get("will").map(Value::is_object).unwrap_or(false) {
                if let Some(m) = conn_val.as_object_mut() {
                    m.insert(
                        "will".into(),
                        json!({
                            "lastWillTopic": "",
                            "lastWillPayload": "",
                            "lastWillPayloadType": "Plaintext",
                            "lastWillQos": 0,
                            "lastWillRetain": false,
                            "properties": { "contentType": "" }
                        }),
                    );
                }
            }
            save_connection_in_tx(conn, &cid, &conn_val)?;
            connections.push(conn_val);
        }
    }
    Ok((collections, connections))
}

pub fn collection_set_all(conn: &Connection, data: Option<&Value>) -> Result<Value, String> {
    let Some(arr) = data.and_then(Value::as_array) else {
        return Ok(Value::Null);
    };
    if arr.is_empty() {
        return Ok(Value::Null);
    }
    conn.execute_batch("SAVEPOINT sp_col_set_all;")
        .map_err(|err| err.to_string())?;
    let res = (|| -> Result<Value, String> {
        let (cols, conns) = travel_collection_tree(conn, arr, None)?;
        rebuild_closure_table(conn, "CollectionEntity", "CollectionEntity_closure")?;
        let mut out = cols;
        out.extend(conns);
        Ok(Value::Array(out))
    })();
    match res {
        Ok(val) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_col_set_all;")
                .map_err(|err| err.to_string())?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_col_set_all; RELEASE SAVEPOINT sp_col_set_all;");
            Err(err)
        }
    }
}

pub fn collection_add(
    conn: &Connection,
    data: &Value,
    parent_id: Option<&str>,
) -> Result<Value, String> {
    let obj = data.as_object().ok_or_else(|| "Invalid collection data".to_string())?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(new_collection_id);
    let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
    let order_id = json_opt_i64(obj.get("orderId")).unwrap_or(0);
    let valid_parent = match parent_id.filter(|s| !s.is_empty()) {
        Some(pid) if collection_exists(conn, pid)? => Some(pid.to_string()),
        _ => None,
    };

    conn.execute_batch("SAVEPOINT sp_col_add;")
        .map_err(|err| err.to_string())?;
    let res = (|| -> Result<Value, String> {
        conn.execute(
            "INSERT INTO \"CollectionEntity\" (\"id\", \"name\", \"orderId\", \"isCollection\", \"parentId\") \
             VALUES (?1, ?2, ?3, 1, ?4) \
             ON CONFLICT(\"id\") DO UPDATE SET \
               \"name\" = excluded.\"name\", \
               \"orderId\" = excluded.\"orderId\", \
               \"isCollection\" = 1, \
               \"parentId\" = excluded.\"parentId\"",
            params![id, name, order_id, valid_parent],
        )
        .map_err(|err| format!("Failed to add collection '{}': {}", id, err))?;
        upsert_closure_node(conn, "CollectionEntity_closure", &id, valid_parent.as_deref())?;
        Ok(json!({
            "id": id,
            "name": name,
            "orderId": order_id,
            "isCollection": true,
            "parentId": opt_str_to_val(valid_parent),
            "children": [],
            "connections": [],
        }))
    })();
    match res {
        Ok(val) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_col_add;")
                .map_err(|err| err.to_string())?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_col_add; RELEASE SAVEPOINT sp_col_add;");
            Err(err)
        }
    }
}

pub fn collection_update(
    conn: &Connection,
    data: &Value,
    parent_id: Option<&str>,
) -> Result<Value, String> {
    let obj = data.as_object().ok_or_else(|| "Invalid collection data".to_string())?;
    let Some(id) = obj.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return Ok(Value::Null);
    };
    let existing: Option<(String, Option<i64>, Option<String>)> = conn
        .query_row(
            "SELECT \"name\", \"orderId\", \"parentId\" FROM \"CollectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok();
    let Some((old_name, old_order, old_parent)) = existing else {
        return Ok(Value::Null);
    };

    let name = obj.get("name").and_then(Value::as_str).unwrap_or(&old_name);
    let order_id = if obj.contains_key("orderId") {
        json_opt_i64(obj.get("orderId"))
    } else {
        old_order
    };
    let new_parent = match parent_id {
        Some(pid) if !pid.is_empty() && collection_exists(conn, pid)? => Some(pid.to_string()),
        Some(_) => None,
        None => old_parent.clone(),
    };

    conn.execute_batch("SAVEPOINT sp_col_update;")
        .map_err(|err| err.to_string())?;
    let res = (|| -> Result<(), String> {
        conn.execute(
            "UPDATE \"CollectionEntity\" SET \"name\" = ?1, \"orderId\" = ?2, \"parentId\" = ?3 WHERE \"id\" = ?4",
            params![name, order_id, new_parent, id],
        )
        .map_err(|err| err.to_string())?;
        if new_parent != old_parent {
            rebuild_closure_table(conn, "CollectionEntity", "CollectionEntity_closure")?;
        }
        Ok(())
    })();
    match res {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_col_update;")
                .map_err(|err| err.to_string())?;
            Ok(Value::Null)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_col_update; RELEASE SAVEPOINT sp_col_update;");
            Err(err)
        }
    }
}

pub fn collection_delete(conn: &Connection, collection_id: &str) -> Result<Value, String> {
    if !collection_exists(conn, collection_id)? {
        return Ok(Value::Null);
    }

    conn.execute_batch("SAVEPOINT sp_col_delete;")
        .map_err(|err| err.to_string())?;
    let res = (|| -> Result<(), String> {
        // Recursive CTE works even if a legacy DB had stale closure entries.
        let mut stmt = conn
            .prepare(
                "WITH RECURSIVE tree AS (\
                   SELECT \"id\" FROM \"CollectionEntity\" WHERE \"id\" = ?1 \
                   UNION \
                   SELECT c.\"id\" FROM \"CollectionEntity\" c JOIN tree ON c.\"parentId\" = tree.\"id\"\
                 ) SELECT \"id\" FROM tree",
            )
            .map_err(|err| err.to_string())?;
        let col_ids: Vec<String> = stmt
            .query_map(params![collection_id], |r| r.get(0))
            .map_err(|err| err.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| err.to_string())?;

        // Delete topic nodes + connections under all descendant collections first.
        let mut conn_ids: Vec<String> = Vec::new();
        for chunk in col_ids.chunks(999) {
            let ph = std::iter::repeat("?").take(chunk.len()).collect::<Vec<_>>().join(",");
            let sql = format!(
                "SELECT \"id\" FROM \"ConnectionEntity\" WHERE \"parent_id\" IN ({})",
                ph
            );
            let mut cs = conn.prepare(&sql).map_err(|err| err.to_string())?;
            let found = cs
                .query_map(params_from_iter(chunk.iter()), |r| r.get::<_, String>(0))
                .map_err(|err| err.to_string())?;
            for r in found {
                conn_ids.push(r.map_err(|err| err.to_string())?);
            }
        }
        for cid in &conn_ids {
            let _ = connection_delete(conn, cid)?;
        }

        // Break self-referential parentId FKs (ON DELETE NO ACTION) before deleting collections.
        for chunk in col_ids.chunks(999) {
            let ph = std::iter::repeat("?").take(chunk.len()).collect::<Vec<_>>().join(",");
            let upd = format!(
                "UPDATE \"CollectionEntity\" SET \"parentId\" = NULL WHERE \"id\" IN ({})",
                ph
            );
            conn.execute(&upd, params_from_iter(chunk.iter()))
                .map_err(|err| err.to_string())?;
        }
        for chunk in col_ids.chunks(999) {
            let ph = std::iter::repeat("?").take(chunk.len()).collect::<Vec<_>>().join(",");
            let del = format!("DELETE FROM \"CollectionEntity\" WHERE \"id\" IN ({})", ph);
            conn.execute(&del, params_from_iter(chunk.iter()))
                .map_err(|err| err.to_string())?;
        }
        Ok(())
    })();

    match res {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_col_delete;")
                .map_err(|err| err.to_string())?;
            Ok(Value::Null)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_col_delete; RELEASE SAVEPOINT sp_col_delete;");
            Err(err)
        }
    }
}

pub fn collection_update_collection_id(
    conn: &Connection,
    id: Option<&str>,
    updated_collection_id: Option<&str>,
) -> Result<Value, String> {
    let Some(id) = id.filter(|s| !s.is_empty()) else {
        return Ok(Value::Null);
    };
    let existing: Option<(String, Option<i64>)> = conn
        .query_row(
            "SELECT \"name\", \"orderId\" FROM \"CollectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    let Some((name, order_id)) = existing else {
        return Ok(Value::Null);
    };
    let new_parent = match updated_collection_id.filter(|s| !s.is_empty()) {
        Some(pid) if pid != id && collection_exists(conn, pid)? => Some(pid.to_string()),
        _ => None,
    };

    // Guard against moving a collection into its own descendant.
    if let Some(ref pid) = new_parent {
        let is_desc: Option<String> = conn
            .query_row(
                "WITH RECURSIVE tree AS (\
                   SELECT \"id\" FROM \"CollectionEntity\" WHERE \"id\" = ?1 \
                   UNION \
                   SELECT c.\"id\" FROM \"CollectionEntity\" c JOIN tree ON c.\"parentId\" = tree.\"id\"\
                 ) SELECT \"id\" FROM tree WHERE \"id\" = ?2 LIMIT 1",
                params![id, pid],
                |r| r.get(0),
            )
            .ok();
        if is_desc.is_some() {
            return Err("Cannot move collection into its own descendant".to_string());
        }
    }

    conn.execute_batch("SAVEPOINT sp_col_move;")
        .map_err(|err| err.to_string())?;
    let res = (|| -> Result<(), String> {
        conn.execute(
            "UPDATE \"CollectionEntity\" SET \"parentId\" = ?1 WHERE \"id\" = ?2",
            params![new_parent, id],
        )
        .map_err(|err| err.to_string())?;
        rebuild_closure_table(conn, "CollectionEntity", "CollectionEntity_closure")?;
        Ok(())
    })();
    match res {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT sp_col_move;")
                .map_err(|err| err.to_string())?;
            Ok(json!({
                "id": id,
                "name": name,
                "orderId": opt_i64_to_val(order_id),
                "isCollection": true,
                "parentId": opt_str_to_val(new_parent),
            }))
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT sp_col_move; RELEASE SAVEPOINT sp_col_move;");
            Err(err)
        }
    }
}

pub fn collection_update_sequence_id(
    conn: &Connection,
    id: Option<&str>,
    sequence_id: i64,
) -> Result<Value, String> {
    let Some(id) = id.filter(|s| !s.is_empty()) else {
        return Ok(Value::Null);
    };
    conn.execute(
        "UPDATE \"CollectionEntity\" SET \"orderId\" = ?1 WHERE \"id\" = ?2",
        params![sequence_id, id],
    )
    .map_err(|err| err.to_string())?;
    Ok(Value::Null)
}

pub fn collection_get_for_export(
    conn: &Connection,
    connection_id: Option<&str>,
) -> Result<Vec<Value>, String> {
    let rows = load_all_collections_raw(conn)?;
    if let Some(cid) = connection_id {
        let parent_id: Option<String> = conn
            .query_row(
                "SELECT \"parent_id\" FROM \"ConnectionEntity\" WHERE \"id\" = ?1 LIMIT 1",
                params![cid],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        let Some(pid) = parent_id else {
            return Ok(Vec::new());
        };
        let by_id: HashMap<String, RawCollection> = rows.into_iter().map(|c| (c.id.clone(), c)).collect();
        let mut needed: Vec<Value> = Vec::new();
        let mut seen = HashSet::new();
        let mut cursor = Some(pid);
        while let Some(id) = cursor {
            if !seen.insert(id.clone()) {
                break;
            }
            if let Some(col) = by_id.get(&id) {
                needed.push(json!({
                    "id": col.id,
                    "name": col.name,
                    "orderId": opt_i64_to_val(col.order_id),
                    "isCollection": true,
                    "parentId": opt_str_to_val(col.parent_id.clone()),
                }));
                cursor = col.parent_id.clone();
            } else {
                break;
            }
        }
        needed.reverse();
        Ok(needed)
    } else {
        Ok(rows
            .into_iter()
            .map(|col| {
                json!({
                    "id": col.id,
                    "name": col.name,
                    "orderId": opt_i64_to_val(col.order_id),
                    "isCollection": true,
                    "parentId": opt_str_to_val(col.parent_id),
                })
            })
            .collect())
    }
}

// ---------------------------------------------------------------------------
// Setting service
// ---------------------------------------------------------------------------

pub fn setting_set(conn: &Connection) -> Result<Value, String> {
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM \"SettingEntity\"", [], |r| r.get(0))
        .map_err(|err| err.to_string())?;
    if count > 0 {
        return Ok(Value::Null);
    }
    ensure_default_setting(conn)?;
    setting_get(conn)
}

pub fn setting_get(conn: &Connection) -> Result<Value, String> {
    let sql = format!("SELECT {} FROM \"SettingEntity\" LIMIT 1", SETTING_COLUMNS);
    let mut stmt = conn.prepare(&sql).map_err(|err| err.to_string())?;
    let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
    if let Some(row) = rows.next().map_err(|err| err.to_string())? {
        row_to_setting(row).map_err(|err| err.to_string())
    } else {
        Ok(Value::Null)
    }
}

pub fn setting_update(conn: &Connection, payload: &Value) -> Result<Value, String> {
    ensure_default_setting(conn)?;
    let existing = setting_get(conn)?;
    let Some(id) = existing.get("id").and_then(Value::as_str).map(ToOwned::to_owned) else {
        return Ok(Value::Null);
    };
    let mut merged: Map<String, Value> = existing.as_object().cloned().unwrap_or_default();
    if let Some(patch) = payload.as_object() {
        for (k, v) in patch {
            if k != "id" {
                merged.insert(k.clone(), v.clone());
            }
        }
    }

    let current_lang = merged
        .get("currentLang")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "zh" | "en" | "ja" | "tr" | "hu" | "ko"))
        .unwrap_or("en");
    let current_theme = merged
        .get("currentTheme")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "light" | "dark" | "night"))
        .unwrap_or("light");
    let log_level = merged
        .get("logLevel")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "debug" | "info" | "warn" | "error"))
        .unwrap_or("info");

    conn.execute(
        "UPDATE \"SettingEntity\" SET \
         \"width\" = ?1, \"height\" = ?2, \"autoCheck\" = ?3, \"currentLang\" = ?4, \
         \"currentTheme\" = ?5, \"maxReconnectTimes\" = ?6, \"autoResub\" = ?7, \
         \"syncOsTheme\" = ?8, \"multiTopics\" = ?9, \"jsonHighlight\" = ?10, \
         \"openAIAPIKey\" = ?11, \"model\" = ?12, \"enableAgent\" = ?13, \
         \"logLevel\" = ?14, \"openAIAPIHost\" = ?15, \"ignoreQoS0Message\" = ?16 \
         WHERE \"id\" = ?17",
        params![
            json_i64(merged.get("width"), 1025),
            json_i64(merged.get("height"), 749),
            if json_bool(merged.get("autoCheck"), true) { 1 } else { 0 },
            current_lang,
            current_theme,
            json_i64(merged.get("maxReconnectTimes"), 10),
            if json_bool(merged.get("autoResub"), true) { 1 } else { 0 },
            if json_bool(merged.get("syncOsTheme"), false) { 1 } else { 0 },
            if json_bool(merged.get("multiTopics"), true) { 1 } else { 0 },
            if json_bool(merged.get("jsonHighlight"), true) { 1 } else { 0 },
            merged.get("openAIAPIKey").and_then(Value::as_str).unwrap_or(""),
            merged.get("model").and_then(Value::as_str).unwrap_or("gpt-4o"),
            if json_bool(merged.get("enableAgent"), true) { 1 } else { 0 },
            log_level,
            merged
                .get("openAIAPIHost")
                .and_then(Value::as_str)
                .unwrap_or("https://api.openai.com/v1"),
            if json_bool(merged.get("ignoreQoS0Message"), false) { 1 } else { 0 },
            id,
        ],
    )
    .map_err(|err| format!("Failed to update SettingEntity: {}", err))?;

    let _ = opt_bool_to_val; // keep helper used cleanly
    setting_get(conn)
}
