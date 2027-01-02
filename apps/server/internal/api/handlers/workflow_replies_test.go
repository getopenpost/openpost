package handlers

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const (
	replyWorkflowID = "follow-up"
	replyRunID      = "follow-up-run"
)

// workflowReplyTest is a published X post with a running workflow whose next
// step is a follow-up under it.
type workflowReplyTest struct {
	*mcpTestServer
	actions workflows.Actions
	input   workflows.EffectRequest
}

func newWorkflowReplyTest(t *testing.T) workflowReplyTest {
	t.Helper()
	srv := newMCPTestServer(t)
	seedPipelinePublication(t, srv.db, models.PublicationStatusPublished)
	seedPipelineRendition(t, srv.db, "rendition-live", "x", models.RenditionStatusPublished, 0)
	now := time.Now().UTC()
	for _, statement := range []string{
		`UPDATE renditions SET external_id = 'external-42' WHERE id = 'rendition-live'`,
		`INSERT INTO workflows(id,workspace_id,name,draft_json,created_at,updated_at) VALUES('` + replyWorkflowID + `','ws-1','Follow up','{}',now(),now())`,
	} {
		_, err := srv.db.NewRaw(statement).Exec(t.Context())
		require.NoError(t, err)
	}
	s := workflowReplyTest{mcpTestServer: srv, actions: newTestWorkflowActions(srv.handler.publicationHandler())}
	s.addRun(t, replyRunID)
	s.input = workflows.EffectRequest{
		Kind: workflows.KindReply, WorkflowID: replyWorkflowID, RunID: replyRunID, StepID: "reply", ExpiresAt: now.Add(time.Hour),
		Authority: workspaceaccess.StoredAuthority{UserID: "user-1", WorkspaceID: "ws-1", OrganizationID: "organization-1", AssuredAt: now},
		Inputs:    map[string]any{"rendition_id": "rendition-live", "text": "More detail", "run_at": now.Format(time.RFC3339Nano)},
	}
	return s
}

func (s workflowReplyTest) addRun(t *testing.T, id string) {
	t.Helper()
	_, err := s.db.NewRaw(`INSERT INTO workflow_runs(id,workflow_id,workspace_id,workflow_name,workflow_revision,mode,state,definition_json,authority_json,source_json,remaining_json,created_at,updated_at)
		VALUES(?,?,'ws-1','Follow up',1,'live','running','{}','{}','{}','[]',now(),now())`, id, replyWorkflowID).Exec(t.Context())
	require.NoError(t, err)
}

func (s workflowReplyTest) run(t *testing.T) workflows.EffectResult {
	t.Helper()
	result, err := s.actions.Execute(t.Context(), s.input)
	require.NoError(t, err)
	return result
}

// queued returns the effect as the engine repeats it once the reply is queued.
func (s workflowReplyTest) queued(t *testing.T) workflowReplyTest {
	t.Helper()
	first := s.run(t)
	require.True(t, first.Pending)
	s.input.Previous = first.Output
	return s
}

func (s workflowReplyTest) change(t *testing.T, statement string) {
	t.Helper()
	_, err := s.db.NewRaw(statement).Exec(t.Context())
	require.NoError(t, err)
}

func (s workflowReplyTest) jobs(t *testing.T) []models.Job {
	t.Helper()
	var jobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&jobs).Where("scope_id = ?", pipelinePublicationID).Order("id").Scan(t.Context()))
	return jobs
}

func (s workflowReplyTest) setJob(t *testing.T, status, lastError string, runAt time.Time) {
	t.Helper()
	result, err := s.db.NewUpdate().Model((*models.Job)(nil)).Set("status = ?, last_error = ?, run_at = ?", status, lastError, runAt).Where("scope_id = ?", pipelinePublicationID).Exec(t.Context())
	require.NoError(t, err)
	count, err := result.RowsAffected()
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
}

