package main

import (
	"encoding/binary"
	"errors"
	"testing"
	"time"
)

func TestConfig(t *testing.T) {
	c, err := loadConfig("config.example.json")
	if err != nil || c.Interval != 3 || len(c.Collectors) != 9 || !c.enabled["ports.processPath"] || c.topic("metrics") != "telemetry/nodes/win-srv-01/metrics" {
		t.Fatal(c, err)
	}
	c, err = parseConfig([]byte(`{"broker":"tls://example.org:8883","nodeId":"a","topicPrefix":"fleet//east/","collectors":["memory"]}`), ".")
	if err != nil || c.tlsConfig.ServerName != "example.org" || c.tlsConfig.InsecureSkipVerify || c.topic("status") != "fleet/east/a/status" || len(c.Collectors) != 1 || !c.enabled["memory"] || c.enabled["cpu.model"] {
		t.Fatal(c, err)
	}
	for _, extra := range []string{`"unexpected":true`, `"intervalSec":0`, `"intervalSec":1000`, `"collectors":[]`, `"collectors":["gpu"]`, `"collectors":["cpu","cpu"]`, `"topicPrefix":"a/+"`, `"encryptionKey":"a b"`, `"password":"secret"`, `"caFile":"x"`} {
		if _, err := parseConfig([]byte(`{"broker":"tcp://localhost:1883","nodeId":"a",`+extra+"}"), "."); err == nil {
			t.Fatal(extra)
		}
	}
	for _, bad := range []string{`{"broker":"tcp://localhost:1883","nodeId":"a/b"}`, `{"broker":"tcp://a:b@host:1883","nodeId":"a"}`, `{"broker":"tcp://host:0","nodeId":"a"}`, `{"broker":"tcp://host:1883","nodeId":"a"}{}`} {
		if _, err := parseConfig([]byte(bad), "."); err == nil {
			t.Fatal(bad)
		}
	}
}

func TestDeltas(t *testing.T) {
	prev := cpuTimes{10, 20, 30}
	m := cpuDelta(prev, cpuTimes{30, 100, 50}, 4)
	if m["usagePercent"] != 80.0 || m["systemPercent"] != 60.0 || m["userPercent"] != 20.0 {
		t.Fatal(m)
	}
	if cpuDelta(prev, prev, 4) != nil || cpuDelta(prev, cpuTimes{}, 4) != nil || cpuDelta(prev, cpuTimes{40, 25, 32}, 4) != nil {
		t.Fatal("invalid CPU delta")
	}
	if capacity(0, 0) != nil || capacity(1, 2) != nil || capacity(3, 2)["usagePercent"] != 33.3 {
		t.Fatal("capacity")
	}
	now := time.Now()
	cur := traffic{110, 220, now}
	if rx, tx := cur.rates(traffic{10, 20, now.Add(-2500 * time.Millisecond)}); rx != 40 || tx != 80 {
		t.Fatal(rx, tx)
	}
	for _, v := range []traffic{{}, cur, {300, 300, now.Add(-time.Second)}} {
		if rx, tx := cur.rates(v); rx != 0 || tx != 0 {
			t.Fatal(rx, tx)
		}
	}
}

func TestEndpointTables(t *testing.T) {
	for _, tc := range []struct {
		table              endpointTable
		width, port, state int
	}{
		{endpointTable{true, false}, 24, 8, 0}, {endpointTable{true, true}, 56, 20, 48},
		{endpointTable{false, false}, 12, 4, 0}, {endpointTable{false, true}, 28, 20, 0},
	} {
		buf := make([]byte, 4+tc.width*300)
		binary.LittleEndian.PutUint32(buf, 300)
		for i := 0; i < 300; i++ {
			row := buf[4+i*tc.width:]
			binary.BigEndian.PutUint16(row[tc.port:], uint16(1883+i))
			if tc.table.tcp {
				row[tc.state] = 2
			}
			if tc.table.v6 {
				row[15] = 1
			}
			if i == 0 {
				row[tc.width-4] = 4
			}
		}
		if tc.table.tcp {
			buf[4+299*tc.width+tc.state] = 5
		}
		r, err := tc.table.parse(buf, true)
		if err != nil || len(r.ports) != 256 || r.total != 300 || r.ports[0].port != 1883 || r.ports[0].pid != 4 || r.ports[1].pid != 0 {
			t.Fatal(tc, err)
		}
		if tc.table.v6 && r.ports[0].address != "::1" {
			t.Fatal(r.ports[0])
		}
		if tc.table.tcp && (r.states[5] != 1 || r.states[2] != 299) {
			t.Fatal(r.states)
		}
		if _, err := tc.table.parse(buf[:len(buf)-1], true); err == nil {
			t.Fatal("accepted truncated table")
		}
		if r, _ := tc.table.parse(buf, false); len(r.ports) != 0 {
			t.Fatal("ports disabled")
		}
	}
}

func TestIndependentRefresh(t *testing.T) {
	calls := 0
	s := endpointSampler{read: func(table endpointTable, all, ports bool) (tableResult, error) {
		calls++
		if table.v6 || calls == 7 {
			return tableResult{}, errors.New("transient")
		}
		return tableResult{ports: []endpoint{{protocol: map[bool]string{true: "tcp", false: "udp"}[table.tcp], port: 53}}}, nil
	}}
	start := time.Now()
	for i, sec := range []int{0, 1, 15, 16} {
		m := fields{}
		s.collect(start.Add(time.Duration(sec)*time.Second), map[string]bool{"ports": true}, m, func(string, error) {})
		if len(m["ports"].([]fields)) != 2 || m["sockets"] != nil || calls != []int{4, 6, 10, 13}[i] {
			t.Fatal(sec, m, calls)
		}
	}
}

func TestScopedIPv6Endpoints(t *testing.T) {
	for _, tcp := range []bool{true, false} {
		width := 28
		if tcp {
			width = 56
		}
		buf := make([]byte, 4+3*width)
		binary.LittleEndian.PutUint32(buf, 3)
		for i, scope := range []uint32{7, 11, 7} {
			row := buf[4+i*width:]
			row[0], row[1], row[15] = 0xfe, 0x80, 1
			binary.LittleEndian.PutUint32(row[16:], scope)
			binary.BigEndian.PutUint16(row[20:], 53)
			if tcp {
				row[48] = 2
			}
			row[width-4] = 42
		}
		r, err := (endpointTable{tcp: tcp, v6: true}).parse(buf, true)
		if err != nil || len(r.ports) != 2 || r.ports[0].address != "fe80::1%11" || r.ports[1].address != "fe80::1%7" {
			t.Fatal(r, err)
		}
	}
}

func TestIncompleteCPUReadings(t *testing.T) {
	for _, values := range []counterValues{
		{"0,0": 10, "0,2": 30},
		{"0,0": 10, "0,1": 20},
		{"0,0": 10, "2,0": 20, "2,1": 30},
		{"0": 10, "1": -1, "2": 30},
	} {
		cpu := fields{"cores": 3, "usagePercent": 30}
		applyCounters(fields{"cpu": cpu}, readings{"cpu.perCoreUsagePercent": values}, true)
		if cpu["perCoreUsagePercent"] != nil || cpu["usagePercent"] != 30 {
			t.Fatal(cpu)
		}
	}
}
