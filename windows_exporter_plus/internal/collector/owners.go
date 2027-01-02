package collector

import (
	"sort"
	"strings"
	"time"

	"mqttx/windows_exporter_plus/internal/metrics"
)

type endpoint struct {
	protocol, address string
	port              uint16
	pid               uint32
	owner             processInfo
}

type processInfo struct{ name, path string }
type ownerLookup func(map[uint32]processInfo, bool, bool, time.Time) error

func (a endpoint) less(b endpoint) bool {
	if a.port != b.port {
		return a.port < b.port
	}
	if a.protocol != b.protocol {
		return a.protocol < b.protocol
	}
	if a.address != b.address {
		return a.address < b.address
	}
	return a.pid < b.pid
}

// Keep only the smallest distinct endpoints. This bounds state even for
// thousands of UDP bindings and preserves the desktop's port-first order.
func insertPort(list []endpoint, p endpoint) []endpoint {
	if len(list) == maxPorts && !p.less(list[maxPorts-1]) {
		return list
	}
	i := sort.Search(len(list), func(i int) bool { return !list[i].less(p) })
	if i < len(list) && !p.less(list[i]) {
		return list
	}
	if len(list) < maxPorts {
		list = append(list, endpoint{})
	}
	copy(list[i+1:], list[i:])
	list[i] = p
	return list
}

func (p endpoint) metric(name, path bool) metrics.Fields {
	m := metrics.Fields{"protocol": p.protocol, "address": p.address, "port": p.port, "state": "UNCONN"}
	if p.protocol == "tcp" {
		m["state"] = "LISTEN"
	}
	if p.pid != 0 {
		m["pid"] = p.pid
	}
	if name && p.owner.name != "" {
		m["processName"] = p.owner.name
	}
	if path && p.owner.path != "" {
		m["processPath"] = p.owner.path
	}
	return m
}

func (s *endpointSampler) portMetrics(now time.Time, ports []*endpoint, fresh map[*endpoint]bool, on map[string]bool, report func(string, error)) []metrics.Fields {
	sort.Slice(ports, func(i, j int) bool { return ports[i].less(*ports[j]) })
	if len(ports) > maxPorts {
		ports = ports[:maxPorts]
	}
	name, path := on["ports.processName"], on["ports.processPath"]
	wanted := make(map[uint32]processInfo)
	if name || path {
		for _, p := range ports {
			if p.pid != 0 && fresh[p] {
				wanted[p.pid] = processInfo{}
			}
		}
	}
	if len(wanted) > 0 {
		report("port owners", s.lookup(wanted, name, path, now))
	}
	rows := make([]metrics.Fields, 0, len(ports))
	for _, p := range ports {
		// Never rebind an old cached endpoint to a newly reused PID.
		if owner, ok := wanted[p.pid]; ok && fresh[p] {
			if owner.name == "" && name {
				owner.name = owner.path[strings.LastIndexAny(owner.path, `\/`)+1:]
			}
			p.owner = owner
		}
		row := p.metric(name, path)
		if !on["ports.pid"] {
			delete(row, "pid")
		}
		rows = append(rows, row)
	}
	return rows
}
