# Windows Exporter Plus 部署与回滚

适用于 MQTTX Desktop `v1.14.1-plus` 的「节点监控」。采集端运行在目标服务器，通过一条出站 MQTT 连接发送数据。MQTTX 运行在管理端，两者连接同一 Broker。服务器无需安装 MQTTX、Prometheus、Go 或 PowerShell 模块。

## 1. 选包与检查

| 压缩包                                   | 目标                                    | 说明                                      |
| ---------------------------------------- | --------------------------------------- | ----------------------------------------- |
| `windows_exporter_plus-standard-x64.zip` | Windows Server 2016 及以上 x64          | 常规构建，优先使用                        |
| `windows_exporter_plus-legacy-x64.zip`   | Windows Server 2008 R2 SP1、2012 R2 x64 | Go 1.20.14 实验构建，仅用于旧系统兼容验证 |

两个包解压后的主程序都叫 `windows_exporter_plus.exe`，使用同一服务名。仅选一份。两者已交叉编译，均未在目标机上完成实测或代码签名。可在构建机用 `shasum -a 256 -c SHA256SUMS` 比对文件完整性。旧版工具链已停止维护，先在隔离环境验证，限制到 Broker 的出站访问，确认系统补丁、时间与证书信任链，勿将旧系统直接暴露到公网。

建议将包解压至 `C:\Program Files\MQTTXWindowsExporterPlus`，仅允许管理员和 SYSTEM 改写程序、配置和 CA 文件。服务账户 `LocalService` 需要目录遍历、程序执行、配置及证书读取权。配置可能含明文口令，写入秘密前先限制读取权限。共享 `LocalService` 的其他服务也可能读取它。使用专用 Broker 账号，ACL 只授予本节点下的 `metrics` 和 `status` 发布权限，包括 retained 消息和遗嘱。

## 2. 准备配置

在管理员 CMD 中切换到安装目录。首次配置可执行以下命令，已有配置时不要覆盖。

```bat
cd /d "C:\Program Files\MQTTXWindowsExporterPlus"
copy config.example.json config.json
notepad config.json
```

保存为 UTF-8，允许 UTF-8 BOM。示例中的 `127.0.0.1` 指服务器自己。若 Broker 在另一台机器，请改成其真实 DNS 名或 IP，且为每台机器设置唯一的 `nodeId`。第一轮试点只采 CPU 和内存时，可用以下配置替换模板并填写连接信息。

```json
{
  "broker": "tls://broker.example.org:8883",
  "nodeId": "prod-win-01",
  "username": "prod-win-01",
  "password": "REPLACE_WITH_BROKER_PASSWORD",
  "intervalSec": 5,
  "collectors": ["cpu", "memory"]
}
```

| 配置项                 | 取值、默认值及影响                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `broker`               | 必填，`tcp://host:port` 或 `tls://host:port`。示例采用回环 TCP 便于调试。跨主机优先 TLS，TCP 会明文传输身份信息                                              |
| `nodeId`               | 必填，1 至 64 个英文字母、数字、点、下划线或短横线。相同 ID 会争用同一个客户端连接                                                                           |
| `topicPrefix`          | 默认 `telemetry/nodes`，禁止 `+`、`#`、`*`。折叠多余斜杠并去除尾斜杠，保留开头的单斜杠                                                                       |
| `intervalSec`          | 1 至 999 的整数，默认 3。低频服务器可设为 10 或 30                                                                                                           |
| `collectors`           | 整个列表替换默认值。省略时启用 `cpu`、`memory`、`disks`、`network`。可另加 `load`、`diskIo`、`processes`、`sockets`、`ports`。不接受空列表、重复项和未知名称 |
| `metrics`              | 可选，按下表设置布尔值。父组关闭时忽略该组开关，未知名称和非布尔值会被拒绝                                                                                   |
| `username`、`password` | 可省略。设置密码时必须提供用户名。禁止把账号写入 Broker URL                                                                                                  |
| `caFile`               | 仅适用于 TLS。省略时使用系统信任库。填写后只信任指定 PEM 中的 CA，支持绝对路径或相对配置文件目录的路径。最低 TLS 1.2，校验服务器名                           |
| `encryptionKey`        | 省略或空串时发送普通 JSON。显式 `null` 或非字符串会被拒绝。非空时必须无空白字符，启用 MQTTX 载荷加密。与登录密码分开管理，收发两端填相同的高熵随机口令       |

