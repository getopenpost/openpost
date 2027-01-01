package editoragent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/pgnotify"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	sessionLifetime   = 45 * time.Second
	requestLifetime   = 24 * time.Hour
	leaseLifetime     = 30 * time.Second
	maxResultBytes    = 2 * 1024 * 1024
	maxArgumentsBytes = maxResultBytes
	// safetyRecheck bounds how long a waiter trusts notifications alone. It also
	// re-offers a leased request whose lease lapsed, which no write announces.
	safetyRecheck = 5 * time.Second
	// disconnectedSessionLifetime is how long a session survives after its
	// long-poll client disappears; a reconnecting poll restores the full lifetime.
	disconnectedSessionLifetime = 5 * time.Second
	// MaxLeaseWait is the longest a single long-poll may block.
	MaxLeaseWait = 25 * time.Second

	editorSwitchedJSON = `{"code":"commit_unknown","message":"The editor moved to another project after leasing this request. Inspect the project before retrying with a new key."}`
)

var (
	ErrSessionUnavailable = errors.New("editor session is unavailable")
	ErrRequestConflict    = errors.New("request key already belongs to a different operation")
	ErrRequestUnavailable = errors.New("editor request is unavailable")
	ErrResultTooLarge     = errors.New("editor result exceeds the relay limit")
)

type Session struct {
	bun.BaseModel `bun:"table:editor_agent_sessions"`
	ID            string                          `bun:"id,pk" json:"id"`
	WorkspaceID   string                          `bun:"workspace_id,notnull" json:"workspace_id"`
	UserID        string                          `bun:"user_id,notnull" json:"-"`
	Authority     workspaceaccess.StoredAuthority `bun:"authority,type:jsonb" json:"-"`
	ProjectID     string                          `bun:"project_id,notnull" json:"project_id"`
	EditorKind    string                          `bun:"editor_kind,notnull" json:"editor_kind"`
	Epoch         string                          `bun:"epoch,notnull" json:"-"`
	ProjectName   string                          `bun:"project_name,notnull" json:"project_name"`
	Storage       string                          `bun:"storage,notnull" json:"storage"`
	Revision      string                          `bun:"revision,notnull" json:"revision"`
	TabID         string                          `bun:"tab_id,notnull" json:"-"`
	CreatedAt     time.Time                       `bun:"created_at,notnull" json:"created_at"`
	LastSeenAt    time.Time                       `bun:"last_seen_at,notnull" json:"last_seen_at"`
	ExpiresAt     time.Time                       `bun:"expires_at,notnull" json:"expires_at"`
	// LastActivityAt is when the browser last reported editor state with a response.
	LastActivityAt *time.Time `bun:"last_activity_at" json:"last_activity_at"`
}

// RegisterInput describes the editor a browser tab connects. A non-empty TabID
// lets the same tab keep its session (and queued work) across projects.
type RegisterInput struct {
	ProjectID   string
	EditorKind  string
	ProjectName string
	Storage     string
	Revision    string
	TabID       string
}

// SessionState is the editor state a browser reports with a response.
type SessionState struct {
	Revision    string
	ProjectName string
}

type Request struct {
	bun.BaseModel `bun:"table:editor_agent_requests"`
	ID            string          `bun:"id,pk" json:"id"`
	SessionID     string          `bun:"session_id,notnull" json:"session_id"`
	WorkspaceID   string          `bun:"workspace_id,notnull" json:"workspace_id"`
	CallerUserID  string          `bun:"caller_user_id,notnull" json:"-"`
	RequestKey    string          `bun:"request_key,notnull" json:"request_key"`
	Operation     string          `bun:"operation,notnull" json:"operation"`
	Arguments     json.RawMessage `bun:"arguments_json,notnull" json:"arguments"`
	Status        string          `bun:"status,notnull" json:"status"`
	Result        json.RawMessage `bun:"result_json,notnull" json:"result,omitempty"`
	Error         json.RawMessage `bun:"error_json,notnull" json:"error,omitempty"`
	CreatedAt     time.Time       `bun:"created_at,notnull" json:"created_at"`
	UpdatedAt     time.Time       `bun:"updated_at,notnull" json:"updated_at"`
	ExpiresAt     time.Time       `bun:"expires_at,notnull" json:"expires_at"`
	LeaseUntil    *time.Time      `bun:"lease_until" json:"-"`
}

