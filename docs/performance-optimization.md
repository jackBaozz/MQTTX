# MQTTX 桌面端性能分析与优化方案

> 目标：解决“页面操作卡顿、高流量掉帧、大数据量切页/搜索慢、启动与特定页面卡死”问题，建立经代码二次核验、可逐条跟踪的优化任务清单。
> 使用方式：每完成一项任务，将对应 `- [ ]` 勾选为 `- [x]`，并在「验证结果」处记录证据（命令 + 结果）。
> `- [~]` 表示经实测评估后**决定不做**：任务前提在数据上不成立，或成本远高于收益；原因与重新评估条件记录在任务下方。
> 影响等级：🔴 高（用户可直接感知） 🟠 中（特定场景感知） 🟡 低（启动/体积类）
> 文中路径均相对仓库根目录。

---

## 1. 总体结论：为什么“卡”

本项目的卡顿**不是 Vue 2 框架本身慢**，而是四类结构性问题的叠加：

```mermaid
flowchart LR
    subgraph 渲染进程单线程
        UI[Vue UI / 消息 DOM / Monaco]
        MQTT[MQTT 编解码]
        DB[TypeORM + SQLite 事务]
        VM[vm2 脚本沙箱]
        LOG[log4js + json-bigint 日志]
        PRISM[Prism 语法高亮]
    end
    UI -.同线程竞争.- MQTT
    UI -.同线程竞争.- DB
    UI -.同线程竞争.- VM
    UI -.同线程竞争.- LOG
    UI -.同线程竞争.- PRISM
```

1. **渲染进程单线程承载了所有非 UI 工作**：[src/background.ts:277](../src/background.ts) 开启 `nodeIntegration: true`，MQTT 消息编解码、TypeORM/SQLite 读写事务、vm2 脚本执行、同步 GZIP 解压、日志序列化全部与 UI 抢同一个主线程；且主进程、主渲染进程与多窗口各自持有独立的 SQLite 连接访问同一 `MQTTX.db`。
2. **高频交互与切换路径上埋了大量隐性同步/重复工作**：搜索框每敲一个字都透传响应式对象并扫描 40 条消息 DOM；Topic 发布框每次获得焦点都重查数据库；点击切换连接或删除单条消息都会触发连接树 N+1 全查并重建所有已连接客户端的 RxJS 管道；Monaco 编辑器切换格式/禁用态会整实例销毁重建。
3. **消息渲染与特定子页面存在热点/放大器**：`MsgLeftItem` 每条 JSON 消息先挂载再二次重渲染并全子树跑 `Prism.highlightAllUnder`；日志查看页每追加一行就重设 10MB 全文；Dashboard（Schema 模式）每条消息读写 3 次 SQLite + `$forceUpdate`；`TrafficMonitor`/`TopicTree` 与主管道双写消息表。
4. **启动路径过早加载重量级模块**：`AgentPanel` 虽已拆 chunk，但因 `enableAgent` 默认为 `true` 而在启动时直接挂载，导致整个 Agent 依赖树与会话 DB 查询提前执行。

### 已经做对的事（无需重复优化）

- 消息展示窗口限制 40 条（`MAX_MESSAGES_COUNT`，[src/utils/constant.ts:11](../src/utils/constant.ts)），消息对象 `Object.freeze`。
- 消息表已有 `(connection_id, createAt, out)` 与 `(connection_id, topic)` 索引（[src/database/models/MessageEntity.ts:7-8](../src/database/models/MessageEntity.ts)），历史分页使用行值游标 `(createAt, id)`，且 [tests/unit/database/messageIndexes.spec.ts](../tests/unit/database/messageIndexes.spec.ts) 已有 `EXPLAIN QUERY PLAN` 断言（但索引列序仍有缺口，见 P-02）。
- Vuex 中 MQTT client 用 `Object.freeze` + 可替换 holder，避免深度响应式化（[src/store/modules/app.ts:145-153](../src/store/modules/app.ts)）。
- 高频消息（> 30 条/s）自动进入 buffer 模式（`MESSAGE_RATE_THRESHOLD`），入库按 1 秒批量事务（但 `processReceivedMessage` 仍逐条同步执行，且切换连接会误重置缓冲状态，见 P-03/P-04）。
- `validFormatJson`（[src/utils/validFormatJson.ts](../src/utils/validFormatJson.ts)）已实现原生 `JSON.parse`/`JSON.stringify` 快路径，仅对超长数字/特殊转义回退 `json-bigint`。
- Protobuf（[src/utils/protobuf.ts:5-18](../src/utils/protobuf.ts)）与 Avro（[src/utils/avro.ts:4-25](../src/utils/avro.ts)）均已对编译后的 Schema 做 LRU-20 缓存。
- `MessageScroll`（[src/utils/messageScroll.ts](../src/utils/messageScroll.ts)）已用 `requestAnimationFrame` + `document.hidden` 合并滚动到底部。
- i18n 字典已 `Object.freeze`（[src/lang/index.ts:39-40](../src/lang/index.ts)），避免被 Vue 递归劫持。
- Monaco 已通过 `MonacoWebpackPlugin` 裁剪语言/feature，`productionSourceMap: false`；`echarts` 已使用 `echarts/core` 按需引入；渲染端 `xlsx` 已动态 `import('xlsx')`（[src/components/ImportData.vue:184](../src/components/ImportData.vue)）；`@ai-sdk/*` 18 个 provider 已做 `lazy(() => require(...))` 延迟求值（见 `lazyProviders.spec.ts`）；MCP SDK 已仅位于主进程（[src/main/ai/mcp/MCPManager.ts](../src/main/ai/mcp/MCPManager.ts)）；`vm2` 已设为 external 未打入渲染 bundle。
- TopicTree 的 `TreeView.vue` 已移除 `el-tree` 折叠动画（[src/widgets/TreeView.vue:150-162](../src/widgets/TreeView.vue)）；Agent 流式输出已用 rAF 合并且 Markdown 渲染带 LRU-300 缓存（[src/utils/ai/agent/markdown.ts:362-399](../src/utils/ai/agent/markdown.ts)）。

---

## 2. 问题分析（按影响排序）

### 🔴 P-01 搜索框打字卡顿：每个按键触发 40 条消息重算与 DOM 扫描

- **现象**：在 Topic / 消息内容搜索框中连续输入时 UI 明显卡顿，消息内容越长越明显。
- **根因链**：
  1. [src/views/connections/ConnectionsDetail.vue:223](../src/views/connections/ConnectionsDetail.vue)、`:231` 将 `searchParams` 直接 `v-model` 绑定输入框，并通过 `:searchParams="searchParams"`（`:319`）透传给 `MessageList` 和全部消息子组件。
  2. [src/components/MessageList.vue:69](../src/components/MessageList.vue) 用 `@Watch('searchParams', { deep: true })` 监听，每敲一字遍历全部 `receivedItems` 调 `applyHighlighting()`（[src/components/MsgLeftItem.vue:238](../src/components/MsgLeftItem.vue)）：`querySelectorAll` 清理旧高亮 + `document.createTreeWalker` 全子树文本扫描（[src/utils/highlightSearch.ts:32](../src/utils/highlightSearch.ts)）。
  3. 即便删掉 `MessageList` 的 watcher，由于 `searchParams` 被直接透传，每个按键仍会使全部 40 个 `MsgLeftItem` / `MsgRightItem` 的 `highlightedTopic`、`highlightedPayload`、`highlightedPayloadPreview` 计算属性失效重算，且 [src/utils/highlightSearch.ts:67-71](../src/utils/highlightSearch.ts) 的 `escapeHtml()` 每次调用都会 `document.createElement('div')` 造真实 DOM 节点来转义。
  4. **附带现存 Bug**：[src/components/MsgLeftItem.vue:239](../src/components/MsgLeftItem.vue) 条件为 `if (this.highlight && this.searchParams.payload)`，清空搜索框时不会触发 `clearHighlights()`，导致旧的 `.search-highlight` 节点残留在 Prism 高亮 DOM 中。

### 🔴 P-02 发布框聚焦重查 + 计数聚合 + SQLite 索引缺口

- **现象**：点击发布区 Topic 输入框、切换 Topic 过滤、切换「已发布/已接收」Tab 或按内容搜索时出现明显卡顿，消息积累越多越慢。
- **根因链**：
  1. **发布框聚焦无谓重查**：[src/components/MsgPublish.vue:246](../src/components/MsgPublish.vue)、`:741` 在 Topic 输入框 `@focus` 时向上 `$emit('focus')`，触发 [src/views/connections/ConnectionsDetail.vue:353](../src/views/connections/ConnectionsDetail.vue) 的 `@focus="loadMessages"`，每次点进输入框都重查 SQLite 并刷新消息列表。
  2. **每次 `get()` 都跑单连接 O(M) 覆盖索引聚合**：[src/database/services/MessageService.ts:136-145](../src/database/services/MessageService.ts) 每次调用都执行 `SELECT COUNT(*), SUM(out) WHERE connection_id = ?`。实测 `EXPLAIN QUERY PLAN` 虽走了 `IDX_MessageEntity_connection_createAt` 覆盖索引（非全表扫描），但在单连接 10 万~50 万条消息下仍需扫描全部 M 条索引项且跑在 UI 线程；此外 [src/views/viewer/PayloadInspector.vue:159](../src/views/viewer/PayloadInspector.vue) 翻页调用 `get()` 根本不展示总数，也白跑一次聚合。
  3. **实测 `EXPLAIN QUERY PLAN` 暴露的三处索引缺口**：
     - 现有索引 `(connection_id, createAt, out)` **缺少 `id`**，导致 `get()` 与 `loadMore()` 的 `ORDER BY createAt DESC, id DESC` 每次都出现 `USE TEMP B-TREE FOR RIGHT PART OF ORDER BY`，且行值游标 `(createAt, id) < (?, ?)` 无法联合 seek；
     - 切换 `msgType = 'publish'` / `'received'`（`WHERE connection_id = ? AND out = ?`）无法按 `out` 定位，若 20 万条接收消息中只有 10 条已发布消息，需倒扫全部 20 万索引项；
     - [src/database/services/MessageService.ts:81](../src/database/services/MessageService.ts)、`:94` 的通配符前缀过滤使用 `instr(msg.topic, :topicPrefix) = 1`，导致 `(connection_id, topic)` B-tree 索引失效。
  4. **模糊搜索索引失效**：[src/database/services/MessageService.ts:158-161](../src/database/services/MessageService.ts)、`:214-217` 使用前导通配符 `LIKE '%x%'`，必须回表扫描 payload。

