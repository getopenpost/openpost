package diagnostics

import (
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	// ProofHeader carries proof that a report comes from the deployment that
	// also runs the receiver.
	ProofHeader = "X-OpenPost-Diagnostics-Proof"

	proofVersion = "v1"
	// proofLifetime allows for clocks that disagree and a slow delivery.
	proofLifetime = 5 * time.Minute

	firstPartyKeyLabel = "openpost diagnostics first-party v1"
	networkKeyLabel    = "openpost diagnostics network v1 "
)

// deployment is the secret that every role of one deployment already shares.
// Keys for proofs and for networks are derived from it under their own labels,
// so neither reveals the secret or works anywhere else.
type deployment struct{ secret []byte }

func newDeployment(secret string) deployment {
	return deployment{secret: []byte(strings.TrimSpace(secret))}
}

func (d deployment) known() bool { return len(d.secret) > 0 }

func (d deployment) mac(label string, parts ...[]byte) []byte {
	key, err := hkdf.Key(sha256.New, d.secret, nil, label, sha256.Size)
	if err != nil {
		return nil // only for a key length SHA-256 cannot give
	}
	sum := hmac.New(sha256.New, key)
	for _, part := range parts {
		sum.Write(part)
	}
	return sum.Sum(nil)
}

// prove signs the exact body for a short time. A proof is
// v1.<unix seconds>.<hex HMAC-SHA256 of "v1.<unix seconds>." and the body>.
func (d deployment) prove(body []byte, now time.Time) string {
	prefix := fmt.Sprintf("%s.%d.", proofVersion, now.Unix())
	return prefix + hex.EncodeToString(d.mac(firstPartyKeyLabel, []byte(prefix), body))
}

// proves reports whether proof was made by this deployment for this body
// within proofLifetime of now.
func (d deployment) proves(proof string, body []byte, now time.Time) bool {
	version, rest, _ := strings.Cut(proof, ".")
	stamp, signature, _ := strings.Cut(rest, ".")
	seconds, err := strconv.ParseInt(stamp, 10, 64)
	if !d.known() || version != proofVersion || err != nil {
		return false
	}
	if age := now.Sub(time.Unix(seconds, 0)); age > proofLifetime || age < -proofLifetime {
		return false
	}
	given, err := hex.DecodeString(signature)
	if err != nil {
		return false
	}
	return hmac.Equal(given, d.mac(firstPartyKeyLabel, []byte(version+"."+stamp+"."), body))
}

// networkTag stands for a network during one UTC day. The key changes with the
// day, so tags of two days cannot be matched, and the address cannot be read
// back without the deployment's secret.
func (d deployment) networkTag(network netip.Prefix, day string) string {
	return hex.EncodeToString(d.mac(networkKeyLabel+day, []byte(network.String())))
}

// reportingNetwork is the part of an address that one sender usually controls
// whole: a /24 for IPv4 and a /48 for IPv6.
func reportingNetwork(client netip.Addr) netip.Prefix {
	client = client.Unmap().WithZone("")
	bits := 48
	if client.Is4() {
		bits = 24
	}
	network, err := client.Prefix(bits)
	if err != nil {
		return netip.Prefix{}
	}
	return network
}

// sameOrigin reports whether two absolute URLs share scheme, host and port.
func sameOrigin(a, b string) bool {
	origin := func(raw string) string {
		parsed, err := url.Parse(strings.TrimSpace(raw))
		if err != nil || parsed.Hostname() == "" {
			return ""
		}
		port := parsed.Port()
		if port == "" {
			port = map[string]string{"http": "80", "https": "443"}[parsed.Scheme]
		}
		return parsed.Scheme + "://" + strings.ToLower(parsed.Hostname()) + ":" + port
	}
	first := origin(a)
	return first != "" && first == origin(b)
}
