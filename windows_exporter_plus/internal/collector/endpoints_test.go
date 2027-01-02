package collector

import (
	"encoding/binary"
	"errors"
	"reflect"
	"testing"
	"time"

	"mqttx/windows_exporter_plus/internal/metrics"
)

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
		m := metrics.Fields{}
		s.collect(start.Add(time.Duration(sec)*time.Second), map[string]bool{"ports": true}, m, func(string, error) {})
		if len(m["ports"].([]metrics.Fields)) != 2 || m["sockets"] != nil || calls != []int{4, 6, 10, 13}[i] {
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
		m := metrics.Fields{}
		s.collect(now.Add(time.Duration(sec)*time.Second), on, m, func(string, error) {})
		ports := m["ports"].([]metrics.Fields)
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
	m := metrics.Fields{}
	s.collect(time.Now(), map[string]bool{"sockets": true, "sockets.tcpListen": true}, m, func(string, error) {})
	if !reflect.DeepEqual(m["sockets"], metrics.Fields{"tcpTotal": 8, "tcpListen": 2}) || m["ports"] != nil {
		t.Fatal(m)
	}
}
