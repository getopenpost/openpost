package workflows

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type actionFunc func(context.Context, EffectRequest) (EffectResult, error)

func (f actionFunc) Execute(ctx context.Context, input EffectRequest) (EffectResult, error) {
	return f(ctx, input)
}

type responseTransport func(*http.Request) (*http.Response, error)

func (f responseTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func workflowTestService(t testing.TB, actions Actions) (*Service, workspaceaccess.ActorFacts) {
	t.Helper()
	db := testdb.New(t)
	now := time.Now().UTC()
	for _, row := range []any{
		&models.User{ID: "user", Email: "workflow@example.com", PasswordHash: "hash", CreatedAt: now},
		&models.Organization{ID: "org", Name: "Example", CreatedByID: "user", CreatedAt: now, UpdatedAt: now},
		&models.OrganizationMember{OrganizationID: "org", UserID: "user", Role: models.OrganizationRoleOwner, CreatedAt: now},
		&models.Workspace{ID: "ws", OrganizationID: "org", Name: "Workspace", CreatedAt: now},
		&models.WorkspaceMember{WorkspaceID: "ws", UserID: "user", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive, CreatedAt: now},
		&models.UserSession{ID: "session", UserID: "user", CreatedAt: now, LastUsedAt: now, ExpiresAt: now.Add(time.Hour)},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	return NewService(db, actions, servicecrypto.NewTokenEncryptor("workflow-test")), workspaceaccess.ActorFacts{UserID: "user", SessionID: "session"}
}
func literal(value any) Value      { return Value{Literal: value} }
func reference(value string) Value { return Value{Reference: value} }
func saveTestWorkflow(t *testing.T, s *Service, actor workspaceaccess.ActorFacts, steps []Step) Workflow {
	t.Helper()
	item, err := s.Save(t.Context(), actor, "ws", "", SaveRequest{Name: "Release announcement", Definition: Definition{Schema: 1, Source: Source{Kind: "manual"}, Steps: steps}})
	require.NoError(t, err)
	return item
}
func runJob(t *testing.T, s *Service, id string) {
	t.Helper()
	payload, err := json.Marshal(map[string]string{"run_id": id})
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowRun, string(payload)))
}

func TestAStepWithNothingToDoIsSkippedAndEndsTheRun(t *testing.T) {
	t.Parallel()
	var calls []EffectRequest
	s, actor := workflowTestService(t, actionFunc(func(_ context.Context, input EffectRequest) (EffectResult, error) {
		calls = append(calls, input)
		return EffectResult{Stop: true, Output: map[string]any{"status": "skipped", "reason": "OpenPost can't reply from this TikTok account."}}, nil
	}))
	workflow := saveTestWorkflow(t, s, actor, []Step{
		{ID: "reply", Kind: KindReply, Inputs: map[string]Value{"rendition_id": literal("live"), "text": literal("More detail")}},
		{ID: "after", Kind: KindDraft, Inputs: map[string]Value{"text": literal("Also written"), "account_ids": literal("a")}},
	})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	run, err = s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, run.State, "a skipped step is no failure")
	require.Len(t, calls, 1)
	require.Equal(t, workflow.ID, calls[0].WorkflowID)
	require.Len(t, run.Steps, 1)
	require.Equal(t, "skipped", run.Steps[0].State)
	require.NotNil(t, run.Steps[0].CompletedAt)
	require.Equal(t, "OpenPost can't reply from this TikTok account.", run.Steps[0].Output["reason"])
}

// Losing the database under a step says nothing about the step. The run stays
// open with what the step already did, and the step is asked again.
func TestAStepThatLosesTheDatabaseIsRepeatedNotFailed(t *testing.T) {
	t.Parallel()
	away, err := database.Open("postgres://openpost@127.0.0.1:1/openpost?sslmode=disable", "all")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, away.Close()) })
	queued := map[string]any{"job_id": "reply-job", "status": "queued"}
	var calls []EffectRequest
	s, actor := workflowTestService(t, actionFunc(func(ctx context.Context, input EffectRequest) (EffectResult, error) {
		calls = append(calls, input)
		switch len(calls) {
		case 1:
			return EffectResult{Pending: true, Output: queued}, nil
		case 2:
			_, err := away.NewRaw("SELECT 1").Exec(ctx)
			require.Error(t, err)
			return EffectResult{}, errors.New("this post could not be loaded")
		}
		return EffectResult{Output: map[string]any{"job_id": "reply-job", "status": "published"}}, nil
	}))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "reply", Kind: KindReply, Inputs: map[string]Value{"rendition_id": literal("live"), "text": literal("More detail")}}})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	require.Nil(t, calls[0].Previous)

	due := func() {
		_, err := s.db.NewUpdate().Model((*runRecord)(nil)).Set("wake_at = NULL, lease_until = NULL").Where("id = ?", run.ID).Exec(t.Context())
		require.NoError(t, err)
	}
	due()
	require.ErrorContains(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowRun, `{"run_id":"`+run.ID+`"}`), "this post could not be loaded")
	interrupted, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.NotEqual(t, StateFailed, interrupted.State)
	require.Empty(t, interrupted.Error)
	require.Equal(t, queued, interrupted.Steps[0].Output)

	due()
	runJob(t, s, run.ID)
	final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, final.State)
	require.Len(t, calls, 3)
	for _, repeat := range calls[1:] {
		require.Equal(t, queued, repeat.Previous)
		require.Equal(t, calls[0].Inputs, repeat.Inputs)
		require.Equal(t, calls[0].StepID, repeat.StepID)
	}
}

type stoppableActions struct {
	actionFunc
	stop func(runID string) error
}

func (a stoppableActions) StopReplies(_ context.Context, _ bun.IDB, _ workspaceaccess.StoredAuthority, _, runID string) error {
	return a.stop(runID)
}

