package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/ownerissues"
	"github.com/stretchr/testify/require"
)

type testOwnerAI struct{ input string }

func (a *testOwnerAI) Evaluate(_ context.Context, r ai.EvaluationRequest) (ai.EvaluationResult, error) {
	a.input = string(r.State)
	return ai.EvaluationResult{Answers: map[string]ai.Answer{"priority": {Kind: ai.QuestionChoice, Choice: "high"}, "reason": {Kind: ai.QuestionChoice, Choice: "blocked"}}}, nil
}

func TestOwnerConsole(t *testing.T) {
	s := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	ctx := t.Context()
	h := &OwnerHandler{db: s.db, ownerID: "user-1", edition: "cloud", auth: browserSessionTestAuthenticator()}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("test", "1"))
	h.registerCustomers(api)
	h.registerTriage(api)
	s.echo = e
	const prefix = "/api/v1/admin/owner"
	get := func(path string) string {
		r := s.get(t, prefix+path, "web-token")
		require.Equal(t, http.StatusOK, r.Code, r.Body.String())
		return r.Body.String()
	}
	for _, cfg := range [][2]string{{"cloud", ""}, {"cloud", "user-2"}, {"self-hosted", "user-1"}} {
		h.edition, h.ownerID = cfg[0], cfg[1]
		require.Equal(t, 403, s.get(t, prefix+"/overview", "web-token").Code)
	}
	h.edition, h.ownerID = "cloud", "user-1"
	exec := func(q string) { t.Helper(); _, err := s.db.ExecContext(ctx, q); require.NoError(t, err) }
	exec("UPDATE users SET is_admin=false WHERE id='user-1'")
	require.Equal(t, 403, s.get(t, prefix+"/customers", "web-token").Code)
	exec("UPDATE users SET is_admin=true WHERE id='user-1'")
	overview := func() OwnerOverviewOutput {
		var o OwnerOverviewOutput
		require.NoError(t, json.Unmarshal([]byte(get("/overview")), &o.Body))
		return o
	}
	require.NotNil(t, overview().Body.Signals, "empty incident list must serialize as an array")
	require.Len(t, overview().Body.Activity, 14)
	require.NotNil(t, overview().Body.Attention, "empty task list must serialize as an array")
	require.Equal(t, 1, overview().Body.Active)
	require.Contains(t, get("/customers?search=Team"), "user-2")
	require.Contains(t, get("/customers/user-2"), `"published":1`)
	require.Contains(t, get("/customers/user-2"), `"failed":1`)
	act := func(uid, action, org string, code int) {
		t.Helper()
		r := s.post(t, prefix+"/customers/"+uid+"/actions", map[string]string{"action": action, "organization_id": org, "reason": "requested support", "plan": "team"}, "web-token")
		require.Equal(t, code, r.Code, r.Body.String())
	}
	act("user-3", "mark_test", "", 204)
	require.Equal(t, 1, overview().Body.Active, "an invited test member must not hide a real team")
	act("user-2", "mark_test", "", 204)
	require.Zero(t, overview().Body.Active)
	require.NotNil(t, overview().Body.Billing, "test-only billing history must serialize as an array")
	require.NotContains(t, get("/customers?filter=active"), "user-2")
	require.Contains(t, get("/customers?filter=test"), "user-2")
	exec("UPDATE billing_subscriptions SET status='trialing',current_period_end=now()+interval '1 day'")
	require.Zero(t, overview().Body.Trials)
	act("user-2", "mark_real", "", 204)
	require.Equal(t, 1, overview().Body.Trials)
	require.Empty(t, overview().Body.Attention, "a published post already activated this trial")
	exec("UPDATE renditions SET status='failed',updated_at=now()")
	require.Equal(t, "blocked", overview().Body.Attention[0].Reason)
	exec("UPDATE billing_subscriptions SET cancel_at_period_end=true")
	require.Empty(t, overview().Body.Attention)
	require.Equal(t, 1, overview().Body.Canceling)
	require.Zero(t, overview().Body.Trials)
	exec("UPDATE billing_subscriptions SET status='canceled',cancel_at_period_end=false")
	require.Equal(t, 1, overview().Body.Canceled)
	require.Zero(t, overview().Body.MonthlyUSD)
	exec("INSERT INTO founder_conversations(user_id,channel_id,founder_id,follow_up_at) VALUES('user-2','1','2',now()-interval '1 hour')")
	require.Equal(t, "reminder", overview().Body.Attention[0].Reason)
	exec("INSERT INTO founder_messages(user_id,body,created_at) VALUES('user-2','Help',now()-interval '5 hours')")
	o := overview()
	require.Len(t, o.Body.Attention, 1)
	require.Equal(t, "high", o.Body.Attention[0].Priority)
	require.Equal(t, "reply", o.Body.Attention[0].Reason)
	act("user-3", "grant", "organization-1", 409)
	act("user-2", "grant", "organization-1", 204)
	svc := entitlements.NewSubscriptionService(s.db, nil)
	check := func(want bool) {
		d, err := svc.Check(ctx, entitlements.Request{WorkspaceID: "workspace-1", Limit: entitlements.LimitSocialAccounts, Amount: 1})
		require.NoError(t, err)
		require.Equal(t, want, d.Allowed)
		ok, err := entitlements.WorkspaceHasPlan(ctx, s.db, "workspace-1")
		require.NoError(t, err)
		require.Equal(t, want, ok)
	}
	check(true)
	require.Equal(t, 1, overview().Body.Canceled)
	exec("UPDATE owner_access_grants SET expires_at=now()-interval '1 second'")
	check(false)
	act("user-2", "clear_grant", "organization-1", 204)
	act("user-2", "revoke_sessions", "", 204)
	require.Contains(t, get("/audit"), "requested support")
	exec("INSERT INTO owner_issues(id,title,source,dedupe_key,summary,impact) VALUES ('issue','private title','feedback','a','private message',3)")
	model := new(testOwnerAI)
	h.evaluator = model
	h.model = "mock"
	r := s.post(t, prefix+"/issues/issue/suggest", map[string]any{}, "web-token")
	require.Equal(t, 200, r.Code, r.Body.String())
	require.Contains(t, r.Body.String(), "blocked")
	require.NotContains(t, model.input, "private")
	require.Empty(t, overview().Body.Signals, "AI suggestion must not change priority")
	require.Equal(t, 429, s.post(t, prefix+"/issues/issue/suggest", map[string]any{}, "web-token").Code)
}

