# MQTTX 节点监控设计（Node Monitor）

> 目标：在 MQTTX 桌面端左侧栏新增一级入口 **「节点监控」**，同时支持**上游生产模式**（采集本机指标或拉取远端 Exporter 指标，往指定 MQTT Broker 的 Topic 周期发布）与**下游消费模式**（订阅 MQTT Topic，自动发现多节点并实时渲染类 Node Exporter / Grafana 监控看板）。
> 平台范围：**仅支持图形化 macOS 与 Windows（Windows 10 / 11 / Windows Server 2016+）**；受 Electron 39 运行时限制，不支持 Windows Server 2008 R2 / 2012 R2，本次不考虑图形化 Linux。
> 文中路径与行号均基于当前 `v1.14.1-plus` 分支核验，相对仓库根目录；标 ✅ 的是本次实读/实测验证过的事实。
> 使用方式：每完成一项任务，把 `- [ ]` 勾成 `- [x]`，并在「12. 落地记录」处写验证证据。

---

## 1. 背景与目标

### 1.1 用户诉求

1. 在左侧栏新增一个类似 **Node Exporter 监控** 的独立按钮入口。
2. **生产者模式**：能够采集运行环境（macOS / Windows）的系统指标（CPU、内存、磁盘、网络、运行时长等），通过指定的 MQTT 连接周期发送到指定 Topic。
3. **消费者模式**：在同一个软件界面内订阅指定 MQTT Broker 与 Topic（支持通配符多节点发现），实时展示各节点监控看板。
4. 先围绕**图形化 macOS 与 Windows** 落地；受框架限制，Windows Server 2008 R2 / 2012 R2 不再支持，图形化 Linux 暂不考虑。

### 1.2 平台与范围界定

| 纳入（本次） | 不纳入（本次） |
|---|---|
| 左侧栏新增「节点监控」入口（`/monitor`），复用已有图标 `icon-server` | Windows Server 2008 R2 / 2012 R2 兼容及独立 Go Agent 程序 |
| macOS 与 Windows（Win10 / Win11 / Server 2016+）本机直采（零新增 C++ native 模块） | 图形化 Linux 桌面端本机采集与打包适配 |
| 可选的远端 Prometheus Exporter（`windows_exporter` / `node_exporter`）HTTP 拉取转发 MQTT | 完整 PromQL 查询引擎 / Prometheus 时序库对接 |
| 消费端多节点自动发现、LWT + 心跳离线检测、ECharts 实时看板 | 历史指标多天 SQLite 持久化（一期仅内存环形缓冲） |
| 采集任务配置持久化（`electron-store`）、复用已保存 MQTT 连接 | 桌面系统告警弹窗通知、Windows 服务/指定进程存活监控（二期） |
| 主进程常驻后台运行（切换左侧菜单不中断采集或订阅） | 污染原有 `MessageEntity` 历史消息表 |

### 1.3 总体架构

```mermaid
flowchart LR
    subgraph 生产者["上游生产模式 (MonitorProducer)"]
      L["本机直采<br/>(macOS / Win10+)"] --> M["MonitorManager<br/>(主进程常驻)"]
      P["远端 Exporter 拉取<br/>(HTTP /metrics)"] --> M
    end
    subgraph Broker["指定 MQTT Broker"]
      T1["{prefix}/{nodeId}/status<br/>QoS 1 / Retained / LWT"]
      T2["{prefix}/{nodeId}/metrics<br/>QoS 0 / JSON"]
    end
    subgraph 消费者["下游消费模式 (MonitorDashboard)"]
      C["MQTT 订阅<br/>(通配符 +/metrics, +/status)"] --> R["MonitorRingBuffer<br/>(主进程内存缓存)"]
      R --> U["Vue + ECharts 5<br/>节点列表与监控看板"]
    end
    M --> T1
    M --> T2
    T1 --> C
    T2 --> C
```

核心架构决策：

1. **统一 MQTT JSON 协议**：无论指标来自本机直采还是远端 Prometheus Exporter 拉取转发，都归一化为同一份 `schemaVersion: 1` 的 JSON Payload，消费端完全解耦。
2. **主进程常驻托管生命周期**：采集定时器、Prometheus HTTP 拉取、独立 MQTT 客户端和节点内存缓存全部放在 Electron 主进程 `src/main/monitor/`，切换路由或重绘页面不会中断采集/订阅，也不会阻塞渲染线程。
3. **不污染原有连接与消息表**：复用 `ConnectionEntity` 中保存的 Broker 参数，但**派生独立 `clientId`** 建立监控专用连接（避免踢下线主聊天窗口）；监控指标只入内存环形缓冲，不写入 `MessageEntity`。
4. **零新增 native 依赖**：本机采集仅使用 Node.js 内置 `os` 模块与 `child_process.execFile` 调用系统原生命令（macOS `vm_stat` / `df` / `netstat`，Windows PowerShell `Get-CimInstance`），避免破坏现有的跨平台 `electron-builder` 打包链路。

---

## 2. 现状分析（已核验）

| 位置 | 已核验事实 |
|---|---|
| [Leftbar.vue:41](../src/components/Leftbar.vue) | `menuItems` 数组定义顶部菜单（当前含 `Connections`、`ConnectionDetails(create)`、`/viewer`、`/log`）；`isActive()`（61 行）控制高亮 |
| [iconfont.css:16](../src/assets/font/iconfont.css) | 已有 `.icon-server` 图标，可直接复用，无需重新生成字体 |
| [routes.ts](../src/router/routes.ts) | `Home` 的 `children` 下挂载各一级页面路由，支持懒加载 |
| [Home.vue:154](../src/views/Home.vue) | 约定一级页面根元素使用 `.rightbar` 类（配合 `border-left: 1px solid var(--color-border-rightbar)`） |
| [ConnectionSelect.vue](../src/components/ConnectionSelect.vue) | 现成可复用的已保存连接下拉选择器（支持显示连接状态与回传 `connectionId`） |
| [mqttUtils.ts:2](../src/utils/mqttUtils.ts) | **关键约束**：顶部直接 `import Store from '@/store'`；`getClientOptions()`（14 行）依赖 Vuex `Store.getters.autoResub`。**Electron 主进程严禁直接导入 `mqttUtils.ts`**，必须抽取无 Store 依赖的 MQTT options 构建函数 |
| [background.ts:47](../src/background.ts) | 主进程已直接使用 `electron-store`；IPC 注册入口为 `handleIpcMessages()`（170 行），退出清理入口为 `beforeAppQuit()`（328 行） |
| [MCPStore.ts](../src/main/ai/mcp/MCPStore.ts) | 现成的主进程 `electron-store` 分层存储封装范式 |
| [chartTheme.ts](../src/utils/chartTheme.ts) | 提供 `getChartThemeColors()`（读 `body` CSS 变量同步 light/dark/night）、`attachChartResize()`、`withoutAnimationWhenLowGraphics()` |
| [LineChartExtent.vue](../src/components/charts/LineChartExtent.vue) / [Gauge.vue](../src/components/charts/Gauge.vue) / [NumberCard.vue](../src/components/charts/NumberCard.vue) / [TrafficStatistics.vue](../src/widgets/TrafficStatistics.vue) | 仓库已内置 `echarts@5.4.3` 按需引入模式与 KPI/折线/仪表盘组件，可直接参考或复用 |
| [locale.d.ts:10](../src/types/locale.d.ts) / [i18n.ts:29](../src/utils/i18n.ts) / [lang/index.ts:13](../src/lang/index.ts) | **新增 i18n 模块 `src/lang/monitor.ts` 必须同时登记这 3 处**，且每个 key 必须补齐 `zh / en / ja / tr / hu / ko` 六种语言（`frozenLocales.spec.ts` 会校验字典冻结与切换） |
| [package.json:150](../package.json) | `electron@39.2.7`、`node >= 18`（Windows 最低要求 Win10 / Server 2016，NT 10.0） |

