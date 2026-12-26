package mcpoauth

import "testing"

func TestClientMetadataLoopbackRedirect(t *testing.T) {
	const loopback = "http://127.0.0.1/callback"
	const callback = "http://127.0.0.1:49152/callback"
	for _, tc := range []struct {
		name, registered, requested string
		allowed                     bool
	}{
		{"Codex", loopback, callback, true},
		{"IPv6", "http://[::1]/callback", "http://[::1]:49152/callback", true},
		{"same query", loopback + "?a=1", callback + "?a=1", true},
		{"exact fixed port", callback, callback, true},
		{"exact remote", "https://example.org/cb", "https://example.org/cb", true},
		{"fixed port changed", "http://127.0.0.1:1234/callback", callback, false},
		{"different IP", "http://127.0.0.2/callback", callback, false},
		{"hostname", "http://localhost/callback", callback, false},
		{"different path", loopback, callback + "/extra", false},
		{"escaped path", loopback, "http://127.0.0.1:49152/%63allback", false},
		{"extra query", loopback, callback + "?a=1", false},
		{"fragment", loopback, callback + "#x", false},
		{"userinfo", loopback, "http://user@127.0.0.1:49152/callback", false},
		{"remote port", "https://example.org/cb", "https://example.org:49152/cb", false},
		{"non-loopback", "http://192.0.2.1/cb", "http://192.0.2.1:49152/cb", false},
		{"zero port", loopback, "http://127.0.0.1:0/callback", false},
		{"invalid port", loopback, "http://127.0.0.1:65536/callback", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			metadata := clientMetadata{RedirectURIs: []string{tc.registered}}
			err := validateClientMetadata(metadata, tc.requested, "")
			if tc.allowed && err != nil {
				t.Fatalf("expected redirect to be accepted, got %v", err)
			}
			if !tc.allowed && err != ErrInvalidClient {
				t.Fatalf("expected ErrInvalidClient, got %v", err)
			}
		})
	}
}
