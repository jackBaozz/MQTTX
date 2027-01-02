//go:build windows && amd64

package collector

import (
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func lookupOwners(wanted map[uint32]processInfo, name, path bool, started time.Time) error {
	var snapshotErr error
	if name {
		snapshotErr = readNames(wanted)
	}
	if _, ok := wanted[4]; ok && name {
		wanted[4] = processInfo{name: "System"}
	}
	if path {
		for pid, owner := range wanted {
			if pid == 4 {
				continue
			}
			h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
			if err != nil {
				continue
			}
			owner = processImage(h, owner, started)
			windows.CloseHandle(h)
			wanted[pid] = owner
		}
	}
	return snapshotErr
}

func readNames(wanted map[uint32]processInfo) error {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(snapshot)
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		if _, ok := wanted[entry.ProcessID]; ok {
			wanted[entry.ProcessID] = processInfo{name: windows.UTF16ToString(entry.ExeFile[:])}
		}
	}
	if err == windows.ERROR_NO_MORE_FILES {
		return nil
	}
	return err
}

func processImage(h windows.Handle, owner processInfo, started time.Time) processInfo {
	var created, exit, kernelTime, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exit, &kernelTime, &user); err == nil && created.Nanoseconds() > started.UnixNano() {
		return processInfo{}
	}
	// MQTTX limit is 1024 UTF-16 code units. Never send a truncated path.
	var buf [1025]uint16
	size := uint32(len(buf))
	if windows.QueryFullProcessImageName(h, 0, &buf[0], &size) == nil && size < uint32(len(buf)) {
		owner.path = windows.UTF16ToString(buf[:size])
	}
	return owner
}
