package collector

import (
	"net"
	"reflect"
	"testing"
	"time"

	"mqttx/windows_exporter_plus/internal/metrics"
)

func TestTrafficRates(t *testing.T) {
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

func TestNetworkDetails(t *testing.T) {
	a := adapter{}
	for _, addr := range []string{"fe80::1", "169.254.2.2", "10.0.0.1", "10.0.0.1", "2001:db8::1"} {
		ip := net.ParseIP(addr)
		bits := 24
		if ip.To4() == nil {
			bits = 64
		}
		a.addAddress(ip, bits)
	}
	v := metrics.Fields{}
	a.details(v)
	wantCIDRs := []string{"10.0.0.1/24", "169.254.2.2/24", "2001:db8::1/64", "fe80::1/64"}
	if v["netmask"] != "255.255.255.0" || v["ip"] != "10.0.0.1" || v["ipv6"] != "2001:db8::1" ||
		v["cidr"] != "10.0.0.1/24" || !reflect.DeepEqual(v["cidrs"], wantCIDRs) {
		t.Fatal(v)
	}
	m := metrics.Fields{}
	addHostIPs(m, append(a.v4, a.v6...), nil)
	if !reflect.DeepEqual(m["ips"], []string{"10.0.0.1", "2001:db8::1"}) {
		t.Fatal(m)
	}
	m = metrics.Fields{}
	addHostIPs(m, []string{"2001:db8::1", "169.254.1.1"}, []string{"10.0.0.2", "2001:db8::2"})
	if m["ip"] != "2001:db8::1" || !reflect.DeepEqual(m["ips"], []string{"2001:db8::1", "10.0.0.2", "2001:db8::2"}) {
		t.Fatal("expected up IPv6 before down IPv4:", m)
	}
	m = metrics.Fields{}
	addHostIPs(m, []string{"169.254.1.1"}, []string{"10.0.0.2"})
	if m["ip"] != "10.0.0.2" || !reflect.DeepEqual(m["ips"], []string{"10.0.0.2"}) {
		t.Fatal("expected down global unicast before up link-local:", m)
	}
	m = metrics.Fields{}
	addHostIPs(m, []string{"169.254.1.1"}, []string{"169.254.2.2"})
	if m["ip"] != "169.254.1.1" || !reflect.DeepEqual(m["ips"], []string{"169.254.1.1", "169.254.2.2"}) {
		t.Fatal("expected up link-local before down link-local:", m)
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
