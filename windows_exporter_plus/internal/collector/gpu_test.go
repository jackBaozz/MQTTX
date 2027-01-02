package collector

import (
	"reflect"
	"testing"

	"mqttx/windows_exporter_plus/internal/metrics"
)

func TestParseNvidiaSmiCSV(t *testing.T) {
	csv := stringsJoin(
		"NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.",
		"1, GPU-bbb, 00000000:02:00.0, NVIDIA RTX A4000, 551.86, 12.34, 8.9, 16376, 2048, [N/A], 52.6, 45.25, 140.0, [Not Supported], 1560.4, 7000.6",
		"0, GPU-aaa, 00000000:01:00.0, NVIDIA GeForce RTX 4090, 551.86, 105, 42.1, 24564, 12282, 12282, 68.2, 320.5, 450.0, 61.5, 2520, 10501",
		"2, [N/A], [Unknown Error], Err!, 551.86, 0, 0, 1000, 0, 1000, 40, 10, 100, 0, 100, 100",
		"3, GPU-ccc, 00000000:03:00.0, NVIDIA L4, 551.86, -1, -2, 23034, 1000, 22034, 999, -5, 72, -10, -1, 5000",
		"bad,row",
	)
	gpus := parseNvidiaSmiCSV(csv)
	if len(gpus) != 3 {
		t.Fatalf("expected 3 GPUs, got %d: %+v", len(gpus), gpus)
	}
	if gpus[0].index != 0 || gpus[0].name != "NVIDIA GeForce RTX 4090" || gpus[0].vendor != "NVIDIA" {
		t.Fatalf("unexpected gpu[0]: %+v", gpus[0])
	}
	if *gpus[0].usagePercent != 100 || *gpus[0].memoryUtilizationPercent != 42.1 ||
		*gpus[0].memoryTotalBytes != 24564*mibBytes || *gpus[0].memoryUsedBytes != 12282*mibBytes ||
		*gpus[0].memoryFreeBytes != 12282*mibBytes || *gpus[0].memoryUsagePercent != 50 ||
		*gpus[0].temperatureC != 68.2 || *gpus[0].powerDrawW != 320.5 || *gpus[0].powerLimitW != 450 ||
		*gpus[0].fanSpeedPercent != 61.5 || *gpus[0].clockGraphicsMhz != 2520 || *gpus[0].clockMemoryMhz != 10501 {
		t.Fatalf("unexpected gpu[0] values: %+v", gpus[0])
	}
	if gpus[1].index != 1 || gpus[1].fanSpeedPercent != nil || gpus[1].memoryFreeBytes == nil ||
		*gpus[1].memoryFreeBytes != (16376-2048)*mibBytes || *gpus[1].usagePercent != 12.3 ||
		*gpus[1].powerDrawW != 45.3 || *gpus[1].clockGraphicsMhz != 1560 || *gpus[1].clockMemoryMhz != 7001 {
		t.Fatalf("unexpected gpu[1] values: %+v", gpus[1])
	}
	if gpus[2].index != 3 || gpus[2].usagePercent != nil || gpus[2].memoryUtilizationPercent != nil ||
		gpus[2].temperatureC != nil || gpus[2].powerDrawW != nil ||
		gpus[2].fanSpeedPercent != nil || gpus[2].clockGraphicsMhz != nil || *gpus[2].clockMemoryMhz != 5000 {
		t.Fatalf("unexpected gpu[2] values: %+v", gpus[2])
	}
}

func stringsJoin(lines ...string) string {
	var out string
	for i, line := range lines {
		if i > 0 {
			out += "\r\n"
		}
		out += line
	}
	return out
}

