//go:build windows && amd64

package main

import (
	"errors"
	"fmt"
	"log"
	"os"
	"runtime"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel         = windows.NewLazySystemDLL("kernel32.dll")
	ipHelper       = windows.NewLazySystemDLL("iphlpapi.dll")
	getTimes       = kernel.NewProc("GetSystemTimes")
	getMemory      = kernel.NewProc("GlobalMemoryStatusEx")
	getPerformance = windows.NewLazySystemDLL("psapi.dll").NewProc("GetPerformanceInfo")
	getInterface   = ipHelper.NewProc("GetIfEntry2")
)

type sampler struct {
	config        config
	host, version string
	prevCPU       *cpuTimes
	cpuMeta       fields
	perf          performanceQuery
	prevNet       map[uint64]netSample
	adapters      cache[[]adapter]
	disks         cache[[]fields]
	endpoints     endpointSampler
	failures      map[string]bool
}

func newSampler(c config) *sampler {
	v := windows.RtlGetVersion()
	host, err := os.Hostname()
	if err != nil || host == "" {
		host = c.NodeID
	}
	return &sampler{
		cpuMeta: cpuMetadata(c.enabled), perf: performanceQuery{specs: selectedCounters(c.enabled)},
		endpoints: endpointSampler{read: readTable, lookup: lookupOwners},
		config:    c, host: host, failures: map[string]bool{},
		version: fmt.Sprintf("%d.%d.%d", v.MajorVersion, v.MinorVersion, v.BuildNumber),
	}
}

func (s *sampler) report(name string, err error) {
	if s.failures[name] == (err != nil) {
		return
	}
	s.failures[name] = err != nil
	if err != nil {
		log.Printf("%s unavailable: %v", name, err)
	} else {
		log.Printf("%s recovered", name)
	}
}

func (s *sampler) sample() fields {
	now := time.Now()
	m := baseMetrics(s.config, now, s.host, s.version, int64(windows.DurationSinceBoot()/time.Second))
	on := s.config.enabled
	if on["cpu"] {
		cur, err := readCPU()
		s.report("cpu", err)
		if err == nil {
			if s.prevCPU != nil {
				if cpu := cpuDelta(*s.prevCPU, cur, runtime.NumCPU()); cpu != nil {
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
		v, err := s.disks.get(now, 30*time.Second, func() ([]fields, error) { return readDisks(on["disks.fsType"]) })
		s.report("disks", err)
		if v != nil {
			m["disks"] = v
		}
	}
	if on["network"] {
		s.report("network", s.network(m))
	}
	if on["sockets"] || on["ports"] {
		s.endpoints.collect(now, on, m, s.report)
	}
	return m
}

func readCPU() (cpuTimes, error) {
	var v cpuTimes
	ok, _, err := getTimes.Call(uintptr(unsafe.Pointer(&v.idle)), uintptr(unsafe.Pointer(&v.kernel)), uintptr(unsafe.Pointer(&v.user)))
	if ok == 0 {
		return v, err
	}
	return v, nil
}

func readMemory() (fields, error) {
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
	m := capacity(v.total, v.available)
	if m == nil {
		return nil, errors.New("invalid physical memory counters")
	}
	m["availableBytes"] = v.available
	return m, nil
}

func readProcesses() (fields, error) {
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
	return fields{"total": v.processes, "threads": v.threads}, nil
}

func readDisks(fsType bool) ([]fields, error) {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil, err
	}
	out := make([]fields, 0)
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
		if v := capacity(total, free); v != nil {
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