### 🔴 P-03 消息收发热路径的同步 CPU 开销（有流量时持续掉帧）

非缓冲模式（< 30 条/s）及部分缓冲模式下，**每条消息**都要在渲染进程主线程同步执行：

| 操作                                                                                 | 位置                                                                                                                                                 | 成本与问题                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `printMessageLog` 用 `jsonStringify` 序列化完整 payload 写 `info` 日志               | [src/views/connections/ConnectionsDetail.vue:1635-1659](../src/views/connections/ConnectionsDetail.vue)                                              | `json-bigint` 比原生 `JSON.stringify` 慢 5~20 倍，且 [logConfig.json:19](../src/plugins/logPlugin/logConfig.json) 默认 `fileOutput + consoleOutput` 双输出；512KB payload 直接卡死主线程                                                                                                            |
| `logSuccessfulPublish` 同样用 `jsonStringify` 写 `info` 日志（定时发送也会高频触发） | [src/views/connections/ConnectionsDetail.vue:2120-2129](../src/views/connections/ConnectionsDetail.vue)                                              | 同上（删除消息 `:940` 也调了 `jsonStringify`）                                                                                                                                                                                                                                                      |
| `meta` 连续多次 `JSON.parse` + `JSON.stringify`                                      | [src/views/connections/ConnectionsDetail.vue:729-753](../src/views/connections/ConnectionsDetail.vue)、`:1604-1617`                                  | 单条消息构建 `meta` 最多反复 parse + stringify **5 次**，`printMessageLog:1638` 又 parse 1 次                                                                                                                                                                                                       |
| `time.getNowDate()` 每次走 `moment().format()`                                       | [src/utils/time.ts:13](../src/utils/time.ts)（调用点 `:1519`、`:1597`、`:2094`）                                                                     | 每条消息构造一次 moment 实例格式化毫秒字符串 `YYYY-MM-DD HH:mm:ss:SSS`                                                                                                                                                                                                                              |
| `isScrollBottom()` 读 `scrollHeight` 强制 reflow                                     | [src/views/connections/ConnectionsDetail.vue:1670-1681](../src/views/connections/ConnectionsDetail.vue)、`:1715`、`:323`                             | (1) `renderMessage` 在判断 `id !== curConnectionId` **之前**调用，后台连接收消息也会触发当前页 reflow；(2) `scrollToBottom()` 把 `messageScroll.request()` 包在 `$nextTick` 里，同 tick 多消息仍重复读 DOM；(3) `:323` 绑定未节流的 `@scroll.native.passive="isScrollBottom"` 与 `MessageList` 重复 |
| `zlib.gunzipSync` / schema / function 解码管线                                       | [src/views/connections/ConnectionsDetail.vue:1504-1620](../src/views/connections/ConnectionsDetail.vue)、[src/utils/gzip.ts:5](../src/utils/gzip.ts) | 同步执行且即便进入 buffer 模式仍逐条阻塞 UI 线程                                                                                                                                                                                                                                                    |

- **放大器注意**：默认日志级别为 `info`（实际由数据库表 [src/database/models/SettingEntity.ts:50](../src/database/models/SettingEntity.ts) 与 [src/database/migration/1704941582350-logLevel.ts:23](../src/database/migration/1704941582350-logLevel.ts) 的 `DEFAULT 'info'` 决定，而非仅 `app.ts:92`），导致上述逐条 payload 日志在生产环境全部生效。

### 🔴 P-04 切换连接 / 删除单条消息触发“全树 N+1 查询 + 全客户端管道重建”

- **现象**：连接和分组较多、或存在多个已连接客户端时，点击切换连接、连接/断连、甚至删除单条消息都会明显卡顿；正在高频收消息的其他连接还会瞬间掉帧并打印突增日志。
- **根因链**：
  1. [src/views/connections/index.vue:75-86](../src/views/connections/index.vue)、`:126-149`：每次路由参数 `$route.params.id` 变化（切换连接）或收到 `@reload`（删除单条消息 `:936`、连接 `:1326`、断连 `:1290`），都会调 `refreshConnectionList(false)` → `ConnectionsList.loadData(false)` → `collectionService.getAll()` 重建整个侧边栏树。
  2. [src/database/services/CollectionService.ts:25-55](../src/database/services/CollectionService.ts)、`:144-170`：`getAll()` 对**每个分组**递归发起一次 `connectionRepository.find({ parentId })`（典型 **N+1 SQL 查询**，且拉取整行含大字段 `pushMessage`）。
  3. [src/views/connections/ConnectionsDetail.vue:693-697](../src/views/connections/ConnectionsDetail.vue)、`:950-964`、`:2339-2356`：每次 `record` 更新都会调 `setClientsMessageListener()`，遍历**所有** `activeConnection`，将每个已连接客户端的 RxJS 消息管道**全部销毁并重建**，并逐个触发 `CHANGE_ACTIVE_CONNECTION`（引发 `ConnectionsList` 全树重渲染），还会重置 `isBufferEnabled = false`，使高频连接在切页后前 1 秒退回逐条渲染与逐条写日志。

### 🔴 P-05 消息气泡 DOM 渲染与大消息成本过高

- **Prism 二次渲染与无截断高亮**：[src/components/MsgLeftItem.vue:259-282](../src/components/MsgLeftItem.vue) 在 `mounted()` 里才把 `highlight` 从 `false` 置为 `true`，导致每条 JSON/CBOR/MsgPack 消息挂载后**必然触发整组件二次重渲染**，随后 `$nextTick` 再调 `Prism.highlightAllUnder(this.$refs.msgLeftItem)` 扫描整棵组件 DOM，且对 JSON 错用了更重的 `language-js` 语法而非 `language-json`。在 `maxPayloadDisplaySize` 默认 **512KB**（[src/utils/data.ts:1](../src/utils/data.ts)）下，单条大 JSON 可冻结 UI 数百毫秒。
- **大消息折叠机制存在两处盲区**：
  1. `MsgLeftItem.vue:231` 仅读取入库时写入 `meta` 的 `isLargeData` 标记，**不按当前 `payload.length` 动态判定**——用户调小设置或历史老消息超过新阈值时仍会全量渲染；
  2. [src/components/MsgRightItem.vue](../src/components/MsgRightItem.vue)（已发送消息）**完全没有 `isLargeMsg` 折叠保护**，发送 512KB~2MB payload 会直接全量塞入 `<pre>`。
- **单条消息冗余渲染开销**：
  - [src/components/MsgLeftItem.vue:35](../src/components/MsgLeftItem.vue) 与 [src/components/MsgRightItem.vue:19](../src/components/MsgRightItem.vue) 在**无搜索词**时仍对每条消息的 Topic 调 `escapeHtml()`（造 DOM div）+ `v-html`；
  - [src/components/MsgLeftItem.vue:49](../src/components/MsgLeftItem.vue) 与 [src/components/MsgRightItem.vue:23](../src/components/MsgRightItem.vue) 无论是否 MQTT 5.0 或是否有属性，都无条件挂载 `<MqttProperties>` 子组件；
  - [src/components/MsgRightItem.vue:96-110](../src/components/MsgRightItem.vue) 的 `parsedMeta`、`functionName`、`schemaName` 对同一 `this.meta` 执行了 **3 次 `JSON.parse`**。
- **二次核验澄清（避免误改）**：
  - `MsgLeftItem.vue:316`（`animation: leftMsg 0.3s`）和 `MsgRightItem.vue:131`（`animation: rightMsg 0.3s`）对应的 `@keyframes` 已在 2021 年删除（`0eafad34`），属于**不产生实际动画的死 CSS 规则**，直接删除即可，无需编写“仅首屏播放动画”的条件逻辑。
  - `MsgLeftItem.vue:165` 的 `batchItems` 解析 `this.payload`，`parsedMeta` 解析 `this.meta`，两者并非同一字段且 Vue computed 已缓存，不存在“双重解析”；真正重复解析的是上述 `MsgRightItem.vue:105,109`。
  - `MsgLeftItem` 中的 `el-tag`、`el-tooltip`、`el-button` 均带 `v-if`，普通消息（无脚本/错误/Batch/GZIP 且非大消息）实例数为 0；仅在开启脚本或大消息折叠阈值下调后会高频出现。

### 🔴 P-06 Monaco `Editor.vue` 切换重建（含内存泄漏）与大文本编辑卡顿

- **切换格式/启停定时发送销毁重建 + Model 泄漏**：[src/components/Editor.vue:78-92](../src/components/Editor.vue) 监听 `lang` 和 `disabled` 变化时，直接调用 `this.editor.dispose()` 后 `this.initEditor()`。不仅造成每次切换 50~150ms 卡顿，还**漏掉了 `model.dispose()`**（仅在 `destroyEditor()` 里释放），造成 Monaco Model 持续内存泄漏；实际上只需 `monaco.editor.setModelLanguage(model, val)` 与 `editor.updateOptions({ readOnly: val })`（< 1ms）。
- **每键双份全文拷贝**：[src/components/Editor.vue:204-212](../src/components/Editor.vue) 每次输入调 `editor.getValue()` 拷贝全文并 emit，父组件更新 `v-model` 后 `@Watch('value')`（`:40-56`）又调一次 `editor.getValue()` 与新值做 O(N) 字符串比较；编辑数百 KB 的 JSON payload 时每键分配并比较两次完整字符串。
- **重复全局注册与未节流 resize**：每次挂载 `<Editor>` 都重复调 `defineTheme()`（`:316`）和 `registerLog()`（`:108`）；`window.addEventListener('resize', this.editorLayout)`（`:312`）未节流。

### 🔴 P-07 脚本沙箱每条消息 `new VM()`

- **现象**：启用自定义 JS 函数脚本 + 高频消息时 CPU 持续打满。
- **根因**：[src/utils/sandbox.ts:10](../src/utils/sandbox.ts) 每次执行都新建 `vm2` 的 `VM` 实例（构造全新 V8 Context + 重新解析编译脚本 + 通过 `JSON.stringify(input)` 拼源码注入大 payload）。