使用私有 CA 时可增加 `"caFile": "broker-ca.pem"`，确保连接主机名匹配证书。启用载荷加密后主题、客户端 ID 和 MQTT 认证信息仍需 TLS 保护。示例中的密码是占位值，切勿直接投入使用。改配置后重启生效。

### 2.1 从上一版升级

**随包模板明确开启全部九组、进程名、路径及 MAC。** 旧配置保留原有 `collectors` 列表。省略 `metrics` 时，进程名、进程路径和 MAC 默认关闭，其他子项随其父组开启。升级不覆盖现有配置。需要磁盘 I/O 与端口归属时，保留原 Broker、身份和凭据，把下面两个键合并到现有 JSON 顶层，再重启服务。

```json
{
  "collectors": ["cpu", "load", "memory", "disks", "diskIo", "network", "processes", "sockets", "ports"],
  "metrics": {
    "ports.processName": true,
    "ports.processPath": true,
    "network.mac": true
  }
}
```

路径可能包含用户名、安装目录或内部项目名。跨主机部署前确认 Broker 订阅 ACL、TLS 和载荷加密配置。只显示进程名时设 `"ports.processPath": false`。只要磁盘 IOPS 时用 `"collectors": ["diskIo"]` 并关闭读速、写速。禁用 GPU 无需填写任何键，填 `gpus` 会触发未知采集器错误。

### 2.2 采集组与子项

`collectors` 是组白名单。`metrics` 是平铺的键值对象，点号属于键名。表中每个键均可单独设置为 true 或 false。`-mode check` 打印最终生效的组与子项，`-mode once` 打印本机能够实际取得的字段。组内必需字段跟随父组，不能单独删除。

| 父组        | 可设置的完整键                                                                                                                      | 组内基础值与依赖                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `cpu`       | `cpu.model`、`cpu.speedMhz`、`cpu.userPercent`、`cpu.systemPercent`、`cpu.idlePercent`、`cpu.perCoreUsagePercent`、`cpu.irqPercent` | 总使用率与逻辑处理器数随组发送                                                                          |
| `load`      | 由组直接控制                                                                                                                        | 处理器队列长度，可脱离 cpu 开启                                                                         |
| `memory`    | `memory.swap`                                                                                                                       | 物理内存字段随组发送。子项控制页面文件总量、已用、剩余及使用率                                          |
| `disks`     | `disks.fsType`                                                                                                                      | 固定盘盘符、容量及使用率。关闭不影响 diskIo                                                             |
| `diskIo`    | `diskIo.readBytesPerSec`、`diskIo.writeBytesPerSec`、`diskIo.iops`、`diskIo.totalBytesPerSec`                                       | 读、写、IOPS 至少打开一个。合计只在读写都有效时发送                                                     |
| `network`   | `network.addresses`、`network.mac`、`network.description`、`network.speedMbps`、`network.packets`、`network.errors`                 | 接口名、状态、字节总量及速率随组发送。地址开关同时控制主机 IP、网卡 IP、掩码和 CIDR，不影响端口绑定地址 |
| `processes` | `processes.threads`                                                                                                                 | 系统进程总数，不影响端口进程信息                                                                        |
| `sockets`   | `sockets.tcpListen`、`sockets.tcpSynSent`、`sockets.tcpEstablished`、`sockets.tcpCloseWait`、`sockets.tcpTimeWait`                  | TCP 总数随组发送。桌面 v1 会把缺省状态计数归一为 0                                                      |
| `ports`     | `ports.pid`、`ports.processName`、`ports.processPath`                                                                               | 绑定地址、协议、端口和状态随组发送。进程名和路径可分别开启，关闭 PID 仅隐藏上报值。路径本身含文件名     |

MQTTX 可能根据读写速率自行计算磁盘合计。验证关闭的字段时，以原始报文为准。某些字段来自同一次系统调用，关闭仅跳过相应处理和发送。独立查询，如进程路径、页面文件、磁盘计数器，在关闭后不执行。

## 3. 前台试采与 MQTTX 联调

```bat
windows_exporter_plus.exe -mode check
windows_exporter_plus.exe -mode once
windows_exporter_plus.exe
```