func TestVirtualDisplayAndVendor(t *testing.T) {
	for _, tc := range []struct {
		name, vendor string
		virtual      bool
		wantVendor   string
	}{
		{"NVIDIA GeForce RTX 4090", "NVIDIA Corporation", false, "NVIDIA"},
		{"AMD Radeon RX 7900 XTX", "Advanced Micro Devices, Inc.", false, "AMD"},
		{"Intel(R) Arc(TM) A770", "Intel Corporation", false, "Intel"},
		{"MTT S80", "Moore Threads", false, "Moore Threads"},
		{"Ascend 910", "Huawei", false, "Huawei"},
		{"Microsoft Basic Display Adapter", "Microsoft", true, "Microsoft"},
		{"VMware SVGA 3D", "VMware, Inc.", true, "VMware, Inc."},
		{"Microsoft Hyper-V Video", "Microsoft", true, "Microsoft"},
		{"Parsec Virtual Display Adapter", "Parsec", true, "Parsec"},
		{"ASPEED Graphics Family(WDDM)", "ASPEED", true, "ASPEED"},
		{"Red Hat QXL controller", "Red Hat", true, "Red Hat"},
		{"Citrix Indirect Display Adapter", "Citrix", true, "Citrix"},
	} {
		if got := normalizeGpuVendor(tc.vendor, tc.name); got != tc.wantVendor {
			t.Errorf("normalizeGpuVendor(%q, %q) = %q, want %q", tc.vendor, tc.name, got, tc.wantVendor)
		}
		if got := isVirtualDisplayAdapter(tc.name, tc.vendor); got != tc.virtual {
			t.Errorf("isVirtualDisplayAdapter(%q, %q) = %v, want %v", tc.name, tc.vendor, got, tc.virtual)
		}
	}
}

func TestWddmCountersAndAttach(t *testing.T) {
	engine := counterValues{
		"pid_100_luid_0x00000000_0x0000abcd_phys_0_eng_0_engtype_3D":               30.2,
		"pid_200_luid_0x00000000_0x0000abcd_phys_0_eng_0_engtype_3D":               25.4,
		"pid_200_luid_0x00000000_0x0000abcd_phys_0_eng_1_engtype_Video Processing": 20.0,
		"pid_201_luid_0x00000000_0x0000abcd_phys_0_eng_1_engtype_Video Processing": 30.0,
		"pid_300_luid_0x00000000_0x0000ef01_phys_0_eng_0_engtype_Compute_0":        40.0,
		"pid_301_luid_0x00000000_0x0000ef01_phys_0_eng_0_engtype_Compute_1":        35.0,
		"pid_400_luid_0x00000000_0x0000ef01_phys_0_eng_0_engtype_LegacyOverlay":    -1,
	}
	mem := counterValues{
		"luid_0x00000000_0x0000abcd_phys_0": 1024,
		"luid_0x00000000_0x0000abcd_phys_1": 2048,
		"luid_0x00000000_0x0000ef01_phys_0": 0,
	}
	perf := parseWddmGpuCounters(engine, mem)
	if len(perf) != 2 {
		t.Fatalf("expected 2 luids, got %+v", perf)
	}
	if perf[0].luid != "0x00000000_0x0000abcd" || *perf[0].utilization != 55.6 || *perf[0].dedicatedUsed != 3072 {
		t.Fatalf("unexpected perf[0]: %+v", perf[0])
	}
	if perf[1].luid != "0x00000000_0x0000ef01" || *perf[1].utilization != 40.0 || *perf[1].dedicatedUsed != 0 {
		t.Fatalf("unexpected perf[1]: %+v", perf[1])
	}

	// Verify Video Processing sums cleanly within its own engine bucket.
	vpPerf := parseWddmGpuCounters(counterValues{
		"pid_1_luid_0x00000000_0x00001234_phys_0_eng_0_engtype_Video Processing": 20.0,
		"pid_2_luid_0x00000000_0x00001234_phys_0_eng_0_engtype_Video Processing": 30.0,
	}, nil)
	if len(vpPerf) != 1 || vpPerf[0].utilization == nil || *vpPerf[0].utilization != 50.0 {
		t.Fatalf("unexpected Video Processing WDDM perf: %+v", vpPerf)
	}

	// Single non-NVIDIA GPU matches the unique entry with DedicatedUsed > 0.
	single := []gpuMetric{{index: 0, name: "Intel(R) UHD Graphics 770", vendor: "Intel", memoryTotalBytes: uint64Ptr(4096)}}
	attachWddmPerf(single, perf)
	if single[0].usagePercent == nil || *single[0].usagePercent != 55.6 ||
		*single[0].memoryUsedBytes != 3072 || *single[0].memoryFreeBytes != 1024 ||
		*single[0].memoryUsagePercent != 75 {
		t.Fatalf("unexpected attached GPU: %+v", single[0])
	}

	// Multi-GPU host must NOT misattribute ambiguous counters.
	multi := []gpuMetric{
		{index: 0, name: "AMD Radeon RX 7900", vendor: "AMD"},
		{index: 1, name: "Intel UHD", vendor: "Intel"},
	}
	attachWddmPerf(multi, perf)
	if multi[0].usagePercent != nil || multi[1].usagePercent != nil {
		t.Fatalf("multi-GPU should not receive ambiguous WDDM counters: %+v", multi)
	}

	// NVIDIA GPU must be skipped by WDDM attachment.
	nv := []gpuMetric{{index: 0, name: "NVIDIA GeForce RTX 4090", vendor: "NVIDIA"}}
	attachWddmPerf(nv, perf[:1])
	if nv[0].usagePercent != nil {
		t.Fatalf("NVIDIA GPU should not receive WDDM counters: %+v", nv)
	}

	// shouldSampleWddm must only return true when the entire host has one non-NVIDIA GPU.
	intel := gpuMetric{index: 0, name: "Intel(R) UHD Graphics 770", vendor: "Intel"}
	amd := gpuMetric{index: 1, name: "AMD Radeon RX 7900", vendor: "AMD"}
	nvidia := gpuMetric{index: 0, name: "NVIDIA GeForce RTX 4090", vendor: "NVIDIA"}
	if !shouldSampleWddm(nil, []gpuMetric{intel}) {
		t.Fatal("expected single non-NVIDIA GPU to sample WDDM")
	}
	if shouldSampleWddm([]gpuMetric{nvidia}, []gpuMetric{nvidia, intel}) {
		t.Fatal("hybrid NVIDIA + Intel host must NOT sample WDDM onto Intel iGPU")
	}
	if shouldSampleWddm(nil, []gpuMetric{nvidia, intel}) {
		t.Fatal("hybrid host must NOT sample WDDM even if nvidia-smi failed")
	}
	if shouldSampleWddm([]gpuMetric{nvidia}, []gpuMetric{intel}) {
		t.Fatal("host with primary NVIDIA GPU must NOT sample WDDM onto secondary Intel GPU")
	}
	if shouldSampleWddm(nil, []gpuMetric{nvidia}) {
		t.Fatal("NVIDIA-only host must NOT sample WDDM")
	}
	if shouldSampleWddm(nil, []gpuMetric{intel, amd}) {
		t.Fatal("dual non-NVIDIA GPU host must NOT sample WDDM")
	}
}

