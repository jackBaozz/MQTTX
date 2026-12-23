# MQTTX 连接配置导出 / 导入设计（Connection Package）

> 目标：让用户在**多台机器之间同步「已配置好的连接 + 订阅的 topic」**，支持**全部导出 / 部分导出**，以及**全部导入 / 部分导入 / 覆盖导入**，导出内容包含密码等完整配置。
> 定位：**连接配置包（Connection Package）**，与现有「数据备份（含历史消息）」互补，不替代它。
> 文中路径与行号均基于当前 `v1.13.3-plus` 分支核验，相对仓库根目录；标 ✅ 的是本次实测/实读验证过的事实。
> 使用方式：每完成一项任务，把 `- [ ]` 勾成 `- [x]`，并在「落地记录」处写证据。

---

## 1. 背景与目标

### 1.1 用户诉求

1. 目前**没有针对某个连接的配置导出**（现有导出都是「整库备份」或「单连接含全部历史消息」）。
2. 需要在多台机器之间同步：连接（host/port/账号/密码/证书/遗嘱/MQTT5 属性）+ 该连接下**已订阅的 topic**。
3. 导出要能**全部**或**选择部分**连接。
4. 导入要能**全部导入**、**部分导入**、**覆盖导入**。
5. 导出内容必须包含**密码**等完整配置。

### 1.2 范围界定

| 纳入 | 不纳入（本次） |
|---|---|
| 连接全部字段（含密码、MQTT5 属性、遗嘱） | 历史消息（`messages`，现有「数据备份」已覆盖） |
| 订阅（`subscriptions`，含 QoS/别名/颜色/MQTT5 选项） | 脚本、Schema、仪表盘、Widget、TopicNode 树 |
| 分组层级（`collections`，含空分组与顺序） | AI Agent 会话、设置项、云端登录态 |
| 证书文件**内容**（可选内嵌） | 历史连接建议（`HistoryConnectionEntity`） |
| 发布框草稿与发布属性（可选） | 主题树（`TopicNodeEntity`，导入时按连接清理） |

### 1.3 关键设计结论（先看结论）

```mermaid
flowchart LR
    subgraph 导出
      A1[列表右键: 导出连接配置] --> B1[导出对话框<br/>勾选树 + 内容开关]
      A2[列表顶部 +: 导出/导入] --> B1
      A3[设置 &gt; 高级] --> B1
      B1 --> C1["ConnectionService<br/>buildConnectionPackage()"]
      C1 --> D1["主进程 showSaveDialog<br/>写 .mqttx.json"]
    end
    subgraph 导入
      D1 --> E1[读文件 + 识别格式]
      E1 --> E2{加密?}
      E2 -- 是 --> E3[输入口令解密]
      E2 -- 否 --> E4
      E3 --> E4[校验 + 生成预览]
      E4 --> E5[选择模式 + 勾选子集]
      E5 --> C2["ConnectionTransferService<br/>importPackage()"]
      C2 --> C3[单事务写入]
      C3 --> F1[globalEventBus 局部刷新]
    end
```

1. **新增专用文件格式** `mqttx-connection-package`（JSON 信封 + `formatVersion`），而不是复用现有备份数组格式——因为现有格式**无法承载证书内容、无法表达二进制字段、无法表达「导出时是否含密码」**。
2. **密码默认明文导出**（用户明确要求），但提供**可选口令加密**；**不使用** `safeStorage` 或现有 `ENCRYPT_KEY`（前者绑定本机密钥链、后者是硬编码常量，都无法跨机）——跨机场景只能用**用户口令 + scrypt + AES-256-GCM**。
3. **证书必须内嵌内容**：数据库里 `ca/cert/key` 存的是**绝对路径**，换机器必然失效。导出时读取文件内容内嵌，导入时落到受管目录并改写路径。
4. **二进制字段必须显式编码**：现有 JSON 导出/导入对 `Buffer` 的往返是**坏的**（实测变成 `[object Object]`）。
5. **三种导入模式**语义必须明确且**默认不覆盖**：追加（全部/部分）、覆盖（按匹配键替换）。导入前一律**先出预览表**，不允许静默覆盖。
6. **不新增整页刷新**：用 `globalEventBus` + `AGENT_DATA_CHANGED` 局部刷新列表，替代现有 `location.reload()`。

---

## 2. 现状分析（已核验）

### 2.1 现有导出链路

```mermaid
sequenceDiagram
    participant UI as ExportData.vue
    participant IPC as background.ts
    participant EX as main/streamExportData.ts
    participant DB as ConnectionService / CollectionService
    UI->>IPC: ipcRenderer.send('streamExportData', filename, format, connectionId)
    IPC->>EX: streamExportData(win, options)
    EX->>DB: getConnectionsForExport(id?)
    EX->>DB: getCollectionsForExport(id?)  // 仅 JSON
    EX->>DB: streamMessagesForExport(id)   // 逐批流式写
    EX-->>UI: exportProgress / saved / exportError
```

| 位置 | 事实 |
|---|---|
| [ExportData.vue:94](../src/components/ExportData.vue) | `exportData()` 直接走 `streamExportData()`，无格式分支 |
| [ExportData.vue:109](../src/components/ExportData.vue) | `ipcRenderer.send('streamExportData', filename, format, connectionId)` |
| [ExportData.vue:152](../src/components/ExportData.vue) | `created()` 里 `allConnections = !connection`；**UI 只有「格式 + 全部数据开关」，无法多选** |
| [background.ts:165](../src/background.ts) | `streamExportData` IPC 入口；另有 [background.ts:180](../src/background.ts) `exportTextData`（纯文本保存） |
| [streamExportData.ts:52](../src/main/streamExportData.ts) | `export()`：保存对话框 → 取数 → 分格式写文件 |
| [streamExportData.ts:82](../src/main/streamExportData.ts) 附近 | 只有 JSON 取 `getCollectionsForExport`；YAML/XML/CSV/Excel **不含分组** |
| [streamExportData.ts:188](../src/main/streamExportData.ts) 附近 | CSV/Excel 实际只导出**消息行**，不含连接配置 |

**入口**：[ConnectionsDetail.vue:180](../src/views/connections/ConnectionsDetail.vue)（⋯ 菜单「导出数据」）、[settings/index.vue](../src/views/settings/index.vue) 高级区「数据备份」按钮（handler 在 989 / 993 行）。

### 2.2 现有导入链路

| 位置 | 事实 |
|---|---|
| [ImportData.vue:289](../src/components/ImportData.vue) / 295 / 301 / 371 | 各格式解析器（JSON / YAML / CSV / XML / Excel） |
| [ImportData.vue:261](../src/components/ImportData.vue) | `verifyFileContent()` 调 `readConnectionBackup`，只有「分组必须 JSON」这一条额外规则 |
| [ImportData.vue:416](../src/components/ImportData.vue) | `importData()` → `connectionService.import(fileContent, progress)` |
| [ImportData.vue:432](../src/components/ImportData.vue) | 成功后 `setTimeout(() => location.reload(), 2000)` —— **整页重载**，会断掉所有已建立的 MQTT 连接 |
| [connectionBackup.ts:29](../src/utils/connectionBackup.ts) | `readConnectionBackup()`：严格校验 id 重复、父子引用、循环层级、订阅/消息结构 |
| [ConnectionService.ts:312](../src/database/services/ConnectionService.ts) | `import()`：单事务 → `assertNoImportConflicts`（208）→ 逐条 `importOneConnection`（256） |
| [ConnectionService.ts:208](../src/database/services/ConnectionService.ts) | 冲突校验：分组/连接 id 交叉占用、子记录 id 归属、遗嘱 id 归属 |
| [ConnectionService.ts:280](../src/database/services/ConnectionService.ts) | `saveConnection()`：先存 will，再 `save({...modelToEntity(rest), will, updateAt, id})` |
| [SubscriptionService.ts:22](../src/database/services/SubscriptionService.ts) | `updateSubscriptions()`：**先删该连接全部订阅，再保存**（覆盖语义） |
| [ConnectionService.ts:423](../src/database/services/ConnectionService.ts) | `getConnectionsForExport()`：只 join `subscriptions` + `will`，**不 join messages** |

