use rusqlite::{params, Connection};
use std::collections::HashSet;
use uuid::Uuid;

pub fn apply_pragmas(conn: &Connection) -> Result<(), String> {
    let pragmas = [
        "PRAGMA journal_mode = WAL",
        "PRAGMA synchronous = NORMAL",
        "PRAGMA busy_timeout = 5000",
        "PRAGMA cache_size = -8000",
        "PRAGMA temp_store = MEMORY",
        "PRAGMA foreign_keys = ON",
    ];
    for pragma in pragmas {
        conn.execute_batch(pragma)
            .map_err(|err| format!("Failed to execute '{}': {}", pragma, err))?;
    }
    Ok(())
}

pub fn init_schema(conn: &Connection) -> Result<(), String> {
    // 1. Create all TypeORM-compatible entity tables + closure tables idempotently.
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS "CollectionEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "name" varchar NOT NULL,
            "orderId" integer DEFAULT (0),
            "isCollection" boolean NOT NULL DEFAULT (1),
            "parentId" varchar,
            CONSTRAINT "FK_8996536c4d9b9627757934dcd61" FOREIGN KEY ("parentId") REFERENCES "CollectionEntity" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION
        );

        CREATE TABLE IF NOT EXISTS "CollectionEntity_closure" (
            "id_ancestor" varchar NOT NULL,
            "id_descendant" varchar NOT NULL,
            CONSTRAINT "FK_3afa937bf76afed51491ab293e" FOREIGN KEY ("id_ancestor") REFERENCES "CollectionEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
            CONSTRAINT "FK_83641d182be4a76771e88107e1b" FOREIGN KEY ("id_descendant") REFERENCES "CollectionEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
            PRIMARY KEY ("id_ancestor", "id_descendant")
        );
        CREATE INDEX IF NOT EXISTS "IDX_3afa937bf76afed51491ab293e" ON "CollectionEntity_closure" ("id_ancestor");
        CREATE INDEX IF NOT EXISTS "IDX_83641d182be4a76771e88107e1" ON "CollectionEntity_closure" ("id_descendant");

        CREATE TABLE IF NOT EXISTS "WillEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "lastWillTopic" varchar NOT NULL DEFAULT (''),
            "lastWillPayload" varchar NOT NULL DEFAULT (''),
            "lastWillPayloadType" varchar NOT NULL DEFAULT ('Plaintext'),
            "lastWillQos" varchar CHECK(lastWillQos IN ('0', '1', '2')) NOT NULL DEFAULT (0),
            "lastWillRetain" boolean NOT NULL DEFAULT (0),
            "willDelayInterval" integer,
            "payloadFormatIndicator" boolean,
            "messageExpiryInterval" integer,
            "contentType" varchar DEFAULT (''),
            "responseTopic" varchar,
            "correlationData" varchar,
            "userProperties" varchar
        );

        CREATE TABLE IF NOT EXISTS "ConnectionEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "client_id" varchar NOT NULL,
            "name" varchar NOT NULL,
            "clean" boolean NOT NULL DEFAULT (1),
            "protocol" varchar CHECK(protocol IN ('ws', 'wss', 'mqtt', 'mqtts')) NOT NULL DEFAULT ('mqtt'),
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
            "pushPropsContentType" varchar,
            "reconnectPeriod" integer NOT NULL DEFAULT (4000),
            "ALPNProtocols" varchar,
            "pushMessage" text,
            CONSTRAINT "REL_71db93dbf719b8b12e835e343f" UNIQUE ("willId"),
            CONSTRAINT "FK_71db93dbf719b8b12e835e343fe" FOREIGN KEY ("willId") REFERENCES "WillEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
            CONSTRAINT "FK_9beef409e9fbe4bd50dd024bac4" FOREIGN KEY ("parent_id") REFERENCES "CollectionEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
        );

        CREATE TABLE IF NOT EXISTS "MessageEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "createAt" varchar NOT NULL,
            "out" boolean NOT NULL,
            "payload" varchar NOT NULL,
            "qos" varchar CHECK(qos IN ('0', '1', '2')) NOT NULL DEFAULT (0),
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
            "contentType" varchar,
            "meta" varchar,
            CONSTRAINT "FK_0ec5f9ea56492cdc39eb70dafd0" FOREIGN KEY ("connection_id") REFERENCES "ConnectionEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
        );

        CREATE TABLE IF NOT EXISTS "SubscriptionEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "topic" varchar NOT NULL,
            "qos" varchar CHECK(qos IN ('0', '1', '2')) NOT NULL DEFAULT (0),
            "alias" varchar,
            "retain" boolean DEFAULT (0),
            "color" varchar,
            "connection_id" varchar,
            "createAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
            "nl" boolean DEFAULT (0),
            "rap" boolean DEFAULT (0),
            "rh" varchar CHECK(rh IN ('0', '1', '2')) NOT NULL DEFAULT (0),
            "subscriptionIdentifier" integer,
            "userProperties" varchar,
            "disabled" boolean NOT NULL DEFAULT (0),
            CONSTRAINT "FK_a54c00ab3625410a83e4f160518" FOREIGN KEY ("connection_id") REFERENCES "ConnectionEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
        );

        CREATE TABLE IF NOT EXISTS "SettingEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "width" integer NOT NULL DEFAULT (1025),
            "height" integer NOT NULL DEFAULT (749),
            "autoCheck" boolean NOT NULL DEFAULT (1),
            "currentLang" varchar CHECK(currentLang IN ('zh', 'en', 'ja', 'tr', 'hu', 'ko')) NOT NULL DEFAULT ('en'),
            "currentTheme" varchar CHECK(currentTheme IN ('light', 'dark', 'night')) NOT NULL DEFAULT ('light'),
            "maxReconnectTimes" integer NOT NULL DEFAULT (10),
            "autoResub" boolean NOT NULL DEFAULT (1),
            "syncOsTheme" boolean NOT NULL DEFAULT (0),
            "multiTopics" boolean NOT NULL DEFAULT (1),
            "jsonHighlight" boolean NOT NULL DEFAULT (1),
            "openAIAPIKey" varchar NOT NULL DEFAULT (''),
            "model" varchar NOT NULL DEFAULT ('gpt-4o'),
            "enableAgent" boolean NOT NULL DEFAULT (1),
            "logLevel" varchar CHECK(logLevel IN ('debug', 'info', 'warn', 'error')) NOT NULL DEFAULT ('info'),
            "openAIAPIHost" varchar NOT NULL DEFAULT ('https://api.openai.com/v1'),
            "ignoreQoS0Message" boolean NOT NULL DEFAULT (0)
        );

        CREATE TABLE IF NOT EXISTS "HistoryConnectionEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "client_id" varchar NOT NULL,
            "name" varchar NOT NULL,
            "clean" boolean NOT NULL DEFAULT (1),
            "protocol" varchar CHECK(protocol IN ('ws', 'wss', 'mqtt', 'mqtts')) NOT NULL DEFAULT ('mqtt'),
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
            "lastWillPayloadType" varchar NOT NULL DEFAULT ('Plaintext'),
            "lastWillQos" varchar CHECK(lastWillQos IN ('0', '1', '2')) NOT NULL DEFAULT (0),
            "lastWillRetain" boolean NOT NULL DEFAULT (0),
            "willDelayInterval" integer,
            "payloadFormatIndicator" boolean,
            "messageExpiryInterval" integer,
            "contentType" varchar DEFAULT (''),
            "reconnectPeriod" integer NOT NULL DEFAULT (4000),
            "ALPNProtocols" varchar
        );

        CREATE TABLE IF NOT EXISTS "historyMessageHeaderEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "retain" boolean NOT NULL,
            "topic" varchar NOT NULL,
            "qos" varchar CHECK(qos IN ('0', '1', '2')) NOT NULL DEFAULT (0),
            "createAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
            "connection_id" varchar NOT NULL,
            "batch" boolean NOT NULL DEFAULT (0),
            CONSTRAINT "FK_925dbbfc7e0d280a00b8fa7f14d" FOREIGN KEY ("connection_id") REFERENCES "ConnectionEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
        );

        CREATE TABLE IF NOT EXISTS "historyMessagePayloadEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "payload" varchar NOT NULL,
            "payloadType" varchar NOT NULL DEFAULT ('JSON'),
            "createAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
            "connection_id" varchar NOT NULL,
            CONSTRAINT "FK_51db2b5156080e287b46520317f" FOREIGN KEY ("connection_id") REFERENCES "ConnectionEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
        );

        CREATE TABLE IF NOT EXISTS "ScriptEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "name" varchar NOT NULL,
            "script" varchar NOT NULL,
            "type" varchar NULL DEFAULT NULL
        );

        CREATE TABLE IF NOT EXISTS "TopicNodeEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "label" varchar NOT NULL,
            "messageCount" integer NOT NULL DEFAULT (0),
            "subTopicCount" integer NOT NULL DEFAULT (0),
            "connectionId" varchar,
            "parentId" varchar,
            "messageId" varchar,
            CONSTRAINT "REL_6fe783d1bdc3b849839616e42f" UNIQUE ("messageId"),
            CONSTRAINT "FK_64c4c6f03f4ccedd1047e6d879f" FOREIGN KEY ("connectionId") REFERENCES "ConnectionEntity" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
            CONSTRAINT "FK_a6e507fb5ddd7275eb5e63cab1b" FOREIGN KEY ("parentId") REFERENCES "TopicNodeEntity" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
            CONSTRAINT "FK_6fe783d1bdc3b849839616e42f5" FOREIGN KEY ("messageId") REFERENCES "MessageEntity" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION
        );

        CREATE TABLE IF NOT EXISTS "TopicNodeEntity_closure" (
            "id_ancestor" varchar NOT NULL,
            "id_descendant" varchar NOT NULL,
            CONSTRAINT "FK_7c6f4f73c21850bf9201c05873f" FOREIGN KEY ("id_ancestor") REFERENCES "TopicNodeEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
            CONSTRAINT "FK_d91ce267b3b757cc4cea9b574d5" FOREIGN KEY ("id_descendant") REFERENCES "TopicNodeEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
            PRIMARY KEY ("id_ancestor", "id_descendant")
        );
        CREATE INDEX IF NOT EXISTS "IDX_7c6f4f73c21850bf9201c05873" ON "TopicNodeEntity_closure" ("id_ancestor");
        CREATE INDEX IF NOT EXISTS "IDX_d91ce267b3b757cc4cea9b574d" ON "TopicNodeEntity_closure" ("id_descendant");

        CREATE TABLE IF NOT EXISTS "DashboardEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "name" varchar NOT NULL,
            "description" varchar,
            "orderId" integer,
            "globalSettings" text,
            "createAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
            "updateAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP)
        );

        CREATE TABLE IF NOT EXISTS "WidgetEntity" (
            "id" varchar PRIMARY KEY NOT NULL,
            "dashboard_id" varchar NOT NULL,
            "x" integer NOT NULL,
            "y" integer NOT NULL,
            "w" integer NOT NULL,
            "h" integer NOT NULL,
            "static" boolean NOT NULL DEFAULT (0),
            "minW" integer,
            "minH" integer,
            "maxW" integer,
            "maxH" integer,
            "type" varchar NOT NULL,
            "title" varchar,
            "connectionId" varchar,
            "topicPattern" varchar,
            "valueField" varchar,
            "fallbackValue" float NOT NULL DEFAULT (0),
            "schemaType" varchar CHECK(schemaType IN ('protobuf', 'avro')),
            "schemaId" varchar,
            "schemaMessageName" varchar,
            "schemaValidationState" varchar CHECK(schemaValidationState IN ('valid', 'invalid')),
            "schemaValidationError" text,
            "widgetOptions" text,
            "createAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
            "updateAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
            CONSTRAINT "FK_0edfec3287926ebbc0a301bfd13" FOREIGN KEY ("dashboard_id") REFERENCES "DashboardEntity" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
        );

        CREATE TABLE IF NOT EXISTS "_mqttx_meta" (
            "key" varchar PRIMARY KEY NOT NULL,
            "value" varchar
        );
        "#,
    )
    .map_err(|err| format!("Failed to initialize database schema: {}", err))?;

    // 2. Patch older TypeORM databases missing the latest columns before creating indexes.
    ensure_legacy_columns(conn)?;

    // 3. Replace legacy message indexes with the composite cursor indexes.
    conn.execute_batch(
        r#"
        DROP INDEX IF EXISTS "IDX_MessageEntity_connection_createAt";
        DROP INDEX IF EXISTS "IDX_MessageEntity_connection_topic";
        CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_createAt_id" ON "MessageEntity" ("connection_id", "createAt", "id", "out");
        CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_out_createAt_id" ON "MessageEntity" ("connection_id", "out", "createAt", "id");
        CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_topic_createAt_id" ON "MessageEntity" ("connection_id", "topic", "createAt", "id");
        "#,
    )
    .map_err(|err| format!("Failed to create message indexes: {}", err))?;

    // 4. Seed default SettingEntity row when empty.
    ensure_default_setting(conn)?;
    Ok(())
}