// A run that says it was cancelled while its reply still goes out could not be
// cancelled again.
func TestARunIsCancelledOnlyTogetherWithItsReplies(t *testing.T) {
	t.Parallel()
	refuse := errors.New("the queue is busy")
	var stopped []string
	s, actor := workflowTestService(t, stoppableActions{
		actionFunc: func(context.Context, EffectRequest) (EffectResult, error) { return EffectResult{Pending: true}, nil },
		stop:       func(runID string) error { stopped = append(stopped, runID); return refuse },
	})
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "reply", Kind: KindReply, Inputs: map[string]Value{"rendition_id": literal("live"), "text": literal("More detail")}}})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	waiting, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)

	_, err = s.Cancel(t.Context(), actor, "ws", run.ID, waiting.Revision)
	require.ErrorIs(t, err, refuse)
	unchanged, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateWaiting, unchanged.State)

	refuse = nil
	cancelled, err := s.Cancel(t.Context(), actor, "ws", run.ID, unchanged.Revision)
	require.NoError(t, err)
	require.Equal(t, StateCancelled, cancelled.State)
	require.Equal(t, []string{run.ID, run.ID}, stopped)
}

func TestRunKeepsSavedDefinitionBranchesAndTypedBindingsAcrossRestart(t *testing.T) {
	t.Parallel()
	var calls []EffectRequest
	effect := actionFunc(func(_ context.Context, input EffectRequest) (EffectResult, error) {
		calls = append(calls, input)
		return EffectResult{Output: map[string]any{"id": "post-42", "revision": 7}}, nil
	})
	s, actor := workflowTestService(t, effect)
	recorder := &telemetry.MemoryRecorder{}
	s.SetTelemetry(recorder)
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "filter", Kind: KindCondition, Inputs: map[string]Value{"left": reference("source.title"), "operator": literal("contains"), "right": literal("release")}, Then: []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("Shipped: {{source.title}}"), "account_ids": reference("source.accounts")}}}, Else: []Step{{ID: "ignored", Kind: KindDraft, Inputs: map[string]Value{"text": literal("wrong branch")}}}}})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{"title": "Release 2.0", "accounts": []string{"a", "b"}}, workflow.Revision)
	require.NoError(t, err)
	_, err = s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: Definition{Schema: 1, Source: Source{Kind: "manual"}, Steps: []Step{{ID: "replacement", Kind: KindDraft, Inputs: map[string]Value{"text": literal("edited after start")}}}}})
	require.NoError(t, err)
	runJob(t, s, run.ID)
	restarted := NewService(s.db, effect, s.encryptor)
	restarted.SetTelemetry(recorder)
	runJob(t, restarted, run.ID)
	runJob(t, restarted, run.ID)
	final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, final.State)
	require.Len(t, calls, 1)
	require.Equal(t, "Shipped: Release 2.0", calls[0].Inputs["text"])
	require.Equal(t, []any{"a", "b"}, calls[0].Inputs["account_ids"])
	require.Equal(t, "post-42", final.Steps[1].Output["id"])
	require.Equal(t, workflow.Revision, final.WorkflowRevision)
	require.Len(t, recorder.Events, 1)
	require.Equal(t, "workflow run finished", recorder.Events[0].Name)
	require.Equal(t, "succeeded", recorder.Events[0].Properties["outcome"])
	encoded, err := json.Marshal(recorder.Events)
	require.NoError(t, err)
	require.NotContains(t, string(encoded), "Release 2.0")
	require.NotContains(t, string(encoded), "Shipped:")
}

func TestPreviewNeverDispatchesNativeEffectsAndMissingFieldsFail(t *testing.T) {
	t.Parallel()
	calls := 0
	s, actor := workflowTestService(t, actionFunc(func(context.Context, EffectRequest) (EffectResult, error) { calls++; return EffectResult{}, nil }))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": reference("source.body")}}})
	preview, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModePreview, map[string]any{"body": "sample"}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, preview.ID)
	final, err := s.GetRun(t.Context(), actor, "ws", preview.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, final.State)
	require.Equal(t, 0, calls)
	require.Equal(t, true, final.Steps[0].Output["preview"])
	missing, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, missing.ID)
	final, err = s.GetRun(t.Context(), actor, "ws", missing.ID)
	require.NoError(t, err)
	require.Equal(t, StateFailed, final.State)
	require.Contains(t, final.Error, "source.body")
	require.Equal(t, 0, calls)
}

func TestDurableWaitCancelAndRevokedAuthority(t *testing.T) {
	t.Parallel()
	calls := 0
	s, actor := workflowTestService(t, actionFunc(func(context.Context, EffectRequest) (EffectResult, error) { calls++; return EffectResult{}, nil }))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "wait", Kind: KindWait, Inputs: map[string]Value{"minutes": literal(10)}}, {ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("later")}}})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	waiting, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateWaiting, waiting.State)
	require.NotNil(t, waiting.WakeAt)
	restarted := NewService(s.db, s.actions, s.encryptor)
	runJob(t, restarted, run.ID)
	require.Equal(t, 0, calls)
	cancelled, err := s.Cancel(t.Context(), actor, "ws", run.ID, waiting.Revision)
	require.NoError(t, err)
	require.Equal(t, StateCancelled, cancelled.State)
	runJob(t, restarted, run.ID)
	require.Equal(t, 0, calls)
	revoked, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("status = ?", models.WorkspaceMemberStatusInactive).Where("workspace_id = ? AND user_id = ?", "ws", "user").Exec(t.Context())
	require.NoError(t, err)
	runJob(t, restarted, revoked.ID)
	var stored runRecord
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("id = ?", revoked.ID).Scan(t.Context()))
	require.Equal(t, StateFailed, stored.State)
	require.Equal(t, ErrAccess.Error(), stored.Error)
	require.Equal(t, 0, calls)
}

