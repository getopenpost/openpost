package editoragent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/pgnotify/pgnotifytest"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// requestsTable appears in the first query of a long-poll or wait that looks
// for its request. Once that query returns, only a wake-up shows later changes.
const requestsTable = "editor_agent_requests"

func registerVideo(t *testing.T, relay *Relay, in RegisterInput) *Session {
	t.Helper()
	if in.ProjectID == "" {
		in.ProjectID = "project"
	}
	in.EditorKind = "video"
	session, err := relay.Register(context.Background(), "workspace", workspaceaccess.ActorFacts{UserID: "editor", SessionID: "editor-session"}, in)
	if err != nil {
		t.Fatal(err)
	}
	return session
}

// The editor's long-poll and the agent's enqueue run in different server
// processes, each with its own pool.
func TestRelayLongPollWakesWhenAnotherProcessEnqueues(t *testing.T) {
	ctx := context.Background()
	url := testdb.NewURL(t)
	editorDB := testdb.Open(t, url)
	pgnotifytest.Attach(t, editorDB, url)
	agentDB := testdb.Open(t, url)
	seedRelayFixtures(t, agentDB)
	relay := NewRelay(editorDB)
	agentRelay := NewRelay(agentDB)
	session := registerVideo(t, relay, RegisterInput{})
	type leased struct {
		request *Request
		err     error
		elapsed time.Duration
	}
	done := make(chan leased, 1)
	queueRead := testdb.AfterQuery(editorDB, requestsTable)
	started := time.Now()
	go func() {
		request, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 10*time.Second)
		done <- leased{request, err, time.Since(started)}
	}()
	select {
	case <-queueRead:
	case got := <-done:
		t.Fatalf("long poll returned before anything was queued: %v, %#v", got.err, got.request)
	}
	request, err := agentRelay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "key", "video_edit", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-done:
		if got.err != nil || got.request == nil || got.request.ID != request.ID {
			t.Fatalf("long poll did not deliver the request: %v, %#v", got.err, got.request)
		}
		// The queue was empty when the poll read it, so without a notification
		// only the safety re-check would find the request.
		if got.elapsed >= safetyRecheck {
			t.Fatalf("long poll took %v, no sooner than its safety re-check", got.elapsed)
		}
	case <-time.After(2 * safetyRecheck):
		t.Fatal("long poll did not wake")
	}
}

type heartbeatQueries struct{ checks int }

func (q *heartbeatQueries) BeforeQuery(ctx context.Context, event *bun.QueryEvent) context.Context {
	if strings.Contains(event.Query, "user_sessions") {
		q.checks++
	}
	return ctx
}
func (*heartbeatQueries) AfterQuery(context.Context, *bun.QueryEvent) {}

func TestRelayLongPollReturnsEmptyAtDeadline(t *testing.T) {
	counter := new(heartbeatQueries)
	relay := NewRelay(relayTestDB(t).WithQueryHook(counter))
	session := registerVideo(t, relay, RegisterInput{})
	started := time.Now()
	request, err := relay.LeaseNext(context.Background(), session.ID, "editor", session.Epoch, 100*time.Millisecond)
	if err != nil || request != nil {
		t.Fatalf("empty queue must return nil: %v, %#v", err, request)
	}
	require.Equal(t, 1, counter.checks, "an empty queue should only authenticate the browser at poll start")
	if elapsed := time.Since(started); elapsed < 90*time.Millisecond || elapsed > 3*time.Second {
		t.Fatalf("long poll lasted %v", elapsed)
	}
}

