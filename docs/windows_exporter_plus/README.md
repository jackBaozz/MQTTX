# Windows Exporter Plus 详细设计

基线为 MQTTX Desktop `v1.14.1-plus`。本设计对应仓库根目录下的 [独立 Go 模块](../../windows_exporter_plus/)。当前交付包含采集端源码、协议测试与两个 x64 构建（含 GPU 监控），Windows 实机验收仍待完成。

- [部署、参数与回滚](deployment.md) 供服务器运维人员使用。
- [分功能开发与验收清单](verification.md) 给出复现命令、失败注入、兼容矩阵和后续扩展条件。
- [完整配置模板](../../windows_exporter_plus/config.example.json) 可直接复制并按机器修改。

## 1. 业务边界与技术取舍

一台 Windows 服务器运行一个进程，代表一个节点，连接一个 MQTT Broker。管理员在现有 MQTTX 节点看板查看多台服务器。每台机器通过显式列表决定读哪些系统数据。仅需 CPU 和内存的服务器可以配置 `["cpu", "memory"]`，此时不会枚举磁盘、网卡、进程和端口，也不会发送主机 IP。

随包模板启用与本分支 Windows 本机采集对应的十个组和 34 个子项（含 GPU）。旧配置未显式开启时不新增进程路径、名称或 MAC 上报。完整配置见[开关表](deployment.md#22-采集组与子项)。下表区分参考项目、现有桌面端和新程序，避免误把三者拼成额外的采集链路。

| 关注点   | 参考或既有行为                                                                                                                                                       | 本程序的决定                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 采集器   | [windows_exporter](https://github.com/prometheus-community/windows_exporter) 支持选择采集器、配置文件、单次采样及 Windows 服务                                       | 保留这四种使用方式，名称按 MQTTX JSON 顶层字段设计，不引入上游运行时或二进制                     |
| 数据出口 | 上游默认在 9182 提供 HTTP 指标，桌面 [Prometheus 转换器](../../src/main/monitor/collectors/prometheusCollector.ts) 可拉取外部数据                                    | 直接发送 MQTT v3.1.1 JSON。无需抓取任务、HTTP 监听、入站防火墙规则或 Prometheus TSDB             |
| 采样方式 | [桌面本机采集器](../../src/main/monitor/collectors/localCollector.ts) 用 Node 和常驻 PowerShell，配合 [端口模块](../../src/main/monitor/collectors/portCollector.ts) | 用 Win32 和 IP Helper 直接读数。无 Electron、脚本子进程、WMI 查询或原生 C++ 插件                 |
| 开关     | [桌面协议](../../src/utils/monitorProtocol.ts) 的 `DEFAULT_PRODUCER_METRIC_TOGGLES` 有六个默认开启的组，另含部分伴随数据                                             | 沿用 v1 字段语义。将磁盘容量与 I/O、网络与 TCP、系统进程与端口归属分开控制                       |
| 操作系统 | [原节点监控设计](../node-monitor-design.md) 对图形端有限制，上游声明支持 Server 2016+，2012 R2 及以前有已知兼容问题                                                  | 管理端保持原兼容范围。采集端单独提供 legacy 包，单独验收                                         |
| 存储     | [接收端环形缓冲](../../src/main/monitor/MonitorRingBuffer.ts) 维护快照及历史                                                                                         | 仅持有本轮数据、差值基线和有界缓存。无离线队列、历史补传和 SQLite 写入。事件日志仅记录状态及错误 |

**轻量化验收**同时检查进程数、常驻工作集、采样成本、出站字节数和断线期间内存。包体大小不能代表运行负载，当前尚无与上游在同一 Windows 主机上的实测对比。

## 2. 模块、控制流和失效边界

```text
控制台或 Windows SCM
  └─ cmd/windows_exporter_plus/main_windows.go ── internal/config/config.go
       ├─ check / install / uninstall / -version
       ├─ once ── collector.NewReady → Sample → 本地标准输出
       └─ run / service
            ├─ 准备基线 → internal/publisher/publish.go 建连、注册遗嘱、发布上线
            ├─ 串行采样（internal/collector/）
            │    ├─ collect_windows.go   调度、主机、CPU、内存、磁盘、进程
            │    ├─ performance*.go      PDH 与页面文件
            │    ├─ gpu*.go              NVIDIA / 注册表 / WDDM GPU
            │    ├─ owners*.go           端口进程归属
            │    ├─ network*.go          网卡清单、速率与主 IP
            │    ├─ endpoints*.go        TCP/UDP 系统表读取与解析
            │    └─ cache.go             TTL 失败保留缓存
            ├─ internal/metrics/（fields.go / wire.go）→ JSON 或加密信封 → MQTT Broker → MQTTX
            └─ 停止时发布离线，掉线时重建连接
```

| 编号 | 功能及实现                                                                                                         | 约束与失败处理                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F01  | 配置装载。默认解析 EXE 同级 `config.json`，允许 `-config` 覆盖。安装时固化绝对路径                                 | UTF-8 单对象，拒绝未知字段、错误类型、非法主题、重复采集器和无效 CA。配置不通过则不触发连接。参数详见[部署表](deployment.md)                                                            |
| F02  | 模式分派。默认 `run`，另有 `check`、`once`、`install`、`uninstall`、SCM 内部 `service` 及 `-version`               | `check` 不采样。`once` 不联网发布。卸载不依赖配置文件存在                                                                                                                               |
| F03  | 服务生命周期。管理员注册 `MQTTXWindowsExporterPlus` 和应用程序事件源，使用 LocalService 自动启动                   | 设置服务描述及崩溃自动重启（5s/15s/30s，24h 重置，仅异常崩溃触发）。事件源报已存在时自动清理重试；失败则回滚删除服务。Stop/Shutdown 后取消连接与预热，最多等待 9 秒，并安全关闭事件日志 |
| F04  | 调度。配置在启动时固定。有 PDH 句柄（含 `load` 或单卡 WDDM GPU）时预热 1 秒，否则有 CPU/网卡/磁盘速率时预热 250 ms | 预热等待可随停止信号取消。每次只执行一轮，慢调用可能延后下一帧。断线退避时暂停周期采集，重连首帧差值可能覆盖离线期                                                                      |
| F05  | 采样容错。按开关调用模块，成功项独立写入，记录首次失败和恢复                                                       | 无数据时省略相应字段。缓存读取异常不推进刷新时间，下次采样重试。成功的空表可覆盖旧表。持续失败会保留旧值，v1 无逐项新鲜度字段                                                           |
| F06  | 主机身份。`os.Hostname` 失败回退 `nodeId`，`RtlGetVersion` 生成 NT 版本，`GetTickCount64` 推算启动时间             | 每帧固定发基础信息，不从可能重复或含中文的主机名推导 ID。`osVersion` 是 NT 版本，例如 `Windows NT 6.3.9600`，不猜测产品 SKU                                                             |

## 3. 逐项采集设计

### F07 · CPU

`GetSystemTimes` 返回空闲、内核及用户累计时间，单位为 100 ns。对两组读数分别求差 `I`、`K`、`U`。[内核时间包含空闲时间](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getsystemtimes)，取分母 `T = K + U`。

| 输出            | 计算                                                                           |
| --------------- | ------------------------------------------------------------------------------ |
| `cpu.cores`     | 优先 `GetActiveProcessorCount(ALL_PROCESSOR_GROUPS)`，失败回退 Go 运行时可见数 |
| `usagePercent`  | `100 × (T - I) / T`                                                            |
| `userPercent`   | `100 × U / T`                                                                  |
| `systemPercent` | `100 × (K - I) / T`                                                            |
| `idlePercent`   | `100 × I / T`                                                                  |

百分比保留一位小数。缺基线、计数回退、分母为零或 `I > K` 时省略该次 CPU，用本次有效读取重建基线。`cpu.cores` 已通过 `GetActiveProcessorCount(ALL_PROCESSOR_GROUPS)` 适配超过 64 逻辑处理器的多处理器组服务器；但在 Server 2022 之前版本上，`GetSystemTimes` 总体时间仍需实机核对是否覆盖全部处理器组。

### F08 · 物理内存

`GlobalMemoryStatusEx` 读取物理总量与可用量。`memory.totalBytes` 和 `availableBytes` 采用字节，`freeBytes` 沿用本分支 Windows 的可用量口径。`usedBytes = totalBytes - availableBytes`。使用率为已用除以总量乘 100，保留一位小数。总量为零或可用量超过总量时省略。页面文件由 F20 读取，不使用提交上限推算。

### F09 · 固定磁盘

`GetLogicalDrives` 按 A 至 Z 扫描位图，`GetDriveType` 只保留固定盘。调用 [GetDiskFreeSpaceExW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getdiskfreespaceexw)，读取调用账户可用的总量及剩余字节。`disks[]` 输出 `mount`、`totalBytes`、`freeBytes`、`usedBytes`、`usagePercent`。挂载名形如 `C:`，可匹配分支 `pickSystemDisk`。

成功快照缓存 30 秒。单盘拒绝访问时仍发送其他成功盘，全部读取失败时沿用上次结果。可通过 `GetVolumeInformationW` 增补 `fsType`，失败保留容量。目录挂载卷、光驱及映射盘不在容量统计内。物理盘读写见 F18。启用 NTFS 配额时与管理员看到的容量可能不同。

### F10 · 网卡与 IP

1. `GetAdaptersAddresses` 一次枚举 IPv4 和 IPv6，跳过环回，非运行接口在有地址或历史流量时仍可展示，缓存 30 秒。初始缓冲 15000 字节，最多尝试 4 次，单次上限 4 MiB。原始扫描上限 256 张并优先保留 `up` 接口，过滤无效/无流量接口后最多上报 64 张活跃接口，每卡每个地址族最多 8 个单播地址，支持链路本地地址。
2. 每轮以 LUID 调用 [GetIfEntry2](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-getifentry2)，重新检查运行状态。使用网卡标识关联基线，避免同名冲突。只保留本轮有效接口的下一轮基线，全表查询出错时保留已有基线。
3. `network[]` 输出 `name`、`operStatus`、`rxTotalBytes`、`txTotalBytes`。`rxErrorsTotal`、`txErrorsTotal` 受 `network.errors` 控制；有效链路速率按 bit/s 除以一百万填 `speedMbps`，受 `network.speedMbps` 控制。`rxBytesPerSec` 和 `txBytesPerSec` 为累计差值除以实际单调时钟间隔，四舍五入到整数。新增接口或时间无效时速率为零。收发计数器独立处理回退。
4. 网卡地址写 `ip/ipv4s`、`ipv6/ipv6s`，`cidrs`/`cidr` 与全局优先顺序严格同步（避免链路本地地址或 IPv6 抢占主 `cidr`）。顶层 `ips` 按活跃 `up` 接口优先、IPv4 在前、IPv6 在后汇集，`ip` 取第一项。主机 IP 排除 IPv6 链路本地地址，只有缺少其他可用地址时才使用 169.254 段。禁用 `network` 或 `network.addresses` 即不生成这些字段。
5. 将 `InUcastPkts`、`OutUcastPkts` 映射到 `rxPacketsTotal`、`txPacketsTotal`，按实际间隔计算 `rxPacketsPerSec` 和 `txPacketsPerSec`。可选 `mac`（过滤 `00:00:00:00:00:00`）、`description`、`netmask`、`cidr`、`cidrs`。链路速率过滤零和无效哨兵值，保留两位小数。

### F11 · 进程总量

仅在启用 `processes` 时调用 `GetPerformanceInfo`。按 x64 [PERFORMANCE_INFORMATION](https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-performance_information) 的内存布局读 `ProcessCount`、`ThreadCount`，输出 `processes.total`、`processes.threads`。该组不枚举进程明细。端口进程查询由 F21 单独控制。

### F12 · TCP 状态与 F13 · 端口明细

[GetExtendedTcpTable](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getextendedtcptable) 和 [GetExtendedUdpTable](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getextendedudptable) 分别处理 IPv4、IPv6。按以下规则减少重复枚举。

| sockets | ports | TCP                               | UDP                   |
| ------- | ----- | --------------------------------- | --------------------- |
| 关      | 关    | 跳过                              | 跳过                  |
| 开      | 关    | 每轮读取全表，仅统计状态          | 跳过                  |
| 关      | 开    | 只读监听表，缓存 5 秒             | 读取绑定表，缓存 5 秒 |
| 开      | 开    | 每轮一次全表，监听明细每 5 秒更新 | 读取绑定表，缓存 5 秒 |

四张表各自保存上次成功结果。系统缓冲从 4 KiB 开始，遇到容量不足按返回大小重试，单表最多 4 次、8 MiB。以下偏移均为字节，相对于每一行起点。表头为 4 字节行数，解析前验证总长度。

| OWNER_PID 行 | 长度 | 本地地址 | 本地端口 | TCP 状态 | PID |
| ------------ | ---- | -------- | -------- | -------- | --- |
| TCP IPv4     | 24   | 4        | 8        | 0        | 20  |
| TCP IPv6     | 56   | 0        | 20       | 48       | 52  |
| UDP IPv4     | 12   | 0        | 4        | 无       | 8   |
| UDP IPv6     | 28   | 0        | 20       | 无       | 24  |

- 地址和端口使用网络字节序，状态与 PID 为小端 DWORD。跳过零端口，PID 为零时省略。开启进程名称时 PID 4 标为 System。服务不尝试提权获取受保护进程路径。
- `sockets.tcpTotal` 计入全部 TCP 行。状态 2、3、5、8、11 分别写入 `tcpListen`、`tcpSynSent`、`tcpEstablished`、`tcpCloseWait`、`tcpTimeWait`。只打开统计时不构造端口记录。
- `ports[]` 的字段为 `protocol`、`address`、`port`、可选 `pid`，TCP 发送 `state=LISTEN`，UDP 发送 `state=UNCONN`。UDP 表示绑定端点，可能含临时客户端端口。IPv6 非零本地作用域以 `%接口编号` 附加到地址，区分不同网卡上的同名端点。每张表按端口、协议、地址与 PID 排序去重，保留前 256 条。合并后再次按同样顺序取前 256 条，同端口 TCP 在前。
- 上限与分支 `MAX_COLLECTED_PORTS` 一致。记录行数、按协议和端口去重后的看板数量、完整 TCP 表计数是三种口径。同端口双栈会占两行，看板按一种协议计一次。

### F18 · 磁盘读写与 IOPS

`diskIo` 可以脱离 `disks` 单独运行。使用 [PdhAddEnglishCounterW](https://learn.microsoft.com/en-us/windows/win32/api/pdh/nf-pdh-pdhaddenglishcounterw) 以英文路径注册计数器，按 [PdhGetFormattedCounterArrayW](https://learn.microsoft.com/en-us/windows/win32/api/pdh/nf-pdh-pdhgetformattedcounterarrayw) 读取通配实例。按物理盘名称关联三组数值。编号开头的实例如 `0 C: D:` 代表一块物理盘，避免叠加 `_Total` 或本地化汇总值。

| `diskIo[]` 字段    | 来源                                    | 处理                                       |
| ------------------ | --------------------------------------- | ------------------------------------------ |
| `device`           | PhysicalDisk 实例名                     | 保留原名，按盘号数值排序，最多 256 个实例  |
| `readBytesPerSec`  | `\PhysicalDisk(*)\Disk Read Bytes/sec`  | 每秒读取字节，保留两位小数                 |
| `writeBytesPerSec` | `\PhysicalDisk(*)\Disk Write Bytes/sec` | 每秒写入字节，保留两位小数                 |
| `iops`             | `\PhysicalDisk(*)\Disk Transfers/sec`   | 读写操作合计次数每秒，保留两位小数         |
| `totalBytesPerSec` | 同一实例的读速加写速                    | 两方向均有效且合计开关开启时生成，两位小数 |

`internal/collector/performance_windows.go` 只注册开启的计数器。全程复用一个查询，先建立基线再读取。数组先询问大小再分配，最多 2 MiB，实例变化最多重试 3 次。读取时禁止缩放和 100 上限，丢弃无效状态、负数及非有限数。允许单方向缺失，保留其他有效指标。计数器注册失败 30 秒后重试。整个查询采样失败时释放句柄，5 秒后尝试重新打开，首轮差值可能缺失。退出关闭查询。

### F19 · CPU 扩展与队列

从注册表 `HARDWARE\DESCRIPTION\System\CentralProcessor\0` 读取 `ProcessorNameString` 及 `~MHz`，仅启动时读取一次。频率为系统报告值，不表示动态睿频。逐核使用 `Processor Information(*)\% Processor Time`，排除汇总行，按组号与处理器号数值排序。遇到编号空洞或与可见逻辑核数不一致时省略该轮逐核数组，保留总体利用率。`% Interrupt Time` 总计写入 `irqPercent`，占用已包含在内核时间内，不能与总占用再次相加。与 Node 的 CPU 时间采样可能存在窗口差异。

`load` 独立读取 `System\Processor Queue Length`，按分支行为写 `processorQueueLength`，`load1`、`load5`、`load15` 固定为 0 以符合 v1 校验。这三个零不代表 Windows 负载均值。队列读取失败则省略整组。

### F20 · 页面文件

`memory.swap` 控制 [EnumPageFilesW](https://learn.microsoft.com/en-us/windows/win32/api/psapi/nf-psapi-enumpagefilesw)。累加每个页面文件的 `TotalSize` 与 `TotalInUse` 页数，乘以系统页大小，再求差和百分比。发送 `swapTotalBytes`、`swapUsedBytes`、`swapFreeBytes` 和 `swapUsagePercent`。本分支用 WMI 的 MB 整数值，两种结果可能存在取整差异。未配置页面文件或读数异常时保留物理内存，不发 swap。

### F21 · 端口归属、权限与更新

1. 端口明细与桌面端同样采用 5 秒缓存。最终入选且本轮刷新的端口按 PID 去重。只统计 TCP 或关闭两个进程子项时，不执行进程查询。`ports.pid` 仅控制 PID 输出。
2. `ports.processName` 开启时使用 Tool Help 进程快照，仅保留所需 PID 的可执行文件名。快照不可用但路径有效时，可取路径末段补名。PID 4 只提供 System。
3. `ports.processPath` 开启时，每个选中 PID 最多打开一次受限查询句柄，用 [QueryFullProcessImageNameW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-queryfullprocessimagenamew) 获取 Win32 完整路径，随即关闭句柄。仅发送进程映像，不读取命令行、脚本参数或用户账户。权限不足、进程退出或超出 1024 个 UTF-16 单元时省略路径，不发送截断字符串。
4. 进程归属随各表的成功快照缓存。过期读取失败时不对旧 PID 重新查询。表读取前立即取时间戳比对进程创建时间（避免前序磁盘/网卡耗时误伤新进程），创建晚于该时间点的进程不关联。端口表和进程表没有原子快照，无法核验创建时间时仍存在短暂竞争的可能。

### F22 · GPU（NVIDIA 与注册表 / WDDM）

1. **NVIDIA 显卡（主采集源）**：仅按 `%SystemRoot%\System32\nvidia-smi.exe` 与 `%ProgramFiles%\NVIDIA Corporation\NVSMI\nvidia-smi.exe` 顺序解析可执行文件（不回退搜索 `PATH`，缺失时每 5 分钟重探，命令异常时退避 60 秒）。通过隐藏窗口无 Shell 执行 `--query-gpu=... --format=csv,noheader,nounits`（4 秒超时、1 秒 `WaitDelay`、1 MiB stdout 上限、2 KiB stderr 摘要），解析 `index`、`uuid`、`pciBusId`、`name`、`driverVersion`、`usagePercent`、`memoryUtilizationPercent`、显存（MiB 转字节并自动补算空闲与占比）、温度（-50–200°C）、功耗与上限、风扇百分比、核心/显存频率。
2. **其他物理显卡（AMD / Intel 等，30 秒缓存）**：直接读取注册表 `HKLM\HARDWARE\DEVICEMAP\VIDEO` 活跃视频设备键（按 `DriverDesc` → `Device Description` → `HardwareInformation.AdapterString` 读名），并结合 `HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\00xx` 补齐 `ProviderName`、`DriverVersion` 及 64 位显存（`HardwareInformation.qwMemorySize`，回退 `MemorySize`）。若 `DEVICEMAP\VIDEO` 无结果则回退有效 `Class` 子键。自动过滤 `Microsoft Basic Display`、`Hyper-V Video`、`VMware SVGA`、`VirtualBox`、`ASPEED`、`QXL`、`Parsec` 等虚拟显示适配器。
3. **WDDM PDH 计数器**：仅在**整机仅有一张非 NVIDIA 物理卡**（`len(primary) == 0 && len(regGpus) == 1 && !isNvidiaGpu(regGpus[0])`）时按需打开独立 PDH 查询（`\GPU Engine(*)\Utilization Percentage` 与 `\GPU Adapter Memory(*)\Dedicated Usage`），避免在 NVIDIA + 核显混合主机或多卡主机上错配，也避免在 NVIDIA 独显机或无 GPU 计数器的旧版 Windows Server 上产生无效错误日志。启动预热仅扫描注册表并按需预热 WDDM，不重复调用 `nvidia-smi.exe`。
4. **合并与开关**：以 `nvidia-smi` 为主，按规范化 `pciBusId` 去重并跳过重复 NVIDIA 卡，上限 32 张；无物理卡时省略 `gpus` 字段。基础输出 `index`、`name`、`vendor` 及可用 `usagePercent`，其余字段分别受 `gpus.identity`、`gpus.memory`、`gpus.temperature`、`gpus.power`、`gpus.fan`、`gpus.clocks` 控制。

## 4. MQTT 消息契约

### F14 · 主题与时序

按 [MonitorManager](../../src/main/monitor/MonitorManager.ts) 和 [monitorProtocol](../../src/utils/monitorProtocol.ts) 生产数据。客户端 ID 为 `wxp-<nodeId>`，Clean Session 开启，无订阅。Broker 对同一个 ID 只能保留一个活动连接，同一 Broker 的不同主题前缀也应使用不同节点 ID。

| 事件 | 主题后缀            | QoS | Retain | 触发点                                             |
| ---- | ------------------- | --- | ------ | -------------------------------------------------- |
| 遗嘱 | `/<nodeId>/status`  | 1   | 是     | CONNECT 时准备 offline，由 Broker 在异常断开时处理 |
| 上线 | `/<nodeId>/status`  | 1   | 是     | 每次连接成功后发送 online，等 PUBACK 再发首帧      |
| 指标 | `/<nodeId>/metrics` | 0   | 否     | 首帧和随后每个采样周期，断线期间无缓存重放         |
| 离线 | `/<nodeId>/status`  | 1   | 是     | 正常停止，尝试等 PUBACK 后发 DISCONNECT            |

完整主题由默认前缀 `telemetry/nodes` 加表中后缀组成。MQTTX 输入 `telemetry/nodes/*/metrics` 时会展开为两个实际订阅。遗嘱中的 `ts` 是连接准备时间，不能用于推断异常掉线的准确时刻。按分支逻辑显式 offline 优先，收到新指标恢复 online，超过 `max(30, 3 × intervalSec)` 秒没有更新会进入 stale。确保两端时钟同步，接收端可能将未来的时间戳用作最后出现时间。

### F15 · JSON 编码

以下是只打开 CPU 和内存的示意帧。时间戳为 Unix **毫秒**，运行时长为秒，启动时间为 Unix 秒。`source` 固定为 `local`。未启用的组省略，避免消费者把缺失读数画成零值。

```json
{
  "schemaVersion": 1,
  "ts": 1780000000000,
  "nodeId": "prod-win-01",
  "hostname": "WIN-DB01",
  "platform": "win32",
  "arch": "x64",
  "osVersion": "Windows NT 6.3.9600",
  "kernelVersion": "6.3.9600",
  "source": "local",
  "intervalSec": 5,
  "uptimeSec": 3600,
  "bootTimeSec": 1779996400,
  "cpu": { "cores": 4, "usagePercent": 25, "userPercent": 20, "systemPercent": 5, "idlePercent": 75 },
  "memory": {
    "totalBytes": 8589934592,
    "availableBytes": 4294967296,
    "freeBytes": 4294967296,
    "usedBytes": 4294967296,
    "usagePercent": 50
  }
}
```

状态帧只携带版本、时间、身份、状态及来源。

```json
{ "schemaVersion": 1, "ts": 1780000000000, "nodeId": "prod-win-01", "status": "online", "source": "local" }
```

### F16 · 认证、TLS 与端到端载荷加密

- 传输层支持用户名和密码。`tls://` 使用系统信任库或指定 CA，最低 TLS 1.2。无跳过校验选项。未实现客户端证书、WebSocket、HTTP 代理或从远端下发配置。
- 使用 [monitorCrypto.ts](../../src/utils/monitorCrypto.ts) 已定义的信封。非空 `encryptionKey` 按 UTF-8 输入 scrypt，`N=16384`、`r=8`、`p=1`。进程本次运行生成 16 字节随机 salt，派生 32 字节密钥并复用。每次独立封装时生成 12 字节随机 IV，AES-256-GCM 生成 16 字节认证标签。
- 外层包含 `schemaVersion=1`、`encrypted=true`、`alg=aes-256-gcm`、`kdf=scrypt` 和标准 Base64 的 `salt`、`iv`、`tag`、`ciphertext`。遗嘱、上下线与指标统一处理。密钥派生或编码失败时不回退为明文。
- 加密启用时启动成本包含一次 scrypt 的临时内存。Broker 仍能看到主题和传输元数据。当前没有系统凭据保险库集成，配置文件由 Windows ACL 保护。

### F17 · 超时、重连与日志

使用 Eclipse Paho Go。应用层控制单连接重试，关闭客户端内部自动重连。连接超时 5 秒，Keep Alive 30 秒，Ping 超时 5 秒，写超时与发布令牌等待各 3 秒（连接与发布均响应停止信号，避免超过 9 秒服务停止超时及上线状态闪烁）。失败后按 1、2、4、8、16、32、60 秒退避并附带 ±20% 随机抖动，单次会话超过 1 分钟后重置。

每次重连重新生成遗嘱、发布上线。上线或离线确认失败时关闭底层连接，让 Broker 保留异常断开处理机会。指标编码后最多 256 KiB，超限时二分缩减端口行数，优先保留排序靠前的完整记录。若一行也放不下就移除端口组。其余字段仍超限时跳过本帧，记录限流及恢复事件，保留 MQTT 连接。QoS 0 发送完成不等于接收端已经展示。

前台状态日志走 stderr，服务写 Windows 应用程序事件日志，并按 `ERROR: ` / `WARN: ` / 常规消息路由至 Error / Warning / Information 级别；关闭事件日志前先重定向输出并加锁防竞态。正常模式不打印报文或配置。`once` 是明确请求明文诊断的例外。系统事件日志保留策略由 Windows 管理。

## 5. 版本边界

| 路线       | 编译约束                                 | 发布原则                                                                                    |
| ---------- | ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| 常规 x64   | Go 1.27.5，`CGO_ENABLED=0`，`GOAMD64=v1` | 目标为 Server 2016+，每个部署镜像先试运行                                                   |
| legacy x64 | Go 1.20.14，同一 go.mod 和功能集         | 目标为 Server 2008 R2 SP1 和 2012 R2。仅兼容候选，需验证实际补丁、服务、系统 DLL 和证书环境 |

[Go 1.20 发布说明](https://go.dev/doc/go1.20#ports) 明确了旧系统支持分界。[Go 最低平台要求](https://go.dev/wiki/MinimumRequirements#windows) 标明 Go 1.21 起的 Windows Server 下限。`go.mod` 写 `go 1.20` 只限定模块语言版本，必须用对应旧工具链生成 legacy EXE。升级依赖时两条构建线都要验证。若依赖不再支持 Go 1.20，需明确冻结 legacy 或分离依赖版本，不能将常规包重命名为旧版。

## 6. 暂缓范围

当前不采集服务存活、IIS、SQL Server、Hyper-V 专用指标，也不支持 mTLS、WebSocket、HTTP/SOCKS 代理或远程热更新配置。后续按[扩展清单](verification.md#后续扩展)逐项评估。新增字段先核对接收端校验、锁定状态清理、历史聚合和六语 UI 影响。