func TestApprovalResumesExactlyOnceWithReviewedRevision(t *testing.T) {
	t.Parallel()
	var scheduled []EffectRequest
	s, actor := workflowTestService(t, actionFunc(func(_ context.Context, input EffectRequest) (EffectResult, error) {
		if input.Kind == KindApproval {
			return EffectResult{Output: map[string]any{"publication_id": "post-1", "revision": 3, "text": "review me"}}, nil
		}
		scheduled = append(scheduled, input)
		return EffectResult{Output: map[string]any{"job_id": "job-1", "renditions": []any{map[string]any{"id": "variant-1", "status": "scheduled"}}}}, nil
	}))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "review", Kind: KindApproval, Inputs: map[string]Value{"publication_id": literal("post-1")}}, {ID: "schedule", Kind: KindSchedule, Inputs: map[string]Value{"publication_id": reference("review.publication_id"), "revision": reference("review.revision"), "minutes": literal(60)}}, {ID: "outcomes", Kind: KindFields, Inputs: map[string]Value{"fields": reference("schedule.renditions.0")}}})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	awaiting, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateApproval, awaiting.State)
	_, err = s.Approve(t.Context(), actor, "ws", run.ID, awaiting.Revision, 3)
	require.NoError(t, err)
	_, err = s.Approve(t.Context(), actor, "ws", run.ID, awaiting.Revision, 3)
	require.ErrorIs(t, err, ErrState)
	restarted := NewService(s.db, s.actions, s.encryptor)
	runJob(t, restarted, run.ID)
	runJob(t, restarted, run.ID)
	require.Len(t, scheduled, 1)
	require.EqualValues(t, 3, scheduled[0].Inputs["revision"])
	final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, final.State, final.Error)
	require.Equal(t, map[string]any{"id": "variant-1", "status": "scheduled"}, final.Steps[2].Output)
}

func TestSourceBaselineDeduplicationAndSampleDoNotAdmitOldItems(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	rss := `<rss version="2.0"><channel><title>Updates</title><item><guid>old</guid><title>Old</title><description>Earlier</description></item></channel></rss>`
	s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(rss)), Header: make(http.Header)}, nil
	})}
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": reference("source.body")}}})
	workflow.Definition.Source = Source{Kind: "rss", URL: "https://8.8.8.8/feed"}
	workflow, err := s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
	require.NoError(t, err)
	workflow, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
	require.NoError(t, err)
	payload := fmt.Sprintf(`{"workflow_id":%q}`, workflow.ID)
	rss = strings.Replace(rss, "</channel>", `<item><guid>new</guid><title>New</title><description><![CDATA[<p>Hello <strong>world</strong></p>]]></description></item></channel>`, 1)
	_, err = s.Sample(t.Context(), actor, "ws", workflow.Definition.Source)
	require.NoError(t, err)
	before, err := s.Runs(t.Context(), actor, "ws", workflow.ID)
	require.NoError(t, err)
	require.Empty(t, before)
	require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowPoll, payload))
	require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowPoll, payload))
	after, err := s.Runs(t.Context(), actor, "ws", workflow.ID)
	require.NoError(t, err)
	require.Len(t, after, 1)
	require.Equal(t, "new", after[0].Source["id"])
	require.Equal(t, "Hello world", after[0].Source["body"])
}

func TestDraftConflictScopeAndConnectionSecrecy(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	workflow := saveTestWorkflow(t, s, actor, nil)
	_, err := s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: "New name", ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
	require.NoError(t, err)
	_, err = s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: "Stale tab", ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
	require.ErrorIs(t, err, ErrConflict)
	scoped := actor
	scoped.CredentialWorkspaceID = "other"
	_, err = s.List(t.Context(), scoped, "ws")
	require.ErrorIs(t, err, ErrAccess)
	connection, err := s.SaveCredential(t.Context(), actor, "ws", WorkflowCredentialRequest{Name: "GitHub", Kind: "github", Token: "github-secret-token"})
	require.NoError(t, err)
	list, err := s.Connections(t.Context(), actor, "ws")
	require.NoError(t, err)
	encoded, err := json.Marshal(list)
	require.NoError(t, err)
	require.NotContains(t, string(encoded), "secret")
	var stored connectionRecord
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("id = ?", connection.ID).Scan(t.Context()))
	require.NotContains(t, string(stored.Ciphertext), "github-secret-token")
	var count int
	require.NoError(t, s.db.NewSelect().Model((*models.Publication)(nil)).ColumnExpr("COUNT(*)").Scan(t.Context(), &count))
	require.Zero(t, count)
}