func TestRelayWaitWakesWhenRequestIsAnswered(t *testing.T) {
	ctx := context.Background()
	relay := NewRelay(relayTestDB(t))
	session := registerVideo(t, relay, RegisterInput{})
	request, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "key", "video_edit", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 0); err != nil {
		t.Fatal(err)
	}
	type waited struct {
		request *Request
		err     error
		elapsed time.Duration
	}
	done := make(chan waited, 1)
	requestRead := testdb.AfterQuery(relay.db, requestsTable)
	started := time.Now()
	go func() {
		got, err := relay.Wait(ctx, request.ID, "workspace", "caller", 10*time.Second)
		done <- waited{got, err, time.Since(started)}
	}()
	select {
	case <-requestRead:
	case got := <-done:
		t.Fatalf("wait returned before the request was answered: %v, %#v", got.err, got.request)
	}
	if err := relay.Respond(ctx, session.ID, "editor", session.Epoch, request.ID, json.RawMessage(`{"ok":true}`), json.RawMessage(`{}`), nil); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-done:
		if got.err != nil || got.request.Status != "completed" {
			t.Fatalf("wait did not see completion: %v, %#v", got.err, got.request)
		}
		// The request was unanswered when the wait read it, so without a
		// notification only the safety re-check would see the answer.
		if got.elapsed >= safetyRecheck {
			t.Fatalf("wait took %v, no sooner than its safety re-check", got.elapsed)
		}
	case <-time.After(2 * safetyRecheck):
		t.Fatal("wait did not wake")
	}
}

func TestRelayTabReuseKeepsSessionRotatesEpochAndKeepsQueue(t *testing.T) {
	ctx := context.Background()
	relay := NewRelay(relayTestDB(t))
	first := registerVideo(t, relay, RegisterInput{ProjectID: "one", ProjectName: "One", Storage: "local", Revision: "r1", TabID: "tab"})
	other := registerVideo(t, relay, RegisterInput{ProjectID: "one", TabID: "other-tab"})
	if other.ID == first.ID {
		t.Fatal("different tabs must get different sessions")
	}
	queued, err := relay.Enqueue(ctx, first, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "queued", "video_edit", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	waiting, err := relay.Enqueue(ctx, first, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "waiting", "video_edit", json.RawMessage(`{"a":1}`))
	if err != nil {
		t.Fatal(err)
	}
	if leased, err := relay.LeaseNext(ctx, first.ID, "editor", first.Epoch, 0); err != nil || leased.ID != queued.ID {
		t.Fatalf("lease: %v, %#v", err, leased)
	}
	second := registerVideo(t, relay, RegisterInput{ProjectID: "two", ProjectName: "Two", Storage: "cloud", Revision: "r2", TabID: "tab"})
	if second.ID != first.ID || second.Epoch == first.Epoch || second.ProjectID != "two" || second.ProjectName != "Two" || second.Storage != "cloud" || second.Revision != "r2" {
		t.Fatalf("tab reuse mismatch: %#v", second)
	}
	if _, err := relay.LeaseNext(ctx, first.ID, "editor", first.Epoch, 0); !errors.Is(err, ErrSessionUnavailable) {
		t.Fatalf("old epoch must be rejected: %v", err)
	}
	next, err := relay.LeaseNext(ctx, second.ID, "editor", second.Epoch, 0)
	if err != nil || next == nil || next.ID != waiting.ID {
		t.Fatalf("queued request must reach the new epoch: %v, %#v", err, next)
	}
	interrupted, err := relay.GetRequest(ctx, queued.ID, "workspace", "caller")
	if err != nil || interrupted.Status != "indeterminate" {
		t.Fatalf("request leased by the old project must be indeterminate: %v, %#v", err, interrupted)
	}
	// An expired session of the same tab is reused as well.
	relay.now = func() time.Time { return time.Now().Add(sessionLifetime + time.Minute) }
	third := registerVideo(t, relay, RegisterInput{ProjectID: "three", TabID: "tab"})
	if third.ID != first.ID {
		t.Fatalf("expired tab session must be reused: %#v", third)
	}
	listed, err := relay.List(ctx, "workspace")
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || listed[0].ID != first.ID {
		t.Fatalf("only the live session may be listed: %#v", listed)
	}
}

func TestRelayCancelledLongPollShortensSessionLifetime(t *testing.T) {
	relay := NewRelay(relayTestDB(t))
	session := registerVideo(t, relay, RegisterInput{})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	queueRead := testdb.AfterQuery(relay.db, requestsTable)
	go func() {
		_, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 10*time.Second)
		done <- err
	}()
	select {
	case <-queueRead:
	case err := <-done:
		t.Fatalf("long poll returned before it was cancelled: %v", err)
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected cancellation, got %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("long poll ignored cancellation")
	}
	active, err := relay.ActiveSession(context.Background(), session.ID, "workspace")
	if err != nil {
		t.Fatal(err)
	}
	if remaining := time.Until(active.ExpiresAt); remaining > disconnectedSessionLifetime+time.Second {
		t.Fatalf("session still lives %v after the poll disconnected", remaining)
	}
	// A reconnecting poll restores the normal lifetime.
	if _, err := relay.LeaseNext(context.Background(), session.ID, "editor", session.Epoch, 0); err != nil {
		t.Fatal(err)
	}
	active, err = relay.ActiveSession(context.Background(), session.ID, "workspace")
	if err != nil || time.Until(active.ExpiresAt) < sessionLifetime-5*time.Second {
		t.Fatalf("reconnect must restore lifetime: %v, %#v", err, active)
	}
}

