package collector

import (
	"math"
	"net"
	"strconv"
	"time"

	"mqttx/windows_exporter_plus/internal/metrics"
)

type adapter struct {
	luid                     uint64
	name, description, mac   string
	v4, v6, v4CIDRs, v6CIDRs []string
	netmask                  string
}

func (a *adapter) addAddress(ip net.IP, prefix int) {
	if ip == nil || ip.IsLoopback() || ip.IsUnspecified() || ip.IsMulticast() {
		return
	}
	list, cidrs, bits := &a.v6, &a.v6CIDRs, 128
	if ip.To4() != nil {
		list, cidrs, bits = &a.v4, &a.v4CIDRs, 32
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
	prepend := len(*list) > 0 && ip.IsGlobalUnicast() && net.ParseIP((*list)[0]).IsLinkLocalUnicast()
	if prepend {
		*list = append([]string{addr}, *list...)
	} else {
		*list = append(*list, addr)
	}
	if prefix >= 0 && prefix <= bits {
		cidr := addr + "/" + strconv.Itoa(prefix)
		if prepend {
			*cidrs = append([]string{cidr}, *cidrs...)
		} else {
			*cidrs = append(*cidrs, cidr)
		}
		if bits == 32 && a.v4[0] == addr {
			a.netmask = net.IP(net.CIDRMask(prefix, 32)).String()
		}
	}
}

func (a adapter) details(v metrics.Fields) {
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
	cidrs := make([]string, 0, len(a.v4CIDRs)+len(a.v6CIDRs))
	cidrs = append(cidrs, a.v4CIDRs...)
	cidrs = append(cidrs, a.v6CIDRs...)
	if len(cidrs) > 0 {
		v["cidr"] = cidrs[0]
		v["cidrs"] = cidrs
	}
}

func partitionHostIPs(addresses []string, seen map[string]bool) (v4, v6, fallback []string) {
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
	return v4, v6, fallback
}

func addHostIPs(m metrics.Fields, upAddresses, downAddresses []string) {
	seen := map[string]bool{}
	upV4, upV6, upFallback := partitionHostIPs(upAddresses, seen)
	downV4, downV6, downFallback := partitionHostIPs(downAddresses, seen)
	ips := make([]string, 0, len(upV4)+len(upV6)+len(downV4)+len(downV6))
	ips = append(ips, upV4...)
	ips = append(ips, upV6...)
	ips = append(ips, downV4...)
	ips = append(ips, downV6...)
	if len(ips) == 0 {
		ips = append(upFallback, downFallback...)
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

func (cur netSample) metric(prev netSample, on map[string]bool) metrics.Fields {
	rx, tx := cur.bytes.rates(prev.bytes)
	v := metrics.Fields{"rxTotalBytes": cur.bytes.rx, "txTotalBytes": cur.bytes.tx, "rxBytesPerSec": rx, "txBytesPerSec": tx}
	if on["network.packets"] {
		v["rxPacketsTotal"], v["txPacketsTotal"] = cur.packets.rx, cur.packets.tx
		v["rxPacketsPerSec"], v["txPacketsPerSec"] = cur.packets.rates(prev.packets)
	}
	return v
}