func TestWorkflowReplyWaitsForTheNetworkAndQueuesOnce(t *testing.T) {
	t.Parallel()
	s := newWorkflowReplyTest(t)
	first := s.run(t)
	jobs := s.jobs(t)
	require.Len(t, jobs, 1)
	require.True(t, first.Pending, "a queued reply is not a sent one")
	require.Equal(t, map[string]any{"rendition_id": "rendition-live", "job_id": jobs[0].ID, "status": "queued"}, first.Output)

	for name, step := range map[string]struct {
		runAt    time.Duration
		min, max time.Duration
	}{
		"due now":              {0, 10 * time.Second, 10 * time.Second},
		"again in six minutes": {6 * time.Minute, 5 * time.Minute, 6 * time.Minute},
		"again in three hours": {3 * time.Hour, 15 * time.Minute, 15 * time.Minute},
	} {
		s.setJob(t, jobregistry.StatusPending, "", time.Now().UTC().Add(step.runAt))
		waiting := s.run(t)
		require.True(t, waiting.Pending, name)
		require.GreaterOrEqual(t, waiting.RetryAfter, step.min, name)
		require.LessOrEqual(t, waiting.RetryAfter, step.max, name)
	}
	s.setJob(t, jobregistry.StatusProcessing, "", time.Now().UTC())
	require.True(t, s.run(t).Pending)

	s.setJob(t, jobregistry.StatusCompleted, "", time.Now().UTC())
	sent := s.run(t)
	require.False(t, sent.Pending)
	require.False(t, sent.Stop)
	require.Equal(t, "published", sent.Output["status"])
	require.Len(t, s.jobs(t), 1, "looking again must never send a second reply")
}

// A job can fail after the network took the reply, or without knowing whether it
// did. Calling that a plain failure would have someone send it twice.
func TestWorkflowReplyThatFailsSaysWhatTheNetworkHas(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct{ attempt, status, message string }{
		"never sent":      {"", "failed", "Reconnect this account."},
		"refused":         {"definite_failure", "failed", "Reconnect this account."},
		"not sent yet":    {"prepared", "failed", "Reconnect this account."},
		"being sent":      {"sending", "unconfirmed", "this reply may already be live; check the post before you send it again"},
		"never confirmed": {"ambiguous", "unconfirmed", "this reply may already be live; check the post before you send it again"},
		"already live":    {"accepted", "published", ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := newWorkflowReplyTest(t).queued(t)
			if tc.attempt != "" {
				seedPipelineAttempt(t, s.db, "attempt", s.jobs(t)[0].ID, "rendition-live", tc.attempt)
			}
			s.setJob(t, jobregistry.StatusFailed, "Reconnect this account.", time.Now().UTC())
			result, err := s.actions.Execute(t.Context(), s.input)
			require.Equal(t, tc.status, result.Output["status"])
			require.False(t, result.Pending)
			if tc.message == "" {
				require.NoError(t, err)
			} else {
				require.EqualError(t, err, tc.message)
			}
			require.Len(t, s.jobs(t), 1)
		})
	}
}

func TestWorkflowReplySkipsWhatCannotTakeOne(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		change string
		reason string
	}{
		"network without replies":           {`UPDATE social_accounts SET platform = 'tiktok' WHERE id = 'account-1'`, "OpenPost can't reply from this TikTok account."},
		"network with comment replies only": {`UPDATE social_accounts SET platform = 'instagram' WHERE id = 'account-1'`, "Instagram takes replies only under a comment."},
		"post removed before it":            {`DELETE FROM publications WHERE id = '` + pipelinePublicationID + `'`, "This post is no longer in OpenPost."},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := newWorkflowReplyTest(t)
			_, err := s.db.NewRaw(tc.change).Exec(t.Context())
			require.NoError(t, err)
			result := s.run(t)
			require.True(t, result.Stop)
			require.Equal(t, map[string]any{"rendition_id": "rendition-live", "status": "skipped", "reason": tc.reason}, result.Output)
			require.Empty(t, s.jobs(t))
		})
	}
}