✅ **实测**：TypeORM `save()` 对已存在 id 的行为（内存库探针）：

| 探针 | 结果 |
|---|---|
| `save({id, name})`（部分字段） | 其余列**保持原值**（password / note 未变） |
| `save({id, password: null})` | 该列被置为 `null`，其余列保持 |
| `save({id: '不存在'})` | **插入**新行 |
| `select: false` 列 | `find()` / `createQueryBuilder().getMany()` 都**不返回**；`addSelect('t.draft')` 才取到 |

### 2.3 现有能力缺口（本次要解决的）

| # | 缺口 | 证据 |
|---|---|---|
| G-01 | **无法多选导出**：导出对话框只有「全部数据」开关 | [ExportData.vue](../src/components/ExportData.vue) 模板 |
| G-02 | **证书是绝对路径**，换机器必然失效；文件缺失时连接直接抛 ENOENT | [ConnectionEntity.ts](../src/database/models/ConnectionEntity.ts) `ca/cert/key` 为 varchar；[getFiles.ts:3](../src/utils/getFiles.ts) `fs.readFileSync`；[mqttUtils.ts:75](../src/utils/mqttUtils.ts) 调用点 |
| G-03 | **Buffer 往返损坏**：`JSON.stringify(Buffer)` → `{"type":"Buffer","data":[...]}`，导入后是普通对象，`.toString('utf8')` 得到 `"[object Object]"` 并被写进数据库 | ✅ 复现脚本实测；写入点 [ConnectionService.ts:124](../src/database/services/ConnectionService.ts) `modelToEntity` 的 `authenticationData?.toString('utf8')` 与 [WillService.ts:14](../src/database/services/WillService.ts) 的 `correlationData?.toString()` |
| G-04 | **发布草稿 `pushMessage` 导不出**：列是 `select: false` | [ConnectionEntity.ts:173](../src/database/models/ConnectionEntity.ts)；✅ 探针确认普通查询不返回 |
| G-05 | **发布属性 `pushProps*` 丢失**：`entityToModel` 把这 8 列解构丢弃 | [ConnectionService.ts:41](../src/database/services/ConnectionService.ts)；需用 [ConnectionService.ts:605](../src/database/services/ConnectionService.ts) `getPushProp()` 单独读 |
| G-06 | **导入后整页 `location.reload()`**，会断掉所有已连接连接 | [ImportData.vue:432](../src/components/ImportData.vue) |
| G-07 | **无冲突预览**：现有导入对「已存在 id」直接静默更新 | [ConnectionService.ts:312](../src/database/services/ConnectionService.ts) |
| G-08 | **连接名唯一性是 UI 层约束**，导入不保证 | [ConnectionInfo.vue:227](../src/views/connections/ConnectionInfo.vue) `validateName` + `existsName`；文案 `connections.duplicateName`（[connections.ts:739](../src/lang/connections.ts)） |
| G-09 | **无「覆盖 / 追加」模式概念** | 现有 `import()` 只有一种语义（按 id 更新） |
| G-10 | **遗嘱的 `userProperties` 根本无法写入**（`WillService.modelToEntity` 不产出该列，`ConnectionService.create` 也没有） | ✅ 实读 [WillService.ts:14](../src/database/services/WillService.ts) 与 [ConnectionService.ts:441](../src/database/services/ConnectionService.ts)；✅ 探针确认未提及的列不会被清空也不会被写入 |

### 2.4 数据库与约束现状（✅ 只读实测本机 `~/Library/Application Support/MQTTX/MQTTX.db`）

| 项 | 实测值 |
|---|---|
| 连接 / 订阅 / 分组 | 14 / 10 / 0 |
| 消息 / 主题树节点 / Widget | 4070 / 83 / 1（Widget 引用了某个连接 id） |
| 有明文密码的连接 | 12 / 14（长度 9~16，无哈希特征） |
| SSL 连接 | 1（`certType='server'`，无证书路径） |
| 有 `pushMessage` / `pushProps*` 的连接 | 1 / 0 |
| 连接名重复 | 无 |
| `host:port` 重复 | 有 2 组各 2 条 |
| `client_id` 重复 | 无（唯一索引已被迁移 [1639031638009-clientid.ts](../src/database/migration/1639031638009-clientid.ts) DROP） |
| 孤儿 TopicNode | 0 |

外键行为（✅ `PRAGMA foreign_key_list`）：

| 关系 | onDelete |
|---|---|
| `MessageEntity.connection_id` / `SubscriptionEntity.connection_id` | CASCADE |
| `ConnectionEntity.willId` | CASCADE |
| `ConnectionEntity.parent_id` | CASCADE |
| `TopicNodeEntity.connectionId` | **NO ACTION**（需显式 [TopicNodeService.ts:242](../src/database/services/TopicNodeService.ts) `deleteTopicNodesForConnection`） |
| `WidgetEntity.connectionId` | **无外键**，纯 varchar（改 id 不会级联，也不会报错） |

驱动层已开启 `PRAGMA foreign_keys = ON`（`node_modules/typeorm/driver/sqlite/SqliteDriver.js`），应用层另有 WAL 等 PRAGMA（[useConnection.ts](../src/database/useConnection.ts)）。

### 2.5 跨进程桥的限制（新增服务方法必须同步处理）

| 位置 | 事实 |
|---|---|
| [rendererServices.ts:22](../src/database/rendererServices.ts) | `CALLBACK_POSITIONS = { connectionService: { import: 1 } }` —— 回调参数位置白名单 |
| [databaseBridge.ts:40](../src/main/databaseBridge.ts) | 主进程侧的同名表，**必须与渲染侧保持一致** |
| [databaseBridge.ts:58](../src/main/databaseBridge.ts) | `BLOCKED_METHODS`：白名单是「原型方法 − 屏蔽列表」，**新增的 private 方法不登记就会被渲染进程调用** |
| [databaseBridge.ts:117](../src/main/databaseBridge.ts) | `SERIALIZED_METHODS`：单 SQLite 连接上的事务方法必须串行化 |
| [useServices.ts](../src/database/useServices.ts) | 新增服务需同时登记类型、`Container.get`、渲染进程代理三处 |

---

## 3. 文件格式设计

### 3.1 信封结构（明文）

```json
{
  "format": "mqttx-connection-package",
  "formatVersion": 1,
  "appVersion": "1.13.3-plus",
  "exportedAt": "2026-01-01T08:30:00.000Z",
  "counts": { "collections": 2, "connections": 5, "subscriptions": 9 },
  "options": {
    "includesSecrets": true,
    "includesCertificates": true,
    "includesDrafts": true,
    "encrypted": false
  },
  "collections": [
    { "id": "collection_xxx", "name": "生产环境", "isCollection": true, "parentId": null, "orderId": 0 }
  ],
  "connections": [
    {
      "id": "842b988a-7709-4d62-8850-9fef6a6abe7f",
      "name": "EMQX 本地",
      "clientId": "mqttx_1a2b3c4d",
      "host": "127.0.0.1",
      "port": 1883,
      "protocol": "mqtt",
      "ssl": false,
      "certType": "",
      "ca": "",
      "cert": "",
      "key": "",
      "rejectUnauthorized": true,
      "ALPNProtocols": null,
      "username": "admin",
      "password": "public",
      "clean": true,
      "keepalive": 60,
      "connectTimeout": 10,
      "reconnect": true,
      "reconnectPeriod": 4000,
      "mqttVersion": "5.0",
      "path": "",
      "clientIdWithTime": false,
      "parentId": "collection_xxx",
      "properties": {
        "sessionExpiryInterval": 0,
        "userProperties": { "k": "v" },
        "authenticationMethod": null,
        "authenticationData": { "$binary": "c2VjcmV0LWF1dGg=" }
      },
      "will": {
        "lastWillTopic": "status/offline",
        "lastWillPayload": "bye",
        "lastWillPayloadType": "Plaintext",
        "lastWillQos": 0,
        "lastWillRetain": false,
        "properties": {
          "willDelayInterval": null,
          "contentType": "",
          "responseTopic": "",
          "correlationData": { "$binary": "Y29ycmVs" },
          "userProperties": null
        }
      },
      "subscriptions": [
        {
          "topic": "sensor/#",
          "qos": 1,
          "disabled": false,
          "alias": "传感器",
          "color": "#34c388",
          "retain": false,
          "nl": false,
          "rap": true,
          "rh": 0,
          "subscriptionIdentifier": null,
          "userProperties": null,
          "createAt": "2026-01-01 08:00:00"
        }
      ],
      "publishDraft": { "topic": "cmd/1", "qos": 0, "retain": false, "payload": "{}", "payloadType": "JSON" },
      "publishProperties": { "contentType": "application/json", "responseTopic": null },
      "certificates": {
        "ca": { "fileName": "ca.pem", "content": "PEM...", "sourcePath": "/Users/me/certs/ca.pem" },
        "cert": null,
        "key": { "fileName": "client.key", "content": "PEM...", "sourcePath": "/Users/me/certs/client.key" }
      }
    }
  ]
}
```

