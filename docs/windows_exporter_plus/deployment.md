# Windows Exporter Plus 部署与回滚

适用于 MQTTX Desktop `v1.14.1-plus` 的「节点监控」。采集端运行在目标服务器，通过一条出站 MQTT 连接发送数据。MQTTX 运行在管理端，两者连接同一 Broker。服务器无需安装 MQTTX、Prometheus、Go、WMI 脚本或 PowerShell 模块。

## 1. 选包、校验与安全准备

| 压缩包                                   | 目标                                           | 说明                                      |
| ---------------------------------------- | ---------------------------------------------- | ----------------------------------------- |
| `windows_exporter_plus-standard-x64.zip` | Windows Server 2016 及以上 x64（含 Core）      | 常规构建，优先使用                        |
| `windows_exporter_plus-legacy-x64.zip`   | Windows Server 2008 R2 SP1、2012 / 2012 R2 x64 | Go 1.20.14 实验构建，仅用于旧系统兼容验证 |

不支持 32 位 x86、原生 ARM64、Windows Server 2008（非 R2）及 Windows Nano Server。两个包解压后的主程序都叫 `windows_exporter_plus.exe`，使用同一服务名。仅选一份。两者已交叉编译，均未在目标机上完成实测或代码签名。旧版工具链已停止维护，先在隔离环境验证，限制到 Broker 的出站访问，确认系统补丁、时间与证书信任链，勿将旧系统直接暴露到公网。

### 1.1 完整性校验与下载标记

- **构建机（macOS / Linux）**：`(cd dist && shasum -a 256 -c SHA256SUMS)`
- **目标服务器（PowerShell）**：
  ```powershell
  Get-FileHash -Algorithm SHA256 .\windows_exporter_plus-standard-x64.zip
  Unblock-File .\windows_exporter_plus-standard-x64.zip
  ```
- **目标服务器（CMD / 旧系统）**：`certutil -hashfile windows_exporter_plus-standard-x64.zip SHA256`

由于二进制暂未做 Authenticode 代码签名，若服务器启用了 SmartScreen、AppLocker、WDAC 或 Defender/EDR 白名单，请在上线前按 SHA-256 哈希加白，并在受控目录放行。

### 1.2 目录与 NTFS 权限加固

建议解压至 `C:\Program Files\MQTTXWindowsExporterPlus`，仅允许管理员与 `SYSTEM` 修改程序、配置和 CA 文件。写入明文口令或 `encryptionKey` 前先收紧权限。

```bat
icacls "C:\Program Files\MQTTXWindowsExporterPlus" /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "NT AUTHORITY\LocalService:(OI)(CI)RX"
icacls "C:\Program Files\MQTTXWindowsExporterPlus\config.json" /inheritance:r /grant:r "SYSTEM:F" "Administrators:F" "NT AUTHORITY\LocalService:R"
```

若使用独立 CA 文件，同样按 `config.json` 的方式限制只读权限。服务默认以 `NT AUTHORITY\LocalService` 运行，其他共享 `LocalService` 的系统服务仍可能读取该文件。若需更强的凭据隔离，或需要读取 `SYSTEM`/管理员/其他账户进程的完整 `ports.processPath`，可在安装后评估改用独立受限服务账户、虚拟账户 `NT SERVICE\MQTTXWindowsExporterPlus` 或 gMSA（`sc.exe config MQTTXWindowsExporterPlus obj= ...`）并相应调整 `icacls` 授权。使用专用 Broker 账号，ACL 只授予本节点下的 `metrics` 和 `status` 发布权限（含 retained 消息和遗嘱）。

### 1.3 出站防火墙与网络限制

程序仅发起**一条出站 TCP/TLS 连接**（默认 TCP 1883 或 TLS 8883，按实际 Broker 端口调整），**不需要入站规则**。**不支持** HTTP/SOCKS 代理、mTLS 客户端证书、`ws://`/`wss://` WebSocket 或跳过 TLS 证书校验。默认出站拦截的服务器需显式放行：

```powershell
# PowerShell（管理员）
New-NetFirewallRule -DisplayName "MQTTX Exporter Outbound" -Direction Outbound -Action Allow -Protocol TCP -RemotePort 8883 -Program "C:\Program Files\MQTTXWindowsExporterPlus\windows_exporter_plus.exe"
```