1. `check` 校验本地文件、配置和 CA，打印指标主题及启用项。此步不验证 Broker 凭据或网络。
2. `once` 预热后输出一帧**明文** JSON，无 MQTT 连接。核对 `hostname`、`uptimeSec` 和各启用项，注意控制台可能含敏感的 IP、PID、进程名及完整路径。单项不可用时查标准错误，不能只凭退出码判定全部采集成功。
3. 默认模式连接 Broker。MQTTX 打开「节点监控」，选择同一 Broker 的消费者连接，填 `telemetry/nodes/*/metrics`。启用加密时在该来源设置相同的解密口令。若改过前缀，同步修改过滤器。
4. 普通 MQTT 客户端可分别订阅 `telemetry/nodes/+/metrics` 和 `telemetry/nodes/+/status`。确认同一节点有上线状态及持续指标，观察至少两个周期后用 Ctrl+C 停止，检查 retained `offline`。先退出前台实例再启动服务。

## 4. 安装与维护服务

管理员 CMD 在最终安装目录中执行。安装只注册服务和事件源，程序及配置路径都会保存为绝对路径。服务设置为自动启动。

```bat
windows_exporter_plus.exe -mode install
sc.exe start MQTTXWindowsExporterPlus
sc.exe query MQTTXWindowsExporterPlus
```

配置放在别处时，安装命令使用 `windows_exporter_plus.exe -mode install -config "D:\Monitor\config.json"`。查看「事件查看器 → Windows 日志 → 应用程序」，按来源 `MQTTXWindowsExporterPlus` 筛选。服务进入 RUNNING 仅说明进程已启动，还需核对 MQTT 上线和新指标。

停服、确认 STOPPED、卸载的命令如下。升级时只执行前两步，保留原有配置、旧程序与校验值，替换同路径的 EXE，执行 `check` 和 `once` 后重新启动。升级失败则停服还原旧程序及对应配置，再启动验证。更换路径时先卸载再注册。

```bat
sc.exe stop MQTTXWindowsExporterPlus
sc.exe query MQTTXWindowsExporterPlus
windows_exporter_plus.exe -mode uninstall
```

卸载会移除服务和事件源，程序、配置、证书及 Broker 上的 retained 状态仍保留。永久退役后按运维流程清除相应节点的保留状态、文件及账号授权。

## 5. 故障定位

| 现象                            | 优先核对                                                                                                                                                                          |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 旧系统双击无输出                | 从 CMD 运行 `-mode check`，确认 legacy 包、x64、系统补丁和报错的 DLL 或入口点。加载阶段失败无法靠关闭采集项修复                                                                   |
| 服务启动失败                    | 检查绝对路径及 LocalService 读取权限。服务特定错误码 1 表示事件日志打开失败，2 表示配置加载失败，3 表示运行初始化失败                                                             |
| 反复连上又断开                  | 先排查前台与服务并行、克隆机器沿用相同 nodeId，再检查连接上限、网络及认证                                                                                                         |
| 有连接却无指标                  | 检查 ACL、主题前导斜杠、两端前缀、订阅来源、QoS 和 Broker 最大报文限制。QoS 0 不提供消费回执                                                                                      |
| 出现锁定或解密失败              | 逐个来源比对 `encryptionKey`，检查旧的 retained 状态。禁止把真实口令或完整载荷粘贴进工单                                                                                          |
| 容量、网卡或端口不符            | 等待至少一个缓存刷新周期。磁盘受配额影响，网卡可能包含虚拟交换机，UDP 表示本地绑定，端口最多 256 条。持续读取失败时缓存可能过时                                                   |
| TLS 失败                        | 校对系统时间、DNS、证书 SAN、私有 CA 及中间证书，修复信任链。程序未提供跳过校验选项                                                                                               |
| 看不到磁盘 I/O、逐核 CPU 或队列 | 在性能监视器确认 PhysicalDisk、Processor Information 和 System 计数器存在且服务账户可读。比较前台和服务的结果，查看 PDH 错误码。必要时由管理员评估 Performance Monitor Users 权限 |
| 进程名存在而路径缺失            | 确认 `ports.processPath` 已启用。LocalService 可能无法读取其他账户或受保护的进程。PID 4 只显示 System。超过 1024 个 UTF-16 单元的路径省略。无需开启调试权限                       |
| 大量端口缺失                    | 端口与归属约每 5 秒刷新，最多 256 条。编码后超过 256 KiB 时保留能装下的完整端口行，检查应用程序事件日志。可按需关闭路径或缩减采集项                                               |