### 3.2 字段规则

| 规则 | 说明 |
|---|---|
| **二进制字段** | `properties.authenticationData`、`will.properties.correlationData` 一律编码为 `{"$binary": "<base64>"}`；导入时还原成 `Buffer`。**禁止**依赖 `JSON.stringify(Buffer)` 的默认行为（G-03）。 |
| **订阅 id / 遗嘱 id** | 导出时**默认剥离**（`subscriptions[].id`、`will.id`），避免跨库 id 冲突（`assertNoImportConflicts` 会因「子记录归属其他连接」直接整包回滚）。仅在「覆盖导入且连接 id 保持不变」时才保留，用于原地更新。 |
| **消息** | 恒为不导出；连接记录里**不写** `messages` 字段（`readConnectionBackup` 允许缺省）。 |
| **`unreadMessageCount`** | 导出时置 `0`；导入时不采用。 |
| **`createAt` / `updateAt`** | 导出保留原值仅供参考；导入按 3.4 规则重写。 |
| **`orderId`** | 导出保留；追加导入时**不采用**（落到末尾，由 `flushCurSequenceId` 重排）。 |
| **`certificates`** | 仅当 `options.includesCertificates` 且导出机文件可读时内嵌 `content`（base64）；文件缺失时写 `{"fileName": "...", "content": null, "sourcePath": "...", "missing": true}`。 |
| **`publishDraft` / `publishProperties`** | 仅当 `options.includesDrafts`；分别来自 `getPushMessage()` 与 `getPushProp()`。 |
| **`password`** | `options.includesSecrets === false` 时写 `null` 并在 `counts.redactedSecrets` 计数。 |
| **分组** | 保持 `readConnectionBackup` 的 `CollectionBackup` 形状（`id` / `name` / `isCollection` / `parentId` / `orderId`），便于直接复用校验器。 |

### 3.3 加密变体（可选口令）

**为什么不能用现成方案**（✅ 核验）：

- [apiKey.ts](../src/utils/apiKey.ts) 用 `safeStorage`（本机密钥链）+ 旧版 CryptoJS；`safeStorage` 密文**换机器无法解密**。
- [idGenerator.ts:7](../src/utils/idGenerator.ts) 的 `ENCRYPT_KEY` 是**硬编码常量**，等于没有密钥。
- ✅ Node 22 `crypto` 可用：`scryptSync` + `aes-256-gcm` 均存在；`crypto-js@4.2.0` 也在依赖里，但**不提供 GCM 认证**，不推荐。

因此定义：

```json
{
  "format": "mqttx-connection-package",
  "formatVersion": 1,
  "appVersion": "1.13.3-plus",
  "exportedAt": "2026-01-01T08:30:00.000Z",
  "counts": { "collections": 2, "connections": 5, "subscriptions": 9 },
  "options": { "includesSecrets": true, "includesCertificates": true, "includesDrafts": true, "encrypted": true },
  "encryption": {
    "scheme": "aes-256-gcm",
    "kdf": "scrypt",
    "kdfParams": { "N": 16384, "r": 8, "p": 1, "keyLength": 32 },
    "salt": "<base64 16B>",
    "iv": "<base64 12B>",
    "tag": "<base64 16B>"
  },
  "payload": "<base64( AES-256-GCM( UTF8( JSON.stringify({ collections, connections }) ) ) )>"
}
```

- 加密**整个 payload**（含分组名），明文只留元信息与计数；导入时**先输口令解密，再出预览**。
- 口令错误 → GCM 认证失败 → 明确报错「口令错误或文件损坏」，**不落库**。
- 备选方案（未采纳）：只加密密码/私钥字段、保留结构明文以便无口令预览——会泄露连接名/host/订阅 topic，**不采用**。

### 3.4 与现有备份格式的兼容

| 输入 | 识别 | 处理 |
|---|---|---|
| 顶层数组 | 现有「数据备份」JSON | 走**现有** `ImportData`，本功能不接管 |
| `format === 'mqttx-connection-package'` | 本格式 | 走新流程 |
| `formatVersion > 1` | 未来版本 | 报「请升级 MQTTX 后再导入」，不猜字段 |
| 其它对象 / 未知 | — | 报「无法识别的文件格式」 |

校验复用：`readConnectionBackup([...collections, ...connections])`（✅ 它已覆盖 id 重复、父子引用、循环层级、订阅结构、MQTT5 properties 类型），在此之上**追加**本格式专属校验（`$binary` 可解码、证书 content 可解码、`formatVersion` 认识）。

---

## 4. 导出交互设计

### 4.1 入口

| 入口 | 行为 |
|---|---|
| 连接列表**右键菜单**新增「导出连接配置…」 | 打开对话框，**预选该连接**（含其祖先分组） |
| 连接列表**顶部 `+` 下拉**新增「导出连接配置…」「导入连接配置…」 | 打开对话框，默认**全选** / 进入导入 |
| 设置 > 高级区 | 新增同两个按钮（与现有「数据备份 / 数据恢复」并列，文案区分「含消息」与「仅配置」） |
| 连接详情页 ⋯ 菜单 | 新增「导出连接配置…」（与现有「导出数据」并列） |

> 右键菜单高度常量需同步调整：[ConnectionsList.vue:552](../src/views/connections/ConnectionsList.vue) `getContextmenuPosition(event, 180, 256)`，每加一项约 +28px。

### 4.2 导出对话框 `ConnectionTransferDialog.vue`（导出态）

- **勾选树**：`el-tree` + `show-checkbox` + `check-strictly`（✅ element-ui 2.15.5 类型定义确认支持 `showCheckbox` / `checkStrictly` / `getCheckedNodes` / `setCheckedKeys`）。
  - **独立的一棵树**，不复用列表那棵（列表树是 `draggable` + `highlight-current`，加勾选会干扰拖拽与选中态）。
  - `check-strictly` 让「勾连接」不自动带上分组；导出时**自动补全被选连接的祖先分组**（`getCollectionsForExport` 已能按 `parentId` 取祖先链）。
  - 顶部提供「全选 / 清空 / 仅选分组」快捷操作与搜索过滤。
- **内容开关**：
  | 开关 | 默认 | 说明 |
  |---|---|---|
  | 包含密码等敏感信息 | **开** | 关闭则 `password` / `authenticationData` / 私钥置空 |
  | 内嵌证书文件内容 | **开** | 关闭则只保留原路径（跨机不可用，UI 明确提示） |
  | 包含发布框草稿与发布属性 | 开 | `pushMessage` + `pushProps*` |
  | 使用口令加密 | 关 | 开启后出现口令 + 确认口令输入（非空、不含空白字符、两次一致即可） |
- **敏感提示**：开启「包含密码」时显示黄色 alert：「导出文件包含明文密码与私钥，请勿通过公共渠道传输；建议开启口令加密。」
- **默认文件名**：`mqttx-connections-YYYYMMDD-HHmmss.mqttx.json`；加密时 `...-encrypted.mqttx.json`。
- **保存位置**：主进程 `dialog.showSaveDialog` + `fs.writeFile`（沿用 [background.ts:180](../src/background.ts) `exportTextData` 的模式），避免大 payload 走 IPC 返回。
- **进度**：连接配置体积很小，**不需要进度条**；按钮 loading 即可。

### 4.3 导出服务层

