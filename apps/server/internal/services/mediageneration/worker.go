package mediageneration

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"os"
	"strings"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	maxResultBytes = 1 << 30
	submitWindow   = time.Hour
	resultWindow   = 24 * time.Hour
)

const (
	messageKey         = "The provider does not accept the saved API key. An admin can change it in Settings."
	messageNoAnswer    = "The provider did not answer. Try again later."
	messageNotFinished = "The generation did not finish."
	messageNoFile      = "The generation finished without a file OpenPost can save."
	messageAccess      = "Workspace access changed before the generation could start."
	messageNotSaved    = "The result could not be saved to Media."
	messageSaving      = "The result could not be saved to Media yet. OpenPost keeps trying without generating again."
)

// HandleJob advances one run. Every step can be repeated: the run ID is the
// provider's idempotency key and each result has a stable Media ID.
func (s *Service) HandleJob(ctx context.Context, payload string) error {
	stored, err := loadPayload(ctx, s.db, payload)
	if err != nil || stored == nil || terminal(stored.State) {
		return err
	}
	var request MediaGenerationRequest
	var authority workspaceaccess.StoredAuthority
	if json.Unmarshal([]byte(stored.RequestJSON), &request) != nil || json.Unmarshal([]byte(stored.AuthorityJSON), &authority) != nil {
		return s.fail(ctx, stored, messageNotFinished)
	}
	at, err := s.accountAccess(ctx, stored.WorkspaceID, stored.account())
	if errors.Is(err, ErrNotConnected) {
		return s.fail(ctx, stored, messageKey)
	}
	if err != nil {
		return err
	}
	var job ai.MediaJob
	if stored.ProviderJobID == "" {
		job, err = s.submit(ctx, stored, request, authority, at)
	} else {
		job, err = at.MediaJob(ctx, at.key, stored.ProviderJobID)
	}
	if err != nil {
		return s.settleError(ctx, stored, err)
	}
	switch job.State {
	case ai.MediaJobSucceeded:
		stored.CostMicrousd = job.CostMicrousd
		return s.saveResults(ctx, stored, request, job, at)
	case ai.MediaJobFailed:
		stored.CostMicrousd, stored.uncharged = job.CostMicrousd, job.CostMicrousd == nil
		if job.Message == "" {
			job.Message = messageNotFinished
		}
		return s.fail(ctx, stored, job.Message)
	default:
		if stored.State != StateGenerating {
			stored.State = StateGenerating
			if err := save(ctx, s.db, stored); err != nil {
				return err
			}
		}
		return s.wait(ctx, stored)
	}
}

func (s *Service) submit(ctx context.Context, stored *record, request MediaGenerationRequest, authority workspaceaccess.StoredAuthority, at access) (ai.MediaJob, error) {
	decision, err := workspaceaccess.NewAuthorizer(s.db).AuthorizeStored(ctx, authority, workspaceaccess.LevelEdit)
	if err != nil {
		return ai.MediaJob{}, err
	}
	if !decision.Allowed {
		return ai.MediaJob{}, &ai.MediaRefused{Message: messageAccess}
	}
	prepared, err := s.providerRequest(ctx, at, request)
	if err != nil {
		return ai.MediaJob{}, err
	}
	// The ledger holds what the instance pays. A Workspace key pays for itself.
	first := false
	if stored.ServerKey {
		identity := aiusage.EditorIdentity{WorkspaceID: stored.WorkspaceID, UserID: stored.UserID, RunID: ledgerID(stored)}
		if first, err = aiusage.RecordGenerationDispatch(ctx, s.db, identity, authority.OrganizationID, stored.Provider, request.Model, "media_generation"); err != nil {
			return ai.MediaJob{}, err
		}
	}
	job, err := at.SubmitMedia(ctx, at.key, stored.ID, prepared)
	if err != nil {
		// After an earlier attempt without an answer, a refusal proves nothing about its cost.
		var refused *ai.MediaRefused
		stored.uncharged = first && errors.As(err, &refused)
		return ai.MediaJob{}, err
	}
	stored.ProviderJobID, stored.State = job.ID, StateGenerating
	// Keep the job ID even when the worker is shutting down.
	writeCtx, cancel := outlive(ctx)
	defer cancel()
	return job, save(writeCtx, s.db, stored)
}

func ledgerID(stored *record) string { return "media:" + stored.ID }

// outlive allows a last write after the job was stopped or ran out of time.
func outlive(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
}

