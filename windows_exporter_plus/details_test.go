package main

import (
	"encoding/json"
	"errors"
	"math"
	"net"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestMetricSelection(t *testing.T) {
	read := func(input string) (config, error) {
		return parseConfig([]byte(`{"nodeId":"win","broker":"tcp://host:1883",`+input+"}"), ".")
	}
	c, err := read(`"collectors":["diskIo"],"metrics":{"diskIo.readBytesPerSec":false,"diskIo.writeBytesPerSec":false,"ports.processPath":true}`)
	if err != nil || c.enabled["ports.processPath"] {
		t.Fatal(c, err)
	}
	if specs := selectedCounters(c.enabled); len(specs) != 1 || specs[0].key != "diskIo.iops" {
		t.Fatal(specs)
	}
	c, err = read(`"collectors":["ports","memory"]`)
	if err != nil || c.enabled["ports.processName"] || c.enabled["ports.processPath"] || len(selectedCounters(c.enabled)) != 0 {
		t.Fatal(c, err)
	}
	c, err = loadConfig("config.example.json")
	if err != nil || len(c.Metrics) != len(detailDefaults) {
		t.Fatal(err)
	}
	for key := range detailDefaults {
		if !c.enabled[key] {
			t.Fatal(key)
		}
	}
	for _, bad := range []string{
		`"encryptionKey":null`, `"encryptionKey":42`, `"metrics":{"ports.path":true}`, `"metrics":{"ports.processName":null}`,
		`"collectors":["diskIo"],"metrics":{"diskIo.readBytesPerSec":false,"diskIo.writeBytesPerSec":false,"diskIo.iops":false}`,
		`"collectors":["gpus"]`,
	} {
		if _, err := read(bad); err == nil {
			t.Fatal(bad)
		}
	}
}

func TestPerformance(t *testing.T) {
	m := fields{"cpu": fields{"cores": 3}}
	applyCounters(m, readings{
		"diskIo.readBytesPerSec":  {"0 C:": 0, "1 D:": 1234, "_Total": 1234},
		"diskIo.writeBytesPerSec": {"0 C:": 456, "1 D:": math.NaN()},
		"diskIo.iops":             {"0 C:": 100.5, "1 D:": -2, "2": 0, "总计": 100.5},
		"cpu.perCoreUsagePercent": {"0,1": 50, "0,0": 5.56, "1,0": 200, "0,_Total": 40, "_Total": 40},
		"cpu.irqPercent":          {"": 1.25}, "load": {"": 0},
	}, true)
	disks := m["diskIo"].([]fields)
	if len(disks) != 3 || disks[0]["iops"] != 100.5 || disks[0]["totalBytesPerSec"] != 456.0 || disks[1]["totalBytesPerSec"] != nil || disks[1]["iops"] != nil || disks[2]["iops"] != 0.0 {
		t.Fatal(disks)
	}
	cpu := m["cpu"].(fields)
	if !reflect.DeepEqual(cpu["perCoreUsagePercent"], []float64{5.6, 50, 100}) || cpu["irqPercent"] != 1.3 || m["load"].(fields)["processorQueueLength"] != 0 {
		t.Fatal(m)
	}
	mem := fields{}
	pageTotals{}.apply(mem, 4096)
	if len(mem) != 0 {
		t.Fatal(mem)
	}
	pageTotals{1024, 256}.apply(mem, 4096)
	if mem["swapFreeBytes"] != uint64(3145728) || mem["swapUsagePercent"] != 25.0 {
		t.Fatal(mem)
	}
}

func TestOwnerLookupAndCache(t *testing.T) {
	now := time.Now()
	count := 0
	s := endpointSampler{
		read: func(table endpointTable, all, ports bool) (tableResult, error) {
			if !table.tcp || table.v6 || !ports {
				return tableResult{}, nil
			}
			if count == 1 {
				return tableResult{}, errors.New("unavailable")
			}
			return tableResult{ports: []endpoint{{protocol: "tcp", port: 80, pid: 33}, {protocol: "tcp", port: 81, pid: 33}}}, nil
		},
		lookup: func(wanted map[uint32]processInfo, name, path bool, _ time.Time) error {
			if len(wanted) != 1 || !name || !path {
				t.Fatal(wanted)
			}
			count++
			wanted[33] = processInfo{path: `C:\应用\服务.exe`}
			return nil
		},
	}
	on := map[string]bool{"ports": true, "sockets": true, "ports.processName": true, "ports.processPath": true}
	for _, sec := range []int{0, 1, 6} {
		m := fields{}
		s.collect(now.Add(time.Duration(sec)*time.Second), on, m, func(string, error) {})
		ports := m["ports"].([]fields)
		if len(ports) != 2 || ports[0]["processName"] != "服务.exe" || ports[1]["processPath"] != `C:\应用\服务.exe` || count != 1 {
			t.Fatal(m, count)
		}
	}
	p := endpoint{protocol: "udp", port: 53, owner: processInfo{"x.exe", "abc"}}
	if p.metric(false, true)["processName"] != nil || p.metric(true, false)["processPath"] != nil || p.metric(true, true)["pid"] != nil {
		t.Fatal(p)
	}
	var list []endpoint
	for i := 300; i > 0; i-- {
		p.port = uint16(i)
		list = insertPort(list, p)
		list = insertPort(list, p)
	}
	if len(list) != maxPorts || list[0].port != 1 || list[255].port != 256 {
		t.Fatal(len(list))
	}
}

func TestNetworkDetails(t *testing.T) {
	a := adapter{}
	for _, addr := range []string{"169.254.2.2", "10.0.0.1", "10.0.0.1", "fe80::1", "2001:db8::1"} {
		ip := net.ParseIP(addr)
		bits := 24
		if ip.To4() == nil {
			bits = 64
		}
		a.addAddress(ip, bits)
	}
	v := fields{}
	a.details(v)
	if v["netmask"] != "255.255.255.0" || v["ip"] != "10.0.0.1" || v["ipv6"] != "2001:db8::1" {
		t.Fatal(v)
	}
	m := fields{}
	addHostIPs(m, append(a.v4, a.v6...))
	if !reflect.DeepEqual(m["ips"], []string{"10.0.0.1", "2001:db8::1"}) {
		t.Fatal(m)
	}
	now := time.Now()
	cur := netSample{packets: traffic{8, 15, now}}
	prev := netSample{packets: traffic{9, 5, now.Add(-2 * time.Second)}}
	if cur.metric(prev, nil)["txPacketsTotal"] != nil {
		t.Fatal("packets disabled")
	}
	pkt := cur.metric(prev, map[string]bool{"network.packets": true})
	if pkt["rxPacketsPerSec"] != 0.0 || pkt["txPacketsPerSec"] != 5.0 {
		t.Fatal(pkt)
	}
}

func TestLargePortPayload(t *testing.T) {
	ports := make([]fields, maxPorts)
	for i := range ports {
		ports[i] = fields{"port": i + 1, "processPath": strings.Repeat("服", 1024)}
	}
	m := fields{"nodeId": "node", "ports": ports}
	for _, pass := range []string{"", "test"} {
		enc, err := newEncoder(pass)
		if err != nil {
			t.Fatal(err)
		}
		data, limited, err := enc.metrics(m)
		if err != nil || !limited || len(data) > maxWireBytes || !json.Valid(data) || len(m["ports"].([]fields)) != maxPorts {
			t.Fatal(len(data), err)
		}
	}
}

func TestSocketFields(t *testing.T) {
	s := endpointSampler{read: func(table endpointTable, all, ports bool) (tableResult, error) {
		if !table.tcp || !all || ports {
			t.Fatal("unexpected table request")
		}
		r := tableResult{total: 4}
		r.states[2] = 1
		r.states[5] = 3
		return r, nil
	}}
	m := fields{}
	s.collect(time.Now(), map[string]bool{"sockets": true, "sockets.tcpListen": true}, m, func(string, error) {})
	if !reflect.DeepEqual(m["sockets"], fields{"tcpTotal": 8, "tcpListen": 2}) || m["ports"] != nil {
		t.Fatal(m)
	}
}
