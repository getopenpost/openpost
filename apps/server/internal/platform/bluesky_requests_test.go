package platform

import (
	"context"
	"net"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

var publicTestResolver = resolverFunc(func(_ context.Context, host string) ([]net.IPAddr, error) {
	if host == "private.example" {
		return []net.IPAddr{{IP: net.ParseIP("10.0.0.5")}}, nil
	}
	return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
})

// blueskyTransport records every request and answers it from the given function.
func blueskyTransport(requests *[]string, answer func(*http.Request) *http.Response) http.RoundTripper {
	return roundTripFunc(func(r *http.Request) (*http.Response, error) {
		*requests = append(*requests, r.URL.String())
		response := answer(r)
		response.Request = r
		return response, nil
	})
}

func redirectTo(r *http.Request, target string) *http.Response {
	response := jsonResponse(r, "{}")
	response.StatusCode = http.StatusTemporaryRedirect
	response.Header = http.Header{"Location": {target}}
	return response
}

func TestBlueskyCallsWithACredentialNeverFollowARedirect(t *testing.T) {
	const service = "h.eyJhdWQiOiJkaWQ6d2ViOnBkcy5leGFtcGxlIn0.s" // aud did:web:pds.example
	keep := func(ResumableMediaUploadState) error { return nil }
	for name, call := range map[string]func(*BlueskyAdapter) error{
		"password": func(a *BlueskyAdapter) error {
			_, err := a.CreateSession(t.Context(), "ada.example", "app-password")
			return err
		},
		"refresh": func(a *BlueskyAdapter) error {
			_, err := a.RefreshToken(t.Context(), RefreshTokenInput{RefreshToken: "refresh", Subject: "did:plc:ada"})
			return err
		},
		"profile": func(a *BlueskyAdapter) error { _, err := a.GetProfile(t.Context(), "access"); return err },
		"image": func(a *BlueskyAdapter) error {
			_, err := a.UploadMedia(t.Context(), "access", "did:plc:ada", "image/png", strings.NewReader("image"))
			return err
		},
		"video": func(a *BlueskyAdapter) error {
			_, err := a.UploadMediaResumable(t.Context(), service, "did:plc:ada", UploadMediaRequest{MimeType: "video/mp4", Reader: strings.NewReader("data"), Size: 4}, ResumableMediaUploadState{}, keep)
			return err
		},
		"video job": func(a *BlueskyAdapter) error {
			_, err := a.UploadMediaResumable(t.Context(), service, "did:plc:ada", UploadMediaRequest{MimeType: "video/mp4"}, ResumableMediaUploadState{ProviderMediaID: "job-1"}, keep)
			return err
		},
	} {
		for server, build := range map[string]func() *BlueskyAdapter{
			"bluesky":    func() *BlueskyAdapter { return NewBlueskyAdapter("") },
			"custom pds": func() *BlueskyAdapter { return NewResolvedBlueskyAdapter("https://pds.example") },
		} {
			t.Run(name+" on "+server, func(t *testing.T) {
				stubBlueskyResolution(t, nil)
				var requests []string
				httpClient.Transport = blueskyTransport(&requests, func(r *http.Request) *http.Response {
					switch {
					case r.URL.Host == "elsewhere.example":
						return jsonResponse(r, "{}")
					case strings.HasSuffix(r.URL.Path, "getServiceAuth"):
						return jsonResponse(r, `{"token":"service"}`)
					case strings.HasSuffix(r.URL.Path, "getUploadLimits"):
						return jsonResponse(r, `{"canUpload":true}`)
					}
					return redirectTo(r, "https://elsewhere.example/collect")
				})
				require.Error(t, call(build()))
				require.NotEmpty(t, requests)
				require.NotContains(t, requests, "https://elsewhere.example/collect")
			})
		}
	}
}

// A handle may redirect its identity lookup. No credential travels with one.
func TestBlueskyLookupsFollowAFewCheckedRedirects(t *testing.T) {
	const did, final = "did:plc:ada", "https://final.example/did"
	for name, tc := range map[string]struct {
		hops   int
		target string
		fails  bool
	}{
		"five hops":         {5, final, false},
		"six hops":          {6, final, true},
		"a plain http hop":  {1, "http://final.example/did", true},
		"a private address": {1, "https://private.example/did", true},
		"another port":      {1, "https://final.example:8443/did", true},
	} {
		t.Run(name, func(t *testing.T) {
			var requests []string
			signIn := NewBlueskySignIn(blueskyTransport(&requests, func(r *http.Request) *http.Response {
				switch {
				case r.URL.Host == "ada.example":
					if hop := len(r.URL.Query().Get("hop")) + 1; hop < tc.hops {
						return redirectTo(r, "https://ada.example/.well-known/atproto-did?hop="+strings.Repeat("x", hop))
					}
					return redirectTo(r, tc.target)
				case strings.HasPrefix(r.URL.Host, "final.") || r.URL.Host == "private.example":
					return jsonResponse(r, did+"\n")
				case r.URL.Host == "plc.directory":
					return jsonResponse(r, blueskyDIDDocument(did, "ada.example", "https://pds.example"))
				}
				return jsonResponse(r, "{}")
			}), publicTestResolver)
			server, found, err := signIn.lookUp(t.Context(), "ada.example")
			if tc.fails {
				require.Error(t, err)
				require.NotContains(t, requests, tc.target)
				return
			}
			require.NoError(t, err)
			require.Equal(t, did, found)
			require.Equal(t, "https://pds.example", server)
		})
	}
}

func TestBlueskyLookupAnswersAreBounded(t *testing.T) {
	const did = "did:plc:ada"
	document := blueskyDIDDocument(did, "ada.example", "https://pds.example")
	for name, tc := range map[string]struct {
		handleBytes, documentBytes int
		fails                      bool
	}{
		"at both limits":       {4 << 10, 64 << 10, false},
		"handle answer over":   {4<<10 + 1, 64 << 10, true},
		"identity record over": {4 << 10, 64<<10 + 1, true},
	} {
		t.Run(name, func(t *testing.T) {
			var requests []string
			signIn := NewBlueskySignIn(blueskyTransport(&requests, func(r *http.Request) *http.Response {
				switch r.URL.Host {
				case "ada.example":
					return jsonResponse(r, did+strings.Repeat(" ", tc.handleBytes-len(did)))
				case "plc.directory":
					return jsonResponse(r, document+strings.Repeat(" ", tc.documentBytes-len(document)))
				}
				return jsonResponse(r, "{}")
			}), publicTestResolver)
			_, _, err := signIn.lookUp(t.Context(), "ada.example")
			require.Equal(t, tc.fails, err != nil, "%v", err)
		})
	}
}

func TestBlueskyChatOnlySendsTheTokenToBlueskyServers(t *testing.T) {
	const did = "did:plc:ada"
	for endpoint, trusted := range map[string]bool{
		"https://morel.us-east.host.bsky.network":     true,
		"https://Morel.us-east.host.bsky.network:443": true,
		"https://pds.example":                         false,
		"https://bsky.network.example":                false,
		"https://evilbsky.network":                    false,
		"http://morel.us-east.host.bsky.network":      false,
		"https://morel.us-east.host.bsky.network:444": false,
		"https://ada@morel.us-east.host.bsky.network": false,
		"https://morel.us-east.host.bsky.network/x":   false,
	} {
		t.Run(endpoint, func(t *testing.T) {
			stubBlueskyResolution(t, nil)
			var requests []string
			httpClient.Transport = blueskyTransport(&requests, func(r *http.Request) *http.Response {
				if r.URL.Host == "plc.directory" {
					return jsonResponse(r, blueskyDIDDocument(did, "", endpoint))
				}
				return jsonResponse(r, `{"convos":[]}`)
			})
			_, err := NewBlueskyAdapter("").FetchMessages(t.Context(), "access", FetchMessagesRequest{AccountID: did, Limit: 20})
			if trusted {
				require.NoError(t, err)
				require.Equal(t, "https://morel.us-east.host.bsky.network/xrpc/chat.bsky.convo.listConvos?limit=20", requests[len(requests)-1])
				return
			}
			require.ErrorContains(t, err, "not a Bluesky server")
			require.Equal(t, []string{"https://plc.directory/" + did}, requests)
		})
	}
}

func TestBlueskyServersHaveOneSpelling(t *testing.T) {
	for raw, want := range map[string]string{
		"https://PDS.Example:443/":                     "https://pds.example",
		"https://pds.example:8443":                     "https://pds.example:8443",
		"https://bsky.social:443":                      "https://bsky.social",
		"https://morel.us-east.host.bsky.network":      "https://bsky.social",
		"https://Morel.us-east.host.bsky.network:443/": "https://bsky.social",
		"http://evil.bsky.network:8080":                "http://evil.bsky.network:8080",
		"https://evil.bsky.network:8080":               "https://evil.bsky.network:8080",
		"https://bsky.network.example":                 "https://bsky.network.example",
	} {
		require.Equal(t, want, CanonicalBlueskyPDSURL(raw), raw)
		server, err := normalizeBlueskyPDSURL(t.Context(), raw, NewBlueskySignIn(nil, publicTestResolver).policy)
		if strings.Contains(want, ":80") || strings.Contains(want, ":84") {
			require.Error(t, err, raw)
			continue
		}
		require.NoError(t, err, raw)
		require.Equal(t, want, server, raw)
	}
}

func TestBlueskyProfileMustDescribeTheSignedInAccount(t *testing.T) {
	respondWith(t, map[string]string{
		"com.atproto.server.getSession": `{"did":"did:plc:ada"}`,
		"app.bsky.actor.getProfile":     `{"did":"did:plc:other","handle":"other.example"}`,
	})
	_, err := NewBlueskyAdapter("").GetProfile(t.Context(), "access")
	require.ErrorIs(t, err, ErrIdentityMismatch)
}
