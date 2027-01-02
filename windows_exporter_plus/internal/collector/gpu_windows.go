//go:build windows && amd64

package collector

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/windows/registry"

	"mqttx/windows_exporter_plus/internal/metrics"
)

const (
	nvidiaProbeInterval  = 5 * time.Minute
	nvidiaRetryCooldown  = 60 * time.Second
	nvidiaCommandTimeout = 4 * time.Second
	nvidiaMaxOutputBytes = 1 << 20
	nvidiaMaxStderrBytes = 2048
	displayClassKeyPath  = `SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}`
	videoDeviceMapPath   = `HARDWARE\DEVICEMAP\VIDEO`
)

type gpuSampler struct {
	nvidiaPath    string
	nvidiaProbeAt time.Time
	nvidiaRetryAt time.Time
	adapters      cache[[]gpuMetric]
	wddm          performanceQuery
	wddmPrimed    bool
}

func newGpuSampler() gpuSampler {
	return gpuSampler{
		wddm: performanceQuery{
			specs: []counterSpec{
				{key: "gpu.engine", path: `\GPU Engine(*)\Utilization Percentage`, array: true},
				{key: "gpu.memory", path: `\GPU Adapter Memory(*)\Dedicated Usage`, array: true},
			},
		},
	}
}

func (g *gpuSampler) close() {
	g.wddm.close()
	g.wddmPrimed = false
}

func resolveNvidiaSmi() string {
	var candidates []string
	if sysRoot := os.Getenv("SystemRoot"); sysRoot != "" {
		candidates = append(candidates, filepath.Join(sysRoot, "System32", "nvidia-smi.exe"))
	}
	if programFiles := os.Getenv("ProgramFiles"); programFiles != "" {
		candidates = append(candidates, filepath.Join(programFiles, "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe"))
	}
	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c
		}
	}
	return ""
}

func firstNonEmptyLine(s string) string {
	for _, raw := range strings.Split(s, "\n") {
		if line := strings.TrimSpace(strings.TrimSuffix(raw, "\r")); line != "" {
			return line
		}
	}
	return ""
}

func readNvidiaGpus(ctx context.Context, exe string) ([]gpuMetric, error) {
	tctx, cancel := context.WithTimeout(ctx, nvidiaCommandTimeout)
	defer cancel()
	cmd := exec.CommandContext(tctx, exe, nvidiaSmiArgs...)
	cmd.WaitDelay = time.Second
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out := &cappedBuffer{limit: nvidiaMaxOutputBytes, onOverflow: cancel}
	errBuf := &cappedBuffer{limit: nvidiaMaxStderrBytes}
	cmd.Stdout = out
	cmd.Stderr = errBuf
	err := cmd.Run()
	if out.truncated {
		return nil, errors.New("nvidia-smi output exceeded limit")
	}
	if err != nil {
		if msg := firstNonEmptyLine(errBuf.buf.String()); msg != "" {
			return nil, fmt.Errorf("%w: %s", err, msg)
		}
		return nil, err
	}
	return parseNvidiaSmiCSV(out.buf.String()), nil
}

func readRegBytes(k registry.Key, name string) (uint64, bool) {
	if v, _, err := k.GetIntegerValue(name); err == nil && v > 0 {
		return v, true
	}
	b, valType, err := k.GetBinaryValue(name)
	if err != nil || valType != registry.BINARY {
		return 0, false
	}
	if len(b) >= 8 {
		if v := binary.LittleEndian.Uint64(b[:8]); v > 0 {
			return v, true
		}
	} else if len(b) >= 4 {
		if v := uint64(binary.LittleEndian.Uint32(b[:4])); v > 0 {
			return v, true
		}
	}
	return 0, false
}

