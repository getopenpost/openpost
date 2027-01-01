package reposts

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/contentfreshness"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/openpost/backend/internal/weblink"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type testTokenSource struct{}

func (testTokenSource) GetValidAccessToken(context.Context, string) (string, error) {
	return "token", nil
}

type testRepostAdapter struct {
	platform.Adapter
	db                *bun.DB
	executionID       string
	requests          []platform.RepostRequest
	unrepostRequests  []platform.UnrepostRequest
	repostErr         error
	unrepostErr       error
	secondWriteChecks func(models.RepostExecution, []StageHistoryEntry)
}

func (a *testRepostAdapter) Repost(_ context.Context, _, _ string, request platform.RepostRequest) (platform.RepostResult, error) {
	a.requests = append(a.requests, request)
	if len(a.requests) == 2 && a.secondWriteChecks != nil {
		var execution models.RepostExecution
		if err := a.db.NewSelect().Model(&execution).Where("id = ?", a.executionID).Scan(context.Background()); err != nil {
			panic(err)
		}
		var history []StageHistoryEntry
		if err := json.Unmarshal([]byte(execution.StageHistoryJSON), &history); err != nil {
			panic(err)
		}
		a.secondWriteChecks(execution, history)
	}
	if a.repostErr != nil {
		return platform.RepostResult{}, a.repostErr
	}
	id := fmt.Sprintf("repost-%d", len(a.requests))
	return platform.RepostResult{ExternalID: id, ExternalURL: weblink.Clean("https://social.example/" + id)}, nil
}

func (a *testRepostAdapter) Unrepost(_ context.Context, _, _ string, request platform.UnrepostRequest) error {
	a.unrepostRequests = append(a.unrepostRequests, request)
	return a.unrepostErr
}

func TestEvaluateDoesNotRepostAfterDeadline(t *testing.T) {
	db, service, _, execution := preparedRepostExecution(t, []Stage{{DelaySeconds: 0}}, time.Now().UTC().Add(-10*time.Minute), 900)
	_, err := db.NewUpdate().Model((*models.RepostExecution)(nil)).
		Set("deadline_at = ?", time.Now().UTC().Add(-time.Minute)).
		Where("id = ?", execution.ID).Exec(t.Context())
	require.NoError(t, err)

	require.NoError(t, service.evaluate(t.Context(), execution.ID))
	require.NoError(t, db.NewSelect().Model(&execution).Where("id = ?", execution.ID).Scan(t.Context()))
	require.Equal(t, StatusSkipped, execution.Status)
	require.Equal(t, "evaluation_window_expired", execution.ErrorCode)

	count, err := db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", JobTypeExecute).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
}