---

## 3. MQTT Topic 与指标协议设计（v1）

### 3.1 Topic 约定

默认前缀为 `mqttx/monitor`（生产者与消费者均允许自定义，需校验非法字符、去除首尾 `/`）：

| Topic | QoS / Retain | 方向 / 用途 |
|---|---|---|
| `{prefix}/{nodeId}/status` | QoS 1, **Retained = true** | 节点在线状态；连接建立发 `online`，通过 **LWT 遗嘱**在异常断线时由 Broker 代发 `offline`，正常停止时主动发 `offline` |
| `{prefix}/{nodeId}/metrics` | QoS 0, Retained = false | 周期上报实时系统指标 JSON |

消费端默认同时订阅：
- `{prefix}/+/metrics`
- `{prefix}/+/status`

> 当用户自定义多级通配符（例如 `factory/+/monitor/+/metrics`）时，Topic 解析函数按最后两段（`/{nodeId}/metrics` 或 `/{nodeId}/status`）提取 `nodeId`，若不匹配则安全忽略。

### 3.2 Payload 结构（JSON）

#### 指标消息 `MonitorMetricsPayload`

```json
{
  "schemaVersion": 1,
  "ts": 1735114500000,
  "nodeId": "macbook-dev-01",
  "hostname": "MacBook-Pro.local",
  "platform": "darwin",
  "osVersion": "macOS 15.2 (24C101)",
  "arch": "arm64",
  "source": "local",
  "intervalSec": 5,
  "uptimeSec": 86420,
  "cpu": {
    "usagePercent": 24.5,
    "cores": 10
  },
  "memory": {
    "totalBytes": 34359738368,
    "usedBytes": 14800000000,
    "availableBytes": 19559738368,
    "usagePercent": 43.1
  },
  "disks": [
    {
      "mount": "/",
      "fsType": "apfs",
      "totalBytes": 494384795648,
      "usedBytes": 212345678901,
      "freeBytes": 282039116747,
      "usagePercent": 43.0
    }
  ],
  "network": [
    {
      "name": "en0",
      "ip": "192.168.1.25",
      "rxBytesPerSec": 125400,
      "txBytesPerSec": 48200,
      "rxTotalBytes": 9876543210,
      "txTotalBytes": 1234567890
    }
  ]
}
```

#### 状态消息 `MonitorStatusPayload`

```json
{
  "schemaVersion": 1,
  "ts": 1735114500000,
  "nodeId": "macbook-dev-01",
  "status": "online",
  "source": "local"
}
```

### 3.3 校验与在线状态机

- **校验规则**：所有收到/待发 Payload 经 `validateMetricsPayload()` / `validateStatusPayload()` 严格校验（`schemaVersion === 1`、`nodeId` 非空字符串、`ts` 为有限数值、百分比限幅 `[0, 100]`、字节数非负）；不符合协议的噪声消息静默丢弃并计入 `ignoredCount`，绝不抛未捕获异常。
- **在线状态判定**：

```mermaid
stateDiagram-v2
    [*] --> Online: 收到 status=online 或合法 metrics
    Online --> Online: 收到新 metrics (刷新 lastSeen)
    Online --> Offline: 收到 status=offline (主动停止或 LWT)
    Online --> Stale: now - lastSeen > max(intervalSec * 3, 30) 秒
    Stale --> Online: 再次收到 metrics 或 status=online
    Offline --> Online: 再次收到 metrics 或 status=online
```

- **MQTT 客户端派生规则**：根据所选 `ConnectionEntity` ID 读取连接参数，构建无 Store 依赖的 `IClientOptions`：
  - `clientId` 派生为 `mqttx_mon_pub_${shortId}` 或 `mqttx_mon_sub_${shortId}`（避免与主连接页互踢）。
  - `clean: true`、保留 TLS/证书/用户名密码/MQTT 5/WebSocket 路径配置。
  - 生产者挂载 LWT 遗嘱（`topic: {prefix}/{nodeId}/status`, `payload: offline JSON`, `qos: 1`, `retain: true`）。

---

## 4. 生产者模式设计（指标采集与上报）

### 4.1 采集源 A：本机直采（macOS & Windows，默认）

零新增 C++ native 模块，使用 `os` 模块与 `child_process.execFile`（**禁止**拼接 shell 字符串）采集：

| 指标 | macOS (`darwin`) | Windows (`win32`, Win10+/Server 2016+) |
|---|---|---|
| 主机信息 / Uptime | `os.hostname()`, `os.release()`, `os.arch()`, `os.uptime()` | 同左；系统展示名通过 `os.version()`（Node 22 原生可用）或 PowerShell `Win32_OperatingSystem.Caption` 缓存一次 |
| CPU 使用率 & 核数 | `os.cpus()` 相邻两次采样 `times` 差值计算 `(1 - deltaIdle / deltaTotal) * 100` | 同左（跨平台统一且毫秒级、无子进程开销） |
| 内存总量 / 已用 / 可用 | `os.totalmem()` + `vm_stat` 解析 Active/Wired/Compressed/Free 页数（`pageSize` 从首行读取）计算可用与已用 | `os.totalmem()` 与 `os.freemem()`（零子进程开销，精确对应物理内存） |
| 磁盘分区 | `df -kP`（过滤 `/dev/`、`apfs` 等真实卷，排除 `devfs`/`map` 等虚拟挂载点） | `powershell.exe -NoProfile -NonInteractive -Command` 执行固定只读脚本查询 `Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3"` 输出 JSON（含 `DeviceID`/`Size`/`FreeSpace`） |
| 网络接口与速率 | `netstat -ibn` 读取各非回环 `Link#` 接口累计 `Ibytes`/`Obytes`，结合 `os.networkInterfaces()` 补齐 IPv4 | 同一轮 PowerShell 固定脚本查询 `Get-NetAdapterStatistics`（或回退 `Win32_PerfRawData_Tcpip_NetworkInterface`）输出 JSON，结合 `os.networkInterfaces()` 补齐 IPv4 |

关键细节：

1. **Windows 单次合并查询**：磁盘与网卡通过**一次** `powershell.exe` 调用输出 JSON 对象，减少进程冷启动开销；设置超时（默认 4s）与 `windowsHide: true`（避免弹黑框）。
2. **区域设置与编码保护**：PowerShell 输出强制 `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()` 并输出 JSON，避免中文系统 GBK 乱码或欧洲区域逗号小数点解析错误。
3. **差值计算与防跳变**：
   - CPU 与网卡速率采用 `current - previous` 计算。
   - **首次采样**返回 `rxBytesPerSec = 0`、`txBytesPerSec = 0`（CPU 首次采样可返回 `null` 或 `0` 并标记 `warmingUp`，不输出虚假 100%）。
   - 若计数器回绕/网卡重启导致 `current < previous`，丢弃本次差值置 `0` 并重置基线。
4. **可勾选采集项**：允许用户在任务配置中单独开关 `cpu` / `memory` / `disks` / `network`。

### 4.2 采集源 B：远端 Prometheus Exporter 拉取转发（可选）

为方便兼容现有已部署 `windows_exporter` 或 `node_exporter` 的机器，生产者任务支持选择采集源类型为 **`prometheus`**：