func readRegAdapter(k registry.Key) (name, provider, driver, infPath string, vram uint64) {
	if s, _, err := k.GetStringValue("DriverDesc"); err == nil {
		name = cleanRegAdapterName(s)
	}
	if name == "" {
		if s, _, err := k.GetStringValue("Device Description"); err == nil {
			name = cleanRegAdapterName(s)
		}
	}
	if name == "" {
		if s, _, err := k.GetStringValue("HardwareInformation.AdapterString"); err == nil {
			name = cleanRegAdapterName(s)
		} else if b, _, err := k.GetBinaryValue("HardwareInformation.AdapterString"); err == nil && len(b) >= 2 {
			u16 := make([]uint16, 0, len(b)/2)
			for i := 0; i+1 < len(b); i += 2 {
				ch := binary.LittleEndian.Uint16(b[i : i+2])
				if ch == 0 {
					break
				}
				u16 = append(u16, ch)
			}
			name = cleanRegAdapterName(syscall.UTF16ToString(u16))
		}
	}
	if s, _, err := k.GetStringValue("ProviderName"); err == nil {
		provider = strings.TrimSpace(s)
	}
	if s, _, err := k.GetStringValue("DriverVersion"); err == nil {
		driver = strings.TrimSpace(s)
	}
	if s, _, err := k.GetStringValue("InfPath"); err == nil {
		infPath = strings.TrimSpace(s)
	}
	if v, ok := readRegBytes(k, "HardwareInformation.qwMemorySize"); ok {
		vram = v
	} else if v, ok := readRegBytes(k, "HardwareInformation.MemorySize"); ok {
		vram = v
	}
	return name, provider, driver, infPath, vram
}

func isFourDigitSubkey(name string) bool {
	if len(name) != 4 {
		return false
	}
	for i := 0; i < 4; i++ {
		if name[i] < '0' || name[i] > '9' {
			return false
		}
	}
	return true
}