fn table_columns(conn: &Connection, table: &str) -> Result<HashSet<String>, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info(\"{}\")", table))
        .map_err(|err| format!("Failed to inspect table '{}': {}", table, err))?;
    let iter = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|err| format!("Failed to read columns of '{}': {}", table, err))?;
    let mut cols = HashSet::new();
    for item in iter {
        cols.insert(item.map_err(|err| err.to_string())?);
    }
    Ok(cols)
}

fn add_column_if_missing(
    conn: &Connection,
    table: &str,
    cols: &mut HashSet<String>,
    col: &str,
    definition: &str,
) -> Result<(), String> {
    if !cols.contains(col) {
        conn.execute(
            &format!("ALTER TABLE \"{}\" ADD COLUMN \"{}\" {}", table, col, definition),
            [],
        )
        .map_err(|err| format!("Failed to add column '{}.{}': {}", table, col, err))?;
        cols.insert(col.to_string());
    }
    Ok(())
}

fn ensure_legacy_columns(conn: &Connection) -> Result<(), String> {
    let mut conn_cols = table_columns(conn, "ConnectionEntity")?;
    add_column_if_missing(conn, "ConnectionEntity", &mut conn_cols, "pushMessage", "text")?;
    add_column_if_missing(
        conn,
        "ConnectionEntity",
        &mut conn_cols,
        "reconnectPeriod",
        "integer NOT NULL DEFAULT (4000)",
    )?;
    add_column_if_missing(conn, "ConnectionEntity", &mut conn_cols, "ALPNProtocols", "varchar")?;

    let mut will_cols = table_columns(conn, "WillEntity")?;
    add_column_if_missing(
        conn,
        "WillEntity",
        &mut will_cols,
        "lastWillPayloadType",
        "varchar NOT NULL DEFAULT ('Plaintext')",
    )?;
    add_column_if_missing(conn, "WillEntity", &mut will_cols, "responseTopic", "varchar")?;
    add_column_if_missing(conn, "WillEntity", &mut will_cols, "correlationData", "varchar")?;
    add_column_if_missing(conn, "WillEntity", &mut will_cols, "userProperties", "varchar")?;

    let mut hist_conn_cols = table_columns(conn, "HistoryConnectionEntity")?;
    add_column_if_missing(
        conn,
        "HistoryConnectionEntity",
        &mut hist_conn_cols,
        "lastWillPayloadType",
        "varchar NOT NULL DEFAULT ('Plaintext')",
    )?;
    add_column_if_missing(
        conn,
        "HistoryConnectionEntity",
        &mut hist_conn_cols,
        "reconnectPeriod",
        "integer NOT NULL DEFAULT (4000)",
    )?;
    add_column_if_missing(
        conn,
        "HistoryConnectionEntity",
        &mut hist_conn_cols,
        "ALPNProtocols",
        "varchar",
    )?;

    let mut msg_cols = table_columns(conn, "MessageEntity")?;
    add_column_if_missing(conn, "MessageEntity", &mut msg_cols, "meta", "varchar")?;

    let mut header_cols = table_columns(conn, "historyMessageHeaderEntity")?;
    add_column_if_missing(
        conn,
        "historyMessageHeaderEntity",
        &mut header_cols,
        "batch",
        "boolean NOT NULL DEFAULT (0)",
    )?;

    let mut setting_cols = table_columns(conn, "SettingEntity")?;
    if setting_cols.contains("enableCopilot") && !setting_cols.contains("enableAgent") {
        conn.execute(
            "ALTER TABLE \"SettingEntity\" RENAME COLUMN \"enableCopilot\" TO \"enableAgent\"",
            [],
        )
        .map_err(|err| format!("Failed to rename SettingEntity.enableCopilot: {}", err))?;
        setting_cols.remove("enableCopilot");
        setting_cols.insert("enableAgent".to_string());
    }
    add_column_if_missing(
        conn,
        "SettingEntity",
        &mut setting_cols,
        "ignoreQoS0Message",
        "boolean NOT NULL DEFAULT (0)",
    )?;
    add_column_if_missing(
        conn,
        "SettingEntity",
        &mut setting_cols,
        "enableAgent",
        "boolean NOT NULL DEFAULT (1)",
    )?;

    Ok(())
}

