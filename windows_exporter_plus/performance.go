package main

import (
	"math"
	"sort"
	"strconv"
	"strings"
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

func diskMetrics(r readings, total bool) []fields {
	devices := make(map[string]fields)
	for _, key := range []string{"readBytesPerSec", "writeBytesPerSec", "iops"} {
		for device, v := range r["diskIo."+key] {
			device = strings.TrimSpace(device)
			// A physical disk instance begins with the disk number, even on localized systems.
			if device == "" || device[0] < '0' || device[0] > '9' || !validCounter(v) {
				continue
			}
			if devices[device] == nil {
				devices[device] = fields{"device": device}
			}
			devices[device][key] = v
		}
	}
	names := make([]string, 0, len(devices))
	for name := range devices {
		names = append(names, name)
	}
	sort.Strings(names)
	var out []fields
	for _, name := range names {
		d := devices[name]
		read, hasRead := d["readBytesPerSec"].(float64)
		write, hasWrite := d["writeBytesPerSec"].(float64)
		if total && hasRead && hasWrite {
			d["totalBytesPerSec"] = read + write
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

func applyCounters(m fields, r readings, total bool) {
	if disks := diskMetrics(r, total); len(disks) > 0 {
		m["diskIo"] = disks
	}
	if q, ok := r["load"][""]; ok && validCounter(q) {
		m["load"] = fields{"load1": 0, "load5": 0, "load15": 0, "processorQueueLength": int(q)}
	}
	if cpu, ok := m["cpu"].(fields); ok {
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

func (v pageTotals) apply(memory fields, pageSize uint64) {
	if v.total == 0 || v.used > v.total {
		return
	}
	memory["swapTotalBytes"] = v.total * pageSize
	memory["swapUsedBytes"] = v.used * pageSize
	memory["swapFreeBytes"] = (v.total - v.used) * pageSize
	memory["swapUsagePercent"] = percent(v.used, v.total)
}