### 🔴 P-08 日志查看页（`views/log/index.vue`）打开与实时追加 O(N²) 假死

- **现象**：日志文件增长到数 MB（`maxLogSize` 上限 10MB）后，切到 Log 页或有消息流入时整个应用卡死。
- **根因**：[src/views/log/index.vue:71-102](../src/views/log/index.vue) 一次性 `fs.readFile` 读取整个 10MB 日志进 Vue 响应式 `logValue`；之后 `watchFileAppender`（100ms 轮询）每追加一点日志就执行 `this.logValue = this.logValue + msg`，触发 `Editor.vue` 拷贝全量字符串并调 `singleEditor.setValue(val)`，**每新增几行就让 Monaco 从第 1 行重新分词整个 10MB 文件**。

### 🔴 P-09 Viewer 模块（Dashboard / TrafficMonitor / TopicTree）热点与双写

- **Dashboard Schema 每条消息 3 次 SQLite 读写 + `$forceUpdate()`**：[src/views/viewer/dashboard/DashboardView.vue:662](../src/views/viewer/dashboard/DashboardView.vue)、`:693-696`、`:862-892` 对配置了 Protobuf/Avro Schema 的 Widget，无论是加载历史（最多 1000 条/Widget）还是实时消息，**每条消息**都执行 `scriptService.get(schemaId)` + `widgetService.get(id)` + `widgetService.update(id)`（即使状态一直为 `'valid'`）+ `this.$forceUpdate()`（再触发 `:163` 的 `@Watch('widgets', { deep: true })`）。另外 `appendChartPoint`（`:571`）在批处理循环里逐点执行 O(N) 的 `applyDurationFilter`。
- **`TrafficMonitor` 与 `TopicTree` 重复双写 `MessageEntity`**：离开连接页后 `ConnectionsDetail` 的消息管道仍在后台持续入库，但 [src/views/viewer/TrafficMonitor.vue:249-305](../src/views/viewer/TrafficMonitor.vue)（甚至未过滤 `$SYS/` 主题！）与 [src/database/services/TopicNodeService.ts:181](../src/database/services/TopicNodeService.ts)（由 `TopicTree.vue:131` 触发）在监听 `packetReceive` 时再次调用 `messageService.pushMsgsToConnection()`，导致同一条消息以不同 UUID **写入数据库两次**。
- **`TopicTree` 无守卫日志 & `TreeView` / `TreeNodeInfo` 渲染缺陷**：
  - [src/views/viewer/TopicTree.vue:100-104](../src/views/viewer/TopicTree.vue) 无 `isDebugEnabled()` 守卫，每条消息都无条件执行 `packet.payload.toString()` 拼接调试日志字符串；
  - [src/widgets/TreeView.vue:78](../src/widgets/TreeView.vue) 在每个树节点的 `<el-tag>` 中直接写入**未截断的完整 payload**（仅靠 CSS ellipsis 视觉裁剪，DOM 仍存 512KB 文本）；`:231-236` 过滤输入无防抖，且新消息到达时若存在过滤词会逐条全树过滤（`:253`）；
  - [src/widgets/TreeNodeInfo.vue:106](../src/widgets/TreeNodeInfo.vue)、`:187`、`:193` 对选中节点 payload 无大小上限地走 `jsonStringify(jsonParse(...))` + `Prism.highlightAllUnder`。

### 🟠 P-10 SQLite 未调优与批量/发布数据链路低效

- **无 PRAGMA 调优且多进程并发**：[src/database/database.config.ts:80-87](../src/database/database.config.ts) 与 [src/database/useConnection.ts:13](../src/database/useConnection.ts) 未设置任何 PRAGMA（默认 rollback journal，每次事务创建/删除 journal + fsync，无 `busy_timeout`），而主进程（`background.ts:213`）、主渲染进程（`main.ts:21`）及多窗口（`newWindow.ts`）同时打开各自连接操作 `MQTTX.db`；另 `database.config.ts:86` 的 `cache: true` 全仓从未调用 `.cache()`。
- **导出 O(N²) OFFSET 分页**：[src/database/services/MessageService.ts:382-411](../src/database/services/MessageService.ts) 的 `streamMessagesForExport` 用 `.skip(offset).take(1000)`，导出 10 万条消息需累计扫描 500 万行。
- **导入慢一个数量级**：[src/database/services/MessageService.ts:286-333](../src/database/services/MessageService.ts) 的 `importMsgsToConnection` 用 `repository.save(entities)`（TypeORM 逐行查库+单条插入），未复用 `pushMsgsToConnection` 的批量 `QueryBuilder().insert().values().updateEntity(false)`。
- **发布前同步阻塞 4~6 次历史表 SQL**：[src/views/connections/ConnectionsDetail.vue:1936-1969](../src/views/connections/ConnectionsDetail.vue) 每次发布（**含定时发送 `setInterval`**）在调用 `client.publish` 之前串行 `await` `hasMessagePayloadID` + `hasMessageHeaderID`（[src/utils/historyRecordUtils.ts:17-39](../src/utils/historyRecordUtils.ts) 各查一次 `getAll`）+ 更新/插入，手动发布回调（[src/components/MsgPublish.vue:728](../src/components/MsgPublish.vue)）又立刻全量重查一遍历史表。
- **`ConnectionService.entityToModel` 低效排序**：[src/database/services/ConnectionService.ts:99-108](../src/database/services/ConnectionService.ts) 用 `moment(new Date(a.createAt), sqliteDateFormat)` 排序，实际上 `sqliteDateFormat` 可直接按字符串字典序比较。

### 🟠 P-11 启动路径冗余与渲染端依赖体积

- **`AgentPanel` 假懒加载（启动即挂载）**：[src/views/Home.vue:10](../src/views/Home.vue)、`:29` 虽然用了动态 `import()`，但因 `v-if="enableAgent"` 且 `SettingEntity.enableAgent` 默认为 `true`（[src/database/models/SettingEntity.ts:38](../src/database/models/SettingEntity.ts)），**每次启动都会立刻下载/解析整个 `agent-panel` chunk**（含 `ai`、`zod`、被 webpack 静态打包进来的 18 个 `@ai-sdk/*` 代码、14 个工具模块、22 种 Prism 语言）并在 `AgentPanel.created()`（[src/components/agent/AgentPanel.vue:1450](../src/components/agent/AgentPanel.vue)）立刻执行会话/消息 SQLite 查询！
- **启动无谓写库与重复同步读盘**：
  - [src/views/Home.vue:68-70](../src/views/Home.vue) `created()` 无条件调 `setTheme` + `setLang`，每次启动白跑 2 次 `settingService.update()` 写库 + `@electron/remote` 同步写入；
  - [src/store/modules/app.ts:98-108](../src/store/modules/app.ts) 与 [src/App.vue:15-19](../src/App.vue) 在启动期连续十余次同步调用 `electronStore.get(...)`（每次同步 `fs.readFileSync` + `JSON.parse` 配置文件），且多处重复 `new Store()`。
- **渲染 bundle 真实瘦身空间**：
  - `lodash` 全量导入（全仓 12 处 `import _ from 'lodash'`）；
  - `moment` 未裁剪多语言 locale（~200KB+，全仓仅 5 个文件引用）；
  - 6 种语言 i18n 字典 + Element locale 启动时全量加载（[src/lang/index.ts](../src/lang/index.ts)）；
  - `babel.config.js:12-34` 静态打包了 22 种 Prism 语言；
  - `src/utils/ai/agent/tools/logs.ts:58` 同步 `fs.readFileSync` 读整个日志文件。
  - _(注：MCP SDK 仅在主进程，`vm2` 已 external，`echarts` 已模块化裁剪，渲染端 `xlsx` 已动态 import，无需重复排查)_。

### 🟠 P-12 连接列表、表单校验与杂项渲染开销

- **连接列表逐行 Popper 实例 + 事件泄漏 + 后台未读数高频重绘**：
  - [src/views/connections/ConnectionsList.vue:81](../src/views/connections/ConnectionsList.vue)（连接行）与 `:125`（分组行）每行都挂 `<el-tooltip>`，数百连接即数百 Popper 实例；
  - [src/views/connections/ConnectionsList.vue:391-407](../src/views/connections/ConnectionsList.vue) `handleDragEnd` 使用 `ipcRenderer.on('getWindowSize', ...)`，窗口内正常拖拽时从不 `removeListener`，每次拖拽永久泄漏一个监听器；
  - 后台连接高频收消息时逐条触发 `UNREAD_MESSAGE_COUNT_INCREMENT`（[src/views/connections/ConnectionsDetail.vue:1720](../src/views/connections/ConnectionsDetail.vue)），导致 `ConnectionsList` 整棵树高频重渲染；
  - 拖拽排序调 `flushCurSequenceId`（[src/utils/connections.ts:3-17](../src/utils/connections.ts)）对所有节点逐条 `findOne` + `save`（2N 次 SQL，无事务）。
- **断连触发全表校验**：[src/views/connections/ConnectionInfo.vue:187-195](../src/views/connections/ConnectionInfo.vue)、`:217` 点击断开连接也会跑 `vueForm.validate()` → `validateName()` → `connectionService.getAll()` 拉全表连接！
- **杂项**：
  - 无意义 `deep: true` watcher（对 primitive 类型虽几乎零开销，仍建议清理保持规范）：[src/components/MsgPublish.vue:580](../src/components/MsgPublish.vue)（`disabled`）、`:615`（`$route.params.id`）、[src/views/connections/ConnectionsDetail.vue:530](../src/views/connections/ConnectionsDetail.vue)（`$route.path`）、[src/views/connections/ConnectionInfo.vue:140](../src/views/connections/ConnectionInfo.vue)（`titleName`）、[src/views/viewer/index.vue:33](../src/views/viewer/index.vue)（`$route.name`）；另外 `MsgPublish.vue:557` 的 `msgRecord` 仅 6 个扁平字段，真正大 payload 耗时在 500ms 后的 `_.isEqual` + 主线程 `updatePushMessage` 写库，以及 Batch 模式下每键同步触发 `inspectBatchLines` + `prepareBatchPublish`（`:388-402`）；
  - [src/views/connections/ConnectionsDetail.vue:2518](../src/views/connections/ConnectionsDetail.vue)、`:2521` 的 `setMessageListHeight()` 绑定在 `ResizeObserver` 与 `window.resize` 未做 rAF 节流；
  - [src/views/Home.vue:88](../src/views/Home.vue) 的 `.right-topbar` 设置了 `backdrop-filter: blur(12px)` 覆盖在滚动消息区之上（而子容器 `.connections-info` 本身有不透明背景，模糊不可见却增加合成层开销，尤其关闭硬件加速时）。

