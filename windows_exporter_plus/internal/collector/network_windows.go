//go:build windows && amd64

package collector

import (
	"errors"
	"math"
	"net"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"mqttx/windows_exporter_plus/internal/metrics"
)

// Read all unicast addresses in one call, then keep only the metadata needed
// for GetIfEntry2. Never retain pointers into the Windows scratch buffer.
func readAdapters(on map[string]bool) ([]adapter, error) {
	flags := uint32(windows.GAA_FLAG_SKIP_ANYCAST | windows.GAA_FLAG_SKIP_MULTICAST | windows.GAA_FLAG_SKIP_DNS_SERVER)
	if !on["network.addresses"] {
		flags |= windows.GAA_FLAG_SKIP_UNICAST
	}
	size := uint32(15000)
	for attempt := 0; attempt < 4 && size > 0 && size <= 4<<20; attempt++ {
		buf := make([]byte, size)
		head := (*windows.IpAdapterAddresses)(unsafe.Pointer(&buf[0]))
		err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, flags, 0, head, &size)
		if err == windows.ERROR_BUFFER_OVERFLOW {
			continue
		}
		if err != nil {
			return nil, err
		}
		var up, down []adapter
		for a := head; a != nil && len(up)+len(down) < 256; a = a.Next {
			if a.IfType == windows.IF_TYPE_SOFTWARE_LOOPBACK || a.Luid == 0 {
				continue
			}
			nic := adapter{luid: a.Luid, name: windows.UTF16PtrToString(a.FriendlyName)}
			if on["network.mac"] && a.PhysicalAddressLength == 6 {
				var nonZero bool
				for _, b := range a.PhysicalAddress[:6] {
					if b != 0 {
						nonZero = true
						break
					}
				}
				if nonZero {
					nic.mac = net.HardwareAddr(a.PhysicalAddress[:6]).String()
				}
			}
			if on["network.description"] {
				nic.description = windows.UTF16PtrToString(a.Description)
			}
			if on["network.addresses"] {
				for u := a.FirstUnicastAddress; u != nil; u = u.Next {
					nic.addAddress(u.Address.IP(), int(u.OnLinkPrefixLength))
				}
			}
			if a.OperStatus == windows.IfOperStatusUp {
				up = append(up, nic)
			} else {
				down = append(down, nic)
			}
		}
		return append(up, down...), nil
	}
	return nil, errors.New("adapter table too large or unstable")
}

func (s *Sampler) network(m metrics.Fields) error {
	if err := getInterface.Find(); err != nil {
		return err
	}
	on := s.config.Enabled
	ifaces, err := s.adapters.get(time.Now(), 30*time.Second, func() ([]adapter, error) { return readAdapters(on) })
	s.report("adapters", err)
	next := map[uint64]netSample{}
	var out []metrics.Fields
	var upIPs, downIPs []string
	var lastErr error
	for _, nic := range ifaces {
		if len(out) >= 64 {
			break
		}
		row := windows.MibIfRow2{InterfaceLuid: nic.luid}
		ret, _, _ := getInterface.Call(uintptr(unsafe.Pointer(&row)))
		if ret != 0 {
			lastErr = windows.Errno(ret)
			continue
		}
		if row.OperStatus != windows.IfOperStatusUp && len(nic.v4)+len(nic.v6) == 0 && row.InOctets == 0 && row.OutOctets == 0 {
			continue
		}
		now := time.Now()
		cur := netSample{bytes: traffic{row.InOctets, row.OutOctets, now}}
		if on["network.packets"] {
			cur.packets = traffic{row.InUcastPkts, row.OutUcastPkts, now}
		}
		v := cur.metric(s.prevNet[nic.luid], on)
		next[nic.luid] = cur
		v["name"] = nic.name
		switch row.OperStatus {
		case windows.IfOperStatusUp:
			v["operStatus"] = "up"
		case windows.IfOperStatusDown, windows.IfOperStatusDormant, windows.IfOperStatusLowerLayerDown, windows.IfOperStatusNotPresent:
			v["operStatus"] = "down"
		default:
			v["operStatus"] = "unknown"
		}
		if on["network.errors"] {
			v["rxErrorsTotal"], v["txErrorsTotal"] = row.InErrors, row.OutErrors
		}
		if on["network.speedMbps"] && row.TransmitLinkSpeed > 0 && row.TransmitLinkSpeed < 1e15 {
			v["speedMbps"] = math.Round(float64(row.TransmitLinkSpeed)/10000) / 100
		}
		nic.details(v)
		if row.OperStatus == windows.IfOperStatusUp {
			upIPs = append(upIPs, nic.v4...)
			upIPs = append(upIPs, nic.v6...)
		} else {
			downIPs = append(downIPs, nic.v4...)
			downIPs = append(downIPs, nic.v6...)
		}
		out = append(out, v)
	}
	if len(out) == 0 && lastErr != nil {
		return lastErr
	}
	s.prevNet = next
	if len(out) > 0 {
		m["network"] = out
	}
	addHostIPs(m, upIPs, downIPs)
	return nil
}
