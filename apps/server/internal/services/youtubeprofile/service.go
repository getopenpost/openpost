// Package youtubeprofile refreshes authorized channel profiles independently of
// optional analytics and engagement collection.
package youtubeprofile

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/accountavatar"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/uptrace/bun"
)

var (
	ErrIdentityChanged = errors.New("YouTube profile identity changed")
	ErrAccountChanged  = errors.New("YouTube account changed during profile refresh")
)

const RefreshAge = 21 * 24 * time.Hour
const sweepInterval = time.Hour

// sweepScope is the dedupe scope of every workspace-independent sweep.
const sweepScope = "youtube-profile"

type TokenSource interface {
	GetValidAccessToken(context.Context, string) (string, error)
}
type Service struct {
	db       *bun.DB
	tokens   TokenSource
	avatars  accountavatar.Cache
	Adapters *platform.Registry
	now      func() time.Time
}

func NewService(db *bun.DB, tokens TokenSource, avatars accountavatar.Cache) *Service {
	return &Service{db: db, tokens: tokens, avatars: avatars, now: func() time.Time { return time.Now().UTC() }}
}
func (s *Service) SetAvatarCache(avatars accountavatar.Cache) { s.avatars = avatars }

func (s *Service) ScheduleSweep(ctx context.Context, at time.Time) error {
	return s.enqueue(ctx, jobregistry.TypeYouTubeProfileSweep, "", "", at)
}
func (s *Service) enqueue(ctx context.Context, kind, workspace, accountID string, at time.Time) error {
	payload, _ := json.Marshal(struct {
		AccountID string `json:"account_id"`
	}{accountID})
	identity := jobregistry.Identity{ScopeID: workspace, DedupeKey: accountID}
	if accountID == "" {
		identity = jobregistry.Identity{ScopeID: sweepScope, DedupeKey: at.UTC().Truncate(sweepInterval).Format(time.RFC3339)}
	}
	_, _, err := jobregistry.Enqueue(ctx, s.db, jobregistry.Spec{Type: kind, Payload: string(payload), RunAt: at, Identity: identity, Coalesce: true})
	return err
}

// EnqueueRevocationCleanup schedules one sweep that clears cached YouTube
// profile data after a grant or account is revoked. subjectID is the revoked
// grant, or the account when it has no shared grant.
func EnqueueRevocationCleanup(ctx context.Context, db bun.IDB, subjectID string, at time.Time) error {
	_, _, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{
		Type: jobregistry.TypeYouTubeProfileSweep, Payload: "{}", RunAt: at,
		Identity: jobregistry.Identity{ScopeID: sweepScope, DedupeKey: "revoked:" + subjectID},
		Coalesce: true,
	})
	return err
}
func (s *Service) HandleJob(ctx context.Context, kind, payload string) error {
	switch kind {
	case jobregistry.TypeYouTubeProfileSweep:
		return s.handleSweep(ctx)
	case jobregistry.TypeYouTubeProfileAccount:
		return s.handleAccountJob(ctx, payload)
	default:
		return fmt.Errorf("unsupported YouTube profile job %q", kind)
	}
}

func (s *Service) handleSweep(ctx context.Context) error {
	// Queue the next sweep first so provider outages cannot stop retention work.
	if err := s.ScheduleSweep(ctx, s.now().Add(sweepInterval)); err != nil {
		return err
	}
	now := s.now()
	var result error
	if err := dataretention.ClearRevokedYouTubeMetadata(ctx, s.db, now, ""); err != nil {
		result = errors.Join(result, err)
	}
	if err := dataretention.PurgeYouTube(ctx, s.db, now, "", ""); err != nil {
		result = errors.Join(result, err)
	}
	var accounts []models.SocialAccount
	if err := s.db.NewSelect().Model(&accounts).Where("platform = ? AND is_active = ? AND publishing_connection_id IS NULL", "youtube", true).Where("profile_fetched_at IS NULL OR profile_fetched_at <= ?", now.Add(-RefreshAge)).Scan(ctx); err != nil {
		return errors.Join(result, err)
	}
	for _, a := range accounts {
		result = errors.Join(result, s.enqueue(ctx, jobregistry.TypeYouTubeProfileAccount, a.WorkspaceID, a.ID, now))
	}
	return result
}

