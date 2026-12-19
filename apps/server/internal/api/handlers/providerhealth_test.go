package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerops"
	"github.com/stretchr/testify/require"
)

func providerHealthServer(t *testing.T, edition string) *instanceAdminTestServer {
	t.Helper()
	auth := workspaceTestAuthenticator{
		"operator":        {UserID: "user-1", SessionID: "browser-session"},
		"workspace-admin": {UserID: "user-2", SessionID: "target-session"},
		"scoped":          {UserID: "user-1", SessionID: "browser-session", WorkspaceID: "workspace-1"},
		"cli":             {UserID: "user-1", TokenID: "cli-token"},
	}
	s := newInstanceAdminTestServer(t, true, auth)
	api := humaecho.NewV4WithGroup(s.echo, s.echo.Group("/api/v1"), huma.DefaultConfig("Health", "1.0.0"))
	RegisterProviderHealth(api, s.db, auth, edition)
	return s
}

const healthPath = "/api/v1/admin/provider-health"

func TestProviderHealthAccess(t *testing.T) {
	t.Parallel()
	s := providerHealthServer(t, "cloud")
	for _, token := range []string{"workspace-admin", "scoped", "cli"} {
		res := s.get(t, healthPath, token)
		require.Equal(t, http.StatusForbidden, res.Code, token)
	}
	require.Equal(t, http.StatusUnauthorized, s.get(t, healthPath, "invalid").Code)
	require.Equal(t, http.StatusUnprocessableEntity, s.get(t, healthPath+"?hours=999", "operator").Code)
	selfHosted := providerHealthServer(t, "self-hosted")
	require.Equal(t, http.StatusForbidden, selfHosted.get(t, healthPath, "operator").Code)
}

