package collector

import (
	"encoding/binary"
	"errors"
	"net"
	"strconv"
	"time"

	"mqttx/windows_exporter_plus/internal/metrics"
)

const maxPorts = 256

type endpointTable struct {
	tcp, v6 bool
}
type tableResult struct {
	states   [13]int
	total    int
	ports    []endpoint
	portTime time.Time
}

// Decode MIB_{TCP,UDP}{,6}ROW_OWNER_PID. Ports and addresses are in
// network byte order. Counts, state and PID are native little-endian DWORDs.
func (t endpointTable) parse(buf []byte, wantPorts bool) (tableResult, error) {
	var r tableResult
	width, addr, ipLen, port, state := 12, 0, 4, 4, 0
	switch {
	case t.tcp && t.v6:
		width, ipLen, port, state = 56, 16, 20, 48
	case t.tcp:
		width, addr, port = 24, 4, 8
	case t.v6:
		width, ipLen, port = 28, 16, 20
	}
	le := binary.LittleEndian
	if len(buf) < 4 || int(le.Uint32(buf)) > (len(buf)-4)/width {
		return r, errors.New("truncated IP Helper table")
	}
	r.total = int(le.Uint32(buf))
	for i := 0; i < r.total; i++ {
		row := buf[4+i*width:][:width]
		proto := "udp"
		if t.tcp {
			code := le.Uint32(row[state:])
			if code < uint32(len(r.states)) {
				r.states[code]++
			}
			if code != 2 {
				continue
			}
			proto = "tcp"
		}
		if !wantPorts {
			continue
		}
		number := binary.BigEndian.Uint16(row[port:])
		if number == 0 {
			continue
		}
		if len(r.ports) == maxPorts && number > r.ports[maxPorts-1].port {
			continue
		}
		address := net.IP(row[addr : addr+ipLen]).String()
		if t.v6 {
			// Both OWNER_PID IPv6 layouts place the local scope DWORD after the address.
			if scope := le.Uint32(row[16:20]); scope != 0 {
				address += "%" + strconv.FormatUint(uint64(scope), 10)
			}
		}
		r.ports = insertPort(r.ports, endpoint{address: address, protocol: proto, port: number, pid: le.Uint32(row[width-4:])})
	}
	return r, nil
}

type endpointSampler struct {
	tables [4]cache[tableResult]
	lookup ownerLookup
	read   func(endpointTable, bool, bool) (tableResult, error)
}

func (s *endpointSampler) collect(now time.Time, on map[string]bool, m metrics.Fields, report func(string, error)) {
	var ports []*endpoint
	fresh := map[*endpoint]bool{}
	var states [13]int
	total := 0
	tcpOK, anyOK := false, false
	for i, t := range []endpointTable{{true, false}, {true, true}, {false, false}, {false, true}} {
		if !t.tcp && !on["ports"] {
			continue
		}
		name := []string{"tcp4", "tcp6", "udp4", "udp6"}[i]
		const portTTL = 5 * time.Second
		ttl := portTTL
		if t.tcp && on["sockets"] {
			ttl = 0
		}
		table := &s.tables[i]
		result, err := table.get(now, ttl, func() (tableResult, error) {
			refresh := on["ports"] && !now.Before(table.value.portTime.Add(portTTL))
			v, e := s.read(t, on["sockets"], refresh)
			if refresh {
				v.portTime = now
			} else {
				v.ports, v.portTime = table.value.ports, table.value.portTime
			}
			return v, e
		})
		report(name, err)
		if err != nil && table.expires.IsZero() {
			continue
		}
		anyOK = true
		if t.tcp {
			tcpOK = true
			total += result.total
			for j, n := range result.states {
				states[j] += n
			}
		}
		for j := range result.ports {
			p := &result.ports[j]
			ports = append(ports, p)
			fresh[p] = result.portTime.Equal(now)
		}
	}
	if anyOK && on["ports"] {
		m["ports"] = s.portMetrics(now, ports, fresh, on, report)
	}
	if tcpOK && on["sockets"] {
		v := metrics.Fields{"tcpTotal": total}
		for key, code := range map[string]int{"tcpListen": 2, "tcpSynSent": 3, "tcpEstablished": 5, "tcpCloseWait": 8, "tcpTimeWait": 11} {
			if on["sockets."+key] {
				v[key] = states[code]
			}
		}
		m["sockets"] = v
	}
}