---

## 3. 任务清单（可勾选跟踪）

优先级说明：

- **P0 快赢**（2~3 天，不动进程架构，预计消除 70%+ 用户直接感知的交互与消息卡顿）；
- **P1 精细化与专项修复**（约 1~1.5 周，覆盖启动速度、大消息、日志页、Viewer 双写与批量 DB）；
- **P2 进程架构级**（彻底将 DB / MQTT 移出渲染主线程）；
- **P3 可观测性**（防止性能回归）。

### P0 快赢任务

#### - [x] T01 搜索输入与高亮链路解耦 + `escapeHtml` 去 DOM 化（对应 P-01）

- **改动**：
  - [src/views/connections/ConnectionsDetail.vue](../src/views/connections/ConnectionsDetail.vue)：拆分输入框绑定的 `searchDraft` 与实际生效的 `searchParams`（仅在回车/点击搜索 `searchContent()` 或关闭清空 `handleSearchClose()` 时生成新的 `searchParams` 对象引用并传给 `MessageList`、DB 查询及 `batchUpdateMsgs`；若产品希望保留输入时实时高亮，则对 `searchDraft → searchParams` 做 300ms debounce）。**禁止**把版本号作为 `MessageList` 的 `:key`（否则会销毁重建全部 40 个子组件）。
  - [src/components/MessageList.vue:69](../src/components/MessageList.vue)：将 `@Watch('searchParams', { deep: true })` 改为**浅监听** `@Watch('searchParams')`，仅在提交/清空替换对象引用时触发一次（同时兼容现有单测 [tests/unit/components/messageListPerformance.spec.ts:94](../tests/unit/components/messageListPerformance.spec.ts)）。
  - [src/components/MsgLeftItem.vue:238-246](../src/components/MsgLeftItem.vue)：修复 `applyHighlighting()`——当 `this.highlight` 为 true 时**先无条件调用 `clearHighlights(codeElement)`**，仅在 `this.searchParams.payload` 非空时调用 `highlightInPrismCode()`，避免清空搜索后旧高亮残留。
  - [src/utils/highlightSearch.ts:67-71](../src/utils/highlightSearch.ts)：将 `escapeHtml` 改为纯字符串替换 `text.replace(/[&<>]/g, ...)`（与 `div.innerHTML` 输出完全一致，兼容 [tests/unit/utils/highlightSearch.spec.ts:14](../tests/unit/utils/highlightSearch.spec.ts)），彻底消除高频 DOM 节点创建。
- **涉及文件**：`src/views/connections/ConnectionsDetail.vue`、`src/components/MessageList.vue`、`src/components/MsgLeftItem.vue`、`src/utils/highlightSearch.ts`
- **验收标准**：
  - 40 条消息的连接中在搜索框连续输入 20 个字符，Performance 面板无 > 50ms 的 longtask；
  - 提交搜索后 Topic + payload（含 Prism 高亮 JSON）命中效果一致，清空搜索后高亮完全清除；
  - `yarn test:unit` 中 `messageListPerformance.spec.ts` 与 `highlightSearch.spec.ts` 全绿，并补 1~2 个提交/清空高亮用例。
- **预估**：0.5 天

#### - [x] T02 消息日志热路径降级与守卫（对应 P-03、P-09）

- **改动**：
  - **保留全局默认 `logLevel = 'info'`**（避免丢失连接/断连/订阅诊断日志及影响 Agent `read_logs` 工具，且仅改 `app.ts:92` 会被 `SettingEntity` 默认值覆盖），改为将**逐条消息日志**精准降级：
    - [src/views/connections/ConnectionsDetail.vue:1635-1659](../src/views/connections/ConnectionsDetail.vue)（`printMessageLog`）与 `:2120-2129`（`logSuccessfulPublish`）：改为 `$log.debug(...)` 并前置 `if (!(this.$log as Logger).isDebugEnabled()) return` 守卫；即便是 debug 模式下，payload 也只记录前 200 字符 + 总字节数（`前200字符…(N bytes)`），且 `jsonStringify` → 原生 `JSON.stringify`（删除消息 `:940` 同步截断并去 `jsonStringify`）。
    - [src/views/viewer/TopicTree.vue:100-104](../src/views/viewer/TopicTree.vue)：为 `$log.debug(...)` 增加 `isDebugEnabled()` 守卫，避免每条消息无条件执行 `packet.payload.toString()`，并截断 payload。
  - [src/plugins/logPlugin/logConfig.json](../src/plugins/logPlugin/logConfig.json) / [src/main.ts:35-38](../src/main.ts) / [src/plugins/logPlugin/index.ts](../src/plugins/logPlugin/index.ts)：生产环境从 `config.categories.default.appenders` 移除 `consoleOutput`（仅开发模式输出到 stdout）。
- **涉及文件**：`src/views/connections/ConnectionsDetail.vue`、`src/views/viewer/TopicTree.vue`、`src/plugins/logPlugin/logConfig.json`、`src/main.ts`、`src/plugins/logPlugin/index.ts`
- **验收标准**：
  - 默认 `info` 级别下，512KB payload 高频收发时无日志序列化与文件 I/O 尖峰；连接/断连/订阅等关键事件仍正常写入日志且 Agent `read_logs` 可正常排查；
  - 开启 `debug` 级别后，消息日志显示为截断摘要格式；生产构建不再向 stdout 重复写日志；
  - `yarn test:unit` 通过。
- **预估**：0.5 天

#### - [x] T03 移除发布框 `@focus="loadMessages"` 重查（对应 P-02）

- **改动**：
  - [src/views/connections/ConnectionsDetail.vue:353](../src/views/connections/ConnectionsDetail.vue)：移除 `@focus="loadMessages"`（聚焦 Topic 输入框不再触发 DB 查询与列表重置）；仅在连接切换、Topic 过滤、msgType、搜索提交或点击「新消息提示」时查询。
- **涉及文件**：`src/views/connections/ConnectionsDetail.vue`
- **验收标准**：
  - `yarn electron:serve:sql_debug` 下反复点击发布框 Topic 输入框不再产生 SQL；
  - 实时收发消息与滚动加载行为正常。
- **预估**：0.25 天

#### - [x] T04 SQLite PRAGMA 调优（WAL）与重建/退出安全修复（对应 P-10）

- **改动**：
  - [src/database/useConnection.ts:11-20](../src/database/useConnection.ts)：TypeORM `0.2.34` SQLite 驱动**没有 `afterConnect` 回调**，改为在 `createConnection(ORMConfig)` 之后、`runMigrations()` 之前显式执行会话/库级 PRAGMA（确保主进程、主渲染进程与 `newWindow` 均生效）：
    ```sql
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -8000;   -- 8MB 页缓存
    PRAGMA temp_store = MEMORY;
    ```
  - [src/database/rebuildDatabase.ts](../src/database/rebuildDatabase.ts) & [src/background.ts:154-168](../src/background.ts)：**WAL 强前置修复**——先 `await ConnectionDestroy()` 关闭连接，再同步删除 `MQTTX.db` 及伴生文件 `MQTTX.db-wal`、`MQTTX.db-shm`，完成后再 `app.relaunch(); app.exit()`（修复现异步 `fs.writeFile` 未等写完且残留 `-wal/-shm` 导致库损坏的隐患）。
  - [src/background.ts:181-196](../src/background.ts)：`beforeAppQuit()` 改为等待 `ConnectionDestroy()` 正常关闭（并在必要时执行 `PRAGMA wal_checkpoint(TRUNCATE)`）后再退出；移除 [src/database/database.config.ts:86](../src/database/database.config.ts) 未使用的 `cache: true`。
- **涉及文件**：`src/database/useConnection.ts`、`src/database/database.config.ts`、`src/database/rebuildDatabase.ts`、`src/background.ts`
- **验收标准**：
  - `PRAGMA journal_mode;` 返回 `wal`；
  - 多连接高频收消息 + 多窗口同时滚动历史/搜索无 `SQLITE_BUSY`；
  - 触发「重建数据库」后重启可干净重建无报错；旧库升级与数据备份恢复回归通过。
- **预估**：0.5~1 天

#### - [x] T05 补齐 `MessageEntity` 复合索引 + Topic 范围化 + 计数免重复聚合（对应 P-02）

- **改动**：
  - 新增 TypeORM migration（同步更新 [src/database/models/MessageEntity.ts](../src/database/models/MessageEntity.ts)）：
    - 索引 1：`IDX_MessageEntity_connection_createAt_id` 覆盖 `(connection_id, createAt, id, out)`（替代旧的 `(connection_id, createAt, out)`，彻底消除 `ORDER BY createAt DESC, id DESC` 的 `USE TEMP B-TREE`，使行值游标直接联合 seek，同时仍覆盖 `COUNT(*) + SUM(out)`）；
    - 索引 2：`IDX_MessageEntity_connection_out_createAt_id` 覆盖 `(connection_id, out, createAt, id)`（消除切换「已发布/已接收」Tab 的 O(M) 倒扫）；
    - 索引 3：`IDX_MessageEntity_connection_topic_createAt_id` 覆盖 `(connection_id, topic, createAt, id)`（替代旧 `(connection_id, topic)`，加速按 Topic 过滤并消除排序临时表）。
  - [src/database/services/MessageService.ts:81](../src/database/services/MessageService.ts)、`:94`：`handleTopicQuery` 中的 `instr(msg.topic, :topicPrefix) = 1` 改为索引友好的字典序范围条件 `(msg.topic >= :topicPrefix AND msg.topic < :topicPrefixUpper)`（利用 ASCII `'/'` 47 → `'0'` 48，精确等价且走 B-tree 索引）。
  - [src/database/services/MessageService.ts:121-146](../src/database/services/MessageService.ts)：为 `get()` 增加 `includeCounts?: boolean`（默认 `true` 保持向后兼容）；[src/views/connections/ConnectionsDetail.vue](../src/views/connections/ConnectionsDetail.vue) 仅在**首次进入连接 / 清空 / 删除消息**时请求计数，切换 Topic 过滤、Tab、搜索提交时传 `includeCounts: false` 沿用内存计数；[src/views/viewer/PayloadInspector.vue:159](../src/views/viewer/PayloadInspector.vue) 同步传 `includeCounts: false`。
