//go:build windows && amd64

package collector

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"mqttx/windows_exporter_plus/internal/metrics"
)

var (
	pdh           = windows.NewLazySystemDLL("pdh.dll")
	openQuery     = pdh.NewProc("PdhOpenQueryW")
	addCounter    = pdh.NewProc("PdhAddEnglishCounterW")
	collectData   = pdh.NewProc("PdhCollectQueryData")
	getArray      = pdh.NewProc("PdhGetFormattedCounterArrayW")
	getValue      = pdh.NewProc("PdhGetFormattedCounterValue")
	closeQuery    = pdh.NewProc("PdhCloseQuery")
	enumPageFiles = windows.NewLazySystemDLL("psapi.dll").NewProc("EnumPageFilesW")
)

const (
	pdhMoreData = 0x800007d2
	pdhDouble   = 0x200 | 0x1000 | 0x8000 // DOUBLE | NOSCALE | NOCAP100
)

type pdhValue struct {
	status uint32
	value  float64
}
type pdhItem struct {
	name *uint16
	data pdhValue
}

func pdhError(code uintptr) error { return fmt.Errorf("PDH status 0x%08x", uint32(code)) }

func readCounter(handle uintptr, array bool) (counterValues, error) {
	values := counterValues{}
	if !array {
		var val pdhValue
		code, _, _ := getValue.Call(handle, pdhDouble, 0, uintptr(unsafe.Pointer(&val)))
		if code != 0 {
			return nil, pdhError(code)
		}
		if val.status > 1 || !validCounter(val.value) {
			return nil, errors.New("invalid PDH value")
		}
		values[""] = val.value
		return values, nil
	}
	for attempt := 0; attempt < 3; attempt++ {
		var size, count uint32
		code, _, _ := getArray.Call(handle, pdhDouble, uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&count)), 0)
		if uint32(code) != pdhMoreData {
			return nil, pdhError(code)
		}
		if size == 0 || size > 2<<20 {
			return nil, errors.New("invalid PDH array size")
		}
		// Names and PDH_FMT_COUNTERVALUE_ITEM_W rows share this buffer.
		buf := make([]byte, size)
		code, _, _ = getArray.Call(handle, pdhDouble, uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&count)), uintptr(unsafe.Pointer(&buf[0])))
		if uint32(code) == pdhMoreData {
			continue
		}
		if code != 0 {
			return nil, pdhError(code)
		}
		if int(count) > len(buf)/int(unsafe.Sizeof(pdhItem{})) {
			return nil, errors.New("short PDH array")
		}
		for _, item := range unsafe.Slice((*pdhItem)(unsafe.Pointer(&buf[0])), int(count)) {
			if item.name != nil && item.data.status <= 1 && validCounter(item.data.value) {
				values[windows.UTF16PtrToString(item.name)] = item.data.value
			}
		}
		if len(values) == 0 {
			return nil, errors.New("no usable PDH instances")
		}
		return values, nil
	}
	return nil, errors.New("unstable PDH instance count")
}

type performanceQuery struct {
	specs   []counterSpec
	query   uintptr
	handles map[string]uintptr
	retry   time.Time
}

func (q *performanceQuery) close() {
	if q.query != 0 {
		closeQuery.Call(q.query)
	}
	q.query = 0
	q.handles = nil
}

func (q *performanceQuery) open() error {
	for _, proc := range []*windows.LazyProc{openQuery, addCounter, collectData, getArray, getValue, closeQuery} {
		if err := proc.Find(); err != nil {
			return err
		}
	}
	code, _, _ := openQuery.Call(0, 0, uintptr(unsafe.Pointer(&q.query)))
	if code != 0 {
		return pdhError(code)
	}
	q.handles = make(map[string]uintptr)
	return nil
}

// One long-lived query for all enabled counters. A failed registration must
// not reset the baselines of the counters that are still working.
func (q *performanceQuery) sample(report func(string, error), prime bool) readings {
	if len(q.specs) == 0 {
		return nil
	}
	now := time.Now()
	if !now.Before(q.retry) && len(q.handles) < len(q.specs) {
		q.retry = now.Add(30 * time.Second)
		if q.query == 0 {
			if err := q.open(); err != nil {
				report("PDH", err)
				return nil
			}
		}
		for _, spec := range q.specs {
			if q.handles[spec.key] != 0 {
				continue
			}
			path, _ := windows.UTF16PtrFromString(spec.path)
			var h uintptr
			code, _, _ := addCounter.Call(q.query, uintptr(unsafe.Pointer(path)), 0, uintptr(unsafe.Pointer(&h)))
			if code != 0 {
				report(spec.key, pdhError(code))
				continue
			}
			q.handles[spec.key] = h
		}
	}
	if len(q.handles) == 0 {
		return nil
	}
	code, _, _ := collectData.Call(q.query)
	if code != 0 {
		report("PDH", pdhError(code))
		q.close()
		q.retry = now.Add(5 * time.Second)
		return nil
	}
	report("PDH", nil)
	if prime {
		return nil
	}
	r := readings{}
	for _, spec := range q.specs {
		h := q.handles[spec.key]
		if h == 0 {
			continue
		}
		values, err := readCounter(h, spec.array)
		report(spec.key, err)
		if err == nil {
			r[spec.key] = values
		}
	}
	return r
}

func cpuMetadata(on map[string]bool) metrics.Fields {
	out := metrics.Fields{}
	if !on["cpu.model"] && !on["cpu.speedMhz"] {
		return out
	}
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, `HARDWARE\DESCRIPTION\System\CentralProcessor\0`, registry.QUERY_VALUE)
	if err != nil {
		return out
	}
	defer key.Close()
	if on["cpu.model"] {
		if name, _, err := key.GetStringValue("ProcessorNameString"); err == nil {
			out["model"] = strings.TrimSpace(name)
		}
	}
	if on["cpu.speedMhz"] {
		if mhz, _, err := key.GetIntegerValue("~MHz"); err == nil && mhz > 0 {
			out["speedMhz"] = mhz
		}
	}
	return out
}

type pageFileInfo struct {
	size, reserved    uint32
	total, used, peak uintptr
}

// Register once. The callback runs synchronously within EnumPageFilesW.
var sumPageFiles = windows.NewCallback(func(sum *pageTotals, info *pageFileInfo, _ *uint16) uintptr {
	sum.total += uint64(info.total)
	sum.used += uint64(info.used)
	return 1
})

func addPageFiles(memory metrics.Fields) error {
	if err := enumPageFiles.Find(); err != nil {
		return err
	}
	var sum pageTotals
	ok, _, err := enumPageFiles.Call(sumPageFiles, uintptr(unsafe.Pointer(&sum)))
	if ok == 0 {
		return err
	}
	sum.apply(memory, uint64(os.Getpagesize()))
	return nil
}