func TestMergeGpuListsAndToFields(t *testing.T) {
	if got := normalizePciBusId("00000000:01:00.0"); got != "0:01:00.0" {
		t.Fatalf("normalizePciBusId = %q", got)
	}
	primary := []gpuMetric{
		{
			index:                    0,
			name:                     "NVIDIA GeForce RTX 4090",
			vendor:                   "NVIDIA",
			uuid:                     "GPU-aaa",
			pciBusId:                 "00000000:01:00.0",
			driverVersion:            "551.86",
			usagePercent:             floatPtr(50),
			memoryUtilizationPercent: floatPtr(25),
			memoryTotalBytes:         uint64Ptr(1000),
			memoryUsedBytes:          uint64Ptr(250),
			memoryFreeBytes:          uint64Ptr(750),
			memoryUsagePercent:       floatPtr(25),
			temperatureC:             floatPtr(65),
			powerDrawW:               floatPtr(200),
			powerLimitW:              floatPtr(450),
			fanSpeedPercent:          floatPtr(40),
			clockGraphicsMhz:         intPtr(2100),
			clockMemoryMhz:           intPtr(10500),
		},
	}
	secondary := []gpuMetric{
		{index: 0, name: "NVIDIA GeForce RTX 4090", vendor: "NVIDIA"},
		{index: 1, name: "Intel UHD 770", vendor: "Intel", pciBusId: "0:01:00.0"},
		{index: 0, name: "Intel Arc A770", vendor: "Intel", pciBusId: "0:03:00.0"},
	}
	merged := mergeGpuLists(primary, secondary)
	if len(merged) != 2 || merged[0].index != 0 || merged[1].index != 1 || merged[1].name != "Intel Arc A770" {
		t.Fatalf("unexpected merged GPUs: %+v", merged)
	}

	minimal := merged[0].toFields(map[string]bool{"gpus": true})
	wantMinimal := metrics.Fields{"index": 0, "name": "NVIDIA GeForce RTX 4090", "vendor": "NVIDIA", "usagePercent": 50.0}
	if !reflect.DeepEqual(minimal, wantMinimal) {
		t.Fatalf("minimal fields = %+v, want %+v", minimal, wantMinimal)
	}

	allOn := map[string]bool{
		"gpus": true, "gpus.identity": true, "gpus.memory": true,
		"gpus.temperature": true, "gpus.power": true, "gpus.fan": true, "gpus.clocks": true,
	}
	full := merged[0].toFields(allOn)
	for _, key := range []string{
		"index", "name", "vendor", "uuid", "pciBusId", "driverVersion",
		"usagePercent", "memoryUtilizationPercent", "memoryTotalBytes", "memoryUsedBytes",
		"memoryFreeBytes", "memoryUsagePercent", "temperatureC", "powerDrawW",
		"powerLimitW", "fanSpeedPercent", "clockGraphicsMhz", "clockMemoryMhz",
	} {
		if full[key] == nil {
			t.Errorf("missing expected field %s in %+v", key, full)
		}
	}
}