```bat
:: CMD / 旧版 Windows Server 2008 R2
netsh advfirewall firewall add rule name="MQTTX Exporter Outbound" dir=out action=allow protocol=TCP remoteport=8883 program="C:\Program Files\MQTTXWindowsExporterPlus\windows_exporter_plus.exe"
```

## 2. 准备配置

在管理员 CMD 中切换到安装目录。首次配置可执行以下命令，已有配置时不要覆盖。

```bat
cd /d "C:\Program Files\MQTTXWindowsExporterPlus"
copy config.example.json config.json
notepad config.json
```

> **Server Core 与编码提示**：配置文件必须保存为 **UTF-8**（允许带 BOM）。Windows Server 2008 R2–2016 的旧版记事本默认保存为 ANSI，需在「另存为」中显式选择 UTF-8；PowerShell 5.1 的 `Set-Content`/`Out-File` 默认使用 UTF-16LE（需改用 `[IO.File]::WriteAllText($path, $text, [Text.UTF8Encoding]::new($false))`）。Server Core 可在管理机编辑后拷贝上传或用 PowerShell 写入 UTF-8。

示例中的 `127.0.0.1` 指服务器自己。若 Broker 在另一台机器，请改成其真实 DNS 名或 IP，且为每台机器设置唯一的 `nodeId`。

最小试点配置（仅采 CPU 和内存）：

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

生产加密 + 私有 CA 示例（可与完整 `collectors`、`metrics` 组合）：

```json
{
  "broker": "tls://broker.example.org:8883",
  "nodeId": "prod-win-01",
  "topicPrefix": "telemetry/nodes",
  "intervalSec": 5,
  "username": "prod-win-01",
  "password": "REPLACE_WITH_BROKER_PASSWORD",
  "caFile": "broker-ca.pem",
  "encryptionKey": "REPLACE_WITH_HIGH_ENTROPY_SECRET",
  "collectors": ["cpu", "load", "memory", "disks", "diskIo", "network", "processes", "sockets", "ports", "gpus"]
}
```

| 配置项                 | 取值、默认值及影响                                                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `broker`               | 必填，`tcp://host:port` 或 `tls://host:port`（端口 1–65535）。跨主机优先 TLS，TCP 会明文传输身份信息。禁止把账号、路径、查询串或片段写入 URL                               |
| `nodeId`               | 必填，1 至 64 个英文字母、数字、点、下划线或短横线。客户端 ID 为 `wxp-<nodeId>`，同 Broker 下必须全局唯一                                                                  |
| `topicPrefix`          | 默认 `telemetry/nodes`，禁止 `+`、`#`、`*` 与 NUL，长度 ≤ 1024 字节。折叠多余斜杠并去除尾斜杠；仅填 `"/"` 去尾后为空会被拒绝                                               |
| `intervalSec`          | 1 至 999 的整数，默认 3。低频服务器可设为 10 或 30                                                                                                                         |
| `collectors`           | 整个列表替换默认值。省略时启用 `cpu`、`memory`、`disks`、`network`。可另加 `load`、`diskIo`、`processes`、`sockets`、`ports`、`gpus`。不接受空列表、重复项和未知名称       |
| `metrics`              | 可选，按下表设置布尔值。父组关闭时忽略该组开关，未知名称和非布尔值会被拒绝                                                                                                 |
| `username`、`password` | 可省略。设置密码时必须提供用户名，各自长度 ≤ 65535 字节，用户名不可含 NUL                                                                                                  |
| `caFile`               | 仅适用于 TLS。省略时使用系统信任库（离线或旧系统 2008 R2/2012 R2 建议显式配置）。PEM 文件需含根/中间证书链且勿含私钥；支持绝对或相对配置目录路径。最低 TLS 1.2，校验主机名 |
| `encryptionKey`        | 省略或空串时发送普通 JSON。显式 `null` 或非字符串会被拒绝。非空时禁止空白字符及 `U+FEFF` BOM，启用 AES-256-GCM 载荷加密。与登录密码分开管理，收发两端填相同高熵随机口令    |

启用载荷加密后主题、客户端 ID 和 MQTT 认证信息仍需 TLS 保护。示例中的密码与密钥均为占位值，切勿直接投入使用。修改配置后需重启服务生效（不支持热重载）。

