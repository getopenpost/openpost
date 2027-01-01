package analytics

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/contentfreshness"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestOverviewCursorCannotCrossWorkspaceAccountSortRevisionOrSignature(t *testing.T) {
	t.Parallel()
	service := NewService(nil, nil)
	options := normalizeOverviewOptions(OverviewOptions{AccountID: "account-a", Sort: "newest", Limit: 1})
	cursor := service.encodeOverviewNextCursor("workspace-a", 0, 1, 2, options, 30, "revision-a", time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC))

	// Control: an unchanged subject still decodes to its encoded offset.
	unchanged := normalizeOverviewOptions(OverviewOptions{AccountID: "account-a", Sort: "newest", Limit: 1, Cursor: cursor})
	offset, err := service.decodeOverviewOffset("workspace-a", unchanged, 30, 2, "revision-a")
	require.NoError(t, err)
	require.Equal(t, 1, offset)

	options.AccountID = "account-b"
	options.Cursor = cursor
	_, err = service.decodeOverviewOffset("workspace-a", options, 30, 2, "revision-a")
	require.ErrorIs(t, err, ErrInvalidOverviewCursor)

	options = normalizeOverviewOptions(OverviewOptions{AccountID: "account-a", Sort: "newest", Limit: 1, Cursor: cursor})
	_, err = service.decodeOverviewOffset("workspace-a", options, 30, 2, "revision-b")
	require.ErrorIs(t, err, ErrInvalidOverviewCursor)

	_, err = service.decodeOverviewOffset("workspace-b", options, 30, 2, "revision-a")
	require.ErrorIs(t, err, ErrInvalidOverviewCursor)

	// Sort is part of the bound subject too: the same page must not be replayed
	// against a different ordering.
	resorted := normalizeOverviewOptions(OverviewOptions{AccountID: "account-a", Sort: "views", Limit: 1, Cursor: cursor})
	_, err = service.decodeOverviewOffset("workspace-a", resorted, 30, 2, "revision-a")
	require.ErrorIs(t, err, ErrInvalidOverviewCursor)

	options.Cursor = cursor[:len(cursor)-1] + "x"
	_, err = service.decodeOverviewOffset("workspace-a", options, 30, 2, "revision-a")
	require.ErrorIs(t, err, ErrInvalidOverviewCursor)
}

type staticTokenSource struct{}

func (staticTokenSource) GetValidAccessToken(context.Context, string) (string, error) {
	return "token", nil
}

type fakeAnalyticsAdapter struct {
	platform.Adapter
	support        platform.AnalyticsSupport
	account        platform.AnalyticsValues
	content        platform.AnalyticsValues
	accountErr     error
	contentErr     error
	accountCalls   int
	contentCalls   int
	onAccountFetch func()
}

func (f *fakeAnalyticsAdapter) AnalyticsSupport() platform.AnalyticsSupport {
	return f.support
}

func (f *fakeAnalyticsAdapter) FetchAccountAnalytics(context.Context, string, platform.AccountAnalyticsRequest) (platform.AnalyticsValues, error) {
	f.accountCalls++
	if f.onAccountFetch != nil {
		f.onAccountFetch()
	}
	return f.account, f.accountErr
}

func (f *fakeAnalyticsAdapter) FetchContentAnalytics(context.Context, string, platform.ContentAnalyticsRequest) (platform.AnalyticsValues, error) {
	f.contentCalls++
	return f.content, f.contentErr
}

