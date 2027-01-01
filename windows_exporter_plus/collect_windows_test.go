//go:build windows && amd64

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unsafe"
)

// Run on the target OS. The configuration is self-contained and never connects.
func TestWindowsSmoke(t *testing.T) {
	c, err := parseConfig([]byte(`{"nodeId":"smoke","broker":"tcp://localhost:1883","collectors":["cpu","load","memory","disks","diskIo","network","processes","ports","sockets"],"metrics":{"ports.processName":true,"ports.processPath":true}}`), ".")
	if err != nil {
		t.Fatal(err)
	}
	if unsafe.Sizeof(pdhItem{}) != 24 || unsafe.Sizeof(pdhValue{}) != 16 || unsafe.Sizeof(pageFileInfo{}) != 32 {
		t.Fatal("unexpected native structure size")
	}
	s := readySampler(c)
	defer s.perf.close()
	m := s.sample()
	for _, key := range c.Collectors {
		if m[key] == nil {
			t.Errorf("unavailable collector: %s", key)
		}
	}
	if v, ok := m["processes"].(fields); ok && v["total"] == uint32(0) {
		t.Error("no processes")
	}
	if ports, ok := m["ports"].([]fields); ok && len(ports) > maxPorts {
		t.Fatal("port limit")
	}
	if disks, ok := m["diskIo"].([]fields); ok {
		for _, key := range []string{"readBytesPerSec", "writeBytesPerSec", "totalBytesPerSec", "iops"} {
			if disks[0][key] == nil {
				t.Errorf("missing disk counter: %s", key)
			}
		}
	}
	if cpu, ok := m["cpu"].(fields); ok && cpu["perCoreUsagePercent"] == nil {
		t.Error("missing per-core counters")
	}
	pid := uint32(os.Getpid())
	wanted := map[uint32]processInfo{pid: {}, 4: {}}
	if err = lookupOwners(wanted, true, true, time.Now()); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil || !strings.EqualFold(wanted[pid].path, exe) || !strings.EqualFold(wanted[pid].name, filepath.Base(exe)) {
		t.Error("self process metadata mismatch")
	}
	if wanted[4].name != "System" || wanted[4].path != "" {
		t.Error("PID 4 must have no path")
	}
	c.enabled = map[string]bool{"memory": true}
	m = newSampler(c).sample()
	for _, key := range []string{"cpu", "network", "load", "diskIo", "disks", "processes", "ports", "sockets", "ip", "ips", "gpus"} {
		if _, ok := m[key]; ok {
			t.Errorf("disabled field %s", key)
		}
	}
}