- **涉及文件**：`src/database/migration/`（新增）、`src/database/models/MessageEntity.ts`、`src/database/services/MessageService.ts`、`src/views/connections/ConnectionsDetail.vue`、`src/views/viewer/PayloadInspector.vue`、`tests/unit/database/messageIndexes.spec.ts`
- **验收标准**：
  - 在 10 万+ 消息库中，`EXPLAIN QUERY PLAN` 验证 `get(all)`、`get(publish)`、`loadMore`、Topic 过滤均无 `USE TEMP B-TREE`；切换 Tab/Topic 过滤耗时 < 10ms；
  - 顶栏消息计数 badge 在收发、清空、删除单条、切换连接后均准确无误；
  - `messageIndexes.spec.ts`、`messageTopicQuery.spec.ts`、`messagePagination.spec.ts` 全部通过。
- **预估**：1 天

#### - [x] T06 消息气泡渲染热路径优化（Prism 截断 + 去二次渲染 + 去重复解析与冗余挂载）（对应 P-05）

- **改动**：
  - [src/components/MsgLeftItem.vue](../src/components/MsgLeftItem.vue)：
    - 取消 `mounted()` 中延迟设 `this.highlight = true` 引起的二次整组件重渲染，改为 `computed` 同步判定 `shouldHighlight`（仅当 `jsonHighlight !== false`、`!batch`、`!msgError`、`['JSON','CBOR','MsgPack'].includes(msgType)` 且 `payload.length <= 16 * 1024` 时开启）；
    - 使用 `Prism.highlight(this.payload, Prism.languages.json, 'json')` 直接生成高亮 HTML（避免 `Prism.highlightAllUnder` 全子树扫描及错用 `language-js`），超 16KB 走纯文本 `<pre>`；注意保持与 `searchParams.payload` 高亮兼容；
    - 删除死 CSS 规则 `animation: leftMsg 0.3s ease-in-out;`（`:316`）；
    - 无 `searchParams.topic` 时直接插值 `{{ displayedTopic }}`，不再调 `escapeHtml` + `v-html`（`:35`）；
    - `<MqttProperties>`（`:49`）加 `v-if="hasProperties"`，无 MQTT 5.0 属性时不实例化子组件。
  - [src/components/MsgRightItem.vue](../src/components/MsgRightItem.vue)：
    - 修复 `functionName` / `schemaName`（`:104-110`）重复 `JSON.parse(this.meta)`，统一复用 `this.parsedMeta`；
    - 删除死 CSS 规则 `animation: rightMsg 0.3s ease-in-out;`（`:131`）；
    - 无 `searchParams.topic` 时直出 `{{ topic }}`（`:19`）；`<MqttProperties>`（`:23`）加 `v-if="hasProperties"`。
- **涉及文件**：`src/components/MsgLeftItem.vue`、`src/components/MsgRightItem.vue`
- **验收标准**：
  - 512KB JSON 消息到达时跳过 Prism，UI 不冻结；小 JSON 样式不变且挂载仅渲染一次；
  - 40 条普通消息初次渲染组件创建数和脚本耗时明显下降（Performance 录制对比）；
  - Topic XSS 转义相关单测通过。
- **预估**：0.5~1 天

#### - [x] T07 消息接收热路径减负（毫秒级快路径时间、`meta` 单次序列化、`isScrollBottom` 修复）（对应 P-03）

- **改动**：
  - [src/utils/time.ts:13](../src/utils/time.ts)：保留 **`YYYY-MM-DD HH:mm:ss:SSS` 毫秒级精度**（不可退化为秒级，否则破坏游标排序与单测 `time.spec.ts:8`）！默认 `sqliteDateFormat` 走纯 JS `Date` 快路径——按秒缓存 `YYYY-MM-DD HH:mm:ss` 前缀，再拼接 `:SSS`（3 位补零毫秒）；自定义 `format` 才回退 `moment`。
  - [src/views/connections/ConnectionsDetail.vue:1604-1617](../src/views/connections/ConnectionsDetail.vue)：重构 `processReceivedMessage` 的 `meta` 组装——先收集到普通对象 `metaObj`，末尾仅 `JSON.stringify(metaObj)` **一次**（消除 5 次往返 parse/stringify）；向 `printMessageLog` 透传必要标记（如 `isBatch`）避免再 parse 一次。
  - [src/views/connections/ConnectionsDetail.vue:1713-1725](../src/views/connections/ConnectionsDetail.vue)：将 `if (id !== this.curConnectionId)` 提前到 `this.isScrollBottom()` **之前**，消除后台连接收消息强制当前页 reflow；将 `:323` 的未节流 `@scroll.native.passive="isScrollBottom"` 合并进 `MessageList` 的节流滚动或加 rAF 节流；`scrollToBottom()` 在同步调用阶段即标记滚动 pending，避免同 tick 多条消息重复读取 `scrollHeight`。
- **涉及文件**：`src/utils/time.ts`、`src/views/connections/ConnectionsDetail.vue`、`src/components/MessageList.vue`
- **验收标准**：
  - `tests/unit/utils/time.spec.ts` 全绿；10 万次 `getNowDate()` 耗时 < 20ms；
  - 后台连接高频收消息时，前台页面无强制 reflow（Performance 面板验证）。
- **预估**：0.5 天

#### - [x] T08 修复切换连接 & 删除单条消息触发的 N+1 重查与全管道重建（对应 P-04）

- **改动**：
  - [src/database/services/CollectionService.ts:25-55](../src/database/services/CollectionService.ts)、`:144-170`：消除 `getAll()` 的 N+1 查询——一次性查出全部连接（仅 `select` 列表展示所需字段，不查大字段 `pushMessage` 与 MQTT5 props）并按 `parentId` 在内存 `Map` 分组组装树，将 N+1 次 SQL 降为 2 次。
  - [src/views/connections/index.vue:75-86](../src/views/connections/index.vue)、`:126-149`：切换连接（`$route.params.id` 变更）时**仅调用 `loadDetail(id)`**，不再刷新整棵侧边栏连接树（仅在新增/删除/重命名/编辑连接或分组时刷新树）。
  - [src/views/connections/ConnectionsDetail.vue:936](../src/views/connections/ConnectionsDetail.vue)：删除单条消息改为**局部更新** `recordMsgs.list` 与计数（无需 `$emit('reload')` 重查整棵树和全部消息）。
  - [src/views/connections/ConnectionsDetail.vue:950-964](../src/views/connections/ConnectionsDetail.vue)、`:2339-2356`：`setClientsMessageListener()` 仅在组件 `created()`（页面重新挂载，接管既有客户端管道）时执行一次，**不在每次 `handleRecordChanged` 切换连接时反复销毁重建所有客户端的 RxJS 管道**！
- **涉及文件**：`src/database/services/CollectionService.ts`、`src/views/connections/index.vue`、`src/views/connections/ConnectionsDetail.vue`
- **验收标准**：
  - 50 个分组 + 200 个连接下切换连接，SQL 数量从 50+ 降为个位数，侧边栏不整树重绘；
  - 已连接的后台客户端在切页期间不中断、不重置 buffer 状态、不丢消息；
  - 删除单条消息瞬间响应，无全局 reload；`connectionInitialLoad.spec.ts` 与 `messageListPerformance.spec.ts` 全绿。
- **预估**：1 天

#### - [x] T09 修复 Monaco `Editor.vue` 切换重建与 Model 泄漏 + 消除每键二次 `getValue()`（对应 P-06）

- **改动**：
  - [src/components/Editor.vue:78-92](../src/components/Editor.vue)：
    - `handleLangChanged` 改为 `monaco.editor.setModelLanguage(model, val)`（含 diff 模式双 model），不再 `dispose` + `initEditor`；
    - `handleDisabledChanged` 改为 `this.editor.updateOptions({ readOnly: val })`（diff 模式更新 modifiedEditor）；
    - 如需重建时务必先调用 `destroyEditor()` 释放旧 model，杜绝内存泄漏。
  - [src/components/Editor.vue:40-56](../src/components/Editor.vue)、`:204-212`：记录最近一次由编辑器内部 emit 的字符串引用（`lastEmittedValue`），`@Watch('value')` 命中 `val === this.lastEmittedValue` 时直接短路返回，消除每键第二次 `editor.getValue()` 拷贝与 O(N) 比较。
  - [src/components/Editor.vue:107-123](../src/components/Editor.vue)、`:312-317`：主题定义与 `logLanguage` 注册做模块级一次性初始化（`initialized` 守卫）；`window.resize` 监听加 rAF/debounce 节流，并在 `beforeDestroy` 清理 `:96` 的 `setTimeout`。
- **涉及文件**：`src/components/Editor.vue`
- **验收标准**：
  - 发布框切换 Plaintext ↔ JSON 或启停定时发送时无编辑器闪白/卡顿，Chrome Memory 快照确认无残留 Monaco TextModel；
  - 粘贴 300KB JSON 在发布框连续打字流畅无明显掉帧。
- **预估**：0.5 天

---

### P1 渲染、Viewer 与数据层精细化

#### - [x] T10 启动路径减负：`AgentPanel` 延迟挂载 + 去启动写库 + 合并 `electron-store` 读取（对应 P-11）

- **改动**：
  - [src/views/Home.vue:10](../src/views/Home.vue)：参照 `Cloud` 的 `v-if="cloudVisited"` 模式，增加 `agentActivated` 标志——仅当用户首次点击「MQTTX Agent」、按下 `Cmd/Ctrl+J`（全局快捷键监听上移到 `Home.vue`）或路由进入 `/agent` 时才挂载 `<AgentPanel v-if="enableAgent && agentActivated" />`，彻底避免默认启动时加载 `agent-panel` chunk 及执行 `loadConversations()` 查库。
  - [src/views/Home.vue:68-70](../src/views/Home.vue)：启动时应用主题和语言仅更新 DOM class / `$i18n.locale`，不再调用 `actionTheme` / `actionLang` 白写 2 次 SQLite 和 `@electron/remote`。
  - [src/store/modules/app.ts:98-108](../src/store/modules/app.ts) & [src/background.ts:232-264](../src/background.ts)：将剩余 `electronStore` 设置一次性通过 `electronStore.store` 内存读取或合并到主进程 `get-shared-data` 中，避免启动时十余次同步 `fs.readFileSync` + `JSON.parse`。