新增服务 `ConnectionTransferService`（见 §6.1），导出方法签名：

```ts
buildConnectionPackage(
  connectionIds?: string[],           // undefined = 全部
  options?: {
    includeSecrets?: boolean           // 默认 true
    includeCertificates?: boolean      // 默认 true
    includeDrafts?: boolean            // 默认 true
  },
): Promise<ConnectionPackage>
```

取数要点（全部 ✅ 已核验可实现）：

| 数据 | 取法 |
|---|---|
| 连接 + 订阅 + 遗嘱 | 复用 `getConnectionsForExport()` 思路：`leftJoinAndSelect('cn.subscriptions')` + `leftJoinAndSelect('cn.will')`，**不 join messages** |
| 分组 | 复用 `getCollectionsForExport(id)` 的祖先链逻辑；多选时按选中连接的 `parentId` 集合去重取祖先 |
| `pushMessage` | `createQueryBuilder('cn').addSelect('cn.pushMessage')`（✅ `select:false` 需 `addSelect`）或逐条 `getPushMessage(id)` |
| `pushProps*` | 逐条 `getPushProp(id)`（`entityToModel` 会丢弃这些列） |
| 证书内容 | 主进程 `fs.readFileSync(path)` → base64；`ENOENT` → `missing: true` |

---

## 5. 导入交互与冲突策略

### 5.1 三种模式（对应用户诉求）

| 模式 | 用户说法 | 语义 |
|---|---|---|
| **追加导入 · 全部** | 全部导入 | 文件里的**每一条**都作为**新连接**插入本机；**绝不覆盖**任何已有数据 |
| **追加导入 · 部分** | 部分导入 | 用户在预览树里**勾选子集**，仅这些作为新连接插入；自动补全祖先分组 |
| **覆盖导入** | 覆盖导入 | 按匹配键找到本机已有连接 → **整体替换**其配置与订阅；文件里未匹配到的记录 → 作为新连接追加 |

> 默认选中 **追加导入 · 全部**（最安全）。覆盖导入必须**二次确认**。

### 5.2 匹配键优先级（仅覆盖模式使用）

```mermaid
flowchart TD
    A[文件中的一条连接] --> B{本机存在相同 id?}
    B -- 是 --> M1[匹配: id<br/>保留本机 id]
    B -- 否 --> C{本机存在同名 name?}
    C -- 是 --> M2["匹配: name<br/>保留本机 id（Widget/TopicNode 引用不断）"]
    C -- 否 --> D{本机存在相同 host:port + clientId?}
    D -- 是 --> M3["匹配: host:port+clientId<br/>保留本机 id"]
    D -- 否 --> M4[未匹配 → 追加为新连接]
```

- ✅ 本机实测：`host:port` **存在重复**（2 组），所以「仅 host:port」不能作为匹配键，必须带 `clientId`；连接名当前无重复，但**导入不假设**这一点。
- ✅ 匹配到时**一律保留本机 id**：这样 `WidgetEntity.connectionId`（无外键的纯 varchar）与 `TopicNodeEntity.connectionId` 不会悬空。
- 匹配到的记录在预览表里必须显示**匹配依据**（`id` / `name` / `host:port+clientId`），让用户能判断是否会误覆盖。

### 5.3 覆盖模式下的替换语义

| 项 | 处理 |
|---|---|
| 连接基本字段 | 全部替换（含密码、证书路径、MQTT5 属性、`clientIdWithTime`） |
| 分组归属 `parentId` | 替换为文件中的分组；文件分组在本机不存在则先创建（保留文件 id，若 id 被本机**连接**占用则重新生成） |
| 订阅 | **整体替换**（沿用 `updateSubscriptions` 的「先删后存」）；文件未提供 `subscriptions` 时**清空** |
| 遗嘱 | 替换；文件无 will 时**显式置空**（见 §7 风险 R-04） |
| 历史消息 | **默认保留**；提供勾选「同时清空该连接的历史消息与主题树」 |
| 主题树 | 勾选清空时调 `deleteTopicNodesForConnection(connectionId)`（FK 是 NO ACTION，✅ 必须显式删） |
| `unreadMessageCount` / `createAt` | **保留本机值**（未被消息覆盖语义影响） |
| `updateAt` / `orderId` | `updateAt = now`；`orderId` 保留本机值 |
| **正在连接 / 重连中的连接** | **拒绝覆盖**，预览表标红并提示「请先停止该连接」，按钮禁用直到用户停止（渲染进程持有 live client，主进程无法安全终止；复用 [connectionLifecycle.ts](../src/utils/connectionLifecycle.ts) 的 `stopBackgroundClient` 语义） |

### 5.4 追加模式下的写入规则

| 项 | 处理 |
|---|---|
| 连接 id | 与本机任何实体（连接/分组）冲突 → **重新生成**（`uuidv4()`）；否则可保留原 id |
| 订阅 id / 遗嘱 id | **一律剥离**（重新生成 `scription_<uuid>` / `uuidv4()`），避免 `assertNoImportConflicts` 报「子记录归属其他连接」而整包回滚 |
| 连接名 | 与本机重名 → 自动加后缀 ` (2)`、` (3)`…（复用 `existsName` 校验；UI 层强制唯一，见 G-08） |
| `clientId` | 提供勾选「为导入的连接生成新的 Client ID」（**默认开**）：同 broker 上相同 clientId 同时在线会互相踢下线 |
| `createAt` / `updateAt` | 均为 now |
| `orderId` | 不写入（落到末尾，由 `flushCurSequenceId` 重排） |
| 分组 | 文件分组 id 与本机冲突 → 重新生成并**重映射**所有 `parentId`；层级按 `readConnectionBackup` 已排好的拓扑序写入 |

### 5.5 导入对话框流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant D as ConnectionTransferDialog
    participant M as 主进程 (db:call)
    U->>D: 选择文件
    D->>D: 读文件 + 识别 format
    alt encrypted
      D->>U: 要求输入口令
      U->>D: 口令
      D->>D: scrypt + AES-GCM 解密
    end
    D->>D: readConnectionBackup + 本格式校验
    D->>M: previewImport(package, mode)
    M-->>D: 预览行[]（新增/覆盖/跳过 + 匹配依据 + 风险标记）
    D->>U: 展示预览表 + 模式切换 + 勾选子集
    U->>D: 确认（覆盖模式二次确认）
    D->>M: importPackage(package, { mode, selectedIds, options }, progress)
    M-->>D: db:progress 进度
    M-->>D: 结果 { added, overwritten, skipped, errors }
    D->>D: globalEventBus.emit(AGENT_DATA_CHANGED, { domain: 'connections' })
```

- **预览表列**：`名称` | `host:port` | `订阅数` | `动作` | `匹配依据` | `提示`（缺证书 / 重名 / 正在连接）。
- **部分导入**的勾选树与导出共用同一组件（同一棵 `el-tree`，只是数据源不同）。
- **事务**：整批**单事务**，任何一条失败 → 全部回滚（与现有 `import()` 一致），错误信息精确到记录名。
- **刷新**：成功后 `globalEventBus.emit(AGENT_DATA_CHANGED, { domain: 'connections' })`（✅ [agentEvents.ts:6](../src/utils/ai/agent/agentEvents.ts) 已有该事件，[ConnectionsList.vue:897](../src/views/connections/ConnectionsList.vue) 的 `mounted` 已监听并 `loadData(false)`）；**不再 `location.reload()`**。若当前打开的连接详情页恰好是被覆盖的连接，额外提示「配置已更新，请重新进入连接页」。

---

## 6. 服务层与 IPC 设计

### 6.1 新增 `ConnectionTransferService`

`src/database/services/ConnectionTransferService.ts`：

```ts
@Service()
export default class ConnectionTransferService {
  constructor(
    @InjectRepository(ConnectionEntity) private connectionRepository: Repository<ConnectionEntity>,
    @InjectRepository(CollectionEntity) private collectionRepository: Repository<CollectionEntity>,
    @InjectRepository(SubscriptionEntity) private subscriptionRepository: Repository<SubscriptionEntity>,
    @InjectRepository(WillEntity) private willRepository: Repository<WillEntity>,
    @InjectRepository(MessageEntity) private messageRepository: Repository<MessageEntity>,
    @InjectRepository(WidgetEntity) private widgetRepository: Repository<WidgetEntity>,
  ) {}