// settleError ends the run when repeating the call cannot help.
func (s *Service) settleError(ctx context.Context, stored *record, err error) error {
	var refused *ai.MediaRefused
	var input *InputError
	switch {
	case errors.As(err, &refused):
		return s.fail(ctx, stored, refused.Message)
	case errors.As(err, &input):
		return s.fail(ctx, stored, input.Message)
	case errors.Is(err, ai.ErrMediaKey):
		return s.fail(ctx, stored, messageKey)
	case errors.Is(err, ai.ErrMediaUnavailable):
		window := submitWindow
		if stored.ProviderJobID != "" {
			window = resultWindow
		}
		if time.Since(stored.CreatedAt) > window {
			return s.fail(ctx, stored, messageNoAnswer)
		}
		return s.wait(ctx, stored)
	}
	return err
}

// wait checks often at first, then less, because videos take minutes. It ends
// a run the provider never finishes.
func (s *Service) wait(ctx context.Context, stored *record) error {
	switch age := time.Since(stored.CreatedAt); {
	case age > resultWindow:
		return s.fail(ctx, stored, messageNotFinished)
	case age < time.Minute:
		return pending{4 * time.Second}
	case age < 15*time.Minute:
		return pending{10 * time.Second}
	default:
		return pending{time.Minute}
	}
}

func (s *Service) saveResults(ctx context.Context, stored *record, request MediaGenerationRequest, job ai.MediaJob, at access) error {
	stored.State = StateSaving
	if err := save(ctx, s.db, stored); err != nil {
		return err
	}
	results := make([]result, 0, len(job.Outputs))
	for position, output := range job.Outputs {
		kind, _, _ := strings.Cut(output.ContentType, "/")
		if kind != "video" && kind != "image" && kind != "audio" {
			continue
		}
		mediaID, err := s.importOutput(ctx, stored, request, position, output, at)
		if err != nil {
			// A transfer that took too long is a wait like any other, not a failed attempt.
			writeCtx, cancel := outlive(ctx)
			defer cancel()
			if time.Since(stored.CreatedAt) > resultWindow {
				return s.fail(writeCtx, stored, messageNotSaved)
			}
			stored.ErrorMessage = messageSaving
			if err := save(writeCtx, s.db, stored); err != nil {
				return err
			}
			return pending{time.Minute}
		}
		results = append(results, result{RunID: stored.ID, Position: position, MediaID: mediaID})
	}
	if len(results) == 0 {
		return s.fail(ctx, stored, messageNoFile)
	}
	// The files tell what was made: some audio models return a video.
	kind, _, _ := strings.Cut(job.Outputs[results[0].Position].ContentType, "/")
	stored.State, stored.ErrorMessage, stored.MediaType = StateCompleted, "", kind
	return s.end(ctx, stored, results)
}

func (s *Service) importOutput(ctx context.Context, stored *record, request MediaGenerationRequest, position int, output ai.MediaOutput, at access) (string, error) {
	recipe, err := json.Marshal(struct {
		Request   MediaGenerationRequest `json:"request"`
		ModelName string                 `json:"model_name"`
		JobID     string                 `json:"provider_job_id"`
	}{request, stored.ModelName, stored.ProviderJobID})
	if err != nil {
		return "", err
	}
	return s.importer.ImportGeneratedMedia(ctx, MediaImport{
		WorkspaceID: stored.WorkspaceID, UserID: stored.UserID, RunID: stored.ID, Position: position, Provider: stored.Provider,
		Filename: filename(request.Prompt, stored.ModelName, position, output.ContentType), Recipe: string(recipe),
		ContentType: output.ContentType, SourceMediaID: onlyInput(request),
		Open: func(ctx context.Context) (io.ReadCloser, int64, error) { return download(ctx, at, output) },
	})
}

// download keeps the file on disk, because Media needs the size before it stores one.
func download(ctx context.Context, provider ai.MediaProvider, output ai.MediaOutput) (io.ReadCloser, int64, error) {
	body, err := provider.DownloadMedia(ctx, output, maxResultBytes)
	if err != nil {
		return nil, 0, err
	}
	defer body.Close()
	created, err := os.CreateTemp("", "openpost-generation-*")
	if err != nil {
		return nil, 0, err
	}
	file := temporaryFile{created}
	size, err := io.Copy(file, io.LimitReader(body, maxResultBytes+1))
	if err == nil && (size == 0 || size > maxResultBytes) {
		err = ai.ErrMediaUnavailable
	}
	if err == nil {
		_, err = file.Seek(0, io.SeekStart)
	}
	if err != nil {
		_ = file.Close()
		return nil, 0, err
	}
	return file, size, nil
}

