package collector

import (
	"math"
	"reflect"
	"testing"

	"mqttx/windows_exporter_plus/internal/config"
	"mqttx/windows_exporter_plus/internal/metrics"
)

func TestSelectedCounters(t *testing.T) {
	c, err := config.Parse([]byte(`{"nodeId":"win","broker":"tcp://host:1883","collectors":["diskIo"],"metrics":{"diskIo.readBytesPerSec":false,"diskIo.writeBytesPerSec":false,"ports.processPath":true}}`), ".")
	if err != nil {
		t.Fatal(c, err)
	}
	if specs := selectedCounters(c.Enabled); len(specs) != 1 || specs[0].key != "diskIo.iops" {
		t.Fatal(specs)
	}
	c, err = config.Parse([]byte(`{"nodeId":"win","broker":"tcp://host:1883","collectors":["ports","memory"]}`), ".")
	if err != nil || len(selectedCounters(c.Enabled)) != 0 {
		t.Fatal(c, err)
	}
}

func TestPerformance(t *testing.T) {
	m := metrics.Fields{"cpu": metrics.Fields{"cores": 3}}
	applyCounters(m, readings{
		"diskIo.readBytesPerSec":  {"0 C:": 0, "10 E:": 2048.1234, "2 D:": 1234},
		"diskIo.writeBytesPerSec": {"0 C:": 456, "2 D:": math.NaN()},
		"diskIo.iops":             {"0 C:": 100.567, "2 D:": -2, "1": 0, "总计": 100.5},
		"cpu.perCoreUsagePercent": {"0,1": 50, "0,0": 5.56, "1,0": 200, "0,_Total": 40, "_Total": 40},
		"cpu.irqPercent":          {"": 1.25}, "load": {"": 0},
	}, true)
	disks := m["diskIo"].([]metrics.Fields)
	if len(disks) != 4 ||
		disks[0]["device"] != "0 C:" || disks[1]["device"] != "1" ||
		disks[2]["device"] != "2 D:" || disks[3]["device"] != "10 E:" {
		t.Fatal("expected numeric disk sort order:", disks)
	}
	if disks[0]["iops"] != 100.57 || disks[0]["totalBytesPerSec"] != 456.0 || disks[2]["totalBytesPerSec"] != nil || disks[2]["iops"] != nil || disks[1]["iops"] != 0.0 || disks[3]["readBytesPerSec"] != 2048.12 {
		t.Fatal(disks)
	}
	cpu := m["cpu"].(metrics.Fields)
	if !reflect.DeepEqual(cpu["perCoreUsagePercent"], []float64{5.6, 50, 100}) || cpu["irqPercent"] != 1.3 || m["load"].(metrics.Fields)["processorQueueLength"] != 0 {
		t.Fatal(m)
	}
	mem := metrics.Fields{}
	pageTotals{}.apply(mem, 4096)
	if len(mem) != 0 {
		t.Fatal(mem)
	}
	pageTotals{1024, 256}.apply(mem, 4096)
	if mem["swapFreeBytes"] != uint64(3145728) || mem["swapUsagePercent"] != 25.0 {
		t.Fatal(mem)
	}
}

func TestIncompleteCPUReadings(t *testing.T) {
	for _, values := range []counterValues{
		{"0,0": 10, "0,2": 30},
		{"0,0": 10, "0,1": 20},
		{"0,0": 10, "2,0": 20, "2,1": 30},
		{"0": 10, "1": -1, "2": 30},
	} {
		cpu := metrics.Fields{"cores": 3, "usagePercent": 30}
		applyCounters(metrics.Fields{"cpu": cpu}, readings{"cpu.perCoreUsagePercent": values}, true)
		if cpu["perCoreUsagePercent"] != nil || cpu["usagePercent"] != 30 {
			t.Fatal(cpu)
		}
	}
}