- 通过 Node 内置 `http` / `https` 发起 `GET {scrapeUrl}`（默认超时 5s、响应体上限 8 MB，仅允许 `http:` / `https:` 协议）。
- 纯函数解析 Prometheus 文本格式（跳过 `#` 注释、解析 `metric{label="value"} number`、处理转义引号与科学计数法），自动识别并归一化：

| 标准字段 | `windows_exporter` 指标映射 | `node_exporter` 指标映射 |
|---|---|---|
| `cpu.usagePercent` | `windows_cpu_time_total{mode="idle"}` 差值 | `node_cpu_seconds_total{mode="idle"}` 差值 |
| `memory.totalBytes` / `availableBytes` | `windows_cs_physical_memory_bytes` / `windows_os_physical_memory_free_bytes` | `node_memory_MemTotal_bytes` / `node_memory_MemAvailable_bytes` |
| `disks[]` | `windows_logical_disk_size_bytes` / `windows_logical_disk_free_bytes`（排除 `_Total`、`HarddiskVolume*`） | `node_filesystem_size_bytes` / `node_filesystem_avail_bytes`（过滤 `tmpfs`/`overlay`/`squashfs` 等虚拟 FS） |
| `network[]` | `windows_net_bytes_received_total` / `windows_net_bytes_sent_total` 差值 | `node_network_receive_bytes_total` / `node_network_transmit_bytes_total` 差值（排除 `lo`） |
| `uptimeSec` | `time() - windows_system_system_up_time` | `time() - node_boot_time_seconds` |

- 表单提供 **「测试拉取」** 按钮：不连接 MQTT，仅执行一次采集并展示解析后的标准 JSON 预览及耗时。

### 4.3 生产者任务管理

- 支持创建多个任务（例如「本机 macOS 指标」、「测试机 Windows Exporter 转发」），每条任务独立配置：
  - 任务名、是否启用、采集源（`local` / `prometheus`）、目标 URL（仅 `prometheus`）
  - 节点 ID `nodeId`（默认清洗后的主机名，仅允许 `[a-zA-Z0-9._-]`）
  - 目标 MQTT 连接（下拉引用 `ConnectionEntity.id`）、Topic 前缀（默认 `mqttx/monitor`）
  - 采集间隔（默认 `5s`，范围 `2s ~ 300s`）、采集项开关（CPU / 内存 / 磁盘 / 网络）
- **防重入采样锁**：若上一轮采样尚未结束，跳过本轮触发并记录警告，避免任务堆积导致进程爆炸。
- **运行态展示**：状态徽标（运行中 / 连接中 / 已停止 / 错误）、已发布条数、最后上报时间、最近错误摘要、最近一条 JSON Payload 预览抽屉。

---

## 5. 消费者模式设计（监控看板）

### 5.1 订阅与自动发现

- 顶部工具栏：选择 MQTT 连接（复用 `ConnectionSelect.vue`）、输入 Topic 前缀（默认 `mqttx/monitor`，订阅 `{prefix}/+/metrics` 与 `{prefix}/+/status`）、开始/停止监控按钮、时间窗口（`5m` / `15m` / `1h`）、告警阈值设置（CPU/内存/磁盘 默认警告 75%、危险 90%）、清空离线节点按钮。
- 收到合法节点消息后自动加入节点列表，按状态（在线 > 失联 > 离线）与 `nodeId` 排序。

### 5.2 主进程内存环形缓存（`MonitorRingBuffer`）

- 按 `nodeId` 在主进程维护固定容量历史序列（默认上限 `720` 点，5s 间隔可保存 1 小时）。
- 仅存储图表所需轻量摘要点（`ts`、`cpuPercent`、`memPercent`、`memUsedBytes`、`rxBytesPerSec`、`txBytesPerSec`、`maxDiskPercent`），以及最近一份完整快照（含全量 `disks[]` 与 `network[]`）。
- 窗口隐藏（`document.hidden` 或未停留在 `/monitor` 路由）时停止高频 IPC 推送；重新进入页面或回到前台时通过 `monitor:getState` + `monitor:getNodeHistory` 一次性同步最新快照与序列。

### 5.3 页面布局

```text
+-----------------------------------------------------------------------+
| 节点监控                                          [监控看板] [指标上报] |
+-----------------------------------------------------------------------+
| 连接: [broker ▼]  前缀: [mqttx/monitor]  [开始监控]  窗口:[15m▼] [清空] |
+------------------+----------------------------------------------------+
| 节点列表 (240px)  | 节点详情: WIN-PROD-01  ● 在线  (来源: local)        |
|                  | Windows Server 2022 · x64 · 运行 12天 4小时         |
| ● macbook-dev-01 | +--------+ +--------+ +--------+ +---------------+ |
|   CPU 24% MEM 43%| | CPU    | | 内存   | | 磁盘最高| | 网络 Rx / Tx  | |
|                  | | 24.5%  | | 43.1%  | | 60.0%  | | 122KB/s 47KB/s| |
| ● WIN-PROD-01    | +--------+ +--------+ +--------+ +---------------+ |
|   CPU 12% MEM 58%| [ ECharts: CPU & 内存使用率趋势 (%) ]               |
|                  | [ ECharts: 网络接收 / 发送速率趋势 (B/s) ]           |
| ○ old-node-02    | [ 磁盘分区表: 挂载点 | 文件系统 | 总/已用/可用 | 进度条 ]|
|   已离线          | [ 网络接口表: 网卡 | IP | Rx/s | Tx/s | 累计流量 ]   |
+------------------+----------------------------------------------------+
```

- 样式复用仓库主题变量（light / dark / night）及 `.rightbar` 规范。
- 图表使用 ECharts 5 + [chartTheme.ts](../src/utils/chartTheme.ts) 的 `getChartThemeColors()`、`attachChartResize()`、`withoutAnimationWhenLowGraphics()`，确保切主题与精简视觉效果模式（低配/无 GPU）下同步生效。

---

## 6. 主进程服务、存储与 IPC 设计

### 6.1 模块与目录划分

| 文件 | 职责 |
|---|---|
| `src/utils/monitorProtocol.ts` | 协议类型定义、`buildTopics()`、`parseMonitorTopic()`、`validateMetricsPayload()`、`validateStatusPayload()`、`computeNodeStatus()`、`sanitizeNodeId()`（纯函数，可单测） |
| `src/utils/monitorMqttOptions.ts` | 无 `@/store` 依赖的 MQTT `IClientOptions` 与 URL 构建器（供主进程安全调用，支持派生监控专用 `clientId` 与 LWT） |
| `src/utils/prometheusParser.ts` | Prometheus 文本格式解析、`windows_exporter` / `node_exporter` 指标映射为 `MonitorMetricsPayload`（纯函数，可单测） |
| `src/main/monitor/MonitorStore.ts` | 基于 `electron-store` 的配置持久化（消费端设置、生产任务列表、告警阈值），**只存 `connectionId` 引用，不复制 Broker 密码** |
| `src/main/monitor/MonitorRingBuffer.ts` | 每节点定长历史环形缓存 + 最新快照管理（纯逻辑，可单测） |
| `src/main/monitor/collectors/localCollector.ts` | macOS / Windows 本机采集器（封装 `os` + `execFile`，含 CPU/网卡差值基线与平台解析函数导出供单测） |
| `src/main/monitor/collectors/prometheusCollector.ts` | 远端 HTTP/HTTPS `/metrics` 拉取器（超时、体积上限、差值基线） |
| `src/main/monitor/MonitorManager.ts` | 主进程总控单例：生产者任务调度、消费者订阅、独立 MQTT 客户端生命周期、IPC 节流广播、退出优雅清理 |
| `src/main/monitor/registerMonitorIpc.ts` | 注册 `monitor:*` IPC `ipcMain.handle` 通道，并在 `background.ts` 接入 |
| `src/views/monitor/index.vue` | `/monitor` 容器页（标题栏 + 「监控看板 / 指标上报」Tab） |
| `src/views/monitor/MonitorDashboard.vue` | 消费端主界面（连接/前缀控制栏、节点列表、KPI 卡、趋势图、磁盘表、网卡表） |
| `src/views/monitor/MonitorProducer.vue` | 生产端任务管理列表与启停/预览操作 |
| `src/views/monitor/ProducerTaskDialog.vue` | 生产任务新建/编辑弹窗（含「测试拉取」与实时 JSON 预览） |
| `src/views/monitor/MonitorTrendChart.vue` | 基于 ECharts 5 + `chartTheme.ts` 的通用双线趋势图组件（百分比 / 速率格式化） |
| `src/lang/monitor.ts` | 6 语言文案（`zh / en / ja / tr / hu / ko`） |

