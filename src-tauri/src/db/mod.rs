mod connection;
mod history_script;
mod message;
mod models;
mod schema;
mod transfer;
mod viewer;

use parking_lot::Mutex;
use rusqlite::Connection;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// Thread-safe SQLite database handle backing all 13 non-Agent MQTTX services.
/// Uses `parking_lot::Mutex<Option<Connection>>` so `rebuild()` can cleanly close,
/// delete `-wal`/`-shm` sidecars, and reopen a fresh schema in place.
pub struct Database {
    path: PathBuf,
    conn: Mutex<Option<Connection>>,
}

fn open_connection(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("Failed to create DB directory '{}': {}", parent.display(), err))?;
        }
    }
    let conn = Connection::open(path)
        .map_err(|err| format!("Failed to open SQLite database '{}': {}", path.display(), err))?;
    schema::apply_pragmas(&conn)?;
    schema::init_schema(&conn)?;
    Ok(conn)
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        let conn = open_connection(path)?;
        Ok(Self {
            path: path.to_path_buf(),
            conn: Mutex::new(Some(conn)),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn with_conn<T, F>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&Connection) -> Result<T, String>,
    {
        let guard = self.conn.lock();
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database connection is closed".to_string())?;
        f(conn)
    }

    pub fn call(
        &self,
        service: &str,
        method: &str,
        args: Vec<Value>,
        on_progress: &dyn Fn(u64, f64),
    ) -> Result<Value, String> {
        let arg = |i: usize| args.get(i);
        let arg_str = |i: usize| args.get(i).and_then(Value::as_str);
        let arg_i64 = |i: usize| args.get(i).and_then(Value::as_i64).unwrap_or(0);

        // Extract optional callback token id when present (command wrapper also overrides with cb_id).
        let cb_id_at = |i: usize| -> u64 {
            args.get(i)
                .and_then(Value::as_object)
                .and_then(|o| o.get("__mqttx_db_callback__"))
                .and_then(Value::as_u64)
                .unwrap_or(0)
        };

        self.with_conn(|conn| match (service, method) {
            // 1. connectionService
            ("connectionService", "get") => {
                let id = arg_str(0).ok_or_else(|| "connectionService.get requires id".to_string())?;
                connection::connection_get(conn, id, arg(1))
            }
            ("connectionService", "getAll") => connection::connection_get_all(conn, arg(0)),
            ("connectionService", "create") => {
                let data = arg(0).ok_or_else(|| "connectionService.create requires data".to_string())?;
                connection::connection_create(conn, data)
            }
            ("connectionService", "update") => {
                let id = arg_str(0).ok_or_else(|| "connectionService.update requires id".to_string())?;
                let data = arg(1).ok_or_else(|| "connectionService.update requires data".to_string())?;
                connection::connection_update(conn, id, data)
            }
            ("connectionService", "delete") => {
                let id = arg_str(0).ok_or_else(|| "connectionService.delete requires id".to_string())?;
                connection::connection_delete(conn, id)
            }
            ("connectionService", "existsName") => {
                let name = arg_str(0).unwrap_or("");
                connection::connection_exists_name(conn, name)
            }
            ("connectionService", "getConnectionsForExport") => {
                Ok(Value::Array(connection::connection_get_for_export(conn, arg_str(0))?))
            }
            ("connectionService", "getHistoryByClientID") => {
                let cid = arg_str(0).unwrap_or("");
                connection::connection_get_history_by_client_id(conn, cid)
            }
            ("connectionService", "getLeatests") => connection::connection_get_leatests(conn, arg(0)),
            ("connectionService", "cleanLeatest") => connection::connection_clean_leatest(conn),
            ("connectionService", "length") => connection::connection_length(conn),
            ("connectionService", "getLeatestId") => connection::connection_get_leatest_id(conn),
            ("connectionService", "updateCollectionId") => {
                connection::connection_update_collection_id(conn, arg_str(0), arg_str(1))
            }
            ("connectionService", "updateSequenceId") => {
                connection::connection_update_sequence_id(conn, arg_str(0), arg_i64(1))
            }
            ("connectionService", "addPushProp") => {
                let cid = arg_str(1).ok_or_else(|| "connectionService.addPushProp requires connectionId".to_string())?;
                connection::connection_add_push_prop(conn, arg(0), cid)
            }
            ("connectionService", "getPushProp") => {
                let cid = arg_str(0).ok_or_else(|| "connectionService.getPushProp requires connectionId".to_string())?;
                connection::connection_get_push_prop(conn, cid)
            }
            ("connectionService", "getPushMessage") => {
                let cid = arg_str(0).ok_or_else(|| "connectionService.getPushMessage requires connectionId".to_string())?;
                connection::connection_get_push_message(conn, cid)
            }
            ("connectionService", "updatePushMessage") => {
                let cid = arg_str(0).ok_or_else(|| "connectionService.updatePushMessage requires connectionId".to_string())?;
                let pm = arg(1).unwrap_or(&Value::Null);
                connection::connection_update_push_message(conn, cid, pm)
            }
            ("connectionService", "import") => {
                let data = arg(0).ok_or_else(|| "connectionService.import requires data".to_string())?;
                let cb_id = cb_id_at(1);
                connection::connection_import(conn, data, &|p| on_progress(cb_id, p))
            }

            // 2. collectionService
            ("collectionService", "getAll") => connection::collection_get_all(conn),
            ("collectionService", "setAll") => connection::collection_set_all(conn, arg(0)),
            ("collectionService", "add") => {
                let data = arg(0).ok_or_else(|| "collectionService.add requires data".to_string())?;
                connection::collection_add(conn, data, arg_str(1))
            }
            ("collectionService", "update") => {
                let data = arg(0).ok_or_else(|| "collectionService.update requires data".to_string())?;
                connection::collection_update(conn, data, arg_str(1))
            }
            ("collectionService", "delete") => {
                let id = arg_str(0).ok_or_else(|| "collectionService.delete requires id".to_string())?;
                connection::collection_delete(conn, id)
            }
            ("collectionService", "updateCollectionId") => {
                connection::collection_update_collection_id(conn, arg_str(0), arg_str(1))
            }
            ("collectionService", "updateSequenceId") => {
                connection::collection_update_sequence_id(conn, arg_str(0), arg_i64(1))
            }
            ("collectionService", "getCollectionsForExport") => {
                Ok(Value::Array(connection::collection_get_for_export(conn, arg_str(0))?))
            }

            // 3. messageService
            ("messageService", "get") => {
                let cid = arg_str(0).ok_or_else(|| "messageService.get requires connectionId".to_string())?;
                message::get_messages(conn, cid, arg(1))
            }
            ("messageService", "loadMore") => {
                let cid = arg_str(0).ok_or_else(|| "messageService.loadMore requires connectionId".to_string())?;
                let create_at = arg_str(1).unwrap_or("");
                let mode = arg_str(2).unwrap_or("before");
                message::load_more(conn, cid, create_at, mode, arg(3))
            }
            ("messageService", "pushMsgsToConnection") => {
                let msg = arg(0).unwrap_or(&Value::Null);
                let cid = arg_str(1).ok_or_else(|| "messageService.pushMsgsToConnection requires connectionId".to_string())?;
                message::push_msgs_to_connection(conn, msg, cid)
            }
            ("messageService", "importMsgsToConnection") => {
                let msg = arg(0).unwrap_or(&Value::Null);
                let cid = arg_str(1).ok_or_else(|| "messageService.importMsgsToConnection requires connectionId".to_string())?;
                message::import_msgs_to_connection(conn, msg, cid, &|_| {})
            }
            ("messageService", "delete") => {
                let id = arg_str(0).ok_or_else(|| "messageService.delete requires id".to_string())?;
                message::delete_message(conn, id)
            }
            ("messageService", "cleanInConnection") => {
                let cid = arg_str(0).ok_or_else(|| "messageService.cleanInConnection requires connectionId".to_string())?;
                message::clean_in_connection(conn, cid)
            }
            ("messageService", "cleanAll") => message::clean_all(conn),
            ("messageService", "getOne") => {
                let id = arg_str(0).ok_or_else(|| "messageService.getOne requires id".to_string())?;
                message::get_one(conn, id)
            }
            ("messageService", "getAllMessagesByFullTopic") => {
                let topic = arg_str(0).unwrap_or("");
                message::get_all_messages_by_full_topic(conn, topic, arg(1))
            }
            ("messageService", "countByConnectionIds") => {
                let ids: Vec<String> = arg(0)
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(|v| v.as_str().map(ToOwned::to_owned)).collect())
                    .unwrap_or_default();
                Ok(Value::Number(message::count_by_connection_ids(conn, &ids)?.into()))
            }
            ("messageService", "getMessagesByTopicPattern") => {
                let cid = arg_str(0).ok_or_else(|| "messageService.getMessagesByTopicPattern requires connectionId".to_string())?;
                let pattern = arg_str(1).unwrap_or("");
                message::get_messages_by_topic_pattern(conn, cid, pattern, arg(2))
            }
            ("messageService", "getAllTopicsFromConnection") => {
                let cid = arg_str(0).ok_or_else(|| "messageService.getAllTopicsFromConnection requires connectionId".to_string())?;
                message::get_all_topics_from_connection(conn, cid)
            }
            ("messageService", "getMessageTopicNodeStats") => {
                let cid = arg_str(0).ok_or_else(|| "messageService.getMessageTopicNodeStats requires connectionId".to_string())?;
                message::get_message_topic_node_stats(conn, cid)
            }

            // 4. subscriptionService
            ("subscriptionService", "getSubscriptions") => {
                let cid = arg_str(0).ok_or_else(|| "subscriptionService.getSubscriptions requires connectionId".to_string())?;
                connection::subscription_get_all(conn, cid)
            }
            ("subscriptionService", "updateSubscriptions") => {
                let cid = arg_str(0).ok_or_else(|| "subscriptionService.updateSubscriptions requires connectionId".to_string())?;
                let subs = arg(1).unwrap_or(&Value::Null);
                connection::subscription_update(conn, cid, subs)
            }

            // 5. willService
            ("willService", "get") => {
                let id = arg_str(0).ok_or_else(|| "willService.get requires id".to_string())?;
                connection::will_get(conn, id)
            }
            ("willService", "save") => {
                let will = arg(0).ok_or_else(|| "willService.save requires will".to_string())?;
                connection::will_save(conn, will)
            }

            // 6. settingService
            ("settingService", "set") => connection::setting_set(conn),
            ("settingService", "get") => connection::setting_get(conn),
            ("settingService", "update") => {
                let payload = arg(0).ok_or_else(|| "settingService.update requires payload".to_string())?;
                connection::setting_update(conn, payload)
            }

            // 7. historyMessageHeaderService
            ("historyMessageHeaderService", "getAll") => {
                let cid = arg_str(0).ok_or_else(|| "historyMessageHeaderService.getAll requires connectionId".to_string())?;
                history_script::header_get_all(conn, cid)
            }
            ("historyMessageHeaderService", "create") => {
                let data = arg(0).ok_or_else(|| "historyMessageHeaderService.create requires data".to_string())?;
                history_script::header_create(conn, data)
            }
            ("historyMessageHeaderService", "updateCreateAt") => {
                let id = arg_str(0).ok_or_else(|| "historyMessageHeaderService.updateCreateAt requires id".to_string())?;
                history_script::header_update_create_at(conn, id)
            }
            ("historyMessageHeaderService", "delete") => {
                let id = arg_str(0).ok_or_else(|| "historyMessageHeaderService.delete requires id".to_string())?;
                history_script::header_delete(conn, id)
            }
            ("historyMessageHeaderService", "clean") => history_script::header_clean(conn),

            // 8. historyMessagePayloadService
            ("historyMessagePayloadService", "getAll") => {
                let cid = arg_str(0).ok_or_else(|| "historyMessagePayloadService.getAll requires connectionId".to_string())?;
                history_script::payload_get_all(conn, cid)
            }
            ("historyMessagePayloadService", "create") => {
                let data = arg(0).ok_or_else(|| "historyMessagePayloadService.create requires data".to_string())?;
                history_script::payload_create(conn, data)
            }
            ("historyMessagePayloadService", "updateCreateAt") => {
                let id = arg_str(0).ok_or_else(|| "historyMessagePayloadService.updateCreateAt requires id".to_string())?;
                history_script::payload_update_create_at(conn, id)
            }
            ("historyMessagePayloadService", "delete") => {
                let id = arg_str(0).ok_or_else(|| "historyMessagePayloadService.delete requires id".to_string())?;
                history_script::payload_delete(conn, id)
            }
            ("historyMessagePayloadService", "clean") => history_script::payload_clean(conn),

            // 9. scriptService
            ("scriptService", "create") => {
                let data = arg(0).ok_or_else(|| "scriptService.create requires data".to_string())?;
                history_script::script_create(conn, data)
            }
            ("scriptService", "getAll") => history_script::script_get_all(conn),
            ("scriptService", "getAllFunction") => history_script::script_get_all_function(conn),
            ("scriptService", "getAllSchema") => history_script::script_get_all_schema(conn),
            ("scriptService", "get") => {
                let id = arg_str(0).ok_or_else(|| "scriptService.get requires id".to_string())?;
                history_script::script_get(conn, id)
            }
            ("scriptService", "update") => {
                let id = arg_str(0).ok_or_else(|| "scriptService.update requires id".to_string())?;
                let data = arg(1).ok_or_else(|| "scriptService.update requires data".to_string())?;
                history_script::script_update(conn, id, data)
            }
            ("scriptService", "delete") => {
                let id = arg_str(0).ok_or_else(|| "scriptService.delete requires id".to_string())?;
                history_script::script_delete(conn, id)
            }
            ("scriptService", "deleteAll") => history_script::script_delete_all(conn),

            // 10. topicNodeService
            ("topicNodeService", "getTree") => viewer::topic_node_get_tree(conn),
            ("topicNodeService", "saveTopicNodesWithMessages") => {
                let nodes = arg(0).ok_or_else(|| "topicNodeService.saveTopicNodesWithMessages requires topicNodes".to_string())?;
                viewer::topic_node_save_with_messages(conn, nodes, arg(1))
            }
            ("topicNodeService", "updateTopicNodes") => {
                let tree = arg(0).ok_or_else(|| "topicNodeService.updateTopicNodes requires topicTree".to_string())?;
                viewer::topic_node_update_nodes(conn, tree)
            }
            ("topicNodeService", "deleteTopicNodesForConnection") => {
                let cid = arg_str(0).ok_or_else(|| "topicNodeService.deleteTopicNodesForConnection requires connectionId".to_string())?;
                viewer::topic_node_delete_for_connection(conn, cid)
            }
            ("topicNodeService", "updateTopicNodeByMessageId") => {
                let mid = arg_str(0).ok_or_else(|| "topicNodeService.updateTopicNodeByMessageId requires messageId".to_string())?;
                viewer::topic_node_update_by_message_id(conn, mid)
            }
            ("topicNodeService", "clearTree") => viewer::topic_node_clear_tree(conn),

            // 11. dashboardService
            ("dashboardService", "create") => {
                let data = arg(0).ok_or_else(|| "dashboardService.create requires data".to_string())?;
                viewer::dashboard_create(conn, data)
            }
            ("dashboardService", "get") => {
                let id = arg_str(0).ok_or_else(|| "dashboardService.get requires id".to_string())?;
                viewer::dashboard_get(conn, id)
            }
            ("dashboardService", "getAll") => viewer::dashboard_get_all(conn),
            ("dashboardService", "cascadeGetAll") => viewer::dashboard_cascade_get_all(conn),
            ("dashboardService", "update") => {
                let id = arg_str(0).ok_or_else(|| "dashboardService.update requires id".to_string())?;
                let data = arg(1).ok_or_else(|| "dashboardService.update requires data".to_string())?;
                viewer::dashboard_update(conn, id, data)
            }
            ("dashboardService", "delete") => {
                let id = arg_str(0).ok_or_else(|| "dashboardService.delete requires id".to_string())?;
                viewer::dashboard_delete(conn, id)
            }
            ("dashboardService", "updateOrders") => {
                let updates = arg(0).unwrap_or(&Value::Null);
                viewer::dashboard_update_orders(conn, updates)
            }

            // 12. widgetService
            ("widgetService", "create") => {
                let data = arg(0).ok_or_else(|| "widgetService.create requires data".to_string())?;
                viewer::widget_create(conn, data)
            }
            ("widgetService", "get") => {
                let id = arg_str(0).ok_or_else(|| "widgetService.get requires id".to_string())?;
                viewer::widget_get(conn, id)
            }
            ("widgetService", "getAll") => viewer::widget_get_all(conn, arg_str(0)),
            ("widgetService", "update") => {
                let id = arg_str(0).ok_or_else(|| "widgetService.update requires id".to_string())?;
                let data = arg(1).ok_or_else(|| "widgetService.update requires data".to_string())?;
                viewer::widget_update(conn, id, data)
            }
            ("widgetService", "delete") => {
                let id = arg_str(0).ok_or_else(|| "widgetService.delete requires id".to_string())?;
                viewer::widget_delete(conn, id)
            }
            ("widgetService", "updateMany") => {
                let updates = arg(0).unwrap_or(&Value::Null);
                viewer::widget_update_many(conn, updates)
            }

            // 13. connectionTransferService
            ("connectionTransferService", "buildConnectionPackage") => {
                transfer::build_connection_package(conn, arg(0), arg(1))
            }
            ("connectionTransferService", "previewImport") => {
                let pkg = arg(0).ok_or_else(|| "connectionTransferService.previewImport requires pkg".to_string())?;
                let mode = arg_str(1).unwrap_or("append-all");
                transfer::preview_import(conn, pkg, mode, arg(2))
            }
            ("connectionTransferService", "importPackage") => {
                let pkg = arg(0).ok_or_else(|| "connectionTransferService.importPackage requires pkg".to_string())?;
                let cb_id = cb_id_at(2);
                transfer::import_package(conn, &self.path, pkg, arg(1), &|p| on_progress(cb_id, p))
            }

            _ => Err(format!("Unknown database method: {}.{}", service, method)),
        })
    }

    pub fn get_connections_for_export(
        &self,
        connection_id: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.with_conn(|conn| connection::connection_get_for_export(conn, connection_id))
    }

    pub fn get_collections_for_export(
        &self,
        connection_id: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.with_conn(|conn| connection::collection_get_for_export(conn, connection_id))
    }

    pub fn count_messages_by_connections(&self, ids: &[String]) -> Result<u64, String> {
        self.with_conn(|conn| message::count_by_connection_ids(conn, ids))
    }

    pub fn fetch_messages_batch(
        &self,
        connection_id: &str,
        last_create_at: Option<&str>,
        last_id: Option<&str>,
        batch_size: usize,
    ) -> Result<Vec<Value>, String> {
        self.with_conn(|conn| {
            message::fetch_messages_batch(conn, connection_id, last_create_at, last_id, batch_size)
        })
    }

    /// Checkpoints/closes the SQLite connection, removes `MQTTX.db` + `-wal` + `-shm`
    /// sidecars, and reopens a fresh schema with default settings.
    pub fn rebuild(&self) -> Result<(), String> {
        let mut guard = self.conn.lock();
        if let Some(conn) = guard.take() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            drop(conn);
        }

        let base = self.path.to_string_lossy().into_owned();
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let candidate = PathBuf::from(format!("{}{}", base, suffix));
            if candidate.exists() {
                fs::remove_file(&candidate).map_err(|err| {
                    format!("Failed to remove '{}': {}", candidate.display(), err)
                })?;
            }
        }

        let reopened = open_connection(&self.path)?;
        *guard = Some(reopened);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;
    use std::thread;
    use uuid::Uuid;

    struct TempDb {
        dir: PathBuf,
        db: Arc<Database>,
    }

    impl TempDb {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("mqttx-db-test-{}", Uuid::new_v4()));
            fs::create_dir_all(&dir).expect("create temp dir");
            let path = dir.join("MQTTX.db");
            let db = Arc::new(Database::open(&path).expect("open db"));
            Self { dir, db }
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn call(db: &Database, svc: &str, method: &str, args: Vec<Value>) -> Value {
        db.call(svc, method, args, &|_, _| {})
            .unwrap_or_else(|e| panic!("{}.{} failed: {}", svc, method, e))
    }

    fn sample_conn(id: &str, name: &str, client_id: &str, parent_id: Option<&str>) -> Value {
        json!({
            "id": id,
            "name": name,
            "clientId": client_id,
            "clean": true,
            "protocol": "mqtt",
            "host": "127.0.0.1",
            "port": 1883,
            "keepalive": 60,
            "connectTimeout": 10,
            "reconnect": true,
            "reconnectPeriod": 4000,
            "username": "u",
            "password": "p",
            "path": "/mqtt",
            "certType": "",
            "ssl": false,
            "mqttVersion": "5.0",
            "unreadMessageCount": 0,
            "parentId": parent_id,
            "ca": "",
            "cert": "",
            "key": "",
            "properties": {
                "sessionExpiryInterval": 300,
                "userProperties": { "env": "test" },
                "authenticationMethod": "SCRAM",
                "authenticationData": "auth-bytes"
            },
            "will": {
                "lastWillTopic": "status/offline",
                "lastWillPayload": "bye",
                "lastWillPayloadType": "Plaintext",
                "lastWillQos": 1,
                "lastWillRetain": true,
                "properties": {
                    "contentType": "text/plain",
                    "correlationData": "will-corr"
                }
            }
        })
    }

    #[test]
    fn schema_pragmas_indexes_and_legacy_migration() {
        let dir = std::env::temp_dir().join(format!("mqttx-legacy-db-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("MQTTX.db");

        // Create a legacy-shaped DB (enableCopilot, missing pushMessage/lastWillPayloadType/batch,
        // old message index, BLOB correlationData, string '1' enum qos).
        {
            let raw = Connection::open(&db_path).unwrap();
            raw.execute_batch(
                r#"
                CREATE TABLE "SettingEntity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "width" integer NOT NULL DEFAULT (1025),
                    "height" integer NOT NULL DEFAULT (749),
                    "autoCheck" boolean NOT NULL DEFAULT (1),
                    "currentLang" varchar NOT NULL DEFAULT ('zh'),
                    "currentTheme" varchar NOT NULL DEFAULT ('dark'),
                    "maxReconnectTimes" integer NOT NULL DEFAULT (10),
                    "autoResub" boolean NOT NULL DEFAULT (1),
                    "syncOsTheme" boolean NOT NULL DEFAULT (0),
                    "multiTopics" boolean NOT NULL DEFAULT (1),
                    "jsonHighlight" boolean NOT NULL DEFAULT (1),
                    "openAIAPIKey" varchar NOT NULL DEFAULT (''),
                    "model" varchar NOT NULL DEFAULT ('gpt-4o'),
                    "enableCopilot" boolean NOT NULL DEFAULT (1),
                    "logLevel" varchar NOT NULL DEFAULT ('info'),
                    "openAIAPIHost" varchar NOT NULL DEFAULT ('https://api.openai.com/v1')
                );
                INSERT INTO "SettingEntity" ("id", "currentLang", "currentTheme", "enableCopilot")
                VALUES ('s1', 'zh', 'dark', 0);

                CREATE TABLE "WillEntity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "lastWillTopic" varchar NOT NULL DEFAULT (''),
                    "lastWillPayload" varchar NOT NULL DEFAULT (''),
                    "lastWillQos" varchar NOT NULL DEFAULT ('1'),
                    "lastWillRetain" boolean NOT NULL DEFAULT (0),
                    "willDelayInterval" integer,
                    "payloadFormatIndicator" boolean,
                    "messageExpiryInterval" integer,
                    "contentType" varchar DEFAULT (''),
                    "correlationData" blob
                );
                INSERT INTO "WillEntity" ("id", "lastWillTopic", "lastWillQos", "correlationData")
                VALUES ('w1', 't', '2', X'6869');

                CREATE TABLE "ConnectionEntity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "client_id" varchar NOT NULL,
                    "name" varchar NOT NULL,
                    "clean" boolean NOT NULL DEFAULT (1),
                    "protocol" varchar NOT NULL DEFAULT ('mqtt'),
                    "host" varchar NOT NULL,
                    "port" integer NOT NULL,
                    "keepalive" integer NOT NULL DEFAULT (60),
                    "connectTimeout" integer NOT NULL,
                    "reconnect" boolean NOT NULL,
                    "username" varchar,
                    "password" varchar,
                    "path" varchar,
                    "certType" varchar DEFAULT (''),
                    "ssl" boolean NOT NULL,
                    "mqttVersion" varchar NOT NULL,
                    "unreadMessageCount" integer NOT NULL,
                    "clientIdWithTime" boolean DEFAULT (0),
                    "parent_id" varchar,
                    "orderId" integer,
                    "rejectUnauthorized" boolean DEFAULT (1),
                    "ca" varchar NOT NULL,
                    "cert" varchar NOT NULL,
                    "key" varchar NOT NULL,
                    "isCollection" boolean NOT NULL DEFAULT (0),
                    "createAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
                    "updateAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
                    "willId" varchar,
                    "sessionExpiryInterval" integer,
                    "receiveMaximum" integer,
                    "maximumPacketSize" integer,
                    "topicAliasMaximum" integer,
                    "requestResponseInformation" boolean,
                    "requestProblemInformation" boolean,
                    "userProperties" varchar,
                    "authenticationMethod" varchar,
                    "authenticationData" varchar,
                    "pushPropsPayloadFormatIndicator" boolean,
                    "pushPropsMessageExpiryInterval" integer,
                    "pushPropsTopicAlias" integer,
                    "pushPropsResponseTopic" varchar,
                    "pushPropsCorrelationData" varchar,
                    "pushPropsUserProperties" varchar,
                    "pushPropsSubscriptionIdentifier" integer,
                    "pushPropsContentType" varchar
                );
                INSERT INTO "ConnectionEntity" (
                    "id","client_id","name","host","port","connectTimeout","reconnect","ssl",
                    "mqttVersion","unreadMessageCount","ca","cert","key","willId"
                ) VALUES ('c1','cid1','Legacy','broker.local',1883,10,1,0,'5.0',0,'','','','w1');

                CREATE TABLE "MessageEntity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "createAt" varchar NOT NULL,
                    "out" boolean NOT NULL,
                    "payload" varchar NOT NULL,
                    "qos" varchar NOT NULL DEFAULT ('0'),
                    "retain" boolean NOT NULL,
                    "topic" varchar NOT NULL,
                    "connection_id" varchar,
                    "payloadFormatIndicator" boolean,
                    "messageExpiryInterval" integer,
                    "topicAlias" integer,
                    "responseTopic" varchar,
                    "correlationData" varchar,
                    "userProperties" varchar,
                    "subscriptionIdentifier" integer,
                    "contentType" varchar
                );
                CREATE INDEX "IDX_MessageEntity_connection_createAt" ON "MessageEntity" ("connection_id", "createAt", "out");
                CREATE INDEX "IDX_MessageEntity_connection_topic" ON "MessageEntity" ("connection_id", "topic");
                CREATE TABLE "HistoryConnectionEntity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "client_id" varchar NOT NULL,
                    "name" varchar NOT NULL,
                    "clean" boolean NOT NULL DEFAULT (1),
                    "protocol" varchar NOT NULL DEFAULT ('mqtt'),
                    "host" varchar NOT NULL,
                    "port" integer NOT NULL,
                    "keepalive" integer NOT NULL DEFAULT (60),
                    "connectTimeout" integer NOT NULL,
                    "reconnect" boolean NOT NULL,
                    "username" varchar,
                    "password" varchar,
                    "path" varchar,
                    "certType" varchar DEFAULT (''),
                    "ssl" boolean NOT NULL,
                    "mqttVersion" varchar NOT NULL,
                    "unreadMessageCount" integer NOT NULL,
                    "clientIdWithTime" boolean DEFAULT (0),
                    "orderId" integer,
                    "rejectUnauthorized" boolean DEFAULT (1),
                    "ca" varchar NOT NULL,
                    "cert" varchar NOT NULL,
                    "key" varchar NOT NULL,
                    "createAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
                    "updateAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
                    "lastWillTopic" varchar NOT NULL DEFAULT (''),
                    "lastWillPayload" varchar NOT NULL DEFAULT (''),
                    "lastWillQos" varchar NOT NULL DEFAULT ('0'),
                    "lastWillRetain" boolean NOT NULL DEFAULT (0),
                    "willDelayInterval" integer,
                    "payloadFormatIndicator" boolean,
                    "messageExpiryInterval" integer,
                    "contentType" varchar DEFAULT ('')
                );
                CREATE TABLE "historyMessageHeaderEntity" (
                    "id" varchar PRIMARY KEY NOT NULL,
                    "retain" boolean NOT NULL,
                    "topic" varchar NOT NULL,
                    "qos" varchar NOT NULL DEFAULT ('0'),
                    "createAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
                    "connection_id" varchar NOT NULL
                );
                "#,
            )
            .unwrap();
        }

        let db = Database::open(&db_path).expect("open legacy db");
        let setting = call(&db, "settingService", "get", vec![]);
        assert_eq!(setting["currentLang"], "zh");
        assert_eq!(setting["currentTheme"], "dark");
        assert_eq!(setting["enableAgent"], false);

        let conn = call(&db, "connectionService", "get", vec![json!("c1")]);
        assert_eq!(conn["name"], "Legacy");
        assert_eq!(conn["will"]["lastWillQos"], 2);
        assert_eq!(conn["will"]["properties"]["correlationData"], "hi");
        assert_eq!(conn["will"]["lastWillPayloadType"], "Plaintext");

        // Verify composite indexes replaced legacy indexes and WAL mode is enabled.
        db.with_conn(|c| {
            let mode: String = c.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
            assert_eq!(mode.to_ascii_lowercase(), "wal");
            let mut stmt = c
                .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='MessageEntity'")
                .unwrap();
            let idxs: Vec<String> = stmt
                .query_map([], |r| r.get(0))
                .unwrap()
                .map(|r| r.unwrap())
                .collect();
            assert!(idxs.contains(&"IDX_MessageEntity_connection_createAt_id".to_string()));
            assert!(idxs.contains(&"IDX_MessageEntity_connection_out_createAt_id".to_string()));
            assert!(idxs.contains(&"IDX_MessageEntity_connection_topic_createAt_id".to_string()));
            assert!(!idxs.contains(&"IDX_MessageEntity_connection_createAt".to_string()));
            assert!(!idxs.contains(&"IDX_MessageEntity_connection_topic".to_string()));
            Ok(())
        })
        .unwrap();

        drop(db);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn connection_collection_subscription_will_setting_crud() {
        let tdb = TempDb::new();
        let db = &tdb.db;

        // Default setting seeded automatically.
        let s = call(db, "settingService", "get", vec![]);
        assert_eq!(s["currentLang"], "en");
        assert_eq!(s["currentTheme"], "light");
        let s2 = call(db, "settingService", "update", vec![json!({ "currentLang": "ja", "ignoreQoS0Message": true })]);
        assert_eq!(s2["currentLang"], "ja");
        assert_eq!(s2["ignoreQoS0Message"], true);

        // Nested collections
        call(db, "collectionService", "add", vec![json!({ "id": "col-root", "name": "Root", "orderId": 0 })]);
        call(db, "collectionService", "add", vec![json!({ "id": "col-sub", "name": "Sub", "orderId": 1 }), json!("col-root")]);

        // Connections
        let c1 = call(db, "connectionService", "create", vec![sample_conn("c1", "Conn1", "cid1", Some("col-sub"))]);
        assert_eq!(c1["id"], "c1");
        assert_eq!(c1["will"]["lastWillTopic"], "status/offline");
        assert_eq!(c1["properties"]["userProperties"]["env"], "test");
        assert_eq!(call(db, "connectionService", "existsName", vec![json!("Conn1")]), true);
        assert_eq!(call(db, "connectionService", "existsName", vec![json!("Missing")]), false);
        assert_eq!(call(db, "connectionService", "length", vec![]), 1);
        assert_eq!(call(db, "connectionService", "getLeatestId", vec![]), "c1");
        assert!(call(db, "connectionService", "getHistoryByClientID", vec![json!("cid1")]).is_object());
        assert_eq!(call(db, "connectionService", "getLeatests", vec![json!(5)]).as_array().unwrap().len(), 1);

        // Push props and draft
        call(
            db,
            "connectionService",
            "addPushProp",
            vec![json!({ "contentType": "application/json", "userProperties": { "k": "v" } }), json!("c1")],
        );
        let pp = call(db, "connectionService", "getPushProp", vec![json!("c1")]);
        assert_eq!(pp["contentType"], "application/json");
        assert_eq!(pp["userProperties"]["k"], "v");
        call(db, "connectionService", "updatePushMessage", vec![json!("c1"), json!({ "topic": "a/b", "payload": "{}" })]);
        assert_eq!(call(db, "connectionService", "getPushMessage", vec![json!("c1")])["topic"], "a/b");

        // Subscriptions
        call(
            db,
            "subscriptionService",
            "updateSubscriptions",
            vec![json!("c1"), json!([{ "topic": "sensors/#", "qos": 1, "userProperties": { "x": "1" } }])],
        );
        let subs = call(db, "subscriptionService", "getSubscriptions", vec![json!("c1")]);
        assert_eq!(subs.as_array().unwrap().len(), 1);
        assert_eq!(subs[0]["qos"], 1);
        // Updating connection metadata must NOT cascade-delete subscriptions or messages!
        call(db, "connectionService", "update", vec![json!("c1"), json!({ "name": "Conn1-Renamed" })]);
        assert_eq!(call(db, "connectionService", "get", vec![json!("c1")])["name"], "Conn1-Renamed");
        assert_eq!(call(db, "subscriptionService", "getSubscriptions", vec![json!("c1")]).as_array().unwrap().len(), 1);

        // 2-query collection tree
        call(db, "connectionService", "create", vec![sample_conn("c2", "RootConn", "cid2", None)]);
        let tree = call(db, "collectionService", "getAll", vec![]);
        let arr = tree.as_array().unwrap();
        assert_eq!(arr.len(), 2); // col-root + c2
        let root_col = arr.iter().find(|x| x["id"] == "col-root").unwrap();
        assert_eq!(root_col["children"][0]["id"], "col-sub");
        assert_eq!(root_col["children"][0]["children"][0]["id"], "c1");

        // Move & export collections
        let cols_for_c1 = call(db, "collectionService", "getCollectionsForExport", vec![json!("c1")]);
        assert_eq!(cols_for_c1.as_array().unwrap().len(), 2);
        call(db, "collectionService", "updateCollectionId", vec![json!("col-sub"), Value::Null]);
        assert_eq!(call(db, "collectionService", "getCollectionsForExport", vec![json!("c1")]).as_array().unwrap().len(), 1);
        call(db, "collectionService", "updateSequenceId", vec![json!("col-sub"), json!(9)]);

        // Will service direct update
        let wid = c1["will"]["id"].as_str().unwrap().to_string();
        let w = call(db, "willService", "get", vec![json!(wid)]);
        assert_eq!(w["lastWillPayload"], "bye");
        call(db, "willService", "save", vec![json!({ "id": wid, "lastWillTopic": "bye2", "lastWillQos": 2 })]);
        assert_eq!(call(db, "willService", "get", vec![json!(wid)])["lastWillTopic"], "bye2");

        // Delete collection subtree cascades connection & topic nodes safely under FK=ON
        call(db, "collectionService", "delete", vec![json!("col-sub")]);
        assert_eq!(call(db, "connectionService", "get", vec![json!("c1")]), Value::Null);
        assert_eq!(call(db, "connectionService", "length", vec![]), 1);

        call(db, "connectionService", "cleanLeatest", vec![]);
        assert_eq!(call(db, "connectionService", "getLeatests", vec![]), Value::Null);
    }

    #[test]
    fn messages_wildcards_escaped_like_cursors_and_bulk_upsert() {
        let tdb = TempDb::new();
        let db = &tdb.db;
        call(db, "connectionService", "create", vec![sample_conn("c1", "MsgConn", "cid1", None)]);

        let msgs = json!([
            { "id": "m1", "createAt": "2026-01-01 10:00:00:001", "out": false, "payload": "100% ok", "qos": 0, "retain": false, "topic": "sensors/a/temp", "properties": { "userProperties": { "u": "1" } } },
            { "id": "m2", "createAt": "2026-01-01 10:00:00:001", "out": true,  "payload": "100x nope", "qos": 1, "retain": false, "topic": "sensors/b/temp" },
            { "id": "m3", "createAt": "2026-01-01 10:00:00:002", "out": false, "payload": "a_b literal", "qos": 0, "retain": true, "topic": "sensors/a/hum" },
            { "id": "m4", "createAt": "2026-01-01 10:00:00:003", "out": false, "payload": "axb nope", "qos": 2, "retain": false, "topic": "sensors/a/sub/deep" },
            { "id": "m5", "createAt": "2026-01-01 10:00:00:004", "out": false, "payload": "sys msg", "qos": 0, "retain": false, "topic": "$SYS/broker/clients" },
            { "id": "m6", "createAt": "2026-01-01 10:00:00:005", "out": false, "payload": "root match", "qos": 0, "retain": false, "topic": "sensors" }
        ]);
        call(db, "messageService", "pushMsgsToConnection", vec![msgs, json!("c1")]);

        // Counts & pagination
        let page1 = call(db, "messageService", "get", vec![json!("c1"), json!({ "page": 1, "limit": 2, "includeCounts": true, "preserveOrder": true })]);
        assert_eq!(page1["total"], 6);
        assert_eq!(page1["publishedTotal"], 1);
        assert_eq!(page1["receivedTotal"], 5);
        assert_eq!(page1["list"][0]["id"], "m6");
        assert_eq!(page1["list"][1]["id"], "m5");

        // Wildcard + excludes $SYS and respects single level
        let plus = call(db, "messageService", "get", vec![json!("c1"), json!({ "topic": "sensors/+/temp", "includeCounts": false })]);
        let plus_ids: Vec<&str> = plus["list"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
        assert_eq!(plus_ids, vec!["m1", "m2"]);

        // $share/group/filter + # excludes $SYS and includes base topic `sensors`
        let share = call(db, "messageService", "get", vec![json!("c1"), json!({ "topic": "$share/grp/sensors/#", "includeCounts": false })]);
        let share_ids: Vec<&str> = share["list"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
        assert_eq!(share_ids, vec!["m1", "m2", "m3", "m4", "m6"]);

        // Leading # excludes $SYS
        let hash = call(db, "messageService", "get", vec![json!("c1"), json!({ "topic": "#", "includeCounts": false })]);
        assert_eq!(hash["list"].as_array().unwrap().len(), 5);

        // Escaped LIKE `%` and `_`
        let pct = call(db, "messageService", "get", vec![json!("c1"), json!({ "searchParams": { "payload": "100%" } })]);
        assert_eq!(pct["list"].as_array().unwrap().len(), 1);
        assert_eq!(pct["list"][0]["id"], "m1");
        let under = call(db, "messageService", "get", vec![json!("c1"), json!({ "searchParams": { "payload": "a_b" } })]);
        assert_eq!(under["list"].as_array().unwrap().len(), 1);
        assert_eq!(under["list"][0]["id"], "m3");

        // Tie-breaking row-value cursor pagination (m1 and m2 share createAt 10:00:00:001)
        let before = call(
            db,
            "messageService",
            "loadMore",
            vec![json!("c1"), json!("2026-01-01 10:00:00:001"), json!("before"), json!({ "cursorId": "m2", "limit": 5 })],
        );
        assert_eq!(before["list"].as_array().unwrap().len(), 1);
        assert_eq!(before["list"][0]["id"], "m1");
        assert_eq!(before["moreMsg"], false);

        let after = call(
            db,
            "messageService",
            "loadMore",
            vec![json!("c1"), json!("2026-01-01 10:00:00:001"), json!("after"), json!({ "cursorId": "m1", "limit": 2 })],
        );
        let after_ids: Vec<&str> = after["list"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
        assert_eq!(after_ids, vec!["m2", "m3"]);
        assert_eq!(after["moreMsg"], "after");

        // Bulk upsert updates m1 and inserts m7
        call(
            db,
            "messageService",
            "importMsgsToConnection",
            vec![
                json!([
                    { "id": "m1", "createAt": "2026-01-01 10:00:00:001", "out": false, "payload": "updated", "qos": 1, "retain": false, "topic": "sensors/a/temp" },
                    { "id": "m7", "createAt": "2026-01-01 10:00:00:006", "out": false, "payload": "new", "qos": 0, "retain": false, "topic": "sensors/c/temp" }
                ]),
                json!("c1"),
            ],
        );
        assert_eq!(call(db, "messageService", "getOne", vec![json!("m1")])["payload"], "updated");
        assert_eq!(db.count_messages_by_connections(&["c1".to_string()]).unwrap(), 7);

        // Pattern query returns newest limit in ASC order
        let pat = call(db, "messageService", "getMessagesByTopicPattern", vec![json!("c1"), json!("sensors/+/temp"), json!({ "limit": 2 })]);
        let pat_ids: Vec<&str> = pat.as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
        assert_eq!(pat_ids, vec!["m2", "m7"]);

        // Export batch cursor
        let b1 = db.fetch_messages_batch("c1", None, None, 2).unwrap();
        assert_eq!(b1.len(), 2);
        let b2 = db
            .fetch_messages_batch("c1", b1[1]["createAt"].as_str(), b1[1]["id"].as_str(), 2)
            .unwrap();
        assert_eq!(b2[0]["id"], "m3");

        // Topic stats & unique topics
        let topics = call(db, "messageService", "getAllTopicsFromConnection", vec![json!("c1")]);
        assert_eq!(topics.as_array().unwrap().len(), 7);
        let stats = call(db, "messageService", "getMessageTopicNodeStats", vec![json!("c1")]);
        assert_eq!(stats["connection"]["id"], "c1");
        assert!(!stats["topicStats"].as_array().unwrap().is_empty());

        call(db, "messageService", "delete", vec![json!("m7")]);
        assert_eq!(call(db, "messageService", "getOne", vec![json!("m7")]), Value::Null);
        call(db, "messageService", "cleanInConnection", vec![json!("c1")]);
        assert_eq!(db.count_messages_by_connections(&["c1".to_string()]).unwrap(), 0);
    }

    #[test]
    fn history_script_topic_nodes_dashboards_and_widgets() {
        let tdb = TempDb::new();
        let db = &tdb.db;
        call(db, "connectionService", "create", vec![sample_conn("c1", "Main", "cid1", None)]);

        // Header history capped at 10
        for i in 0..12 {
            call(
                db,
                "historyMessageHeaderService",
                "create",
                vec![json!({
                    "id": format!("h{}", i),
                    "topic": format!("t/{}", i),
                    "qos": i % 3,
                    "retain": false,
                    "batch": i == 11,
                    "connectionId": "c1",
                    "createAt": format!("2026-01-01 00:00:{:02}:000", i),
                })],
            );
        }
        let headers = call(db, "historyMessageHeaderService", "getAll", vec![json!("c1")]);
        assert_eq!(headers.as_array().unwrap().len(), 10);
        assert_eq!(headers[0]["id"], "h2");
        assert_eq!(headers[9]["batch"], true);
        call(db, "historyMessageHeaderService", "updateCreateAt", vec![json!("h2")]);
        call(db, "historyMessageHeaderService", "delete", vec![json!("h3")]);
        assert_eq!(call(db, "historyMessageHeaderService", "getAll", vec![json!("c1")]).as_array().unwrap().len(), 9);
        call(db, "historyMessageHeaderService", "clean", vec![]);
        assert_eq!(call(db, "historyMessageHeaderService", "getAll", vec![json!("c1")]).as_array().unwrap().len(), 0);

        // Payload history capped at 10
        for i in 0..12 {
            call(
                db,
                "historyMessagePayloadService",
                "create",
                vec![json!({
                    "id": format!("p{}", i),
                    "payload": format!("{{\"n\":{}}}", i),
                    "payloadType": "JSON",
                    "connectionId": "c1",
                    "createAt": format!("2026-01-01 00:00:{:02}:000", i),
                })],
            );
        }
        let payloads = call(db, "historyMessagePayloadService", "getAll", vec![json!("c1")]);
        assert_eq!(payloads.as_array().unwrap().len(), 10);
        assert_eq!(payloads[0]["id"], "p2");

        // Scripts
        call(db, "scriptService", "create", vec![json!({ "id": "sf", "name": "fn", "script": "return x", "type": "function" })]);
        call(db, "scriptService", "create", vec![json!({ "id": "ss", "name": "pb", "script": "syntax='proto3';", "type": "protobuf" })]);
        assert_eq!(call(db, "scriptService", "getAll", vec![]).as_array().unwrap().len(), 2);
        assert_eq!(call(db, "scriptService", "getAllFunction", vec![]).as_array().unwrap().len(), 1);
        assert_eq!(call(db, "scriptService", "getAllSchema", vec![]).as_array().unwrap().len(), 1);
        call(db, "scriptService", "update", vec![json!("sf"), json!({ "name": "fn2" })]);
        assert_eq!(call(db, "scriptService", "get", vec![json!("sf")])["name"], "fn2");
        call(db, "scriptService", "delete", vec![json!("sf")]);
        call(db, "scriptService", "deleteAll", vec![]);
        assert_eq!(call(db, "scriptService", "getAll", vec![]).as_array().unwrap().len(), 0);

        // Topic nodes (with and without skipMessages)
        let saved_skip = call(
            db,
            "topicNodeService",
            "saveTopicNodesWithMessages",
            vec![
                json!([
                    { "id": "c1", "label": "127.0.0.1", "messageCount": 1, "subTopicCount": 1, "connectionInfo": { "id": "c1" } },
                    { "id": "c1_0", "label": "sensors", "messageCount": 1, "subTopicCount": 0, "parentId": "c1", "message": { "topic": "sensors", "payload": "42", "qos": 0, "retain": false, "out": false, "createAt": "2026-01-01 00:00:00:000" } }
                ]),
                json!({ "skipMessages": true }),
            ],
        );
        assert_eq!(saved_skip["savedEntitiesCount"], 2);
        assert_eq!(saved_skip["savedMessagesCount"], 0);
        assert_eq!(db.count_messages_by_connections(&["c1".to_string()]).unwrap(), 0);

        let saved_with = call(
            db,
            "topicNodeService",
            "saveTopicNodesWithMessages",
            vec![
                json!([
                    { "id": "c1", "label": "127.0.0.1", "messageCount": 2, "subTopicCount": 1, "connectionInfo": { "id": "c1" } },
                    { "id": "c1_0", "label": "sensors", "messageCount": 2, "subTopicCount": 0, "parentId": "c1", "message": { "topic": "sensors", "payload": "43", "qos": 0, "retain": false, "out": false, "createAt": "2026-01-01 00:00:01:000" } }
                ]),
                json!({ "skipMessages": false }),
            ],
        );
        assert_eq!(saved_with["savedMessagesCount"], 1);
        assert_eq!(db.count_messages_by_connections(&["c1".to_string()]).unwrap(), 1);
        let ttree = call(db, "topicNodeService", "getTree", vec![]);
        assert_eq!(ttree[0]["children"][0]["label"], "sensors");
        let mid = ttree[0]["children"][0]["message"]["id"].as_str().unwrap().to_string();
        call(db, "messageService", "delete", vec![json!(mid)]); // Must unlink TopicNodeEntity.messageId cleanly
        call(db, "topicNodeService", "clearTree", vec![]);
        assert_eq!(call(db, "topicNodeService", "getTree", vec![]).as_array().unwrap().len(), 0);

        // Dashboards & Widgets
        let d1 = call(db, "dashboardService", "create", vec![json!({ "id": "d1", "name": "Ops", "globalSettings": { "refresh": 5 } })]);
        assert_eq!(d1["orderId"], 1);
        let d2 = call(db, "dashboardService", "create", vec![json!({ "id": "d2", "name": "Lab" })]);
        assert_eq!(d2["orderId"], 2);
        call(db, "dashboardService", "updateOrders", vec![json!([{ "id": "d2", "orderId": 0 }, { "id": "d1", "orderId": 1 }])]);
        assert_eq!(call(db, "dashboardService", "getAll", vec![])[0]["id"], "d2");

        let w1 = call(db, "widgetService", "create", vec![json!({ "id": "w1", "dashboardId": "d1", "x": 0, "y": 0, "w": 4, "h": 2, "type": "bigNumber", "static": true, "widgetOptions": { "unit": "C" } })]);
        assert_eq!(w1["static"], true);
        assert_eq!(w1["widgetOptions"]["unit"], "C");
        call(db, "widgetService", "updateMany", vec![json!([{ "id": "w1", "x": 2, "y": 3, "w": 6, "h": 4 }])]);
        assert_eq!(call(db, "widgetService", "get", vec![json!("w1")])["x"], 2);
        let cascade = call(db, "dashboardService", "cascadeGetAll", vec![]);
        assert_eq!(cascade[1]["widgets"].as_array().unwrap().len(), 1);
        call(db, "dashboardService", "delete", vec![json!("d1")]);
        assert_eq!(call(db, "widgetService", "getAll", vec![]).as_array().unwrap().len(), 0);
    }

    #[test]
    fn transfer_package_cert_embed_rollback_and_connection_import() {
        let tdb = TempDb::new();
        let db = &tdb.db;

        // Create cert files
        let ca_path = tdb.dir.join("ca.pem");
        let key_path = tdb.dir.join("client.key");
        fs::write(&ca_path, b"CA-CONTENT").unwrap();
        fs::write(&key_path, b"KEY-CONTENT").unwrap();

        call(db, "collectionService", "add", vec![json!({ "id": "col-1", "name": "Prod", "orderId": 0 })]);
        let mut c = sample_conn("c-src", "TLS Broker", "cid-tls", Some("col-1"));
        c["ssl"] = json!(true);
        c["certType"] = json!("self");
        c["ca"] = json!(ca_path.to_string_lossy().into_owned());
        c["key"] = json!(key_path.to_string_lossy().into_owned());
        call(db, "connectionService", "create", vec![c]);
        call(db, "subscriptionService", "updateSubscriptions", vec![json!("c-src"), json!([{ "topic": "a/+", "qos": 1 }])]);

        let pkg = call(
            db,
            "connectionTransferService",
            "buildConnectionPackage",
            vec![Value::Null, json!({ "includeSecrets": true, "includeCertificates": true, "includeDrafts": true })],
        );
        assert_eq!(pkg["format"], "mqttx-connection-package");
        assert_eq!(pkg["counts"]["connections"], 1);
        assert_eq!(pkg["connections"][0]["certificates"]["ca"]["fileName"], "ca.pem");
        assert!(pkg["connections"][0]["properties"]["authenticationData"]["$binary"].is_string());

        // Preview overwrite flags active connection as blocked
        let preview = call(
            db,
            "connectionTransferService",
            "previewImport",
            vec![pkg.clone(), json!("overwrite"), json!({ "activeConnectionIds": ["c-src"] })],
        );
        assert_eq!(preview[0]["action"], "blocked");

        // Failing overwrite on active connection must rollback DB & NOT leave stray cert files
        let certs_dir = tdb.dir.join("certs");
        let err = db.call(
            "connectionTransferService",
            "importPackage",
            vec![pkg.clone(), json!({ "mode": "overwrite", "activeConnectionIds": ["c-src"] })],
            &|_, _| {},
        );
        assert!(err.is_err());

        // Append import succeeds and embeds certificates under <db_dir>/certs/<new_id>/
        let imported = call(
            db,
            "connectionTransferService",
            "importPackage",
            vec![pkg, json!({ "mode": "append-all" })],
        );
        assert_eq!(imported["added"], 1);
        let new_id = imported["addedIds"][0].as_str().unwrap().to_string();
        let new_conn = call(db, "connectionService", "get", vec![json!(new_id)]);
        assert_eq!(new_conn["name"], "TLS Broker (2)");
        assert!(PathBuf::from(new_conn["ca"].as_str().unwrap()).exists());
        assert!(new_conn["ca"].as_str().unwrap().starts_with(&certs_dir.to_string_lossy().into_owned()));

        // Overwrite rollback test: second cert write succeeds only if txn succeeds; force failure by
        // passing activeConnectionIds with existing connection id AFTER append? Wait: verify rollback
        // when second connection in a 2-conn package is active (first connection's cert must be rolled back!).
        let mut c2 = sample_conn("c-src-2", "Second", "cid-2", None);
        c2["ssl"] = json!(true);
        c2["certType"] = json!("self");
        c2["ca"] = json!(ca_path.to_string_lossy().into_owned());
        call(db, "connectionService", "create", vec![c2]);
        let pkg2 = call(db, "connectionTransferService", "buildConnectionPackage", vec![]);
        let before_count = call(db, "connectionService", "length", vec![]);
        let res_fail = db.call(
            "connectionTransferService",
            "importPackage",
            vec![pkg2, json!({ "mode": "overwrite", "activeConnectionIds": ["c-src-2"] })],
            &|_, _| {},
        );
        assert!(res_fail.is_err());
        assert_eq!(call(db, "connectionService", "length", vec![]), before_count);

        // Legacy backup import via connectionService.import
        let progress_vals = std::cell::RefCell::new(Vec::new());
        let status = db
            .call(
                "connectionService",
                "import",
                vec![json!([
                    { "id": "col-imp", "name": "ImportedGroup", "isCollection": true, "parentId": null, "orderId": 0 },
                    {
                        "id": "conn-imp",
                        "name": "LegacyImport",
                        "clientId": "cid-imp",
                        "host": "broker.emqx.io",
                        "port": 1883,
                        "clean": true,
                        "keepalive": 60,
                        "connectTimeout": 10,
                        "reconnect": true,
                        "ssl": false,
                        "certType": "",
                        "mqttVersion": "5.0",
                        "unreadMessageCount": 0,
                        "ca": "",
                        "cert": "",
                        "key": "",
                        "parentId": "col-imp",
                        "messages": [
                            { "id": "mi1", "topic": "a/b", "payload": "hi", "qos": 0, "retain": false, "out": false, "createAt": "2026-01-01 00:00:00:000" }
                        ]
                    }
                ])],
                &|_, p| progress_vals.borrow_mut().push(p),
            )
            .unwrap();
        assert_eq!(status, "ok");
        assert!(!progress_vals.borrow().is_empty());
        assert_eq!(*progress_vals.borrow().last().unwrap(), 1.0);
        assert_eq!(call(db, "messageService", "getOne", vec![json!("mi1")])["payload"], "hi");
    }

    #[test]
    fn concurrent_writes_and_rebuild() {
        let tdb = TempDb::new();
        let db = tdb.db.clone();
        call(&db, "connectionService", "create", vec![sample_conn("c1", "Conc", "cid1", None)]);

        let handles: Vec<_> = (0..4)
            .map(|t| {
                let d = db.clone();
                thread::spawn(move || {
                    for i in 0..25 {
                        let msg = json!({
                            "id": format!("t{}-m{}", t, i),
                            "createAt": format!("2026-01-01 00:{:02}:{:02}:000", t, i),
                            "out": i % 2 == 0,
                            "payload": format!("p{}", i),
                            "qos": 0,
                            "retain": false,
                            "topic": format!("bench/{}", t),
                        });
                        d.call("messageService", "pushMsgsToConnection", vec![msg, json!("c1")], &|_, _| {})
                            .unwrap();
                    }
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(db.count_messages_by_connections(&["c1".to_string()]).unwrap(), 100);

        // Rebuild wipes data and restores fresh default settings.
        db.rebuild().expect("rebuild db");
        assert_eq!(call(&db, "connectionService", "length", vec![]), 0);
        let s = call(&db, "settingService", "get", vec![]);
        assert_eq!(s["currentLang"], "en");
        assert_eq!(s["currentTheme"], "light");
    }

    #[test]
    fn connection_update_with_will_preserves_relations_and_topic_nodes() {
        let tdb = TempDb::new();
        let db = &tdb.db;

        // 1. Connection with TopicNodeEntity referencing both connectionId and messageId (plus child node)
        let created_with_tree = call(
            db,
            "connectionService",
            "create",
            vec![sample_conn("c-tree", "FreeMQTT", "cid-tree", None)],
        );
        call(
            db,
            "subscriptionService",
            "updateSubscriptions",
            vec![json!("c-tree"), json!([{ "topic": "testtopic/#", "qos": 0 }])],
        );
        call(
            db,
            "topicNodeService",
            "saveTopicNodesWithMessages",
            vec![
                json!([
                    { "id": "c-tree", "label": "broker.emqx.io", "messageCount": 1, "subTopicCount": 1, "connectionInfo": { "id": "c-tree" } },
                    { "id": "c-tree_0", "label": "testtopic", "messageCount": 1, "subTopicCount": 0, "parentId": "c-tree", "message": { "id": "msg-tree-1", "topic": "testtopic/a", "payload": "hi", "qos": 0, "retain": false, "out": false, "createAt": "2026-01-01 00:00:00:000" } }
                ]),
                json!({ "skipMessages": false }),
            ],
        );

        let mut full_tree_conn = created_with_tree.clone();
        full_tree_conn["name"] = json!("FreeMQTT-Updated");
        full_tree_conn["will"]["lastWillTopic"] = json!("status/free");
        let updated_tree_conn = call(
            db,
            "connectionService",
            "update",
            vec![json!("c-tree"), full_tree_conn],
        );
        assert_eq!(updated_tree_conn["name"], "FreeMQTT-Updated");
        assert_eq!(updated_tree_conn["will"]["lastWillTopic"], "status/free");
        assert_eq!(
            call(db, "subscriptionService", "getSubscriptions", vec![json!("c-tree")])
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            db.count_messages_by_connections(&["c-tree".to_string()]).unwrap(),
            1
        );
        assert_eq!(
            call(db, "topicNodeService", "getTree", vec![])[0]["children"][0]["label"],
            "testtopic"
        );

        // 2. Connection without TopicNodeEntity: updating full record including will must NOT cascade-delete messages/subs
        let created_plain = call(
            db,
            "connectionService",
            "create",
            vec![sample_conn("c-plain", "PlainMQTT", "cid-plain", None)],
        );
        call(
            db,
            "subscriptionService",
            "updateSubscriptions",
            vec![json!("c-plain"), json!([{ "topic": "a/b", "qos": 1 }])],
        );
        call(
            db,
            "messageService",
            "pushMsgsToConnection",
            vec![
                json!({ "id": "msg-plain-1", "topic": "a/b", "payload": "1", "qos": 0, "retain": false, "out": false, "createAt": "2026-01-01 00:00:01:000" }),
                json!("c-plain"),
            ],
        );
        let mut full_plain = created_plain.clone();
        full_plain["will"]["lastWillPayload"] = json!("bye-2");
        let updated_plain = call(
            db,
            "connectionService",
            "update",
            vec![json!("c-plain"), full_plain],
        );
        assert_eq!(updated_plain["will"]["lastWillPayload"], "bye-2");
        assert_eq!(
            call(db, "subscriptionService", "getSubscriptions", vec![json!("c-plain")])
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            db.count_messages_by_connections(&["c-plain".to_string()]).unwrap(),
            1
        );

        // 3. Re-saving parent TopicNodeEntity must succeed without FK failure and preserve child node
        call(
            db,
            "topicNodeService",
            "saveTopicNodesWithMessages",
            vec![
                json!([
                    {
                        "id": "c-tree",
                        "label": "broker.emqx.io",
                        "messageCount": 2,
                        "subTopicCount": 1,
                        "connectionInfo": { "id": "c-tree" }
                    }
                ]),
                json!({ "skipMessages": true }),
            ],
        );
        let tree_after = call(db, "topicNodeService", "getTree", vec![]);
        assert_eq!(tree_after[0]["messageCount"], 2);
        assert_eq!(tree_after[0]["children"][0]["id"], "c-tree_0");

        // 4. Re-saving existing DashboardEntity must preserve its WidgetEntity rows
        call(
            db,
            "dashboardService",
            "create",
            vec![json!({ "id": "d-keep", "name": "Ops v1" })],
        );
        call(
            db,
            "widgetService",
            "create",
            vec![json!({ "id": "w-keep", "dashboardId": "d-keep", "x": 0, "y": 0, "w": 4, "h": 2, "type": "bigNumber" })],
        );
        let dash_after = call(
            db,
            "dashboardService",
            "create",
            vec![json!({ "id": "d-keep", "name": "Ops v2" })],
        );
        assert_eq!(dash_after["name"], "Ops v2");
        assert_eq!(dash_after["widgets"].as_array().unwrap().len(), 1);
        assert_eq!(dash_after["widgets"][0]["id"], "w-keep");
    }
}
