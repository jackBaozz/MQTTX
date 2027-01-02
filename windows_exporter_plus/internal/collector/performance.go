package collector

import (
	"math"
	"sort"
	"strconv"
	"strings"

	"mqttx/windows_exporter_plus/internal/metrics"
)

type counterSpec struct {
	key, path string
	array     bool
}
type counterValues map[string]float64
type readings map[string]counterValues

func selectedCounters(on map[string]bool) []counterSpec {
	var specs []counterSpec
	for _, spec := range []counterSpec{
		{"diskIo.readBytesPerSec", `\PhysicalDisk(*)\Disk Read Bytes/sec`, true},
		{"diskIo.writeBytesPerSec", `\PhysicalDisk(*)\Disk Write Bytes/sec`, true},
		{"diskIo.iops", `\PhysicalDisk(*)\Disk Transfers/sec`, true},
		{"load", `\System\Processor Queue Length`, false},
		{"cpu.perCoreUsagePercent", `\Processor Information(*)\% Processor Time`, true},
		{"cpu.irqPercent", `\Processor Information(_Total)\% Interrupt Time`, false},
	} {
		if on[spec.key] {
			specs = append(specs, spec)
		}
	}
	return specs
}

func validCounter(v float64) bool { return v >= 0 && !math.IsInf(v, 0) && !math.IsNaN(v) }

func round2(v float64) float64 { return math.Round(v*100) / 100 }

func diskDeviceNumber(name string) (int, bool) {
	end := 0
	for end < len(name) && name[end] >= '0' && name[end] <= '9' {
		end++
	}
	if end == 0 {
		return 0, false
	}
	n, err := strconv.Atoi(name[:end])
	return n, err == nil
}

func diskMetrics(r readings, total bool) []metrics.Fields {
	devices := make(map[string]metrics.Fields)
	for _, key := range []string{"readBytesPerSec", "writeBytesPerSec", "iops"} {
		for device, v := range r["diskIo."+key] {
			device = strings.TrimSpace(device)
			// A physical disk instance begins with the disk number, even on localized systems.
			if device == "" || device[0] < '0' || device[0] > '9' || !validCounter(v) {
				continue
			}
			if devices[device] == nil {
				devices[device] = metrics.Fields{"device": device}
			}
			devices[device][key] = round2(v)
		}
	}
	names := make([]string, 0, len(devices))
	for name := range devices {
		names = append(names, name)
	}
	sort.Slice(names, func(i, j int) bool {
		ni, oki := diskDeviceNumber(names[i])
		nj, okj := diskDeviceNumber(names[j])
		if oki && okj && ni != nj {
			return ni < nj
		}
		return names[i] < names[j]
	})
	var out []metrics.Fields
	for _, name := range names {
		d := devices[name]
		read, hasRead := d["readBytesPerSec"].(float64)
		write, hasWrite := d["writeBytesPerSec"].(float64)
		if total && hasRead && hasWrite {
			d["totalBytesPerSec"] = round2(read + write)
		}
		out = append(out, d)
		if len(out) == 256 {
			break
		}
	}
	return out
}

func perCore(values counterValues) []float64 {
	type core struct {
		group, index int
		value        float64
	}
	var cores []core
	for name, v := range values {
		group, id, ok := strings.Cut(name, ",")
		if !ok {
			group, id = "0", name
		}
		g, errG := strconv.Atoi(group)
		i, errI := strconv.Atoi(id)
		if errG != nil || errI != nil || g < 0 || i < 0 || !validCounter(v) {
			continue
		}
		cores = append(cores, core{g, i, math.Round(math.Min(100, v)*10) / 10})
	}
	sort.Slice(cores, func(i, j int) bool {
		a, b := cores[i], cores[j]
		if a.group != b.group {
			return a.group < b.group
		}
		return a.index < b.index
	})
	var out []float64
	group, nextIndex := 0, 0
	for _, c := range cores {
		if c.group != group {
			if c.group != group+1 || nextIndex == 0 {
				return nil
			}
			group, nextIndex = c.group, 0
		}
		// v1 identifies each CPU only by its position. Never compress holes.
		if c.index != nextIndex {
			return nil
		}
		nextIndex++
		out = append(out, c.value)
	}
	return out
}

func applyCounters(m metrics.Fields, r readings, total bool) {
	if disks := diskMetrics(r, total); len(disks) > 0 {
		m["diskIo"] = disks
	}
	if q, ok := r["load"][""]; ok && validCounter(q) {
		m["load"] = metrics.Fields{"load1": 0, "load5": 0, "load15": 0, "processorQueueLength": int(q)}
	}
	if cpu, ok := m["cpu"].(metrics.Fields); ok {
		if irq, ok := r["cpu.irqPercent"][""]; ok && validCounter(irq) {
			cpu["irqPercent"] = math.Round(math.Min(irq, 100)*10) / 10
		}
		expected, _ := cpu["cores"].(int)
		if cores := perCore(r["cpu.perCoreUsagePercent"]); len(cores) > 0 && len(cores) == expected {
			cpu["perCoreUsagePercent"] = cores
		}
	}
}

type pageTotals struct{ total, used uint64 }

func (v pageTotals) apply(memory metrics.Fields, pageSize uint64) {
	if v.total == 0 || v.used > v.total {
		return
	}
	memory["swapTotalBytes"] = v.total * pageSize
	memory["swapUsedBytes"] = v.used * pageSize
	memory["swapFreeBytes"] = (v.total - v.used) * pageSize
	memory["swapUsagePercent"] = metrics.Percent(v.used, v.total)
}