type Relay struct {
	db  *bun.DB
	now func() time.Time
}

func NewRelay(db *bun.DB) *Relay {
	return &Relay{db: db, now: time.Now}
}

// validRegistration reports whether a session registration names a known
// editor kind and storage and stays within the stored column limits.
func validRegistration(workspaceID, userID string, in RegisterInput) bool {
	if workspaceID == "" || userID == "" || in.ProjectID == "" {
		return false
	}
	if in.EditorKind != "video" && in.EditorKind != "image" {
		return false
	}
	if in.Storage != "" && in.Storage != "local" && in.Storage != "cloud" {
		return false
	}
	return len(in.ProjectName) <= 200 && len(in.Revision) <= 128 && len(in.TabID) <= 100
}

// pruneExpired removes expired receipts and long-expired sessions. Expired
// receipts no longer provide idempotency and can go before old sessions; recent
// receipts stay even after their browser has closed.
func (r *Relay) pruneExpired(ctx context.Context, now time.Time) error {
	if _, err := r.db.NewDelete().Model((*Request)(nil)).Where("expires_at <= ?", now).Exec(ctx); err != nil {
		return err
	}
	_, err := r.db.NewDelete().Model((*Session)(nil)).Where("expires_at <= ? AND created_at <= ?", now, now.Add(-requestLifetime)).Exec(ctx)
	return err
}

func (r *Relay) Register(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, in RegisterInput) (*Session, error) {
	userID := actor.UserID
	if r.db == nil || !validRegistration(workspaceID, userID, in) {
		return nil, errors.New("invalid editor session")
	}
	now := r.now().UTC()
	if err := r.pruneExpired(ctx, now); err != nil {
		return nil, err
	}
	if in.TabID != "" {
		session, err := r.reuseTabSession(ctx, workspaceID, actor, in, now)
		if err != nil || session != nil {
			return session, err
		}
	}
	session := &Session{
		ID: uuid.NewString(), WorkspaceID: workspaceID, UserID: userID,
		Authority: actor.CredentialSnapshot(workspaceID, workspaceaccess.Decision{}, now),
		ProjectID: in.ProjectID, EditorKind: in.EditorKind, Epoch: uuid.NewString(),
		ProjectName: in.ProjectName, Storage: in.Storage, Revision: in.Revision, TabID: in.TabID,
		CreatedAt: now, LastSeenAt: now, ExpiresAt: now.Add(sessionLifetime),
	}
	if _, err := r.db.NewInsert().Model(session).Exec(ctx); err != nil {
		return nil, fmt.Errorf("register editor session: %w", err)
	}
	return session, nil
}

// reuseTabSession re-points the tab's existing session at a new project with a
// new epoch. Queued requests stay queued for the new epoch. Requests the old
// editor had already leased may have been applied, so they become indeterminate
// instead of being re-leased to a different project.
func (r *Relay) reuseTabSession(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, in RegisterInput, now time.Time) (*Session, error) {
	session := new(Session)
	err := r.db.NewSelect().Model(session).
		Where("workspace_id = ? AND user_id = ? AND tab_id = ?", workspaceID, actor.UserID, in.TabID).
		Order("last_seen_at DESC").Limit(1).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// Do not transfer a previous login's queued work to a new login.
	if session.Authority.UserID == "" || !sameCredential(session.Authority.Credential, actor.CredentialSnapshot(workspaceID, workspaceaccess.Decision{}, now).Credential) {
		return nil, nil
	}
	var interrupted []string
	err = r.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := tx.NewSelect().Model((*Request)(nil)).Column("id").
			Where("session_id = ? AND status IN ('leased', 'cancel_requested')", session.ID).Scan(ctx, &interrupted); err != nil {
			return err
		}
		if _, err := tx.NewUpdate().Model((*Request)(nil)).
			Set("status = 'indeterminate'").Set("error_json = ?", editorSwitchedJSON).Set("updated_at = ?", now).Set("lease_until = NULL").
			Where("session_id = ? AND status IN ('leased', 'cancel_requested')", session.ID).Exec(ctx); err != nil {
			return err
		}
		session.ProjectID, session.EditorKind, session.Epoch = in.ProjectID, in.EditorKind, uuid.NewString()
		session.ProjectName, session.Storage, session.Revision = in.ProjectName, in.Storage, in.Revision
		session.LastSeenAt, session.ExpiresAt = now, now.Add(sessionLifetime)
		_, err := tx.NewUpdate().Model(session).
			Column("project_id", "editor_kind", "epoch", "project_name", "storage", "revision", "last_seen_at", "expires_at").
			WherePK().Exec(ctx)
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("reuse editor session: %w", err)
	}
	for _, id := range interrupted {
		r.signal(ctx, "r:"+id)
	}
	// Wake a poll still waiting under the previous epoch so it fails fast.
	r.signal(ctx, "s:"+session.ID)
	return session, nil
}