func TestFacebookOverviewReportsMissingInsightsAlongsideSyncedEngagement(t *testing.T) {
	service := NewService(nil, staticTokenSource{})
	account := models.SocialAccount{Platform: "facebook", GrantedScopes: "pages_read_engagement"}
	state := models.AnalyticsSyncState{ID: "synced", Status: "ok", MetricsJSON: `{"followers":27}`}
	for _, enabled := range []bool{false, true} {
		adapters, _, err := platform.BuildAdapterRegistry([]platform.AppConfig{{Provider: "facebook", ClientID: "app"}}, platform.RegistryOptions{DisableFacebookInsights: !enabled})
		require.NoError(t, err)
		platformtest.Add(&service.Adapters, "facebook", adapters["facebook"])
		overview := service.buildAccountOverview(t.Context(), account, state)
		require.Equal(t, "ok", overview.Status)
		require.Equal(t, int64(27), overview.Metrics[platform.MetricFollowers])
		require.Equal(t, []string{"read_insights"}, overview.MissingContentScopes)
		require.Contains(t, overview.ErrorMessage, "reach")
		if enabled {
			require.Contains(t, overview.ErrorMessage, "Reconnect")
		} else {
			require.Contains(t, overview.ErrorMessage, "administrator")
		}
	}
	account.GrantedScopes += " read_insights"
	overview := service.buildAccountOverview(t.Context(), account, state)
	require.Empty(t, overview.MissingContentScopes)
	require.Empty(t, overview.ErrorMessage)
}

func TestPinterestAnalyticsReadinessFailsClosedBeforeProviderCallAndPreservesHistory(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	account := seedAnalyticsAccount(t, db, "pins:read user_accounts:read")
	account.Platform = "pinterest"
	_, err := db.NewUpdate().Model(&account).Column("platform", "granted_scopes").WherePK().Exec(t.Context())
	require.NoError(t, err)
	now := time.Date(2026, 9, 1, 12, 0, 0, 0, time.UTC)
	existing := &models.AnalyticsSyncState{
		ID: stateID(subjectAccount, account.ID), WorkspaceID: account.WorkspaceID,
		SubjectType: subjectAccount, SubjectID: account.ID, SocialAccountID: account.ID, Platform: account.Platform,
		Status: string(platform.AnalyticsStatusOK), MetricsJSON: `{"impressions":42}`,
		MetricMetadataJSON: `{}`, LastSuccessAt: now.Add(-time.Hour), CreatedAt: now.Add(-time.Hour), UpdatedAt: now.Add(-time.Hour),
	}
	_, err = db.NewInsert().Model(existing).Exec(t.Context())
	require.NoError(t, err)
	adapter := &fakeAnalyticsAdapter{
		support: platform.AnalyticsSupport{Account: true, AccountRequiredScopes: []string{"pins:read", "user_accounts:read"}},
		account: platform.AnalyticsValues{platform.MetricImpressions: 99},
	}
	service := NewService(db, staticTokenSource{})
	platformtest.Add(&service.Adapters, "pinterest", adapter)
	service.SetFeatureGate(alwaysEnabledGate{})
	service.now = func() time.Time { return now }

	require.NoError(t, service.syncAccount(t.Context(), account.ID))
	require.Zero(t, adapter.accountCalls, "readiness must be checked before the Pinterest provider call")
	state, err := service.loadState(t.Context(), subjectAccount, account.ID)
	require.NoError(t, err)
	require.Equal(t, "provider_readiness_blocked", state.ErrorCode)
	require.JSONEq(t, `{"impressions":42}`, state.MetricsJSON, "blocking stale or missing certification must not delete stored history")
}

func seedAnalyticsPublication(t *testing.T, db *bun.DB, workspaceID, id string, now time.Time) models.Publication {
	t.Helper()
	publication := models.Publication{
		ID: id, WorkspaceID: workspaceID, CreatedByID: "user-1", Title: "Launch",
		Intent: "post", ContentProfile: "short_text", SourceText: "Launch",
		SourceContent: "Launch", Status: models.PublicationStatusPublished,
		ActualRunAt: now.Add(-time.Hour), CreatedAt: now.Add(-2 * time.Hour), UpdatedAt: now.Add(-time.Hour),
	}
	_, err := db.NewInsert().Model(&publication).Exec(context.Background())
	require.NoError(t, err)
	return publication
}

type alwaysEnabledGate struct{}

func (alwaysEnabledGate) IsEffectiveEnabled(context.Context, string, string) (bool, error) {
	return true, nil
}

