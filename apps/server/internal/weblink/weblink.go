// Package weblink owns the addresses OpenPost hands to a browser.
//
// Networks, identity providers, other servers and imports all choose addresses
// that people later open. A browser runs some schemes as code in our origin, so
// an address has to pass through this package before it is stored or returned.
// Use Target for an address the browser is sent to and Link for an address shown
// as a link.
package weblink

import (
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"github.com/danielgtaylor/huma/v2"
)

// ErrUnsafe reports an address that is not an absolute http or https one.
var ErrUnsafe = errors.New("address is not a web address")

// Target is an address the browser is sent to, such as a sign-in or checkout
// page. Only ParseTarget builds one that is not empty.
type Target struct{ address string }

// ParseTarget accepts an absolute http or https address with a host and without
// credentials.
func ParseTarget(raw string) (Target, error) {
	address, ok := webAddress(raw)
	if !ok {
		return Target{}, ErrUnsafe
	}
	return Target{address: address}, nil
}

func (t Target) String() string { return t.address }

// IsZero lets the omitzero JSON option leave out an absent target.
func (t Target) IsZero() bool { return t.address == "" }

func (t Target) MarshalJSON() ([]byte, error) { return json.Marshal(t.address) }

func (t *Target) UnmarshalJSON(data []byte) error {
	var raw string
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if raw == "" {
		*t = Target{}
		return nil
	}
	parsed, err := ParseTarget(raw)
	if err != nil {
		return err
	}
	*t = parsed
	return nil
}

// Schema keeps a target an ordinary string in the API contract.
func (Target) Schema(huma.Registry) *huma.Schema {
	return &huma.Schema{Type: huma.TypeString}
}

// Link is an address someone else chose that we show as a link. Build it with
// Clean. A variable string does not convert by itself, and a value that skipped
// Clean is still blanked when it is written to the database, read from it or
// returned as JSON.
type Link string

// Clean returns raw as a link, or an empty link when a browser should not open it.
func Clean(raw string) Link {
	address, _ := webAddress(raw)
	return Link(address)
}

func (l Link) MarshalJSON() ([]byte, error) { return json.Marshal(string(Clean(string(l)))) }

func (l *Link) UnmarshalJSON(data []byte) error {
	var raw string
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*l = Clean(raw)
	return nil
}

func (l Link) Value() (driver.Value, error) { return string(Clean(string(l))), nil }

func (l *Link) Scan(source any) error {
	switch value := source.(type) {
	case nil:
		*l = ""
	case string:
		*l = Clean(value)
	case []byte:
		*l = Clean(string(value))
	default:
		return fmt.Errorf("weblink: cannot read %T as a link", source)
	}
	return nil
}

func webAddress(raw string) (string, bool) {
	address := strings.TrimSpace(raw)
	parsed, err := url.Parse(address)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") ||
		parsed.Hostname() == "" || parsed.User != nil {
		return "", false
	}
	return address, true
}