func sameCredential(a, b *workspaceaccess.ActorFacts) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func (r *Relay) List(ctx context.Context, workspaceID string) ([]Session, error) {
	var sessions []Session
	err := r.db.NewSelect().Model(&sessions).
		Where("workspace_id = ? AND expires_at > ?", workspaceID, r.now().UTC()).
		Order("last_seen_at DESC").Limit(100).Scan(ctx)
	return sessions, err
}

// ListForUser returns a person's own open editors in every Workspace.
func (r *Relay) ListForUser(ctx context.Context, userID string) ([]Session, error) {
	var sessions []Session
	err := r.db.NewSelect().Model(&sessions).
		Where("user_id = ? AND expires_at > ?", userID, r.now().UTC()).
		Order("last_seen_at DESC").Limit(100).Scan(ctx)
	return sessions, err
}

func (r *Relay) ActiveSession(ctx context.Context, sessionID, workspaceID string) (*Session, error) {
	session := new(Session)
	err := r.db.NewSelect().Model(session).
		Where("id = ? AND workspace_id = ? AND expires_at > ?", sessionID, workspaceID, r.now().UTC()).Scan(ctx)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrSessionUnavailable
		}
		return nil, err
	}
	return session, nil
}

func (r *Relay) authorizeEditor(ctx context.Context, db bun.IDB, sessionID, userID, epoch string) error {
	var session Session
	err := db.NewSelect().Model(&session).Column("authority", "workspace_id").
		Where("id = ? AND user_id = ? AND epoch = ? AND expires_at > ?", sessionID, userID, epoch, r.now().UTC()).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrSessionUnavailable
	}
	if err != nil {
		return err
	}
	if session.Authority.UserID != userID || session.Authority.WorkspaceID != session.WorkspaceID {
		return ErrSessionUnavailable
	}
	_, decision, err := workspaceaccess.NewAuthorizer(db).Restore(ctx, session.Authority, workspaceaccess.LevelEdit)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return ErrSessionUnavailable
	}

	return nil
}

// Touch extends an authorized editor session even with no queued requests.
func (r *Relay) Touch(ctx context.Context, sessionID, userID, epoch string) error {
	if err := r.authorizeEditor(ctx, r.db, sessionID, userID, epoch); err != nil {
		return err
	}
	now := r.now().UTC()
	result, err := r.db.NewUpdate().Model((*Session)(nil)).
		Set("last_seen_at = ?", now).Set("expires_at = ?", now.Add(sessionLifetime)).
		Where("id = ? AND user_id = ? AND epoch = ? AND expires_at > ? AND authority IS NOT NULL", sessionID, userID, epoch, now).Exec(ctx)
	if err != nil {
		return err
	}
	if count, _ := result.RowsAffected(); count != 1 {
		return ErrSessionUnavailable
	}
	return nil
}

// shortenDisconnected makes a session whose long-poll client went away drop out
// of listings within seconds. It only ever shortens, and only for the same epoch.
func (r *Relay) shortenDisconnected(ctx context.Context, sessionID, userID, epoch string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	now := r.now().UTC()
	limit := now.Add(disconnectedSessionLifetime)
	_, _ = r.db.NewUpdate().Model((*Session)(nil)).Set("expires_at = ?", limit).
		Where("id = ? AND user_id = ? AND epoch = ? AND expires_at > ?", sessionID, userID, epoch, limit).Exec(ctx)
}

