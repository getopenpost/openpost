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
	"github.com/uptrace/bun"
)

func relayTestDB(t *testing.T) *bun.DB {
	t.Helper()
	db := pgnotifytest.New(t)
	seedRelayFixtures(t, db)
	return db
}

func seedRelayFixtures(t *testing.T, db *bun.DB) {
	t.Helper()
	for _, statement := range []string{
		"INSERT INTO users (id, email) VALUES ('editor', 'editor@example.test'), ('caller', 'caller@example.test')",
		"INSERT INTO workspaces (id, name) VALUES ('workspace', 'Workspace')",
		"INSERT INTO user_sessions (id,user_id,expires_at) VALUES ('editor-session','editor',now()+interval '1 hour'),('caller-session','caller',now()+interval '1 hour')",
		"INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ('workspace','caller','editor'),('workspace','editor','editor')",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRelayDeliversOneIdempotentRequestToAuthorizedBrowser(t *testing.T) {
	ctx := context.Background()
	relay := NewRelay(relayTestDB(t))
	session, err := relay.Register(ctx, "workspace", workspaceaccess.ActorFacts{UserID: "editor", SessionID: "editor-session"}, RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	arguments := json.RawMessage(`{"target":"clip-a","frame":12}`)
	request, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "stable-key", "video_edit", arguments)
	if err != nil {
		t.Fatal(err)
	}
	retry, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "stable-key", "video_edit", json.RawMessage(`{"frame":12,"target":"clip-a"}`))
	if err != nil || retry.ID != request.ID {
		t.Fatalf("retry must reuse receipt: %v, %#v", err, retry)
	}
	if _, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "stable-key", "video_edit", json.RawMessage(`{"frame":13}`)); !errors.Is(err, ErrRequestConflict) {
		t.Fatalf("changed retry must conflict, got %v", err)
	}
	if _, err := relay.LeaseNext(ctx, session.ID, "caller", session.Epoch, 0); !errors.Is(err, ErrSessionUnavailable) {
		t.Fatalf("other user must not lease: %v", err)
	}
	if _, err := relay.LeaseNext(ctx, session.ID, "editor", "wrong-epoch", 0); !errors.Is(err, ErrSessionUnavailable) {
		t.Fatalf("wrong epoch must not lease: %v", err)
	}
	leased, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 0)
	if err != nil || leased == nil || leased.ID != request.ID {
		t.Fatalf("browser did not receive request: %v, %#v", err, leased)
	}
	if err := relay.Respond(ctx, session.ID, "editor", session.Epoch, request.ID, json.RawMessage(`{"status":"committed"}`), json.RawMessage(`{}`), nil); err != nil {
		t.Fatal(err)
	}
	result, err := relay.GetRequest(ctx, request.ID, "workspace", "caller")
	if err != nil || result.Status != "completed" || string(result.Result) != `{"status":"committed"}` {
		t.Fatalf("caller did not receive committed result: %v, %#v", err, result)
	}
	if _, err := relay.GetRequest(ctx, request.ID, "workspace", "editor"); !errors.Is(err, ErrRequestUnavailable) {
		t.Fatalf("other user must not read receipt: %v", err)
	}
}

func TestRelayExpiresPendingRequestWhenBrowserStopsPolling(t *testing.T) {
	ctx := context.Background()
	relay := NewRelay(relayTestDB(t))
	start := time.Now().UTC()
	relay.now = func() time.Time { return start }
	session, err := relay.Register(ctx, "workspace", workspaceaccess.ActorFacts{UserID: "editor", SessionID: "editor-session"}, RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	request, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "key", "video_edit", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	relay.now = func() time.Time { return start.Add(sessionLifetime + time.Second) }
	result, err := relay.GetRequest(ctx, request.ID, "workspace", "caller")
	if err != nil || result.Status != "failed" || string(result.Error) != `{"code":"editor_disconnected"}` {
		t.Fatalf("expired browser must fail pending work: %v, %#v", err, result)
	}
}

func TestRelayMarksLeasedDisconnectAsIndeterminate(t *testing.T) {
	ctx := context.Background()
	relay := NewRelay(relayTestDB(t))
	session, err := relay.Register(ctx, "workspace", workspaceaccess.ActorFacts{UserID: "editor", SessionID: "editor-session"}, RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	request, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "key", "video_edit", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 0); err != nil {
		t.Fatal(err)
	}
	if err := relay.Close(ctx, session.ID, "editor", session.Epoch); err != nil {
		t.Fatal(err)
	}
	result, err := relay.GetRequest(ctx, request.ID, "workspace", "caller")
	if err != nil || result.Status != "indeterminate" {
		t.Fatalf("leased work must not be reported as unapplied: %v, %#v", err, result)
	}
	if result.Error == nil || !json.Valid(result.Error) {
		t.Fatalf("indeterminate work needs a typed diagnostic: %#v", result)
	}
}

func TestRelayBrowserHeartbeatRenewsActiveRequestLease(t *testing.T) {
	ctx := context.Background()
	relay := NewRelay(relayTestDB(t))
	start := time.Now().UTC()
	relay.now = func() time.Time { return start }
	session, err := relay.Register(ctx, "workspace", workspaceaccess.ActorFacts{UserID: "editor", SessionID: "editor-session"}, RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	request, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "long-edit", "video_edit", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 0); err != nil {
		t.Fatal(err)
	}
	relay.now = func() time.Time { return start.Add(leaseLifetime - time.Second) }
	active, err := relay.BrowserRequest(ctx, session.ID, "editor", session.Epoch, request.ID)
	if err != nil || active.Status != "leased" {
		t.Fatalf("heartbeat must see leased request: %v, %#v", err, active)
	}
	relay.now = func() time.Time { return start.Add(leaseLifetime + time.Second) }
	if next, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 0); err != nil || next != nil {
		t.Fatalf("renewed request must not be leased twice: %v, %#v", err, next)
	}
}

