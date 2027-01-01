package platform

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/textutil"
)

// ErrBlueskyServerUnresolved reports that an account's personal data server
// could not be read from its identity record.
var ErrBlueskyServerUnresolved = errors.New("the bluesky account's personal data server could not be resolved")

// BlueskySignIn connects accounts with an app password. A personal data server
// (PDS) can claim any DID, so the DID document decides which server may speak
// for an account, and every sign-in is checked against it.
type BlueskySignIn struct {
	client *http.Client
	policy netguard.URLPolicy
}

// NewBlueskySignIn uses the guarded public network. Tests pass a transport and
// resolver that answer for the PDS and the DID directory.
func NewBlueskySignIn(transport http.RoundTripper, resolver netguard.Resolver) *BlueskySignIn {
	policy := blueskyPDSPolicy()
	if resolver != nil {
		policy.Resolver = resolver
	}
	client := blueskyPDSHTTPClient(policy)
	if transport != nil {
		client = netguard.NewHTTPClient(blueskyResolveTimeout, policy, netguard.WithTransport(transport))
	}
	return &BlueskySignIn{client: client, policy: policy}
}

// BlueskyConnection is one proven sign-in.
type BlueskyConnection struct {
	Identity Identity
	Token    *TokenResult
	// Profile holds the name and avatar to show. Its ID is the identity's.
	Profile *UserProfile
	// Adapter talks to the server that signed the account in.
	Adapter *BlueskyAdapter
}

// Connect signs in at the server the identifier's DID document names, or at
// Bluesky's own for an email address, and proves that server hosts the account
// it signed in.
func (s *BlueskySignIn) Connect(ctx context.Context, identifier, appPassword string) (*BlueskyConnection, error) {
	identifier = strings.TrimPrefix(strings.TrimSpace(identifier), "@")
	server, did, err := s.lookUp(ctx, identifier)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrBlueskyServerUnresolved, err)
	}
	adapter := &BlueskyAdapter{pdsURL: server, pdsPolicy: &s.policy, pdsClient: s.client}
	session, err := adapter.CreateSession(ctx, identifier, appPassword)
	if err != nil {
		return nil, err
	}
	if did != "" && session.DID != did {
		return nil, fmt.Errorf("bluesky session: %w", ErrIdentityMismatch)
	}
	identity, err := s.prove(ctx, session.DID, adapter)
	if err != nil {
		return nil, err
	}

	profile, err := adapter.GetProfile(ctx, session.Token.AccessToken)
	switch {
	case errors.Is(err, ErrIdentityMismatch):
		return nil, err
	case err != nil:
		// The name and avatar can be read later, the account is already proven.
		slog.WarnContext(ctx, "Bluesky profile unavailable after sign-in", "error", err)
		profile = &UserProfile{ID: session.DID}
	case profile.ID != session.DID:
		return nil, fmt.Errorf("bluesky profile: %w", ErrIdentityMismatch)
	}
	profile.Username = textutil.FirstNonEmpty(profile.Username, session.Handle, identifier)
	return &BlueskyConnection{Identity: identity, Token: session.Token, Profile: profile, Adapter: adapter}, nil
}

// prove reads the DID's own document and requires it to name the server the
// adapter just signed in to.
func (s *BlueskySignIn) prove(ctx context.Context, did string, adapter *BlueskyAdapter) (Identity, error) {
	server, err := s.serverNamedBy(ctx, did, "")
	if err != nil {
		return Identity{}, fmt.Errorf("%w: %w", ErrBlueskyServerUnresolved, err)
	}
	if server != adapter.pdsURL {
		return Identity{}, fmt.Errorf("bluesky did document names another server: %w", ErrIdentityMismatch)
	}
	return newIdentity(providerBluesky, did, server, did, proofDIDDocument)
}

// lookUp finds the server to send the app password to. An email address names
// no DID, so it signs in at Bluesky's own server. Any failure is an error:
// signing in elsewhere would hand the password to a server that does not hold
// the account.
func (s *BlueskySignIn) lookUp(ctx context.Context, identifier string) (server, did string, err error) {
	if identifier == "" || strings.Contains(identifier, "@") {
		return BlueskyDefaultPDSURL, "", nil
	}
	handle := ""
	if !strings.HasPrefix(identifier, "did:") {
		handle = strings.ToLower(identifier)
		if !blueskyHandlePattern.MatchString(handle) {
			return "", "", fmt.Errorf("invalid bluesky handle")
		}
	}
	resolveCtx, cancel := context.WithTimeout(ctx, blueskyResolveTimeout)
	defer cancel()
	did, err = blueskyResolveDID(resolveCtx, s.client, s.policy, identifier)
	if err != nil {
		return "", "", err
	}
	server, err = s.serverNamedBy(ctx, did, handle)
	return server, did, err
}

func (s *BlueskySignIn) serverNamedBy(ctx context.Context, did, handle string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, blueskyResolveTimeout)
	defer cancel()
	endpoint, err := fetchBlueskyPDSEndpoint(ctx, s.client, s.policy, did, handle)
	if err != nil {
		return "", err
	}
	return normalizeBlueskyPDSURL(ctx, endpoint, s.policy)
}