func TestPublishedSourceDrainsBacklogBeyondOnePage(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "wait", Kind: KindWait, Inputs: map[string]Value{"minutes": literal(1)}}})
	workflow.Definition.Source = Source{Kind: "rendition_published"}
	workflow, err := s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
	require.NoError(t, err)
	workflow, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
	require.NoError(t, err)
	now := time.Now().UTC()
	_, err = s.db.NewInsert().Model(&models.SocialAccount{ID: "account", WorkspaceID: "ws", Platform: "mastodon", AccountID: "account", AccountUsername: "example", AccessTokenEnc: []byte("test-token"), CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Publication{ID: "publication", WorkspaceID: "ws", Status: "published", CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	for i := range 501 {
		id := fmt.Sprintf("rendition-%04d", i)
		_, err = s.db.NewInsert().Model(&models.Rendition{ID: id, PublicationID: "publication", SocialAccountID: "account", TargetKey: id, Platform: "mastodon", Status: models.RenditionStatusPublished, CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
		require.NoError(t, err)
		_, err = s.db.NewInsert().Model(&models.PublicationLifecycleEvent{ID: id, WorkspaceID: "ws", PublicationID: "publication", RenditionID: id, Type: "published", CreatedAt: now}).Exec(t.Context())
		require.NoError(t, err)
	}
	for range 3 {
		require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowPoll, fmt.Sprintf(`{"workflow_id":%q}`, workflow.ID)))
	}
	count, err := s.db.NewSelect().Model((*runRecord)(nil)).Where("workflow_id = ?", workflow.ID).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 501, count)
}

func TestCancelDuringNativeEffectKeepsItsOutcomeAndStopsNextStep(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	calls := 0
	s.SetActions(actionFunc(func(ctx context.Context, input EffectRequest) (EffectResult, error) {
		calls++
		run, err := s.GetRun(ctx, actor, "ws", input.RunID)
		require.NoError(t, err)
		_, err = s.Cancel(ctx, actor, "ws", run.ID, run.Revision)
		require.NoError(t, err)
		return EffectResult{Output: map[string]any{"id": "accepted-post"}}, nil
	}))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "first", Kind: KindDraft, Inputs: map[string]Value{"text": literal("First")}}, {ID: "second", Kind: KindDraft, Inputs: map[string]Value{"text": literal("Second")}}})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	runJob(t, s, run.ID)
	final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateCancelled, final.State)
	require.Equal(t, 1, calls)
	require.Equal(t, "accepted-post", final.Steps[0].Output["id"])
}

// The mock transport runs after URL validation. Stub DNS too, so the runner's
// routing for api.github.com cannot change which releases the fixture admits.
type githubResolver string

func (ip githubResolver) LookupIPAddr(_ context.Context, host string) ([]net.IPAddr, error) {
	if host != "api.github.com" {
		return nil, fmt.Errorf("unexpected GitHub host %q", host)
	}
	return []net.IPAddr{{IP: net.ParseIP(string(ip))}}, nil
}

func TestGitHubSourceRejectsPrivateResolution(t *testing.T) {
	t.Parallel()
	s := NewService(nil, nil, nil)
	s.urlPolicy.Resolver = githubResolver("10.0.0.5")
	s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("a private address must be rejected before the request")
		return nil, nil
	})}
	_, err := s.readURL(t.Context(), "https://api.github.com/repos/example/project/releases", "token")
	require.ErrorContains(t, err, "private or local address")
}

func TestGitHubSampleHandlesRepositoriesWithLargeReleaseHistories(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	s.urlPolicy.Resolver = githubResolver("140.82.112.5")
	s.client = &http.Client{Transport: responseTransport(func(req *http.Request) (*http.Response, error) {
		count, err := strconv.Atoi(req.URL.Query().Get("per_page"))
		require.NoError(t, err)
		releases := make([]map[string]any, count)
		for i := range releases {
			releases[i] = map[string]any{"id": i + 1, "name": fmt.Sprintf("Release %d", i+1), "body": "Release notes", "assets": strings.Repeat("x", 32*1024)}
		}
		data, err := json.Marshal(releases)
		require.NoError(t, err)
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(string(data))), Header: make(http.Header)}, nil
	})}
	items, err := s.Sample(t.Context(), actor, "ws", Source{Kind: "github_release", Repository: "example/releases"})
	require.NoError(t, err)
	require.Len(t, items, 5)
	require.Equal(t, "Release 1", items[0].Title)
	require.Equal(t, "Release notes", items[0].Body)
	encoded, err := json.Marshal(items[0])
	require.NoError(t, err)
	var source map[string]any
	require.NoError(t, json.Unmarshal(encoded, &source))
	require.Contains(t, source, "published_at")
	require.Equal(t, "", source["published_at"])
	require.NotContains(t, source, "created_at")
}

func TestGitHubPollReconcilesPagesWithoutReplayingKnownReleases(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	s.urlPolicy.Resolver = githubResolver("140.82.112.5")
	now := time.Now().UTC()
	var expanded bool
	s.client = &http.Client{Transport: responseTransport(func(req *http.Request) (*http.Response, error) {
		page := req.URL.Query().Get("page")
		releases := make([]map[string]any, 0, 10)
		count := 10
		if page == "3" {
			count = 1
		}
		for i := range count {
			id := i + 1
			date := now.Add(-time.Hour)
			if expanded && page == "2" {
				id += 100
				date = time.Now().UTC().Add(time.Second)
			}
			if expanded && page == "3" {
				id += 200
				date = time.Now().UTC().Add(time.Second)
			}
			releases = append(releases, map[string]any{"id": id, "name": fmt.Sprintf("Release %d", id), "body": "Release notes", "published_at": date.Format(time.RFC3339)})
		}
		data, err := json.Marshal(releases)
		require.NoError(t, err)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(data))), Header: make(http.Header)}, nil
	})}
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "wait", Kind: KindWait, Inputs: map[string]Value{"minutes": literal(1)}}})
	workflow.Definition.Source = Source{Kind: "github_release", Repository: "example/releases"}
	workflow, err := s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
	require.NoError(t, err)
	workflow, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
	require.NoError(t, err)
	expanded = true
	for index, wantPage := range []int{3, 2, 3} {
		require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowPoll, fmt.Sprintf(`{"workflow_id":%q}`, workflow.ID)))
		stored, err := s.loadWorkflow(t.Context(), "ws", workflow.ID)
		require.NoError(t, err)
		require.Equal(t, wantPage, stored.SourcePage, "poll %d", index+1)
	}
	count, err := s.db.NewSelect().Model((*runRecord)(nil)).Where("workflow_id = ?", workflow.ID).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 11, count)
	runs, err := s.Runs(t.Context(), actor, "ws", workflow.ID)
	require.NoError(t, err)
	ids := make([]string, 0, len(runs))
	for _, run := range runs {
		ids = append(ids, run.Source["id"].(string))
	}
	require.ElementsMatch(t, []string{"101", "102", "103", "104", "105", "106", "107", "108", "109", "110", "201"}, ids)
}

