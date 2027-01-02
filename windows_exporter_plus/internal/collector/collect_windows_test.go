//go:build windows && amd64

package collector

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unsafe"

	"mqttx/windows_exporter_plus/internal/config"
	"mqttx/windows_exporter_plus/internal/metrics"
)

// Run on the target OS. The configuration is self-contained and never connects.
func TestWindowsSmoke(t *testing.T) {
	c, err := config.Parse([]byte(`{"nodeId":"smoke","broker":"tcp://localhost:1883","collectors":["cpu","load","memory","disks","diskIo","network","processes","ports","sockets","gpus"],"metrics":{"ports.processName":true,"ports.processPath":true}}`), ".")
	if err != nil {
		t.Fatal(err)
	}
	if unsafe.Sizeof(pdhItem{}) != 24 || unsafe.Sizeof(pdhValue{}) != 16 || unsafe.Sizeof(pageFileInfo{}) != 32 {
		t.Fatal("unexpected native structure size")
	}
	ctx := context.Background()
	s := NewReady(ctx, c)
	defer s.Close()
	m := s.Sample(ctx)
	for _, key := range c.Collectors {
		if key == "gpus" {
			// GPU-less VMs legitimately omit the gpus field.
			if gpus, ok := m["gpus"].([]metrics.Fields); ok {
				if len(gpus) > maxGPUs {
					t.Fatalf("gpu limit exceeded: %d", len(gpus))
				}
				for _, g := range gpus {
					if name, _ := g["name"].(string); name == "" {
						t.Errorf("empty gpu name: %+v", g)
					}
				}
			}
			continue
		}
		if m[key] == nil {
			t.Errorf("unavailable collector: %s", key)
		}
	}
	if v, ok := m["processes"].(metrics.Fields); ok && v["total"] == uint32(0) {
		t.Error("no processes")
	}
	if ports, ok := m["ports"].([]metrics.Fields); ok && len(ports) > maxPorts {
		t.Fatal("port limit")
	}
	if disks, ok := m["diskIo"].([]metrics.Fields); ok {
		for _, key := range []string{"readBytesPerSec", "writeBytesPerSec", "totalBytesPerSec", "iops"} {
			if disks[0][key] == nil {
				t.Errorf("missing disk counter: %s", key)
			}
		}
	}
	if cpu, ok := m["cpu"].(metrics.Fields); ok && cpu["perCoreUsagePercent"] == nil {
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
	c.Enabled = map[string]bool{"memory": true}
	s2 := New(c)
	defer s2.Close()
	m = s2.Sample(ctx)
	for _, key := range []string{"cpu", "network", "load", "diskIo", "disks", "processes", "ports", "sockets", "ip", "ips", "gpus"} {
		if _, ok := m[key]; ok {
			t.Errorf("disabled field %s", key)
		}
	}
}