func newAnalyticsTestDB(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.Organization{ID: "organization-1", Name: "Analytics", CreatedByID: "user-1", CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", OrganizationID: "organization-1", Name: "Analytics", CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	return db
}

func seedAnalyticsAccount(t *testing.T, db *bun.DB, scopes string) models.SocialAccount {
	t.Helper()
	account := models.SocialAccount{
		ID:              "account-1",
		WorkspaceID:     "workspace-1",
		Slug:            "test-account",
		Platform:        "test",
		AccountID:       "provider-account",
		AccountUsername: "person",
		AccessTokenEnc:  []byte("encrypted"),
		GrantedScopes:   scopes,
		IsActive:        true,
		CreatedAt:       time.Now().UTC(),
	}
	_, err := db.NewInsert().Model(&account).Exec(context.Background())
	require.NoError(t, err)
	return account
}

func TestXAnalyticsUsesDailyCadenceAndDoesNotRepeatForcedReads(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	account := seedAnalyticsAccount(t, db, "")
	account.Platform = "x"
	_, err := db.NewUpdate().Model(&account).Column("platform").WherePK().Exec(t.Context())
	require.NoError(t, err)
	// Match the microsecond precision preserved by the database.
	now := time.Date(2026, time.October, 10, 9, 30, 0, 123456000, time.UTC)
	publication := seedAnalyticsPublication(t, db, account.WorkspaceID, "x-publication", now)
	rendition := &models.Rendition{ID: "x-rendition", PublicationID: publication.ID, SocialAccountID: account.ID, Platform: "x", TargetKey: "x", Status: models.RenditionStatusPublished, ExternalID: "123", CreatedAt: now, UpdatedAt: now}
	_, err = db.NewInsert().Model(rendition).Exec(t.Context())
	require.NoError(t, err)
	adapter := &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true, Content: true}, content: platform.AnalyticsValues{platform.MetricLikes: 3}}
	service := NewService(db, staticTokenSource{})
	platformtest.Add(&service.Adapters, "x", adapter)
	service.SetFeatureGate(alwaysEnabledGate{})
	service.now = func() time.Time { return now }
	require.NoError(t, service.syncRendition(t.Context(), rendition.ID))
	state, err := service.loadState(t.Context(), subjectRendition, rendition.ID)
	require.NoError(t, err)
	require.True(t, now.Add(24*time.Hour).Equal(state.NextSyncAt), "stored next sync %s, expected %s", state.NextSyncAt.Format(time.RFC3339Nano), now.Add(24*time.Hour).Format(time.RFC3339Nano))
	require.NoError(t, service.syncRendition(t.Context(), rendition.ID))
	require.Equal(t, 1, adapter.contentCalls)
}

func TestXAnalyticsReservesReadBudgetBeforeProviderRequest(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	account := seedAnalyticsAccount(t, db, "")
	account.Platform = "x"
	_, err := db.NewUpdate().Model(&account).Column("platform").WherePK().Exec(t.Context())
	require.NoError(t, err)
	meter := usage.NewService(db)
	require.NoError(t, meter.SetProviderCostPolicy(usage.NewXProviderCostPolicy(10_000, 15_000, 200_000)))
	adapter := &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true}, account: platform.AnalyticsValues{platform.MetricFollowers: 5}}
	// The reservation must already be durable when the provider request starts,
	// so an accepted read can never be unbilled.
	reservedBeforeFetch := false
	adapter.onAccountFetch = func() {
		var reservations []models.ProviderUsageReservation
		require.NoError(t, db.NewSelect().Model(&reservations).Where("workspace_id = ?", account.WorkspaceID).Scan(t.Context()))
		require.Len(t, reservations, 1, "read exposure must be reserved before the provider request")
		require.Equal(t, usage.ProviderX, reservations[0].Provider)
		require.Equal(t, usage.XOperationUserRead, reservations[0].Operation)
		require.EqualValues(t, 1, reservations[0].Units)
		require.EqualValues(t, 10_000, reservations[0].CostMicrousd)
		require.Equal(t, "pending", reservations[0].State, "the exposure must still be reserved, not yet confirmed")
		require.NotEmpty(t, reservations[0].OperationKey)
		reservedBeforeFetch = true
	}
	service := NewService(db, staticTokenSource{})
	platformtest.Add(&service.Adapters, "x", adapter)
	service.SetFeatureGate(alwaysEnabledGate{})
	service.SetUsage(meter)
	// Pin the clock mid-month: the X budget window is the calendar month of the
	// event time, and the retry below adds 25 hours. A real-clock start on the
	// last day of a month would cross into the next budget period and make the
	// budget-exhaustion assertion date-dependent.
	now := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	service.now = func() time.Time { return now }
	require.NoError(t, service.syncAccount(t.Context(), account.ID))
	require.True(t, reservedBeforeFetch, "the provider request must observe the reservation")
	require.Equal(t, 1, adapter.accountCalls)
	var events []models.ProviderUsageEvent
	require.NoError(t, db.NewSelect().Model(&events).Scan(t.Context()))
	require.Len(t, events, 1)
	require.Equal(t, "user_read", events[0].Operation)
	require.EqualValues(t, 10_000, events[0].CostMicrousd)
	now = now.Add(25 * time.Hour)
	require.NoError(t, service.syncAccount(t.Context(), account.ID))
	require.Equal(t, 1, adapter.accountCalls, "budget exhaustion must prevent I/O")
	state, err := service.loadState(t.Context(), subjectAccount, account.ID)
	require.NoError(t, err)
	require.Equal(t, "provider_budget_exceeded", state.ErrorCode)
}