pub fn ensure_default_setting(conn: &Connection) -> Result<(), String> {
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM \"SettingEntity\"", [], |r| r.get(0))
        .map_err(|err| format!("Failed to check SettingEntity: {}", err))?;
    if count == 0 {
        let id = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO \"SettingEntity\" (\"id\") VALUES (?1)",
            params![id],
        )
        .map_err(|err| format!("Failed to insert default SettingEntity: {}", err))?;
    }
    Ok(())
}

pub fn get_meta(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    let mut stmt = conn
        .prepare("SELECT \"value\" FROM \"_mqttx_meta\" WHERE \"key\" = ?1")
        .map_err(|err| err.to_string())?;
    let mut rows = stmt.query(params![key]).map_err(|err| err.to_string())?;
    if let Some(row) = rows.next().map_err(|err| err.to_string())? {
        let val: Option<String> = row.get(0).map_err(|err| err.to_string())?;
        Ok(val)
    } else {
        Ok(None)
    }
}

pub fn set_meta(conn: &Connection, key: &str, value: Option<&str>) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO \"_mqttx_meta\" (\"key\", \"value\") VALUES (?1, ?2)",
        params![key, value],
    )
    .map_err(|err| err.to_string())?;
    Ok(())
}

/// Inserts closure rows for a single newly created or updated node (self-loop + ancestors of parent).
pub fn upsert_closure_node(
    conn: &Connection,
    closure_table: &str,
    node_id: &str,
    parent_id: Option<&str>,
) -> Result<(), String> {
    // Delete any existing ancestor links for this node when reparenting.
    conn.execute(
        &format!("DELETE FROM \"{}\" WHERE \"id_descendant\" = ?1", closure_table),
        params![node_id],
    )
    .map_err(|err| format!("Failed to clear closure rows for '{}': {}", node_id, err))?;

    conn.execute(
        &format!(
            "INSERT OR IGNORE INTO \"{}\" (\"id_ancestor\", \"id_descendant\") VALUES (?1, ?1)",
            closure_table
        ),
        params![node_id],
    )
    .map_err(|err| format!("Failed to insert self closure row for '{}': {}", node_id, err))?;

    if let Some(pid) = parent_id {
        conn.execute(
            &format!(
                "INSERT OR IGNORE INTO \"{}\" (\"id_ancestor\", \"id_descendant\") \
                 SELECT \"id_ancestor\", ?1 FROM \"{}\" WHERE \"id_descendant\" = ?2",
                closure_table, closure_table
            ),
            params![node_id, pid],
        )
        .map_err(|err| format!("Failed to insert ancestor closure rows for '{}': {}", node_id, err))?;
    }
    Ok(())
}