// Close ends the connection epoch identifies. It succeeds when that connection
// is already over, including when the reloaded tab has since taken the session
// under a new epoch, which stays open.
func (r *Relay) Close(ctx context.Context, sessionID, userID, epoch string) error {
	now := r.now().UTC()
	result, err := r.db.NewUpdate().Model((*Session)(nil)).
		Set("expires_at = ?", now).Where("id = ? AND user_id = ? AND epoch = ?", sessionID, userID, epoch).Exec(ctx)
	if err != nil {
		return err
	}
	if count, _ := result.RowsAffected(); count != 1 {
		owned, err := r.db.NewSelect().Model((*Session)(nil)).Where("id = ? AND user_id = ?", sessionID, userID).Exists(ctx)
		if err != nil {
			return err
		}
		if !owned {
			return ErrSessionUnavailable
		}
		return nil
	}
	var pending []string
	if err := r.db.NewSelect().Model((*Request)(nil)).Column("id").
		Where("session_id = ? AND status IN ('queued', 'leased', 'cancel_requested')", sessionID).Scan(ctx, &pending); err != nil {
		return err
	}
	defer func() {
		for _, id := range pending {
			r.signal(ctx, "r:"+id)
		}
		r.signal(ctx, "s:"+sessionID)
	}()
	_, err = r.db.NewUpdate().Model((*Request)(nil)).
		Set("status = 'failed'").Set("error_json = ?", `{"code":"editor_disconnected"}`).Set("updated_at = ?", now).
		Where("session_id = ? AND status = 'queued'", sessionID).Exec(ctx)
	if err != nil {
		return err
	}
	_, err = r.db.NewUpdate().Model((*Request)(nil)).
		Set("status = 'indeterminate'").Set("error_json = ?", `{"code":"commit_unknown","message":"The editor disconnected after leasing this request. Inspect the project before retrying with a new key."}`).Set("updated_at = ?", now).
		Where("session_id = ? AND status IN ('leased', 'cancel_requested')", sessionID).Exec(ctx)
	return err
}

func (r *Relay) authorizedBrowserRequest(ctx context.Context, sessionID, userID, epoch, requestID string) (*Request, error) {
	if err := r.Touch(ctx, sessionID, userID, epoch); err != nil {
		return nil, err
	}
	request := new(Request)
	err := r.db.NewSelect().Model(request).Where("id = ? AND session_id = ?", requestID, sessionID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrRequestUnavailable
	}
	if err != nil {
		return nil, err
	}
	if err := authorizeDelivery(ctx, r.db, request, userID, epoch); err != nil {
		return nil, err
	}
	return request, nil
}

func (r *Relay) BrowserRequest(ctx context.Context, sessionID, userID, epoch, requestID string) (*Request, error) {
	request, err := r.authorizedBrowserRequest(ctx, sessionID, userID, epoch, requestID)
	if err != nil {
		return nil, err
	}
	if _, err := r.db.NewUpdate().Model((*Request)(nil)).
		Set("lease_until = ?", r.now().UTC().Add(leaseLifetime)).
		Where("id = ? AND session_id = ? AND status = 'leased'", requestID, sessionID).Exec(ctx); err != nil {
		return nil, err
	}
	return request, nil
}

type requestAuthority struct {
	bun.BaseModel `bun:"table:editor_agent_request_authorities"`
	RequestID     string                          `bun:"request_id,pk"`
	Authority     workspaceaccess.StoredAuthority `bun:"authority,type:jsonb"`
	RequiredLevel workspaceaccess.Level           `bun:"required_level"`
}