func TestResolveRepurposeSourceRejectsInvalidAndCrossWorkspaceSources(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	account := seedAnalyticsAccount(t, db, "")
	now := time.Now().UTC()
	publication := seedAnalyticsPublication(t, db, account.WorkspaceID, "publication-1", now)
	rendition := models.Rendition{
		ID: "rendition-1", PublicationID: publication.ID, TargetKey: "post",
		SocialAccountID: account.ID, Platform: account.Platform, Profile: "short_text",
		Status: models.RenditionStatusPublished, CreatedAt: now, UpdatedAt: now,
	}
	_, err := db.NewInsert().Model(&rendition).Exec(t.Context())
	require.NoError(t, err)
	service := NewService(db, staticTokenSource{})

	_, err = service.ResolveRepurposeSource(t.Context(), account.WorkspaceID, ContentReference{Type: "external", PublicationID: publication.ID, RenditionID: rendition.ID}, RepurposeRange{Days: 30})
	require.ErrorIs(t, err, ErrInvalidRepurposeReference)
	_, err = service.ResolveRepurposeSource(t.Context(), account.WorkspaceID, ContentReference{Type: "openpost"}, RepurposeRange{Days: 30})
	require.ErrorIs(t, err, ErrInvalidRepurposeReference)
	_, err = service.ResolveRepurposeSource(t.Context(), "another-workspace", ContentReference{Type: "openpost", PublicationID: publication.ID, RenditionID: rendition.ID}, RepurposeRange{Days: 30})
	require.ErrorIs(t, err, ErrRepurposeSourceNotFound)
}

func insightTestContent(id, accountID, provider string, publishedAt time.Time, engagement int64, metadata map[string]platform.AnalyticsMetricMetadata) ContentOverview {
	reference := ContentReference{Type: string(platform.AccountContentOriginOpenPost), PublicationID: "publication-" + id, RenditionID: id}
	metrics := platform.AnalyticsValues{}
	if metadata != nil {
		metrics[platform.MetricLikes] = engagement
	}
	return ContentOverview{
		Reference: reference, Title: id, Excerpt: id, Platform: provider,
		AccountID: accountID, Username: accountID, PublishedAt: publishedAt, CollectedAt: publishedAt.Add(time.Hour),
		Metrics: metrics, MetricMetadata: metadata,
	}
}

func TestUnchangedMetricsBackOffTheNextSync(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	account := seedAnalyticsAccount(t, db, "")
	service := NewService(db, staticTokenSource{})
	now := time.Date(2026, 9, 1, 12, 0, 0, 0, time.UTC)
	service.now = func() time.Time { return now }
	values := platform.AnalyticsValues{platform.MetricImpressions: 99, platform.MetricLikes: 3}

	for range 2 {
		require.NoError(t, service.recordSuccess(t.Context(), account, nil, values, nil, time.Hour))
		now = now.Add(time.Hour)
	}
	state, err := service.loadState(t.Context(), subjectAccount, account.ID)
	require.NoError(t, err)
	require.Equal(t, 1, state.UnchangedStreak)
	require.Equal(t, now.Add(-time.Hour).Add(2*time.Hour), state.NextSyncAt)
}