// Someone can remove the post at any moment. What the network already has stays
// the truth, and a reply that left the queue with its post is no mistake.
func TestWorkflowReplyWhosePostIsRemoved(t *testing.T) {
	t.Parallel()
	const removePost = `DELETE FROM publications WHERE id = '` + pipelinePublicationID + `'`
	const gone = "This post is no longer in OpenPost."

	t.Run("after the reply went out", func(t *testing.T) {
		t.Parallel()
		s := newWorkflowReplyTest(t).queued(t)
		s.setJob(t, jobregistry.StatusCompleted, "", time.Now().UTC())
		s.change(t, removePost)
		require.Equal(t, "published", s.run(t).Output["status"])
	})
	t.Run("after the reply went out, before the run noted it", func(t *testing.T) {
		t.Parallel()
		s := newWorkflowReplyTest(t)
		s.run(t)
		s.setJob(t, jobregistry.StatusCompleted, "", time.Now().UTC())
		s.change(t, removePost)
		require.Equal(t, "published", s.run(t).Output["status"])
	})
	t.Run("together with its queued reply", func(t *testing.T) {
		t.Parallel()
		s := newWorkflowReplyTest(t).queued(t)
		s.change(t, `DELETE FROM jobs`)
		s.change(t, removePost)
		result := s.run(t)
		require.True(t, result.Stop)
		require.Equal(t, gone, result.Output["reason"])
	})
	t.Run("while the reply is being queued", func(t *testing.T) {
		t.Parallel()
		s := newWorkflowReplyTest(t)
		publications := s.handler.publicationHandler()
		publications.beforeQueueTransaction = func(context.Context) error { s.change(t, removePost); return nil }
		s.actions = newTestWorkflowActions(publications)
		result := s.run(t)
		require.True(t, result.Stop)
		require.Equal(t, gone, result.Output["reason"])
		require.Empty(t, s.jobs(t))
	})
}

// Finished jobs are not kept forever. What was written to the network is.
func TestWorkflowReplyWhoseJobIsGone(t *testing.T) {
	t.Parallel()
	const neverSent = "this reply left the queue before it was sent"
	for name, tc := range map[string]struct{ attempt, status, message string }{
		"never sent":      {"", "failed", neverSent},
		"refused":         {"definite_failure", "failed", neverSent},
		"never confirmed": {"ambiguous", "unconfirmed", "this reply may already be live; check the post before you send it again"},
		"live":            {"accepted", "published", ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := newWorkflowReplyTest(t).queued(t)
			if tc.attempt != "" {
				seedPipelineAttempt(t, s.db, "attempt", s.jobs(t)[0].ID, "rendition-live", tc.attempt)
			}
			s.change(t, `DELETE FROM jobs`)
			result, err := s.actions.Execute(t.Context(), s.input)
			require.Equal(t, tc.status, result.Output["status"])
			if tc.message == "" {
				require.NoError(t, err)
			} else {
				require.EqualError(t, err, tc.message)
			}
		})
	}
}

func (s workflowReplyTest) stop(ctx context.Context, runID string) error {
	return organizationguard.WithWorkspace(ctx, s.db, "ws-1", func(ctx context.Context, tx bun.IDB) error {
		return s.actions.(workflows.ReplyStopper).StopReplies(ctx, tx, "ws-1", "", runID)
	})
}

func TestCancellingAWorkflowTakesBackOnlyRepliesThatHaveNotGoneOut(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		change string
		left   bool
	}{
		"still queued":                    {"", false},
		"taken by a worker, not sent yet": {`UPDATE jobs SET status = 'processing'; UPDATE provider_write_attempts SET status = 'prepared'`, false},
		"being sent":                      {`UPDATE jobs SET status = 'processing'`, true},
		"the network may have it already": {`UPDATE provider_write_attempts SET status = 'ambiguous'`, true},
		"refused once, waiting to repeat": {`UPDATE provider_write_attempts SET status = 'definite_failure'`, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := newWorkflowReplyTest(t)
			s.run(t)
			mine := s.jobs(t)
			require.Len(t, mine, 1)
			if tc.change != "" {
				seedPipelineAttempt(t, s.db, "attempt", mine[0].ID, "rendition-live", "sending")
				_, err := s.db.NewRaw(tc.change).Exec(t.Context())
				require.NoError(t, err)
			}
			s.addRun(t, "another-run")
			other := s.input
			other.RunID = "another-run"
			_, err := s.actions.Execute(t.Context(), other)
			require.NoError(t, err)

			require.NoError(t, s.stop(t.Context(), replyRunID))
			require.Equal(t, tc.left, pipelineJobExists(t, s.db, mine[0].ID))
			require.Len(t, s.jobs(t), map[bool]int{true: 2, false: 1}[tc.left], "another run keeps its reply")
		})
	}
}

