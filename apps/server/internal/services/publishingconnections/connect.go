package publishingconnections

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

const challengeType = "zernio_connect"

type login struct {
	Workspace, Binding, Profile, Network, RemoteID string
	Generation                                     int64
}

// The state alone cannot be redeemed from another session, even by the same
// user. Neither the session credential nor the URL token is stored in the row.
func challengeID(actor workspaceaccess.ActorFacts, state string) string {
	digest := sha256.Sum256([]byte(actor.SessionID + "\x00" + state))
	return hex.EncodeToString(digest[:])
}

func authorizeConnect(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspace string) error {
	return authorizeBrowser(ctx, db, actor, workspace, workspaceaccess.LevelConnect)
}

func authorizeBrowser(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspace string, level workspaceaccess.Level) error {
	if !actor.IsBrowserSession() {
		return ErrLogin
	}
	decision, err := workspaceaccess.NewAuthorizer(db).Authorize(ctx, workspace, actor, level)
	if err != nil {
		return err
	}
	if decision.PlanMissing {
		return ErrPlan
	}
	if !decision.Allowed {
		return ErrLogin
	}
	return nil
}

func (s Service) loginKey(ctx context.Context, actor workspaceaccess.ActorFacts, workspace, network string, start bool) (connection, string, error) {
	if err := authorizeConnect(ctx, s.DB, actor, workspace); err != nil {
		return connection{}, "", err
	}
	if !slices.Contains(zernio.ConnectionPlatforms(), network) {
		return connection{}, "", ErrLogin
	}
	managed := s.ServerKey.InstanceEnabled(network)
	if s.ServerKey.Hosted && !managed {
		return connection{}, "", ErrLogin
	}
	c, err := loadBinding(ctx, s.DB, workspace, managed)
	if err != nil {
		return connection{}, "", err
	}
	if managed && start && (c.ID == "" || !c.RevokedAt.IsZero() || c.ServerKeyFingerprint != s.ServerKey.InstanceFingerprint()) {
		c, err = s.provision(ctx, actor, workspace, c)
		if err != nil {
			return connection{}, "", err
		}
	}
	if c.ProfileID == "" || (!managed && !slices.Contains(c.EnabledPlatforms, network)) {
		return connection{}, "", ErrLogin
	}
	key, err := s.key(c)
	return c, key, err
}

func callbackURL(base, state string) (string, error) {
	return connectionCallback(base, "accounts", state)
}

func connectionCallback(base, path, state string) (string, error) {
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", ErrLogin
	}
	local := u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"
	if u.Scheme != "https" && (u.Scheme != "http" || !local) {
		return "", ErrLogin
	}
	u = u.JoinPath(path)
	u.RawQuery = url.Values{"zernio_state": {state}}.Encode()
	return u.String(), nil
}

type Launch struct {
	AuthURL  weblink.Target     `json:"auth_url" doc:"Open this URL to sign in. Empty for Telegram, which uses a one-time code instead."`
	Telegram *TelegramChallenge `json:"telegram,omitempty"`
}

type TelegramChallenge struct {
	Code        string    `json:"code" doc:"Single-use secret to send privately to the bot. Do not log or store it."`
	BotUsername string    `json:"bot_username"`
	ExpiresAt   time.Time `json:"expires_at"`
	State       string    `json:"state" format:"uuid" doc:"Return this value to the completion endpoint in the same browser session."`
}

func validLaunch(remote zernio.Connection, network, profile, key string) bool {
	if remote.Platform != network || remote.ProfileID != profile || remote.ID == "" ||
		remote.Status != "awaiting_authorization" || strings.Contains(remote.ID, key) {
		return false
	}
	if network == "telegram" {
		return remote.AuthURL == "" && remote.AccessCode != nil && !remote.ExpiresAt.IsZero() &&
			!strings.Contains(remote.AccessCode.Code, key) && !strings.Contains(remote.AccessCode.BotUsername, key)
	}
	return remote.AccessCode == nil && remote.AuthURL != "" && !strings.Contains(remote.AuthURL, key)
}

func loginRedirect(network, method, base, state string) (string, error) {
	if method != "" && (network != "instagram" || (method != "instagram_login" && method != "facebook_login")) {
		return "", ErrSelection
	}
	if network == "telegram" {
		return "", nil
	}
	return callbackURL(base, state)
}

