# Windows Exporter Plus

为 MQTTX Desktop `v1.14.1-plus` 的节点监控提供独立 Windows x64 采集端。随包模板每 3 秒通过 MQTT 发送 CPU、处理器队列、内存及页面文件、固定盘容量、物理盘吞吐量与 IOPS、网络、进程统计、TCP 状态、端口及进程名称和路径。GPU 不在采集范围。

- [详细设计与字段映射](../docs/windows_exporter_plus/README.md)
- [配置、Windows 服务及回滚](../docs/windows_exporter_plus/deployment.md)
- [构建、验证与开发任务](../docs/windows_exporter_plus/verification.md)

在仓库的本目录运行 `./build.sh`，选择 `dist` 下的 standard 或 legacy 压缩包。解压后复制 `config.example.json` 为 `config.json`，修改 `broker` 和唯一的 `nodeId`。先在 Windows CMD 执行 `windows_exporter_plus.exe -mode check` 和 `windows_exporter_plus.exe -mode once`，再运行 `windows_exporter_plus.exe`。默认示例仅指向本机 Broker。

旧系统包为实验构建。两个包均需在目标 Windows 版本上完成实机验收。

旧配置需主动添加 `diskIo`、`ports` 并在 `metrics` 中启用 `ports.processName` 与 `ports.processPath`。请查看[升级示例和开关表](../docs/windows_exporter_plus/deployment.md#21-从上一版升级)。