- **涉及文件**：`src/views/Home.vue`、`src/components/agent/AgentPanel.vue`、`src/store/modules/app.ts`、`src/background.ts`、`src/App.vue`
- **验收标准**：
  - 应用冷启动时 Network/Coverage 确认 `agent-panel` chunk 未加载，且 SQL Debug 日志无 `AgentConversationEntity` / `SettingEntity UPDATE` 语句；
  - 点击 Agent 按钮、`Cmd/Ctrl+J` 或直接进入 `/agent` 路由功能与动画完全正常。
- **预估**：0.5~1 天

#### - [x] T11 大消息展示防御与 `MsgRightItem` 补齐（对应 P-05）

- **改动**：
  - [src/utils/data.ts:1](../src/utils/data.ts)：明确区分两个阈值语义（保留用户设置项 `maxPayloadDisplaySize` 及其对 `batchHexPreview` 的兼容）：
    - `DEFAULT_MAX_PAYLOAD_DISPLAY_SIZE` 默认值可评估从 512KB 下调至 64KB（或引入独立的消息列表内联渲染上限 `INLINE_PAYLOAD_DISPLAY_LIMIT = 64 * 1024`，保留原设置项作为上界）；
  - [src/components/MsgLeftItem.vue:230-232](../src/components/MsgLeftItem.vue)：`isLargeMsg` 改为**渲染期动态判定** `Boolean(this.parsedMeta?.isLargeData) || this.payload.length >= effectiveDisplaySize`，确保历史库中已存在的大消息同样受保护；
  - [src/components/MsgRightItem.vue](../src/components/MsgRightItem.vue)：补齐 `isLargeMsg` 折叠预览 + “查看更多”对话框路径；
  - 大消息折叠态及开启脚本时的 `el-tag` / `el-tooltip` / `el-button` 可替换为轻量原生元素 + CSS 样式，降低大批量场景的组件实例化开销。
- **涉及文件**：`src/utils/data.ts`、`src/components/MsgLeftItem.vue`、`src/components/MsgRightItem.vue`
- **验收标准**：
  - 接收或发送 2MB 消息、以及打开历史含 512KB 消息的连接均无 > 100ms longtask；
  - 设置页 `maxPayloadDisplaySize` 配置项与「查看更多」弹窗行为正常。
- **预估**：1 天

#### - [x] T12 日志查看页尾部加载 + Monaco 增量追加（对应 P-08）

- **改动**：
  - [src/views/log/index.vue:66-102](../src/views/log/index.vue) & [src/components/Editor.vue](../src/components/Editor.vue)：
    - 打开 Log 页时仅从文件尾部读取最后 256KB~512KB（用 `fs.stat` + `fs.read` 从 `Math.max(0, size - TAIL_BYTES)` 开始读，并丢弃首个不完整行），避免一次性载入 10MB 字符串进 Vue 响应式状态；
    - 为 `Editor.vue` 增加 `appendValue(chunk: string)` 方法，使用 Monaco `model.applyEdits` 在文档末尾增量插入，不再走 `v-model` 拼接 + 全量 `setValue()`；
    - 同步优化 [src/utils/ai/agent/tools/logs.ts:58](../src/utils/ai/agent/tools/logs.ts)，改为异步尾部读取，避免 Agent 查日志时同步 `readFileSync` 阻塞主线程。
- **涉及文件**：`src/views/log/index.vue`、`src/components/Editor.vue`、`src/utils/ai/agent/tools/logs.ts`
- **验收标准**：
  - 10MB 日志文件下打开 Log 页 < 100ms；在后台持续高频收消息时停留在 Log 页无卡顿、内存不暴涨。
- **预估**：0.5~1 天

#### - [x] T13 Viewer 模块性能与双写修复（对应 P-09）

- **改动**：
  - **消除重复双写 `MessageEntity`**：
    - [src/views/viewer/TrafficMonitor.vue:249-305](../src/views/viewer/TrafficMonitor.vue)：入口即过滤仅处理 `$SYS/brokers/` 指标主题；不再调用 `storeMessages` 重复写 `MessageEntity`（主管道已在后台入库，或明确去重归口）；
    - [src/database/services/TopicNodeService.ts:180-183](../src/database/services/TopicNodeService.ts) & [src/views/viewer/TopicTree.vue](../src/views/viewer/TopicTree.vue)：核查并消除 `saveTopicNodesWithMessages` 与 `ConnectionsDetail` 主管道对 `MessageEntity` 的重复写入，并将 `topicNodeRepository.save` 改为批量 upsert/事务写入。
  - **修复 Dashboard Schema 查询风暴**：
    - [src/views/viewer/dashboard/DashboardView.vue:662](../src/views/viewer/dashboard/DashboardView.vue)：对 `scriptService.get(widget.schemaId)` 做内存缓存（按 `schemaId` 缓存，Widget 变更或 Schema 变更时失效），不再每条消息查库；
    - `:693-696` & `:862-892`：`updateWidgetSchemaValidationState` 仅在 `state` 或 `error` **实际发生变化**时才写库并更新本地状态，去掉冗余 `this.$forceUpdate()`；
    - `:432` & `:571`：将 `applyDurationFilter` 从逐点循环内移到**批处理末尾每 Widget 执行一次**。
  - **修复 TopicTree UI 热点**：
    - [src/widgets/TreeView.vue:78](../src/widgets/TreeView.vue)：节点 `<el-tag>` 展示文本先 `.slice(0, 120)` 截断再进 DOM；`:231-236` `filterText` 加 250ms debounce；`:253` 合并批量更新后再过滤；
    - [src/widgets/TreeNodeInfo.vue:106](../src/widgets/TreeNodeInfo.vue)、`:187`、`:193`：改用带快路径的 `validFormatJson`，超过 16KB 跳过 `Prism.highlightAllUnder`。
- **涉及文件**：`src/views/viewer/TrafficMonitor.vue`、`src/views/viewer/TopicTree.vue`、`src/database/services/TopicNodeService.ts`、`src/views/viewer/dashboard/DashboardView.vue`、`src/widgets/TreeView.vue`、`src/widgets/TreeNodeInfo.vue`
- **验收标准**：
  - 打开 TrafficMonitor / TopicTree 时数据库不再出现双倍重复消息；
  - 带 Schema 的 Dashboard 加载 1000 条历史消息 SQL 次数从数千次降为个位数；
  - `dashboardLiveValues.spec.ts`、`topicNodeSave.spec.ts`、`topicTree.spec.ts` 全绿。
- **预估**：2 天

#### - [x] T14 批量数据链路与发布历史优化（对应 P-10）

- **改动**：
  - **导出 O(N²) → O(N)**：[src/database/services/MessageService.ts:382-411](../src/database/services/MessageService.ts) `streamMessagesForExport` 将 `.skip(offset).take(batchSize)` 改为行值游标 `(msg.createAt, msg.id) > (:lastCreateAt, :lastId)` + `ORDER BY msg.createAt ASC, msg.id ASC`。
  - **导入批量化**：[src/database/services/MessageService.ts:286-333](../src/database/services/MessageService.ts) `importMsgsToConnection` 复用 `pushMsgsToConnection` 的 chunked `QueryBuilder().insert().values().updateEntity(false)` 批量事务写入（结合 `onConflict`/先去重或按需 upsert 保留原有覆盖导入语义）。
  - **发布历史异步化**：[src/views/connections/ConnectionsDetail.vue:1936-1969](../src/views/connections/ConnectionsDetail.vue) 将 `insertHistory` 改为不阻塞 `client.publish()`（定时发送仅在首条记录一次历史，不再每 tick 查写 4 次库），`updateCreateAt` 改为直接 `repository.update(id, { createAt })` 而非 `findOne + save`；手动发布后本地增量维护 `headersHistory` / `payloadsHistory` 避免每次发布后 `loadHistoryData(true)` 二次全查。
  - **排序去 moment**：[src/database/services/ConnectionService.ts:99-108](../src/database/services/ConnectionService.ts) 改为直接字符串比较 `a.createAt < b.createAt ? -1 : 1`。
- **涉及文件**：`src/database/services/MessageService.ts`、`src/database/services/HistoryMessageHeaderService.ts`、`src/database/services/HistoryMessagePayloaderService.ts`、`src/database/services/ConnectionService.ts`、`src/views/connections/ConnectionsDetail.vue`、`src/components/MsgPublish.vue`
- **验收标准**：
  - 导出 10 万条消息耗时显著降低且呈线性增长；导入 5 万条消息耗时下降一个数量级；
  - 定时发布不再每次发包前阻塞 4 次 SQLite 查询；
  - `exportMessageCount.spec.ts`、`connectionBackup.spec.ts`、`publishHistory.spec.ts` 全绿。
- **预估**：1.5 天

#### - [x] T15 `vm2` 脚本沙箱优化（先字节码缓存，再评估独立 Worker 线程）（对应 P-07）

- **改动**：
  - **安全约束提醒**：**不可**简单复用同一个 `VM` 上下文直接重复 `vm.run(script)`——否则用户脚本顶层 `const`/`let`/`class` 第二次执行即报 `SyntaxError`，且存在 `globalThis`/原型链污染、`__mqttxError` 脏状态及破坏 `sandbox.spec.ts:17` completion value 语义的风险。
  - **阶段一（零风险快赢）**：[src/utils/sandbox.ts](../src/utils/sandbox.ts) 使用 `vm2` 的 `VMScript` 对用户脚本做 LRU 编译缓存（跳过重复解析与编译），并通过冻结/序列化数据传参避免大 payload 拼入源码二次解析。
  - **阶段二（彻底脱离 UI 线程）**：将脚本执行迁入常驻 `worker_threads`（每次或按连接维护受控沙箱，超时/异常立即 terminate 并重建 Worker），既不阻塞 UI 又保障隔离与超时强杀。
- **涉及文件**：`src/utils/sandbox.ts`（阶段二新增 worker 文件）
- **验收标准**：
  - 启用脚本 + 100 条/s 消息时主线程 CPU 显著下降；
  - [tests/unit/utils/sandbox.spec.ts](../tests/unit/utils/sandbox.spec.ts) 全部安全与语义用例通过，并补充 top-level `const` 连续执行、抛错恢复及超时中断用例。