func (s Service) Start(ctx context.Context, actor workspaceaccess.ActorFacts, workspace, network, method, base string) (Launch, error) {
	state := uuid.NewString()
	redirect, err := loginRedirect(network, method, base, state)
	if err != nil {
		return Launch{}, err
	}
	c, key, err := s.loginKey(ctx, actor, workspace, network, true)
	if err != nil {
		return Launch{}, err
	}
	remote, err := s.Client.StartConnection(ctx, key, zernio.ConnectionInput{Platform: network, ProfileID: c.ProfileID, LoginMethod: method, RedirectURL: redirect})
	if err != nil {
		return Launch{}, s.providerError(ctx, c, key, err)
	}
	if !validLaunch(remote, network, c.ProfileID, key) {
		return Launch{}, ErrDiscovery
	}
	var target weblink.Target
	if remote.AuthURL != "" {
		if target, err = weblink.ParseTarget(remote.AuthURL); err != nil {
			return Launch{}, ErrDiscovery
		}
	}
	now := time.Now().UTC()
	expires := now.Add(30 * time.Minute)
	if network == "telegram" {
		expires = now.Add(15 * time.Minute)
	}
	if !remote.ExpiresAt.IsZero() && remote.ExpiresAt.Before(expires) {
		expires = remote.ExpiresAt
	}
	if !expires.After(now) {
		return Launch{}, ErrState
	}
	payload, _ := json.Marshal(login{Workspace: workspace, Binding: c.ID, Profile: c.ProfileID, Network: network, RemoteID: remote.ID, Generation: c.Generation})
	pending := models.AuthChallenge{ID: challengeID(actor, state), UserID: actor.UserID, Type: challengeType, ExpiresAt: expires, CreatedAt: now, Payload: string(payload)}
	err = organizationguard.WithWorkspace(ctx, s.DB, workspace, func(ctx context.Context, tx bun.IDB) error {
		if err := authorizeConnect(ctx, tx, actor, workspace); err != nil {
			return err
		}
		if err := c.checkCurrent(ctx, tx, workspace); err != nil {
			return err
		}
		_, err := tx.NewInsert().Model(&pending).Exec(ctx)
		return err
	})
	if err != nil {
		return Launch{}, err
	}
	if code := remote.AccessCode; code != nil {
		return Launch{Telegram: &TelegramChallenge{
			Code: code.Code, BotUsername: code.BotUsername, State: state, ExpiresAt: expires,
		}}, nil
	}
	return Launch{AuthURL: target}, nil
}

func (s Service) pending(ctx context.Context, actor workspaceaccess.ActorFacts, state string) (login, error) {
	var challenge models.AuthChallenge
	err := s.DB.NewSelect().Model(&challenge).Where("id = ? AND type = ? AND user_id = ? AND expires_at > CURRENT_TIMESTAMP", challengeID(actor, state), challengeType, actor.UserID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return login{}, ErrState
	}
	if err != nil {
		return login{}, err
	}
	var l login
	if json.Unmarshal([]byte(challenge.Payload), &l) != nil || l.RemoteID == "" {
		return login{}, ErrState
	}
	return l, nil
}

func consumeLogin(ctx context.Context, tx bun.Tx, actor workspaceaccess.ActorFacts, state string) error {
	// Only a successful bind consumes state. Racing callbacks cannot bind
	// twice, and a pending read or temporary provider outage is retryable.
	result, err := tx.NewDelete().Model((*models.AuthChallenge)(nil)).
		Where("id = ? AND type = ? AND user_id = ? AND expires_at > CURRENT_TIMESTAMP", challengeID(actor, state), challengeType, actor.UserID).Exec(ctx)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return ErrState
	}
	return nil
}

func (s Service) Complete(ctx context.Context, actor workspaceaccess.ActorFacts, state string) ([]*models.SocialAccount, error) {
	l, err := s.pending(ctx, actor, state)
	if err != nil {
		return nil, err
	}
	c, key, err := s.loginKey(ctx, actor, l.Workspace, l.Network, false)
	if err != nil {
		return nil, err
	}
	if c.ID != l.Binding || c.ProfileID != l.Profile || c.Generation != l.Generation {
		return nil, ErrState
	}
	destinations, err := s.confirm(ctx, l, c, key)
	if err != nil {
		return nil, err
	}
	var accounts []*models.SocialAccount
	err = s.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, l.Workspace); err != nil {
			return err
		}
		if err := authorizeConnect(ctx, tx, actor, l.Workspace); err != nil {
			return err
		}
		if err := c.checkCurrent(ctx, tx, l.Workspace); err != nil {
			return err
		}
		if err := consumeLogin(ctx, tx, actor, state); err != nil {
			return err
		}
		accounts, err = c.match(ctx, tx, destinations, key, false)
		if err != nil {
			return err
		}
		if len(accounts) != len(destinations) {
			return ErrSelection
		}
		return s.Saver.SavePublishingAccounts(ctx, tx, actor, l.Workspace, accounts)
	})
	if err != nil {
		return nil, err
	}
	return accounts, nil
}

func (s Service) confirm(ctx context.Context, l login, c connection, key string) ([]zernio.Destination, error) {
	remote, err := s.Client.GetConnection(ctx, key, l.RemoteID)
	if err != nil {
		return nil, s.providerError(ctx, c, key, err)
	}
	if remote.ID != l.RemoteID || remote.ProfileID != l.Profile || remote.Platform != l.Network {
		return nil, ErrState
	}
	switch remote.Status {
	case "awaiting_authorization", "awaiting_selection":
		return nil, ErrPending
	case "connected":
		if len(remote.AccountIDs) == 0 {
			return nil, ErrState
		}
	default:
		return nil, ErrState
	}
	identity, ds, err := s.Client.ConnectedAccounts(ctx, key, remote)
	if err != nil {
		return nil, s.providerError(ctx, c, key, err)
	}
	if !c.matches(identity) || len(ds) != len(remote.AccountIDs) {
		return nil, ErrConflict
	}
	for _, d := range ds {
		if d.Platform != l.Network || d.ProfileID != l.Profile || !slices.Contains(remote.AccountIDs, d.ID) {
			return nil, ErrConflict
		}
	}
	return ds, nil
}
