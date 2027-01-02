// Package planningruns runs short AI planning requests (post directions and
// content discovery) as durable jobs the client polls. A planning request can
// outlast the 100-second window a proxy gives a silent HTTP response, so the
// request only admits the run and the worker produces the result.
package planningruns

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/pgnotify"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// Kind names the planning work a run performs.
type Kind string

const (
	KindAngles    Kind = "angles"
	KindDiscovery Kind = "discovery"
)

const (
	StateQueued    = "queued"
	StateRunning   = "running"
	StateReady     = "ready"
	StateFailed    = "failed"
	StateCancelled = "cancelled"

	maxActivePerActor = 3
	leaseDuration     = 10 * time.Minute
	finishedRetention = 7 * 24 * time.Hour
	maxKeyLength      = 160
	pruneBatchSize    = 1000
)

// cancelSafetyInterval is how often a running attempt re-checks for
// cancellation without a notification.
const cancelSafetyInterval = 15 * time.Second

var (
	ErrNotFound    = errors.New("planning run not found")
	ErrAccess      = errors.New("workspace editor access required")
	ErrConflict    = errors.New("planning run request conflict")
	ErrCapacity    = errors.New("too many active planning runs")
	ErrUnavailable = errors.New("planning runs are not configured")
	ErrInvalid     = errors.New("invalid planning run request")
	ErrLeaseActive = errors.New("planning run is already running")
)

// Failure is an executor error whose message is safe to show the requester.
type Failure struct {
	Message string
	Cause   error
}

func (failure *Failure) Error() string { return failure.Message }
func (failure *Failure) Unwrap() error { return failure.Cause }

// Task is the stored request an executor turns into a result.
type Task struct {
	ID          string
	WorkspaceID string
	UserID      string
	Request     json.RawMessage
}

// Outcome is one finished planning result and its provider accounting.
type Outcome struct {
	Result    any
	Model     string
	RequestID string
	UsageJSON string
}

// Executor produces the result of one run kind inside a job attempt.
type Executor func(context.Context, Task) (Outcome, error)

// Run is the requester-facing state of a planning run.
type Run struct {
	ID           string          `json:"id"`
	WorkspaceID  string          `json:"workspace_id"`
	Kind         Kind            `json:"-"`
	State        string          `json:"state"`
	Revision     int             `json:"revision"`
	Result       json.RawMessage `json:"-"`
	ErrorMessage string          `json:"error_message,omitempty"`
	CreatedAt    time.Time       `json:"created_at"`
	UpdatedAt    time.Time       `json:"updated_at"`
}

