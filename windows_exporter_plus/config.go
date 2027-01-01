package main

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

var idPattern = regexp.MustCompile("^[A-Za-z0-9._-]{1,64}$")
var slashRun = regexp.MustCompile("/+")

// Keys match the desktop payload, except for grouped fields (swap, packets,
// addresses, errors). A disabled parent always wins over nested switches.
var detailDefaults = map[string]bool{
	"cpu.model": true, "cpu.speedMhz": true, "cpu.perCoreUsagePercent": true, "cpu.irqPercent": true,
	"cpu.userPercent": true, "cpu.systemPercent": true, "cpu.idlePercent": true,
	"memory.swap": true, "disks.fsType": true,
	"diskIo.readBytesPerSec": true, "diskIo.writeBytesPerSec": true, "diskIo.iops": true, "diskIo.totalBytesPerSec": true,
	"network.addresses": true, "network.mac": false, "network.description": true,
	"network.speedMbps": true, "network.packets": true, "network.errors": true,
	"sockets.tcpListen": true, "sockets.tcpSynSent": true, "sockets.tcpEstablished": true,
	"sockets.tcpCloseWait": true, "sockets.tcpTimeWait": true,
	"processes.threads": true, "ports.pid": true, "ports.processName": false, "ports.processPath": false,
}

type metricSwitches map[string]bool

func (ms *metricSwitches) UnmarshalJSON(data []byte) error {
	var values map[string]any
	if err := json.Unmarshal(data, &values); err != nil || values == nil {
		return errors.New("metrics must be an object of boolean switches")
	}
	result := make(metricSwitches, len(values))
	for key, raw := range values {
		val, ok := raw.(bool)
		if !ok {
			return fmt.Errorf("metric %q must be true or false", key)
		}
		result[key] = val
	}
	*ms = result
	return nil
}

// Explicit JSON null must not silently select the plaintext default.
type encryptionKey string

func (k *encryptionKey) UnmarshalJSON(data []byte) error {
	var value *string
	if err := json.Unmarshal(data, &value); err != nil || value == nil {
		return errors.New("encryptionKey must be a string")
	}
	*k = encryptionKey(*value)
	return nil
}

type config struct {
	Broker        string         `json:"broker"`
	NodeID        string         `json:"nodeId"`
	TopicPrefix   string         `json:"topicPrefix"`
	Interval      int            `json:"intervalSec"`
	Collectors    []string       `json:"collectors"`
	Metrics       metricSwitches `json:"metrics"`
	Username      string         `json:"username"`
	Password      string         `json:"password"`
	CAFile        string         `json:"caFile"`
	EncryptionKey encryptionKey  `json:"encryptionKey"`
	enabled       map[string]bool
	tlsConfig     *tls.Config
}

func loadConfig(path string) (config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return config{}, err
	}
	return parseConfig(data, filepath.Dir(path))
}

func parseConfig(data []byte, dir string) (config, error) {
	c := config{TopicPrefix: "telemetry/nodes", Interval: 3, Collectors: []string{"cpu", "memory", "disks", "network"}, enabled: make(map[string]bool)}
	decoder := json.NewDecoder(bytes.NewReader(bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&c); err != nil {
		return c, fmt.Errorf("invalid config: %w", err)
	}
	if decoder.Decode(new(any)) != io.EOF {
		return c, errors.New("expected one JSON object")
	}
	if !idPattern.MatchString(c.NodeID) {
		return c, errors.New("nodeId must match " + idPattern.String())
	}
	if c.Interval < 1 || c.Interval > 999 {
		return c, errors.New("intervalSec must be 1..999")
	}
	c.TopicPrefix = strings.TrimSuffix(slashRun.ReplaceAllString(strings.TrimSpace(c.TopicPrefix), "/"), "/")
	if c.TopicPrefix == "" || strings.ContainsAny(c.TopicPrefix, "+#*\x00") || len(c.TopicPrefix) > 1024 {
		return c, errors.New("invalid topicPrefix")
	}
	if len(c.Collectors) == 0 {
		return c, errors.New("collectors cannot be empty")
	}
	for _, name := range c.Collectors {
		switch name {
		case "cpu", "memory", "disks", "diskIo", "load", "network", "processes", "sockets", "ports":
		default:
			return c, fmt.Errorf("unknown collector %q", name)
		}
		if c.enabled[name] {
			return c, fmt.Errorf("duplicate collector %q", name)
		}
		c.enabled[name] = true
	}
	for key := range c.Metrics {
		if _, ok := detailDefaults[key]; !ok {
			return c, fmt.Errorf("unknown metric %q", key)
		}
	}
	for key, def := range detailDefaults {
		group, _, _ := strings.Cut(key, ".")
		if !c.enabled[group] {
			continue
		}
		if val, ok := c.Metrics[key]; ok {
			def = val
		}
		if def {
			c.enabled[key] = true
		}
	}
	if c.enabled["diskIo"] && !c.enabled["diskIo.readBytesPerSec"] && !c.enabled["diskIo.writeBytesPerSec"] && !c.enabled["diskIo.iops"] {
		return c, errors.New("diskIo requires at least one enabled metric")
	}
	u, err := url.Parse(c.Broker)
	if err != nil || (u.Scheme != "tcp" && u.Scheme != "tls") || u.Hostname() == "" || u.User != nil || u.Path != "" || strings.ContainsAny(c.Broker, "?#") {
		return c, errors.New("expected broker tcp://host:port or tls://host:port without credentials")
	}
	if p, err := strconv.ParseUint(u.Port(), 10, 16); err != nil || p == 0 {
		return c, errors.New("invalid broker port")
	}
	if (c.Password != "" && c.Username == "") || len(c.Username) > 65535 || len(c.Password) > 65535 || strings.ContainsRune(c.Username, 0) {
		return c, errors.New("invalid username/password combination")
	}
	if strings.IndexFunc(string(c.EncryptionKey), unicode.IsSpace) >= 0 || strings.ContainsRune(string(c.EncryptionKey), 0xfeff) {
		return c, errors.New("encryptionKey must not contain whitespace")
	}
	if u.Scheme == "tls" {
		c.tlsConfig = &tls.Config{MinVersion: tls.VersionTLS12, ServerName: u.Hostname()}
		if c.CAFile != "" {
			path := c.CAFile
			if !filepath.IsAbs(path) {
				path = filepath.Join(dir, path)
			}
			pem, err := os.ReadFile(path)
			if err != nil {
				return c, err
			}
			pool := x509.NewCertPool()
			if !pool.AppendCertsFromPEM(pem) {
				return c, errors.New("no certificates in caFile")
			}
			c.tlsConfig.RootCAs = pool
		}
	} else if c.CAFile != "" {
		return c, errors.New("caFile requires tls://")
	}
	return c, nil
}

func (c config) topic(kind string) string { return c.TopicPrefix + "/" + c.NodeID + "/" + kind }