// temporaryFile is gone once it is closed.
type temporaryFile struct{ *os.File }

func (f temporaryFile) Close() error {
	return errors.Join(f.File.Close(), os.Remove(f.Name()))
}

// onlyInput names the file a result was made from when there is exactly one.
func onlyInput(request MediaGenerationRequest) string {
	if len(request.Inputs) != 1 {
		return ""
	}
	for _, ids := range request.Inputs {
		if len(ids) == 1 {
			return ids[0]
		}
	}
	return ""
}

var extensions = map[string]string{
	"video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm",
	"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif",
	"audio/mpeg": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mp4": ".m4a", "audio/ogg": ".ogg", "audio/flac": ".flac",
}

// filename starts with the prompt, because that is what people search for.
func filename(prompt, model string, position int, contentType string) string {
	name := strings.Join(strings.FieldsFunc(prompt, func(r rune) bool { return strings.ContainsRune(" \t\r\n/\\:*?\"<>|", r) }), " ")
	if name == "" {
		name = model
	}
	if runes := []rune(name); len(runes) > 60 {
		name = strings.TrimSpace(string(runes[:60]))
	}
	name = strings.Trim(name, ". ")
	if name == "" {
		name = "generation"
	}
	if position > 0 {
		name = fmt.Sprintf("%s %d", name, position+1)
	}
	kind, _, _ := mime.ParseMediaType(contentType)
	return name + extensions[kind]
}

func (s *Service) fail(ctx context.Context, stored *record, message string) error {
	stored.State, stored.ErrorMessage = StateFailed, message
	return s.end(ctx, stored, nil)
}

// end stores the state no later attempt changes and tells the person who asked.
func (s *Service) end(ctx context.Context, stored *record, results []result) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if len(results) > 0 {
			if _, err := tx.NewInsert().Model(&results).On("CONFLICT (run_id, position) DO NOTHING").Exec(ctx); err != nil {
				return err
			}
		}
		return s.settle(ctx, tx, stored)
	})
}

func (s *Service) settle(ctx context.Context, tx bun.IDB, stored *record) error {
	if err := save(ctx, tx, stored); err != nil {
		return err
	}
	if stored.ServerKey {
		cost := stored.CostMicrousd
		if cost == nil && stored.uncharged {
			cost = new(int64)
		}
		if err := aiusage.SetGenerationOutcome(ctx, tx, ledgerID(stored), stored.ProviderJobID, stored.State, cost); err != nil {
			return err
		}
	}
	s.notifyEnded(ctx, tx, stored)
	return nil
}

func (s *Service) notifyEnded(ctx context.Context, tx bun.IDB, stored *record) {
	if s.notifier == nil {
		return
	}
	s.notifier.RecordAIWork(ctx, tx, notifications.AIWorkFacts{
		RecipientUserID: stored.UserID, WorkspaceID: stored.WorkspaceID, Kind: notifications.AIWorkMedia,
		WorkID: stored.ID, Failed: stored.State != StateCompleted, StartedAt: stored.CreatedAt, EndedAt: stored.UpdatedAt,
	})
}

func save(ctx context.Context, db bun.IDB, stored *record) error {
	stored.UpdatedAt = time.Now().UTC()
	changed, err := db.NewUpdate().Model(stored).
		Column("provider_job_id", "media_type", "state", "error_message", "cost_microusd", "updated_at").
		Where("id = ? AND state NOT IN (?, ?)", stored.ID, StateCompleted, StateFailed).Exec(ctx)
	if err != nil {
		return err
	}
	count, err := changed.RowsAffected()
	if err == nil && count != 1 {
		return ErrConflict
	}
	return err
}

func loadPayload(ctx context.Context, db bun.IDB, payload string) (*record, error) {
	var input struct {
		RunID string `json:"run_id"`
	}
	if json.Unmarshal([]byte(payload), &input) != nil || input.RunID == "" {
		return nil, ErrInvalid
	}
	var stored record
	err := db.NewSelect().Model(&stored).Where("id = ?", input.RunID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &stored, err
}

// MarkTerminalJobFailure shares the queue's transaction, so a job that will
// not run again never leaves its run looking active.
func (s *Service) MarkTerminalJobFailure(ctx context.Context, db bun.IDB, payload string) error {
	stored, err := loadPayload(ctx, db, payload)
	if errors.Is(err, ErrInvalid) || stored == nil || (err == nil && terminal(stored.State)) {
		return nil
	}
	if err != nil {
		return err
	}
	stored.State, stored.ErrorMessage = StateFailed, messageNotFinished
	return s.settle(ctx, db, stored)
}
