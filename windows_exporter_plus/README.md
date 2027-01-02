# Windows Exporter Plus

为 MQTTX Desktop `v1.14.1-plus` 的节点监控提供独立 Windows x64 采集端（无 CGO、无 WMI / PowerShell 子进程依赖）。随包模板每 3 秒通过 MQTT 上报 CPU、处理器队列、内存及页面文件、固定盘容量、物理盘吞吐量与 IOPS、网络、进程统计、TCP 状态、端口及进程名称与路径，以及 GPU（NVIDIA `nvidia-smi.exe`、注册表及单卡 WDDM PDH）。

- [详细设计与字段映射](../docs/windows_exporter_plus/README.md)
- [配置、Windows 服务及回滚](../docs/windows_exporter_plus/deployment.md)
- [构建、验证与开发任务](../docs/windows_exporter_plus/verification.md)

## 目录结构

```text
windows_exporter_plus/
├── cmd/
│   └── windows_exporter_plus/
│       └── main_windows.go          # 程序入口、CLI 模式分派与 Windows 服务/事件日志
├── internal/
│   ├── config/
│   │   ├── config.go                # 配置解析、白名单校验、TLS 与主题生成
│   │   └── config_test.go
│   ├── metrics/
│   │   ├── fields.go                # 通用指标结构、基础字段、CPU 差值与容量计算
│   │   ├── wire.go                  # JSON / AES-256-GCM 编码与 256 KiB 限长裁剪
│   │   └── metrics_test.go
│   ├── collector/
│   │   ├── cache.go                 # TTL 失败保留缓存
│   │   ├── collect_windows.go       # Sampler 调度、预热与主机/CPU/内存/磁盘/进程采集
│   │   ├── collect_windows_test.go  # Windows 目标机原生冒烟测试 (TestWindowsSmoke)
│   │   ├── contract_sample.go       # 契约测试用合成采样帧
│   │   ├── performance*.go          # PDH 计数器（物理盘 I/O、逐核、队列）与页面文件
│   │   ├── network*.go              # 网卡枚举、速率与主机 IP 汇总
│   │   ├── endpoints*.go            # TCP/UDP 系统表读取、状态统计与端口解析
│   │   ├── owners*.go               # 端口进程名称与完整路径归属
│   │   ├── gpu*.go                  # NVIDIA nvidia-smi / 注册表 / 单卡 WDDM GPU 采集
│   │   └── *_test.go                # 各采集子模块单元测试
│   └── publisher/
│       ├── publish.go               # MQTT 会话、遗嘱、重连退避抖动与日志级别识别
│       └── publish_test.go          # 回环 MQTT 契约、取消与日志级别测试
├── build.sh                         # 双工具链构建、打包与校验和脚本
├── config.example.json              # 完整配置模板
├── verify-contract.ts               # 与 MQTTX Desktop 协议/解密器的契约校验脚本
├── go.mod / go.sum
└── dist/                            # 构建与打包输出目录（不入 Git）
```

模块保持 Go 1.20 兼容，包依赖严格无环：`config`、`metrics` 无内部依赖，`collector` 依赖 `config` / `metrics`，`publisher` 依赖 `config` / `metrics`（仅单测引入 `collector`），`cmd/windows_exporter_plus` 负责装配。

## 环境要求

- 支持 `GOTOOLCHAIN` 自动选择版本的 Go 工具链（标准包使用 `go1.27.5`，旧系统兼容包使用 `go1.20.14`）
- POSIX shell、`zip`、`shasum`（打包脚本使用）
- 可选：仓库根目录已安装 Node 开发依赖，用于运行 `verify-contract.ts` 与格式/Lint 检查

## 测试与静态检查

在 `windows_exporter_plus/` 目录下执行：

```sh
gofmt -l .
go mod verify
GOTOOLCHAIN=go1.27.5 go test -race -count=1 ./...
GOTOOLCHAIN=go1.20.14 go test -count=1 ./...
GOOS=windows GOARCH=amd64 go vet ./...
GOTOOLCHAIN=go1.20.14 GOOS=windows GOARCH=amd64 go vet ./...
```

在仓库根目录验证 MQTTX 接收端协议兼容（明文与加密报文）：

