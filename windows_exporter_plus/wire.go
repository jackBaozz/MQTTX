package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"time"

	"golang.org/x/crypto/scrypt"
)

// Match src/utils/monitorCrypto.ts. Use a single salt per run and a new IV per packet.
type encoder struct {
	salt []byte
	aead cipher.AEAD
}

func newEncoder(passphrase string) (encoder, error) {
	var e encoder
	if passphrase == "" {
		return e, nil
	}
	e.salt = make([]byte, 16)
	if _, err := rand.Read(e.salt); err != nil {
		return e, err
	}
	key, err := scrypt.Key([]byte(passphrase), e.salt, 16384, 8, 1, 32)
	if err != nil {
		return e, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return e, err
	}
	e.aead, err = cipher.NewGCM(block)
	return e, err
}

func (e encoder) encode(v any) ([]byte, error) {
	data, err := json.Marshal(v)
	if err != nil || e.aead == nil {
		return data, err
	}
	iv := make([]byte, e.aead.NonceSize())
	if _, err = rand.Read(iv); err != nil {
		return nil, err
	}
	sealed := e.aead.Seal(nil, iv, data, nil)
	split := len(sealed) - e.aead.Overhead()
	return json.Marshal(fields{
		"schemaVersion": 1, "encrypted": true, "alg": "aes-256-gcm", "kdf": "scrypt",
		"salt": e.salt, "iv": iv, "tag": sealed[split:], "ciphertext": sealed[:split],
	})
}

func (e encoder) status(id, status string) ([]byte, error) {
	return e.encode(map[string]any{"schemaVersion": 1, "ts": time.Now().UnixMilli(), "nodeId": id, "source": "local", "status": status})
}

const maxWireBytes = 256 << 10

// An unusually long process path repeated across many bindings must not
// take the whole MQTT session offline. Keep complete rows in port order.
func (e encoder) metrics(m fields) ([]byte, bool, error) {
	data, err := e.encode(m)
	if err != nil || len(data) <= maxWireBytes {
		return data, false, err
	}
	ports, _ := m["ports"].([]fields)
	if len(ports) > 0 {
		defer func() { m["ports"] = ports }()
		lo, hi := 0, len(ports)
		var best []byte
		for lo+1 < hi {
			n := (lo + hi) / 2
			m["ports"] = ports[:n]
			candidate, err := e.encode(m)
			if err != nil {
				return nil, false, err
			}
			if len(candidate) <= maxWireBytes {
				lo = n
				best = candidate
			} else {
				hi = n
			}
		}
		if best != nil {
			return best, true, nil
		}
		delete(m, "ports")
		data, err = e.encode(m)
		if err != nil || len(data) <= maxWireBytes {
			return data, true, err
		}
	}
	return nil, true, nil
}