type freshnessRecorder struct{ requests []ai.EvaluationRequest }

func (r *freshnessRecorder) Evaluate(_ context.Context, request ai.EvaluationRequest) (ai.EvaluationResult, error) {
	r.requests = append(r.requests, request)
	p := .99
	return ai.EvaluationResult{Model: "test", Answers: map[string]ai.Answer{
		"freshness":                {Kind: ai.QuestionChoice, Choice: "time_sensitive", Confidence: &p},
		"contains_expiry_language": {Kind: ai.QuestionNoul, Probability: &p},
		"event_dependent":          {Kind: ai.QuestionNoul, Probability: &p},
	}}, nil
}

func TestRepurposeReadsOnlyCurrentStoredFreshness(t *testing.T) {
	ctx := t.Context()
	db := newAnalyticsTestDB(t)
	account := seedAnalyticsAccount(t, db, "")
	now := time.Date(2026, 1, 2, 7, 30, 0, 0, time.UTC)
	pub := seedAnalyticsPublication(t, db, account.WorkspaceID, "launch", now)
	_, err := db.NewUpdate().Model((*models.Workspace)(nil)).Set("timezone = ?", "America/Los_Angeles").Where("id = ?", account.WorkspaceID).Exec(ctx)
	require.NoError(t, err)
	rendition := models.Rendition{ID: "output", PublicationID: pub.ID, SocialAccountID: account.ID, Platform: account.Platform, Profile: "short_text", Body: "Offer ends tonight!", Status: models.RenditionStatusPublished, CreatedAt: now, UpdatedAt: now}
	_, err = db.NewInsert().Model(&rendition).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.AnalyticsRenditionSnapshot{ID: "snapshot", WorkspaceID: account.WorkspaceID, PublicationID: pub.ID, RenditionID: rendition.ID, SocialAccountID: account.ID, Platform: account.Platform, MetricsJSON: `{"likes":42}`, MetricMetadataJSON: `{"likes":{"unit":"count","aggregation":"lifetime_total"}}`, CapturedAt: now.Add(-time.Minute)}).Exec(ctx)
	require.NoError(t, err)
	service := NewService(db, staticTokenSource{})
	service.now = func() time.Time { return now }
	recorder := &freshnessRecorder{}
	service.SetFreshness(contentfreshness.NewService(db, recorder, "test"))
	reference := ContentReference{Type: "openpost", PublicationID: pub.ID, RenditionID: rendition.ID}
	resolve := func() RepurposeSource {
		source, err := service.ResolveRepurposeSource(ctx, account.WorkspaceID, reference, RepurposeRange{Days: 30})
		require.NoError(t, err)
		return source
	}
	original := resolve()
	require.Nil(t, original.Freshness)
	require.Empty(t, recorder.requests)
	require.Len(t, original.Evidence, 1)
	require.Equal(t, "lifetime", original.Evidence[0].Scope)
	require.Equal(t, int64(42), original.Evidence[0].Value)
	check := func() {
		result, err := service.CheckFreshness(ctx, account.WorkspaceID, "", reference)
		require.NoError(t, err)
		require.Equal(t, "time_sensitive", result.Freshness)
	}
	check()
	require.Len(t, recorder.requests, 1)
	request := recorder.requests[0]
	require.Len(t, request.Questions, 3)
	require.Equal(t, ai.QuestionChoice, request.Questions["freshness"].Kind)
	require.Equal(t, ai.QuestionNoul, request.Questions["contains_expiry_language"].Kind)
	require.Equal(t, ai.QuestionNoul, request.Questions["event_dependent"].Kind)
	require.JSONEq(t, `{"text":"Offer ends tonight!","workspace_timezone":"America/Los_Angeles","published_at":"2026-01-01T22:30:00-08:00","evaluated_at":"2026-01-01T23:30:00-08:00"}`, string(request.State))
	source := resolve()
	require.NotNil(t, source.Freshness)
	require.Equal(t, original.Evidence, source.Evidence)
	require.Equal(t, original.Provenance, source.Provenance)
	require.Equal(t, original.SourceText, source.SourceText)
	overview, err := service.OverviewWithOptions(ctx, account.WorkspaceID, 30, OverviewOptions{})
	require.NoError(t, err)
	require.Len(t, overview.Content, 1)
	require.Equal(t, source.Freshness, overview.Content[0].Freshness)
	now = now.Add(time.Hour)
	require.Nil(t, resolve().Freshness)
	require.Len(t, recorder.requests, 1)
	check()
	_, err = db.NewUpdate().Model(&rendition).Set("body = ?", "New wording").WherePK().Exec(ctx)
	require.NoError(t, err)
	require.Nil(t, resolve().Freshness)
	check()
	require.Len(t, recorder.requests, 3)
}

