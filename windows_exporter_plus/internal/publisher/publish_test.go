package publisher

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"testing"
	"time"

	"github.com/eclipse/paho.mqtt.golang/packets"

	"mqttx/windows_exporter_plus/internal/collector"
	"mqttx/windows_exporter_plus/internal/config"
	"mqttx/windows_exporter_plus/internal/metrics"
)

func TestLogSeverity(t *testing.T) {
	for _, tc := range []struct{ msg, want string }{
		{"2027/01/03 01:20:00 WARN: gpus.nvidia unavailable: ERROR: failed", "warn"},
		{"2027/01/03 01:20:00 ERROR: stop timeout", "error"},
		{"2027/01/03 01:20:00.123456 WARN: hi", "warn"},
		{"2027/01/03 01:20:00 MQTT online", "info"},
		{"ERROR: raw", "error"},
	} {
		if got := LogSeverity(tc.msg); got != tc.want {
			t.Fatalf("LogSeverity(%q) = %q, want %q", tc.msg, got, tc.want)
		}
	}
}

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
		c, err := config.Parse([]byte(fmt.Sprintf(`{"broker":"tcp://%s","nodeId":"win-01","encryptionKey":"%s"}`, ln.Addr(), key)), ".")
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() {
			done <- Run(ctx, c, func() metrics.Fields {
				return collector.BuildContractSample(c, time.Now())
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
				var v metrics.Fields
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
			if req.ProtocolVersion != 4 || !req.WillFlag || !req.WillRetain || req.WillQos != 1 || req.WillTopic != c.Topic("status") || !req.CleanSession {
				t.Fatal(req)
			}
			check(req.WillTopic, req.WillMessage, "offline")
			if err := packets.NewControlPacket(packets.Connack).Write(conn); err != nil {
				t.Fatal(err)
			}
			status := func(kind string) {
				p := read().(*packets.PublishPacket)
				if p.TopicName != c.Topic("status") || !p.Retain || p.Qos != 1 {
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
			if p.TopicName != c.Topic("metrics") || p.Retain || p.Qos != 0 {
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

func TestPublishCancelDuringConnect(t *testing.T) {
	ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	c, err := config.Parse([]byte(fmt.Sprintf(`{"broker":"tcp://%s","nodeId":"win-cancel"}`, ln.Addr())), ".")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	accepted := make(chan struct{})
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		close(accepted)
		// Read CONNECT but never reply with CONNACK.
		_, _ = packets.ReadPacket(conn)
		<-ctx.Done()
		time.Sleep(200 * time.Millisecond)
	}()
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, c, func() metrics.Fields { return metrics.Fields{} })
	}()
	select {
	case <-accepted:
	case <-time.After(2 * time.Second):
		t.Fatal("broker did not accept connection")
	}
	start := time.Now()
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("unexpected error on cancel: %v", err)
		}
		if elapsed := time.Since(start); elapsed > time.Second {
			t.Fatalf("cancel took too long: %s", elapsed)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("run did not exit promptly on cancel during CONNECT")
	}
}

func TestPublishCancelDuringStalledTLS(t *testing.T) {
	ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	c, err := config.Parse([]byte(fmt.Sprintf(`{"broker":"tls://%s","nodeId":"win-tls-cancel"}`, ln.Addr())), ".")
	if err != nil {
		t.Fatal(err)
	}
	c.TLSConfig.InsecureSkipVerify = true
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	accepted := make(chan struct{})
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		close(accepted)
		// Hold TCP open without speaking TLS until the caller cancels.
		<-ctx.Done()
		time.Sleep(200 * time.Millisecond)
	}()
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, c, func() metrics.Fields { return metrics.Fields{} })
	}()
	select {
	case <-accepted:
	case <-time.After(2 * time.Second):
		t.Fatal("TLS listener did not accept connection")
	}
	start := time.Now()
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("unexpected error on cancel: %v", err)
		}
		if elapsed := time.Since(start); elapsed > time.Second {
			t.Fatalf("TLS cancel took too long: %s", elapsed)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("run did not exit promptly on cancel during stalled TLS handshake")
	}
}
