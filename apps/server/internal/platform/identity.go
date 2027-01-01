package platform

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"unicode"
)

// ErrIdentityMismatch reports that two answers about one credential name
// different accounts, or that the server answering may not speak for the
// account it named. Nothing may be stored after it.
var ErrIdentityMismatch = errors.New("the network answered for a different account")

// ErrSelectionNotOffered reports a selection that was not in the list the
// network returned for this authorization.
var ErrSelectionNotOffered = errors.New("that account is no longer offered")

// identityScope says who assigns a provider's account IDs, and so which server
// may speak for one.
type identityScope int

const (
	// Unclassified providers cannot be connected.
	identityScopeUnclassified identityScope = iota
	// One operator assigns every ID.
	identityScopeNetwork
	// Every server assigns its own IDs and the person chooses the server, so
	// the same ID on two servers is two accounts.
	identityScopeInstance
	// IDs are portable DIDs, and the DID document names the server.
	identityScopeDID
)

// A new provider is added here when its adapter is. Whenever an adapter talks
// to a server the person chooses, its scope is not identityScopeNetwork;
// TestEveryProviderClassifiesItsIdentity checks that against the adapters.
var identityScopes = map[string]identityScope{
	providerBluesky:        identityScopeDID,
	providerMastodon:       identityScopeInstance,
	providerPixelfed:       identityScopeInstance,
	providerPeerTube:       identityScopeInstance,
	providerLemmy:          identityScopeInstance,
	providerPieFed:         identityScopeInstance,
	providerDevNull:        identityScopeNetwork,
	providerDiscord:        identityScopeNetwork,
	providerFacebook:       identityScopeNetwork,
	providerGoogleBusiness: identityScopeNetwork,
	providerInstagram:      identityScopeNetwork,
	providerLinkedIn:       identityScopeNetwork,
	providerPinterest:      identityScopeNetwork,
	providerSlack:          identityScopeNetwork,
	providerSnapchat:       identityScopeNetwork,
	providerTelegram:       identityScopeNetwork,
	providerThreads:        identityScopeNetwork,
	providerTikTok:         identityScopeNetwork,
	providerX:              identityScopeNetwork,
	providerYouTube:        identityScopeNetwork,
}

// IsInstanceScopedProvider reports whether accounts of this provider are
// disambiguated by their instance URL. The same account ID can exist on
// many independent servers, so workspace queries must scope by instance.
func IsInstanceScopedProvider(provider string) bool {
	return identityScopes[NormalizeProviderKey(provider)] == identityScopeInstance
}

// identityProof says how an identity was established.
type identityProof string

const (
	// The credential's own profile names the account.
	proofProfile identityProof = "profile"
	// The network listed the account as one this authorization manages.
	proofSelection identityProof = "selection"
	// The account's DID document names the server that signed it in.
	proofDIDDocument identityProof = "did_document"
)

// Identity is the account a credential was proven to speak for. The fields are
// private and only the Verify functions and Bluesky sign-in fill them, from the
// network's answer to that same credential. Names and avatars travel beside it
// and can never change it.
type Identity struct {
	provider   string
	subject    string
	instance   string
	authorizer string
	proof      identityProof
}

// Verified reports whether a provider check produced this identity.
func (i Identity) Verified() bool { return i.proof != "" }

// Provider is the network's normalized key.
func (i Identity) Provider() string { return i.provider }

// Subject is the network's ID of the connected account, page or channel.
func (i Identity) Subject() string { return i.subject }

// Instance is the server allowed to speak for the account, or empty when the
// network has only one.
func (i Identity) Instance() string { return i.instance }

// Authorizer is the ID of whoever granted access. It differs from Subject when
// a person connects a page, channel or organization they manage.
func (i Identity) Authorizer() string { return i.authorizer }

// MovedFrom reports a proven server move: the same DID was stored under another
// server, and its DID document now names the one that just signed it in. No
// other provider can move an account between servers.
func (i Identity) MovedFrom(storedInstance string) bool {
	return i.proof == proofDIDDocument && i.instance != i.storedServer(storedInstance)
}