func TestAnalyticsEnqueueWorkspaceContinuesPastSingleFailure(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 10, 10, 12, 0, 0, 0, time.UTC)
	account1 := seedAnalyticsAccount(t, db, "")
	account2 := models.SocialAccount{
		ID: "account-2", WorkspaceID: account1.WorkspaceID, Slug: "test-account-2",
		Platform: "test", AccountID: "provider-account-2", AccountUsername: "person2",
		AccessTokenEnc: []byte("encrypted"), IsActive: true, CreatedAt: now,
	}
	_, err := db.NewInsert().Model(&account2).Exec(t.Context())
	require.NoError(t, err)
	pub := seedAnalyticsPublication(t, db, account1.WorkspaceID, "pub-1", now)
	for _, r := range []models.Rendition{
		{ID: "rendition-1", PublicationID: pub.ID, SocialAccountID: account1.ID, Platform: "test", TargetKey: "t1", Status: models.RenditionStatusPublished, ExternalID: "ext-1", CreatedAt: now, UpdatedAt: now},
		{ID: "rendition-2", PublicationID: pub.ID, SocialAccountID: account2.ID, Platform: "test", TargetKey: "t2", Status: models.RenditionStatusPublished, ExternalID: "ext-2", CreatedAt: now, UpdatedAt: now},
	} {
		_, err := db.NewInsert().Model(&r).Exec(t.Context())
		require.NoError(t, err)
	}
	_, err = db.ExecContext(t.Context(), `
		CREATE FUNCTION fail_first_analytics_jobs() RETURNS trigger AS $$
		BEGIN
			IF NEW.payload::text LIKE '%"account-1"%' OR NEW.payload::text LIKE '%"rendition-1"%' THEN
				RAISE EXCEPTION 'simulated enqueue failure';
			END IF;
			RETURN NEW;
		END;
		$$ LANGUAGE plpgsql;
		CREATE TRIGGER fail_first_analytics_jobs_trg
			BEFORE INSERT ON jobs
			FOR EACH ROW EXECUTE FUNCTION fail_first_analytics_jobs();
	`)
	require.NoError(t, err)

	service := NewService(db, staticTokenSource{})
	platformtest.Add(&service.Adapters, "test", &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true, Content: true}})
	service.SetFeatureGate(alwaysEnabledGate{})
	service.now = func() time.Time { return now }

	queued, err := service.enqueueWorkspace(t.Context(), account1.WorkspaceID, false)
	require.ErrorContains(t, err, "simulated enqueue failure")
	require.Equal(t, 2, queued, "account-2 and rendition-2 must still be queued when account-1 and rendition-1 fail")
}