func (s *Service) handleAccountJob(ctx context.Context, payload string) error {
	var input struct {
		AccountID string `json:"account_id"`
	}
	if err := json.Unmarshal([]byte(payload), &input); err != nil || input.AccountID == "" {
		return fmt.Errorf("invalid YouTube profile job")
	}
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).Where("id = ? AND platform = ? AND is_active = ? AND publishing_connection_id IS NULL", input.AccountID, "youtube", true).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	if !account.ProfileFetchedAt.IsZero() && account.ProfileFetchedAt.After(s.now().Add(-RefreshAge)) {
		return nil
	}
	return s.refreshAuthorizedAccount(ctx, account)
}

func (s *Service) refreshAuthorizedAccount(ctx context.Context, account models.SocialAccount) error {
	if account.PublishingConnectionID != "" {
		return nil
	}
	adapter := s.Adapters.ForAccount(ctx, s.db, account)
	if adapter == nil || s.tokens == nil {
		return fmt.Errorf("YouTube profile provider unavailable")
	}
	// Capture before token acquisition. A refresh or reconnect that rotates the
	// grant makes a later failure from this attempt obsolete.
	grant, err := s.refreshGrant(ctx, account)
	if err != nil {
		return err
	}
	token, err := s.tokens.GetValidAccessToken(ctx, account.ID)
	if err != nil {
		return errors.Join(err, dataretention.RetireYouTubeAccount(ctx, s.db, s.now(), account.WorkspaceID, account.ID))
	}
	caller := grant.ConsentedByID
	if caller == "" {
		caller = account.OAuthGrantID
	}
	if caller == "" {
		caller = account.WorkspaceID
	}
	if err := s.Refresh(ctx, caller, account, adapter, token); err != nil {
		return s.handleRefreshFailure(ctx, account, grant.TokenVersion, err)
	}
	return nil
}

func (s *Service) refreshGrant(ctx context.Context, account models.SocialAccount) (models.OAuthGrant, error) {
	var grant models.OAuthGrant
	if account.OAuthGrantID == "" {
		return grant, nil
	}
	err := s.db.NewSelect().Model(&grant).Column("token_version", "consented_by_id").Where("id = ? AND workspace_id = ?", account.OAuthGrantID, account.WorkspaceID).Scan(ctx)
	return grant, err
}

func (s *Service) handleRefreshFailure(ctx context.Context, account models.SocialAccount, version int64, err error) error {
	var providerError *platform.HTTPError
	if errors.As(err, &providerError) && providerError.StatusCode == 401 && account.OAuthGrantID != "" {
		if markErr := s.recordAuthorizationFailure(ctx, account, version); markErr != nil {
			return errors.Join(err, markErr)
		}
	}
	return errors.Join(err, dataretention.RetireYouTubeAccount(ctx, s.db, s.now(), account.WorkspaceID, account.ID))
}

// Refresh also owns explicit profile refreshes, sharing the same identity and
// authorization fences with background work. Only a successful fetch renews age.
func (s *Service) Refresh(ctx context.Context, caller string, account models.SocialAccount, adapter platform.Adapter, token string) error {
	profile, err := fetchProfile(ctx, account, adapter, token)
	if err != nil {
		return err
	}
	fetchedAt := s.now()
	avatar, err := s.cacheAvatar(ctx, caller, account.ID, profile.AvatarURL)
	if err != nil {
		if ctx.Err() != nil {
			return err
		}
		// Fetch errors can contain signed addresses, so their text stays out.
		log.Printf("the new photo of youtube account %s could not be copied, saving its name without it", account.ID)
		avatar, fetchedAt = withoutNewPhoto(account, fetchedAt)
	}
	err = s.persistProfile(ctx, account, profile.Username, avatar, fetchedAt)
	if err != nil && s.avatars != nil && accountavatar.IsCached(avatar) && avatar != account.AccountAvatarURL {
		// Failed publication of the new cache still requires durable object cleanup.
		_, cleanupErr := jobregistry.EnqueueStorageDeletes(ctx, s.db, []string{filepath.Base(avatar)})
		return errors.Join(err, cleanupErr)
	}
	return err
}

