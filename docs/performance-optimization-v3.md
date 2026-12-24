# MQTTX 桌面端性能优化方案 V3（8GB/16GB 内存与 Apple Silicon M1 / macOS x86 专项）

> 前置基础：本方案建立在 [performance-optimization.md](./performance-optimization.md)（V1）与 [performance-optimization-v2.md](./performance-optimization-v2.md)（V2，`56404a2b`）之上，聚焦解决以下三类设备上的剩余短板：
> 1. **8GB / 16GB 内存设备**（尤其是 CPU/GPU 共享统一内存、容易触发 SSD Swap 的 **8GB M1 Mac**）；
> 2. **Apple Silicon M1 (`arm64`)** 的后台唤醒与续航；
> 3. **macOS x86 (Intel Mac)** 的弱单核响应、核显/散热压力与冷启动耗时。
>
> 同时顺手修复审计过程中发现的两个真实缺陷（`TrafficMonitor` 重复写库、`Home.vue` 首次 `Cmd/Ctrl+J` 快捷键失效）。
> 验证结果在文末「验证记录」中更新。

---

## 1. 现状诊断

- **V1/V2 已解决**：主线程热点、SQLite WAL + 8MB 页缓存 + 复合索引、`db:call` IPC 迁入主进程、软件 GPU 检测与低开销视觉模式、窗口隐藏停绘 `ConnectionsDetail`、原生 `arm64`/`x64` 分架构打包与 Rosetta 2 警告。
- **V3 聚焦的剩余问题**：
  1. **渲染进程仍打包并加载整套 TypeORM / TypeDI / 15 个 Service + Entity**：每开一个窗口都在 V8 堆里多占一份 ORM 运行时与启动解析成本；
  2. **大备份导入/导出内存放大 3–5 倍**：JSON 导入先在渲染进程全文解析进 Vue 响应式对象再跨 IPC 克隆；YAML/XML 导出仍将全量消息缓存在内存数组；
  3. **长跑视图无上限内存增长与 O(N) 拷贝**：日志页同时保留无上限响应式字符串并在每次追加时触发 Monaco `getValue()` 全文拷贝；`TopicTree` 无节点数与 payload 长度上限；`PayloadInspector` 翻页无限累积且全量响应式；`ConnectionsDetail` 的 `shareReplay(1)` 持续持有最后一条大消息；
  4. **后台唤醒与重复写库**：`DashboardView`、`TrafficMonitor`、`TopicTree`、`Log` 在窗口隐藏时仍持续轮询/更新 DOM 与图表；`TrafficMonitor` 仍调用已废弃的 `storeMessages()` 导致 `$SYS/brokers/` 双写；
  5. **冷启动与关机收尾**：已从路由移除的 Cloud 运行时仍在启动阶段无条件实例化；数据库关闭前未执行 `PRAGMA optimize`；
  6. **交互 Bug**：`Home.vue` 的 `onGlobalAgentKeydown` 条件写反（`!this.agentActivated`），导致未激活过 Agent 时 `Cmd/Ctrl+J` 无法首次唤起。

---

## 2. 本轮已落地任务清单

- [x] **V3-T01（P0）彻底从渲染进程剥离 TypeORM / TypeDI / 15 个 Service 与 Entity**
  - 新增 [src/database/useRendererServices.ts](../src/database/useRendererServices.ts)，仅使用 `import type` 引入 15 个 Service 类型并导出 `createServiceProxy` 懒单例。
  - [src/database/useServices.ts](../src/database/useServices.ts) 保留主进程与单元测试路径，渲染分支改为委托 `useRendererServices`。
  - [vue.config.js](../vue.config.js) 在非 `test` 渲染进程构建中通过 `NormalModuleReplacementPlugin` 将 `database/useServices` 替换为 `useRendererServices.ts`（不改动 `chainWebpackMainProcess`）。
  - 保留 `src/main.ts` 的 `import 'reflect-metadata'`（`vue-property-decorator` 依赖 `Reflect.getMetadata('design:type', ...)` 推断 Prop 类型）。
  - 单测：[tests/unit/database/useRendererServices.spec.ts](../tests/unit/database/useRendererServices.spec.ts)。

