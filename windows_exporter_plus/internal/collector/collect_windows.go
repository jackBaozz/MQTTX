//go:build windows && amd64

package collector

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"runtime"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"mqttx/windows_exporter_plus/internal/config"
	"mqttx/windows_exporter_plus/internal/metrics"
)

var (
	kernel                  = windows.NewLazySystemDLL("kernel32.dll")
	ipHelper                = windows.NewLazySystemDLL("iphlpapi.dll")
	getTimes                = kernel.NewProc("GetSystemTimes")
	getMemory               = kernel.NewProc("GlobalMemoryStatusEx")
	getActiveProcessorCount = kernel.NewProc("GetActiveProcessorCount")
	getPerformance          = windows.NewLazySystemDLL("psapi.dll").NewProc("GetPerformanceInfo")
	getInterface            = ipHelper.NewProc("GetIfEntry2")
)

const allProcessorGroups = 0xFFFF

func logicalCPUCount() int {
	if getActiveProcessorCount.Find() == nil {
		if r, _, _ := getActiveProcessorCount.Call(allProcessorGroups); uint32(r) > 0 {
			return int(uint32(r))
		}
	}
	return runtime.NumCPU()
}

type Sampler struct {
	config        config.Config
	host, version string
	prevCPU       *metrics.CPUTimes
	cpuMeta       metrics.Fields
	perf          performanceQuery
	gpu           gpuSampler
	prevNet       map[uint64]netSample
	adapters      cache[[]adapter]
	disks         cache[[]metrics.Fields]
	endpoints     endpointSampler
	failures      map[string]bool
}

func New(c config.Config) *Sampler {
	v := windows.RtlGetVersion()
	host, err := os.Hostname()
	if err != nil || host == "" {
		host = c.NodeID
	}
	return &Sampler{
		cpuMeta:   cpuMetadata(c.Enabled),
		perf:      performanceQuery{specs: selectedCounters(c.Enabled)},
		gpu:       newGpuSampler(),
		endpoints: endpointSampler{read: readTable, lookup: lookupOwners},
		config:    c,
		host:      host,
		failures:  map[string]bool{},
		version:   fmt.Sprintf("%d.%d.%d", v.MajorVersion, v.MinorVersion, v.BuildNumber),
	}
}

func NewReady(ctx context.Context, c config.Config) *Sampler {
	s := New(c)
	s.perf.sample(s.report, true)
	if c.Enabled["cpu"] {
		if v, err := readCPU(); err == nil {
			s.prevCPU = &v
		}
	}
	if c.Enabled["network"] {
		s.network(metrics.Fields{})
	}
	if c.Enabled["gpus"] {
		s.gpu.prime(time.Now(), s.report)
	}
	var warmup time.Duration
	if len(s.perf.handles) > 0 || s.gpu.wddmPrimed {
		warmup = time.Second
	} else if c.Enabled["cpu"] || c.Enabled["network"] || c.Enabled["diskIo"] {
		warmup = 250 * time.Millisecond
	}
	if warmup > 0 && ctx.Err() == nil {
		timer := time.NewTimer(warmup)
		defer timer.Stop()
		select {
		case <-ctx.Done():
		case <-timer.C:
		}
	}
	return s
}

func (s *Sampler) Close() {
	s.perf.close()
	s.gpu.close()
}

func (s *Sampler) report(name string, err error) {
	if s.failures[name] == (err != nil) {
		return
	}
	s.failures[name] = err != nil
	if err != nil {
		log.Printf("WARN: %s unavailable: %v", name, err)
	} else {
		log.Printf("%s recovered", name)
	}
}