type record struct {
	bun.BaseModel     `bun:"table:planning_runs"`
	ID                string `bun:",pk"`
	WorkspaceID       string
	UserID            string
	Kind              string
	State             string
	Revision          int
	Generation        int
	IdempotencyKey    string
	Fingerprint       string
	AuthorityJSON     string
	RequestJSON       string
	ResultJSON        string
	ErrorMessage      string
	Model             string
	ProviderRequestID string
	UsageJSON         string
	LeaseToken        string
	LeaseExpiresAt    *time.Time
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

type kindConfig struct {
	execute        Executor
	failureMessage string
}

// AIWorkNotifier tells the requester about work that outlasted their wait, in
// the transaction that ends it.
type AIWorkNotifier interface {
	RecordAIWork(context.Context, bun.IDB, notifications.AIWorkFacts)
}

type Service struct {
	db       *bun.DB
	kinds    map[Kind]kindConfig
	now      func() time.Time
	notifier AIWorkNotifier
}

func New(db *bun.DB) *Service {
	return &Service{db: db, kinds: map[Kind]kindConfig{}, now: func() time.Time { return time.Now().UTC() }}
}

// SetNotifier connects the notice a requester gets when a slow run ends.
func (service *Service) SetNotifier(notifier AIWorkNotifier) { service.notifier = notifier }

func (service *Service) notifyEnded(ctx context.Context, tx bun.IDB, stored record, failed bool, now time.Time) {
	if service.notifier == nil {
		return
	}
	service.notifier.RecordAIWork(ctx, tx, notifications.AIWorkFacts{
		RecipientUserID: stored.UserID, WorkspaceID: stored.WorkspaceID, Kind: notifications.AIWorkIdeas,
		WorkID: stored.ID, Failed: failed, StartedAt: stored.CreatedAt, EndedAt: now,
	})
}

// Register installs the executor of one kind. failureMessage is shown when the
// executor fails without a Failure of its own.
func (service *Service) Register(kind Kind, execute Executor, failureMessage string) {
	if service == nil || execute == nil {
		return
	}
	service.kinds[kind] = kindConfig{execute: execute, failureMessage: failureMessage}
}

// Available reports whether runs of kind can execute.
func (service *Service) Available(kind Kind) bool {
	if service == nil {
		return false
	}
	_, ok := service.kinds[kind]
	return ok
}

func authorize(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspaceID string, level workspaceaccess.Level, now time.Time) (workspaceaccess.StoredAuthority, error) {
	decision, err := workspaceaccess.NewAuthorizer(db).Authorize(ctx, workspaceID, actor, level)
	if err != nil {
		return workspaceaccess.StoredAuthority{}, err
	}
	if !decision.Allowed {
		return workspaceaccess.StoredAuthority{}, ErrAccess
	}
	return actor.WorkSnapshot(workspaceID, decision, now), nil
}

// lockActor serializes admission across an actor's Workspaces.
func lockActor(ctx context.Context, db bun.IDB, userID string) error {
	_, err := db.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('openpost:planning-runs:' || ?, 0))", userID)
	return err
}

// Create admits a run and enqueues its job. An empty key admits a new run; a
// repeated key returns the original run when the request is unchanged.
func (service *Service) Create(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, kind Kind, key string, request any) (Run, error) {
	if !service.Available(kind) {
		return Run{}, ErrUnavailable
	}
	key = strings.TrimSpace(key)
	if key == "" {
		key = uuid.NewString()
	}
	if len(key) < 8 || len(key) > maxKeyLength {
		return Run{}, ErrInvalid
	}
	payload, err := json.Marshal(request)
	if err != nil {
		return Run{}, fmt.Errorf("encode planning request: %w", err)
	}
	payload = database.StripJSONNUL(payload)
	digest := sha256.Sum256(append([]byte(string(kind)+"\x00"+workspaceID+"\x00"), payload...))
	stored, err := service.admit(ctx, actor, workspaceID, kind, key, payload, hex.EncodeToString(digest[:]))
	if err != nil {
		return Run{}, err
	}
	return decode(stored), nil
}

// admit returns the run already stored for key, or records and enqueues a new one.
func (service *Service) admit(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, kind Kind, key string, payload []byte, fingerprint string) (record, error) {
	var stored record
	err := service.db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		if err := lockActor(ctx, tx, actor.UserID); err != nil {
			return err
		}
		now := service.now()
		authority, err := authorize(ctx, tx, actor, workspaceID, workspaceaccess.LevelEdit, now)
		if err != nil {
			return err
		}
		err = tx.NewSelect().Model(&stored).Where("workspace_id = ? AND user_id = ? AND kind = ? AND idempotency_key = ?", workspaceID, actor.UserID, string(kind), key).Scan(ctx)
		if err == nil {
			if stored.Fingerprint != fingerprint {
				return ErrConflict
			}
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err := checkCapacity(ctx, tx, actor.UserID); err != nil {
			return err
		}
		authorityJSON, err := json.Marshal(authority)
		if err != nil {
			return err
		}
		stored = record{
			ID: uuid.NewString(), WorkspaceID: workspaceID, UserID: actor.UserID, Kind: string(kind),
			State: StateQueued, Revision: 1, Generation: 1, IdempotencyKey: key, Fingerprint: fingerprint,
			AuthorityJSON: string(authorityJSON), RequestJSON: string(payload), ResultJSON: "null", UsageJSON: "{}",
			CreatedAt: now, UpdatedAt: now,
		}
		if _, err := tx.NewInsert().Model(&stored).Exec(ctx); err != nil {
			return err
		}
		return enqueue(ctx, tx, stored)
	})
	return stored, err
}

