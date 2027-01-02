package collector

import (
	"bytes"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"mqttx/windows_exporter_plus/internal/metrics"
)

const (
	maxGPUs  = 32
	mibBytes = 1024 * 1024
)

var (
	virtualAdapterPatterns = []string{
		"microsoft basic display",
		"microsoft remote display",
		"hyper-v video",
		"vmware svga",
		"virtualbox",
		"citrix",
		"parsec",
		"aspeed",
		"matrox",
		"qxl",
		"red hat",
		"standard vga",
		"rdpdd",
		"orayidddriver",
		"iddsampledriver",
		"luminoncore",
		"bochs",
		"cirrus",
	}
	pciBusPattern = regexp.MustCompile(`^([0-9a-f]+):([0-9a-f]{2}:[0-9a-f]{2}\.[0-9a-f])$`)
	wddmEnginePat = regexp.MustCompile(`(?i)luid_(0x[0-9a-f]+_0x[0-9a-f]+).*engtype_(.+)$`)
	wddmMemoryPat = regexp.MustCompile(`(?i)luid_(0x[0-9a-f]+_0x[0-9a-f]+)`)
	nvidiaSmiArgs = []string{
		"--query-gpu=index,uuid,pci.bus_id,name,driver_version,utilization.gpu,utilization.memory,memory.total,memory.used,memory.free,temperature.gpu,power.draw,power.limit,fan.speed,clocks.current.graphics,clocks.current.memory",
		"--format=csv,noheader,nounits",
	}
)

type gpuMetric struct {
	index                    int
	name                     string
	vendor                   string
	uuid                     string
	pciBusId                 string
	driverVersion            string
	usagePercent             *float64
	memoryUtilizationPercent *float64
	memoryTotalBytes         *uint64
	memoryUsedBytes          *uint64
	memoryFreeBytes          *uint64
	memoryUsagePercent       *float64
	temperatureC             *float64
	powerDrawW               *float64
	powerLimitW              *float64
	fanSpeedPercent          *float64
	clockGraphicsMhz         *int
	clockMemoryMhz           *int
}

type wddmPerf struct {
	luid          string
	utilization   *float64
	dedicatedUsed *uint64
}

func floatPtr(v float64) *float64 { return &v }
func uint64Ptr(v uint64) *uint64  { return &v }
func intPtr(v int) *int           { return &v }

type cappedBuffer struct {
	buf        bytes.Buffer
	limit      int
	truncated  bool
	onOverflow func()
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	remain := b.limit - b.buf.Len()
	if remain > 0 {
		if len(p) <= remain {
			b.buf.Write(p)
			return len(p), nil
		}
		b.buf.Write(p[:remain])
	}
	if !b.truncated {
		b.truncated = true
		if b.onOverflow != nil {
			b.onOverflow()
		}
	}
	return len(p), nil
}

func cleanRegAdapterName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(s, "@") {
		_, after, ok := strings.Cut(s, ";")
		if !ok {
			return ""
		}
		return strings.TrimSpace(after)
	}
	return s
}

func videoDeviceIndex(name string) (int, bool) {
	const prefix = `\device\video`
	lower := strings.ToLower(name)
	if !strings.HasPrefix(lower, prefix) {
		return 0, false
	}
	n, err := strconv.Atoi(lower[len(prefix):])
	if err != nil || n < 0 {
		return 0, false
	}
	return n, true
}

func sortVideoDeviceNames(names []string) {
	sort.Slice(names, func(i, j int) bool {
		ni, oki := videoDeviceIndex(names[i])
		nj, okj := videoDeviceIndex(names[j])
		if oki && okj && ni != nj {
			return ni < nj
		}
		if oki != okj {
			return oki
		}
		li, lj := strings.ToLower(names[i]), strings.ToLower(names[j])
		if li != lj {
			return li < lj
		}
		return names[i] < names[j]
	})
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }

func clampFloat(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func isVirtualDisplayAdapter(name, vendor string) bool {
	combined := strings.ToLower(name + " " + vendor)
	for _, pattern := range virtualAdapterPatterns {
		if strings.Contains(combined, pattern) {
			return true
		}
	}
	return false
}

func normalizeGpuVendor(raw, name string) string {
	text := strings.ToLower(raw + " " + name)
	if strings.TrimSpace(text) == "" {
		return ""
	}
	if strings.Contains(text, "nvidia") || strings.Contains(text, "0x10de") {
		return "NVIDIA"
	}
	if strings.Contains(text, "amd") ||
		strings.Contains(text, "advanced micro devices") ||
		strings.Contains(text, "ati ") ||
		strings.Contains(text, "radeon") ||
		strings.Contains(text, "0x1002") {
		return "AMD"
	}
	if strings.Contains(text, "intel") || strings.Contains(text, "0x8086") {
		return "Intel"
	}
	if strings.Contains(text, "apple") {
		return "Apple"
	}
	if strings.Contains(text, "moore threads") || strings.Contains(text, "0x1ed5") {
		return "Moore Threads"
	}
	if strings.Contains(text, "huawei") || strings.Contains(text, "ascend") || strings.Contains(text, "0x19e5") {
		return "Huawei"
	}
	return strings.TrimSpace(raw)
}

func normalizePciBusId(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return ""
	}
	m := pciBusPattern.FindStringSubmatch(trimmed)
	if m == nil {
		return trimmed
	}
	domain := strings.TrimLeft(m[1], "0")
	if domain == "" {
		domain = "0"
	}
	return domain + ":" + m[2]
}

func isNvidiaGpu(gpu gpuMetric) bool {
	return strings.ToLower(gpu.vendor) == "nvidia" || strings.Contains(strings.ToLower(gpu.name), "nvidia")
}

func isGpuSentinel(lower string) bool {
	switch lower {
	case "[n/a]", "n/a", "[not supported]", "not supported", "[unknown error]", "err!":
		return true
	}
	return false
}

func parseOptionalGpuString(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || isGpuSentinel(strings.ToLower(trimmed)) {
		return ""
	}
	return trimmed
}

func parseOptionalGpuNumber(raw string) (float64, bool) {
	s := parseOptionalGpuString(raw)
	if s == "" {
		return 0, false
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, false
	}
	return v, true
}

func computeGpuMemoryDerived(g *gpuMetric) {
	if g.memoryTotalBytes == nil || *g.memoryTotalBytes == 0 || g.memoryUsedBytes == nil {
		return
	}
	if g.memoryFreeBytes == nil {
		if *g.memoryUsedBytes >= *g.memoryTotalBytes {
			g.memoryFreeBytes = uint64Ptr(0)
		} else {
			g.memoryFreeBytes = uint64Ptr(*g.memoryTotalBytes - *g.memoryUsedBytes)
		}
	}
	used := *g.memoryUsedBytes
	if used > *g.memoryTotalBytes {
		used = *g.memoryTotalBytes
	}
	g.memoryUsagePercent = floatPtr(clampFloat(metrics.Percent(used, *g.memoryTotalBytes), 0, 100))
}

func colAt(cols []string, i int) string {
	if i >= len(cols) {
		return ""
	}
	return cols[i]
}