// After checking the editor, verify the caller against the same workspace and epoch.
func authorizeDelivery(ctx context.Context, db bun.IDB, request *Request, userID, epoch string) error {
	var evidence requestAuthority
	err := db.NewSelect().Model(&evidence).
		Join("JOIN editor_agent_sessions AS browser ON browser.id = ? AND browser.user_id = ? AND browser.epoch = ? AND browser.workspace_id = ?", request.SessionID, userID, epoch, request.WorkspaceID).
		Where("request_id = ?", request.ID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrRequestUnavailable
	}
	if err != nil {
		return err
	}
	if evidence.Authority.UserID != request.CallerUserID || evidence.Authority.WorkspaceID != request.WorkspaceID {
		return ErrRequestUnavailable
	}
	_, caller, err := workspaceaccess.NewAuthorizer(db).Restore(ctx, evidence.Authority, evidence.RequiredLevel)
	if err != nil {
		return err
	}
	if !caller.Allowed {
		return ErrRequestUnavailable
	}
	return nil
}

func (r *Request) matchesPayload(sessionID, operation string, arguments json.RawMessage) bool {
	return r.SessionID == sessionID && r.Operation == operation && string(r.Arguments) == string(arguments)
}

func (r *Relay) Enqueue(ctx context.Context, session *Session, caller workspaceaccess.ActorFacts, level workspaceaccess.Level, requestKey, operation string, arguments json.RawMessage) (*Request, error) {
	callerID := caller.UserID
	if session == nil || callerID == "" || requestKey == "" || operation == "" || !json.Valid(arguments) || len(arguments) > maxArgumentsBytes {
		return nil, errors.New("invalid editor request")
	}
	var canonical any
	if err := json.Unmarshal(arguments, &canonical); err != nil {
		return nil, errors.New("invalid editor arguments")
	}
	arguments, _ = json.Marshal(canonical)
	var existing Request
	err := r.db.NewSelect().Model(&existing).
		Where("workspace_id = ? AND caller_user_id = ? AND request_key = ?", session.WorkspaceID, callerID, requestKey).Scan(ctx)
	if err == nil {
		if !existing.matchesPayload(session.ID, operation, arguments) {
			return nil, ErrRequestConflict
		}
		return &existing, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	now := r.now().UTC()
	request := &Request{
		ID: uuid.NewString(), SessionID: session.ID, WorkspaceID: session.WorkspaceID,
		CallerUserID: callerID, RequestKey: requestKey, Operation: operation, Arguments: arguments,
		Status: "queued", Result: json.RawMessage(`{}`), Error: json.RawMessage(`{}`),
		CreatedAt: now, UpdatedAt: now, ExpiresAt: now.Add(requestLifetime),
	}
	err = r.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if _, err := tx.NewInsert().Model(request).Exec(ctx); err != nil {
			return err
		}
		_, err := tx.NewInsert().Model(&requestAuthority{
			RequestID: request.ID, Authority: caller.CredentialSnapshot(session.WorkspaceID, workspaceaccess.Decision{}, now), RequiredLevel: level,
		}).Exec(ctx)
		return err
	})
	if err != nil {
		// Return the winner of a concurrent retry when its payload matches.
		var winner Request
		if lookupErr := r.db.NewSelect().Model(&winner).
			Where("workspace_id = ? AND caller_user_id = ? AND request_key = ?", session.WorkspaceID, callerID, requestKey).Scan(ctx); lookupErr == nil {
			if !winner.matchesPayload(session.ID, operation, arguments) {
				return nil, ErrRequestConflict
			}
			return &winner, nil
		}
		return nil, fmt.Errorf("enqueue editor request: %w", err)
	}
	r.signal(ctx, "s:"+session.ID)
	return request, nil
}

// LeaseNext leases the oldest deliverable request for the session. With
// wait > 0 and nothing queued it blocks until a request arrives, wait elapses
// or ctx ends, then returns nil. When a long-poll ends because ctx was
// cancelled the session is shortened to a few seconds, so a closed tab drops
// out of listings quickly; the next poll's Touch restores the full lifetime.
func (r *Relay) LeaseNext(ctx context.Context, sessionID, userID, epoch string, wait time.Duration) (*Request, error) {
	if err := r.Touch(ctx, sessionID, userID, epoch); err != nil {
		return nil, err
	}
	wait = min(max(wait, 0), MaxLeaseWait)
	if wait == 0 {
		return r.leaseAvailable(ctx, sessionID, userID, epoch)
	}
	deadline := time.Now().Add(wait)
	// Subscribe before reading so an enqueue between the read and the wait wakes us.
	sub := r.subscribe("s:" + sessionID)
	defer sub.Close()
	for {
		request, err := r.leaseAvailable(ctx, sessionID, userID, epoch)
		if err != nil || request != nil {
			if err != nil && ctx.Err() != nil {
				r.shortenDisconnected(ctx, sessionID, userID, epoch)
			}
			return request, err
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return nil, nil
		}
		if err := pgnotify.Wait(ctx, sub, min(remaining, safetyRecheck)); err != nil {
			r.shortenDisconnected(ctx, sessionID, userID, epoch)
			return nil, err
		}
	}
}

