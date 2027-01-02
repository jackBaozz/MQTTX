//go:build windows && amd64

package collector

import (
	"errors"
	"unsafe"

	"golang.org/x/sys/windows"
)

var getTCP = ipHelper.NewProc("GetExtendedTcpTable")
var getUDP = ipHelper.NewProc("GetExtendedUdpTable")

func readTable(t endpointTable, allTCP, wantPorts bool) (tableResult, error) {
	api, class := getUDP, uintptr(1) // UDP_TABLE_OWNER_PID
	if t.tcp {
		api, class = getTCP, 3 // TCP_TABLE_OWNER_PID_LISTENER
		if allTCP {
			class = 5
		} // TCP_TABLE_OWNER_PID_ALL
	}
	if err := api.Find(); err != nil {
		return tableResult{}, err
	}
	family := uintptr(windows.AF_INET)
	if t.v6 {
		family = windows.AF_INET6
	}
	size := uint32(4096)
	for attempt := 0; attempt < 4 && size >= 4 && size <= 8<<20; attempt++ {
		buf := make([]byte, size)
		code, _, _ := api.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)), 0, family, class, 0)
		if code == 0 {
			return t.parse(buf, wantPorts)
		}
		if windows.Errno(code) != windows.ERROR_INSUFFICIENT_BUFFER {
			return tableResult{}, windows.Errno(code)
		}
	}
	return tableResult{}, errors.New("IP Helper table too large or unstable")
}