func parseNvidiaSmiCSV(output string) []gpuMetric {
	if strings.TrimSpace(output) == "" {
		return nil
	}
	var gpus []gpuMetric
	lines := strings.Split(output, "\n")
	for _, raw := range lines {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(strings.ToLower(line), "nvidia-smi") {
			continue
		}
		cols := strings.Split(line, ",")
		if len(cols) < 4 {
			continue
		}
		idxVal, ok := parseOptionalGpuNumber(colAt(cols, 0))
		if !ok || idxVal < 0 {
			continue
		}
		name := parseOptionalGpuString(colAt(cols, 3))
		if name == "" {
			continue
		}
		g := gpuMetric{
			index:         int(math.Floor(idxVal)),
			name:          name,
			vendor:        "NVIDIA",
			uuid:          parseOptionalGpuString(colAt(cols, 1)),
			pciBusId:      parseOptionalGpuString(colAt(cols, 2)),
			driverVersion: parseOptionalGpuString(colAt(cols, 4)),
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 5)); ok && v >= 0 {
			g.usagePercent = floatPtr(clampFloat(round1(v), 0, 100))
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 6)); ok && v >= 0 {
			g.memoryUtilizationPercent = floatPtr(clampFloat(round1(v), 0, 100))
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 7)); ok && v >= 0 {
			g.memoryTotalBytes = uint64Ptr(uint64(math.Round(v * mibBytes)))
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 8)); ok && v >= 0 {
			g.memoryUsedBytes = uint64Ptr(uint64(math.Round(v * mibBytes)))
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 9)); ok && v >= 0 {
			g.memoryFreeBytes = uint64Ptr(uint64(math.Round(v * mibBytes)))
		}
		computeGpuMemoryDerived(&g)
		if v, ok := parseOptionalGpuNumber(colAt(cols, 10)); ok && v >= -50 && v <= 200 {
			g.temperatureC = floatPtr(round1(v))
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 11)); ok && v >= 0 {
			g.powerDrawW = floatPtr(round1(v))
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 12)); ok && v >= 0 {
			g.powerLimitW = floatPtr(round1(v))
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 13)); ok && v >= 0 {
			g.fanSpeedPercent = floatPtr(clampFloat(round1(v), 0, 100))
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 14)); ok && v >= 0 {
			g.clockGraphicsMhz = intPtr(int(math.Round(v)))
		}
		if v, ok := parseOptionalGpuNumber(colAt(cols, 15)); ok && v >= 0 {
			g.clockMemoryMhz = intPtr(int(math.Round(v)))
		}
		gpus = append(gpus, g)
	}
	sort.Slice(gpus, func(i, j int) bool {
		return gpus[i].index < gpus[j].index
	})
	return gpus
}

func parseWddmGpuCounters(engine, mem counterValues) []wddmPerf {
	engByLuidType := map[string]float64{}
	for name, v := range engine {
		if !validCounter(v) {
			continue
		}
		m := wddmEnginePat.FindStringSubmatch(name)
		if m == nil {
			continue
		}
		engType := strings.ToLower(strings.TrimSpace(m[2]))
		if engType == "" {
			continue
		}
		key := strings.ToLower(m[1]) + "|" + engType
		engByLuidType[key] += v
	}
	utilByLuid := map[string]float64{}
	for key, sum := range engByLuidType {
		luid, _, _ := strings.Cut(key, "|")
		u := clampFloat(round1(sum), 0, 100)
		if cur, exists := utilByLuid[luid]; !exists || u > cur {
			utilByLuid[luid] = u
		}
	}
	memByLuid := map[string]uint64{}
	for name, v := range mem {
		if !validCounter(v) {
			continue
		}
		m := wddmMemoryPat.FindStringSubmatch(name)
		if m == nil {
			continue
		}
		luid := strings.ToLower(m[1])
		memByLuid[luid] += uint64(math.Round(v))
	}
	seen := map[string]bool{}
	for luid := range utilByLuid {
		seen[luid] = true
	}
	for luid := range memByLuid {
		seen[luid] = true
	}
	if len(seen) == 0 {
		return nil
	}
	luids := make([]string, 0, len(seen))
	for luid := range seen {
		luids = append(luids, luid)
	}
	sort.Strings(luids)
	out := make([]wddmPerf, 0, len(luids))
	for _, luid := range luids {
		p := wddmPerf{luid: luid}
		if u, ok := utilByLuid[luid]; ok {
			p.utilization = floatPtr(u)
		}
		if d, ok := memByLuid[luid]; ok {
			p.dedicatedUsed = uint64Ptr(d)
		}
		out = append(out, p)
	}
	return out
}

func shouldSampleWddm(primary, regGpus []gpuMetric) bool {
	return len(primary) == 0 && len(regGpus) == 1 && !isNvidiaGpu(regGpus[0])
}