func TestAnalyticsSubjectDueObeysBackoffAndRecoversOnReconnectOrClearedGate(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 10, 10, 12, 0, 0, 0, time.UTC)
	grant := &models.OAuthGrant{
		ID: "grant-1", WorkspaceID: "workspace-1", Provider: "test",
		AccessTokenEnc: []byte("token"), GrantedScopes: "analytics.read",
		ConsentedAt: now.Add(-time.Hour), CreatedAt: now.Add(-time.Hour), UpdatedAt: now.Add(-time.Hour),
	}
	_, err := db.NewInsert().Model(grant).Exec(t.Context())
	require.NoError(t, err)
	account := seedAnalyticsAccount(t, db, "analytics.read")
	_, err = db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("oauth_grant_id = ?", grant.ID).Where("id = ?", account.ID).Exec(t.Context())
	require.NoError(t, err)
	pub := seedAnalyticsPublication(t, db, account.WorkspaceID, "pub-due", now)
	rendition := models.Rendition{
		ID: "rendition-due", PublicationID: pub.ID, SocialAccountID: account.ID,
		Platform: "test", TargetKey: "t1", Status: models.RenditionStatusPublished,
		ExternalID: "ext-due", CreatedAt: now, UpdatedAt: now,
	}
	_, err = db.NewInsert().Model(&rendition).Exec(t.Context())
	require.NoError(t, err)

	adapter := &fakeAnalyticsAdapter{
		support:    platform.AnalyticsSupport{Account: true, Content: true, AccountRequiredScopes: []string{"analytics.read"}, ContentRequiredScopes: []string{"analytics.read"}},
		accountErr: &platform.HTTPError{StatusCode: http.StatusForbidden},
		contentErr: platform.NewAnalyticsError(platform.AnalyticsStatusUnsupported, "no_local_post_insights"),
	}
	service := NewService(db, staticTokenSource{})
	platformtest.Add(&service.Adapters, "test", adapter)
	service.SetFeatureGate(alwaysEnabledGate{})
	service.now = func() time.Time { return now }

	require.NoError(t, service.syncAccount(t.Context(), account.ID))
	require.NoError(t, service.syncRendition(t.Context(), rendition.ID))

	// Fifteen minutes later, a routine sweep must obey the 24h backoff for
	// provider 403 and the zero next_sync_at for provider-reported unsupported.
	now = now.Add(sweepInterval)
	queued, err := service.enqueueWorkspace(t.Context(), account.WorkspaceID, false)
	require.NoError(t, err)
	require.Zero(t, queued, "sweep must not re-queue permission_required or provider-unsupported subjects before next_sync_at")

	// A day later both are asked again: a network may add what it lacked.
	started := now
	now = now.Add(accountCadence)
	queued, err = service.enqueueWorkspace(t.Context(), account.WorkspaceID, false)
	require.NoError(t, err)
	require.Equal(t, 2, queued, "a refusal must not stop collection for good")
	_, err = db.NewDelete().Model((*models.Job)(nil)).Where("1=1").Exec(t.Context())
	require.NoError(t, err)
	now = started

	// Reconnecting the account advances the grant's consented_at, so the next
	// sweep queues recovery promptly instead of waiting 24 hours.
	_, err = db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("consented_at = ?", now.Add(time.Minute)).Where("id = ?", grant.ID).Exec(t.Context())
	require.NoError(t, err)
	now = now.Add(2 * time.Minute)
	queued, err = service.enqueueWorkspace(t.Context(), account.WorkspaceID, false)
	require.NoError(t, err)
	require.Equal(t, 2, queued, "reconnecting the grant must make blocked analytics subjects due immediately")

	// A cleared local gate (missing_scope -> scope granted) must also be due immediately.
	_, err = db.NewDelete().Model((*models.Job)(nil)).Where("1=1").Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, service.recordUnavailable(t.Context(), subjectAccount, account.ID, account, platform.AnalyticsStatusPermissionRequired, "missing_scope", "Reconnect."))
	require.NoError(t, service.recordUnavailable(t.Context(), subjectRendition, rendition.ID, account, platform.AnalyticsStatusPermissionRequired, "feature_disabled", "Disabled."))
	now = now.Add(sweepInterval)
	queued, err = service.enqueueWorkspace(t.Context(), account.WorkspaceID, false)
	require.NoError(t, err)
	require.Equal(t, 2, queued, "cleared local gates must not wait 24 hours")
}

func TestPinLifetimeEngagementStaysSeparateFromPeriodSaves(t *testing.T) {
	lifetime := platform.AnalyticsMetricMetadata{Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationLifetimeTotal}
	period := platform.AnalyticsMetricMetadata{Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal}
	values := platform.AnalyticsValues{platform.MetricReactions: 8, platform.MetricComments: 3, platform.MetricSaves: 19}
	meta := map[string]platform.AnalyticsMetricMetadata{platform.MetricReactions: lifetime, platform.MetricComments: lifetime, platform.MetricSaves: period}
	require.EqualValues(t, 11, projectedContentEngagement(values, meta))
}