// PruneFinished deletes finished runs older than their retention. Results are
// only read while the requester waits; the window keeps idempotent replays of
// a repeated request working. It deletes in short batches so it never blocks
// run admission behind one long statement.
func PruneFinished(ctx context.Context, db bun.IDB, now time.Time) (int64, error) {
	cutoff := now.UTC().Add(-finishedRetention)
	var pruned int64
	for {
		batch := db.NewSelect().Model((*record)(nil)).Column("id").
			Where("state IN (?, ?, ?) AND updated_at < ?", StateReady, StateFailed, StateCancelled, cutoff).
			Order("updated_at ASC").
			Limit(pruneBatchSize)
		result, err := db.NewDelete().Model((*record)(nil)).Where("id IN (?)", batch).Exec(ctx)
		if err != nil {
			return pruned, fmt.Errorf("prune finished planning runs: %w", err)
		}
		rows, err := result.RowsAffected()
		if err != nil {
			return pruned, fmt.Errorf("inspect pruned planning runs: %w", err)
		}
		pruned += rows
		if rows < pruneBatchSize {
			return pruned, nil
		}
		if err := ctx.Err(); err != nil {
			return pruned, err
		}
	}
}

// checkCapacity bounds the actor's active runs.
func checkCapacity(ctx context.Context, db bun.IDB, userID string) error {
	active, err := db.NewSelect().Model((*record)(nil)).Where("user_id = ? AND state IN (?, ?)", userID, StateQueued, StateRunning).Count(ctx)
	if err != nil {
		return err
	}
	if active >= maxActivePerActor {
		return ErrCapacity
	}
	return nil
}

func enqueue(ctx context.Context, db bun.IDB, stored record) error {
	payload, err := json.Marshal(jobregistry.PlanningRunPayload{RunID: stored.ID, Generation: stored.Generation})
	if err != nil {
		return err
	}
	_, _, err = jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: jobregistry.TypePlanningRun, Payload: string(payload)})
	return err
}

func (service *Service) load(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, kind Kind, id string, level workspaceaccess.Level) (record, error) {
	var stored record
	err := db.NewSelect().Model(&stored).Where("id = ? AND user_id = ? AND kind = ?", strings.TrimSpace(id), actor.UserID, string(kind)).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return record{}, ErrNotFound
	}
	if err != nil {
		return record{}, err
	}
	_, err = authorize(ctx, db, actor, stored.WorkspaceID, level, service.now())
	return stored, err
}

// Get returns the requester's run while they keep Workspace access.
func (service *Service) Get(ctx context.Context, actor workspaceaccess.ActorFacts, kind Kind, id string) (Run, error) {
	stored, err := service.load(ctx, service.db, actor, kind, id, workspaceaccess.LevelEdit)
	if err != nil {
		return Run{}, err
	}
	return decode(stored), nil
}

// Cancel stops an active run. The running attempt observes it and stops its
// provider request; a finished run is returned unchanged.
func (service *Service) Cancel(ctx context.Context, actor workspaceaccess.ActorFacts, kind Kind, id string) (Run, error) {
	var stored record
	err := service.db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		var err error
		stored, err = service.load(ctx, tx, actor, kind, id, workspaceaccess.LevelEdit)
		if err != nil || (stored.State != StateQueued && stored.State != StateRunning) {
			return err
		}
		stored.State = StateCancelled
		stored.Revision++
		stored.LeaseToken = ""
		stored.LeaseExpiresAt = nil
		stored.UpdatedAt = service.now()
		if _, err = tx.NewUpdate().Model(&stored).WherePK().Exec(ctx); err != nil {
			return err
		}
		return pgnotify.Notify(ctx, tx, pgnotify.ChannelPlanning, stored.ID)
	})
	if err != nil {
		return Run{}, err
	}
	return decode(stored), nil
}