// Only attach WDDM perf counters when the entire host has a single non-NVIDIA GPU.
func attachWddmPerf(secondary []gpuMetric, perf []wddmPerf) {
	if len(secondary) != 1 || isNvidiaGpu(secondary[0]) || len(perf) == 0 {
		return
	}
	var matched *wddmPerf
	if len(perf) == 1 {
		matched = &perf[0]
	} else {
		var dedicated []*wddmPerf
		for i := range perf {
			if perf[i].dedicatedUsed != nil && *perf[i].dedicatedUsed > 0 {
				dedicated = append(dedicated, &perf[i])
			}
		}
		if len(dedicated) == 1 {
			matched = dedicated[0]
		}
	}
	if matched == nil {
		return
	}
	g := &secondary[0]
	if matched.utilization != nil {
		g.usagePercent = floatPtr(clampFloat(round1(*matched.utilization), 0, 100))
	}
	if matched.dedicatedUsed != nil {
		g.memoryUsedBytes = uint64Ptr(*matched.dedicatedUsed)
	}
	computeGpuMemoryDerived(g)
}

func mergeGpuLists(primary, secondary []gpuMetric) []gpuMetric {
	result := make([]gpuMetric, 0, len(primary)+len(secondary))
	seenBus := map[string]bool{}
	usedIdx := map[int]bool{}
	for _, g := range primary {
		if len(result) >= maxGPUs {
			break
		}
		result = append(result, g)
		usedIdx[g.index] = true
		if bus := normalizePciBusId(g.pciBusId); bus != "" {
			seenBus[bus] = true
		}
	}
	nextIdx := 0
	allocIdx := func(preferred int) int {
		if preferred >= 0 && !usedIdx[preferred] {
			usedIdx[preferred] = true
			return preferred
		}
		for usedIdx[nextIdx] {
			nextIdx++
		}
		usedIdx[nextIdx] = true
		return nextIdx
	}
	for _, g := range secondary {
		if len(result) >= maxGPUs {
			break
		}
		if len(primary) > 0 && isNvidiaGpu(g) {
			continue
		}
		if bus := normalizePciBusId(g.pciBusId); bus != "" {
			if seenBus[bus] {
				continue
			}
			seenBus[bus] = true
		}
		g.index = allocIdx(g.index)
		result = append(result, g)
	}
	return result
}

func (g gpuMetric) toFields(on map[string]bool) metrics.Fields {
	v := metrics.Fields{
		"index": g.index,
		"name":  g.name,
	}
	if g.vendor != "" {
		v["vendor"] = g.vendor
	}
	if g.usagePercent != nil {
		v["usagePercent"] = *g.usagePercent
	}
	if on["gpus.identity"] {
		if g.uuid != "" {
			v["uuid"] = g.uuid
		}
		if g.pciBusId != "" {
			v["pciBusId"] = g.pciBusId
		}
		if g.driverVersion != "" {
			v["driverVersion"] = g.driverVersion
		}
	}
	if on["gpus.memory"] {
		if g.memoryUtilizationPercent != nil {
			v["memoryUtilizationPercent"] = *g.memoryUtilizationPercent
		}
		if g.memoryTotalBytes != nil {
			v["memoryTotalBytes"] = *g.memoryTotalBytes
		}
		if g.memoryUsedBytes != nil {
			v["memoryUsedBytes"] = *g.memoryUsedBytes
		}
		if g.memoryFreeBytes != nil {
			v["memoryFreeBytes"] = *g.memoryFreeBytes
		}
		if g.memoryUsagePercent != nil {
			v["memoryUsagePercent"] = *g.memoryUsagePercent
		}
	}
	if on["gpus.temperature"] && g.temperatureC != nil {
		v["temperatureC"] = *g.temperatureC
	}
	if on["gpus.power"] {
		if g.powerDrawW != nil {
			v["powerDrawW"] = *g.powerDrawW
		}
		if g.powerLimitW != nil {
			v["powerLimitW"] = *g.powerLimitW
		}
	}
	if on["gpus.fan"] && g.fanSpeedPercent != nil {
		v["fanSpeedPercent"] = *g.fanSpeedPercent
	}
	if on["gpus.clocks"] {
		if g.clockGraphicsMhz != nil {
			v["clockGraphicsMhz"] = *g.clockGraphicsMhz
		}
		if g.clockMemoryMhz != nil {
			v["clockMemoryMhz"] = *g.clockMemoryMhz
		}
	}
	return v
}
