package middleware

import (
	"context"
	"net/http"
	"net/netip"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/services/ratelimit"
)

type requestMetadataKey struct{}

// requestMetadata is what the server knows about a request before routing.
// UseTrustedProxies sets it once for every route, so no route can forget it.
type requestMetadata struct {
	client    netip.Addr
	userAgent string
	origin    string
	secure    bool
}

// withRequestMetadata expects forwarding headers that were already checked.
func withRequestMetadata(req *http.Request, client netip.Addr) *http.Request {
	origin := strings.TrimSpace(req.Header.Get("Origin"))
	if origin == "" && req.Header.Get("Sec-Fetch-Site") != "" {
		origin = "browser"
	}
	return req.WithContext(context.WithValue(req.Context(), requestMetadataKey{}, requestMetadata{
		client:    client.Unmap(),
		userAgent: strings.TrimSpace(req.UserAgent()),
		origin:    origin,
		secure:    req.TLS != nil || req.Header.Get("X-Forwarded-Proto") == "https",
	}))
}

func metadataFrom(ctx context.Context) requestMetadata {
	metadata, _ := ctx.Value(requestMetadataKey{}).(requestMetadata)
	return metadata
}

// NetworkCaller is the rate-limit identity of a visitor who is not signed in.
func NetworkCaller(ctx context.Context) ratelimit.Caller {
	return ratelimit.Network(metadataFrom(ctx).client)
}

// UserCaller is the rate-limit identity of the signed-in person.
func UserCaller(ctx context.Context) ratelimit.Caller {
	return ratelimit.User(GetUserID(ctx))
}

// LimitNetwork refuses an operation to a visitor who has used up rule, before
// the request body is read.
func LimitNetwork(api huma.API, limiter *ratelimit.Limiter, rule ratelimit.Rule) func(huma.Context, func(huma.Context)) {
	return func(ctx huma.Context, next func(huma.Context)) {
		if !limiter.Allow(rule, NetworkCaller(ctx.Context())) {
			_ = huma.WriteErr(api, ctx, http.StatusTooManyRequests, "too many requests; wait a few minutes and try again")
			return
		}
		next(ctx)
	}
}

// ClientAddr is the client address after trusted proxies. It is not valid when
// the request has none. To limit requests use NetworkCaller instead.
func ClientAddr(ctx context.Context) netip.Addr { return metadataFrom(ctx).client }

// GetClientIP is the client address after trusted proxies, or "" without one.
func GetClientIP(ctx context.Context) string {
	if client := metadataFrom(ctx).client; client.IsValid() {
		return client.String()
	}
	return ""
}

func GetUserAgent(ctx context.Context) string { return metadataFrom(ctx).userAgent }

func IsSecureRequest(ctx context.Context) bool { return metadataFrom(ctx).secure }

func HasBrowserOrigin(ctx context.Context) bool { return metadataFrom(ctx).origin != "" }