- **预估**：1~2 天

#### - [x] T16 连接列表、表单校验与杂项渲染清理（对应 P-12）

- **改动**：
  - [src/views/connections/ConnectionsList.vue:81](../src/views/connections/ConnectionsList.vue)、`:125`：连接行与分组行去掉逐行 `el-tooltip`，改为原生 `title` 或单例虚拟触发 tooltip。
  - [src/views/connections/ConnectionsList.vue:391-407](../src/views/connections/ConnectionsList.vue)：`handleDragEnd` 的 `ipcRenderer.on('getWindowSize', ...)` 改为 `ipcRenderer.once(...)`，修复事件监听泄漏。
  - [src/utils/connections.ts:3-17](../src/utils/connections.ts)：`flushCurSequenceId` 改为仅更新 `orderId` 实际变化的节点并包进单个 SQLite 事务。
  - [src/views/connections/ConnectionsDetail.vue:1720](../src/views/connections/ConnectionsDetail.vue)：后台连接未读数累加做节流/批量提交（如每 250ms 合并一次），避免高频后台流量引发 `ConnectionsList` 整树重绘。
  - [src/views/connections/ConnectionInfo.vue:187-195](../src/views/connections/ConnectionInfo.vue)、`:217`：`disconnect()` 移除无意义的表单校验；`validateName` 改为单条 SQL `EXISTS` 查询而非 `connectionService.getAll()`。
  - 清理无意义 `deep: true` watcher（`MsgPublish.vue:580,615`、`ConnectionsDetail.vue:530`、`ConnectionInfo.vue:140`、`views/viewer/index.vue:33`）；`MsgPublish.vue` 的 Batch 校验在大文本下可做轻量防抖；`ConnectionsDetail.vue:2518,2521` 的 `setMessageListHeight` 加 rAF 节流；移除 [src/views/Home.vue:88](../src/views/Home.vue) 被不透明子元素遮挡的冗余 `backdrop-filter: blur(12px)`（保留非连接页若需要可精准作用域化）。
- **涉及文件**：`src/views/connections/ConnectionsList.vue`、`src/utils/connections.ts`、`src/views/connections/ConnectionInfo.vue`、`src/views/connections/ConnectionsDetail.vue`、`src/components/MsgPublish.vue`、`src/views/viewer/index.vue`、`src/views/Home.vue`
- **验收标准**：
  - 500 个连接时列表初次渲染与滚动帧率改善，多次拖拽无 `getWindowSize` 监听累积；
  - 点击断开连接不再查全表连接；`yarn typecheck` + `yarn test:unit` 通过。
- **预估**：1 天

#### - [x] T17 依赖瘦身与 Bundle 基线报告（对应 P-11）

- **改动**：
  - 全仓 12 处 `import _ from 'lodash'` 改为按需具名导入（`import debounce from 'lodash/debounce'` 等）。
  - [vue.config.js](../vue.config.js)：通过 `webpack.IgnorePlugin(/^\.\/locale$/, /moment$/)` 裁剪未使用的 moment 多语言包（节省 ~200KB+）；后续可评估将仅存的 5 处 `moment` 引用完全替换为原生 Date / `dayjs`。
  - 利用 Vue CLI 内置的 `vue-cli-service build --report`（或按需接入 `webpack-bundle-analyzer`）生成 chunk 体积基线报告。
  - **注意**：**不要引入 `hard-source-webpack-plugin`**（已停更多年，与 Node ≥ 18、`--openssl-legacy-provider`、`MonacoWebpackPlugin` 兼容性极差，且 `@vue/cli-service` v4 已内置 `cache-loader` 缓存）。
- **涉及文件**：12 处引用 `lodash` 的文件、`vue.config.js`
- **验收标准**：
  - 渲染 bundle 中 `lodash` 与 `moment` 体积显著下降（前后 report 对比）；
  - `yarn typecheck`、`yarn test:unit`、`yarn build` 通过。
- **预估**：0.5 天

#### - [~] T18 消息全文搜索 FTS5（可选，需权衡写放大与库体积）（对应 P-02）

- **改动与关键技术约束**：
  - 为 `MessageEntity` 建立 **外部内容 FTS5 虚拟表**（`content='MessageEntity', content_rowid='rowid'`），**必须显式指定 `tokenize='trigram'`**（默认 `unicode61` 分词器不支持子串匹配 `emp`→`temperature` 且完全不支持中文子串检索，会破坏现 `LIKE '%x%'` 语义；项目锁定的 `sqlite3@5.1.6` 内置 SQLite 3.41.2 支持 `trigram`）。
  - **四项必须处理好的边界**：
    1. 搜索词长度 `< 3` 字符时 `trigram` 无法走索引，须自动回退 `LIKE`；
    2. `MATCH` 查询字符串必须转义双引号并用双引号包裹（`"` → `""`），防止搜索 JSON 字符（`{ } : " - *`）或 `AND/OR/NOT` 抛 FTS5 语法错误；
    3. `MessageEntity` 主键为 `varchar`（非 `INTEGER PRIMARY KEY`），若未来执行 `VACUUM` 会重排隐式 `rowid` 导致外部内容映射失效，需在 `VACUUM` 后重建 FTS 索引；
    4. **写放大与膨胀权衡**：`trigram` 索引约为正文的 2~3 倍磁盘体积且增加入库触发器 CPU，建议**优先完成 T04/T05 与 T19（DB 移出主线程）**，若 10 万+ 消息搜索仍无法接受再落地本项（并可限制单条索引长度如前 8KB）。
- **涉及文件**：`src/database/migration/`（新增）、`src/database/services/MessageService.ts`、`src/database/models/MessageEntity.ts`
- **验收标准**：
  - 10 万+ 消息库中 payload 搜索（含英文子串、中文、JSON 特殊符号、1~2 字符短词）结果与现实现一致且耗时 < 100ms；
  - 对比启用 FTS5 前后的 1000 条/s 批量入库耗时与 `.db` 体积增量。
- **预估**：2~3 天
- **评估结论（2026-12-22，实测后决定不做 FTS5）**：
  - 在真实数据库（2,578 条消息、payload 共 0.53 MB）上，`LIKE '%x%'` 全表扫描耗时 **1 ms**；按实测 0.39 µs/行推算，10 万条约 39 ms，**到 50 万条才会产生可感知的停顿（约 190 ms）**，而那时 trigram 索引要多占约 250 MB 磁盘并给每次入库增加触发器开销。
  - T19 完成后搜索已在主进程执行，**不再阻塞 UI 线程**，39 ms 与 1 ms 对用户只是结果出现的早晚，不是卡顿。
  - **实际修复的是搜索的正确性问题**：搜索词直接拼进 `LIKE`，未转义通配符——搜 `100%` 会错误匹配 `100x`，搜 `a_b` 会错误匹配 `axb`。已改为 `ESCAPE '\'` + 字面转义，并补了集成测试。
  - **重新评估条件**：单连接消息量接近 50 万、且用户反馈搜索结果出现慢。届时仍需先验证本文档列出的四项边界（trigram 分词、`<3` 字符回退、`MATCH` 转义、`VACUUM` 后 rowid 重排）。

---

### P2 进程架构级（彻底解除主线程阻塞）

#### - [x] T19 DB（TypeORM + SQLite）移入 Electron `utilityProcess`（最大单项架构红利）

- **改动**：Electron 39 支持 `utilityProcess`。将 TypeORM + SQLite 整体迁入单一 `utilityProcess`，主进程、主窗口及所有 `newWindow` 统一通过 `MessagePort` 异步批量读写（同时彻底消除多进程并发抢 `MQTTX.db` 文件锁的问题）。
- **涉及文件**：`src/background.ts`、`src/database/`（Service 层代理改为 IPC/MessagePort 通道）、`src/main/`（新增 db utilityProcess 入口）
- **收益**：所有批量入库事务、迁移、历史翻页、大表搜索、导出导入完全不再阻塞 UI 线程。
- **验收标准**：10 万+ 消息库中高频收消息 + 滚动历史/搜索期间 UI 稳定 60fps；导入/导出、Agent 持久化、多窗口与崩溃自动重启恢复全部回归通过。
- **预估**：1~2 周（含回归）

#### - [~] T20 MQTT client 移出渲染进程（可选，依赖 T19）

- **改动**：将 MQTT 连接生命周期与消息解码管线（含 GZIP/Protobuf/Avro/Batch）迁出渲染进程，不再绑定 `ConnectionsDetail.vue` 组件实例（彻底消除当前页面卸载保留 pipeline 的脆弱设计，见 [src/views/connections/ConnectionsDetail.vue:2534-2535](../src/views/connections/ConnectionsDetail.vue)），多窗口/切页天然共享连接状态与消息流。
- **验收标准**：切页/多窗口/Viewer 切换时连接不断、消息不丢、无重复入库；编解码 CPU 与 UI 渲染完全解耦。
- **预估**：1~2 周（依赖 T19 的进程与 IPC 基建）
- **评估结论（2026-12-22，实测后决定不做）**：
  - 用 mqtt-packet 实测包解析成本为 **3.1 µs/条**：100 条/s 时占主线程 **0.03%**，1,000 条/s 时 **0.3%**。可选的同步 gunzip 解压为 5 µs/条（1,000 条/s 时 0.5%）。
  - 结论：「MQTT 编解码挤占渲染线程」这一前提在数据上不成立。真正的瓶颈在渲染（见 V2），不在协议处理。
  - 而迁移成本极高：MQTT client 被渲染进程里 **10 个文件**直接持有，与 UI 深度耦合（`ConnectionsDetail` 的收发管线、Agent 的 `connectionBridge` 实时 client、Vuex 中的 client 引用），需要重新设计跨进程事件流。
  - **不到 1% 的 CPU 收益换一次高耦合重构，是负收益**，不做。
  - **补充测量（2026-12-22，评估 T10 阶段二时）**——三种进程化路径全部否定：
    | 路径 | 实测 | 结论 |
    |---|---|---|
    | 只搬 client，`message` 事件逐条 IPC 转发给渲染进程 | 跨进程 **38 µs/条**（小消息）~ 55 µs/条（16KB），含 drain 等待 | 比进程内解析（3.1 µs）**慢 12 倍** |
    | 整条收发管线搬主进程，按批转发 | 40 条/批时 18 µs/条；**非缓冲模式逐条时 687 µs/批** | 用户最常处于的低流量场景下**慢约 200 倍**，除非同时把非缓冲模式也改为 rAF 合并 |
    | 把 `MqttClient` 对象直接暴露给渲染进程 | 含 `EventEmitter`/`TLSSocket`/`Buffer` 流，**不可结构化克隆** | 物理上不存在 |
  - 另有一个独立于性能的时序回归风险：现在 `renderMessage` 在收到消息的同一 tick 读 `isScrollBottom()` 决定是否自动滚动；经主进程转发后该判断晚一拍，用户已开始上滚时窗口仍可能自动滚到底。
  - **进程化真正的价值不在 CPU，而在连接生命周期与窗口解耦**（去掉 `bindMessagePipeline` 那套保活逻辑、多窗口共享连接）。若要为此做，应作为独立架构议题、配合「非缓冲模式 rAF 合并」与「滚动判断前移到主进程」一并设计，而不是作为性能优化推进。

