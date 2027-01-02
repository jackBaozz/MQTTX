package metrics

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestCPUDeltaAndCapacity(t *testing.T) {
	prev := CPUTimes{Idle: 10, Kernel: 20, User: 30}
	m := CPUDelta(prev, CPUTimes{Idle: 30, Kernel: 100, User: 50}, 4)
	if m["usagePercent"] != 80.0 || m["systemPercent"] != 60.0 || m["userPercent"] != 20.0 {
		t.Fatal(m)
	}
	if CPUDelta(prev, prev, 4) != nil || CPUDelta(prev, CPUTimes{}, 4) != nil || CPUDelta(prev, CPUTimes{Idle: 40, Kernel: 25, User: 32}, 4) != nil {
		t.Fatal("invalid CPU delta")
	}
	if Capacity(0, 0) != nil || Capacity(1, 2) != nil || Capacity(3, 2)["usagePercent"] != 33.3 {
		t.Fatal("capacity")
	}
}

func TestLargePortPayload(t *testing.T) {
	ports := make([]Fields, 256)
	for i := range ports {
		ports[i] = Fields{"port": i + 1, "processPath": strings.Repeat("服", 1024)}
	}
	m := Fields{"nodeId": "node", "ports": ports}
	for _, pass := range []string{"", "test"} {
		enc, err := NewEncoder(pass)
		if err != nil {
			t.Fatal(err)
		}
		data, limited, err := enc.Metrics(m)
		if err != nil || !limited || len(data) > MaxWireBytes || !json.Valid(data) || len(m["ports"].([]Fields)) != 256 {
			t.Fatal(len(data), err)
		}
	}
}