func TestDeletedConnectionCannotBeSavedFromStaleEditor(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	connection, err := s.SaveCredential(t.Context(), actor, "ws", WorkflowCredentialRequest{Name: "Private releases", Kind: "github", Token: "github-secret-token"})
	require.NoError(t, err)
	workflow := saveTestWorkflow(t, s, actor, nil)
	require.NoError(t, s.DeleteConnection(t.Context(), actor, "ws", connection.ID))
	workflow.Definition.Source = Source{Kind: "github_release", Repository: "example/private", ConnectionID: connection.ID}
	_, err = s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
	require.ErrorIs(t, err, ErrInvalid)
}

func TestGitHubAdmitsUnseenReleaseWithinActivationSecond(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	s.urlPolicy.Resolver = githubResolver("140.82.112.5")
	releases := `[]`
	s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(releases)), Header: make(http.Header)}, nil
	})}
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "wait", Kind: KindWait, Inputs: map[string]Value{"minutes": literal(1)}}})
	workflow.Definition.Source = Source{Kind: "github_release", Repository: "example/releases"}
	workflow, err := s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
	require.NoError(t, err)
	workflow, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
	require.NoError(t, err)
	stored, err := s.loadWorkflow(t.Context(), "ws", workflow.ID)
	require.NoError(t, err)
	releases = fmt.Sprintf(`[{"id":42,"name":"New release","published_at":%q}]`, stored.SourceStartedAt.Format(time.RFC3339))
	require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowPoll, fmt.Sprintf(`{"workflow_id":%q}`, workflow.ID)))
	runs, err := s.Runs(t.Context(), actor, "ws", workflow.ID)
	require.NoError(t, err)
	require.Len(t, runs, 1)
}

func TestSourceAdmitsAvailableCapacityAndKeepsRemainingEvents(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	rss := `<rss version="2.0"><channel><title>Feed</title></channel></rss>`
	s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(rss)), Header: make(http.Header)}, nil
	})}
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "wait", Kind: KindWait, Inputs: map[string]Value{"minutes": literal(1)}}})
	workflow.Definition.Source = Source{Kind: "rss", URL: "https://8.8.8.8/feed"}
	workflow, err := s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
	require.NoError(t, err)
	workflow, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
	require.NoError(t, err)
	// Persist active runs as the pre-existing workload, then exercise public polling.
	rows := make([]runRecord, 999)
	now := time.Now().UTC()
	for i := range rows {
		rows[i] = runRecord{ID: fmt.Sprintf("existing-%d", i), WorkflowID: workflow.ID, WorkspaceID: "ws", State: StateApproval, Mode: ModeLive, DefinitionJSON: "{}", AuthorityJSON: "{}", SourceJSON: "{}", RemainingJSON: "[]", ResultsJSON: "[]", CreatedAt: now, UpdatedAt: now}
	}
	_, err = s.db.NewInsert().Model(&rows).Exec(t.Context())
	require.NoError(t, err)
	rss = strings.Replace(rss, "</channel>", `<item><guid>one</guid><title>One</title></item><item><guid>two</guid><title>Two</title></item></channel>`, 1)
	poll := func() {
		require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowPoll, fmt.Sprintf(`{"workflow_id":%q}`, workflow.ID)))
	}
	poll()
	count, err := s.db.NewSelect().Model((*runRecord)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1000, count)
	var first []runRecord
	require.NoError(t, s.db.NewSelect().Model(&first).Where("workflow_id = ? AND id NOT LIKE ?", workflow.ID, "existing-%").Scan(t.Context()))
	require.Len(t, first, 1)
	var firstSource map[string]any
	require.NoError(t, json.Unmarshal([]byte(first[0].SourceJSON), &firstSource))
	require.Equal(t, "two", firstSource["id"], "admission traverses this feed oldest first")
	var events []eventRecord
	require.NoError(t, s.db.NewSelect().Model(&events).Where("workflow_id = ?", workflow.ID).Scan(t.Context()))
	require.Len(t, events, 1)
	// SHA-256 of the canonical source identity ["rss","two"], independent of sourceEventKey.
	require.Equal(t, "5af4521e150129048ebce2907a9eead3ee415b95b68d02c654339ae23a6e0e21", events[0].EventKey)
	_, err = s.db.NewUpdate().Model((*runRecord)(nil)).Set("state = ?", StateCancelled).Where("id = ?", "existing-0").Exec(t.Context())
	require.NoError(t, err)
	poll()
	count, err = s.db.NewSelect().Model((*runRecord)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1001, count)
	var admitted []runRecord
	require.NoError(t, s.db.NewSelect().Model(&admitted).Where("workflow_id = ? AND id NOT LIKE ?", workflow.ID, "existing-%").Scan(t.Context()))
	ids := make([]string, 0, len(admitted))
	for _, run := range admitted {
		var source map[string]any
		require.NoError(t, json.Unmarshal([]byte(run.SourceJSON), &source))
		ids = append(ids, source["id"].(string))
	}
	require.ElementsMatch(t, []string{"one", "two"}, ids)
	poll()
	count, err = s.db.NewSelect().Model((*runRecord)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1001, count)
}