### 6.2 `electron-store` 持久化 Schema

键前缀固定为 `monitor`，避免与其他配置冲突：

```ts
interface MonitorConfigSchema {
  consumer: {
    connectionId: string
    topicPrefix: string      // 默认 'mqttx/monitor'
    windowMinutes: 5 | 15 | 60
    thresholds: {
      cpuWarn: number        // 默认 75
      cpuDanger: number      // 默认 90
      memWarn: number        // 默认 75
      memDanger: number      // 默认 90
      diskWarn: number       // 默认 75
      diskDanger: number     // 默认 90
    }
  }
  producers: ProducerTaskConfig[]
}

interface ProducerTaskConfig {
  id: string
  name: string
  source: 'local' | 'prometheus'
  connectionId: string
  topicPrefix: string
  nodeId: string
  intervalSec: number        // 2 ~ 300，默认 5
  scrapeUrl?: string         // 仅 source === 'prometheus'
  metrics: {
    cpu: boolean
    memory: boolean
    disks: boolean
    network: boolean
  }
}
```

> 说明：MQTT 密码、证书路径等凭据统一通过 `useServices().connectionService.get(connectionId, { remember: false })` 在主进程现取，不在 `electron-store` 中重复保存明文凭据；同时 `{ remember: false }` 确保监控启动不会覆盖 `leatestId`。

### 6.3 IPC 通道契约

| 通道 | 方向 | 说明 |
|---|---|---|
| `monitor:getState` | renderer → main (`invoke`) | 返回配置、所有生产者运行态、消费者状态与各节点最新快照摘要 |
| `monitor:saveProducerTask` | renderer → main (`invoke`) | 校验并新增/更新任务配置（若任务正在运行，提示或自动重启该任务） |
| `monitor:deleteProducerTask` | renderer → main (`invoke`) | 先停止并发布 `offline`，再删除任务配置 |
| `monitor:startProducer` / `monitor:stopProducer` | renderer → main (`invoke`) | 启停指定生产任务 |
| `monitor:testCollector` | renderer → main (`invoke`) | 执行一次只读采样（`local` 或 `prometheus`），返回标准 JSON 与耗时，不发 MQTT |
| `monitor:startConsumer` / `monitor:stopConsumer` | renderer → main (`invoke`) | 启停消费端订阅 |
| `monitor:saveConsumerConfig` | renderer → main (`invoke`) | 持久化主题前缀、窗口与告警阈值 |
| `monitor:clearNodes` | renderer → main (`invoke`) | 清空内存节点缓存（可选仅清离线节点） |
| `monitor:getNodeHistory` | renderer → main (`invoke`) | 按 `nodeId` 与 `windowMinutes` 返回环形缓冲内的时间序列点 |
| `monitor:update` | main → renderer (`send`) | 节流推送（默认 1s 聚合一次）节点快照、任务状态、消费状态增量；仅在窗口存在且可见时发送 |

### 6.4 `background.ts` 接入点

- `handleIpcMessages()`（[background.ts:170](../src/background.ts)）：调用 `registerMonitorIpc()` 注册 `monitor:*` 通道。
- `beforeAppQuit()`（[background.ts:328](../src/background.ts)）：在关闭 SQLite 连接前调用 `await monitorManager.cleanup()`，停止所有采集定时器、向运行中的生产者发 `offline` 状态并关闭监控专用 MQTT 客户端（带超时保护，如 1.5s，不阻塞应用退出）。

---

## 7. 安全、性能与风险

| # | 风险 | 缓解措施 |
|---|---|---|
| R-01 | 命令注入（系统命令采集） | 严格使用 `child_process.execFile` + 固定参数数组，**禁止** `exec` / shell 字符串拼接；任何用户输入（如 `nodeId`、`topicPrefix`）绝不进入命令行 |
| R-02 | 主进程误引入 `@/store` 崩溃 | 新建无 Store 依赖的 `src/utils/monitorMqttOptions.ts`；在 `MonitorManager` 中显式禁止导入 `src/utils/mqttUtils.ts` |
| R-03 | 与主连接页互相踢下线 | 监控客户端一律派生独立 `clientId`（如 `mqttx_mon_pub_<id6>` / `mqttx_mon_sub_<id6>`） |
| R-04 | 高频采样进程堆积 / 挂起 | 单任务维护 `inFlight` 防重入锁；macOS/Windows 命令与 HTTP 拉取均设硬超时（4s / 5s）；`windowsHide: true` 防止 Windows 闪黑框 |
| R-05 | 高频 IPC / 图表重绘卡顿 | 主进程按 1s 聚合节流推送 `monitor:update`；窗口隐藏或非 `/monitor` 页时暂停推送；ECharts 接 `withoutAnimationWhenLowGraphics()` |
| R-06 | 凭据与敏感信息泄漏 | `MonitorStore` 仅存 `connectionId`；`connectionService.get(id, { remember: false })` 取用；日志禁止打印密码、私钥、认证头 |
| R-07 | Windows PowerShell 区域/编码差异 | 强制 UTF-8 输出与 JSON 序列化，解析失败返回可读错误并降级对应字段，不影响其他指标上报 |
| R-08 | Prometheus 端点异常 / 超大响应 | 校验 URL 协议仅允许 `http:` / `https:`；限制响应体大小上限（8 MB）并带超时自动中断 |
| R-09 | `nodeId` / `topicPrefix` 含通配符导致订阅/发布异常 | 校验 `nodeId` 禁止 `+` / `#` / `/` / 空白符；`topicPrefix` 禁止 `+` / `#`（消费端允许显式配置匹配前缀，默认 `mqttx/monitor`） |
| R-10 | 退出时卡死 | `monitorManager.cleanup()` 给每个 `offline` 发布与 `client.end()` 设置超时兜底（总计 ≤ 1.5s） |

---

## 8. 细化开发任务清单（逐条可跟踪）

> 建议执行顺序：阶段一（T01–T03 纯函数）→ 阶段二（T04–T08 主进程服务与 IPC）→ 阶段三（T09–T13 入口、多语言与 UI）→ 阶段四（T14–T16 测试、文档与实机验证）。