// withoutNewPhoto says which photo an account shows when its new one could not
// be copied, and how old its profile then counts. A photo may be kept only for a
// limited time, so the current one stays until two sweeps before that limit, and
// the profile keeps its age so the next sweep asks for the new photo again. After
// that the name goes on without a photo, rather than being cleared with it.
func withoutNewPhoto(account models.SocialAccount, now time.Time) (string, time.Time) {
	if account.AccountAvatarURL != "" && account.ProfileFetchedAt.After(now.Add(2*sweepInterval-dataretention.YouTubeCacheAge)) {
		return account.AccountAvatarURL, account.ProfileFetchedAt
	}
	return "", now
}

func fetchProfile(ctx context.Context, account models.SocialAccount, adapter platform.Adapter, token string) (*platform.UserProfile, error) {
	refresher, ok := adapter.(platform.AccountMetadataRefresher)
	if !ok {
		return nil, platform.ErrAccountMetadataRefreshUnsupported
	}
	state := map[string]string{}
	_ = json.Unmarshal([]byte(account.CapabilityState), &state)
	profile, err := refresher.RefreshAccountMetadata(ctx, token, platform.AccountMetadataRequest{AccountID: account.AccountID, CapabilityState: state})
	if err != nil {
		return nil, err
	}
	if profile == nil || profile.ID != account.AccountID {
		return nil, ErrIdentityChanged
	}
	return profile, nil
}

func (s *Service) cacheAvatar(ctx context.Context, caller, accountID, avatar string) (string, error) {
	if s.avatars == nil || avatar == "" {
		return avatar, nil
	}
	return s.avatars.CacheAvatar(ctx, caller, accountID, avatar)
}

func (s *Service) persistProfile(ctx context.Context, account models.SocialAccount, username, avatar string, fetchedAt time.Time) error {
	return organizationguard.WithWorkspace(ctx, s.db, account.WorkspaceID, func(ctx context.Context, db bun.IDB) error {
		q := db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("account_username = ?", username).Set("account_avatar_url = ?", avatar).Set("profile_fetched_at = ?", fetchedAt).
			Where("id = ? AND workspace_id = ? AND account_id = ? AND oauth_grant_id = ? AND is_active = ?", account.ID, account.WorkspaceID, account.AccountID, account.OAuthGrantID, true).
			Where("account_username = ? AND account_avatar_url = ?", account.AccountUsername, account.AccountAvatarURL)
		if !account.ProfileFetchedAt.IsZero() {
			q = q.Where("profile_fetched_at = ?", account.ProfileFetchedAt)
		} else {
			q = q.Where("profile_fetched_at IS NULL")
		}
		if account.OAuthGrantID != "" {
			q = q.Where("EXISTS (SELECT 1 FROM oauth_grants g WHERE g.id = ? AND g.workspace_id = ? AND g.revoked_at IS NULL AND g.validation_status = ?)", account.OAuthGrantID, account.WorkspaceID, "valid")
		}
		result, err := q.Exec(ctx)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return ErrAccountChanged
		}
		if accountavatar.IsCached(account.AccountAvatarURL) && account.AccountAvatarURL != avatar {
			_, err = jobregistry.EnqueueStorageDeletes(ctx, db, []string{filepath.Base(account.AccountAvatarURL)})
			return err
		}
		return nil
	})
}

// recordAuthorizationFailure records only the credential version used by this
// attempt. The retention owner decides whether its deadline requires retirement.
func (s *Service) recordAuthorizationFailure(ctx context.Context, account models.SocialAccount, version int64) error {
	return organizationguard.WithWorkspace(ctx, s.db, account.WorkspaceID, func(ctx context.Context, db bun.IDB) error {
		current := db.NewSelect().Model((*models.SocialAccount)(nil)).ColumnExpr("1").Where("id = ? AND workspace_id = ? AND account_id = ? AND oauth_grant_id = ? AND is_active = ?", account.ID, account.WorkspaceID, account.AccountID, account.OAuthGrantID, true)
		if account.ProfileFetchedAt.IsZero() {
			current = current.Where("profile_fetched_at IS NULL")
		} else {
			current = current.Where("profile_fetched_at = ?", account.ProfileFetchedAt)
		}
		_, err := db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("validation_status = ?", "refresh_failed").Set("last_refresh_error = ?", "profile_authorization_failed").Set("updated_at = ?", s.now()).
			Where("id = ? AND workspace_id = ? AND token_version = ? AND validation_status = ? AND revoked_at IS NULL AND refresh_lease_owner = ?", account.OAuthGrantID, account.WorkspaceID, version, "valid", "").Where("EXISTS (?)", current).Exec(ctx)
		return err
	})
}