- [x] **V3-T02（P0）消除 JSON 导入的响应式与跨 IPC 内存放大**
  - [src/database/services/ConnectionService.ts](../src/database/services/ConnectionService.ts) 新增 `importJsonFile(filePath, getImportAllProgress)`，由主进程直接读取并解析 JSON 文件后复用 `import()`。
  - [src/database/rendererServices.ts](../src/database/rendererServices.ts) 与 [src/main/databaseBridge.ts](../src/main/databaseBridge.ts) 为 `connectionService.importJsonFile` 注册位置 `1` 的进度回调并纳入 `SERIALIZED_METHODS` 事务串行队列。
  - [src/components/ImportData.vue](../src/components/ImportData.vue) 对校验后的 `fileContent` 数组做浅层 `Object.freeze` 跳过 Vue 2 递归响应式劫持；选文件阶段仍需在渲染进程读取并 `JSON.parse` 一次做前端校验，但导入前先释放渲染进程副本并仅传文件路径给主进程，消除跨 IPC 双份克隆与响应式放大（峰值从 3–5x 降至顺序 ~1x）；仅允许通过校验（存在 `fileName`）的路径触发 `importJsonFile`，并在失败/异常时复位 `progressVisible`。
  - 单测：[tests/unit/database/connectionBackup.spec.ts](../tests/unit/database/connectionBackup.spec.ts)、[tests/unit/database/databaseBridge.spec.ts](../tests/unit/database/databaseBridge.spec.ts)、[tests/unit/components/ImportData.spec.ts](../tests/unit/components/ImportData.spec.ts)。

- [x] **V3-T03（P0）YAML / XML 导出改为真流式分批落盘**
  - [src/main/streamExportData.ts](../src/main/streamExportData.ts) 重写 `exportYAML` 与 `exportXML`，按连接与 `streamMessagesForExport` 批次直接写入文件描述符并更新进度，移除全量聚合方法 `streamMessages()`；空连接分别输出 `messages: []` 与 `<messages>EMPTY_ARRAY</messages>` 保持格式兼容。
  - 单测：[tests/unit/database/connectionBackup.spec.ts](../tests/unit/database/connectionBackup.spec.ts)（覆盖空连接、1005 条跨批次、多行 payload 往返解析）。

- [x] **V3-T04（P1）修复日志页内存无限增长、追加全文拷贝与后台轮询**
  - [src/components/Editor.vue](../src/components/Editor.vue) 新增 `isAppending` 标记抑制 `appendValue` 期间单/双编辑器（diff）的 `onDidChangeModelContent` 全文 `getValue()` 与事件回传；支持传入 `maxLength` 自动按整行裁剪头部多余内容。
  - [src/views/log/index.vue](../src/views/log/index.vue) 将 `v-model="logValue"` 改为 `:value="logValue"`，`appendLine` 不再拼接响应式 `this.logValue`，改为直接 `appendValue(msg, Logs.TAIL_BYTES)`；并在 `document.hidden` 时暂停文件监控、恢复可见时等待 `loadData()` Promise 完成后再重启监控并滚动到底部（避免读/追加竞态）。
  - [src/utils/logger.ts](../src/utils/logger.ts) 将 `fs.watchFile` 的轮询间隔从 `100ms` 放宽至 `500ms`，减少 macOS 空闲 Wakeup。
  - 单测：[tests/unit/components/editorOptions.spec.ts](../tests/unit/components/editorOptions.spec.ts)、[tests/unit/utils/logger.spec.ts](../tests/unit/utils/logger.spec.ts)。

- [x] **V3-T05（P1）约束 `TopicTree`、`PayloadInspector`、`ConnectionsDetail` 内存上限**
  - [src/utils/topicTree.ts](../src/utils/topicTree.ts) 导出 `MAX_TOPIC_TREE_PAYLOAD_LENGTH = 64 * 1024` 与 `MAX_TOPIC_TREE_NODES = 10000`，使用非响应式 `WeakMap` 维护每棵连接树的节点计数，遇到剩余层级超出节点预算时整条新分支直接截断（避免创建无消息的半截节点，并保留已有路径更新），同时截断超大 payload 文本；`updateSubTopicCounts` 同步刷新计数缓存。
  - [src/widgets/TreeView.vue](../src/widgets/TreeView.vue) 新增 `syncManyChildren(parentIds)` 批量同步并最多触发一次过滤；[src/views/viewer/TopicTree.vue](../src/views/viewer/TopicTree.vue) 在 `document.hidden` 时按父节点 ID 集合累积待同步项（超过 50 个或新增 host 节点时再退化为整树刷新），避免小变更恢复可见时整树重建并丢失搜索状态。
  - [src/views/viewer/PayloadInspector.vue](../src/views/viewer/PayloadInspector.vue) 对加载结果与列表使用 `Object.freeze`，并限制最大驻留消息数 `MAX_LOADED_MESSAGES = 2000`。
  - [src/views/connections/ConnectionsDetail.vue](../src/views/connections/ConnectionsDetail.vue) 将 `messageSubject$` 的 `shareReplay(1)` 替换为 `share()`，不再常驻持有最后一条大消息引用。
  - 单测：[tests/unit/utils/topicTree.spec.ts](../tests/unit/utils/topicTree.spec.ts)。

