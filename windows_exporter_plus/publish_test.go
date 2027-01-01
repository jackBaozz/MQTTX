package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"testing"
	"time"

	"github.com/eclipse/paho.mqtt.golang/packets"
)

// A loopback MQTT peer inspects actual CONNECT/PUBLISH flags, drops the
// first transport and acknowledges the replacement session's shutdown.
func TestMQTT(t *testing.T) {
	for _, key := range []string{"", "contract-test"} {
		ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
		if err != nil {
			t.Fatal(err)
		}
		defer ln.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		c, err := parseConfig([]byte(fmt.Sprintf(`{"broker":"tcp://%s","nodeId":"win-01","encryptionKey":"%s"}`, ln.Addr(), key)), ".")
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() {
			done <- run(ctx, c, func() fields {
				m := baseMetrics(c, time.Now(), "测试机", "6.3.9600", 3600)
				m["cpu"] = cpuDelta(cpuTimes{}, cpuTimes{2, 6, 4}, 2)
				m["memory"] = capacity(1000, 300)
				applyCounters(m, readings{
					"diskIo.readBytesPerSec":  {"0 C:": 4096, "_Total": 4096},
					"diskIo.writeBytesPerSec": {"0 C:": 2048},
					"diskIo.iops":             {"0 C:": 123.5},
					"load":                    {"": 2}, "cpu.irqPercent": {"": 0.5}, "cpu.perCoreUsagePercent": {"0,0": 13, "0,1": 88},
				}, true)
				pageTotals{100, 25}.apply(m["memory"].(fields), 4096)
				m["ports"] = []fields{endpoint{protocol: "tcp", address: "::", port: 1883, pid: 1234, owner: processInfo{"测试.exe", `C:\服务\测试.exe`}}.metric(true, true)}
				nic := adapter{name: "以太网", mac: "11:22:33:44:55:66"}
				nic.addAddress(net.ParseIP("10.0.0.1"), 24)
				iface := netSample{packets: traffic{rx: 123}}.metric(netSample{}, map[string]bool{"network.packets": true})
				iface["name"] = nic.name
				nic.details(iface)
				m["network"] = []fields{iface}
				return m
			})
		}()
		for attempt := 0; attempt < 2; attempt++ {
			deadline := time.Now().Add(5 * time.Second)
			ln.SetDeadline(deadline)
			conn, err := ln.Accept()
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			conn.SetDeadline(deadline)
			read := func() packets.ControlPacket {
				p, err := packets.ReadPacket(conn)
				if err != nil {
					t.Fatal(err)
				}
				return p
			}
			check := func(topic string, data []byte, kind string) {
				var v fields
				if err := json.Unmarshal(data, &v); err != nil {
					t.Fatal(err)
				}
				if key == "" {
					if kind == "metrics" && v["cpu"] == nil || kind != "metrics" && v["status"] != kind {
						t.Fatal(v)
					}
				} else if v["encrypted"] != true || v["nodeId"] != nil {
					t.Fatal("plaintext leak")
				}
				if attempt == 1 {
					fmt.Printf("CONTRACT %s %s %s\n", kind, topic, data)
				}
			}
			req := read().(*packets.ConnectPacket)
			if req.ProtocolVersion != 4 || !req.WillFlag || !req.WillRetain || req.WillQos != 1 || req.WillTopic != c.topic("status") || !req.CleanSession {
				t.Fatal(req)
			}
			check(req.WillTopic, req.WillMessage, "offline")
			if err := packets.NewControlPacket(packets.Connack).Write(conn); err != nil {
				t.Fatal(err)
			}
			status := func(kind string) {
				p := read().(*packets.PublishPacket)
				if p.TopicName != c.topic("status") || !p.Retain || p.Qos != 1 {
					t.Fatal(p)
				}
				check(p.TopicName, p.Payload, kind)
				ack := packets.NewControlPacket(packets.Puback).(*packets.PubackPacket)
				ack.MessageID = p.MessageID
				if err := ack.Write(conn); err != nil {
					t.Fatal(err)
				}
			}
			status("online")
			p := read().(*packets.PublishPacket)
			if p.TopicName != c.topic("metrics") || p.Retain || p.Qos != 0 {
				t.Fatal(p)
			}
			check(p.TopicName, p.Payload, "metrics")
			if attempt == 0 {
				conn.Close()
				continue
			}
			cancel()
			status("offline")
			if _, ok := read().(*packets.DisconnectPacket); !ok {
				t.Fatal("missing DISCONNECT")
			}
		}
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(time.Second):
			t.Fatal("shutdown timeout")
		}
	}
}