func decode(stored record) Run {
	result := json.RawMessage(stored.ResultJSON)
	if stored.State != StateReady || len(result) == 0 {
		result = nil
	}
	return Run{
		ID: stored.ID, WorkspaceID: stored.WorkspaceID, Kind: Kind(stored.Kind), State: stored.State, Revision: stored.Revision,
		Result: result, ErrorMessage: stored.ErrorMessage, CreatedAt: stored.CreatedAt, UpdatedAt: stored.UpdatedAt,
	}
}

// HandleJob runs one attempt, fenced to the run generation and lease so a
// cancelled or recovered attempt never overwrites the stored outcome.
func (service *Service) HandleJob(ctx context.Context, payload string) error {
	decoded, err := jobregistry.DecodePlanningRunPayload(payload)
	if err != nil {
		return err
	}
	var stored record
	err = service.db.NewSelect().Model(&stored).Where("id = ?", decoded.RunID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if stored.Generation != decoded.Generation || (stored.State != StateQueued && stored.State != StateRunning) {
		return nil
	}
	config, ok := service.kinds[Kind(stored.Kind)]
	if !ok {
		return ErrUnavailable
	}
	if err := service.claim(ctx, &stored); err != nil {
		return err
	}
	return service.execute(ctx, stored, config)
}

// execute runs a claimed attempt under its stored authority.
func (service *Service) execute(ctx context.Context, stored record, config kindConfig) error {
	var authority workspaceaccess.StoredAuthority
	if err := json.Unmarshal([]byte(stored.AuthorityJSON), &authority); err != nil {
		return service.finish(ctx, stored, Outcome{}, "The saved request is invalid.")
	}
	decision, err := workspaceaccess.NewAuthorizer(service.db).AuthorizeStored(ctx, authority, workspaceaccess.LevelEdit)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return service.finish(ctx, stored, Outcome{}, "Workspace access no longer allows this request.")
	}
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	stopped := service.watch(runCtx, cancel, stored)
	outcome, err := config.execute(runCtx, Task{ID: stored.ID, WorkspaceID: stored.WorkspaceID, UserID: stored.UserID, Request: json.RawMessage(stored.RequestJSON)})
	cancel()
	if <-stopped {
		return nil
	}
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var exhausted *aiusage.Exhausted
		if errors.As(err, &exhausted) {
			return service.finish(ctx, stored, outcome, exhausted.Error())
		}
		message, cause := config.failureMessage, err
		var failure *Failure
		if errors.As(err, &failure) {
			if strings.TrimSpace(failure.Message) != "" {
				message = failure.Message
			}
			if failure.Cause != nil {
				cause = failure.Cause
			}
		}
		if ai.RefusesAccount(err) {
			message = ai.Unavailable
		}
		slog.WarnContext(ctx, "Planning run failed", "run_id", stored.ID, "kind", stored.Kind, "error", cause)
		return service.finish(ctx, stored, outcome, message)
	}
	return service.finish(ctx, stored, outcome, "")
}

// watch cancels the attempt when the requester cancels the run or its lease
// moves. Cancel notifies the run id; a slow re-check covers a lost notification
// or a lease taken by recovery. The returned channel reports whether the
// attempt was stopped.
func (service *Service) watch(ctx context.Context, cancel context.CancelFunc, stored record) <-chan bool {
	stopped := make(chan bool, 1)
	sub := pgnotify.Of(service.db).Subscribe(pgnotify.ChannelPlanning, func(payload string) bool { return payload == stored.ID })
	go func() {
		defer sub.Close()
		for {
			active, err := service.db.NewSelect().Model((*record)(nil)).
				Where("id = ? AND generation = ? AND state = ? AND lease_token = ?", stored.ID, stored.Generation, StateRunning, stored.LeaseToken).
				Exists(ctx)
			if ctx.Err() != nil {
				stopped <- false
				return
			}
			if err == nil && !active {
				cancel()
				stopped <- true
				return
			}
			if pgnotify.Wait(ctx, sub, cancelSafetyInterval) != nil {
				stopped <- false
				return
			}
		}
	}()
	return stopped
}