### 2.1 从上一版升级

**随包模板明确开启全部十组（含 GPU）、进程名、路径及 MAC。** 旧配置保留原有 `collectors` 列表。省略 `metrics` 时，进程名、进程路径和 MAC 默认关闭，其他子项随其父组开启。升级不覆盖现有配置。需要全部扩展采集时，保留原 Broker、身份和凭据，将下面两个键合并到现有 JSON 顶层，再重启服务。

```json
{
  "collectors": ["cpu", "load", "memory", "disks", "diskIo", "network", "processes", "sockets", "ports", "gpus"],
  "metrics": {
    "ports.processName": true,
    "ports.processPath": true,
    "network.mac": true
  }
}
```

路径可能包含用户名、安装目录或内部项目名。跨主机部署前确认 Broker 订阅 ACL、TLS 和载荷加密配置。只显示进程名时设 `"ports.processPath": false`。只要磁盘 IOPS 时用 `"collectors": ["diskIo"]` 并关闭读速、写速。没有 GPU 的虚拟机保留 `"gpus"` 会自动过滤虚拟显示适配器并省略 `gpus` 字段，不会报错。

### 2.2 采集组与子项

`collectors` 是组白名单。`metrics` 是平铺的键值对象，点号属于键名。表中每个键均可单独设置为 true 或 false。`-mode check` 打印最终生效的组与子项，`-mode once` 打印本机能够实际取得的字段。

