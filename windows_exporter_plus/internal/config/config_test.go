package config

import "testing"

func TestConfig(t *testing.T) {
	c, err := Load("../../config.example.json")
	if err != nil || c.Interval != 3 || len(c.Collectors) != 10 || !c.Enabled["ports.processPath"] || !c.Enabled["gpus"] || !c.Enabled["gpus.clocks"] || c.Topic("metrics") != "telemetry/nodes/win-srv-01/metrics" {
		t.Fatal(c, err)
	}
	c, err = Parse([]byte(`{"broker":"tls://example.org:8883","nodeId":"a","topicPrefix":"fleet//east/","collectors":["memory"]}`), ".")
	if err != nil || c.TLSConfig.ServerName != "example.org" || c.TLSConfig.InsecureSkipVerify || c.Topic("status") != "fleet/east/a/status" || len(c.Collectors) != 1 || !c.Enabled["memory"] || c.Enabled["cpu.model"] {
		t.Fatal(c, err)
	}
	for _, extra := range []string{`"unexpected":true`, `"Enabled":{}`, `"intervalSec":0`, `"intervalSec":1000`, `"collectors":[]`, `"collectors":["gpu"]`, `"collectors":["cpu","cpu"]`, `"topicPrefix":"a/+"`, `"encryptionKey":"a b"`, `"password":"secret"`, `"caFile":"x"`} {
		if _, err := Parse([]byte(`{"broker":"tcp://localhost:1883","nodeId":"a",`+extra+"}"), "."); err == nil {
			t.Fatal(extra)
		}
	}
	for _, bad := range []string{`{"broker":"tcp://localhost:1883","nodeId":"a/b"}`, `{"broker":"tcp://a:b@host:1883","nodeId":"a"}`, `{"broker":"tcp://host:0","nodeId":"a"}`, `{"broker":"tcp://host:1883","nodeId":"a"}{}`} {
		if _, err := Parse([]byte(bad), "."); err == nil {
			t.Fatal(bad)
		}
	}
}

func TestMetricSelection(t *testing.T) {
	read := func(input string) (Config, error) {
		return Parse([]byte(`{"nodeId":"win","broker":"tcp://host:1883",`+input+"}"), ".")
	}
	c, err := read(`"collectors":["diskIo"],"metrics":{"diskIo.readBytesPerSec":false,"diskIo.writeBytesPerSec":false,"ports.processPath":true}`)
	if err != nil || c.Enabled["ports.processPath"] {
		t.Fatal(c, err)
	}
	c, err = read(`"collectors":["ports","memory"]`)
	if err != nil || c.Enabled["ports.processName"] || c.Enabled["ports.processPath"] {
		t.Fatal(c, err)
	}
	c, err = Load("../../config.example.json")
	if err != nil || len(c.Metrics) != len(detailDefaults) {
		t.Fatal(err)
	}
	for key := range detailDefaults {
		if !c.Enabled[key] {
			t.Fatal(key)
		}
	}
	for _, bad := range []string{
		`"encryptionKey":null`, `"encryptionKey":42`, `"metrics":{"ports.path":true}`, `"metrics":{"ports.processName":null}`,
		`"collectors":["diskIo"],"metrics":{"diskIo.readBytesPerSec":false,"diskIo.writeBytesPerSec":false,"diskIo.iops":false}`,
		`"collectors":["gpu"]`, `"metrics":{"gpus.unknown":true}`,
	} {
		if _, err := read(bad); err == nil {
			t.Fatal(bad)
		}
	}
	c, err = read(`"collectors":["gpus"],"metrics":{"gpus.temperature":false,"gpus.fan":false}`)
	if err != nil || !c.Enabled["gpus"] || !c.Enabled["gpus.identity"] || !c.Enabled["gpus.memory"] || c.Enabled["gpus.temperature"] || c.Enabled["gpus.fan"] {
		t.Fatal(c, err)
	}
}