// MayReplace reports whether this identity may replace the credentials of a
// stored account with the same provider and subject.
func (i Identity) MayReplace(storedInstance string) bool {
	return i.Verified() && (i.instance == i.storedServer(storedInstance) || i.MovedFrom(storedInstance))
}

// storedServer reads the server of a saved account, which may predate the one
// spelling or, on Bluesky, not be recorded.
func (i Identity) storedServer(stored string) string {
	if i.provider != providerBluesky {
		return CanonicalServerURL(stored)
	}
	if stored == "" {
		return BlueskyDefaultPDSURL
	}
	return CanonicalBlueskyPDSURL(stored)
}

// CanonicalServerURL is the one spelling of a server address: lower-case scheme
// and host, no default port and no trailing slash.
func CanonicalServerURL(raw string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return trimmed
	}
	parsed.Scheme, parsed.Host = strings.ToLower(parsed.Scheme), strings.ToLower(parsed.Host)
	if port := map[string]string{"https": ":443", "http": ":80"}[parsed.Scheme]; port != "" {
		parsed.Host = strings.TrimSuffix(parsed.Host, port)
	}
	return strings.TrimRight(parsed.String(), "/")
}

func newIdentity(provider, subject, instance, authorizer string, proof identityProof) (Identity, error) {
	provider, instance = NormalizeProviderKey(provider), CanonicalServerURL(instance)
	// IDs are stored and compared exactly as the network wrote them. Trimming
	// or folding one here could merge two accounts.
	if subject == "" || strings.ContainsFunc(subject, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) {
		return Identity{}, fmt.Errorf("%s returned no usable account id", provider)
	}
	switch identityScopes[provider] {
	case identityScopeNetwork:
	case identityScopeInstance:
		if instance == "" {
			return Identity{}, fmt.Errorf("%s accounts need the server they live on", provider)
		}
	case identityScopeDID:
		if proof != proofDIDDocument || instance == "" {
			return Identity{}, fmt.Errorf("%s accounts are proven by their did document", provider)
		}
	default:
		return Identity{}, fmt.Errorf("provider %q does not say who assigns its account ids", provider)
	}
	return Identity{provider: provider, subject: subject, instance: instance, authorizer: authorizer, proof: proof}, nil
}

// adapterInstance asks the adapter which server it talks to, so the recorded
// server is always the one that received the credential.
func adapterInstance(adapter any) string {
	if bound, ok := adapter.(interface{ InstanceURL() string }); ok {
		return bound.InstanceURL()
	}
	return ""
}

// VerifyProfile identifies the account a credential belongs to by asking the
// network with that credential.
func VerifyProfile(ctx context.Context, provider string, adapter Adapter, token *TokenResult) (Identity, *UserProfile, error) {
	if token == nil {
		return Identity{}, nil, errors.New("token response is required")
	}
	profile, err := adapter.GetProfile(ctx, token.AccessToken)
	if err != nil {
		return Identity{}, nil, err
	}
	return verifyOwnProfile(provider, adapter, token, profile)
}

// VerifyLogin exchanges a username and secret for a credential and identifies
// the account it belongs to. The secret is never stored by this call.
func VerifyLogin(ctx context.Context, provider string, adapter Adapter, username, secret string) (Identity, *TokenResult, *UserProfile, error) {
	login, ok := adapter.(interface {
		Login(ctx context.Context, username, secret string) (*TokenResult, *UserProfile, error)
	})
	if !ok {
		return Identity{}, nil, nil, fmt.Errorf("%s does not support signing in with a username", provider)
	}
	token, profile, err := login.Login(ctx, username, secret)
	if err != nil {
		return Identity{}, nil, nil, err
	}
	if token == nil {
		return Identity{}, nil, nil, errors.New("token response is required")
	}
	identity, profile, err := verifyOwnProfile(provider, adapter, token, profile)
	return identity, token, profile, err
}

