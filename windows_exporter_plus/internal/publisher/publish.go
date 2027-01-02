package publisher

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"net"
	"net/url"
	"strings"
	"sync"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"

	"mqttx/windows_exporter_plus/internal/config"
	"mqttx/windows_exporter_plus/internal/metrics"
)

func LogSeverity(msg string) string {
	body := msg
	if len(body) >= 20 && body[4] == '/' && body[7] == '/' && body[10] == ' ' && body[13] == ':' && body[16] == ':' {
		if sp := strings.IndexByte(body[19:], ' '); sp >= 0 {
			body = body[19+sp+1:]
		}
	}
	switch {
	case strings.HasPrefix(body, "ERROR: "):
		return "error"
	case strings.HasPrefix(body, "WARN: "):
		return "warn"
	default:
		return "info"
	}
}

func jitterDelay(base time.Duration) time.Duration {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return base
	}
	// Uniform ±20% jitter using crypto/rand (Go 1.20 safe).
	frac := float64(binary.LittleEndian.Uint64(b[:])) / float64(^uint64(0))
	factor := 0.8 + 0.4*frac
	return time.Duration(float64(base) * factor)
}

func Run(ctx context.Context, c config.Config, sample func() metrics.Fields) error {
	enc, err := metrics.NewEncoder(string(c.EncryptionKey))
	if err != nil {
		return err
	}
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err = session(ctx, c, enc, sample)
		if ctx.Err() != nil {
			return nil
		}
		if time.Since(started) > time.Minute {
			delay = time.Second
		}
		waitFor := jitterDelay(delay)
		log.Printf("WARN: MQTT session ended (%v), retry in %s", err, waitFor.Round(100*time.Millisecond))
		timer := time.NewTimer(waitFor)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case <-timer.C:
		}
		if delay < time.Minute {
			delay *= 2
			if delay > time.Minute {
				delay = time.Minute
			}
		}
	}
	return nil
}

func wait(token mqtt.Token, timeout time.Duration) error {
	if !token.WaitTimeout(timeout) {
		return errors.New("MQTT timeout")
	}
	return token.Error()
}

func waitCtx(ctx context.Context, token mqtt.Token, timeout time.Duration) error {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-token.Done():
		return token.Error()
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return errors.New("MQTT timeout")
	}
}

// Own the connection so a failed publish can close the transport without
// DISCONNECT. This leaves the broker's retained offline will armed.
func session(ctx context.Context, c config.Config, enc metrics.Encoder, sample func() metrics.Fields) error {
	will, err := enc.Status(c.NodeID, "offline")
	if err != nil {
		return err
	}
	lost := make(chan error, 1)
	opts := mqtt.NewClientOptions().AddBroker(c.Broker).SetClientID("wxp-"+c.NodeID).
		SetProtocolVersion(4).SetCleanSession(true).SetAutoReconnect(false).
		SetUsername(c.Username).SetPassword(c.Password).
		SetKeepAlive(30*time.Second).SetPingTimeout(5*time.Second).
		SetConnectTimeout(5*time.Second).SetWriteTimeout(3*time.Second).
		SetBinaryWill(c.Topic("status"), will, 1, true).
		SetConnectionLostHandler(func(_ mqtt.Client, err error) { lost <- err })
	var (
		mu        sync.Mutex
		transport net.Conn
		closed    bool
	)
	setTransport := func(conn net.Conn) error {
		mu.Lock()
		if closed {
			mu.Unlock()
			conn.Close()
			if err := ctx.Err(); err != nil {
				return err
			}
			return errors.New("connection cancelled")
		}
		transport = conn
		mu.Unlock()
		return nil
	}
	closeTransport := func() {
		mu.Lock()
		closed = true
		conn := transport
		mu.Unlock()
		if conn != nil {
			conn.Close()
		}
	}
	opts.SetCustomOpenConnectionFn(func(uri *url.URL, _ mqtt.ClientOptions) (net.Conn, error) {
		dialCtx, dialCancel := context.WithTimeout(ctx, 5*time.Second)
		defer dialCancel()
		d := &net.Dialer{Timeout: 5 * time.Second}
		var (
			conn    net.Conn
			dialErr error
		)
		if c.TLSConfig != nil {
			conn, dialErr = (&tls.Dialer{NetDialer: d, Config: c.TLSConfig}).DialContext(dialCtx, "tcp", uri.Host)
		} else {
			conn, dialErr = d.DialContext(dialCtx, "tcp", uri.Host)
		}
		if dialErr == nil {
			if err := setTransport(conn); err != nil {
				return nil, err
			}
		}
		return conn, dialErr
	})
	client := mqtt.NewClient(opts)
	if err = waitCtx(ctx, client.Connect(), 5*time.Second); err != nil {
		closeTransport()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("connect: %w", err)
	}
	if ctx.Err() != nil {
		closeTransport()
		return ctx.Err()
	}
	defer client.Disconnect(250)
	publishStatus := func(statusCtx context.Context, state string, timeout time.Duration) error {
		msg, err := enc.Status(c.NodeID, state)
		if err != nil {
			return err
		}
		token := client.Publish(c.Topic("status"), 1, true, msg)
		if statusCtx != nil {
			return waitCtx(statusCtx, token, timeout)
		}
		return wait(token, timeout)
	}
	if err = publishStatus(ctx, "online", 3*time.Second); err != nil {
		closeTransport()
		return err
	}
	log.Printf("MQTT online, node %s", c.NodeID)
	defer func() {
		if client.IsConnectionOpen() {
			if e := publishStatus(nil, "offline", 2*time.Second); e != nil {
				log.Printf("WARN: offline publish: %v", e)
				closeTransport()
			}
		}
	}()
	tick := time.NewTicker(time.Duration(c.Interval) * time.Second)
	defer tick.Stop()
	var limited bool
	for ctx.Err() == nil {
		snapshot := sample()
		if ctx.Err() != nil {
			return nil
		}
		data, trimmed, err := enc.Metrics(snapshot)
		if err != nil {
			return err
		}
		if trimmed != limited {
			if trimmed {
				log.Printf("WARN: metrics exceed %d bytes, limiting port rows or skipping oversized frame", metrics.MaxWireBytes)
			} else {
				log.Print("metrics back within size limit")
			}
			limited = trimmed
		}
		if ctx.Err() != nil {
			return nil
		}
		if len(data) > 0 {
			if err = waitCtx(ctx, client.Publish(c.Topic("metrics"), 0, false, data), 3*time.Second); err != nil {
				return err
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case err = <-lost:
			return err
		case <-tick.C:
		}
	}
	return nil
}