| 父组        | 可设置的完整键                                                                                                                      | 组内基础值与依赖                                                                                                                                                                                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cpu`       | `cpu.model`、`cpu.speedMhz`、`cpu.userPercent`、`cpu.systemPercent`、`cpu.idlePercent`、`cpu.perCoreUsagePercent`、`cpu.irqPercent` | 总使用率与逻辑处理器数随组发送                                                                                                                                                                                                                                                    |
| `load`      | 由组直接控制                                                                                                                        | 处理器队列长度，可脱离 cpu 开启                                                                                                                                                                                                                                                   |
| `memory`    | `memory.swap`                                                                                                                       | 物理内存字段随组发送。子项控制页面文件总量、已用、剩余及使用率                                                                                                                                                                                                                    |
| `disks`     | `disks.fsType`                                                                                                                      | 固定盘盘符（`A:`–`Z:`）、容量及使用率。关闭不影响 diskIo                                                                                                                                                                                                                          |
| `diskIo`    | `diskIo.readBytesPerSec`、`diskIo.writeBytesPerSec`、`diskIo.iops`、`diskIo.totalBytesPerSec`                                       | 读、写、IOPS 至少打开一个。合计只在读写都有效时发送；数值保留两位小数                                                                                                                                                                                                             |
| `network`   | `network.addresses`、`network.mac`、`network.description`、`network.speedMbps`、`network.packets`、`network.errors`                 | 接口名、状态、字节总量及速率随组发送。地址开关同时控制主机 IP、网卡 IP、掩码和 CIDR；忽略全零 MAC；活跃 `up` 网卡优先参与主机 IP 选取                                                                                                                                             |
| `processes` | `processes.threads`                                                                                                                 | 系统进程总数，不影响端口进程信息                                                                                                                                                                                                                                                  |
| `sockets`   | `sockets.tcpListen`、`sockets.tcpSynSent`、`sockets.tcpEstablished`、`sockets.tcpCloseWait`、`sockets.tcpTimeWait`                  | TCP 总数随组发送。桌面 v1 会把缺省状态计数归一为 0                                                                                                                                                                                                                                |
| `ports`     | `ports.pid`、`ports.processName`、`ports.processPath`                                                                               | 绑定地址、协议、端口和状态随组发送。进程名和路径可分别开启，关闭 PID 仅隐藏上报值。路径本身含文件名                                                                                                                                                                               |
| `gpus`      | `gpus.identity`、`gpus.memory`、`gpus.temperature`、`gpus.power`、`gpus.fan`、`gpus.clocks`                                         | `index`、`name`、`vendor` 及可用时的 `usagePercent` 随组发送。NVIDIA 仅从 `%SystemRoot%\System32` 或 `%ProgramFiles%\NVIDIA Corporation\NVSMI` 调用 `nvidia-smi.exe`（不查 `PATH`）；其他物理卡读注册表并仅在整机只有单张非 NVIDIA 物理卡时附加 WDDM PDH 计数器；自动过滤虚拟显卡 |

MQTTX 可能根据读写速率自行计算磁盘合计。验证关闭的字段时，以原始报文为准。独立查询（如进程路径、页面文件、磁盘计数器、GPU）在关闭后不执行。

## 3. 命令行参数、前台试采与 MQTTX 联调

常用参数：

- `-version`：打印程序版本并退出。
- `-config <path>`：指定配置文件路径（默认程序同级 `config.json`），适用于 `check`、`once`、`run`、`install`。
- `-mode <mode>`：`run`（默认，前台运行）、`check`（校验配置）、`once`（单次明文采样）、`install`（注册服务）、`uninstall`（卸载服务）、`service`（由 Windows SCM 内部调用）。

```bat
windows_exporter_plus.exe -version
windows_exporter_plus.exe -mode check
windows_exporter_plus.exe -mode once
windows_exporter_plus.exe
```

在 PowerShell 中执行时需加 `.\` 前缀（如 `.\windows_exporter_plus.exe -mode check`），且调用系统服务管理命令必须写 `sc.exe`（因为 `sc` 在 PowerShell 中是 `Set-Content` 的别名）。

1. `check` 校验本地文件、配置和 CA，打印指标主题及启用项。此步不验证 Broker 凭据或网络。
2. `once` 预热后输出一帧**明文** JSON，无 MQTT 连接。核对 `hostname`、`uptimeSec` 和各启用项（中文 CMD 如乱码可先运行 `chcp 65001`）。注意控制台可能含敏感的 IP、PID、进程名及完整路径。单项不可用时查标准错误，不能只凭退出码判定全部采集成功。
3. 默认模式（`-mode run`）连接 Broker。MQTTX 打开「节点监控」，选择同一 Broker 的消费者连接，填 `telemetry/nodes/*/metrics`。启用加密时在该来源设置相同的解密口令。若改过前缀，同步修改过滤器。
4. 普通 MQTT 客户端可分别订阅 `telemetry/nodes/+/metrics` 和 `telemetry/nodes/+/status`。确认同一节点有上线状态及持续指标，观察至少两个周期后用 Ctrl+C 停止，检查 retained `offline`。先退出前台实例再启动服务。

## 4. 安装、维护、轮换与退役服务

管理员 CMD 在最终安装目录中执行。安装会先校验配置，然后注册服务名 `MQTTXWindowsExporterPlus`（在 `services.msc` 中的显示名为 **MQTTX Windows Exporter Plus**）和应用程序事件源，程序及配置路径均保存为绝对路径，启动类型为自动启动，并自动配置崩溃恢复策略（5 秒、15 秒、30 秒依次重启，24 小时无故障后清零计数；仅针对进程异常崩溃触发，不对配置错误退出码 2 死循环重启）。

```bat
windows_exporter_plus.exe -mode install
sc.exe start MQTTXWindowsExporterPlus
sc.exe query MQTTXWindowsExporterPlus
```

配置放在别处时，安装命令使用 `windows_exporter_plus.exe -mode install -config "D:\Monitor\config.json"`。如需自定义故障恢复策略，可覆盖调整：

```bat
sc.exe failure MQTTXWindowsExporterPlus reset= 86400 actions= restart/5000/restart/15000/restart/30000
```

查看日志：

- **事件查看器**：Windows 日志 → 应用程序，按来源 `MQTTXWindowsExporterPlus` 筛选。运行时瞬时断连、采集器不可用、报文超限和离线发布失败会记录为 **Warning（警告）**；致命启动/配置/停止超时会记录为 **Error（错误）**；上线与恢复记录为 **Information（信息）**。
- **Server Core / PowerShell**：
  ```powershell
  Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='MQTTXWindowsExporterPlus'} -MaxEvents 20
  ```

服务进入 `RUNNING` 仅说明进程已启动，还需核对 MQTT 上线和新指标。

**升级与回滚**：停服 → 确认 `STOPPED` → 备份旧 EXE 与 `config.json` → 替换同路径 EXE → 执行 `-mode check` 与 `-mode once` → `sc.exe start`。失败则停服还原旧 EXE 与对应配置，再启动验证。更换路径时先卸载再注册。

**密钥 / 证书轮换**：

- `caFile` 轮换：先将新旧 CA 同时拼入 PEM 文件并重启服务，待 Broker 切换新证书且所有节点稳定后再移除旧 CA 并重启。
- `encryptionKey` 轮换：更新节点 `config.json` 后重启服务；MQTTX 消费者端同步更新对应来源的解密口令（由于每个进程启动都会生成新 salt，旧会话的保留状态在重连后会被覆盖）。

**停服与卸载**：

```bat
sc.exe stop MQTTXWindowsExporterPlus
sc.exe query MQTTXWindowsExporterPlus
windows_exporter_plus.exe -mode uninstall
```

卸载会移除服务和事件源，程序、配置、证书及 Broker 上的 retained 状态仍保留。永久退役时，除删除本地文件与吊销 Broker 账号外，还需用管理员 MQTT 客户端向 `<topicPrefix>/<nodeId>/status` 发布一条 **空载荷、retained=true、QoS 1** 的消息，以清除看板上残留的 `offline` 节点。

## 5. 故障定位

| 现象                             | 优先核对                                                                                                                                                                                                                                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 旧系统双击无输出                 | 从 CMD 运行 `-mode check`，确认 legacy 包、x64、系统补丁和报错的 DLL 或入口点。加载阶段失败无法靠关闭采集项修复                                                                                                                                                                                    |
| 服务启动失败                     | 检查绝对路径及服务账户读取权限。服务特定错误码 1 表示事件日志打开失败，2 表示配置加载失败，3 表示运行初始化失败                                                                                                                                                                                    |
| 反复连上又断开                   | 先排查前台与服务并行、克隆机器沿用相同 `nodeId`，再检查连接上限、网络及认证                                                                                                                                                                                                                        |
| 有连接却无指标                   | 检查 ACL、主题前导斜杠、两端前缀、订阅来源、QoS 和 Broker 最大报文限制。QoS 0 不提供消费回执                                                                                                                                                                                                       |
| 出现锁定或解密失败               | 逐个来源比对 `encryptionKey`，检查旧的 retained 状态。禁止把真实口令或完整载荷粘贴进工单                                                                                                                                                                                                           |
| 容量、网卡或端口不符             | 等待至少一个缓存刷新周期。磁盘受配额影响，网卡最多上报 64 张活跃接口（优先扫描前 256 张），UDP 表示本地绑定，端口最多 256 条。持续读取失败时缓存可能过时                                                                                                                                           |
| TLS 失败                         | 校对系统时间、DNS、证书 SAN、私有 CA 及中间证书；离线或 2008 R2/2012 R2 务必指定 `caFile`。程序未提供跳过校验选项                                                                                                                                                                                  |
| 看不到磁盘 I/O、逐核 CPU 或队列  | 在性能监视器确认 PhysicalDisk、Processor Information 和 System 计数器存在且服务账户可读。比较前台和服务的结果，查看事件日志 Warning 中的 PDH 错误码。必要时由管理员评估 Performance Monitor Users 权限                                                                                             |
| 进程名存在而路径缺失             | 确认 `ports.processPath` 已启用。`LocalService` 可能无法读取其他账户或受保护的进程。PID 4 只显示 `System`。超过 1024 个 UTF-16 单元的路径省略。无需开启调试权限                                                                                                                                    |
| 看不到 GPU 或缺少利用率/温度指标 | 确认 `collectors` 包含 `gpus`。虚拟机虚拟显示适配器会被自动过滤（无物理卡时省略 `gpus`）。NVIDIA 卡检查 `nvidia-smi.exe` 是否在 `System32` 或 `NVSMI` 目录（不查 `PATH`）及驱动状态；非 NVIDIA 卡仅在整机只有单张非 NVIDIA 物理卡时附加 WDDM PDH 计数器（混合显卡及 Server 2016 及更早系统不附加） |
| 大量端口缺失                     | 端口与归属约每 5 秒刷新，最多 256 条。编码后超过 256 KiB 时保留能装下的完整端口行，检查应用程序事件日志 Warning。可按需关闭路径或缩减采集项                                                                                                                                                        |
