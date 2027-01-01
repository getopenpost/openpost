package ratelimit

import (
	"net/netip"
	"strings"
)

// Caller is who a request counts against. Its fields are private, so the only
// way to get one is a constructor below, and a missing identity gives the zero
// Caller. Every limiter refuses the zero Caller: a route that does not know who
// is asking answers "too many requests" to everybody instead of sharing one
// allowance between strangers.
type Caller struct {
	kind string
	id   string
}

func newCaller(kind, id string) Caller {
	id = strings.TrimSpace(id)
	if id == "" {
		return Caller{}
	}
	return Caller{kind: kind, id: id}
}

// Identified reports whether the caller has an identity.
func (c Caller) Identified() bool { return c.id != "" }

// Network is the address a request came from, after trusted proxies. One
// IPv6 customer usually gets a whole /64, so those addresses count together.
// Handlers use middleware.NetworkCaller, which reads it from the request.
func Network(addr netip.Addr) Caller {
	if !addr.IsValid() {
		return Caller{}
	}
	addr = addr.Unmap().WithZone("")
	if addr.Is4() {
		return newCaller("network", addr.String())
	}
	prefix, err := addr.Prefix(64)
	if err != nil {
		return Caller{}
	}
	return newCaller("network", prefix.String())
}

// NetworkPrefix is a whole network whose size the caller of this function
// chose, for work where one address per customer is too narrow.
func NetworkPrefix(network netip.Prefix) Caller {
	if !network.IsValid() {
		return Caller{}
	}
	return newCaller("network-prefix", network.Masked().String())
}

// User is a signed-in person.
func User(id string) Caller { return newCaller("user", id) }

// WorkspaceUser is one person acting in one workspace.
func WorkspaceUser(workspaceID, userID string) Caller {
	workspace, user := newCaller("", workspaceID), newCaller("", userID)
	if !workspace.Identified() || !user.Identified() {
		return Caller{}
	}
	return newCaller("workspace-user", workspace.id+"\x00"+user.id)
}

// Workspace is everybody in a workspace together.
func Workspace(id string) Caller { return newCaller("workspace", id) }

// Token is one API token or browser session, by its stored ID.
func Token(id string) Caller { return newCaller("token", id) }

// ProviderUser is somebody a provider told us about, in one chat or server
// there. We know nothing else about them, so nobody else shares their allowance.
func ProviderUser(provider, chat, user string) Caller {
	parts := make([]string, 0, 3)
	for _, part := range []string{provider, chat, user} {
		if part = strings.TrimSpace(part); part == "" {
			return Caller{}
		}
		parts = append(parts, part)
	}
	return newCaller("provider-user", strings.Join(parts, "\x00"))
}

// Email is the account somebody tries to reach before they have signed in.
func Email(address string) Caller { return newCaller("email", strings.ToLower(address)) }

// Grant is a link or challenge that was handed out and is now being used.
func Grant(value string) Caller { return newCaller("grant", value) }
