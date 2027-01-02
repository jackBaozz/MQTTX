package metrics

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"time"

	"golang.org/x/crypto/scrypt"
)

// Match src/utils/monitorCrypto.ts. Use a single salt per run and a new IV per packet.
type Encoder struct {
	salt []byte
	aead cipher.AEAD
}

func NewEncoder(passphrase string) (Encoder, error) {
	var e Encoder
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

func (e Encoder) Encode(v any) ([]byte, error) {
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
	return json.Marshal(Fields{
		"schemaVersion": 1, "encrypted": true, "alg": "aes-256-gcm", "kdf": "scrypt",
		"salt": e.salt, "iv": iv, "tag": sealed[split:], "ciphertext": sealed[:split],
	})
}

func (e Encoder) Status(id, status string) ([]byte, error) {
	return e.Encode(map[string]any{"schemaVersion": 1, "ts": time.Now().UnixMilli(), "nodeId": id, "source": "local", "status": status})
}

const MaxWireBytes = 256 << 10

// An unusually long process path repeated across many bindings must not
// take the whole MQTT session offline. Keep complete rows in port order.
func (e Encoder) Metrics(m Fields) ([]byte, bool, error) {
	data, err := e.Encode(m)
	if err != nil || len(data) <= MaxWireBytes {
		return data, false, err
	}
	ports, _ := m["ports"].([]Fields)
	if len(ports) > 0 {
		defer func() { m["ports"] = ports }()
		lo, hi := 0, len(ports)
		var best []byte
		for lo+1 < hi {
			n := (lo + hi) / 2
			m["ports"] = ports[:n]
			candidate, err := e.Encode(m)
			if err != nil {
				return nil, false, err
			}
			if len(candidate) <= MaxWireBytes {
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
		data, err = e.Encode(m)
		if err != nil || len(data) <= MaxWireBytes {
			return data, true, err
		}
	}
	return nil, true, nil
}