func leaseCandidates(db bun.IDB, request *Request, sessionID string, now time.Time) *bun.SelectQuery {
	return db.NewSelect().Model(request).
		Where("session_id = ? AND expires_at > ? AND (status = 'queued' OR (status = 'leased' AND lease_until < ?))", sessionID, now, now)
}

// Idle rechecks only look for work. A lost caller ends its own request,
// leaving the browser available for the next one.
func (r *Relay) leaseAvailable(ctx context.Context, sessionID, userID, epoch string) (*Request, error) {
	for {
		ready, err := leaseCandidates(r.db, nil, sessionID, r.now().UTC()).Exists(ctx)
		if err != nil || !ready {
			return nil, err
		}
		request, err := r.leaseOnce(ctx, sessionID, userID, epoch)
		if !errors.Is(err, ErrRequestUnavailable) {
			return request, err
		}
	}
}

func (r *Relay) leaseOnce(ctx context.Context, sessionID, userID, epoch string) (*Request, error) {
	now := r.now().UTC()
	request := new(Request)
	var denied error
	err := r.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := leaseCandidates(tx, request, sessionID, now).
			Order("created_at ASC").Limit(1).For("UPDATE SKIP LOCKED").Scan(ctx); err != nil {
			return err
		}
		if err := r.authorizeEditor(ctx, tx, sessionID, userID, epoch); err != nil {
			return err
		}
		lease := now.Add(leaseLifetime)
		if err := authorizeDelivery(ctx, tx, request, userID, epoch); err != nil {
			if !errors.Is(err, ErrRequestUnavailable) {
				return err
			}
			denied = err
			// Only a previously leased request could have been applied.
			if request.Status == "leased" {
				request.Status, request.Error = "indeterminate", json.RawMessage(`{"code":"commit_unknown"}`)
			} else {
				request.Status, request.Error = "failed", json.RawMessage(`{"code":"access_denied"}`)
			}
			request.LeaseUntil = nil
		} else {
			request.Status, request.LeaseUntil = "leased", &lease
		}
		request.UpdatedAt = now
		_, err := tx.NewUpdate().Model(request).Column("status", "lease_until", "updated_at", "error_json").WherePK().Exec(ctx)
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if denied != nil {
		r.signal(ctx, "r:"+request.ID)
		return nil, denied
	}
	return request, nil
}

func (r *Relay) Respond(ctx context.Context, sessionID, userID, epoch, requestID string, result, failure json.RawMessage, state *SessionState) error {
	if len(result)+len(failure) > maxResultBytes || !json.Valid(result) || !json.Valid(failure) {
		return ErrResultTooLarge
	}
	if _, err := r.authorizedBrowserRequest(ctx, sessionID, userID, epoch, requestID); err != nil {
		return err
	}
	status := "completed"
	if string(failure) != "{}" {
		status = "failed"
	}
	now := r.now().UTC()
	update, err := r.db.NewUpdate().Model((*Request)(nil)).
		Set("status = ?", status).Set("result_json = ?", string(result)).Set("error_json = ?", string(failure)).
		Set("updated_at = ?", now).Set("lease_until = NULL").
		Where("id = ? AND session_id = ? AND status IN ('leased', 'cancel_requested')", requestID, sessionID).Exec(ctx)
	if err != nil {
		return err
	}
	if count, _ := update.RowsAffected(); count != 1 {
		return ErrRequestUnavailable
	}
	if state != nil {
		if _, err := r.db.NewUpdate().Model((*Session)(nil)).
			Set("revision = ?", state.Revision).Set("project_name = ?", state.ProjectName).Set("last_activity_at = ?", now).
			Where("id = ? AND user_id = ? AND epoch = ?", sessionID, userID, epoch).Exec(ctx); err != nil {
			return err
		}
	}
	r.signal(ctx, "r:"+requestID)
	return nil
}