```mermaid
flowchart LR
    T01["T01 协议定义"] --> T04["T04 环形缓存+存储"]
    T01 --> T03["T03 Prometheus解析"]
    T02["T02 无Store MQTT选项"] --> T07["T07 MonitorManager"]
    T01 --> T05["T05 macOS采集器"]
    T01 --> T06["T06 Windows采集器"]
    T03 --> T07
    T04 --> T07
    T05 --> T07
    T06 --> T07
    T07 --> T08["T08 IPC与退出清理"]
    T08 --> T11["T11 监控看板UI"]
    T08 --> T12["T12 生产任务UI"]
    T09["T09 菜单/路由/6语"] --> T10["T10 趋势图组件"]
    T10 --> T11
    T09 --> T12
    T11 --> T13["T13 节点详情与阈值"]
    T11 --> T14["T14 单元测试"]
    T12 --> T14
    T14 --> T15["T15 文档同步"]
    T14 --> T16["T16 实机端到端验证"]
```

### 阶段一：协议、MQTT 工具与解析纯函数

#### - [x] T01 定义统一协议与校验工具
- **改动**：新增 `src/utils/monitorProtocol.ts`：导出 `MonitorMetricsPayload`、`MonitorStatusPayload`、`NodeSnapshot`、`NodeHistoryPoint`、`NodeOnlineState`、`ProducerTaskConfig`、`ConsumerConfig` 类型；实现 `sanitizeNodeId()`、`normalizeTopicPrefix()`、`buildMetricTopic()`、`buildStatusTopic()`、`buildSubscribeTopics()`、`parseMonitorTopic()`、`validateMetricsPayload()`、`validateStatusPayload()`、`computeNodeStatus()`。
- **涉及文件**：`src/utils/monitorProtocol.ts`（新）
- **依赖**：无
- **验收标准**：非法 `schemaVersion`、缺失 `nodeId`、负数/越界百分比、含 `+`/`#`/`/` 的 `nodeId` 全部被识别并拒绝；多级前缀下仍能准确解析出 `nodeId` 与 `kind`（`metrics` / `status`）。
- **预估**：0.5 天

#### - [x] T02 抽取无 Store 依赖的 MQTT 连接选项构建器
- **改动**：新增 `src/utils/monitorMqttOptions.ts`：从 `src/utils/mqttUtils.ts` 复用/抽取纯逻辑（协议 URL、TLS 证书读取、`keepalive`/`reconnect`/用户名密码/MQTT 5 `properties`/SCRAM 认证），**不导入 `@/store`**；支持传入 `clientIdPrefix` 派生独立 `clientId`、支持挂载监控 LWT 遗嘱。
- **涉及文件**：`src/utils/monitorMqttOptions.ts`（新）
- **依赖**：T01
- **验收标准**：在纯 Node / 主进程环境下导入不触发 Vuex Store 初始化；派生 `clientId` 与原连接不同；生产者选项正确携带 `will`（`QoS 1`、`retain: true`）。
- **预估**：0.5 天

#### - [x] T03 实现 Prometheus 文本解析与指标归一化
- **改动**：新增 `src/utils/prometheusParser.ts`：实现 `parsePrometheusText()`（兼容注释、标签转义、科学计数法、NaN/Inf 过滤）和 `mapPrometheusToMetrics()`（支持 `windows_exporter` 与 `node_exporter` 映射，含 CPU 与网卡差值基线结构）。
- **涉及文件**：`src/utils/prometheusParser.ts`（新）
- **依赖**：T01
- **验收标准**：对典型 `windows_exporter` 与 `node_exporter` 样本输出准确的 CPU%、内存、磁盘（排除虚拟挂载/`_Total`）、网卡速率及 `uptimeSec`；第一次采样速率返回 0，Counter 回绕不产生负数。
- **预估**：1 天

### 阶段二：主进程采集器、缓存、总控与 IPC

#### - [x] T04 实现 `MonitorStore` 与 `MonitorRingBuffer`
- **改动**：
  - `src/main/monitor/MonitorStore.ts`：参照 `MCPStore.ts` 封装 `electron-store` 的 `monitor.*` 读写（默认前缀 `mqttx/monitor`、默认阈值 `75/90`、任务增删改查）。
  - `src/main/monitor/MonitorRingBuffer.ts`：按 `nodeId` 存储最近快照与定长趋势点（上限 `720` 点），提供 `upsertMetrics()`、`upsertStatus()`、`getSnapshots()`、`getHistory(nodeId, windowMinutes)`、`clear(onlyOffline)`、`refreshOnlineStates(now)`。
- **涉及文件**：`src/main/monitor/MonitorStore.ts`（新）、`src/main/monitor/MonitorRingBuffer.ts`（新）
- **依赖**：T01
- **验收标准**：超过容量上限自动淘汰最旧点；按时间窗正确过滤历史；`clear(true)` 仅移除离线/失联节点且不影响在线节点；存储中不包含明文 Broker 密码。
- **预估**：0.5 天

#### - [x] T05 实现 macOS 本机采集器
- **改动**：新增 `src/main/monitor/collectors/localCollector.ts` 的 `darwin` 实现（以及导出 `parseMacVmStat()`、`parseDfPosix()`、`parseMacNetstat()` 三个纯解析函数方便单测）：CPU 用 `os.cpus()` 差值，内存用 `os.totalmem()` + `vm_stat`，磁盘用 `df -kP`，网卡用 `netstat -ibn` + `os.networkInterfaces()`。
- **涉及文件**：`src/main/monitor/collectors/localCollector.ts`（新）
- **依赖**：T01
- **验收标准**：macOS 本机实跑返回合法 `MonitorMetricsPayload`；`df` / `netstat` 失败时仍能返回 CPU 与内存且在 `warnings` 或日志记录原因；并发安全、带超时。
- **预估**：1 天

#### - [x] T06 实现 Windows 本机采集器
- **改动**：在 `src/main/monitor/collectors/localCollector.ts` 中补齐 `win32` 分支（并导出 `parseWindowsDiskAndNetJson()` 纯解析函数）：CPU 用 `os.cpus()` 差值，内存用 `os.totalmem()` / `os.freemem()`，磁盘与网卡通过单次 `execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ...], { windowsHide: true, timeout: 4000 })` 强制 UTF-8 JSON 输出；处理 `Get-NetAdapterStatistics` 失败时回退 `Win32_PerfRawData_Tcpip_NetworkInterface`。
- **涉及文件**：`src/main/monitor/collectors/localCollector.ts`
- **依赖**：T05
- **验收标准**：纯解析函数覆盖中文/空盘/单网卡/多网卡/空结果/异常 JSON；`execFile` 无 shell 拼接且显式设 `windowsHide: true` 与超时；在 Win10+/Server 2016+ 实机可正常返回指标（见 T16）。
- **预估**：1 天

#### - [x] T07 实现 `prometheusCollector` 与主进程 `MonitorManager`
- **改动**：
  - `src/main/monitor/collectors/prometheusCollector.ts`：纯 Node `http`/`https` GET `/metrics`（协议白名单、5s 超时、8 MB 体积上限），复用 `prometheusParser.ts`。
  - `src/main/monitor/MonitorManager.ts`：单例托管所有生产任务（定时器 + `inFlight` 锁 + 独立 MQTT 客户端 + 上线发 `online` + 停用发 `offline` + 发布计数/最后错误/最后 payload）、消费端订阅（`+/metrics` & `+/status` + `MonitorRingBuffer`）、1s 节流向可见渲染窗口推送 `monitor:update`、以及带超时保护的 `cleanup()`。
- **涉及文件**：`src/main/monitor/collectors/prometheusCollector.ts`（新）、`src/main/monitor/MonitorManager.ts`（新）
- **依赖**：T02, T03, T04, T05, T06
- **验收标准**：启动本机采集任务与消费端指向同一 Broker 时形成完整闭环；切换页面不中断采集与订阅；`cleanup()` 在 1.5s 内安全结束所有定时器与连接；错误 Broker 或不可达 HTTP URL 不会导致主进程未捕获异常崩溃。
- **预估**：2 天