func stripRegistryMachinePrefix(raw string) (string, bool) {
	const prefix = `\registry\machine\`
	lower := strings.ToLower(strings.TrimSpace(raw))
	if !strings.HasPrefix(lower, prefix) {
		return "", false
	}
	return strings.TrimSpace(raw)[len(prefix):], true
}

func videoBaseKey(relPath string) string {
	idx := strings.LastIndex(relPath, `\`)
	if idx > 0 {
		suffix := relPath[idx+1:]
		if isFourDigitSubkey(suffix) {
			return strings.ToLower(relPath[:idx])
		}
	}
	return strings.ToLower(relPath)
}

func readRegistryGpus() ([]gpuMetric, error) {
	classEntries := make([]gpuMetric, 0)
	classByName := map[string]gpuMetric{}

	classKey, classErr := registry.OpenKey(registry.LOCAL_MACHINE, displayClassKeyPath, registry.ENUMERATE_SUB_KEYS|registry.QUERY_VALUE)
	if classErr == nil {
		defer classKey.Close()
		names, err := classKey.ReadSubKeyNames(-1)
		if err == nil {
			sort.Strings(names)
			for _, sub := range names {
				if !isFourDigitSubkey(sub) {
					continue
				}
				sk, err := registry.OpenKey(classKey, sub, registry.QUERY_VALUE)
				if err != nil {
					continue
				}
				name, provider, driver, infPath, vram := readRegAdapter(sk)
				sk.Close()
				if name == "" || (driver == "" && infPath == "") {
					continue
				}
				vendor := normalizeGpuVendor(provider, name)
				if isVirtualDisplayAdapter(name, vendor) {
					continue
				}
				g := gpuMetric{
					index:         len(classEntries),
					name:          name,
					vendor:        vendor,
					driverVersion: driver,
				}
				if vram > 0 {
					g.memoryTotalBytes = uint64Ptr(vram)
				}
				classEntries = append(classEntries, g)
				key := strings.ToLower(name)
				if _, exists := classByName[key]; !exists {
					classByName[key] = g
				}
			}
		}
	}

	activeEntries := make([]gpuMetric, 0)
	devMapKey, devErr := registry.OpenKey(registry.LOCAL_MACHINE, videoDeviceMapPath, registry.QUERY_VALUE)
	if devErr == nil {
		defer devMapKey.Close()
		valueNames, err := devMapKey.ReadValueNames(-1)
		if err == nil {
			sortVideoDeviceNames(valueNames)
			seenBase := map[string]bool{}
			for _, vn := range valueNames {
				if !strings.HasPrefix(strings.ToLower(vn), `\device\video`) {
					continue
				}
				rawTarget, _, err := devMapKey.GetStringValue(vn)
				if err != nil {
					continue
				}
				relPath, ok := stripRegistryMachinePrefix(rawTarget)
				if !ok {
					continue
				}
				base := videoBaseKey(relPath)
				if seenBase[base] {
					continue
				}
				vk, err := registry.OpenKey(registry.LOCAL_MACHINE, relPath, registry.QUERY_VALUE)
				if err != nil {
					continue
				}
				name, provider, driver, _, vram := readRegAdapter(vk)
				vk.Close()
				if name == "" {
					continue
				}
				seenBase[base] = true
				vendor := normalizeGpuVendor(provider, name)
				if cls, ok := classByName[strings.ToLower(name)]; ok {
					if vendor == "" {
						vendor = cls.vendor
					}
					if driver == "" {
						driver = cls.driverVersion
					}
					if vram == 0 && cls.memoryTotalBytes != nil {
						vram = *cls.memoryTotalBytes
					}
				}
				if isVirtualDisplayAdapter(name, vendor) {
					continue
				}
				g := gpuMetric{
					index:         len(activeEntries),
					name:          name,
					vendor:        vendor,
					driverVersion: driver,
				}
				if vram > 0 {
					g.memoryTotalBytes = uint64Ptr(vram)
				}
				activeEntries = append(activeEntries, g)
			}
		}
	}

	if len(activeEntries) > 0 {
		return activeEntries, nil
	}
	if len(classEntries) > 0 {
		return classEntries, nil
	}
	if classErr != nil && devErr != nil {
		return nil, classErr
	}
	return nil, nil
}

func noopReport(string, error) {}

// prime inspects GPU paths and registry adapters without spawning nvidia-smi.exe.
// It opens and primes WDDM PDH counters only when the host has a single non-NVIDIA GPU.
func (g *gpuSampler) prime(now time.Time, report func(string, error)) {
	if g.nvidiaPath == "" && !now.Before(g.nvidiaProbeAt) {
		g.nvidiaPath = resolveNvidiaSmi()
		if g.nvidiaPath == "" {
			g.nvidiaProbeAt = now.Add(nvidiaProbeInterval)
		}
	}
	regGpus, err := g.adapters.get(now, 30*time.Second, readRegistryGpus)
	report("gpus.adapters", err)
	if g.nvidiaPath == "" && shouldSampleWddm(nil, regGpus) {
		if g.wddm.query == 0 {
			g.wddmPrimed = false
		}
		if !g.wddmPrimed {
			g.wddm.sample(noopReport, true)
			if len(g.wddm.handles) > 0 {
				g.wddmPrimed = true
			}
		}
	}
}

func (g *gpuSampler) collect(ctx context.Context, now time.Time, on map[string]bool, report func(string, error)) []metrics.Fields {
	var primary []gpuMetric
	if g.nvidiaPath == "" && !now.Before(g.nvidiaProbeAt) {
		g.nvidiaPath = resolveNvidiaSmi()
		if g.nvidiaPath == "" {
			g.nvidiaProbeAt = now.Add(nvidiaProbeInterval)
		}
	}
	if g.nvidiaPath != "" && !now.Before(g.nvidiaRetryAt) {
		gpus, err := readNvidiaGpus(ctx, g.nvidiaPath)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) || errors.Is(err, exec.ErrNotFound) {
				g.nvidiaPath = ""
				g.nvidiaProbeAt = now.Add(nvidiaProbeInterval)
			} else if ctx.Err() == nil {
				g.nvidiaRetryAt = now.Add(nvidiaRetryCooldown)
				report("gpus.nvidia", err)
			}
		} else {
			g.nvidiaRetryAt = time.Time{}
			report("gpus.nvidia", nil)
			primary = gpus
		}
	}

	regGpus, err := g.adapters.get(now, 30*time.Second, readRegistryGpus)
	report("gpus.adapters", err)

	secondary := make([]gpuMetric, 0, len(regGpus))
	for _, gpu := range regGpus {
		if len(primary) > 0 && isNvidiaGpu(gpu) {
			continue
		}
		secondary = append(secondary, gpu)
	}

	// Only open/sample WDDM GPU PDH counters when the entire host has a single non-NVIDIA GPU.
	if shouldSampleWddm(primary, regGpus) {
		if g.wddm.query == 0 {
			g.wddmPrimed = false
		}
		if !g.wddmPrimed {
			g.wddm.sample(noopReport, true)
			if len(g.wddm.handles) > 0 {
				g.wddmPrimed = true
			}
		} else {
			r := g.wddm.sample(noopReport, false)
			if g.wddm.query == 0 {
				g.wddmPrimed = false
			}
			perf := parseWddmGpuCounters(r["gpu.engine"], r["gpu.memory"])
			attachWddmPerf(secondary, perf)
		}
	}

	merged := mergeGpuLists(primary, secondary)
	if len(merged) == 0 {
		return nil
	}
	out := make([]metrics.Fields, 0, len(merged))
	for _, gpu := range merged {
		out = append(out, gpu.toFields(on))
	}
	return out
}