func (r *Relay) GetRequest(ctx context.Context, requestID, workspaceID, callerID string) (*Request, error) {
	request := new(Request)
	now := r.now().UTC()
	err := r.db.NewSelect().Model(request).
		Where("id = ? AND workspace_id = ? AND caller_user_id = ? AND expires_at > ?", requestID, workspaceID, callerID, now).Scan(ctx)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrRequestUnavailable
		}
		return nil, err
	}
	if request.Status == "queued" || request.Status == "leased" || request.Status == "cancel_requested" {
		session := new(Session)
		if err := r.db.NewSelect().Model(session).Where("id = ?", request.SessionID).Scan(ctx); err != nil {
			return nil, err
		}
		if !session.ExpiresAt.After(now) {
			status := "failed"
			errorJSON := `{"code":"editor_disconnected"}`
			if request.Status != "queued" {
				status = "indeterminate"
				errorJSON = `{"code":"commit_unknown","message":"The editor stopped polling after leasing this request. Inspect the project before retrying with a new key."}`
			}
			_, err := r.db.NewUpdate().Model((*Request)(nil)).
				Set("status = ?", status).Set("error_json = ?", errorJSON).Set("updated_at = ?", now).
				Where("id = ? AND status IN ('queued', 'leased', 'cancel_requested')", request.ID).Exec(ctx)
			if err != nil {
				return nil, err
			}
			r.signal(ctx, "r:"+request.ID)
			return r.GetRequest(ctx, requestID, workspaceID, callerID)
		}
	}
	return request, nil
}

func (r *Relay) Cancel(ctx context.Context, requestID, workspaceID, callerID string) (*Request, error) {
	request, err := r.GetRequest(ctx, requestID, workspaceID, callerID)
	if err != nil {
		return nil, err
	}
	status := request.Status
	switch status {
	case "queued":
		status = "cancelled"
	case "leased":
		status = "cancel_requested"
	default:
		return request, nil
	}
	_, err = r.db.NewUpdate().Model((*Request)(nil)).Set("status = ?", status).
		Set("updated_at = ?", r.now().UTC()).Where("id = ? AND status = ?", requestID, request.Status).Exec(ctx)
	if err != nil {
		return nil, err
	}
	r.signal(ctx, "r:"+requestID)
	r.signal(ctx, "s:"+request.SessionID)
	return r.GetRequest(ctx, requestID, workspaceID, callerID)
}

// Wait blocks until the request reaches a final status or timeout elapses. It
// wakes on the request's notification and re-reads at least every safetyRecheck.
func (r *Relay) Wait(ctx context.Context, requestID, workspaceID, callerID string, timeout time.Duration) (*Request, error) {
	deadline := time.Now().Add(timeout)
	sub := r.subscribe("r:" + requestID)
	defer sub.Close()
	for {
		request, err := r.GetRequest(ctx, requestID, workspaceID, callerID)
		if err != nil || request.Status == "completed" || request.Status == "failed" || request.Status == "cancelled" || request.Status == "indeterminate" {
			return request, err
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return request, nil
		}
		if err := pgnotify.Wait(ctx, sub, min(remaining, safetyRecheck)); err != nil {
			return nil, err
		}
	}
}

// subscribe waits for relay notifications for key ("s:<session>" or "r:<request>").
func (r *Relay) subscribe(key string) *pgnotify.Subscription {
	return pgnotify.Of(r.db).Subscribe(pgnotify.ChannelEditorAgent, func(payload string) bool { return payload == key })
}

// signal wakes waiters of key in every process. The state change it announces
// is already committed, so a failed notification only delays waiters until
// their safety re-check.
func (r *Relay) signal(ctx context.Context, key string) {
	if err := pgnotify.Notify(context.WithoutCancel(ctx), r.db, pgnotify.ChannelEditorAgent, key); err != nil {
		log.Printf("notify editor agent waiters: %v", err)
	}
}