func (service *Service) claim(ctx context.Context, stored *record) error {
	now := service.now()
	token := uuid.NewString()
	result, err := service.db.NewUpdate().Model((*record)(nil)).
		Set("state = ?", StateRunning).Set("lease_token = ?", token).Set("lease_expires_at = ?", now.Add(leaseDuration)).
		Set("updated_at = ?", now).Set("revision = revision + 1").
		Where("id = ? AND generation = ? AND state IN (?, ?) AND (lease_expires_at IS NULL OR lease_expires_at < ?)", stored.ID, stored.Generation, StateQueued, StateRunning, now).
		Exec(ctx)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		return ErrLeaseActive
	}
	stored.LeaseToken = token
	stored.State = StateRunning
	return nil
}

func (service *Service) finish(ctx context.Context, stored record, outcome Outcome, message string) error {
	state, resultJSON := StateReady, []byte("null")
	if message == "" {
		encoded, err := json.Marshal(outcome.Result)
		if err != nil {
			state, message = StateFailed, service.kinds[Kind(stored.Kind)].failureMessage
		} else {
			resultJSON = database.StripJSONNUL(encoded)
		}
	} else {
		state = StateFailed
	}
	usage := strings.TrimSpace(outcome.UsageJSON)
	if usage == "" || !json.Valid([]byte(usage)) {
		usage = "{}"
	}
	now := service.now()
	return service.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		result, err := tx.NewUpdate().Model((*record)(nil)).
			Set("state = ?", state).Set("result_json = ?", string(resultJSON)).Set("error_message = ?", message).
			Set("model = ?", bounded(outcome.Model, 200)).Set("provider_request_id = ?", bounded(outcome.RequestID, 256)).Set("usage_json = ?", usage).
			Set("lease_token = ''").Set("lease_expires_at = NULL").Set("updated_at = ?", now).Set("revision = revision + 1").
			Where("id = ? AND generation = ? AND state = ? AND lease_token = ?", stored.ID, stored.Generation, StateRunning, stored.LeaseToken).
			Exec(ctx)
		if err != nil {
			return err
		}
		if rows, err := result.RowsAffected(); err != nil || rows == 0 {
			return err
		}
		service.notifyEnded(ctx, tx, stored, state == StateFailed, now)
		return nil
	})
}

func bounded(value string, maximum int) string {
	runes := []rune(value)
	if len(runes) > maximum {
		runes = runes[:maximum]
	}
	return string(runes)
}

// MarkTerminalJobFailure fails a run whose job exhausted its attempts.
func (service *Service) MarkTerminalJobFailure(ctx context.Context, db bun.IDB, payload string) error {
	decoded, err := jobregistry.DecodePlanningRunPayload(payload)
	if err != nil {
		return err
	}
	now := service.now()
	result, err := db.NewUpdate().Model((*record)(nil)).
		Set("state = ?", StateFailed).Set("error_message = ?", "This request was interrupted. Try again.").
		Set("lease_token = ''").Set("lease_expires_at = NULL").Set("updated_at = ?", now).Set("revision = revision + 1").
		Where("id = ? AND generation = ? AND state IN (?, ?)", decoded.RunID, decoded.Generation, StateQueued, StateRunning).
		Exec(ctx)
	if err != nil {
		return err
	}
	if rows, err := result.RowsAffected(); err != nil || rows == 0 {
		return err
	}
	var stored record
	if err := db.NewSelect().Model(&stored).Where("id = ?", decoded.RunID).Scan(ctx); err != nil {
		return err
	}
	service.notifyEnded(ctx, db, stored, true, now)
	return nil
}