func TestOwnerDailyActivity(t *testing.T) {
	s := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	h := &OwnerHandler{db: s.db, ownerID: "user-1"}
	ctx := t.Context()
	today := time.Now().UTC().Truncate(24 * time.Hour)
	start := today.AddDate(0, 0, -13)
	exec := func(q string, args ...any) {
		t.Helper()
		_, err := s.db.ExecContext(ctx, q, args...)
		require.NoError(t, err)
	}
	exec("UPDATE users SET created_at=?", start)
	exec("INSERT INTO users (id,email,is_admin,created_at) VALUES ('admin-2','second-admin@example.org',true,?),('older','older@example.org',false,?)", today, start.Add(-time.Second))
	exec("INSERT INTO owner_test_accounts(user_id) VALUES ('user-3')")
	exec("UPDATE publications SET actual_run_at=?, scheduled_at=?, updated_at=?", today.Add(-time.Second), start, today)
	exec(`INSERT INTO renditions (id,publication_id,social_account_id,target_key,platform,profile,status)
		VALUES ('another-target','publication-1','social-account-1','other','x','short_text','published')`)
	exec(`INSERT INTO founder_conversations (user_id,channel_id,founder_id)
		SELECT id,'','' FROM users WHERE id IN ('user-1','user-2','user-3')`)
	exec(`INSERT INTO founder_messages (user_id,from_founder,body,created_at)
		VALUES ('user-1',false,'operator',?),('user-2',false,'question',?),('user-2',false,'detail',?),
		       ('user-2',true,'answer',?),('user-3',false,'test',?),('user-2',false,'old',?)`,
		today, today, today, today, today, start.Add(-time.Second))
	read := func() []OwnerDailyActivity {
		t.Helper()
		o, err := h.overview(ctx, &struct{}{})
		require.NoError(t, err)
		return o.Body.Activity
	}
	want := make([]OwnerDailyActivity, 14)
	for i := range want {
		want[i].Date = start.AddDate(0, 0, i).Format(time.DateOnly)
	}
	want[0].Signups = 1
	want[12].Published = 1
	want[13].Messages = 2
	require.Equal(t, want, read(), "one post with two destinations, no failed post or founder replies")
	exec("INSERT INTO owner_test_accounts(user_id) VALUES ('user-2')")
	want[0].Signups, want[12].Published, want[13].Messages = 0, 0, 0
	require.Equal(t, want, read(), "test owner hides their own activity and keeps the dates")
	exec("DELETE FROM owner_test_accounts WHERE user_id='user-2'")
	exec("UPDATE organization_members SET user_id='user-1' WHERE role='owner'")
	want[0].Signups, want[13].Messages = 1, 2
	require.Equal(t, want, read(), "operator-owned activity stays out after ownership transfer")
}

