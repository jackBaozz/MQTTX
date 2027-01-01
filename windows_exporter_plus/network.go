package main

import (
	"math"
	"net"
	"strconv"
	"time"
)

type adapter struct {
	luid                   uint64
	name, description, mac string
	v4, v6, cidrs          []string
	netmask                string
}

func (a *adapter) addAddress(ip net.IP, prefix int) {
	if ip == nil || ip.IsLoopback() || ip.IsUnspecified() || ip.IsMulticast() {
		return
	}
	list, bits := &a.v6, 128
	if ip.To4() != nil {
		list, bits = &a.v4, 32
	}
	if len(*list) >= 8 {
		return
	}
	addr := ip.String()
	for _, existing := range *list {
		if existing == addr {
			return
		}
	}
	if len(*list) > 0 && ip.IsGlobalUnicast() && net.ParseIP((*list)[0]).IsLinkLocalUnicast() {
		*list = append([]string{addr}, *list...)
	} else {
		*list = append(*list, addr)
	}
	if prefix >= 0 && prefix <= bits {
		a.cidrs = append(a.cidrs, addr+"/"+strconv.Itoa(prefix))
		if bits == 32 && a.v4[0] == addr {
			a.netmask = net.IP(net.CIDRMask(prefix, 32)).String()
		}
	}
}

func (a adapter) details(v fields) {
	if a.description != "" {
		v["description"] = a.description
	}
	if a.mac != "" {
		v["mac"] = a.mac
	}
	if len(a.v4) > 0 {
		v["ip"] = a.v4[0]
		v["ipv4s"] = a.v4
	}
	if len(a.v6) > 0 {
		v["ipv6"] = a.v6[0]
		v["ipv6s"] = a.v6
	}
	if a.netmask != "" {
		v["netmask"] = a.netmask
	}
	if len(a.cidrs) > 0 {
		v["cidr"] = a.cidrs[0]
		v["cidrs"] = a.cidrs
	}
}

func addHostIPs(m fields, addresses []string) {
	var v4, v6, fallback []string
	seen := map[string]bool{}
	for _, addr := range addresses {
		if seen[addr] {
			continue
		}
		seen[addr] = true
		ip := net.ParseIP(addr)
		if ip.IsGlobalUnicast() {
			if ip.To4() != nil {
				v4 = append(v4, addr)
			} else {
				v6 = append(v6, addr)
			}
		} else if ip.To4() != nil && ip.IsLinkLocalUnicast() {
			fallback = append(fallback, addr)
		}
	}
	ips := append(v4, v6...)
	if len(ips) == 0 {
		ips = fallback
	}
	if len(ips) > 0 {
		m["ip"] = ips[0]
		m["ips"] = ips
	}
}

type traffic struct {
	rx, tx uint64
	at     time.Time
}

func (cur traffic) rates(prev traffic) (float64, float64) {
	seconds := cur.at.Sub(prev.at).Seconds()
	if prev.at.IsZero() || seconds <= 0 {
		return 0, 0
	}
	rate := func(now, old uint64) float64 {
		if now < old {
			return 0
		}
		return math.Round(float64(now-old) / seconds)
	}
	return rate(cur.rx, prev.rx), rate(cur.tx, prev.tx)
}

type netSample struct{ bytes, packets traffic }

func (cur netSample) metric(prev netSample, on map[string]bool) fields {
	rx, tx := cur.bytes.rates(prev.bytes)
	v := fields{"rxTotalBytes": cur.bytes.rx, "txTotalBytes": cur.bytes.tx, "rxBytesPerSec": rx, "txBytesPerSec": tx}
	if on["network.packets"] {
		v["rxPacketsTotal"], v["txPacketsTotal"] = cur.packets.rx, cur.packets.tx
		v["rxPacketsPerSec"], v["txPacketsPerSec"] = cur.packets.rates(prev.packets)
	}
	return v
}
