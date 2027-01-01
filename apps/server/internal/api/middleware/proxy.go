package middleware

import (
	"net"
	"net/http"
	"net/netip"
	"strings"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/netguard"
)

// UseTrustedProxies removes network assertions from direct clients and
// resolves forwarded clients from right to left through explicitly trusted
// hops. The middleware leaves at most one validated client in
// X-Forwarded-For; the extractor makes c.RealIP() read only that value.
//
// It also records the client, browser and scheme of every request, for API and
// plain routes alike, before routing. Rate limits need it: a server without
// this middleware knows no client and refuses every limited request.
func UseTrustedProxies(e *echo.Echo, cidrs []string) {
	e.Pre(trustedProxyMiddleware(cidrs))
	e.IPExtractor = func(req *http.Request) string {
		if client := req.Header.Get("X-Forwarded-For"); client != "" {
			return client
		}
		return echo.ExtractIPDirect()(req)
	}
}

func trustedProxyMiddleware(cidrs []string) echo.MiddlewareFunc {
	prefixes := make([]netip.Prefix, 0, len(cidrs))
	for _, cidr := range cidrs {
		if prefix, err := netguard.ParseTrustedProxyPrefix(cidr); err == nil {
			prefixes = append(prefixes, prefix)
		}
	}
	trusted := func(addr netip.Addr) bool {
		for _, prefix := range prefixes {
			if prefix.Contains(addr.Unmap()) {
				return true
			}
		}
		return false
	}
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			req := c.Request()
			peerHost, _, err := net.SplitHostPort(req.RemoteAddr)
			if err != nil {
				peerHost = req.RemoteAddr
			}
			peer, err := netip.ParseAddr(peerHost)
			client := peer
			directInternal := directInternalRequest(req, peer, trusted)
			if err == nil && trusted(peer) {
				hops := forwardedValues(req, "X-Forwarded-For")
				for i := len(hops) - 1; i >= 0 && trusted(client); i-- {
					hop, parseErr := netip.ParseAddr(hops[i])
					if parseErr != nil {
						break
					}
					client = hop
				}
				if proto := forwardedScheme(req); proto != "" {
					req.Header.Set("X-Forwarded-Proto", proto)
				} else {
					req.Header.Del("X-Forwarded-Proto")
				}
			} else {
				req.Header.Del("X-Forwarded-Proto")
			}
			req.Header.Del("X-Forwarded-For")
			req.Header.Del("X-Real-Ip")
			req.Header.Del("Forwarded")
			req.Header.Del("X-Forwarded-Host")
			req.Header.Del(echo.HeaderXForwardedProtocol)
			req.Header.Del(echo.HeaderXForwardedSsl)
			req.Header.Del(echo.HeaderXUrlScheme)
			if client.IsValid() && !directInternal {
				req.Header.Set("X-Forwarded-For", client.Unmap().String())
			}
			c.SetRequest(withRequestMetadata(req, client))
			return next(c)
		}
	}
}

// A direct loopback or trusted bridge request can be the TLS permission
// check. Do not invent a forwarding header for it. RealIP falls back to
// the socket address in that case.
func directInternalRequest(req *http.Request, peer netip.Addr, trusted func(netip.Addr) bool) bool {
	return (peer.IsLoopback() || (peer.IsPrivate() && trusted(peer))) &&
		strings.Join(forwardedValues(req, "X-Forwarded-For"), "") == "" &&
		strings.Join(forwardedValues(req, "Forwarded"), "") == ""
}

// forwardedValues reads every line of a header as the one list HTTP says it is.
// A proxy may add its own line, and the client wrote the first one.
func forwardedValues(req *http.Request, header string) []string {
	values := strings.Split(strings.Join(req.Header.Values(header), ","), ",")
	for i, value := range values {
		values[i] = strings.TrimSpace(value)
	}
	return values
}

// forwardedScheme is the scheme that every proxy agrees on, or empty.
func forwardedScheme(req *http.Request) string {
	schemes := forwardedValues(req, "X-Forwarded-Proto")
	first := strings.ToLower(schemes[0])
	for _, scheme := range schemes {
		if !strings.EqualFold(scheme, first) {
			return ""
		}
	}
	if first != "http" && first != "https" {
		return ""
	}
	return first
}