- [x] **V3-T06（P1）后台隐藏停绘 `DashboardView` 与 `TrafficMonitor`，修复 `$SYS/brokers/` 双写**
  - [src/views/viewer/dashboard/DashboardView.vue](../src/views/viewer/dashboard/DashboardView.vue) 在 `document.hidden` 时仅对匹配当前 widget 且落入时间窗的报文置 `reloadOnVisible`，跳过无关报文与实时解析/图表更新，恢复可见时重载历史数据（注：隐藏期间被 `ignoreQoS0Message` 丢弃的 QoS 0 报文不回补，与 `ConnectionsDetail` 一致）。
  - [src/widgets/TrafficStatistics.vue](../src/widgets/TrafficStatistics.vue) 新增 `appendPoints(points)` 直接批量追加有序数据点并裁剪至最近 100 条；[src/views/viewer/TrafficMonitor.vue](../src/views/viewer/TrafficMonitor.vue) 删除重复写入数据库的 `storeMessages()`（持久化统一由 `ConnectionsDetail` 负责）；窗口隐藏时仅缓存最近 100 条指标并在恢复可见后通过 `appendPoints` 顺序回放（避免 `$nextTick` 覆盖重复画最后一条），且 `resetTrafficStats()` 同步清空缓存。
  - 单测：[tests/unit/components/dashboardLiveValues.spec.ts](../tests/unit/components/dashboardLiveValues.spec.ts)、[tests/unit/components/trafficMonitor.spec.ts](../tests/unit/components/trafficMonitor.spec.ts)。

- [x] **V3-T07（P2）Cloud 运行时按需惰性初始化与 SQLite 关闭前优化**
  - [src/main/cloud/index.ts](../src/main/cloud/index.ts) 将 `createCloudRuntime(...)` 延迟到首次通过来源校验的 `cloud:invoke` IPC 调用时执行，避免启动阶段无条件创建凭据库/设备身份/认证/扩展对象。
  - [src/database/useConnection.ts](../src/database/useConnection.ts) 在 `ConnectionDestroy()` 关闭连接前执行 `PRAGMA optimize`（独立 `try/catch` 兜底）。

- [x] **V3-T08（Bugfix）修复 `Home.vue` 首次 `Cmd/Ctrl+J` 无法唤起 AgentPanel**
  - [src/views/Home.vue](../src/views/Home.vue) 将 `if (!this.enableAgent || !this.agentActivated) return` 修正为 `if (!this.enableAgent || this.agentActivated) return`，并改为直接 `$router.push(agentRouteLocation())`，解决异步 `AgentPanel` chunk 尚未挂载导致 `$nextTick` 内 `$refs.agent` 为空的问题。
  - 单测：[tests/unit/components/homeAgentShortcut.spec.ts](../tests/unit/components/homeAgentShortcut.spec.ts)。

---

## 3. 明确延后的高成本架构项（下一阶段候选）

以下改动涉及跨进程协议重构或较大产品策略决策，本轮保持克制未强行引入：

1. **DB 与大导入/导出迁入独立 Electron `utilityProcess`**：彻底隔离 TypeORM 实体反序列化、Excel 同步生成和证书文件读写，使主进程事件循环在单核较弱的 Intel x86 上完全无阻塞。
2. **JS 脚本沙箱迁入可复用 `worker_threads`**：当前 `vm2` 已缓存 `VMScript`，但每条消息仍重建 `VM` 上下文；高消息频率下可进一步降低 Intel x86 GC 压力。
3. **清理残留 `@electron/remote` 同步 IPC**：如 `app.ts` 写 `settingData`、`Home.vue` 读 `nativeTheme` 等约 15 处，改为异步 `ipcRenderer.invoke` / 事件广播。
4. **数据库自动保留策略与空间回收**：增加按连接最大条数或保留天数的可选清理策略，配合定期 `PRAGMA incremental_vacuum` 防止 `MQTTX.db` 长期膨胀。
5. **非 JSON 格式导入（YAML/XML/CSV/Excel）迁入主进程与 `AgentPanel` 关闭卸载策略**。
6. **CI 双架构打包产物原生二进制校验**：在发版流水线中对打包后的 `sqlite3` `.node` 执行 `lipo -info` / `file`，与 `@napi-rs/keyring` 一样防交叉架构混包。

---

## 4. 验证记录

- `yarn typecheck`：通过（0 errors）。
- `yarn test:unit`：通过（**1731 passing**，较基线 1715 新增 16 条 V3 及审查修复单测）。
- `yarn test:build`：通过（**6 passing**，覆盖 `darwin-x64` / `darwin-arm64` / Windows / Linux 交叉打包校验）。
- `yarn lint:check`：通过（Prettier 全部通过，ESLint **0 errors** / 存量 warnings）。
- 生产渲染包校验（`vue-cli-service build` 后检查 `dist/js/*.js`）：`grep -rnE "typeorm|typedi" dist/js/*.js` **无匹配（`RENDERER_CLEAN`）**，确认 TypeORM 与 TypeDI 已从渲染进程产物完全剔除；校验完成后已清理 `dist/`。