func TestRelayRespondStateUpdatesSessionMetadata(t *testing.T) {
	ctx := context.Background()
	relay := NewRelay(relayTestDB(t))
	session := registerVideo(t, relay, RegisterInput{ProjectName: "Before", Revision: "r1", TabID: "private-tab"})
	request, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "key", "video_edit", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 0); err != nil {
		t.Fatal(err)
	}
	state := &SessionState{Revision: "r2", ProjectName: "After"}
	if err := relay.Respond(ctx, session.ID, "editor", session.Epoch, request.ID, json.RawMessage(`{}`), json.RawMessage(`{}`), state); err != nil {
		t.Fatal(err)
	}
	listed, err := relay.List(ctx, "workspace")
	if err != nil || len(listed) != 1 {
		t.Fatalf("list: %v, %#v", err, listed)
	}
	got := listed[0]
	if got.Revision != "r2" || got.ProjectName != "After" || got.LastActivityAt == nil {
		t.Fatalf("state not applied: %#v", got)
	}
	encoded, _ := json.Marshal(got)
	for _, secret := range []string{"epoch", "tab_id", session.Epoch, "private-tab"} {
		if strings.Contains(string(encoded), secret) {
			t.Fatalf("session JSON leaks %q: %s", secret, encoded)
		}
	}
}

func TestRelaySkipsRefusedCaller(t *testing.T) {
	ctx, db := t.Context(), relayTestDB(t)
	relay := NewRelay(db)
	session := registerVideo(t, relay, RegisterInput{})
	first, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "first", "video_edit", json.RawMessage(`{}`))
	require.NoError(t, err)
	next, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "editor", SessionID: "editor-session"}, workspaceaccess.LevelEdit, "second", "video_edit", json.RawMessage(`{}`))
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "UPDATE user_sessions SET revoked_at=now() WHERE user_id='caller'")
	require.NoError(t, err)
	sub := relay.subscribe("r:" + first.ID)
	defer sub.Close()
	got, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 0)
	require.NoError(t, err)
	require.NotNil(t, got)
	require.Equal(t, next.ID, got.ID)
	select {
	case <-sub.C:
	case <-time.After(2 * time.Second):
		t.Fatal("no notification for the refused request")
	}
	failed, err := relay.GetRequest(ctx, first.ID, "workspace", "caller")
	require.NoError(t, err)
	require.Equal(t, "failed", failed.Status)
	require.JSONEq(t, `{"code":"access_denied"}`, string(failed.Error))
}

func TestRelayRechecksEditorWhenWorkArrives(t *testing.T) {
	ctx, db := t.Context(), relayTestDB(t)
	relay := NewRelay(db)
	session := registerVideo(t, relay, RegisterInput{})
	waiting := testdb.AfterQuery(db, requestsTable)
	done := make(chan error, 1)
	go func() {
		_, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 5*time.Second)
		done <- err
	}()
	select {
	case <-waiting:
	case err := <-done:
		t.Fatalf("poll stopped before first read: %v", err)
	}
	_, err := db.ExecContext(ctx, "UPDATE user_sessions SET revoked_at=now() WHERE user_id='editor'")
	require.NoError(t, err)
	queued, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "first", "video_edit", json.RawMessage(`{}`))
	require.NoError(t, err)
	require.ErrorIs(t, <-done, ErrSessionUnavailable)
	stored, err := relay.GetRequest(ctx, queued.ID, "workspace", "caller")
	require.NoError(t, err)
	require.Equal(t, "queued", stored.Status)
}
