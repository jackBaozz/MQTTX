package main

import (
	"math"
	"time"
)

type fields map[string]any

func baseMetrics(c config, now time.Time, host, version string, uptime int64) fields {
	return fields{
		"schemaVersion": 1, "nodeId": c.NodeID, "ts": now.UnixMilli(), "hostname": host,
		"source": "local", "platform": "win32", "arch": "x64",
		"osVersion": "Windows NT " + version, "kernelVersion": version,
		"intervalSec": c.Interval, "uptimeSec": uptime, "bootTimeSec": now.Unix() - uptime,
	}
}

func percent(part, total uint64) float64 {
	return math.Round(1000*float64(part)/float64(total)) / 10
}

type cpuTimes struct{ idle, kernel, user uint64 }

func cpuDelta(prev, cur cpuTimes, cores int) fields {
	if cur.idle < prev.idle || cur.kernel < prev.kernel || cur.user < prev.user {
		return nil
	}
	idle, kernel, user := cur.idle-prev.idle, cur.kernel-prev.kernel, cur.user-prev.user
	// GetSystemTimes includes idle time in the kernel counter.
	total := kernel + user
	if total == 0 || idle > kernel {
		return nil
	}
	return fields{
		"cores": cores, "usagePercent": percent(total-idle, total),
		"userPercent": percent(user, total), "systemPercent": percent(kernel-idle, total),
		"idlePercent": percent(idle, total),
	}
}

func capacity(total, free uint64) fields {
	if total == 0 || free > total {
		return nil
	}
	return fields{"totalBytes": total, "usedBytes": total - free, "freeBytes": free, "usagePercent": percent(total-free, total)}
}

// Failed refreshes do not move the deadline or erase the last good snapshot.
type cache[T any] struct {
	value   T
	expires time.Time
}

func (c *cache[T]) get(now time.Time, ttl time.Duration, read func() (T, error)) (T, error) {
	if now.Before(c.expires) {
		return c.value, nil
	}
	v, err := read()
	if err != nil {
		return c.value, err
	}
	c.value = v
	c.expires = now.Add(ttl)
	return v, nil
}
