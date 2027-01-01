package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log"
	"net"
	"net/url"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
)

func run(ctx context.Context, c config, sample func() fields) error {
	enc, err := newEncoder(string(c.EncryptionKey))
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
		log.Printf("MQTT session ended (%v), retry in %s", err, delay)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(delay):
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

// Own the connection so a failed publish can close the transport without
// DISCONNECT. This leaves the broker's retained offline will armed.
func session(ctx context.Context, c config, enc encoder, sample func() fields) error {
	will, err := enc.status(c.NodeID, "offline")
	if err != nil {
		return err
	}
	lost := make(chan error, 1)
	opts := mqtt.NewClientOptions().AddBroker(c.Broker).SetClientID("wxp-"+c.NodeID).
		SetProtocolVersion(4).SetCleanSession(true).SetAutoReconnect(false).
		SetUsername(c.Username).SetPassword(c.Password).
		SetKeepAlive(30*time.Second).SetPingTimeout(5*time.Second).
		SetConnectTimeout(5*time.Second).SetWriteTimeout(3*time.Second).
		SetBinaryWill(c.topic("status"), will, 1, true).
		SetConnectionLostHandler(func(_ mqtt.Client, err error) { lost <- err })
	var transport net.Conn
	opts.SetCustomOpenConnectionFn(func(uri *url.URL, _ mqtt.ClientOptions) (net.Conn, error) {
		var dialErr error
		d := &net.Dialer{Timeout: 5 * time.Second}
		if c.tlsConfig != nil {
			transport, dialErr = (&tls.Dialer{NetDialer: d, Config: c.tlsConfig}).DialContext(ctx, "tcp", uri.Host)
		} else {
			transport, dialErr = d.DialContext(ctx, "tcp", uri.Host)
		}
		return transport, dialErr
	})
	client := mqtt.NewClient(opts)
	token := client.Connect()
	token.Wait()
	if err = token.Error(); err != nil {
		return fmt.Errorf("connect: %w", err)
	}
	defer client.Disconnect(250)
	publishStatus := func(state string) error {
		msg, err := enc.status(c.NodeID, state)
		if err != nil {
			return err
		}
		return wait(client.Publish(c.topic("status"), 1, true, msg), 3*time.Second)
	}
	if err = publishStatus("online"); err != nil {
		transport.Close()
		return err
	}
	log.Printf("MQTT online, node %s", c.NodeID)
	defer func() {
		if client.IsConnectionOpen() {
			if e := publishStatus("offline"); e != nil {
				log.Printf("offline publish: %v", e)
				transport.Close()
			}
		}
	}()
	tick := time.NewTicker(time.Duration(c.Interval) * time.Second)
	defer tick.Stop()
	var limited bool
	for ctx.Err() == nil {
		data, trimmed, err := enc.metrics(sample())
		if err != nil {
			return err
		}
		if trimmed != limited {
			if trimmed {
				log.Printf("metrics exceed %d bytes, limiting port rows or skipping oversized frame", maxWireBytes)
			} else {
				log.Print("metrics back within size limit")
			}
			limited = trimmed
		}
		if len(data) > 0 {
			if err = wait(client.Publish(c.topic("metrics"), 0, false, data), 3*time.Second); err != nil {
				return err
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case err := <-lost:
			return err
		case <-tick.C:
		}
	}
	return nil
}
