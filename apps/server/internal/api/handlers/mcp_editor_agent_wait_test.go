package handlers

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/pgnotify/pgnotifytest"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

func TestWaitForEditorJobForwardsWaitMSAndAvoidsMultiSecondPauseAfterLongPoll(t *testing.T) {
	db := pgnotifytest.New(t)
	for _, statement := range []string{
		"INSERT INTO users (id, email) VALUES ('user', 'user@example.test')",
		"INSERT INTO workspaces (id, name) VALUES ('ws', 'Workspace')",
		"INSERT INTO user_sessions (id,user_id,expires_at) VALUES ('session','user',now()+interval '1 hour')",
		"INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ('ws','user','editor')",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	relay := editoragent.NewRelay(db)
	session, err := relay.Register(t.Context(), "ws", workspaceaccess.ActorFacts{UserID: "user", SessionID: "session"}, editoragent.RegisterInput{
		ProjectID:  "project",
		EditorKind: "video",
	})
	if err != nil {
		t.Fatal(err)
	}

	var calls atomic.Int32
	var sawWaitMS atomic.Bool
	browserCtx, stopBrowser := context.WithCancel(t.Context())
	defer stopBrowser()
	go func() {
		for browserCtx.Err() == nil {
			req, leaseErr := relay.LeaseNext(browserCtx, session.ID, "user", session.Epoch, 200*time.Millisecond)
			if leaseErr != nil || req == nil {
				continue
			}
			var args map[string]any
			if json.Unmarshal(req.Arguments, &args) == nil {
				if value, ok := args["wait_ms"].(float64); ok && value > 0 && value <= 2000 {
					sawWaitMS.Store(true)
				}
			}
			n := calls.Add(1)
			if n == 1 {
				// Simulate a browser-side long-poll slice that returns "running".
				time.Sleep(editorJobPollInterval + 20*time.Millisecond)
				_ = relay.Respond(browserCtx, session.ID, "user", session.Epoch, req.ID,
					json.RawMessage(`{"status":"running","progress":0.5}`), json.RawMessage(`{}`), nil)
			} else {
				_ = relay.Respond(browserCtx, session.ID, "user", session.Epoch, req.ID,
					json.RawMessage(`{"status":"completed","progress":1}`), json.RawMessage(`{}`), nil)
			}
		}
	}()

	started := time.Now()
	reply, rpcErr := waitForEditorJob(editorCaller(t.Context()), relay, "ws", "user", "export_status", map[string]any{
		"session_id": session.ID,
		"project_id": "project",
		"export_id":  "exp-1",
	}, 4*time.Second)
	elapsed := time.Since(started)
	if rpcErr != nil {
		t.Fatalf("unexpected rpc error: %+v", rpcErr)
	}
	if !sawWaitMS.Load() {
		t.Fatalf("expected export_status to forward wait_ms to the browser")
	}
	if calls.Load() != 2 {
		t.Fatalf("expected 2 relay calls, got %d", calls.Load())
	}
	// Must complete promptly after the first long-poll slice without a 5s dead sleep.
	if elapsed > 2*time.Second {
		t.Fatalf("waitForEditorJob took %v, expected no multi-second pause", elapsed)
	}
	if reply == nil {
		t.Fatalf("expected non-nil reply")
	}
}