#### - [x] T08 注册 `monitor:*` IPC 通道与退出清理
- **改动**：新增 `src/main/monitor/registerMonitorIpc.ts` 注册 §6.3 全部通道并做参数校验；在 `src/background.ts` 的 `handleIpcMessages()` 注册、在 `beforeAppQuit()` 中调用 `await monitorManager.cleanup()`。
- **涉及文件**：`src/main/monitor/registerMonitorIpc.ts`（新）、[src/background.ts](../src/background.ts)
- **依赖**：T07
- **验收标准**：渲染进程调用各 IPC 返回预期结构；非法参数返回可读错误；应用退出时日志确认 `monitorManager.cleanup()` 已完成且无挂起句柄。
- **预估**：0.5 天

### 阶段三：入口、六语文案与图形化界面

#### - [x] T09 左侧栏入口、路由与六语文案注册
- **改动**：
  - [src/components/Leftbar.vue](../src/components/Leftbar.vue)：`menuItems` 在 `/viewer` 与 `/log` 之间新增 `{ path: '/monitor', icon: 'icon-server' }`，`isActive()` 支持 `item.path === '/monitor'` 前缀匹配。
  - [src/router/routes.ts](../src/router/routes.ts)：新增 `/monitor`（重定向 `/monitor/dashboard`）及子路由 `dashboard`、`producer`。
  - 新增 `src/lang/monitor.ts`（补齐 `zh / en / ja / tr / hu / ko` 六种语言），并同步登记至 [src/types/locale.d.ts](../src/types/locale.d.ts)、[src/utils/i18n.ts](../src/utils/i18n.ts)、[src/lang/index.ts](../src/lang/index.ts)。
- **涉及文件**：[Leftbar.vue](../src/components/Leftbar.vue)、[routes.ts](../src/router/routes.ts)、`src/lang/monitor.ts`（新）、[locale.d.ts](../src/types/locale.d.ts)、[i18n.ts](../src/utils/i18n.ts)、[lang/index.ts](../src/lang/index.ts)
- **依赖**：无（可与阶段二并行）
- **验收标准**：左侧栏显示服务器图标并正确高亮；切换六种语言无 `undefined` 或裸 key；`frozenLocales.spec.ts` 通过。
- **预估**：0.5 天

#### - [x] T10 封装通用趋势图组件 `MonitorTrendChart.vue`
- **改动**：新增 `src/views/monitor/MonitorTrendChart.vue`：基于 `echarts/core` 按需引入（折线 + 面积 + Tooltip + Legend + Grid + CanvasRenderer），接入 `chartTheme.ts` 的 `getChartThemeColors()`、`attachChartResize()`、`withoutAnimationWhenLowGraphics()`，支持百分比与速率（`formatBytes` + `/s`）格式化、空态提示、主题切换自动重建。
- **涉及文件**：`src/views/monitor/MonitorTrendChart.vue`（新）
- **依赖**：T09
- **验收标准**：light / dark / night 三种主题配色协调；容器缩放与 Tab 切换不出现 0 宽度空白图；`lowGraphicsMode` 开启时关闭动画。
- **预估**：0.5 天

#### - [x] T11 实现容器页与消费端监控看板（`index.vue` + `MonitorDashboard.vue`）
- **改动**：
  - `src/views/monitor/index.vue`：`.rightbar` 布局 + 顶部标题栏 + 「监控看板 / 指标上报」Tab（参考 [views/viewer/index.vue](../src/views/viewer/index.vue)）。
  - `src/views/monitor/MonitorDashboard.vue`：顶部工具栏（复用 `ConnectionSelect.vue`、前缀输入、启停按钮、时间窗选择、清空按钮）、左侧节点列表（状态圆点、主机名、OS 标签、CPU/内存迷你条、最近心跳时间）、空态引导（提示可切到「指标上报」启动本机上报）、监听 `monitor:update` 并在 `beforeDestroy` 解绑。
- **涉及文件**：`src/views/monitor/index.vue`（新）、`src/views/monitor/MonitorDashboard.vue`（新）
- **依赖**：T08, T09, T10
- **验收标准**：切到其他左侧菜单再返回 `/monitor`，能立即还原后台已持续收集的节点状态与趋势曲线；停止订阅或无连接时界面有清晰提示。
- **预估**：1.5 天

#### - [x] T12 实现生产端任务管理页与配置弹窗（`MonitorProducer.vue` + `ProducerTaskDialog.vue`）
- **改动**：
  - `src/views/monitor/MonitorProducer.vue`：任务卡片/表格（名称、来源、目标连接、Topic、间隔、运行状态、已发条数、最后上报时间、最近错误、启停/编辑/预览/删除按钮）。
  - `src/views/monitor/ProducerTaskDialog.vue`：新建/编辑表单（采集源 `local`/`prometheus`、连接选择、节点 ID、前缀、间隔、采集项多选、URL 输入）、**「测试拉取」** 按钮与格式化 JSON 预览、输入校验。
- **涉及文件**：`src/views/monitor/MonitorProducer.vue`（新）、`src/views/monitor/ProducerTaskDialog.vue`（新）
- **依赖**：T08, T09
- **验收标准**：可新建并启动本机直采任务与远端 Prometheus 转发任务；「测试拉取」能即时显示一次采样结果或可读错误；删除运行中任务会自动先停止。
- **预估**：1.5 天

#### - [x] T13 完善节点详情面板（KPI、磁盘表、网卡表与告警阈值）
- **改动**：在 `MonitorDashboard.vue`（或拆分 `MonitorNodeDetail.vue`）中完成：节点元数据头（OS/架构/运行时长/采集来源）、4 张 KPI 卡片（CPU / 内存 / 磁盘最高 / 网络上下行）、2 张趋势图（CPU+内存、网络 Rx/Tx）、磁盘分区表（进度条按阈值着色）、网卡表（IP、实时 Rx/Tx、累计流量）、以及阈值配置弹窗。
- **涉及文件**：`src/views/monitor/MonitorDashboard.vue`（及可选 `src/views/monitor/MonitorNodeDetail.vue`）
- **依赖**：T11
- **验收标准**：多磁盘、多网卡展示无溢出；超过警告/危险阈值时进度条与数值颜色按主题清晰区分；长主机名与挂载点正常截断并有 hover 提示。
- **预估**：1 天

### 阶段四：测试、文档与实机验证

#### - [x] T14 编写单元测试
- **改动**：新增以下测试文件：
  - `tests/unit/utils/monitorProtocol.spec.ts`（Topic 拼接/解析、Payload 校验、在线/失联/离线状态机）
  - `tests/unit/utils/monitorMqttOptions.spec.ts`（无 Store 依赖、独立 `clientId`、LWT 遗嘱配置）
  - `tests/unit/utils/prometheusParser.spec.ts`（`windows_exporter` & `node_exporter` 解析与差值计算）
  - `tests/unit/main/monitorRingBuffer.spec.ts`（容量裁剪、时间窗、清理策略）
  - `tests/unit/main/localCollectorParsers.spec.ts`（macOS `vm_stat`/`df`/`netstat` 与 Windows JSON 样本解析）
- **涉及文件**：上述 5 个新测试文件
- **依赖**：T01–T06
- **验收标准**：`yarn typecheck`、`yarn lint:check`、`yarn test:unit` 全绿（新增用例在无实现时失败、加上实现后通过）。
- **预估**：1.5 天

