package publishingconnections

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

type clientLink struct {
	bun.BaseModel `bun:"table:account_connection_links,alias:link"`
	ID            string `bun:",pk"`
	WorkspaceID   string
	IssuerID      string
	IssuerSession string
	issuer        workspaceaccess.ActorFacts `bun:"-"`
	MembershipAt  time.Time
	TokenHash     string
	Platforms     []string `bun:",type:jsonb"`
	CreatedAt     time.Time
	ExpiresAt     time.Time
	RevokedAt     time.Time `bun:",nullzero"`
	CompletedAt   time.Time `bun:",nullzero"`
	AccountIDs    []string  `bun:"account_ids,type:jsonb,nullzero"`
	AttemptHash   string    `bun:",nullzero"`
	Pending       *login    `bun:",type:jsonb"`
	PendingUntil  time.Time `bun:",nullzero"`
}

type LinkInfo struct {
	ID         string    `json:"id"`
	Platforms  []string  `json:"platforms"`
	ExpiresAt  time.Time `json:"expires_at"`
	Status     string    `json:"status" enum:"open,completed,expired,revoked"`
	AccountIDs []string  `bun:"account_ids,type:jsonb" json:"account_ids,omitempty"`
}

type LinkPreview struct {
	WorkspaceName string    `json:"workspace_name"`
	Platforms     []string  `json:"platforms"`
	ExpiresAt     time.Time `json:"expires_at"`
}

type LinkReview struct {
	WorkspaceName string   `json:"workspace_name"`
	Platform      string   `json:"platform"`
	Accounts      []string `json:"accounts"`
	Confirmation  string   `json:"confirmation"`
}