func TestConditionMatchesTypedOutputAgainstAuthoredScalarText(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	for _, value := range []any{float64(10), true} {
		t.Run(fmt.Sprint(value), func(t *testing.T) {
			workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "compare", Kind: KindCondition, Inputs: map[string]Value{"left": reference("source.value"), "operator": literal("equals"), "right": literal(fmt.Sprint(value))}, Then: []Step{{ID: "matched", Kind: KindDraft, Inputs: map[string]Value{"text": literal("Matched")}}}}})
			run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModePreview, map[string]any{"value": value}, workflow.Revision)
			require.NoError(t, err)
			runJob(t, s, run.ID)
			runJob(t, s, run.ID)
			result, err := s.GetRun(t.Context(), actor, "ws", run.ID)
			require.NoError(t, err)
			require.Len(t, result.Steps, 2)
			require.Equal(t, "Matched", result.Steps[1].Output["text"])
		})
	}
}

func TestExpiredWaitResumesOnceAfterRestart(t *testing.T) {
	t.Parallel()
	calls := 0
	s, actor := workflowTestService(t, actionFunc(func(context.Context, EffectRequest) (EffectResult, error) {
		calls++
		return EffectResult{Output: map[string]any{"id": "draft"}}, nil
	}))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "wait", Kind: KindWait, Inputs: map[string]Value{"minutes": literal(10)}}, {ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("After the restart")}}})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	waiting, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateWaiting, waiting.State)
	waiting.Steps[0].StartedAt = time.Now().UTC().Add(-11 * time.Minute)
	results, err := json.Marshal(waiting.Steps)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*runRecord)(nil)).Set("results_json = ?, wake_at = ?", string(results), time.Now().UTC().Add(-time.Minute)).Where("id = ?", run.ID).Exec(t.Context())
	require.NoError(t, err)
	restarted := NewService(s.db, s.actions, s.encryptor)
	// A restarted worker can sweep due timers with the optional notification service unset.
	require.NoError(t, restarted.HandleJob(t.Context(), jobregistry.TypeWorkflowSweep, "{}"))
	for range 4 {
		runJob(t, restarted, run.ID)
	}
	final, err := restarted.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, final.State)
	require.Equal(t, 1, calls)
}

func TestWorkflowRejectsBrokenTokensBeforeStarting(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	for _, text := range []string{"Hello {{source.title", "Hello {{source.title + 1}}", `{{source["invalid\q"]}}`, `{{source["constructor"]}}`} {
		item := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal(text)}}})
		_, err := s.Start(t.Context(), actor, "ws", item.ID, ModePreview, map[string]any{"title": "Release"}, item.Revision)
		require.ErrorIs(t, err, ErrInvalid)
	}
}

func previewSteps(t *testing.T, s *Service, actor workspaceaccess.ActorFacts, steps []Step, source map[string]any) Run {
	t.Helper()
	workflow := saveTestWorkflow(t, s, actor, steps)
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModePreview, source, workflow.Revision)
	require.NoError(t, err)
	for range steps {
		runJob(t, s, run.ID)
	}
	result, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	return result
}

func TestWorkflowTransformsFeedItemsBeforeCreatingContent(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	result := previewSteps(t, s, actor, []Step{
		{ID: "parse", Kind: "parse_json", Inputs: map[string]Value{"text": reference("source.body")}},
		{ID: "limit", Kind: "list_limit", Inputs: map[string]Value{"items": reference("parse.data"), "limit": literal(2)}},
		{ID: "code", Kind: "code", Inputs: map[string]Value{"data": reference("limit.items"), "code": literal("return { text: input.map(item => item.title).join(' | ') };")}},
		{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": reference("code.data.text")}},
	}, map[string]any{"body": `[{"title":"Release"},{"title":"Behind the scenes"},{"title":"Later"}]`})
	require.Equal(t, StateSucceeded, result.State, result.Error)
	require.Equal(t, "Release | Behind the scenes", result.Steps[3].Inputs["text"])
}

func TestLiteralKeyReferencesRemainDistinctThroughSavedExecution(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	result := previewSteps(t, s, actor, []Step{
		{ID: "values", Kind: KindFields, Inputs: map[string]Value{"fields": literal(map[string]any{
			"literal": `{{source["a.b"]}}`, "local.dot": `{{source["a.b"]}}`, "nested": "{{source.a.b}}",
			"escaped": `{{source["quote\"key"]}}`, "array": `{{source.items[0]["x.y"]}}`,
		})}},
		{ID: "joined", Kind: KindMerge, Inputs: map[string]Value{"first": reference(`source["object.key"]`), "second": reference("source.legacy key")}},
		{ID: "previous", Kind: KindFields, Inputs: map[string]Value{"fields": literal(map[string]any{"copied": `{{values["literal"]}}`, "copied_dot": `{{values["local.dot"]}}`})}},
	}, map[string]any{
		"a.b": "DOT", "a": map[string]any{"b": "NEST"}, "quote\"key": "ESCAPED",
		"items": []any{map[string]any{"x.y": "ARRAY"}}, "object.key": map[string]any{"kept": 42}, "legacy key": map[string]any{"added": true},
	})
	require.Equal(t, StateSucceeded, result.State, result.Error)
	require.Equal(t, map[string]any{"literal": "DOT", "local.dot": "DOT", "nested": "NEST", "escaped": "ESCAPED", "array": "ARRAY"}, result.Steps[0].Output)
	require.Equal(t, map[string]any{"kept": float64(42), "added": true}, result.Steps[1].Output["data"])
	require.Equal(t, map[string]any{"copied": "DOT", "copied_dot": "DOT"}, result.Steps[2].Output)
}

func TestSortRequiresOneComparableFieldTypeThroughSavedExecution(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	mixed := []any{
		map[string]any{"name": "A", "rank": 2},
		map[string]any{"name": "B", "rank": 10},
		map[string]any{"name": "C", "rank": "11"},
	}
	for _, order := range [][]int{{0, 1, 2}, {1, 2, 0}, {2, 0, 1}, {0, 2, 1}, {2, 1, 0}, {1, 0, 2}} {
		t.Run(fmt.Sprint(order), func(t *testing.T) {
			items := []any{mixed[order[0]], mixed[order[1]], mixed[order[2]]}
			result := previewSteps(t, s, actor, []Step{{ID: "sorted", Kind: KindSort, Inputs: map[string]Value{
				"items": literal(items), "field": literal("rank"), "direction": literal("ascending"),
			}}}, nil)
			require.Equal(t, StateFailed, result.State)
			require.Contains(t, result.Error, `field "rank" mixes text and numbers`)
			require.Contains(t, result.Error, "use one type for every item")
			require.Empty(t, result.Steps[0].Output)
		})
	}
	for _, scenario := range []struct {
		name      string
		ranks     []any
		direction string
		want      []any
	}{
		{"numeric ascending", []any{10, 2, 2}, "ascending", []any{"B", "C", "A"}},
		{"numeric descending", []any{2, 10, 2}, "descending", []any{"B", "A", "C"}},
		{"text ascending", []any{"2", "10", "11"}, "ascending", []any{"B", "C", "A"}},
		{"text descending", []any{"2", "10", "11"}, "descending", []any{"A", "C", "B"}},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			items := make([]any, len(scenario.ranks))
			for i, rank := range scenario.ranks {
				items[i] = map[string]any{"name": string(rune('A' + i)), "rank": rank}
			}
			result := previewSteps(t, s, actor, []Step{{ID: "sorted", Kind: KindSort, Inputs: map[string]Value{
				"items": literal(items), "field": literal("rank"), "direction": literal(scenario.direction),
			}}}, nil)
			require.Equal(t, StateSucceeded, result.State, result.Error)
			var names []any
			for _, item := range result.Steps[0].Output["items"].([]any) {
				names = append(names, item.(map[string]any)["name"])
			}
			require.Equal(t, scenario.want, names)
		})
	}
}