func verifyOwnProfile(provider string, adapter Adapter, token *TokenResult, profile *UserProfile) (Identity, *UserProfile, error) {
	if profile == nil {
		return Identity{}, nil, fmt.Errorf("%s returned no profile", provider)
	}
	authorizer := profile.ID
	claimed := tokenSubject(token, "user_id", "open_id")
	switch {
	case claimed == "" || claimed == profile.ID:
	case NormalizeProviderKey(provider) == providerInstagram:
		// Instagram's code exchange names the app-scoped person, and the profile
		// names the professional account they signed in with.
		authorizer = claimed
	default:
		return Identity{}, nil, fmt.Errorf("%s: %w", provider, ErrIdentityMismatch)
	}
	identity, err := newIdentity(provider, profile.ID, adapterInstance(adapter), authorizer, proofProfile)
	if err != nil {
		return Identity{}, nil, err
	}
	return identity, profile, nil
}

// VerifySelection identifies an account the person picked from the list the
// network returned for this authorization. offered is that list; anything
// outside it is refused even if an adapter would accept it.
func VerifySelection(ctx context.Context, provider string, adapter AccountSelectionAdapter, token *TokenResult, offered []AccountSelectionOption, selectionID string) (Identity, *SelectedAccount, error) {
	if token == nil {
		return Identity{}, nil, errors.New("token response is required")
	}
	listed := false
	for _, option := range offered {
		listed = listed || option.ID == selectionID
	}
	if !listed {
		return Identity{}, nil, ErrSelectionNotOffered
	}
	selected, err := adapter.SelectAccount(ctx, token, selectionID)
	if err != nil {
		return Identity{}, nil, err
	}
	if selected == nil {
		return Identity{}, nil, ErrSelectionNotOffered
	}
	// LinkedIn offers "person:1" and stores the author URN "urn:li:person:1".
	linkedInURN := NormalizeProviderKey(provider) == providerLinkedIn && selected.AccountID == "urn:li:"+selectionID
	if selected.AccountID != selectionID && !linkedInURN {
		return Identity{}, nil, fmt.Errorf("%s: %w", provider, ErrIdentityMismatch)
	}
	if selected.Token == nil {
		selected.Token = token
	}
	authorizer := tokenSubject(token, GrantSubjectKey, "user_id", "open_id", "sub")
	if authorizer == "" {
		authorizer = selected.AccountID
	}
	identity, err := newIdentity(provider, selected.AccountID, adapterInstance(adapter), authorizer, proofSelection)
	if err != nil {
		return Identity{}, nil, err
	}
	return identity, selected, nil
}

// GrantSubjectKey carries the ID of the person who signed in from the callback
// to the account selection they complete later.
const GrantSubjectKey = "_grant_subject"

func tokenSubject(token *TokenResult, keys ...string) string {
	if token == nil {
		return ""
	}
	for _, key := range keys {
		if value := strings.TrimSpace(token.Extra[key]); value != "" {
			return value
		}
	}
	return ""
}

// ChannelVerifier is a bot credential's check of one channel it can post to.
type ChannelVerifier interface {
	Channel(ctx context.Context, token, channelID string) (*UserProfile, error)
}

// VerifyChannel identifies one channel the bot credential is a member of.
func VerifyChannel(ctx context.Context, provider string, adapter ChannelVerifier, token, channelID string) (Identity, *UserProfile, error) {
	channel, err := adapter.Channel(ctx, token, channelID)
	if err != nil {
		return Identity{}, nil, err
	}
	if channel == nil || channel.ID != channelID {
		return Identity{}, nil, fmt.Errorf("%s: %w", provider, ErrIdentityMismatch)
	}
	identity, err := newIdentity(provider, channel.ID, adapterInstance(adapter), channel.ID, proofProfile)
	if err != nil {
		return Identity{}, nil, err
	}
	return identity, channel, nil
}