```sh
npx ts-node -P tsconfig.commonjs.json windows_exporter_plus/verify-contract.ts
```

## 编译

在 `windows_exporter_plus/` 目录下按需单独编译 Windows x64 无 CGO 可执行文件：

```sh
# 1. 标准版（推荐：Windows Server 2016+ / Windows 10+）
GOOS=windows GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0 GOTOOLCHAIN=go1.27.5 \
  go build -trimpath -buildvcs=false -ldflags="-s -w -X main.version=1.14.1-plus" \
  -o dist/windows_exporter_plus.exe ./cmd/windows_exporter_plus

# 2. 旧系统实验版（Windows Server 2008 R2 SP1 / 2012 R2）
GOOS=windows GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0 GOTOOLCHAIN=go1.20.14 \
  go build -trimpath -buildvcs=false -ldflags="-s -w -X main.version=1.14.1-plus" \
  -o dist/windows_exporter_plus-legacy.exe ./cmd/windows_exporter_plus

# 3. 目标机原生冒烟测试程序（不包含在发布压缩包内）
GOOS=windows GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0 GOTOOLCHAIN=go1.27.5 \
  go test -c -o dist/smoke.exe ./internal/collector
GOOS=windows GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0 GOTOOLCHAIN=go1.20.14 \
  go test -c -o dist/smoke-legacy.exe ./internal/collector
```

## 打包与校验

在 `windows_exporter_plus/` 目录下运行一键打包脚本：

```sh
./build.sh
(cd dist && shasum -a 256 -c SHA256SUMS)
```

脚本会依次执行 `go mod download`、`go mod verify`，从仓库根 `package.json` 读取版本号注入 `-X main.version=...`，对 `standard`（`go1.27.5`）与 `legacy`（`go1.20.14`）两套工具链分别执行 `go vet` 和无 CGO 构建，并在 `dist/` 生成：

- `windows_exporter_plus.exe` / `windows_exporter_plus-legacy.exe`
- `windows_exporter_plus-standard-x64.zip` / `windows_exporter_plus-legacy-x64.zip`（含主程序、`config.example.json`、`deployment.md`、`LICENSE`、`toolchain.txt`、`modules.txt` 与 `licenses/`）
- `SHA256SUMS`

> 提示：独立 Go 模块不参与 Electron 桌面端打包流程。旧系统包为实验构建，两个包均需在目标 Windows 版本完成实机验收。

## 运行

1. 将对应压缩包解压到目标 Windows 服务器目录，复制 `config.example.json` 为 `config.json`。
2. 修改 `broker`（`tcp://host:port` 或 `tls://host:port`）与全网唯一的 `nodeId`；如需加密上报，填写 `encryptionKey`。
   - 旧配置如需完整扩展指标，请合并 `load`、`diskIo`、`processes`、`sockets`、`ports`、`gpus` 并在 `metrics` 中按需启用 `network.mac`、`ports.processName` 与 `ports.processPath`，详见[升级示例和开关表](../docs/windows_exporter_plus/deployment.md#21-从上一版升级)。
3. 在 Windows CMD / PowerShell 中按顺序执行：

```bat
REM 查看版本号
windows_exporter_plus.exe -version

REM 校验配置文件（不连接 Broker，不采样）
windows_exporter_plus.exe -mode check
REM 或指定自定义配置路径
windows_exporter_plus.exe -config D:\monitor\config.json -mode check

REM 单次采样并输出 JSON 到标准输出（不连接 Broker）
windows_exporter_plus.exe -mode once

REM 前台运行（Ctrl+C 退出）
windows_exporter_plus.exe -mode run
```

4. 以管理员权限注册并启动 Windows 服务（默认使用 `NT AUTHORITY\LocalService` 自动启动，并配置异常崩溃自动重启）：

```bat
windows_exporter_plus.exe -mode install -config C:\path\to\config.json
sc.exe start MQTTXWindowsExporterPlus

REM 停止与卸载
sc.exe stop MQTTXWindowsExporterPlus
windows_exporter_plus.exe -mode uninstall
```

5. 可选：将 `dist/smoke.exe`（或 `smoke-legacy.exe`）复制到隔离测试机执行原生冒烟测试：

```bat
smoke.exe -test.run TestWindowsSmoke -test.v
```
