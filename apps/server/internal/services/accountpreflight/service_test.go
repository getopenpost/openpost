package accountpreflight

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type preflightTokens struct {
	err error
}

func (tokens preflightTokens) GetValidAccessToken(context.Context, string) (string, error) {
	return "access-token", tokens.err
}

type preflightAdapter struct {
	platform.Adapter
	err   error
	calls int
	empty bool
}

func (adapter *preflightAdapter) GetProfile(context.Context, string) (*platform.UserProfile, error) {
	adapter.calls++
	if adapter.err != nil {
		return nil, adapter.err
	}
	if adapter.empty {
		return &platform.UserProfile{}, nil
	}
	return &platform.UserProfile{ID: "provider-account-1"}, nil
}

func preflightTestDB(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	return db
}

func seedPreflightCandidate(t *testing.T, db *bun.DB, runAt time.Time) {
	t.Helper()
	now := runAt.Add(-time.Hour)
	_, err := db.NewInsert().Model(&[]models.User{
		{ID: "user-1", Email: "user-1@example.test"},
		{ID: "user-2", Email: "user-2@example.test"},
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Organization{ID: "org-1", Name: "Org", CreatedByID: "user-1"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", OrganizationID: "org-1", Name: "Launch"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "account-1", WorkspaceID: "workspace-1", Slug: "account", Platform: "x",
		AccountID: "provider-account-1", AccountUsername: "Founder", CapabilityState: "{}",
		AccessTokenEnc: []byte("test-token"), IsActive: true, CreatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{
		ID: "publication-1", WorkspaceID: "workspace-1", CreatedByID: "user-1", Title: "Launch",
		SourceContent: "Launch", Status: models.PublicationStatusScheduled, ScheduledAt: runAt,
		ActualRunAt: runAt, MetadataJSON: "{}", ReleasePlanJSON: "{}", CreatedAt: now, UpdatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID: "rendition-1", PublicationID: "publication-1", SocialAccountID: "account-1",
		TargetKey: "x", Platform: "x", Profile: "post", Status: models.RenditionStatusScheduled,
		SettingsJSON: "{}", CreatedAt: now, UpdatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
}

// seedPreflightReconnectRecipients wires the account from
// seedPreflightCandidate to an OAuth grant consented by connectorID and to
// workspace members that cover every recipient filtering branch.
func seedPreflightReconnectRecipients(t *testing.T, db *bun.DB, connectorID string) {
	t.Helper()
	ctx := t.Context()
	for _, id := range []string{connectorID, "admin-1", "admin-2", "editor-1", "admin-inactive"} {
		_, err := db.NewInsert().Model(&models.User{ID: id, Email: id + "@example.test"}).On("CONFLICT DO NOTHING").Exec(ctx)
		require.NoError(t, err)
	}
	_, err := db.NewInsert().Model(&models.OAuthGrant{
		ID: "grant-1", WorkspaceID: "workspace-1", Provider: "x",
		ConsentedByID: connectorID, AccessTokenEnc: []byte("test-token"),
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.SocialAccount)(nil)).
		Set("oauth_grant_id = ?", "grant-1").
		Where("id = ?", "account-1").
		Exec(ctx)
	require.NoError(t, err)
	members := []models.WorkspaceMember{
		{WorkspaceID: "workspace-1", UserID: "admin-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "workspace-1", UserID: "admin-2", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "workspace-1", UserID: "editor-1", Role: "editor", Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "workspace-1", UserID: "admin-inactive", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusInactive},
	}
	_, err = db.NewInsert().Model(&members).Exec(ctx)
	require.NoError(t, err)
}

func preflightNotificationRows(t *testing.T, db *bun.DB, userID string) []models.UserNotification {
	t.Helper()
	var rows []models.UserNotification
	require.NoError(t, db.NewSelect().Model(&rows).
		Where("user_id = ?", userID).
		OrderExpr("created_at ASC, id ASC").
		Scan(t.Context()))
	return rows
}

func requirePreflightNotifications(t *testing.T, db *bun.DB, userID string, want int, message string) {
	t.Helper()
	rows := preflightNotificationRows(t, db, userID)
	require.Len(t, rows, want, "%s: want %d notifications for %s, got %d", message, want, userID, len(rows))
}

func requirePreflightAccountState(t *testing.T, db *bun.DB, wantGeneration int64, wantFailure string) {
	t.Helper()
	var account models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&account).Where("id = ?", "account-1").Scan(t.Context()))
	require.Equal(t, wantGeneration, account.CredentialFailureGeneration)
	require.Equal(t, wantFailure, account.PreflightFailure)
}

// The connector who is also a workspace administrator is notified once.
func TestCredentialFailureTransitionDeduplicatesConnectorWhoIsAdmin(t *testing.T) {
	db := preflightTestDB(t)
	now := time.Date(2026, 8, 31, 12, 0, 0, 0, time.UTC)
	seedPreflightCandidate(t, db, now.Add(time.Hour))
	seedPreflightReconnectRecipients(t, db, "admin-1")

	service := NewService(db, preflightTokens{}, notifications.NewService(db))
	service.now = func() time.Time { return now }
	platformtest.Add(&service.Adapters, "x", &preflightAdapter{err: &platform.HTTPError{StatusCode: 401, Code: "invalid_token"}})

	require.NoError(t, service.HandleJob(t.Context(), JobType))
	requirePreflightAccountState(t, db, 1, "authentication")
	requirePreflightNotifications(t, db, "admin-1", 1, "the connector who is also an admin is notified once")
	requirePreflightNotifications(t, db, "admin-2", 1, "other administrators are notified once")
	requirePreflightNotifications(t, db, "user-1", 1, "the publication creator keeps the scheduled-at-risk warning")
}

func TestTransientChecksDoNotHideOrRepeatCredentialFailureNotifications(t *testing.T) {
	db := preflightTestDB(t)
	now := time.Date(2026, 8, 31, 12, 0, 0, 0, time.UTC)
	seedPreflightCandidate(t, db, now.Add(100*time.Minute))
	seedPreflightReconnectRecipients(t, db, "connector-1")
	service := NewService(db, preflightTokens{}, notifications.NewService(db))
	transient := &platform.HTTPError{StatusCode: 503}
	authentication := &platform.HTTPError{StatusCode: 401, Code: "invalid_token"}
	steps := []struct {
		err        error
		generation int64
		failure    string
	}{
		{transient, 0, "unknown"},
		{authentication, 1, "authentication"},
		{transient, 1, "authentication"},
		{authentication, 1, "authentication"},
		{nil, 1, ""},
		{authentication, 2, "authentication"},
	}
	for index, step := range steps {
		service.now = func() time.Time { return now.Add(time.Duration(index) * (checkCadence + time.Minute)) }
		platformtest.Add(&service.Adapters, "x", &preflightAdapter{err: step.err})
		require.NoError(t, service.HandleJob(t.Context(), JobType))
		requirePreflightAccountState(t, db, step.generation, step.failure)
		requirePreflightNotifications(t, db, "connector-1", int(step.generation), "one notification per confirmed credential break")
		requirePreflightNotifications(t, db, "admin-1", int(step.generation), "one notification per confirmed credential break")
	}
}

type flakyNotifications struct {
	*notifications.Service
	failures int
}

func (recorder *flakyNotifications) RecordWithDB(ctx context.Context, db bun.IDB, outcome notifications.Outcome) error {
	if recorder.failures > 0 {
		recorder.failures--
		return fmt.Errorf("notification store unavailable")
	}
	return recorder.Service.RecordWithDB(ctx, db, outcome)
}

// A transient notification failure must not commit the claimed break, or
// later checks would see an already-failed account and never alert anyone.
func TestCredentialFailureClaimCommitsWithItsReconnectNotifications(t *testing.T) {
	db := preflightTestDB(t)
	now := time.Date(2026, 8, 31, 12, 0, 0, 0, time.UTC)
	seedPreflightCandidate(t, db, now.Add(time.Hour))
	seedPreflightReconnectRecipients(t, db, "connector-1")
	recorder := &flakyNotifications{Service: notifications.NewService(db), failures: 1}
	service := NewService(db, preflightTokens{}, recorder)
	service.now = func() time.Time { return now }
	platformtest.Add(&service.Adapters, "x", &preflightAdapter{err: &platform.HTTPError{StatusCode: 401, Code: "invalid_token"}})

	require.Error(t, service.HandleJob(t.Context(), JobType))
	requirePreflightAccountState(t, db, 0, "")
	requirePreflightNotifications(t, db, "connector-1", 0, "the failed transaction records nothing")

	require.NoError(t, service.HandleJob(t.Context(), JobType))
	requirePreflightAccountState(t, db, 1, "authentication")
	requirePreflightNotifications(t, db, "connector-1", 1, "the retried check reports the break")
	requirePreflightNotifications(t, db, "admin-1", 1, "the retried check reports the break")
}

func TestOneAccountCheckWarnsEveryAtRiskPublication(t *testing.T) {
	db := preflightTestDB(t)
	now := time.Date(2026, 8, 31, 12, 0, 0, 0, time.UTC)
	seedPreflightCandidate(t, db, now.Add(time.Hour))
	seedPreflightReconnectRecipients(t, db, "connector-1")
	runAt := now.Add(90 * time.Minute)
	_, err := db.NewInsert().Model(&models.Publication{
		ID: "publication-2", WorkspaceID: "workspace-1", CreatedByID: "user-2", Title: "Follow-up",
		SourceContent: "Follow-up", Status: models.PublicationStatusScheduled, ScheduledAt: runAt,
		ActualRunAt: runAt, MetadataJSON: "{}", ReleasePlanJSON: "{}", CreatedAt: now, UpdatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID: "rendition-2", PublicationID: "publication-2", SocialAccountID: "account-1",
		TargetKey: "x", Platform: "x", Profile: "post", Status: models.RenditionStatusScheduled,
		SettingsJSON: "{}", CreatedAt: now, UpdatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	adapter := &preflightAdapter{err: &platform.HTTPError{StatusCode: 401, Code: "invalid_token"}}
	service := NewService(db, preflightTokens{}, notifications.NewService(db))
	service.now = func() time.Time { return now }
	platformtest.Add(&service.Adapters, "x", adapter)

	require.NoError(t, service.HandleJob(t.Context(), JobType))
	require.Equal(t, 1, adapter.calls, "one provider check covers the account")
	requirePreflightNotifications(t, db, "user-1", 1, "the first creator is warned")
	requirePreflightNotifications(t, db, "user-2", 1, "the sibling creator is warned too")
}

func TestNormalizedProviderCodesConfirmUserAction(t *testing.T) {
	for code, want := range map[string]string{
		"meta:checkpoint:190:459":        "authentication",
		"meta:checkpoint:instagram":      "authentication",
		"meta:missing_page_role:190:492": "permission",
		"google:invalid_rapt":            "authentication",
		"devnull:signature_rejected":     "authentication",
		"devnull:key_or_user_unknown":    "authentication",
	} {
		// Statuses that would be inconclusive on their own.
		failure, confirmed := confirmedUserActionFailure(&platform.HTTPError{StatusCode: 404, Code: code})
		require.True(t, confirmed, code)
		require.Equal(t, want, failure, code)
	}
	_, confirmed := confirmedUserActionFailure(&platform.HTTPError{StatusCode: 404, Code: "devnull:commit_rejected"})
	require.False(t, confirmed)
}

// Each destination has its own time. One that already went out, or failed, must
// not stop the check of a later one on the same post.
func TestLaterDestinationIsCheckedWhileItsPostIsUnderWay(t *testing.T) {
	for _, status := range []string{models.PublicationStatusPublishing, models.PublicationStatusFailed} {
		t.Run(status, func(t *testing.T) {
			db := preflightTestDB(t)
			now := time.Now().UTC().Truncate(time.Second)
			seedPreflightCandidate(t, db, now.Add(time.Hour))
			_, err := db.NewUpdate().Model((*models.Publication)(nil)).
				Set("status = ?", status).Where("id = ?", "publication-1").Exec(t.Context())
			require.NoError(t, err)
			adapter := &preflightAdapter{}
			service := NewService(db, preflightTokens{}, nil)
			service.now = func() time.Time { return now }
			platformtest.Add(&service.Adapters, "x", adapter)

			require.NoError(t, service.HandleJob(t.Context(), JobType))
			require.Equal(t, 1, adapter.calls)
		})
	}
}

// meetingAdapter answers a check only once another account's check started too.
type meetingAdapter struct {
	platform.Adapter
	arrived chan struct{}
	both    chan struct{}
}

func (adapter *meetingAdapter) GetProfile(ctx context.Context, _ string) (*platform.UserProfile, error) {
	select {
	case adapter.arrived <- struct{}{}:
	default:
		close(adapter.both)
	}
	select {
	case <-adapter.both:
		return &platform.UserProfile{ID: "provider-account"}, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func TestASlowNetworkDoesNotDelayTheOtherAccounts(t *testing.T) {
	db := preflightTestDB(t)
	now := time.Now().UTC().Truncate(time.Second)
	seedPreflightCandidate(t, db, now.Add(time.Hour))
	_, err := db.NewInsert().Model(&models.SocialAccount{
		ID: "account-2", WorkspaceID: "workspace-1", Slug: "second", Platform: "x",
		AccountID: "provider-account-2", AccountUsername: "Second", CapabilityState: "{}",
		AccessTokenEnc: []byte("test-token"), IsActive: true, CreatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID: "rendition-2", PublicationID: "publication-1", SocialAccountID: "account-2",
		TargetKey: "x", Platform: "x", Profile: "post", Status: models.RenditionStatusScheduled,
		SettingsJSON: "{}", CreatedAt: now, UpdatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	service := NewService(db, preflightTokens{}, nil)
	service.now = func() time.Time { return now }
	platformtest.Add(&service.Adapters, "x", &meetingAdapter{arrived: make(chan struct{}, 1), both: make(chan struct{})})

	require.NoError(t, service.HandleJob(t.Context(), JobType))
	healthy, err := db.NewSelect().Model((*models.SocialAccount)(nil)).
		Where("preflight_success_at = ?", now).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 2, healthy, "both checks must run side by side")
}
