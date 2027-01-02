package metrics

import (
	"math"
	"time"
)

type Fields map[string]any

func BaseMetrics(nodeID string, intervalSec int, now time.Time, host, version string, uptime int64) Fields {
	return Fields{
		"schemaVersion": 1, "nodeId": nodeID, "ts": now.UnixMilli(), "hostname": host,
		"source": "local", "platform": "win32", "arch": "x64",
		"osVersion": "Windows NT " + version, "kernelVersion": version,
		"intervalSec": intervalSec, "uptimeSec": uptime, "bootTimeSec": now.Unix() - uptime,
	}
}

func Percent(part, total uint64) float64 {
	return math.Round(1000*float64(part)/float64(total)) / 10
}

type CPUTimes struct{ Idle, Kernel, User uint64 }

func CPUDelta(prev, cur CPUTimes, cores int) Fields {
	if cur.Idle < prev.Idle || cur.Kernel < prev.Kernel || cur.User < prev.User {
		return nil
	}
	idle, kernel, user := cur.Idle-prev.Idle, cur.Kernel-prev.Kernel, cur.User-prev.User
	// GetSystemTimes includes idle time in the kernel counter.
	total := kernel + user
	if total == 0 || idle > kernel {
		return nil
	}
	return Fields{
		"cores": cores, "usagePercent": Percent(total-idle, total),
		"userPercent": Percent(user, total), "systemPercent": Percent(kernel-idle, total),
		"idlePercent": Percent(idle, total),
	}
}

func Capacity(total, free uint64) Fields {
	if total == 0 || free > total {
		return nil
	}
	return Fields{"totalBytes": total, "usedBytes": total - free, "freeBytes": free, "usagePercent": Percent(total-free, total)}
}
