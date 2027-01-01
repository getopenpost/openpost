package ai

import (
	"context"
	"errors"
	"io"
)

// MediaProvider runs video, image and audio models. A provider describes its
// own models, so a new model or setting needs no change here.
type MediaProvider interface {
	MediaModels(context.Context) ([]GenerationModel, error)
	CheckMediaKey(ctx context.Context, key string) error
	EstimateMedia(ctx context.Context, key string, request MediaRequest) (int64, error)
	UploadMedia(ctx context.Context, key, contentType string, size int64, body io.Reader) (string, error)
	// SubmitMedia may be repeated with the same requestID: the provider starts
	// one job for it and answers with that job again.
	SubmitMedia(ctx context.Context, key, requestID string, request MediaRequest) (MediaJob, error)
	MediaJob(ctx context.Context, key, id string) (MediaJob, error)
	DownloadMedia(ctx context.Context, output MediaOutput, limit int64) (io.ReadCloser, error)
}

var (
	// ErrMediaKey means the provider does not accept the API key.
	ErrMediaKey = errors.New("the provider does not accept this API key")
	// ErrMediaUnavailable means the provider gave no usable answer. The same
	// call can be repeated.
	ErrMediaUnavailable = errors.New("the provider did not answer")
)

// MediaAccount is the provider account a request belongs to.
type MediaAccount struct {
	Provider string
	// ServerKey means the key set on the server, not the Workspace's own.
	ServerKey bool
}

// MediaRefused carries the provider answer to a request it will not run.
type MediaRefused struct{ Message string }

func (e *MediaRefused) Error() string { return e.Message }

type GenerationModel struct {
	ID          string           `json:"id"`
	Name        string           `json:"name"`
	Type        string           `json:"type" doc:"What the model makes: video, image or audio"`
	Description string           `json:"description,omitempty"`
	Modes       []GenerationMode `json:"modes" nullable:"false" doc:"Ways to use the model, each with its own inputs and options"`
}

type GenerationMode struct {
	ID      string             `json:"id"`
	Label   string             `json:"label"`
	Inputs  []GenerationInput  `json:"inputs" nullable:"false"`
	Options []GenerationOption `json:"options" nullable:"false"`
}

type GenerationInput struct {
	Name        string  `json:"name"`
	Type        string  `json:"type" doc:"Kind of file: image, video or audio"`
	List        bool    `json:"list" doc:"Takes several files"`
	Required    bool    `json:"required"`
	Max         int     `json:"max,omitempty" doc:"Most files a list takes"`
	MinSeconds  float64 `json:"min_seconds,omitempty"`
	MaxSeconds  float64 `json:"max_seconds,omitempty"`
	Description string  `json:"description,omitempty"`
}

type GenerationOption struct {
	Name        string   `json:"name"`
	Type        string   `json:"type" doc:"string, integer, number or boolean"`
	Values      []any    `json:"values,omitempty" doc:"The accepted values, when the option is a choice"`
	Min         *float64 `json:"min,omitempty"`
	Max         *float64 `json:"max,omitempty"`
	Default     any      `json:"default,omitempty" doc:"Used when the option is left out"`
	Required    bool     `json:"required,omitempty"`
	Description string   `json:"description,omitempty"`
}

// MediaRequest names inputs and options as the model list does. An input is a
// link, or a list of links.
type MediaRequest struct {
	Model   string         `json:"model"`
	Mode    string         `json:"mode,omitempty"`
	Prompt  string         `json:"prompt,omitempty"`
	Inputs  map[string]any `json:"inputs,omitempty"`
	Options map[string]any `json:"options,omitempty"`
}

type MediaJobState string

const (
	MediaJobRunning   MediaJobState = "running"
	MediaJobSucceeded MediaJobState = "succeeded"
	MediaJobFailed    MediaJobState = "failed"
)

type MediaJob struct {
	ID           string
	State        MediaJobState
	Message      string
	Outputs      []MediaOutput
	CostMicrousd *int64
}

type MediaOutput struct{ URL, ContentType string }