#### - [x] T15 同步用户手册与功能文档
- **改动**：在 [docs/manual-cn.md](../docs/manual-cn.md)、[docs/manual.md](../docs/manual.md)、[docs/manual-jp.md](../docs/manual-jp.md) 中新增「节点监控」小节，说明生产者/消费者模式、默认 Topic 约定、支持的系统范围（macOS、Win10+/Server 2016+）及 Prometheus Exporter 转发用法。
- **涉及文件**：`docs/manual-cn.md`、`docs/manual.md`、`docs/manual-jp.md`
- **依赖**：T11, T12, T13
- **验收标准**：文档与最终实现一致，明确标注不支持 Win Server 2008 R2 / 2012 R2 与图形化 Linux 暂未适配。
- **预估**：0.5 天

#### - [ ] T16 端到端实机验证
- **改动**：无源码改动；使用独立 `--user-data-dir` 启动开发版，在 **macOS** 与 **Windows 10/11（或 Server 2016+）** 上按 §9 清单逐项实测自产自销、多节点并发上报、异常断线 LWT、切页保活、三套主题、低配模式与退出清理。
- **涉及文件**：无
- **依赖**：T13, T14
- **验收标准**：§9 验证清单全部通过并在 §12 补充证据记录。
- **预估**：1 天

**合计预估**：约 **14 天**（单人，含 macOS + Windows 实机联调与测试）。

---

## 9. 验证与回归清单

| # | 验证项 | 方法 |
|---|---|---|
| V-01 | 左侧栏入口与路由 | 点击「节点监控」正常进入 `/monitor/dashboard`，高亮正确，Tab 切换流畅 |
| V-02 | macOS 本机采集 | 在「指标上报」点「测试拉取」，CPU/内存/磁盘/网卡字段完整且数值合理 |
| V-03 | Windows 本机采集 | 在 Win10/11 或 Server 2016+ 实机点「测试拉取」，无 PowerShell 黑框闪现、中文/UTF-8 正常、数值合理 |
| V-04 | 自产自销闭环 | 启动本机采集任务 + 启动监控看板连接同一 Broker，1~2 个采样周期内自动发现本机节点并开始绘制曲线 |
| V-05 | 远端 Exporter 转发 | 对模拟或真实 `windows_exporter` / `node_exporter` 端点执行拉取转发，看板正确显示 `source: prometheus` 指标 |
| V-06 | 多节点并发发现 | 同时发 2 个不同 `nodeId` 的合法消息到同一 Broker，列表同时展示 2 个节点且曲线互不串线 |
| V-07 | 协议噪声容错 | 向 `{prefix}/test/metrics` 发非 JSON 或缺字段文本，消费端不崩溃、不出现脏节点 |
| V-08 | 不踢主连接下线 | 主连接页保持在线时开启监控生产/消费，双方 `clientId` 不同，主连接保持在线 |
| V-09 | 在线/失联/离线状态机 | 停止生产任务 → 收到 `offline` 立即变离线；强制杀掉发送端不发 `offline` → 超过 `max(interval*3, 30s)` 变失联 |
| V-10 | 切页保活 | 监控运行期间切到连接页/设置页停留 30s 再切回，曲线连续无断档 |
| V-11 | 主题与低配模式 | 切换 light / dark / night 三套主题，并开启精简视觉效果，图表颜色同步且无持续动画卡顿 |
| V-12 | 凭据安全 | 检查 `electron-store` 配置文件，不含重复保存的明文 Broker 密码；日志无敏感信息 |
| V-13 | 原有连接/消息不受影响 | 运行监控一段时间后，原连接的 `MessageEntity` 行数未增加、`leatestId` 未被改写 |
| V-14 | 异常端点恢复 | 停止 Broker 或填错 Exporter URL，任务状态显示可读错误，不弹未捕获异常框，恢复后自动重连 |
| V-15 | 退出清理 | 运行生产/消费任务时直接退出应用，1.5s 内干净退出，无残留子进程或僵尸句柄 |
| V-16 | 六语文案 | 切换 `zh / en / ja / tr / hu / ko`，无 `undefined` 或裸 key |
| V-17 | 跨平台打包回归 | macOS / Windows 打包流程不引入新的 native 模块报错 |
| V-18 | 质量门禁 | `yarn typecheck`、`yarn lint:check`、`yarn test:unit` 全绿 |

---

## 10. 已做决策与后续待定项

### 10.1 已直接拍板的决策

| 决策 | 理由 |
|---|---|
| 放弃 Windows Server 2008 R2 / 2012 R2 与独立 Go Agent | 受 Electron 39 运行时硬性限制，用户已确认不支持的旧版 Windows 暂不考虑 |
| 暂不考虑图形化 Linux | 按用户诉求聚焦 macOS 与 Windows（Win10+ / Server 2016+） |
| 统一 MQTT JSON 协议 + 主进程常驻托管 | 生产者/消费者解耦、切页不断流、不阻塞渲染线程 |
| 零新增 C++ native 模块（仅用 `os` + `execFile`） | 保持现有跨平台打包稳定，避免 `node-gyp` / 架构编译隐患 |
| 抽取独立 `monitorMqttOptions.ts` | 主进程严禁导入引用了 `@/store` 的 `mqttUtils.ts` |
| 复用 `ConnectionEntity` 引用并派生独立 `clientId` | 避免重复存密码、避免与主连接页互踢 |
| 一期仅内存环形缓存（≤ 720 点） | 零数据库迁移风险、不污染原有 `MessageEntity` |
| 复用已有 `icon-server` 与 `echarts@5` + `chartTheme.ts` | 最小侵入、视觉与三套主题自然一致 |

### 10.2 二期可扩展项 / 默认值确认（不确认按默认值执行）

| # | 问题 | 默认值 |
|---|---|---|
| Q-01 | 默认采样间隔 | `5s`（允许范围 `2s ~ 300s`） |
| Q-02 | 默认内存趋势保留时长 | `1 小时`（`5s` 间隔上限 `720` 点） |
| Q-03 | 是否保留可选的「远端 Prometheus Exporter 转发」采集源（T03 + `prometheusCollector`）？ | 是（纯 HTTP + 文本解析，体积小且兼容现有 Exporter） |
| Q-04 | 二期是否需要 SQLite 多天历史持久化？ | 本次不做（一期内存缓存） |
| Q-05 | 二期是否需要阈值/离线桌面告警通知、Windows 服务/指定进程监控？ | 本次不做 |

---

## 11. 附：关键文件索引

| 文件 | 作用 |
|---|---|
| [src/components/Leftbar.vue](../src/components/Leftbar.vue) | 左侧栏菜单（41 行 `menuItems`、61 行 `isActive`） |
| [src/assets/font/iconfont.css](../src/assets/font/iconfont.css) | 已有图标 `.icon-server`（16 行） |
| [src/router/routes.ts](../src/router/routes.ts) | 路由注册表 |
| [src/views/Home.vue](../src/views/Home.vue) | `.rightbar` 页面布局约束（154 行） |
| [src/views/viewer/index.vue](../src/views/viewer/index.vue) | 多 Tab 视图参考范式 |
| [src/components/ConnectionSelect.vue](../src/components/ConnectionSelect.vue) | 可复用已保存连接选择器 |
| [src/utils/mqttUtils.ts](../src/utils/mqttUtils.ts) | 现有 MQTT options（顶部引入 `@/store`，主进程不可直接导入） |
| [src/utils/chartTheme.ts](../src/utils/chartTheme.ts) | ECharts 主题变量、`attachChartResize`、低配模式关动画 |
| [src/components/charts/LineChartExtent.vue](../src/components/charts/LineChartExtent.vue) | ECharts 折线/面积图参考 |
| [src/components/charts/NumberCard.vue](../src/components/charts/NumberCard.vue) | KPI 卡片参考 |
| [src/widgets/TrafficStatistics.vue](../src/widgets/TrafficStatistics.vue) | 监控指标组合组件参考 |
| [src/main/ai/mcp/MCPStore.ts](../src/main/ai/mcp/MCPStore.ts) | 主进程 `electron-store` 存储封装参考 |
| [src/background.ts](../src/background.ts) | `handleIpcMessages`（170 行）、`beforeAppQuit`（328 行） |
| [src/types/locale.d.ts](../src/types/locale.d.ts) / [src/utils/i18n.ts](../src/utils/i18n.ts) / [src/lang/index.ts](../src/lang/index.ts) | 新增 i18n 模块必须同步登记的三处 |
| [package.json](../package.json) | `electron@39.2.7`、`echarts@5.4.3`、`node >= 18` |

