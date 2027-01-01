//go:build windows && amd64

package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"time"

	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/eventlog"
	"golang.org/x/sys/windows/svc/mgr"
)

const serviceName = "MQTTXWindowsExporterPlus"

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
	flag.Parse()
	if flag.NArg() != 0 {
		return errors.New("unexpected arguments")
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
	c, err := loadConfig(file)
	if err != nil {
		return err
	}
	switch *mode {
	case "check":
		var keys []string
		for key := range c.enabled {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		fmt.Println("OK", c.topic("metrics"), keys)
		return nil
	case "once":
		s := readySampler(c)
		defer s.perf.close()
		return json.NewEncoder(os.Stdout).Encode(s.sample())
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

func runSampler(ctx context.Context, c config) error {
	s := readySampler(c)
	defer s.perf.close()
	return run(ctx, c, s.sample)
}

func readySampler(c config) *sampler {
	s := newSampler(c)
	s.perf.sample(s.report, true)
	if c.enabled["cpu"] || c.enabled["network"] || c.enabled["diskIo"] {
		if c.enabled["cpu"] {
			if v, err := readCPU(); err == nil {
				s.prevCPU = &v
			}
		}
		if c.enabled["network"] {
			s.network(fields{})
		}
		if len(s.perf.handles) > 0 {
			time.Sleep(time.Second)
		} else {
			time.Sleep(250 * time.Millisecond)
		}
	}
	return s
}

func install(exe, file string) error {
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	svcHandle, err := m.CreateService(serviceName, exe, mgr.Config{
		DisplayName: "MQTTX Windows Exporter Plus", StartType: mgr.StartAutomatic, ErrorControl: mgr.ErrorNormal,
		ServiceStartName: `NT AUTHORITY\LocalService`,
	}, "-mode", "service", "-config", file)
	if err != nil {
		return err
	}
	defer svcHandle.Close()
	if err = eventlog.InstallAsEventCreate(serviceName, eventlog.Info|eventlog.Error); err != nil {
		return errors.Join(err, svcHandle.Delete())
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
type eventWriter struct{ *eventlog.Log }

func (w eventWriter) Write(p []byte) (int, error) { return len(p), w.Info(1, string(p)) }

func (s service) Execute(_ []string, requests <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	changes <- svc.Status{State: svc.StartPending}
	events, err := eventlog.Open(serviceName)
	if err != nil {
		return true, 1
	}
	defer events.Close()
	log.SetOutput(eventWriter{events})
	c, err := loadConfig(s.file)
	if err != nil {
		events.Error(1, err.Error())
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
				events.Error(1, err.Error())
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
					events.Error(1, "stop timeout")
				}
				return false, 0
			}
		}
	}
}