func TestProviderHealthReport(t *testing.T) {
	t.Parallel()
	s := providerHealthServer(t, "cloud")
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Second)
	ago := now.Add(-2 * time.Hour)
	insert := func(model any) {
		t.Helper()
		_, err := s.db.NewInsert().Model(model).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := s.db.ExecContext(ctx, `UPDATE social_accounts SET preflight_failure='authentication';
 UPDATE publications SET creation_source='cli' WHERE id='publication-2';
 UPDATE renditions SET target_key='target', error_retryable=true WHERE id='rendition-2'`)
	require.NoError(t, err)
	event := func(id, kind, post, metadata string, at time.Time) {
		t.Helper()
		status := "failed"
		if kind == "published" {
			status = "succeeded"
		}
		insert(&models.PublicationLifecycleEvent{
			ID: id, WorkspaceID: "workspace-1", PublicationID: "publication-" + post,
			RenditionID: "rendition-" + post, Type: kind, Status: status,
			Message: "private provider response", MetadataJSON: metadata, CreatedAt: at,
		})
	}
	event("success", "published", "1", `{"external_id":"secret"}`, ago)
	event("segment", "published", "2", `{"segment_id":"secret"}`, now)
	event("first", "failed", "2", `{"error_code":"x:credits_depleted","http_status":429}`, ago)
	event("retry", "failed", "2", `{"error_code":"x:credits_depleted","http_status":429}`, now)
	event("throttle", "failed", "2", `{"error_code":"slow_down","error_kind":"rate_limited"}`, ago)
	event("old", "failed", "1", `{"error_code":"expired"}`, now.Add(-25*time.Hour))
	event("comment", "moderation_action_failed", "1", `{"platform":"private provider response","error_code":"private provider response"}`, now)
	event("cover", "video_cover_failed", "1", `{}`, ago)
	event("ambiguous", "failed", "1", `{"error_code":"ambiguous_provider_write"}`, ago)
	insert(&models.ProviderUsageEvent{
		ID: "usage", WorkspaceID: "workspace-1", Provider: "x",
		Operation: "post_read", OperationKey: "secret", Units: 3,
		UnitCostMicrousd: 20, CostMicrousd: 60, OccurredAt: ago,
	})
	insert(&models.Job{
		ID: "due", ScopeID: "publication-2", Type: "publish_publication",
		RunAt: ago, Status: "pending", Payload: `{"publication_id":"publication-2","authorization_batch_id":"batch"}`,
	})
	insert(&models.Job{
		ID: "future", ScopeID: "publication-1", Type: "publish_publication",
		RunAt: now.Add(time.Hour), Status: "pending",
	})
	insert(&models.Job{
		ID: "running", ScopeID: "publication-2", Type: "publish_publication",
		RunAt: ago, Status: "processing", LockedAt: ago,
	})
	auth := models.PublicationAuthorization{
		ID: "auth", WorkspaceID: "workspace-1", JobID: "due",
		BatchID: "batch", PublicationID: "publication-2", RenditionID: "rendition-2",
		Action: "publish", ActorOrigin: "worker", ActorUserID: "user-1",
		PublicationRevision: 1, SocialAccountID: "social-account-1", TargetKey: "target",
		ScheduledAt: ago, ContentHash: "sha256:test", SettingsHash: "sha256:test",
		MediaHash: "sha256:test", PolicyMode: "retry", ConfirmedAt: ago,
	}
	insert(&auth)
	insert(&models.ProviderWriteAttempt{
		ID: "attempt", OperationID: "operation", AttemptNumber: 1,
		AuthorizationID: "auth", WorkspaceID: "workspace-1", PublicationID: "publication-2",
		RenditionID: "rendition-2", SocialAccountID: "social-account-1", TargetKey: "target",
		Provider: "x", Operation: "publish", PayloadFingerprint: "sha256:test",
		Status: "ambiguous", SubmissionState: "unknown", RetrySafety: "never",
	})
	insert(&models.ProviderDelivery{
		ID: "delivery", WorkspaceID: "workspace-1", PublicationID: "publication-2",
		RenditionID: "rendition-2", SocialAccountID: "social-account-1", TargetKey: "target",
		Provider: "x", State: "manual_resolution", CurrentAttemptID: "attempt",
		CurrentAttemptNumber: 1, CurrentAttemptCreatedAt: ago,
	})
	read := func(query string) providerops.ProviderHealthReport {
		t.Helper()
		res := s.get(t, healthPath+query, "operator")
		require.Equal(t, 200, res.Code, res.Body.String())
		require.Contains(t, res.Header().Get("Cache-Control"), "no-store")
		for _, hidden := range []string{"secret", "private provider response", "encrypted", "expired", "workspace-1"} {
			require.NotContains(t, res.Body.String(), hidden)
		}
		var report providerops.ProviderHealthReport
		require.NoError(t, json.Unmarshal(res.Body.Bytes(), &report))
		require.NotEmpty(t, report.Networks)
		return report
	}
	report := read("")
	require.Len(t, report.Networks, 1)
	network := report.Networks[0]
	require.Equal(t, "x", network.Provider)
	require.Equal(t, 1, network.Failed)
	require.Equal(t, 1, network.FollowUp)
	require.Equal(t, 1, network.Reconnect)
	require.Equal(t, 1, network.Overdue)
	require.Equal(t, 1, network.Uncertain)
	require.Equal(t, &ago, network.LastSuccess)
	require.Len(t, network.Incidents, 5)
	limits := map[string]string{}
	for _, incident := range network.Incidents {
		require.Equal(t, 1, incident.Posts)
		if incident.Kind == "failed" {
			require.Equal(t, "cli", incident.Source)
			limits[incident.Code] = incident.Limit
		}
		if incident.Kind == "follow_up" {
			require.Equal(t, "unknown", incident.Source)
			require.Equal(t, "unknown", incident.Code)
		}
	}
	require.Equal(t, map[string]string{"x:credits_depleted": "credits", "slow_down": "throttle"}, limits)
	require.Equal(t, &providerops.ProviderHealthUsage{Units: 3, CostMicrousd: 60}, report.XUsage)
	require.Equal(t, []providerops.ProviderHealthLane{{Lane: "publish", Waiting: 1, Processing: 1, Stale: 1, OldestDue: &ago}}, report.Lanes)
	short := read("?hours=1")
	require.Nil(t, short.XUsage)
	require.Nil(t, short.Networks[0].LastSuccess)
	require.Equal(t, 1, short.Networks[0].Overdue)
	require.Len(t, short.Networks[0].Incidents, 4)
	// A batch retry only delivers the destinations that can still publish.
	insert(&models.SocialAccount{
		ID: "channel", WorkspaceID: "workspace-1", Slug: "channel", Platform: "youtube",
		AccountID: "channel", AccessTokenEnc: []byte("encrypted"), IsActive: true,
	})
	insert(&models.Rendition{
		ID: "video", PublicationID: "publication-2", SocialAccountID: "channel",
		TargetKey: "channel", Platform: "youtube", Profile: "video", Status: models.RenditionStatusFailed,
	})
	video := auth
	video.ID, video.RenditionID = "video-auth", "video"
	video.SocialAccountID, video.TargetKey = "channel", "channel"
	insert(&video)
	event("daily", "failed", "1", `{"platform":"youtube","error_code":"uploadLimitExceeded","error_kind":"rate_limited"}`, ago)
	event("project", "failed", "2", `{"platform":"youtube","error_code":"youtube:daily_upload_quota_exceeded","error_kind":"rate_limited"}`, now)
	event("unknown", "failed", "1", `{"platform":"youtube"}`, now)
	event("limited", "failed", "2", `{"platform":"youtube","http_status":429}`, ago)
	event("comment-retry", "moderation_action_failed", "1", `{"error_code":"credits_depleted","http_status":429}`, now)
	multi := read("")
	require.Len(t, multi.Networks, 2)
	require.Equal(t, 1, multi.Networks[0].Overdue)
	require.Equal(t, 1, multi.Networks[0].FollowUp)
	require.Equal(t, 1, multi.Networks[0].Failed)
	require.Contains(t, multi.Networks[0].Incidents, providerops.ProviderHealthIncident{
		Kind: "follow_up", Code: "credits_depleted", Limit: "credits", Posts: 1,
		Latest: now, PublicationID: "publication-1", Source: "unknown",
	})
	youtube := multi.Networks[1]
	require.Equal(t, "youtube", youtube.Provider)
	require.Zero(t, youtube.Overdue)
	require.Equal(t, 2, youtube.Failed)
	categories := make([]string, 0, len(youtube.Incidents))
	for _, incident := range youtube.Incidents {
		require.Equal(t, 1, incident.Posts)
		categories = append(categories, incident.Limit)
	}
	require.ElementsMatch(t, []string{"daily", "project", "none", "throttle"}, categories)

	_, err = s.db.ExecContext(ctx, `UPDATE renditions SET error_retryable=true WHERE id='video';
 UPDATE jobs SET run_at=now()+interval '1 hour' WHERE id='due'`)
	require.NoError(t, err)
	backoff := read("")
	require.Zero(t, backoff.Networks[0].Overdue)
	require.Zero(t, backoff.Networks[1].Overdue)
}