/// Rebuilds the entire closure table from the table's `id`/`parentId` adjacency list (cycle-safe).
pub fn rebuild_closure_table(
    conn: &Connection,
    entity_table: &str,
    closure_table: &str,
) -> Result<(), String> {
    use std::collections::HashMap;

    let mut stmt = conn
        .prepare(&format!("SELECT \"id\", \"parentId\" FROM \"{}\"", entity_table))
        .map_err(|err| format!("Failed to query '{}' for closure rebuild: {}", entity_table, err))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(|err| err.to_string())?;

    let mut parents: HashMap<String, Option<String>> = HashMap::new();
    for item in rows {
        let (id, pid) = item.map_err(|err| err.to_string())?;
        parents.insert(id, pid);
    }

    conn.execute(&format!("DELETE FROM \"{}\"", closure_table), [])
        .map_err(|err| format!("Failed to clear '{}': {}", closure_table, err))?;

    let mut ins = conn
        .prepare(&format!(
            "INSERT OR IGNORE INTO \"{}\" (\"id_ancestor\", \"id_descendant\") VALUES (?1, ?2)",
            closure_table
        ))
        .map_err(|err| err.to_string())?;

    for id in parents.keys() {
        ins.execute(params![id, id]).map_err(|err| err.to_string())?;
        let mut seen = HashSet::new();
        seen.insert(id.as_str());
        let mut cursor = parents.get(id).and_then(Option::as_deref);
        while let Some(pid) = cursor {
            if !parents.contains_key(pid) || !seen.insert(pid) {
                break;
            }
            ins.execute(params![pid, id]).map_err(|err| err.to_string())?;
            cursor = parents.get(pid).and_then(Option::as_deref);
        }
    }
    Ok(())
}
