package collector

import (
	"net"
	"time"

	"mqttx/windows_exporter_plus/internal/config"
	"mqttx/windows_exporter_plus/internal/metrics"
)

// BuildContractSample constructs a deterministic Windows telemetry frame used
// by publisher tests and scripts that verify compatibility with MQTTX Desktop.
func BuildContractSample(c config.Config, now time.Time) metrics.Fields {
	m := metrics.BaseMetrics(c.NodeID, c.Interval, now, "测试机", "6.3.9600", 3600)
	m["cpu"] = metrics.CPUDelta(metrics.CPUTimes{}, metrics.CPUTimes{Idle: 2, Kernel: 6, User: 4}, 2)
	m["memory"] = metrics.Capacity(1000, 300)
	applyCounters(m, readings{
		"diskIo.readBytesPerSec":  {"0 C:": 4096, "_Total": 4096},
		"diskIo.writeBytesPerSec": {"0 C:": 2048},
		"diskIo.iops":             {"0 C:": 123.5},
		"load":                    {"": 2},
		"cpu.irqPercent":          {"": 0.5},
		"cpu.perCoreUsagePercent": {"0,0": 13, "0,1": 88},
	}, true)
	pageTotals{total: 100, used: 25}.apply(m["memory"].(metrics.Fields), 4096)
	m["ports"] = []metrics.Fields{endpoint{protocol: "tcp", address: "::", port: 1883, pid: 1234, owner: processInfo{name: "测试.exe", path: `C:\服务\测试.exe`}}.metric(true, true)}
	nic := adapter{name: "以太网", mac: "11:22:33:44:55:66"}
	nic.addAddress(net.ParseIP("10.0.0.1"), 24)
	iface := netSample{packets: traffic{rx: 123}}.metric(netSample{}, map[string]bool{"network.packets": true})
	iface["name"] = nic.name
	nic.details(iface)
	m["network"] = []metrics.Fields{iface}
	gpus := parseNvidiaSmiCSV("0, GPU-1234, 00000000:01:00.0, NVIDIA GeForce RTX 4090, 551.86, 42.5, 30.0, 24564, 6141, 18423, 62.5, 180.5, 450.0, 45.0, 2520, 10501")
	m["gpus"] = []metrics.Fields{gpus[0].toFields(map[string]bool{
		"gpus": true, "gpus.identity": true, "gpus.memory": true,
		"gpus.temperature": true, "gpus.power": true, "gpus.fan": true, "gpus.clocks": true,
	})}
	return m
}