func linkDigest(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func authorizeLinkManager(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspace string) error {
	return authorizeBrowser(ctx, db, actor, workspace, workspaceaccess.LevelEdit)
}

// A link delegates only the issuing browser's live connection authority.
// A new membership, even for the same user, cannot reactivate it.
func (l *clientLink) authority(ctx context.Context, db bun.IDB) (string, error) {
	var name string
	err := db.NewSelect().TableExpr("workspaces AS w").ColumnExpr("w.name").
		Join("JOIN workspace_members AS m ON m.workspace_id=w.id AND m.user_id=?", l.IssuerID).
		Where("w.id=? AND m.updated_at=?", l.WorkspaceID, l.MembershipAt).Scan(ctx, &name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrState
	}
	if err != nil {
		return "", err
	}
	authority := workspaceaccess.BrowserAuthority(l.IssuerID, l.IssuerSession, l.WorkspaceID)
	actor, decision, err := workspaceaccess.NewAuthorizer(db).Restore(ctx, authority, workspaceaccess.LevelEdit)
	if err != nil {
		return "", err
	}
	if decision.PlanMissing {
		return "", ErrPlan
	}
	if !decision.Allowed {
		return "", ErrState
	}
	l.issuer = actor
	return name, nil
}

func (s Service) CreateLink(ctx context.Context, actor workspaceaccess.ActorFacts, workspace string, platforms []string, days int) (id, token string, err error) {
	if err = authorizeLinkManager(ctx, s.DB, actor, workspace); err != nil {
		return "", "", err
	}
	available, err := s.ConnectionOptions(ctx, actor, workspace)
	if err != nil {
		return "", "", err
	}
	if days < 1 || days > 7 || len(platforms) == 0 {
		return "", "", ErrSelection
	}
	for i, n := range platforms {
		if n == "telegram" || n == "whatsapp" || !slices.Contains(zernio.ConnectionPlatforms(), n) || !slices.Contains(available, n) || slices.Contains(platforms[:i], n) {
			return "", "", ErrSelection
		}
	}
	var secret [32]byte
	rand.Read(secret[:])
	token = hex.EncodeToString(secret[:])
	now := time.Now().UTC()
	l := clientLink{ID: uuid.NewString(), WorkspaceID: workspace, IssuerID: actor.UserID, IssuerSession: actor.SessionID, Platforms: platforms, TokenHash: linkDigest(token), CreatedAt: now, ExpiresAt: now.Add(time.Duration(days) * 24 * time.Hour)}
	err = organizationguard.WithWorkspace(ctx, s.DB, workspace, func(ctx context.Context, tx bun.IDB) error {
		if err := tx.NewSelect().Model((*models.WorkspaceMember)(nil)).Column("updated_at").Where("workspace_id=? AND user_id=?", workspace, actor.UserID).Scan(ctx, &l.MembershipAt); err != nil {
			return err
		}
		if _, err := l.authority(ctx, tx); err != nil {
			return err
		}
		_, err := tx.NewInsert().Model(&l).Exec(ctx)
		return err
	})
	if err != nil {
		return "", "", err
	}
	return l.ID, token, nil
}

func (s Service) Links(ctx context.Context, actor workspaceaccess.ActorFacts, workspace string) ([]LinkInfo, error) {
	if err := authorizeLinkManager(ctx, s.DB, actor, workspace); err != nil {
		return nil, err
	}
	links := []LinkInfo{}
	err := s.DB.NewSelect().TableExpr("account_connection_links AS l").
		Column("id", "platforms", "expires_at", "account_ids").
		ColumnExpr(`CASE WHEN completed_at IS NOT NULL THEN 'completed' WHEN revoked_at IS NOT NULL THEN 'revoked'
  WHEN expires_at<=CURRENT_TIMESTAMP OR NOT EXISTS (SELECT 1 FROM user_sessions s JOIN workspace_members m ON m.user_id=s.user_id WHERE s.id=l.issuer_session AND s.user_id=l.issuer_id AND m.workspace_id=l.workspace_id AND m.updated_at=l.membership_at AND s.revoked_at IS NULL AND s.expires_at>CURRENT_TIMESTAMP) THEN 'expired' ELSE 'open' END AS status`).
		Where("workspace_id=?", workspace).Order("created_at DESC").Limit(50).Scan(ctx, &links)
	return links, err
}

func (s Service) RevokeLink(ctx context.Context, actor workspaceaccess.ActorFacts, workspace, id string) error {
	return organizationguard.WithWorkspace(ctx, s.DB, workspace, func(ctx context.Context, tx bun.IDB) error {
		if err := authorizeLinkManager(ctx, tx, actor, workspace); err != nil {
			return err
		}
		_, err := tx.NewUpdate().Model((*clientLink)(nil)).Set("revoked_at=clock_timestamp(), pending=NULL, attempt_hash=NULL, pending_until=NULL").
			Where("workspace_id=? AND id=? AND completed_at IS NULL AND revoked_at IS NULL", workspace, id).Exec(ctx)
		return err
	})
}

func currentLink(ctx context.Context, db bun.IDB, token, attempt string) (clientLink, string, error) {
	var l clientLink
	q := db.NewSelect().Model(&l).Where("expires_at>clock_timestamp() AND revoked_at IS NULL AND completed_at IS NULL")
	if attempt != "" {
		q = q.Where("attempt_hash=? AND pending_until>clock_timestamp() AND pending IS NOT NULL", attempt)
	} else {
		q = q.Where("token_hash=?", linkDigest(token))
	}
	err := q.Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return l, "", ErrState
	}
	if err != nil {
		return l, "", err
	}
	name, err := l.authority(ctx, db)
	return l, name, err
}

func (s Service) PreviewLink(ctx context.Context, token string) (LinkPreview, error) {
	l, name, err := currentLink(ctx, s.DB, token, "")
	if err != nil {
		return LinkPreview{}, err
	}
	return LinkPreview{WorkspaceName: name, Platforms: l.Platforms, ExpiresAt: l.ExpiresAt}, nil
}

// Zernio allows 60 requests a minute on its smallest plan, and reading back a
// sign-in with one account takes four. Links get at most four fifths of that,
// and one link at most half of theirs.
// https://docs.zernio.com/guides/rate-limits (checked 2027-01-01)
const (
	linkCallsPerMinute    = 12
	linkCallsPerMinuteOne = 6
)