#### - [~] T21 AI Agent 执行引擎隔离至主进程/独立进程（可选，依赖 T19/T20 或工具 RPC 桥）

- **改动**：在 T10 解决冷启动问题后，如需进一步将 `@ai-sdk/* + ai + zod` 彻底移出渲染端打包并降低渲染进程内存，可将其迁入主进程/独立 Agent 进程。
- **关键架构依赖**：当前 `src/utils/ai/agent/tools/` 下 14 个工具直接依赖渲染进程的 `connectionBridge`（实时 MQTT client 与订阅列表）、`$router`、`$store` 及本地 DB Service，因此须在 T19/T20 就绪后或抽象出双向工具 RPC 桥接层后再实施。
- **涉及文件**：`src/utils/ai/`、`src/components/agent/`、`src/main/`、`vue.config.js`
- **验收标准**：渲染 bundle 体积与打开 Agent 后的渲染进程内存显著下降；Agent 全部工具调用与流式响应回归通过。
- **预估**：1~2 周
- **评估结论（2026-12-22）**：依赖 T20，随其一并不做。若将来需要降低渲染进程内存，可单独评估，但须先抽象出工具 RPC 桥（14 个 Agent 工具直接依赖 `connectionBridge`、`$router`、`$store`）。

#### - [~] T22 消息列表虚拟滚动（可选，仅在扩大展示窗口时引入，依赖 T19）

- **改动**：当前展示窗口固定为 40 条，在完成 T01/T06/T11 后已足够流畅；仅当产品计划将展示上下文从 40 条扩大至 200+ 条时，才引入 `vue-virtual-scroller` + 动态高度缓存（配合 T19 避免 DB 查询成为瓶颈）。
- **验收标准**：200+ 条上下文时滚动帧率稳定；`loadMore` 双向游标分页、滚动锚定与搜索高亮不回退。
- **预估**：3~5 天
- **评估结论（2026-12-22）**：**不做**。本文档自身的前提是「仅在计划把展示窗口从 40 条扩大到 200+ 条时才引入」。当前没有这个产品需求，40 条窗口配合 V1-T06（气泡渲染优化）与 V2-T03（`contain` 绘制隔离）已经足够流畅。在没有需求的情况下引入虚拟滚动只会增加复杂度并带来 `loadMore` 双向分页与滚动锚定的回归风险。

---

### P3 可观测性（防回归）

#### - [x] T23 渲染层 `longtask` 监控上报

- **改动**：渲染层挂 `PerformanceObserver({ entryTypes: ['longtask'] })`，> 50ms 长任务按路由/操作标签采样记录到日志，用于量化每个阶段优化前后的改善并支持生产自诊断。
- **涉及文件**：`src/main.ts`、新增 `src/utils/perfMonitor.ts`
- **验收标准**：可输出 P0 修复前后的 longtask 次数与 P95 耗时对比报告。
- **预估**：0.5 天

#### - [x] T24 扩展 SQL 索引单测与开发模式性能工具

- **改动**：
  - 扩展已有的 [tests/unit/database/messageIndexes.spec.ts](../tests/unit/database/messageIndexes.spec.ts)，为 T05/T18 新增的索引与查询（含 `msgType = 'publish'`、Topic 前缀通配符、行值游标、导出游标）补充 `EXPLAIN QUERY PLAN` 断言（显式断言无 `SCAN TABLE` 与无 `USE TEMP B-TREE`）；
  - dev 模式提供轻量 FPS + 内存 overlay 开关，辅助日常回归验证。
- **涉及文件**：`tests/unit/database/messageIndexes.spec.ts`、`src/utils/perfMonitor.ts`
- **验收标准**：`yarn test:unit` 自动守卫核心 SQL 执行计划不回归；开发模式下可实时观察 FPS。
- **预估**：0.5 天

---

## 4. 建议执行顺序

```mermaid
gantt
    title 优化路线（按收益/成本排序）
    dateFormat YYYY-MM-DD
    section P0 快赢
    T01 搜索解耦与escapeHtml   :t01, 2026-12-22, 1d
    T02 消息日志热路径降级     :t02, 2026-12-22, 1d
    T03 去 focus 重查          :t03, 2026-12-22, 1d
    T04 WAL及重建退出修复      :t04, after t03, 1d
    T05 索引补齐与免重复计数   :t05, after t04, 1d
    T06 消息气泡渲染优化       :t06, after t01, 1d
    T07 接收热路径减负         :t07, after t02, 1d
    T08 切页N+1与管道重建修复  :t08, after t05, 1d
    T09 Monaco编辑器修复       :t09, after t06, 1d
    section P1 精细化
    T10 启动减负(Agent延迟挂载) :t10, after t08, 1d
    T11~T14 大消息/日志/Viewer/批量DB :p1a, after t10, 5d
    T15~T17 沙箱/列表/依赖瘦身  :p1b, after p1a, 3d
    section P2 架构
    T19 DB 移入 utilityProcess :t19, after p1b, 10d
    T20~T22 MQTT/Agent隔离/虚拟滚动 :p2, after t19, 14d
    section P3 可观测
    T23~T24 longtask与计划断言 :p3, after t09, 1d
```

**如果只做四件事（最小投入最大体感）**：

1. **T01（搜索解耦）**——消除“搜东西打字卡死”；
2. **T02（日志降级 + 守卫）**——消除“有大消息/流量时持续掉帧”；
3. **T04 + T05（WAL + 索引补齐 + 免重复聚合）**——消除“切 Tab / 过滤 / 翻历史顿一下”；
4. **T08 + T09（切页 N+1/管道重建 + Monaco 重建修复）**——消除“切换连接与编辑格式卡顿”。

之后落地 **T10（启动减负）**、**T12/T13（日志页与 Viewer 双写修复）**，长期再由 **T19（DB 进程分离）** 带来架构级质变。

---

## 5. 统一验证方法

| 验证项     | 命令 / 方法                                                                                                           |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| 类型检查   | `yarn typecheck`                                                                                                      |
| Lint       | `yarn lint:check`                                                                                                     |
| 单元测试   | `yarn test:unit`                                                                                                      |
| 构建冒烟   | `yarn build`（配合 `--report` 观察 chunk 体积）                                                                       |
| SQL 行为   | `yarn electron:serve:sql_debug` + `messageIndexes.spec.ts` 断言 `EXPLAIN QUERY PLAN`                                  |
| 交互帧率   | DevTools Performance 录制：搜索输入 / 高频收消息 / 切换连接 / 滚动历史 / 打开日志页五个场景，对比 longtask 数量与 FPS |
| 内存与泄漏 | DevTools Memory 堆快照：反复切换 Editor 格式/禁用态、拖拽连接树，确认无 TextModel 与 IPC 监听泄漏                     |
| 数据兼容   | 用旧版本产生的 `MQTTX.db` 启动新版本，验证 WAL 切换、索引迁移、消息分页、重建数据库及备份导入导出全部正常             |

---

## 6. 风险与回归注意事项

1. **游标排序依赖 `createAt` 毫秒格式**（T07）：`sqliteDateFormat` 为 `YYYY-MM-DD HH:mm:ss:SSS`，不可降级为秒级，快路径必须与库中既有数据字典序 100% 一致，否则历史分页错乱。
2. **日志降级策略**（T02）：勿盲目把全局默认日志级别改为 `warn`（会丢失连接生命周期日志并影响 Agent `read_logs` 工具）；仅将逐条消息日志移至 `debug` 并做好截断。
3. **WAL 与数据库重建/退出**（T04）：开启 WAL 后会生成 `.db-wal` / `.db-shm` 伴生文件。**必须同步修复** `rebuildDatabase.ts`（关闭连接并删除 `-wal/-shm`）及 `beforeAppQuit`（等待 `ConnectionDestroy()`），否则触发“重建数据库”或强退可能导致库损坏。
4. **`vm2` 沙箱隔离边界**（T15）：不得在共享 `VM` 上下文中直接重复执行用户脚本（会引发顶层 `const`/`let` 重声明报错与跨消息状态污染），并须持续通过 `sandbox.spec.ts` 全部安全测试。
5. **`maxPayloadDisplaySize` 与历史大消息**（T11）：普通消息入库不会截断 payload，仅拒绝态 batch 预览会截断；调整默认阈值后须在渲染层动态判定（含 `MsgRightItem`），才能覆盖库中既有大消息。
6. **Viewer 去双写兼容性**（T13）：移除 `TrafficMonitor` / `TopicTree` 重复写 `MessageEntity` 前，需确认“未打开连接页但后台已连接”的场景下，主管道确实已将对应消息持久化（`ConnectionsDetail.vue:2534` 保证主管道跨页存活，但多窗口场景需一并核验）。
7. **FTS5 `trigram` 语义与维护成本**（T18）：必须用 `trigram` + `<3` 字符回退 `LIKE` + `MATCH` 转义 + 外部内容表，并防范 `VACUUM` 重排隐式 `rowid` 及高频入库写放大。
8. **DB / MQTT / Agent 进程分离顺序**（T19~T21）：所有 Service 调用变异步 IPC，须先完成 T19（DB 进程化）再推进 T20（MQTT 进程化）与 T21（Agent 隔离），并系统性回归导入导出、多窗口与断连重连。