---

## 12. 落地记录

### 2026-12-25（分支 `v1.14.1-plus`）

已完成 **T01–T15** 的实现、单元测试与用户手册同步；**T16（macOS + Windows 10/11 实机 GUI 端到端手点验证）** 仍保留 `- [ ]`，待手工验证后补充记录。

#### 新增文件
- 协议与纯函数：`src/utils/monitorProtocol.ts`、`src/utils/monitorMqttOptions.ts`、`src/utils/prometheusParser.ts`
- 主进程服务：`src/main/monitor/MonitorStore.ts`、`src/main/monitor/MonitorRingBuffer.ts`、`src/main/monitor/collectors/localCollector.ts`、`src/main/monitor/collectors/prometheusCollector.ts`、`src/main/monitor/MonitorManager.ts`、`src/main/monitor/registerMonitorIpc.ts`
- 多语言：`src/lang/monitor.ts`（6 语言：`zh / en / ja / tr / hu / ko`）
- 视图组件：`src/views/monitor/MonitorTrendChart.vue`、`src/views/monitor/index.vue`、`src/views/monitor/MonitorDashboard.vue`、`src/views/monitor/ProducerTaskDialog.vue`、`src/views/monitor/MonitorProducer.vue`
- 单元测试：`tests/unit/utils/monitorProtocol.spec.ts`、`tests/unit/utils/monitorMqttOptions.spec.ts`、`tests/unit/utils/prometheusParser.spec.ts`、`tests/unit/main/monitorRingBuffer.spec.ts`、`tests/unit/main/localCollectorParsers.spec.ts`

#### 修改文件
- `src/background.ts`（接入 `registerMonitorIpc()` 与 `beforeAppQuit()` 中的 `cleanupMonitor()`）
- `src/components/Leftbar.vue`、`src/router/routes.ts`（新增 `/monitor` 入口与子路由）
- `src/types/locale.d.ts`、`src/utils/i18n.ts`、`src/lang/index.ts`（登记 `monitor` 多语言模块）
- `docs/manual-cn.md`、`docs/manual.md`、`docs/manual-jp.md`（新增「节点监控 / Node Monitor / ノードモニター」小节，明确排除 Win Server 2008 R2 / 2012 R2 与图形化 Linux）

#### 验证过程中修复的问题
1. `src/main/monitor/collectors/localCollector.ts`：`execFileAsync('vm_stat')` 补充空参数数组 `[]`。
2. `src/utils/monitorMqttOptions.ts`：`tempOptions` 移除显式 `: IClientOptions` 注解，与 `src/utils/mqttUtils.ts` 的 `topicAliasMaximum` 透传写法一致。
3. `src/views/monitor/MonitorDashboard.vue`：移除 Vue 2 模板不支持的 `??` / `?.` 运算符（改为三元表达式及 `selectedCpuCores` computed getter）。

#### 自动化验证结果
- 依赖隔离检查：`src/main/monitor/` 与 `src/utils/monitorMqttOptions.ts` 均无 `@/store` 或 `@/utils/mqttUtils` 导入。
- `yarn typecheck`：通过（0 errors）。
- `yarn lint:check`：通过（exit 0，含 `prettier --check` 与 `eslint`）。
- `yarn test:unit`（5 个新增测试文件 + `frozenLocales.spec.ts` + `agentRemoved.spec.ts`）：**31 passing (12ms)**。
- macOS 本机 `LocalCollector` 实测探针：正常返回 `darwin / arm64`、`10` 核 CPU（首采 `0%`、次采 `21.6%`）、内存 `73.5%`（16 GB 总量）、磁盘 `/` 与 `/System/Volumes/Data`、`8` 个非回环网络接口。

#### 待手工验证项
- **T16**：使用独立 `--user-data-dir` 启动桌面版，在 macOS 与 Windows 10/11（或 Server 2016+）上按 §9 清单实测自产自销闭环、多节点并发、异常断线 LWT、切页保活、三套主题、精简视觉效果模式与退出清理。

### 2026-12-25 体验与安全增强迭代（8 项反馈全部落地）

根据用户实测反馈，对节点监控模块完成以下更新（`schemaVersion: 1` 向后兼容）：

1. **移除采集来源选项**：UI 聚焦本机直采，移除 `ProducerTaskDialog.vue` 中的 `采集来源` 切换与 `scrapeUrl` 字段，以及 `MonitorProducer.vue` / `MonitorDashboard.vue` 中的来源标签（后端保留 `prometheusParser.ts` / `prometheusCollector.ts` 以兼容既有测试）。
2. **默认任务名前缀**：新建任务默认使用多语言前缀 `monitor.defaultTaskName`（中文 `采集-{host}`、英文 `Collect-{host}`、日文 `収集-{host}` 等 6 语）。
3. **可验证 MQTT 连接选择**：新增 `src/views/monitor/MonitorConnectionSelect.vue` 及主进程 `monitor:testConnection` / `monitor:testConnections` IPC（短连接探针 `disableReconnect: true`、`connectTimeoutMs: 5000`、并发上限 4）；保存任务时强制要求所选连接已处于连接态或已通过连通性测试。
4. **默认 Topic 前缀调整**：`DEFAULT_MONITOR_TOPIC_PREFIX` 由 `mqttx/monitor` 改为 `telemetry/nodes`（上报主题 `telemetry/nodes/{nodeId}/metrics`、状态主题 `telemetry/nodes/{nodeId}/status`）。
5. **节点 ID**：保持默认使用清洗后的 `os.hostname()`。
6. **默认采集间隔**：`DEFAULT_INTERVAL_SEC` 由 `5` 秒调整为 `3` 秒（仍允许 `2 ~ 300` 秒调节）。
7. **全量指标直采（移除采集项勾选）**：扩展 `MonitorMetricsPayload`、`LocalCollector`（macOS / Windows）与 `MonitorDashboard.vue`，暴露 CPU 细分/型号/主频/各核占用、Load/队列、内存详情与 Swap、磁盘 Inodes（macOS `df -kPi`）、磁盘 I/O（macOS `iostat` / Windows `PerfDisk`）、网卡 MAC/包速率/错误、TCP Socket 状态、进程/线程数与文件句柄上限。
8. **端到端载荷加密与消费端解密**：新增 `src/utils/monitorCrypto.ts`（`scrypt` + `AES-256-GCM`，带 64 项密钥缓存与每条随机 IV，口令仅校验非空且不含空格）。生产者开启加密后对 `/metrics`、`/status` 与 LWT 遗嘱全程加密；密钥经 `SecretCodec`（`safeStorage`）加密落盘。消费端通过「解密设置」即时重算缓存报文，节点详情新增「查看报文」弹窗，支持一键切换查看传输密文与解密后原始字符串。
