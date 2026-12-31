// Package mediageneration makes videos, images and audio with a
// generation key, and saves the results to Media.
package mediageneration

import (
	"context"
	"errors"
	"io"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/uptrace/bun"
)

var (
	ErrAccess      = errors.New("media generation access denied")
	ErrInvalid     = errors.New("invalid media generation request")
	ErrNotFound    = errors.New("media generation not found")
	ErrConflict    = errors.New("media generation request conflict")
	ErrUnavailable = errors.New("media generation unavailable")
	// ErrNotConnected means neither the Workspace nor the server has a usable key.
	ErrNotConnected = errors.New("media generation needs an API key")
	ErrForbidden    = errors.New("managing the generation key requires workspace admin access in a browser session")
)

// InputError explains which input file cannot be used.
type InputError struct{ Message string }

func (e *InputError) Error() string { return e.Message }

const (
	StateQueued     = "queued"
	StateGenerating = "generating"
	StateSaving     = "saving"
	StateCompleted  = "completed"
	StateFailed     = "failed"
)

//nolint:revive // This name identifies the request in the shared API schema.
type MediaGenerationRequest struct {
	WorkspaceID string              `json:"workspace_id" minLength:"1" maxLength:"200"`
	Model       string              `json:"model" minLength:"1" maxLength:"200" doc:"Model ID from the model list"`
	Mode        string              `json:"mode" minLength:"1" maxLength:"200" doc:"One of the modes the model lists"`
	Prompt      string              `json:"prompt,omitempty" maxLength:"60000"`
	Inputs      map[string][]string `json:"inputs,omitempty" doc:"Media IDs for each input the mode lists. An input that takes one file gets one ID."`
	Options     map[string]any      `json:"options,omitempty" doc:"Values for the options the mode lists. Leave an option out to use its default."`
}

//nolint:revive // This name identifies the run in the shared API schema.
type MediaGenerationRun struct {
	ID             string              `json:"id"`
	WorkspaceID    string              `json:"workspace_id"`
	Model          string              `json:"model"`
	ModelName      string              `json:"model_name"`
	Mode           string              `json:"mode"`
	Type           string              `json:"type" doc:"video, image or audio"`
	Prompt         string              `json:"prompt"`
	Inputs         map[string][]string `json:"inputs"`
	Options        map[string]any      `json:"options"`
	State          string              `json:"state" enum:"queued,generating,saving,completed,failed"`
	ErrorMessage   string              `json:"error_message"`
	ResultMediaIDs []string            `json:"result_media_ids" nullable:"false"`
	CostMicrousd   *int64              `json:"cost_microusd" doc:"What the provider charged, in millionths of a US dollar"`
	CreatedAt      time.Time           `json:"created_at"`
	UpdatedAt      time.Time           `json:"updated_at"`
}

type connection struct {
	bun.BaseModel       `bun:"table:media_generation_connections"`
	WorkspaceID         string `bun:",pk"`
	Provider            string
	CredentialEncrypted []byte `json:"-"`
	UpdatedAt           time.Time
}

type record struct {
	bun.BaseModel `bun:"table:media_generation_runs"`
	ID            string `bun:",pk"`
	WorkspaceID   string
	UserID        string
	Provider      string
	// ServerKey means the server pays, not the Workspace.
	ServerKey bool

	IdempotencyKey string
	Fingerprint    string
	RequestJSON    string
	AuthorityJSON  string
	ModelName      string
	MediaType      string
	ProviderJobID  string
	State          string
	ErrorMessage   string
	CostMicrousd   *int64
	CreatedAt      time.Time
	UpdatedAt      time.Time
	// uncharged is set when the provider ended the run without a price.
	uncharged bool `bun:"-"`
}

func (r *record) account() ai.MediaAccount {
	return ai.MediaAccount{Provider: r.Provider, ServerKey: r.ServerKey}
}

type result struct {
	bun.BaseModel `bun:"table:media_generation_results"`
	RunID         string `bun:",pk"`
	Position      int    `bun:",pk"`
	MediaID       string
}

type upload struct {
	bun.BaseModel `bun:"table:media_generation_uploads"`
	WorkspaceID   string `bun:",pk"`
	MediaID       string `bun:",pk"`
	Provider      string `bun:",pk"`
	URL           string `bun:"url"`
	ExpiresAt     time.Time
}

// MediaImport is one finished file on its way into Media. Importing the same
// run and position again returns the media saved the first time.
type MediaImport struct {
	WorkspaceID, UserID, RunID string
	Position                   int
	Provider, Filename, Recipe string
	ContentType, SourceMediaID string
	// Open downloads the file. It is not called for media that is already saved.
	Open func(context.Context) (content io.ReadCloser, size int64, err error)
}

type MediaImporter interface {
	ImportGeneratedMedia(context.Context, MediaImport) (string, error)
}

// pending asks the queue to run the job again after a while.
type pending struct{ after time.Duration }

func (pending) Error() string { return "media generation awaiting provider" }

// IsPending reports when a job that is waiting for the provider runs again.
func IsPending(err error) (time.Duration, bool) {
	var wait pending
	if errors.As(err, &wait) {
		return wait.after, true
	}
	return 0, false
}

func terminal(state string) bool { return state == StateCompleted || state == StateFailed }