func TestCappedBuffer(t *testing.T) {
	b := &cappedBuffer{limit: 5}
	for _, chunk := range []string{"abc", "defg", "hij"} {
		n, err := b.Write([]byte(chunk))
		if err != nil || n != len(chunk) {
			t.Fatalf("Write(%q) = (%d, %v), want (%d, nil)", chunk, n, err, len(chunk))
		}
	}
	if !b.truncated || b.buf.String() != "abcde" {
		t.Fatalf("got truncated=%v buf=%q, want true %q", b.truncated, b.buf.String(), "abcde")
	}

	calls := 0
	b2 := &cappedBuffer{limit: 4, onOverflow: func() { calls++ }}
	for _, chunk := range []string{"ab", "cdef", "gh"} {
		n, err := b2.Write([]byte(chunk))
		if err != nil || n != len(chunk) {
			t.Fatalf("Write(%q) = (%d, %v), want (%d, nil)", chunk, n, err, len(chunk))
		}
	}
	if !b2.truncated || b2.buf.String() != "abcd" || calls != 1 {
		t.Fatalf("got truncated=%v buf=%q calls=%d, want true %q 1", b2.truncated, b2.buf.String(), calls, "abcd")
	}
}

func TestCleanRegAdapterName(t *testing.T) {
	for _, tc := range []struct {
		raw, want string
	}{
		{"@oem14.inf,%nvidia_dev.1eb8%;Tesla T4", "Tesla T4"},
		{"@display.inf,%stdvga%;Microsoft Basic Display Adapter", "Microsoft Basic Display Adapter"},
		{"@oem14.inf,%id%", ""},
		{"@oem14.inf,%id%;", ""},
		{"@oem14.inf,%id%;  RTX 4090  ", "RTX 4090"},
		{"  NVIDIA GeForce RTX 4090  ", "NVIDIA GeForce RTX 4090"},
		{"", ""},
	} {
		if got := cleanRegAdapterName(tc.raw); got != tc.want {
			t.Errorf("cleanRegAdapterName(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestSortVideoDeviceNames(t *testing.T) {
	names := []string{`\Device\Video10`, `\Device\Other`, `\Device\Video2`, `\Device\Video0`, `\Device\Video1`}
	sortVideoDeviceNames(names)
	want := []string{`\Device\Video0`, `\Device\Video1`, `\Device\Video2`, `\Device\Video10`, `\Device\Other`}
	if !reflect.DeepEqual(names, want) {
		t.Fatalf("sortVideoDeviceNames = %v, want %v", names, want)
	}
}