func TestOwnerGitHubPage(t *testing.T) {
	s := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	h := &OwnerHandler{db: s.db}
	ctx := t.Context()
	page, err := h.storeGitHubPage(ctx, strings.NewReader(`[
 {"number":10,"title":"Fix blocked sign in","pull_request":{}},
 {"number":11,"title":"Cannot sign in","labels":[{"name":"enhancement"},{"name":"regression"}],"updated_at":"2026-03-19T13:00:00Z"},
 {"number":12,"title":"Unexpected access","labels":[{"name":"security"}],"updated_at":"2026-03-19T14:00:00Z"}
 ]`), true)
	require.NoError(t, err)
	require.Equal(t, 2, page.Body.Imported)
	require.True(t, page.Body.More)
	list := func() []ownerissues.OwnerIssue {
		rows, _, err := ownerissues.List(ctx, s.db, ownerissues.Filter{Source: "github", State: "active"})
		require.NoError(t, err)
		return rows
	}
	rows := list()
	require.Len(t, rows, 2)
	require.Equal(t, "urgent", rows[0].Priority)
	require.Equal(t, "high", rows[1].Priority)
	require.Equal(t, "https://github.com/getopenpost/openpost/issues/11", rows[1].ExternalURL)
	require.NoError(t, ownerissues.Triage(ctx, s.db, rows[0].ID, "user-1", ownerissues.OwnerIssueChange{Priority: "low"}))
	_, err = h.storeGitHubPage(ctx, strings.NewReader(`[
 {"number":11,"title":"Cannot sign in","state":"closed","updated_at":"2026-03-20T13:00:00Z"},
 {"number":12,"title":"Access update","updated_at":"2026-03-20T14:00:00Z"}
 ]`), false)
	require.NoError(t, err)
	rows = list()
	require.Len(t, rows, 1)
	require.Equal(t, "low", rows[0].Priority)
	require.Equal(t, "Access update", rows[0].Title)
}

func TestOwnerPostHog(t *testing.T) {
	s := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	s.echo = echo.New()
	api := humaecho.NewV4WithGroup(s.echo, s.echo.Group("/api/v1"), huma.DefaultConfig("test", "1"))
	const key = "12345678901234567890123456789012"
	RegisterOwnerPostHog(api, s.db, "cloud", key)
	body := map[string]any{"region": "eu", "project": 1, "id": "issue", "title": "Crash", "impact": 4, "seen": time.Now().UTC()}
	const path = "/api/v1/integrations/posthog/issue"
	require.Equal(t, 403, s.post(t, path, body, "invalid").Code)
	for range 2 {
		r := s.post(t, path, body, key)
		require.Equal(t, 204, r.Code, r.Body.String())
	}
	var count int
	require.NoError(t, s.db.NewRaw("SELECT count(*) FROM owner_issues WHERE priority='high'").Scan(t.Context(), &count))
	require.Equal(t, 1, count)

	delete(body, "id")
	delete(body, "impact")
	body["fingerprint"] = "same error/42"
	body["signal"] = "spiking"
	for range 2 {
		r := s.post(t, path, body, key)
		require.Equal(t, 204, r.Code, r.Body.String())
	}
	require.NoError(t, s.db.NewRaw("SELECT count(*) FROM owner_issues WHERE priority='high' AND external_url='https://eu.posthog.com/project/1/error_tracking/fingerprint/same%20error%2F42'").Scan(t.Context(), &count))
	require.Equal(t, 1, count)
}