// spendLink pays for one step of a valid link before it reaches the provider.
// The people with links are strangers to whoever owns the key, so all links
// that use one key share an allowance, wherever their requests come from.
func (s Service) spendLink(l clientLink, network string) error {
	owner := "workspace/" + l.WorkspaceID
	if s.ServerKey.InstanceEnabled(network) {
		owner = "instance"
	}
	budget := ratelimit.Budget{Name: "connection-link-calls/" + owner, Total: linkCallsPerMinute, PerCaller: linkCallsPerMinuteOne, Window: time.Minute}
	if !s.LinkLimiter.Spend(ratelimit.Grant(l.ID), budget) {
		return ErrLinkBusy
	}
	return nil
}

func (s Service) StartLink(ctx context.Context, token, network, browser, base string) (weblink.Target, error) {
	l, _, err := currentLink(ctx, s.DB, token, "")
	if err != nil {
		return weblink.Target{}, err
	}
	if !slices.Contains(l.Platforms, network) {
		return weblink.Target{}, ErrState
	}
	state := uuid.NewString()
	redirect, err := connectionCallback(base, "connect", state)
	if err != nil {
		return weblink.Target{}, err
	}
	if err = s.spendLink(l, network); err != nil {
		return weblink.Target{}, err
	}
	c, key, err := s.loginKey(ctx, l.issuer, l.WorkspaceID, network, true)
	if err != nil {
		return weblink.Target{}, err
	}
	if err = s.Saver.CheckSocialAccountQuota(ctx, l.IssuerID, l.WorkspaceID); err != nil {
		return weblink.Target{}, err
	}
	result, err := s.DB.NewUpdate().Model((*clientLink)(nil)).Set("attempts=attempts+1").Where("id=? AND attempts<10 AND completed_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp()", l.ID).Exec(ctx)
	if err != nil {
		return weblink.Target{}, err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return weblink.Target{}, ErrState
	}
	remote, err := s.Client.StartConnection(ctx, key, zernio.ConnectionInput{Platform: network, ProfileID: c.ProfileID, RedirectURL: redirect})
	if err != nil {
		return weblink.Target{}, s.providerError(ctx, c, key, err)
	}
	if !validLaunch(remote, network, c.ProfileID, key) {
		return weblink.Target{}, ErrDiscovery
	}
	target, err := weblink.ParseTarget(remote.AuthURL)
	if err != nil {
		return weblink.Target{}, ErrDiscovery
	}
	err = s.saveLinkAttempt(ctx, l, c, network, browser, state, remote)
	if err != nil {
		return weblink.Target{}, err
	}
	return target, nil
}

func (s Service) saveLinkAttempt(ctx context.Context, l clientLink, c connection, network, browser, state string, remote zernio.Connection) error {
	l.AttemptHash = linkDigest(browser + "." + state)
	l.Pending = &login{Workspace: l.WorkspaceID, Binding: c.ID, Profile: c.ProfileID, Network: network, RemoteID: remote.ID, Generation: c.Generation}
	l.PendingUntil = time.Now().Add(30 * time.Minute)
	if !remote.ExpiresAt.IsZero() && remote.ExpiresAt.Before(l.PendingUntil) {
		l.PendingUntil = remote.ExpiresAt
	}
	return organizationguard.WithWorkspace(ctx, s.DB, l.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
		if _, err := l.authority(ctx, tx); err != nil {
			return err
		}
		if err := c.checkCurrent(ctx, tx, l.WorkspaceID); err != nil {
			return err
		}
		res, err := tx.NewUpdate().Model(&l).Column("attempt_hash", "pending", "pending_until").WherePK().
			Where("expires_at>clock_timestamp() AND revoked_at IS NULL AND completed_at IS NULL").Exec(ctx)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n != 1 {
			return ErrState
		}
		return nil
	})
}