func TestSettingsPreservesDisconnectedSourceRestriction(t *testing.T) {
	ctx := t.Context()
	db, service, _, _ := preparedRepostExecution(t, []Stage{{}}, time.Now().UTC(), 3600)
	input := PolicyInput{
		Name: "Only launch posts", Enabled: true, Rule: DefaultRule(),
		SourceAccountIDs: []string{"source"}, TargetAccountIDs: []string{"target"},
	}
	_, err := service.ReplacePolicies(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"}, []PolicyInput{input}, "")
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "UPDATE social_accounts SET is_active = false WHERE id = 'source'")
	require.NoError(t, err)

	settings, err := service.Settings(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"})
	require.NoError(t, err)
	require.Len(t, settings.Policies, 1)
	require.Equal(t, []string{"source"}, settings.Policies[0].SourceAccountIDs,
		"an empty list would change this rule to every compatible account on the next save")
	for _, account := range settings.Accounts {
		if account.ID == "source" {
			require.False(t, account.SupportsRepost)
			require.NotEmpty(t, account.UnavailableReason)
		}
	}
	paused := settings.Policies[0].PolicyInput
	paused.Enabled = false
	saved, err := service.ReplacePolicies(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"},
		[]PolicyInput{paused}, settings.Revision)
	require.NoError(t, err)
	require.Equal(t, []string{"source"}, saved.Policies[0].SourceAccountIDs)
	require.False(t, saved.Policies[0].Enabled)
	_, err = service.ReplacePolicies(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"},
		[]PolicyInput{paused, input}, saved.Revision)
	require.ErrorIs(t, err, ErrInvalidInput)
	paused.TargetAccountIDs = []string{"source"}
	_, err = service.ReplacePolicies(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"}, []PolicyInput{paused}, saved.Revision)
	require.ErrorIs(t, err, ErrInvalidInput)
	_, err = db.ExecContext(ctx, "UPDATE social_accounts SET is_active = false WHERE id = 'target'")
	require.NoError(t, err)
	settings, err = service.Settings(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"})
	require.NoError(t, err)
	require.Equal(t, []string{"target"}, settings.Policies[0].TargetAccountIDs)
	_, err = service.ReplacePolicies(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"},
		[]PolicyInput{settings.Policies[0].PolicyInput}, settings.Revision)
	require.NoError(t, err)
}

func TestSweepSkipsPreviouslyAdmittedTargetsInBulk(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, s, _, _ := preparedRepostExecution(t, []Stage{{DelaySeconds: 1800}}, time.Now().UTC(), 3600)
	sweep := func() uint32 {
		t.Helper()
		before := db.DBStats().Queries
		require.NoError(t, s.sweepSources(ctx, time.Now().UTC().Add(-30*24*time.Hour)))
		return db.DBStats().Queries - before
	}
	single := sweep()
	var rendition models.Rendition
	require.NoError(t, db.NewSelect().Model(&rendition).Where("id = 'rendition-1'").Scan(ctx))
	for i := range 12 {
		rendition.ID = fmt.Sprintf("another-%d", i)
		rendition.TargetKey = rendition.ID
		rendition.ExternalID = rendition.ID
		require.NoError(t, insertModels(ctx, db, &rendition))
	}
	sweep()
	count, err := db.NewSelect().Model((*models.RepostExecution)(nil)).Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 13, count)
	require.Equal(t, single, sweep(), "already admitted targets should cost one page of reads")

	// A new target on the same publication must remain discoverable.
	_, err = db.ExecContext(ctx, `UPDATE publications SET repost_override_json = jsonb_set(repost_override_json,
		'{target_account_ids}', '["target","source"]') WHERE id = 'publication-1'`)
	require.NoError(t, err)
	sweep()
	count, err = db.NewSelect().Model((*models.RepostExecution)(nil)).Where("target_account_id = 'source'").Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 13, count)
}

func TestSweepRespectsOverridesAndKeepsAdmittedStagesOnPause(t *testing.T) {
	ctx := t.Context()
	published := time.Now().UTC().Add(-15 * time.Minute).Truncate(time.Second)
	db, service, adapter, custom := preparedRepostExecution(t, []Stage{{}}, published, 3600)
	input := PolicyInput{
		Name: "Reshare launch", Enabled: true, TargetAccountIDs: []string{"source"},
		Rule: Rule{Stages: []Stage{{DelaySeconds: 600}, {DelaySeconds: 2700, UnrepostPrevious: true}},
			EvaluationWindowSeconds: 3600, ThresholdMode: ThresholdAny, MinLikes: 2, MinViews: 100},
	}
	save := func() {
		t.Helper()
		settings, err := service.ReplacePolicies(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"}, []PolicyInput{input}, "")
		require.NoError(t, err)
		input.ID = settings.Policies[0].ID
	}
	sweep := func(want int64) {
		t.Helper()
		require.NoError(t, service.handleSweep(ctx))
		n, err := db.NewSelect().Model((*models.RepostExecution)(nil)).Where("id <> ?", custom.ID).Count(ctx)
		require.NoError(t, err)
		require.Equal(t, want, n)
	}
	save()
	sweep(0) // The per-post custom target replaces the rule.
	_, err := db.ExecContext(ctx, `UPDATE publications SET repost_override_json = '{"mode":"off"}' WHERE id = 'publication-1'`)
	require.NoError(t, err)
	sweep(0)
	input.Enabled = false
	save()
	_, err = db.ExecContext(ctx, `UPDATE publications SET repost_override_json = '{"mode":"inherit"}' WHERE id = 'publication-1'`)
	require.NoError(t, err)
	sweep(0)
	input.Enabled = true
	save()
	sweep(1)
	sweep(1)

	input.Enabled = false
	input.Rule.ThresholdMode = ThresholdAll
	save()
	_, err = db.ExecContext(ctx, `UPDATE analytics_sync_states SET metrics_json = '{"likes":2}' WHERE subject_id = 'rendition-1'`)
	require.NoError(t, err)
	var accepted models.RepostExecution
	require.NoError(t, db.NewSelect().Model(&accepted).Where("policy_id = ?", input.ID).Scan(ctx))
	require.True(t, published.Add(10*time.Minute).Equal(accepted.EligibleAfter))
	require.NoError(t, service.evaluate(ctx, accepted.ID))
	require.NoError(t, service.execute(ctx, accepted.ID))
	require.NoError(t, service.execute(ctx, accepted.ID))
	require.Len(t, adapter.requests, 1, "the admitted any-threshold snapshot should still run once")
	require.NoError(t, db.NewSelect().Model(&accepted).WherePK().Scan(ctx))
	require.Equal(t, 2, accepted.CurrentStage)
	require.True(t, published.Add(45*time.Minute).Equal(accepted.EligibleAfter))
}

func TestRepostRequiresNativeSourceAtSaveAndDelivery(t *testing.T) {
	ctx := t.Context()
	db, service, adapter, execution := preparedRepostExecution(t, []Stage{{}}, time.Now().UTC(), 3600)
	platformtest.Add(&service.Adapters, "bluesky", adapter)
	require.NoError(t, insertModels(ctx, db, &models.SocialAccount{
		ID: "other", WorkspaceID: "workspace-1", Slug: "other", Platform: "bluesky",
		AccountID: "other-provider", AccountUsername: "other", AccessTokenEnc: []byte("token"), IsActive: true,
	}))
	crossNetwork := PolicyInput{
		Name: "Different networks", Enabled: true, Rule: DefaultRule(),
		SourceAccountIDs: []string{"other"}, TargetAccountIDs: []string{"target"},
	}
	_, err := service.ReplacePolicies(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"}, []PolicyInput{crossNetwork}, "")
	require.ErrorIs(t, err, ErrInvalidInput)
	require.NoError(t, service.evaluate(ctx, execution.ID))
	// The only local X source now publishes through an external connection.
	_, err = db.ExecContext(ctx, `UPDATE social_accounts SET publishing_connection_id = 'external',
		publishing_backend = 'zernio', backend_account_id = 'connected', access_token_encrypted = '' WHERE id = 'source'`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "UPDATE social_accounts SET workspace_id = 'workspace-2' WHERE id = 'target'")
	require.NoError(t, err)
	require.NoError(t, insertModels(ctx, db,
		&models.Workspace{ID: "workspace-2", OrganizationID: "organization-1", Name: "Other"},
		&models.RepostAccountGrant{ID: "grant", SourceWorkspaceID: "workspace-1", TargetWorkspaceID: "workspace-2", TargetAccountID: "target", CreatedByID: "user-1"}))
	t.Run("all compatible sources excludes external connections", func(t *testing.T) {
		input := PolicyInput{Name: "Wildcard", Enabled: true, Rule: DefaultRule(), TargetAccountIDs: []string{"target"}}
		_, err := service.ReplacePolicies(ctx, "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"}, []PolicyInput{input}, "")
		require.ErrorIs(t, err, ErrInvalidInput)
	})
	t.Run("accepted execution rechecks the source", func(t *testing.T) {
		require.NoError(t, service.execute(ctx, execution.ID))
		require.Empty(t, adapter.requests)
		require.NoError(t, db.NewSelect().Model(&execution).WherePK().Scan(ctx))
		require.Equal(t, StatusSkipped, execution.Status)
	})
}

func TestAllThresholdsRequireEveryConfiguredMetric(t *testing.T) {
	rule := Rule{ThresholdMode: ThresholdAll, MinLikes: 2, MinViews: 100}
	metrics := platform.AnalyticsValues{platform.MetricLikes: 2}
	require.False(t, thresholdsSatisfied(rule, metrics))
	metrics[platform.MetricViews] = 99
	require.False(t, thresholdsSatisfied(rule, metrics))
	metrics[platform.MetricViews] = 100
	require.True(t, thresholdsSatisfied(rule, metrics))
}

func TestMultiStageRepostPersistsUnrepostBeforeNextWrite(t *testing.T) {
	db, service, adapter, execution := preparedRepostExecution(t, []Stage{
		{DelaySeconds: 0},
		{DelaySeconds: 3600, UnrepostPrevious: true},
	}, time.Now().UTC().Add(-2*time.Hour), 86400)
	adapter.db = db
	adapter.executionID = execution.ID
	adapter.secondWriteChecks = func(current models.RepostExecution, history []StageHistoryEntry) {
		require.Empty(t, current.ExternalID)
		require.Len(t, history, 1)
		require.False(t, history[0].UnrepostedAt.IsZero())
	}

	require.NoError(t, service.evaluate(t.Context(), execution.ID))
	require.NoError(t, service.execute(t.Context(), execution.ID))
	require.NoError(t, service.evaluate(t.Context(), execution.ID))
	require.NoError(t, service.execute(t.Context(), execution.ID))

	require.NoError(t, db.NewSelect().Model(&execution).Where("id = ?", execution.ID).Scan(t.Context()))
	require.Equal(t, StatusSucceeded, execution.Status)
	require.Equal(t, 2, execution.CurrentStage)
	require.Equal(t, "repost-2", execution.ExternalID)
	require.Len(t, adapter.requests, 2)
	require.Len(t, adapter.unrepostRequests, 1)
	require.Equal(t, "repost-1", adapter.unrepostRequests[0].RepostExternalID)

	var history []StageHistoryEntry
	require.NoError(t, json.Unmarshal([]byte(execution.StageHistoryJSON), &history))
	require.Len(t, history, 2)
	require.False(t, history[0].UnrepostedAt.IsZero())
	require.True(t, history[1].UnrepostedAt.IsZero())
}

func TestUnrepostFailureClassificationAndDeadline(t *testing.T) {
	t.Run("transient failure is durably rescheduled", func(t *testing.T) {
		db, service, adapter, execution := preparedAtSecondStage(t)
		adapter.unrepostErr = &platform.HTTPError{StatusCode: 503}

		err := service.execute(t.Context(), execution.ID)
		retryAfter, continuation := IsExecutionContinuation(err)
		require.True(t, continuation)
		require.Positive(t, retryAfter)
		require.NoError(t, db.NewSelect().Model(&execution).Where("id = ?", execution.ID).Scan(t.Context()))
		require.Equal(t, StatusReady, execution.Status)
		require.Equal(t, 1, execution.UnrepostAttempts)
		require.True(t, execution.NextCheckAt.After(time.Now().UTC()))
		require.True(t, execution.NextCheckAt.Before(execution.DeadlineAt) || execution.NextCheckAt.Equal(execution.DeadlineAt))
		require.Len(t, adapter.requests, 1)
	})

	t.Run("permanent failure ends the cycle", func(t *testing.T) {
		db, service, adapter, execution := preparedAtSecondStage(t)
		adapter.unrepostErr = &platform.HTTPError{StatusCode: 400, Code: "InvalidRequest"}

		require.NoError(t, service.execute(t.Context(), execution.ID))
		require.NoError(t, db.NewSelect().Model(&execution).Where("id = ?", execution.ID).Scan(t.Context()))
		require.Equal(t, StatusFailed, execution.Status)
		require.Equal(t, "provider_unrepost_failed", execution.ErrorCode)
		require.Len(t, adapter.requests, 1)
	})

	t.Run("transient failure at deadline ends the cycle", func(t *testing.T) {
		db, service, adapter, execution := preparedAtSecondStage(t)
		adapter.unrepostErr = &platform.HTTPError{StatusCode: 503, RetryAfter: time.Hour}
		_, err := db.NewUpdate().Model((*models.RepostExecution)(nil)).
			Set("deadline_at = ?", time.Now().UTC().Add(time.Second)).
			Where("id = ?", execution.ID).Exec(t.Context())
		require.NoError(t, err)

		require.NoError(t, service.execute(t.Context(), execution.ID))
		require.NoError(t, db.NewSelect().Model(&execution).Where("id = ?", execution.ID).Scan(t.Context()))
		require.Equal(t, StatusFailed, execution.Status)
		require.Equal(t, "provider_unrepost_deadline", execution.ErrorCode)
	})
}

func preparedAtSecondStage(t *testing.T) (*bun.DB, *Service, *testRepostAdapter, models.RepostExecution) {
	t.Helper()
	db, service, adapter, execution := preparedRepostExecution(t, []Stage{
		{DelaySeconds: 0},
		{DelaySeconds: 3600, UnrepostPrevious: true},
	}, time.Now().UTC().Add(-2*time.Hour), 86400)
	require.NoError(t, service.evaluate(t.Context(), execution.ID))
	require.NoError(t, service.execute(t.Context(), execution.ID))
	require.NoError(t, service.evaluate(t.Context(), execution.ID))
	require.NoError(t, db.NewSelect().Model(&execution).Where("id = ?", execution.ID).Scan(t.Context()))
	require.Equal(t, StatusReady, execution.Status)
	return db, service, adapter, execution
}

func preparedRepostExecution(t *testing.T, stages []Stage, publishedAt time.Time, windowSeconds int) (*bun.DB, *Service, *testRepostAdapter, models.RepostExecution) {
	t.Helper()
	rule := Rule{EvaluationWindowSeconds: windowSeconds, ThresholdMode: ThresholdAll, PlateauChecks: 2, Stages: stages}
	if len(stages) > 0 {
		rule.DelaySeconds = stages[0].DelaySeconds
	}
	return preparedRepostExecutionWithRule(t, rule, publishedAt)
}

func preparedRepostExecutionWithRule(t *testing.T, rule Rule, publishedAt time.Time) (*bun.DB, *Service, *testRepostAdapter, models.RepostExecution) {
	t.Helper()
	db := repostTestDB(t)
	workspace := models.Workspace{ID: "workspace-1", OrganizationID: "organization-1", Name: "Launch"}
	user := models.User{ID: "user-1", Email: "user@example.com"}
	source := models.SocialAccount{ID: "source", WorkspaceID: workspace.ID, Slug: "source", Platform: "x", AccountID: "source-provider", AccountUsername: "source", AccessTokenEnc: []byte("token"), IsActive: true}
	target := models.SocialAccount{ID: "target", WorkspaceID: workspace.ID, Slug: "target", Platform: "x", AccountID: "target-provider", AccountUsername: "target", AccessTokenEnc: []byte("token"), IsActive: true}
	require.NoError(t, insertModels(t.Context(), db, &workspace, &user, &models.WorkspaceMember{WorkspaceID: workspace.ID, UserID: user.ID, Role: models.WorkspaceRoleAdmin}, &source, &target))

	overrideJSON, err := EncodeOverride(Override{
		Mode: ModeCustom, TargetAccountIDs: []string{target.ID},
		Rule: rule,
	})
	require.NoError(t, err)
	publication := models.Publication{
		ID: "publication-1", WorkspaceID: workspace.ID, CreatedByID: user.ID, Title: "Launch", Intent: models.PublishingIntentPost,
		ContentProfile: models.ContentProfileShortText, SourceText: "Launch", SourceContent: "Launch", Status: models.PublicationStatusPublished,
		RepostOverride: overrideJSON, ActualRunAt: publishedAt, CreatedAt: publishedAt, UpdatedAt: publishedAt,
	}
	rendition := models.Rendition{
		ID: "rendition-1", PublicationID: publication.ID, SocialAccountID: source.ID, Platform: "x", Profile: models.ContentProfileShortText,
		Status: models.RenditionStatusPublished, ExternalID: "post-1", ExternalURL: "https://x.com/source/status/post-1", CreatedAt: publishedAt, UpdatedAt: publishedAt,
	}
	state := models.AnalyticsSyncState{
		ID: "rendition:" + rendition.ID, WorkspaceID: workspace.ID, SubjectType: "rendition", SubjectID: rendition.ID,
		SocialAccountID: source.ID, Platform: "x", Status: string(platform.AnalyticsStatusOK), MetricsJSON: `{}`,
		LastSuccessAt: time.Now().UTC(), CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}
	require.NoError(t, insertModels(t.Context(), db, &publication, &rendition, &state))

	adapter := &testRepostAdapter{}
	service := NewService(db, testTokenSource{})
	platformtest.Add(&service.Adapters, "x", adapter)
	require.NoError(t, service.ScheduleForRendition(t.Context(), rendition.ID))

	var execution models.RepostExecution
	require.NoError(t, db.NewSelect().Model(&execution).Where("rendition_id = ?", rendition.ID).Scan(t.Context()))
	return db, service, adapter, execution
}

func repostTestDB(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.NewNoFK(t)
	require.NoError(t, insertModels(t.Context(), db, &models.Organization{ID: "organization-1", Name: "Reposts", CreatedByID: "user-1", CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}))
	return db
}

func insertModels(ctx context.Context, db *bun.DB, values ...any) error {
	for _, value := range values {
		if _, err := db.NewInsert().Model(value).Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}

type freshnessEvaluator struct {
	calls  int
	choice string
}

func (e *freshnessEvaluator) Evaluate(_ context.Context, request ai.EvaluationRequest) (ai.EvaluationResult, error) {
	e.calls++
	confidence, negative := .95, .01
	return ai.EvaluationResult{Model: request.Model, Answers: map[string]ai.Answer{
		"freshness":                {Kind: ai.QuestionChoice, Choice: e.choice, Confidence: &confidence},
		"contains_expiry_language": {Kind: ai.QuestionNoul, Probability: &negative},
		"event_dependent":          {Kind: ai.QuestionNoul, Probability: &negative},
	}}, nil
}

func TestFreshnessBeforeUnrepost(t *testing.T) {
	for _, tc := range []struct{ name, choice, code string }{
		{"expired", "time_sensitive", "freshness_time_sensitive"},
		{"uncertain", "uncertain", "freshness_uncertain"},
		{"unavailable", "", "freshness_unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			rule := DefaultRule()
			rule.CheckFreshness = true
			rule.DelaySeconds = 0
			rule.Stages = []Stage{{}, {DelaySeconds: 900, UnrepostPrevious: true}, {DelaySeconds: 1800, UnrepostPrevious: true}}
			db, svc, adapter, execution := preparedRepostExecutionWithRule(t, rule, time.Now().UTC().Add(-time.Hour))
			evaluator := &freshnessEvaluator{choice: "evergreen"}
			svc.SetFreshness(contentfreshness.NewService(db, evaluator, "test"))
			require.NoError(t, svc.ScheduleForRendition(ctx, execution.RenditionID))
			count, err := db.NewSelect().Model((*models.RepostExecution)(nil)).Count(ctx)
			require.NoError(t, err)
			require.Equal(t, int64(1), count)
			for range 2 {
				require.NoError(t, svc.evaluate(ctx, execution.ID))
				require.NoError(t, svc.execute(ctx, execution.ID))
			}
			require.Len(t, adapter.requests, 2)
			require.Len(t, adapter.unrepostRequests, 1)
			require.Equal(t, 1, evaluator.calls)
			_, err = db.NewUpdate().Table("content_freshness_assessments").Set("evaluated_at = ?", time.Now().Add(-48*time.Hour)).Where("rendition_id = ?", execution.RenditionID).Exec(ctx)
			require.NoError(t, err)
			evaluator.choice = tc.choice
			if tc.choice == "" {
				svc.SetFreshness(contentfreshness.NewService(db, nil, ""))
			}
			require.NoError(t, svc.evaluate(ctx, execution.ID))
			require.NoError(t, svc.execute(ctx, execution.ID))
			require.NoError(t, svc.execute(ctx, execution.ID))
			require.Len(t, adapter.requests, 2)
			require.Len(t, adapter.unrepostRequests, 1)
			runs, err := svc.executionHistory(ctx, execution.WorkspaceID)
			require.NoError(t, err)
			require.Len(t, runs, 1)
			require.True(t, runs[0].Rule.CheckFreshness)
			require.Equal(t, StatusSkipped, runs[0].Status)
			require.Equal(t, tc.code, runs[0].ErrorCode)
			require.NotEmpty(t, runs[0].Error)
			require.Len(t, runs[0].History, 2)
			require.True(t, runs[0].History[1].UnrepostedAt.IsZero())
		})
	}
}

func TestRepostThresholdPrefersMeasuredReposts(t *testing.T) {
	rule := Rule{MinReposts: 2}
	require.False(t, thresholdsSatisfied(rule, platform.AnalyticsValues{platform.MetricReposts: 0, platform.MetricShares: 4}))
	require.True(t, thresholdsSatisfied(rule, platform.AnalyticsValues{platform.MetricShares: 2}))
}