func TestFilterDistinguishesNullFromMissingThroughSavedExecution(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	for _, scenario := range []struct {
		name      string
		item      map[string]any
		wantError string
	}{
		{"present null", map[string]any{"value": nil}, "field item.value is null; provide a non-null value"},
		{"absent", map[string]any{}, "field item.value is missing"},
		{"numeric recovery", map[string]any{"value": 2}, ""},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			result := previewSteps(t, s, actor, []Step{{ID: "filtered", Kind: KindFilter, Inputs: map[string]Value{
				"items": literal([]any{scenario.item}), "field": literal("value"), "operator": literal("equals"), "right": literal(2),
			}}}, nil)
			if scenario.wantError != "" {
				require.Equal(t, StateFailed, result.State)
				require.Equal(t, scenario.wantError, result.Error)
				require.Empty(t, result.Steps[0].Output)
				return
			}
			require.Equal(t, StateSucceeded, result.State, result.Error)
			require.Equal(t, []any{map[string]any{"value": float64(2)}}, result.Steps[0].Output["items"])
		})
	}
	t.Run("existing null array equality", func(t *testing.T) {
		result := previewSteps(t, s, actor, []Step{{ID: "compare", Kind: KindCondition, Inputs: map[string]Value{
			"left": reference("source.values.0"), "operator": literal("equals"), "right": reference("source.values.1"),
		}}}, map[string]any{"values": []any{nil, nil}})
		require.Equal(t, StateSucceeded, result.State, result.Error)
		require.Equal(t, true, result.Steps[0].Output["matched"])
	})
}

func TestSweepIsolatesPollRunRecoveryAndApprovalExpiry(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	ctx := t.Context()
	now := time.Now().UTC()

	wfBad := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("bad")}}})
	wfGood := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("good")}}})
	_, err := s.db.NewUpdate().Model((*workflowRecord)(nil)).
		Set("enabled = ?, last_checked_at = ?", true, now.Add(-2*SourceInterval)).
		Where("id = ?", wfBad.ID).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*workflowRecord)(nil)).
		Set("enabled = ?, last_checked_at = ?", true, now.Add(-SourceInterval-time.Minute)).
		Where("id = ?", wfGood.ID).Exec(ctx)
	require.NoError(t, err)

	runBad, err := s.Start(ctx, actor, "ws", wfBad.ID, ModeLive, map[string]any{}, wfBad.Revision)
	require.NoError(t, err)
	runGood, err := s.Start(ctx, actor, "ws", wfGood.ID, ModeLive, map[string]any{}, wfGood.Revision)
	require.NoError(t, err)
	// Remove initial run jobs so sweep must recover both runs, with runBad ordered first.
	_, err = s.db.NewDelete().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeWorkflowRun).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*runRecord)(nil)).Set("updated_at = ?", now.Add(-2*time.Hour)).Where("id = ?", runBad.ID).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*runRecord)(nil)).Set("updated_at = ?", now.Add(-time.Hour)).Where("id = ?", runGood.ID).Exec(ctx)
	require.NoError(t, err)

	expiring := parkApproval(t, s, actor)
	_, err = s.db.NewUpdate().Model((*runRecord)(nil)).Set("created_at = ?", now.Add(-MaxRunAge-time.Hour)).Where("id = ?", expiring.ID).Exec(ctx)
	require.NoError(t, err)

	_, err = s.db.ExecContext(ctx, fmt.Sprintf(`
		CREATE FUNCTION fail_workflow_sweep_jobs() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.type = 'workflow_poll' AND NEW.dedupe_key = '%s' THEN
				RAISE EXCEPTION 'forced poll enqueue failure';
			END IF;
			IF NEW.type = 'workflow_run' AND NEW.payload->>'run_id' = '%s' THEN
				RAISE EXCEPTION 'forced run enqueue failure';
			END IF;
			RETURN NEW;
		END;
		$$;
		CREATE TRIGGER fail_workflow_sweep_jobs_trg
			BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION fail_workflow_sweep_jobs();
	`, wfBad.ID, runBad.ID))
	require.NoError(t, err)

	err = s.HandleJob(ctx, jobregistry.TypeWorkflowSweep, "{}")
	require.ErrorContains(t, err, "forced poll enqueue failure")
	require.ErrorContains(t, err, "forced run enqueue failure")

	pollCount, err := s.db.NewSelect().Model((*models.Job)(nil)).
		Where("type = ? AND dedupe_key = ?", jobregistry.TypeWorkflowPoll, wfGood.ID).Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 1, pollCount, "later workflow poll must still enqueue")

	runCount, err := s.db.NewSelect().Model((*models.Job)(nil)).
		Where("type = ? AND payload->>'run_id' = ?", jobregistry.TypeWorkflowRun, runGood.ID).Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 1, runCount, "later workflow run recovery must still enqueue")

	expiredRun, err := s.GetRun(ctx, actor, "ws", expiring.ID)
	require.NoError(t, err)
	require.Equal(t, StateFailed, expiredRun.State, "expired approval wait must still expire")
}