func (s *Sampler) Sample(ctx context.Context) metrics.Fields {
	now := time.Now()
	m := metrics.BaseMetrics(s.config.NodeID, s.config.Interval, now, s.host, s.version, int64(windows.DurationSinceBoot()/time.Second))
	on := s.config.Enabled
	if on["cpu"] {
		cur, err := readCPU()
		s.report("cpu", err)
		if err == nil {
			if s.prevCPU != nil {
				if cpu := metrics.CPUDelta(*s.prevCPU, cur, logicalCPUCount()); cpu != nil {
					for key, value := range s.cpuMeta {
						cpu[key] = value
					}
					for _, key := range []string{"userPercent", "systemPercent", "idlePercent"} {
						if !on["cpu."+key] {
							delete(cpu, key)
						}
					}
					m["cpu"] = cpu
				}
			}
			s.prevCPU = &cur
		}
	}
	applyCounters(m, s.perf.sample(s.report, false), on["diskIo.totalBytesPerSec"])
	if on["memory"] {
		v, err := readMemory()
		s.report("memory", err)
		if v != nil {
			if on["memory.swap"] {
				s.report("memory.swap", addPageFiles(v))
			}
			m["memory"] = v
		}
	}
	if on["processes"] {
		v, err := readProcesses()
		s.report("processes", err)
		if v != nil {
			if !on["processes.threads"] {
				delete(v, "threads")
			}
			m["processes"] = v
		}
	}
	if on["disks"] {
		v, err := s.disks.get(now, 30*time.Second, func() ([]metrics.Fields, error) { return readDisks(on["disks.fsType"]) })
		s.report("disks", err)
		if v != nil {
			m["disks"] = v
		}
	}
	if on["network"] {
		s.report("network", s.network(m))
	}
	if on["sockets"] || on["ports"] {
		s.endpoints.collect(time.Now(), on, m, s.report)
	}
	if on["gpus"] {
		if gpus := s.gpu.collect(ctx, time.Now(), on, s.report); len(gpus) > 0 {
			m["gpus"] = gpus
		}
	}
	return m
}

func readCPU() (metrics.CPUTimes, error) {
	if err := getTimes.Find(); err != nil {
		return metrics.CPUTimes{}, err
	}
	var v metrics.CPUTimes
	ok, _, err := getTimes.Call(uintptr(unsafe.Pointer(&v.Idle)), uintptr(unsafe.Pointer(&v.Kernel)), uintptr(unsafe.Pointer(&v.User)))
	if ok == 0 {
		return v, err
	}
	return v, nil
}

func readMemory() (metrics.Fields, error) {
	if err := getMemory.Find(); err != nil {
		return nil, err
	}
	// MEMORYSTATUSEX
	var v struct {
		size, load       uint32
		total, available uint64
		unused           [5]uint64
	}
	v.size = uint32(unsafe.Sizeof(v))
	ok, _, err := getMemory.Call(uintptr(unsafe.Pointer(&v)))
	if ok == 0 {
		return nil, err
	}
	m := metrics.Capacity(v.total, v.available)
	if m == nil {
		return nil, errors.New("invalid physical memory counters")
	}
	m["availableBytes"] = v.available
	return m, nil
}

func readProcesses() (metrics.Fields, error) {
	if err := getPerformance.Find(); err != nil {
		return nil, err
	}
	// PERFORMANCE_INFORMATION, with ten SIZE_T fields before the DWORD counts.
	var v struct {
		size                        uint32
		pages                       [10]uintptr
		handles, processes, threads uint32
	}
	v.size = uint32(unsafe.Sizeof(v))
	ok, _, err := getPerformance.Call(uintptr(unsafe.Pointer(&v)), uintptr(v.size))
	if ok == 0 {
		return nil, err
	}
	return metrics.Fields{"total": v.processes, "threads": v.threads}, nil
}

func readDisks(fsType bool) ([]metrics.Fields, error) {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil, err
	}
	out := make([]metrics.Fields, 0)
	var lastErr error
	for i := 0; i < 26; i++ {
		if mask&(1<<i) == 0 {
			continue
		}
		mount := string(rune('A'+i)) + ":"
		path, _ := windows.UTF16PtrFromString(mount + "\\")
		if windows.GetDriveType(path) != windows.DRIVE_FIXED {
			continue
		}
		var total, free uint64
		if err = windows.GetDiskFreeSpaceEx(path, &free, &total, nil); err != nil {
			lastErr = err
			continue
		}
		if v := metrics.Capacity(total, free); v != nil {
			v["mount"] = mount
			if fsType {
				var fs [64]uint16
				if windows.GetVolumeInformation(path, nil, 0, nil, nil, nil, &fs[0], uint32(len(fs))) == nil {
					v["fsType"] = windows.UTF16ToString(fs[:])
				}
			}
			out = append(out, v)
		} else {
			lastErr = errors.New("invalid disk counters")
		}
	}
	if len(out) == 0 && lastErr != nil {
		return nil, lastErr
	}
	return out, nil
}