func TestRelayAcceptsLargeArgumentsUpToLimit(t *testing.T) {
	ctx := context.Background()
	relay := NewRelay(relayTestDB(t))
	session, err := relay.Register(ctx, "workspace", workspaceaccess.ActorFacts{UserID: "editor", SessionID: "editor-session"}, RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	// A full two-hour cut list (~350 KB) must fit in one request.
	large := json.RawMessage(`{"payload":"` + strings.Repeat("x", 350*1024) + `"}`)
	if _, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "large-cut-list", "video_edit", large); err != nil {
		t.Fatalf("expected 350 KB arguments to be accepted, got %v", err)
	}
	tooLarge := json.RawMessage(`{"payload":"` + strings.Repeat("x", maxArgumentsBytes+10) + `"}`)
	if _, err := relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "oversize-cut-list", "video_edit", tooLarge); err == nil {
		t.Fatal("expected arguments over maxArgumentsBytes to be rejected")
	}
}

func TestRelayRefusesMissingCredential(t *testing.T) {
	ctx := t.Context()
	db := relayTestDB(t)
	relay := NewRelay(db)
	session, err := relay.Register(ctx, "workspace", workspaceaccess.ActorFacts{UserID: "editor"}, RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller"}, workspaceaccess.LevelEdit, "key", "video_edit", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	if request, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 0); request != nil || !errors.Is(err, ErrSessionUnavailable) {
		t.Fatalf("an editor without a live credential received work: request %v error %v", request, err)
	}
}

func TestRelayRechecksLeasedWork(t *testing.T) {
	for _, removed := range []string{"editor", "caller"} {
		t.Run(removed, func(t *testing.T) {
			db := relayTestDB(t)
			ctx := t.Context()
			relay := NewRelay(db)
			session, err := relay.Register(ctx, "workspace", workspaceaccess.ActorFacts{UserID: "editor", SessionID: "editor-session"}, RegisterInput{ProjectID: "project", EditorKind: "video"})
			if err != nil {
				t.Fatal(err)
			}
			_, err = relay.Enqueue(ctx, session, workspaceaccess.ActorFacts{UserID: "caller", SessionID: "caller-session"}, workspaceaccess.LevelEdit, "edit-key", "video_edit", json.RawMessage(`{}`))
			if err != nil {
				t.Fatal(err)
			}
			request, err := relay.LeaseNext(ctx, session.ID, "editor", session.Epoch, 0)
			if err != nil || request == nil {
				t.Fatalf("lease: %v", err)
			}
			_, err = db.ExecContext(ctx, "DELETE FROM workspace_members WHERE user_id=?", removed)
			if err != nil {
				t.Fatal(err)
			}
			if removed == "editor" {
				if err := relay.Touch(ctx, session.ID, "editor", session.Epoch); !errors.Is(err, ErrSessionUnavailable) {
					t.Errorf("removed editor renewed the lease: %v", err)
				}
			}
			err = relay.Respond(ctx, session.ID, "editor", session.Epoch, request.ID, json.RawMessage(`{"ok":true}`), json.RawMessage(`{}`), nil)
			if !errors.Is(err, ErrRequestUnavailable) && !errors.Is(err, ErrSessionUnavailable) {
				t.Errorf("accepted a response after %s removal: %v", removed, err)
			}
			if err := relay.Close(ctx, session.ID, "editor", session.Epoch); err != nil {
				t.Fatal(err)
			}
			stored, err := relay.GetRequest(ctx, request.ID, "workspace", "caller")
			if err != nil || stored.Status != "indeterminate" {
				t.Fatalf("leased outcome after close: %v %v", stored, err)
			}
		})
	}
}
