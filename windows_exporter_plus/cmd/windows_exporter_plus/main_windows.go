//go:build windows && amd64

package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/eventlog"
	"golang.org/x/sys/windows/svc/mgr"

	"mqttx/windows_exporter_plus/internal/collector"
	"mqttx/windows_exporter_plus/internal/config"
	"mqttx/windows_exporter_plus/internal/metrics"
	"mqttx/windows_exporter_plus/internal/publisher"
)

const serviceName = "MQTTXWindowsExporterPlus"

var version = "1.14.1-plus"

func main() {
	if err := execute(); err != nil {
		log.Fatal(err)
	}
}

func execute() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	path := flag.String("config", filepath.Join(filepath.Dir(exe), "config.json"), "JSON config path")
	mode := flag.String("mode", "run", "run, check, once, install, uninstall or service")
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.Parse()
	if flag.NArg() != 0 {
		return errors.New("unexpected arguments")
	}
	if *showVersion {
		fmt.Println("windows_exporter_plus", version)
		return nil
	}
	file, err := filepath.Abs(*path)
	if err != nil {
		return err
	}
	if *mode == "uninstall" {
		return uninstall()
	}
	if *mode == "service" {
		return svc.Run(serviceName, service{file})
	}
	c, err := config.Load(file)
	if err != nil {
		return err
	}
	switch *mode {
	case "check":
		var keys []string
		for key := range c.Enabled {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		fmt.Println("OK", c.Topic("metrics"), keys)
		return nil
	case "once":
		ctx := context.Background()
		s := collector.NewReady(ctx, c)
		defer s.Close()
		return json.NewEncoder(os.Stdout).Encode(s.Sample(ctx))
	case "install":
		return install(exe, file)
	case "run":
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
		defer cancel()
		return runSampler(ctx, c)
	default:
		return fmt.Errorf("unknown mode %q", *mode)
	}
}

func runSampler(ctx context.Context, c config.Config) error {
	s := collector.NewReady(ctx, c)
	defer s.Close()
	if ctx.Err() != nil {
		return nil
	}
	return publisher.Run(ctx, c, func() metrics.Fields { return s.Sample(ctx) })
}

func install(exe, file string) error {
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	svcHandle, err := m.CreateService(serviceName, exe, mgr.Config{
		DisplayName:      "MQTTX Windows Exporter Plus",
		Description:      "Collects Windows host metrics and publishes them to MQTT for MQTTX Node Monitor.",
		StartType:        mgr.StartAutomatic,
		ErrorControl:     mgr.ErrorNormal,
		ServiceStartName: `NT AUTHORITY\LocalService`,
	}, "-mode", "service", "-config", file)
	if err != nil {
		return err
	}
	defer svcHandle.Close()
	const eventTypes = eventlog.Info | eventlog.Warning | eventlog.Error
	if err = eventlog.InstallAsEventCreate(serviceName, eventTypes); err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "already exists") {
			_ = eventlog.Remove(serviceName)
			err = eventlog.InstallAsEventCreate(serviceName, eventTypes)
		}
		if err != nil {
			return errors.Join(err, svcHandle.Delete())
		}
	}
	recovery := []mgr.RecoveryAction{
		{Type: mgr.ServiceRestart, Delay: 5 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 15 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 30 * time.Second},
	}
	if err = svcHandle.SetRecoveryActions(recovery, 86400); err != nil {
		return errors.Join(err, eventlog.Remove(serviceName), svcHandle.Delete())
	}
	fmt.Println("Installed. Start with sc.exe start", serviceName)
	return nil
}

func uninstall() error {
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	h, err := m.OpenService(serviceName)
	if err != nil {
		return err
	}
	defer h.Close()
	status, err := h.Query()
	if err != nil {
		return err
	}
	if status.State != svc.Stopped {
		return errors.New("stop the service before uninstalling")
	}
	if err = h.Delete(); err != nil {
		return err
	}
	return eventlog.Remove(serviceName)
}

type service struct{ file string }

type eventWriter struct {
	mu     sync.Mutex
	log    *eventlog.Log
	closed bool
}

func (w *eventWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed || w.log == nil {
		return len(p), nil
	}
	msg := string(p)
	switch publisher.LogSeverity(msg) {
	case "error":
		return len(p), w.log.Error(1, msg)
	case "warn":
		return len(p), w.log.Warning(1, msg)
	default:
		return len(p), w.log.Info(1, msg)
	}
}

func (w *eventWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return nil
	}
	w.closed = true
	return w.log.Close()
}

func (s service) Execute(_ []string, requests <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	changes <- svc.Status{State: svc.StartPending}
	events, err := eventlog.Open(serviceName)
	if err != nil {
		return true, 1
	}
	writer := &eventWriter{log: events}
	defer func() {
		log.SetOutput(io.Discard)
		_ = writer.Close()
	}()
	log.SetOutput(writer)
	c, err := config.Load(s.file)
	if err != nil {
		log.Printf("ERROR: %v", err)
		return true, 2
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- runSampler(ctx, c) }()
	changes <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for {
		select {
		case err := <-done:
			if err != nil {
				log.Printf("ERROR: %v", err)
				return true, 3
			}
			return false, 0
		case req := <-requests:
			switch req.Cmd {
			case svc.Interrogate:
				changes <- req.CurrentStatus
			case svc.Stop, svc.Shutdown:
				changes <- svc.Status{State: svc.StopPending, WaitHint: 10000}
				cancel()
				select {
				case <-done:
				case <-time.After(9 * time.Second):
					log.Print("ERROR: stop timeout")
				}
				return false, 0
			}
		}
	}
}