// Cancelling can meet the worker right at its write. Whoever locks the job first
// decides, and the other one sees it.
func TestCancellingMeetsAWorkerThatIsAboutToSend(t *testing.T) {
	t.Parallel()
	s := newWorkflowReplyTest(t).queued(t)
	job := s.jobs(t)[0]
	seedPipelineAttempt(t, s.db, "attempt", job.ID, "rendition-live", "prepared")
	s.change(t, `UPDATE jobs SET status = 'processing'`)

	worker, err := s.db.BeginTx(t.Context(), nil)
	require.NoError(t, err)
	defer func() { _ = worker.Rollback() }()
	_, err = worker.NewRaw(`UPDATE jobs SET id = id WHERE id = ? AND status = 'processing'`, job.ID).Exec(t.Context())
	require.NoError(t, err)
	stopped := make(chan error, 1)
	go func() { stopped <- s.stop(context.WithoutCancel(t.Context()), replyRunID) }()
	require.Eventually(t, func() bool {
		var waiting int
		err := s.db.NewRaw(`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).Scan(t.Context(), &waiting)
		return err == nil && waiting == 1
	}, 10*time.Second, 20*time.Millisecond, "cancelling waits for the worker")
	_, err = worker.NewRaw(`UPDATE provider_write_attempts SET status = 'sending' WHERE id = 'attempt'`).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, worker.Commit())
	require.NoError(t, <-stopped)
	require.True(t, pipelineJobExists(t, s.db, job.ID), "the worker was first, so its result is still recorded")
}

// replyRuns sends the reply as the only step of a workflow in the real engine.
type replyRuns struct {
	workflowReplyTest
	service *workflows.Service
	actor   workspaceaccess.ActorFacts
}

func newReplyRuns(t *testing.T) replyRuns {
	t.Helper()
	s := replyRuns{workflowReplyTest: newWorkflowReplyTest(t), actor: workspaceaccess.ActorFacts{UserID: "user-1", SessionID: "session"}}
	now := time.Now().UTC()
	_, err := s.db.NewInsert().Model(&models.UserSession{ID: "session", UserID: "user-1", CreatedAt: now, LastUsedAt: now, ExpiresAt: now.Add(time.Hour)}).Exec(t.Context())
	require.NoError(t, err)
	s.actions = NewWorkflowActionsWithEngagement(s.handler.publicationHandler(), nil, nil, engagement.NewService(s.db, nil, nil))
	s.service = workflows.NewService(s.db, s.actions, servicecrypto.NewTokenEncryptor("workflow-test"))
	return s
}

// start returns a run that waits for its queued reply.
func (s replyRuns) start(t *testing.T) workflows.Run {
	t.Helper()
	saved, err := s.service.Save(t.Context(), s.actor, "ws-1", "", workflows.SaveRequest{Name: "Follow up", Definition: workflows.Definition{
		Schema: workflows.SchemaVersion, Source: workflows.Source{Kind: "manual"},
		Steps: []workflows.Step{{ID: "reply", Kind: workflows.KindReply, Inputs: map[string]workflows.Value{"rendition_id": {Literal: "rendition-live"}, "text": {Literal: "More detail"}}}},
	}})
	require.NoError(t, err)
	run, err := s.service.Start(t.Context(), s.actor, "ws-1", saved.ID, workflows.ModeLive, map[string]any{}, saved.Revision)
	require.NoError(t, err)
	run = s.advance(t, run.ID)
	require.Equal(t, workflows.StateWaiting, run.State)
	return run
}

// advance lets a worker take the run once more, whenever that is due.
func (s replyRuns) advance(t *testing.T, id string) workflows.Run {
	t.Helper()
	s.change(t, `UPDATE workflow_runs SET wake_at = NULL, lease_until = NULL WHERE id = '`+id+`'`)
	require.NoError(t, s.service.HandleJob(t.Context(), jobregistry.TypeWorkflowRun, mustJSON(map[string]string{"run_id": id})))
	run, err := s.service.GetRun(t.Context(), s.actor, "ws-1", id)
	require.NoError(t, err)
	return run
}

// failAround ends a run while its reply is under way, because its owner may not
// run workflows for a moment.
func (s replyRuns) failAround(t *testing.T, id string) {
	t.Helper()
	s.change(t, `UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = 'ws-1'`)
	require.Equal(t, workflows.StateFailed, s.advance(t, id).State)
	s.change(t, `UPDATE workspace_members SET role = 'admin' WHERE workspace_id = 'ws-1'`)
}

func (s replyRuns) retry(t *testing.T, id string) workflows.Run {
	t.Helper()
	run, err := s.service.Retry(t.Context(), s.actor, "ws-1", id, workflows.RetryFromFailedStep)
	require.NoError(t, err)
	return s.advance(t, run.ID)
}

// A run can fail while its reply is under way. A retry follows that reply, and
// sends one of its own only where the first certainly never went out.
func TestRetryingARunNeverSendsItsReplyTwice(t *testing.T) {
	t.Parallel()
	const waiting, succeeded, failed = workflows.StateWaiting, workflows.StateSucceeded, workflows.StateFailed
	for name, tc := range map[string]struct {
		job, attempt string
		// The worker stopped before it noted the reply in the run.
		unnoted       bool
		state, status string
		replies       int
		followed      bool
	}{
		"published":                       {job: jobregistry.StatusCompleted, state: succeeded, status: "published", replies: 1, followed: true},
		"published and never noted":       {job: jobregistry.StatusCompleted, unnoted: true, state: succeeded, status: "published", replies: 1, followed: true},
		"taken, then its worker stopped":  {job: jobregistry.StatusFailed, attempt: "accepted", state: succeeded, status: "published", replies: 1, followed: true},
		"being sent":                      {job: jobregistry.StatusProcessing, attempt: "sending", state: waiting, status: "queued", replies: 1, followed: true},
		"never confirmed":                 {job: jobregistry.StatusFailed, attempt: "ambiguous", state: failed, status: "unconfirmed", replies: 1, followed: true},
		"refused":                         {job: jobregistry.StatusFailed, attempt: "definite_failure", state: waiting, status: "queued", replies: 2},
		"still in the queue":              {job: jobregistry.StatusPending, state: waiting, status: "queued", replies: 1},
		"refused once, waiting to repeat": {job: jobregistry.StatusPending, attempt: "definite_failure", state: waiting, status: "queued", replies: 1},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := newReplyRuns(t)
			run := s.start(t)
			first := s.jobs(t)[0].ID
			if tc.attempt != "" {
				seedPipelineAttempt(t, s.db, "attempt", first, "rendition-live", tc.attempt)
			}
			s.setJob(t, tc.job, "X refused this reply.", time.Now().UTC().Add(time.Hour))
			s.failAround(t, run.ID)
			if tc.unnoted {
				s.change(t, `UPDATE workflow_runs SET results_json = jsonb_set(results_json, '{0,output}', '{}') WHERE id = '`+run.ID+`'`)
			}

			retried := s.retry(t, run.ID)
			require.Equal(t, tc.state, retried.State, retried.Error)
			require.Equal(t, tc.status, retried.Steps[0].Output["status"])
			require.Len(t, s.jobs(t), tc.replies)
			require.Equal(t, tc.followed, retried.Steps[0].Output["job_id"] == first)
		})
	}
}

// Someone who was told to look at the post decides that the reply is missing.
func TestAnUnconfirmedReplyIsSentAgainOnlyOnPurpose(t *testing.T) {
	t.Parallel()
	s := newReplyRuns(t)
	run := s.start(t)
	first := s.jobs(t)[0].ID
	seedPipelineAttempt(t, s.db, "attempt", first, "rendition-live", "ambiguous")
	s.setJob(t, jobregistry.StatusFailed, "connection reset", time.Now().UTC())
	s.failAround(t, run.ID)

	told := s.retry(t, run.ID)
	require.Equal(t, workflows.StateFailed, told.State)
	require.Equal(t, "this reply may already be live; check the post before you send it again", told.Error)
	require.Len(t, s.jobs(t), 1)

	again := s.retry(t, told.ID)
	require.Equal(t, workflows.StateWaiting, again.State)
	require.NotEqual(t, first, again.Steps[0].Output["job_id"])
	require.Len(t, s.jobs(t), 2)
}

// The network can confirm a reply after someone was told to look at the post.
func TestAReplyThatIsConfirmedLaterIsNotSentAgain(t *testing.T) {
	t.Parallel()
	s := newReplyRuns(t)
	run := s.start(t)
	first := s.jobs(t)[0].ID
	seedPipelineAttempt(t, s.db, "attempt", first, "rendition-live", "ambiguous")
	s.setJob(t, jobregistry.StatusFailed, "connection reset", time.Now().UTC())
	s.failAround(t, run.ID)
	told := s.retry(t, run.ID)
	require.Equal(t, "unconfirmed", told.Steps[0].Output["status"])

	s.change(t, `UPDATE provider_write_attempts SET status = 'accepted'`)
	again := s.retry(t, told.ID)
	require.Equal(t, workflows.StateSucceeded, again.State, again.Error)
	require.Equal(t, first, again.Steps[0].Output["job_id"])
	require.Len(t, s.jobs(t), 1)
}

func TestARetryOfARetryFollowsTheSameReply(t *testing.T) {
	t.Parallel()
	s := newReplyRuns(t)
	run := s.start(t)
	first := s.jobs(t)[0].ID
	seedPipelineAttempt(t, s.db, "attempt", first, "rendition-live", "sending")
	s.setJob(t, jobregistry.StatusProcessing, "", time.Now().UTC())
	s.failAround(t, run.ID)
	second := s.retry(t, run.ID)
	s.failAround(t, second.ID)

	s.setJob(t, jobregistry.StatusCompleted, "", time.Now().UTC())
	third := s.retry(t, second.ID)
	require.Equal(t, workflows.StateSucceeded, third.State, third.Error)
	require.Equal(t, first, third.Steps[0].Output["job_id"])
	require.Len(t, s.jobs(t), 1)
}

// Not parallel: the plan rule is on for the whole process while this runs.
func TestARunIsCancelledWithoutAPlan(t *testing.T) {
	s := newReplyRuns(t)
	run := s.start(t)
	workspaceaccess.RequirePlans(true)
	t.Cleanup(func() { workspaceaccess.RequirePlans(false) })
	cancelled, err := s.service.Cancel(t.Context(), s.actor, "ws-1", run.ID, run.Revision)
	require.NoError(t, err)
	require.Equal(t, workflows.StateCancelled, cancelled.State)
	require.Empty(t, s.jobs(t), "its reply is taken back")
}

func TestACancelledRunCannotQueueItsReply(t *testing.T) {
	t.Parallel()
	s := newWorkflowReplyTest(t)
	_, err := s.db.NewRaw(`UPDATE workflow_runs SET state = 'cancelled' WHERE id = ?`, replyRunID).Exec(t.Context())
	require.NoError(t, err)
	_, err = s.actions.Execute(t.Context(), s.input)
	require.ErrorIs(t, err, workflows.ErrCancelled)
	require.Empty(t, s.jobs(t))
}

func TestReplyIsRefusedBeforeItIsQueuedWhereTheNetworkTakesNone(t *testing.T) {
	t.Parallel()
	s := newWorkflowReplyTest(t)
	_, err := s.db.NewRaw(`UPDATE social_accounts SET platform = 'instagram' WHERE id = 'account-1'`).Exec(t.Context())
	require.NoError(t, err)
	handler := s.handler.publicationHandler()
	handler.auth = testAuthenticator{}
	server := echo.New()
	handler.RegisterRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")))
	refused := publicationApplicationRequest(t.Context(), t, server, http.MethodPost, "/api/v1/renditions/rendition-live/reply", map[string]any{"body": "More detail"})
	require.Equal(t, http.StatusBadRequest, refused.Code, refused.Body.String())
	require.Contains(t, refused.Body.String(), `"code":"reply_unavailable"`)
	require.Contains(t, refused.Body.String(), "Instagram takes replies only under a comment.")

	tool := mcpCallToolResult(t, s.mcpTestServer, "reply", "reply_to_variant", map[string]any{"variant_id": "rendition-live", "body": "More detail"})
	require.Equal(t, "Instagram takes replies only under a comment.", mcpErrorMessage(t, tool))
	require.Empty(t, s.jobs(t))

	taken := publicationApplicationRequest(t.Context(), t, server, http.MethodPost, "/api/v1/renditions/rendition-live/reply", map[string]any{"body": "Thanks", "parent_id": "comment-7"})
	require.Equal(t, http.StatusOK, taken.Code, taken.Body.String())
	require.Len(t, s.jobs(t), 1)
}

func TestTurningOnAFollowUpNeedsAnAccountThatTakesReplies(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	_, err := db.NewInsert().Model(&models.SocialAccount{
		ID: "tiktok", WorkspaceID: "ws", Slug: "tiktok-person", Platform: "tiktok", AccountID: "tiktok-1",
		AccessTokenEnc: []byte("secret"), IsActive: true, CreatedAt: time.Now().UTC(),
	}).Exec(t.Context())
	require.NoError(t, err)
	service := workflows.NewService(db, newTestWorkflowActions(NewPublicationHandler(db, workflowSession{}, nil)), servicecrypto.NewTokenEncryptor("workflow-test"))
	actor := workspaceaccess.ActorFacts{UserID: "user", SessionID: "session"}

	published := workflows.Value{Reference: "source.rendition_id"}
	reply := func(post workflows.Value) workflows.Step {
		return workflows.Step{ID: "reply", Kind: workflows.KindReply, Inputs: map[string]workflows.Value{"rendition_id": post, "text": {Literal: "More detail"}}}
	}
	onlyLaunches := workflows.Step{ID: "launch", Kind: workflows.KindCondition, Inputs: map[string]workflows.Value{
		"left": {Reference: "source.body"}, "operator": {Literal: "contains"}, "right": {Literal: "launch"},
	}, Then: []workflows.Step{reply(workflows.Value{Literal: "{{source.rendition_id}}"})}}
	for name, tc := range map[string]struct {
		accounts []string
		step     workflows.Step
		refused  bool
	}{
		"no account takes replies":       {[]string{"tiktok"}, reply(published), true},
		"the post named in brackets":     {[]string{"tiktok"}, reply(workflows.Value{Reference: `source["rendition_id"]`}), true},
		"the post named by its event ID": {[]string{"tiktok"}, reply(workflows.Value{Literal: "{{ source.id }}"}), true},
		"the reply is inside a branch":   {[]string{"tiktok"}, onlyLaunches, true},
		"one account takes replies":      {[]string{"tiktok", "account"}, reply(published), false},
		"every account":                  {nil, reply(published), false},
		"the reply goes to another post": {[]string{"tiktok"}, reply(workflows.Value{Literal: "launch-post"}), false},
	} {
		definition := workflows.Definition{Schema: workflows.SchemaVersion, Source: workflows.Source{Kind: "rendition_published", AccountIDs: tc.accounts}, Steps: []workflows.Step{tc.step}}
		saved, err := service.Save(t.Context(), actor, "ws", "", workflows.SaveRequest{Name: name, Definition: definition})
		require.NoError(t, err, name)
		turnedOn, err := service.Publish(t.Context(), actor, "ws", saved.ID, saved.Revision)
		if tc.refused {
			require.ErrorIs(t, err, workflows.ErrInvalid, name)
			require.ErrorContains(t, err, "none of these accounts can send a reply", name)
			continue
		}
		require.NoError(t, err, name)
		require.True(t, turnedOn.Enabled, name)
	}
}