func TestDeleteConnectionChecksLaterRunPages(t *testing.T) {
	s, actor := workflowTestService(t, nil)
	ctx := t.Context()
	connection, err := s.SaveCredential(ctx, actor, "ws", WorkflowCredentialRequest{Name: "GitHub", Kind: "github", Token: "sample"})
	require.NoError(t, err)
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "pause", Kind: KindWait, Inputs: map[string]Value{"minutes": literal(1)}}})
	saved, err := json.Marshal(Definition{Source: Source{ConnectionID: connection.ID}})
	require.NoError(t, err)
	var rows []runRecord
	for i := 1; i <= 51; i++ {
		rows = append(rows, runRecord{ID: fmt.Sprintf("run-%02d", i), WorkflowID: workflow.ID, WorkspaceID: "ws", WorkflowName: workflow.Name, WorkflowRevision: workflow.Revision, Revision: 1, Mode: ModeLive, State: StateWaiting, DefinitionJSON: "{}", SourceJSON: "{}", AuthorityJSON: "{}", RemainingJSON: "[]", ResultsJSON: "[]", CreatedAt: time.Now(), UpdatedAt: time.Now()})
	}
	rows[50].DefinitionJSON = string(saved)
	_, err = s.db.NewInsert().Model(&rows).Exec(ctx)
	require.NoError(t, err)
	require.ErrorIs(t, s.DeleteConnection(ctx, actor, "ws", connection.ID), ErrInvalid)
	_, err = s.db.NewUpdate().Model((*runRecord)(nil)).Set("state = ?", StateSucceeded).Where("id = ?", "run-51").Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, s.DeleteConnection(ctx, actor, "ws", connection.ID))
}

func TestAcceptedWorkflowSurvivesSignOnChange(t *testing.T) {
	t.Parallel()
	for _, name := range []string{"sign-on became required", "emergency account"} {
		t.Run(name, func(t *testing.T) {
			var dispatched bool
			s, actor := workflowTestService(t, actionFunc(func(context.Context, EffectRequest) (EffectResult, error) {
				dispatched = true
				return EffectResult{}, nil
			}))
			if name == "emergency account" {
				_, err := s.db.ExecContext(t.Context(), "UPDATE users SET is_break_glass=true WHERE id='user'")
				require.NoError(t, err)
				authoritytest.RequireSSO(t, s.db, "org", "user")
			}
			workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("Update")}}})
			run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
			require.NoError(t, err)
			if name != "emergency account" {
				authoritytest.RequireSSO(t, s.db, "org", "user")
			}
			runJob(t, s, run.ID)
			require.True(t, dispatched)
		})
	}
}

func TestStoredWorkWorkflowRun(t *testing.T) {
	t.Parallel()
	authoritytest.StoredWork(t, func(t *testing.T, change authoritytest.Change) {
		var dispatched *EffectRequest
		s, _ := workflowTestService(t, actionFunc(func(_ context.Context, input EffectRequest) (EffectResult, error) {
			dispatched = &input
			return EffectResult{}, nil
		}))
		actor, apply := change.Submitter(t, s.db, "user", "ws", "")
		workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("Update")}}})
		run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
		require.NoError(t, err)
		apply()
		runJob(t, s, run.ID)
		require.Equal(t, change.Allowed, dispatched != nil)
		if dispatched != nil {
			original := actor
			original.SessionID, original.TokenID = "", ""
			require.Equal(t, original, dispatched.Authority.WorkActor())
			if saved := dispatched.Authority.Credential; saved != nil {
				require.Empty(t, saved.SessionID)
				require.Empty(t, saved.TokenID)
			}
		}
	})
}

func TestStoredWorkWorkflowPoll(t *testing.T) {
	t.Parallel()
	authoritytest.StoredWork(t, func(t *testing.T, change authoritytest.Change) {
		s, _ := workflowTestService(t, nil)
		actor, apply := change.Submitter(t, s.db, "user", "ws", "")
		read := false
		s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
			read = true
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`<rss version="2.0"><channel><title>Updates</title></channel></rss>`)), Header: make(http.Header)}, nil
		})}
		workflow, err := s.Save(t.Context(), actor, "ws", "", SaveRequest{Name: "Updates", Definition: Definition{Schema: 1, Source: Source{Kind: "rss", URL: "https://8.8.8.8/feed"}, Steps: []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": reference("source.body")}}}}})
		require.NoError(t, err)
		_, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
		require.NoError(t, err)
		read = false
		apply()
		require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowPoll, fmt.Sprintf(`{"workflow_id":%q}`, workflow.ID)))
		require.Equal(t, change.Allowed, read)
	})
}