  /** 组装导出包（纯读，不落盘） */
  public async buildConnectionPackage(ids?: string[], options?: ExportOptions): Promise<ConnectionPackage>

  /** 只读预演：算出每条记录的动作与匹配依据，不写库 */
  public async previewImport(pkg: ConnectionPackage, mode: ImportMode): Promise<ImportPreviewRow[]>

  /** 单事务写入；progress 为第 2 个参数 */
  public async importPackage(
    pkg: ConnectionPackage,
    plan: ImportPlan,                       // { mode, selectedIds, regenerateClientId, clearMessages, ... }
    progress?: (value: number) => void,
  ): Promise<ImportResult>
}
```

### 6.2 必须同步登记的位置（漏一处就会静默失败或越权）

| 文件 | 改动 |
|---|---|
| [useServices.ts](../src/database/useServices.ts) | `Services` 类型 + `Container.get` + `createRendererServices` 三处新增 `connectionTransferService` |
| [databaseBridge.ts](../src/main/databaseBridge.ts) | `buildAllowList()` 的 `classes` 映射新增该服务；**`CALLBACK_POSITIONS`（40 行）新增 `connectionTransferService: { importPackage: 2 }`**；**`SERIALIZED_METHODS`（117 行）新增 `connectionTransferService.importPackage`**；新增的 private 辅助方法登记进 `BLOCKED_METHODS`（58 行） |
| [rendererServices.ts](../src/database/rendererServices.ts) | **`CALLBACK_POSITIONS`（22 行）同步新增同一项**（两侧必须一致，否则渲染侧会在 `callService` 里抛「Function argument passed … cannot cross IPC」） |

> ✅ 已核验：`buildAllowList()` 的规则是「类原型上的所有方法 − `BLOCKED_METHODS`」，因此**新服务的 private 方法若不登记就会暴露给渲染进程**——这是安全项，不是可选优化。

### 6.3 事务与进度

- `this.connectionRepository.manager.transaction(async (manager) => { ... })`，与现有 `import()` 一致。
- 进度按「记录数」加权（连接 + 订阅各计一次），通过 `db:progress` 回传；渲染侧沿用现有 `el-progress` 弹窗。
- **串行化**：`SERIALIZED_METHODS` 保证同一时刻只有一个导入事务（单 SQLite 连接）。

### 6.4 新增 IPC 通道

| 通道 | 方向 | 用途 |
|---|---|---|
| `exportConnectionPackage` | renderer → main | 传 `{ filename, payload }`，主进程 `showSaveDialog` + `writeFile`，回 `saved` / `exportError` |
| `db:call` / `db:progress` | 复用 | 预览与导入 |

### 6.5 工具模块划分

| 文件 | 职责 |
|---|---|
| `src/utils/connectionPackage.ts` | 类型定义、`encodeBinary` / `decodeBinary`、`buildPackage` / `parsePackage`、格式识别、`validatePackage`（在 `readConnectionBackup` 之上追加） |
| `src/utils/connectionPackageCrypto.ts` | `encryptPackage` / `decryptPackage`（scrypt + AES-256-GCM），纯函数、可单测 |
| `src/utils/connectionPackageMatch.ts` | 匹配键解析、唯一名生成、id 重映射（纯函数，可单测） |
| `src/components/ConnectionTransferDialog.vue` | 导出态 / 导入态合一的对话框（`mode` prop 切换） |
| `src/components/ConnectionPackageTree.vue` | 可复用的勾选树（导出选择 / 导入选择） |

---

## 7. 安全与风险

| # | 风险 | 缓解 |
|---|---|---|
| R-01 | **明文密码与私钥落盘** | 默认开启「包含密码」但**强制显示警告**；提供口令加密；保存对话框默认路径放用户目录；写入后不打印文件内容到日志 |
| R-02 | **日志 / 剪贴板泄漏** | 复用现成脱敏：[logs.ts:15](../src/utils/ai/agent/tools/logs.ts) `SECRET_VALUE` / `redactLogLine`、[messageParts.ts:87](../src/utils/ai/agent/messageParts.ts) `PRIVATE_FIELDS`；新增的 `logger` 调用一律不携带 `password` / `key` / `authenticationData` / `payload` 明文 |
| R-03 | **证书私钥权限** | 导入时把证书写到 `<userData>/MQTTX/certs/<connectionId>/<fileName>`（`getUnifiedAppDataPath('MQTTX')`，见 [appDataPath.ts](../src/main/appDataPath.ts)），`key` 文件 `chmod 0600` |
| R-04 | **`will` 置空不生效** | ✅ 实测 TypeORM `save` 对 `undefined` 字段**不改动**；覆盖模式要清空遗嘱必须显式传 `will: null`（或先删 `WillEntity` 再置 `willId = null`）。**实现时必须专门验证这一条** |
| R-05 | **子记录 id 冲突导致整包回滚** | 追加模式一律剥离 `subscriptions[].id` / `will.id`；预览阶段先跑一遍冲突检测，把冲突项标出来而不是等事务失败 |
| R-06 | **覆盖正在连接的连接** | 预览阶段拒绝 + 标红；必须先停止（复用 `stopBackgroundClient`） |
| R-07 | **覆盖后 Widget / 主题树悬空** | 匹配到时**保留本机 id**；清空消息时显式删 TopicNode（FK NO ACTION）；Widget 无外键，保留 id 即安全 |
| R-08 | **加密包口令遗忘** | 不可恢复；导出时二次确认口令，并提示「口令遗失将无法导入」 |
| R-09 | **导入绕过名称唯一性** | 追加模式统一走 `existsName` 去重（` (2)`、` (3)`…） |
| R-10 | **未来格式升级** | `formatVersion` 严格校验；未知版本直接拒绝，不做字段猜测 |

---

## 8. 任务清单（逐条可跟踪）

> 建议顺序：T01 → T02 → T03（纯函数，可单测）→ T04/T05（服务层）→ T06/T07（UI）→ T08/T09（入口与文案）→ T10/T11（文档与验证）。

### 阶段一：格式与纯函数（无 UI、无 DB 依赖）

#### - [x] T01 定义包格式与编解码工具
- **改动**：新增 `src/utils/connectionPackage.ts`：类型（`ConnectionPackage` / `PackageConnection` / `PackageCertificate` / `ExportOptions`）、`encodeBinary()` / `decodeBinary()`（`{"$binary": base64}` ↔ `Buffer`）、`isConnectionPackage()` 格式识别、`parsePackage()`、`serializePackage()`。
- **要点**：连接记录里**不写** `messages`；`unreadMessageCount` 导出置 0；订阅/遗嘱 id 导出时剥离。
- **涉及文件**：`src/utils/connectionPackage.ts`（新）、`src/types/global.d.ts`（如需补充类型）
- **验收标准**：对含 `authenticationData` / `correlationData` 的连接做 `serialize → parse` 往返，两个字段 `Buffer.isBuffer() === true` 且 `toString('utf8')` 与原值逐字节一致。
- **预估**：0.5 天

#### - [x] T02 包校验器（在 `readConnectionBackup` 之上追加）
- **改动**：`validatePackage(pkg)`：先 `readConnectionBackup([...pkg.collections, ...pkg.connections])` 复用现有校验，再追加：`format` / `formatVersion` 识别、`$binary` 可 base64 解码、证书 `content` 可解码、`counts` 与实际条数一致、`options` 字段类型正确。
- **涉及文件**：`src/utils/connectionPackage.ts`、`src/utils/connectionBackup.ts`（只读复用，不改语义）
- **验收标准**：重复 id、父子引用缺失、循环层级、非法 base64、未知 `formatVersion` 全部报出**可读错误**，且不抛未捕获异常。
- **预估**：0.5 天

#### - [x] T03 口令加密模块
- **改动**：新增 `src/utils/connectionPackageCrypto.ts`：`encryptPackage(pkg, passphrase)` / `decryptPackage(envelope, passphrase)`，Node `crypto.scryptSync(pass, salt, 32, { N: 16384, r: 8, p: 1 })` + `aes-256-gcm`（12B IV、16B tag），base64 编码；口令错误抛特定错误类型。
- **涉及文件**：`src/utils/connectionPackageCrypto.ts`（新）
- **验收标准**：正确口令往返一致；错误口令 / 篡改 tag / 篡改密文均报错且不返回部分数据；随机 salt+iv 使两次加密同明文得到不同密文。
- **预估**：0.5 天

#### - [x] T04 匹配与去重纯函数
- **改动**：新增 `src/utils/connectionPackageMatch.ts`：`resolveMatch(record, localIndex)`（id → name → host:port+clientId）、`makeUniqueName(name, taken)`、`remapIds(records, takenIds)`（含分组 id 重映射与 `parentId` 联动）、`planImport(pkg, localSnapshot, mode, selectedIds)` 生成预览行。
- **涉及文件**：`src/utils/connectionPackageMatch.ts`（新）
- **验收标准**：`host:port` 相同但 `clientId` 不同 → **不匹配**；同名但 id 不同 → 按 name 匹配并保留本机 id；分组 id 被本机连接占用 → 重新生成且所有子分组/连接 `parentId` 跟着改。
- **预估**：1 天

### 阶段二：服务层与 IPC

#### - [x] T05 导出服务 `buildConnectionPackage`
- **改动**：新增 `src/database/services/ConnectionTransferService.ts`，实现导出：连接 + 订阅 + 遗嘱（不 join messages）、祖先分组、`pushMessage`（`addSelect`）、`pushProps*`（`getPushProp`）、证书内容（`fs.readFileSync` → base64，ENOENT 记 `missing`）、`$binary` 编码。
- **涉及文件**：`src/database/services/ConnectionTransferService.ts`（新）、[useServices.ts](../src/database/useServices.ts)、[databaseBridge.ts](../src/main/databaseBridge.ts)
- **验收标准**：导出全部连接时，条数、订阅数、分组层级与数据库一致；缺证书文件时标记 `missing` 且不抛异常；`includeSecrets: false` 时包内不含任何密码/私钥/authData。
- **预估**：1 天

#### - [x] T06 导入预演 `previewImport`（只读）
- **改动**：读本机快照（连接 id/name/host:port/clientId/parentId、订阅数、分组 id、是否正在连接由渲染侧传入），结合 T04 的 `planImport` 返回预览行；**不写库**。
- **涉及文件**：`src/database/services/ConnectionTransferService.ts`
- **验收标准**：三种模式下的动作（新增/覆盖/跳过）与匹配依据正确；本机正在连接的连接被标记为 `blocked`。
- **预估**：0.5 天

#### - [x] T07 导入写入 `importPackage`（单事务）
- **改动**：按 §5.3 / §5.4 规则写入；追加模式剥离/重生 id、去重名、可选新 clientId；覆盖模式保留本机 id、替换订阅（`updateSubscriptions`）、替换/置空遗嘱（**显式 `will: null`**）、可选清消息与主题树（`deleteTopicNodesForConnection`）；整批单事务 + 进度回调。
- **涉及文件**：`src/database/services/ConnectionTransferService.ts`、[SubscriptionService.ts](../src/database/services/SubscriptionService.ts)（复用）、[TopicNodeService.ts](../src/database/services/TopicNodeService.ts)（复用）
- **验收标准**：
  1. 追加导入后本机原有连接**逐字段不变**；
  2. 覆盖导入后目标连接字段/订阅与文件一致，历史消息默认仍在；
  3. 任意一条记录构造失败 → **全部回滚**，数据库与导入前完全一致；
  4. 订阅 id 冲突不触发整包回滚。
- **预估**：2 天

#### - [x] T08 桥接登记与 IPC 通道
- **改动**：`CALLBACK_POSITIONS` 两侧同步新增 `connectionTransferService: { importPackage: 2 }`；`SERIALIZED_METHODS` 新增 `connectionTransferService.importPackage`；`BLOCKED_METHODS` 登记新增 private 方法；`background.ts` 新增 `exportConnectionPackage`（`showSaveDialog` + `writeFile`）。
- **涉及文件**：[rendererServices.ts:22](../src/database/rendererServices.ts)、[databaseBridge.ts:40](../src/main/databaseBridge.ts)、[background.ts](../src/background.ts)
- **验收标准**：渲染进程调用带回调的 `importPackage` 能收到进度；未登记的 private 方法从渲染进程调用被拒绝；两个导入并发时串行执行不报 SQLite 锁错误。
- **预估**：0.5 天

### 阶段三：UI

#### - [x] T09 勾选树组件
- **改动**：新增 `src/components/ConnectionPackageTree.vue`：`el-tree` + `show-checkbox` + `check-strictly`，支持全选/清空/搜索过滤、节点计数、`getCheckedKeys` 暴露；被选连接的祖先分组自动补全。
- **涉及文件**：`src/components/ConnectionPackageTree.vue`（新）
- **验收标准**：勾连接自动带出祖先分组；勾分组**不**自动带出其下连接（strictly）；大数据量（500+ 节点）下搜索过滤无卡顿。
- **预估**：1 天

#### - [x] T10 导出/导入对话框
- **改动**：新增 `src/components/ConnectionTransferDialog.vue`（`mode: 'export' | 'import'`）：导出态含内容开关 + 敏感警告 + 口令输入；导入态含文件选择 → 格式识别 → 口令解密 → 预览表 → 模式切换（追加全部 / 追加所选 / 覆盖）→ 二次确认 → 进度 → 结果汇总；成功后 `globalEventBus.emit(AGENT_DATA_CHANGED, { domain: 'connections' })`，**不 `location.reload()`**。
- **涉及文件**：`src/components/ConnectionTransferDialog.vue`（新）
- **验收标准**：
  1. 明文包 / 加密包 / 现有备份数组 / 未知格式 四种输入都有明确提示；
  2. 覆盖模式必须二次确认，且正在连接的连接被禁用；
  3. 导入成功后列表自动刷新，**已建立的其它 MQTT 连接不断开**。
- **预估**：2 天

#### - [x] T11 入口接入
- **改动**：连接列表右键菜单新增「导出连接配置…」（预选该连接，菜单高度常量 +28px）；列表顶部 `+` 下拉（`handleCommand` 联合类型扩两项）；设置 > 高级区新增两个按钮；连接详情页 ⋯ 菜单新增一项。
- **涉及文件**：[ConnectionsList.vue](../src/views/connections/ConnectionsList.vue)（552 / 879 / 897 附近）、[index.vue](../src/views/connections/index.vue)、[ConnectionsDetail.vue](../src/views/connections/ConnectionsDetail.vue)（180 附近）、[settings/index.vue](../src/views/settings/index.vue)
- **验收标准**：四个入口都能打开对话框且预选状态正确；右键菜单不超出窗口边界。
- **预估**：0.5 天

#### - [x] T12 六语文案
- **改动**：`src/lang/connections.ts` 新增导出/导入相关文案（标题、模式名、开关、警告、预览表头、错误提示、结果汇总），**zh / en / ja / tr / hu / ko 六种全部补齐**（`formati18n` 缺语言会得到 `undefined`）。
- **涉及文件**：`src/lang/connections.ts`、`src/lang/settings.ts`、`src/lang/common.ts`
- **验收标准**：切换六种语言无 `undefined` / 裸 key。
- **预估**：0.5 天

### 阶段四：测试与文档

#### - [x] T13 单元测试
- **改动**：新增 `tests/unit/utils/connectionPackage.spec.ts`（编解码、二进制往返、校验错误）、`tests/unit/utils/connectionPackageCrypto.spec.ts`（加解密、错误口令、篡改）、`tests/unit/utils/connectionPackageMatch.spec.ts`（匹配优先级、去重名、id 重映射）、`tests/unit/components/connectionTransferDialog.spec.ts`（模式与预览逻辑）；必要时扩展 `tests/unit/components/importDataParsers.spec.ts` 的写法（它用 `ts.transpileModule` 直接编译 `.vue` 的 `<script>`）。
- **涉及文件**：上述 4 个新测试文件（+ 可能扩展的 `tests/unit/components/importDataParsers.spec.ts`）
- **验收标准**：新增用例在**不改实现**时应失败、加上实现后通过；`yarn test:unit` 全绿。
- **预估**：1.5 天

#### - [x] T14 文档同步
- **改动**：更新 [docs/desktop/zh/advanced/backup-and-restore.md](./desktop/zh/advanced/backup-and-restore.md) 与英文版，新增「连接配置包」章节；更新 [docs/manual-cn.md](./manual-cn.md) 「数据管理」小节；如 `manual.md` / `manual-jp.md` 提及备份也一并同步。
- **涉及文件**：`docs/desktop/zh/advanced/backup-and-restore.md`、`docs/desktop/en/advanced/backup-and-restore.md`、`docs/manual-cn.md`、`docs/manual.md`、`docs/manual-jp.md`
- **验收标准**：文档描述与实现一致（模式语义、加密方式、证书处理、冲突规则）。
- **预估**：0.5 天

#### - [ ] T15 端到端验证
- **改动**：用独立数据目录（`--user-data-dir=/tmp/mqttx-verify/userdata`）起开发版 + 本地 broker，按 §9 清单逐项实测；**不动用户现有实例与 `/Applications/MQTTX.app`**。
- **涉及文件**：无源码改动（仅验证；临时脚本放 `/tmp`，测完删除）
- **验收标准**：§9 清单全部通过并留证据。
- **预估**：1 天

**合计预估**：约 14 天（单人）。

---

## 9. 验证与回归清单

| # | 验证项 | 方法 |
|---|---|---|
| V-01 | 全部导出 | 14 连接 / 10 订阅库导出，包内条数与 DB 一致，JSON 可读 |
| V-02 | 部分导出 | 只勾 2 个连接 + 其祖先分组；包内不含其它连接 |
| V-03 | 密码导出 | 默认包含密码；关闭开关后包内无密码/私钥/authData |
| V-04 | 二进制往返 | 含 `authenticationData` / 遗嘱 `correlationData` 的连接导出再导入，DB 中为正确字符串而非 `[object Object]` |
| V-05 | 证书内嵌 | `certType='self'` 连接导出 → 换数据目录导入 → 连接成功（证书落到受管目录，路径已改写） |
| V-06 | 证书缺失 | 导出机删掉证书文件 → 包内 `missing: true` → 导入时给出明确提示，不静默失败 |
| V-07 | 发布草稿 | `pushMessage` / `pushProps*` 导出后导入仍存在（现有导出**做不到**，属回归重点） |
| V-08 | 追加·全部 | 导入后本机原有连接逐字段不变；新连接可正常连接 |
| V-09 | 追加·部分 | 只导入勾选的 2 条；其余不入库 |
| V-10 | 覆盖（按 id） | 同 id 连接配置与订阅被替换；历史消息保留；Widget 引用仍有效 |
| V-11 | 覆盖（按 name） | id 不同但同名 → 覆盖并**保留本机 id**；主题树/Widget 不悬空 |
| V-12 | 覆盖（按 host:port+clientId） | 同 host:port 不同 clientId → **不匹配**，走追加 |
| V-13 | 正在连接 | 覆盖一个已连接连接 → 被拒绝并提示；停止后可继续 |
| V-14 | 名称去重 | 追加同名连接 → 自动 ` (2)`，UI 不出现重名 |
| V-15 | 子 id 冲突 | 同一包导入两次 → 第二次不因订阅/遗嘱 id 冲突而整包回滚 |
| V-16 | 事务回滚 | 构造一条非法记录 → 整批回滚，DB 与导入前完全一致 |
| V-17 | 加密包 | 正确口令可导入；错误口令报「口令错误或文件损坏」且不落库 |
| V-18 | 格式兼容 | 现有 JSON 备份数组仍走旧流程；未知 `formatVersion` 被拒绝 |
| V-19 | 刷新不断连 | 导入成功后列表刷新，**其它已连接连接保持在线**（对比旧 `location.reload()`） |
| V-20 | 桥接安全 | 渲染进程调用未登记的 private 方法被拒绝；并发导入串行 |
| V-21 | 质量门禁 | `yarn typecheck`、`yarn lint:check`、`yarn test:unit` 全绿 |

---

## 10. 已做决策与开放问题

### 10.1 本次直接拍板的决策（无需再确认）

| 决策 | 理由 |
|---|---|
| 新增专用信封格式，不改现有备份格式 | 现有格式无法承载证书内容、二进制字段与「是否含密码」语义；且要保持旧文件可导入 |
| 密码**默认明文**导出 + 可选口令加密 | 用户明确要求「包括密码」；`safeStorage` / `ENCRYPT_KEY` 均无法跨机（✅ 已核验） |
| 加密**整个 payload**，明文只留元信息与计数 | 避免泄露连接名 / host / 订阅 topic |
| 证书**内嵌内容** + 导入时落到受管目录 | 绝对路径跨机必失效（✅ 已核验） |
| 覆盖模式匹配后**保留本机 id** | Widget 无外键、TopicNode 无级联，改 id 会悬空 |
| 默认模式 = 追加·全部 | 不静默覆盖用户数据 |
| 导入一律**先预览** | 现有导入对已存在 id 静默更新，用户无法预判 |
| 追加模式**剥离**订阅/遗嘱 id | 否则 `assertNoImportConflicts` 会整包回滚 |
| 不导出历史消息 | 现有「数据备份」已覆盖；本功能定位是「配置同步」 |
| 用 `globalEventBus` 局部刷新替代 `location.reload()` | 旧实现会断掉所有已连接连接 |
| 新增独立服务而非塞进 `ConnectionService` | 职责清晰；`ConnectionService` 已 600+ 行 |

### 10.2 开放问题（实现前建议确认，不确认则按默认值执行）

| # | 问题 | 默认值 |
|---|---|---|
| Q-01 | 是否需要**默认**开启口令加密？ | 否（默认明文 + 强警告），保留开关 |
| Q-02 | 覆盖导入是否**默认**同时清空历史消息与主题树？ | 否（默认保留），提供勾选 |
| Q-03 | 追加导入是否**默认**为导入连接生成新 Client ID？ | 是（避免同 broker 互踢），提供勾选 |
| Q-04 | 是否需要把仪表盘 / Widget / 脚本也纳入包（未来 `formatVersion: 2`）？ | 本次不做 |
| Q-05 | 是否需要「导入前自动备份本机配置」？ | 建议做（导出当前全部连接为明文包，落到临时目录），但依赖 Q-01 结论 |
| Q-06 | 证书受管目录是否需要「导出时也把受管目录里的证书视为可内嵌」？ | 是（统一按路径读取，不区分来源） |

---

## 11. 附：关键文件索引

| 文件 | 作用 |
|---|---|
| [src/components/ExportData.vue](../src/components/ExportData.vue) | 现有导出对话框（94 / 99 / 109 / 152） |
| [src/components/ImportData.vue](../src/components/ImportData.vue) | 现有导入对话框（261 / 289 / 416 / 432） |
| [src/main/streamExportData.ts](../src/main/streamExportData.ts) | 主进程流式导出（52 / 82 / 188） |
| [src/background.ts](../src/background.ts) | `streamExportData`（165）、`exportTextData`（180） |
| [src/database/services/ConnectionService.ts](../src/database/services/ConnectionService.ts) | 41 / 124 / 208 / 256 / 280 / 312 / 423 / 441 / 506 / 596 / 605 |
| [src/database/services/SubscriptionService.ts](../src/database/services/SubscriptionService.ts) | 22（先删后存） |
| [src/database/services/CollectionService.ts](../src/database/services/CollectionService.ts) | 135 `getAll`、172 `getCollectionsForExport` |
| [src/database/services/TopicNodeService.ts](../src/database/services/TopicNodeService.ts) | 242 `deleteTopicNodesForConnection` |
| [src/database/services/WillService.ts](../src/database/services/WillService.ts) | 14 `modelToEntity`、45 `entityToModel` |
| [src/utils/connectionBackup.ts](../src/utils/connectionBackup.ts) | 29 `readConnectionBackup`（复用校验） |
| [src/database/rendererServices.ts](../src/database/rendererServices.ts) | 22 `CALLBACK_POSITIONS` |
| [src/main/databaseBridge.ts](../src/main/databaseBridge.ts) | 40 / 58 / 117 |
| [src/utils/getFiles.ts](../src/utils/getFiles.ts) | 3 `getSSLFile` |
| [src/utils/mqttUtils.ts](../src/utils/mqttUtils.ts) | 14 `getClientOptions`、75 证书读取 |
| [src/utils/mqtt5Properties.ts](../src/utils/mqtt5Properties.ts) | 34 `setPublishMQTT5Properties`（只把 string 转 Buffer） |
| [src/database/models/ConnectionEntity.ts](../src/database/models/ConnectionEntity.ts) | 50 `password`、173 `pushMessage`（`select: false`） |
| [src/utils/apiKey.ts](../src/utils/apiKey.ts) | 现有加密（**不可用于跨机**，仅参考） |
| [src/utils/idGenerator.ts](../src/utils/idGenerator.ts) | 7 `ENCRYPT_KEY`（硬编码，**不可用**） |
| [src/utils/ai/agent/tools/logs.ts](../src/utils/ai/agent/tools/logs.ts) | 15 `SECRET_VALUE`、21 `redactLogLine` |
| [src/utils/ai/agent/messageParts.ts](../src/utils/ai/agent/messageParts.ts) | 87 `PRIVATE_FIELDS` |
| [src/utils/ai/agent/agentEvents.ts](../src/utils/ai/agent/agentEvents.ts) | 6 `AGENT_DATA_CHANGED`、15 emit |
| [src/utils/connectionLifecycle.ts](../src/utils/connectionLifecycle.ts) | `stopBackgroundClient`（覆盖前停连接） |
| [src/views/connections/ConnectionsList.vue](../src/views/connections/ConnectionsList.vue) | 441 `loadData`、552 右键、635 / 644 连接停止、717 复制、879 `handleCommand`、897 `mounted` |
| [src/views/connections/index.vue](../src/views/connections/index.vue) | 225 / 267 列表事件 |
| [src/views/connections/ConnectionsDetail.vue](../src/views/connections/ConnectionsDetail.vue) | 180 / 183 菜单、2436 / 2441 处理函数 |
| [src/views/settings/index.vue](../src/views/settings/index.vue) | 高级区按钮、989 / 993 |
| [src/views/connections/ConnectionInfo.vue](../src/views/connections/ConnectionInfo.vue) | 227 `validateName`（名称唯一） |
| [src/lang/connections.ts](../src/lang/connections.ts) | 323 / 739 / 811 / 819 / 843 / 859 / 875 / 914 / 962 |
| [src/main/appDataPath.ts](../src/main/appDataPath.ts) | `getUnifiedAppDataPath`（证书受管目录） |
| [docs/desktop/zh/advanced/backup-and-restore.md](./desktop/zh/advanced/backup-and-restore.md) | 现有备份规则（需同步） |

---

## 12. 落地记录

- **T01–T04（格式 / 校验 / 加密 / 匹配）**：新增 `src/utils/connectionPackage.ts`、`src/utils/connectionPackageCrypto.ts`、`src/utils/connectionPackageMatch.ts`；实现 `{"$binary": "<base64>"}` 编解码（拒绝 Node 默认 `{ type: "Buffer", data: [...] }`）、`readConnectionBackup` 之上校验、随机 salt/iv + `scrypt`（含参数范围限制）+ `AES-256-GCM`、`id → name → host:port+clientId` 匹配与唯一名/ID 重映射。
- **T05–T08（服务层与桥接）**：新增 `src/database/services/ConnectionTransferService.ts`，登记至 `src/database/useServices.ts`、`src/database/rendererServices.ts`、`src/main/databaseBridge.ts`（`CALLBACK_POSITIONS.connectionTransferService.importPackage = 2`、`SERIALIZED_METHODS`、14 个 private 方法全部经 TypeScript AST 核验登记至 `BLOCKED_METHODS`）；在 `src/background.ts` 使用 `ipcMain.handle('exportConnectionPackage')` 返回 `{ status: 'saved' | 'cancelled' | 'error', filePath?, error? }`，避免 `saved`/`exportError` 全局监听冲突并正确处理取消保存。
  - 关键修复：覆盖导入清空 `will` 时先清空 `ConnectionEntity.will` 外键再删 `WillEntity`，避免 `ON DELETE CASCADE` 级联误删连接与历史消息；同步持久化 `will.properties.userProperties`；私钥文件导入写入 `<userData>/MQTTX/certs/<connectionId>/` 并尝试 `chmod 0600`，事务失败自动回滚已写入证书文件；`normalizeIncomingPackage` 先校验再解码二进制字段。
- **T09–T12（UI / 入口 / 六语文案）**：新增 `src/components/ConnectionPackageTree.vue` 与 `src/components/ConnectionTransferDialog.vue`；接入 `ConnectionsList.vue`（顶部 `+` 下拉、行右键菜单且高度由 256 调至 288）、`ConnectionsDetail.vue`（`⋯` 菜单）、`settings/index.vue`（高级区并列新增配置导出/导入按钮并区分「含消息」文案）；在 `src/lang/connections.ts` 与 `src/lang/settings.ts` 补齐 `zh / en / ja / tr / hu / ko` 六种语言。导入成功后通过 `emitAgentDataChanged('connections')` 局部刷新列表，不调用 `location.reload()`。
- **T13–T14（测试与文档）**：新增 `tests/unit/utils/connectionPackage.spec.ts`、`tests/unit/utils/connectionPackageCrypto.spec.ts`、`tests/unit/utils/connectionPackageMatch.spec.ts`、`tests/unit/database/connectionTransferService.spec.ts`、`tests/unit/components/connectionTransferDialog.spec.ts`，并扩展 `tests/unit/database/databaseBridge.spec.ts` 覆盖 private 方法拒绝与 `importPackage` 第 2 参数进度回调；同步更新 `docs/desktop/zh/advanced/backup-and-restore.md`、`docs/desktop/en/advanced/backup-and-restore.md`、`docs/manual-cn.md`、`docs/manual.md`、`docs/manual-jp.md`。
- **验证结果**：
  - `yarn typecheck`：通过（0 errors）。
  - `yarn lint:check`：通过（0 errors，187 warnings 均为仓库既有警告）。
  - `yarn test:unit`：全量跑完 1689 通过 / 2 失败（因测试环境 mocked `app.getPath` 为只读 `/mock/path`）；修正 `connectionTransferService.spec.ts` 临时 stub `app.getPath` 指向临时目录后，复跑 `ConnectionTransferService (SQLite)` 4/4 全部通过，`yarn typecheck` 与 `yarn lint:check` 再次通过。
  - **T15 待手动验证**：本次未启动独立 `--user-data-dir` Electron GUI 实例连接本地 broker 做端到端点击验证（已按安全要求不动现有应用与 `/Applications/MQTTX.app`）。
- **后续交互优化（2026-12-23）**：
  - **口令校验简化**：去掉强度提示与 8 位最小长度限制，导出与 `encryptPackage` 仅校验非空、不含空白字符（`/\s/`）、两次输入一致；解密端保持非空即可。
  - **导入简化为智能合并**：移除「导入模式」三选一与堆叠勾选树，统一以 `mode: 'overwrite'` + `selectedIds` 调用后端；选择文件按钮文案改为「选择文件」（`pkgChooseFile`）。后端 `ImportMode` 签名保持兼容不变。
  - **已存在连接默认跳过**：`planImport` 为未勾选的匹配行保留 `targetId`/`matchReason` 并附带 `existing-connection` 警告（不占用 `claimedTargets`）；打开导入包时仅默认勾选 `add`（新连接），已存在连接默认不勾选、标为「跳过」并提示「已存在，默认跳过（勾选可覆盖）」，用户手动勾选后切换为「覆盖」并提示「已存在，将覆盖本机配置」。
  - **单连接导出简化**：从列表右键菜单或详情页 `⋯` 菜单触发「导出连接配置…」时不再展示多选勾选树，直接展示目标连接摘要卡片（名称、主机:端口、订阅数）并仅导出该单个连接，文件名默认带上该连接名（经非法字符清理），查询时传 `{ remember: false }` 避免改写 `leatestId`。
