package workflows

import (
	"errors"
	"time"

	"github.com/openpost/backend/internal/bytebudget"
)

const (
	// Workflow size budgets enforced before allocating expanded values or
	// marshaling run snapshots. Limits fit realistic multi-step content
	// workflows (up to 40 steps, 256 KiB HTTP/feed/transform payloads, two-input
	// merges, and multi-step list pipelines that persist both inputs and outputs)
	// while capping peak worker memory and persisted workflow_runs rows:
	//   - maxDefinitionBytes (256 KiB): authored workflow definition JSON.
	//   - maxSourceInputBytes (64 KiB): manually supplied trigger/preview source JSON.
	//   - maxNodeTestDataBytes (256 KiB): single-node test supplied data JSON.
	//   - maxResolvedFieldBytes (256 KiB): one resolved input field (matches a full
	//     step output passed by reference into a later step).
	//   - maxResolvedStepInputBytes (512 KiB): all resolved inputs of one step
	//     combined, including nested objects, arrays, keys, and JSON escaping.
	//   - maxStepOutputBytes (256 KiB): JSON-encoded output of a transform, HTTP,
	//     feed, code, or AI step.
	//   - maxRunStepsBytes (4 MiB): total JSON persisted in
	//     workflow_runs.results_json across all steps of a run.
	maxDefinitionBytes        int64 = 256 * 1024
	maxSourceInputBytes       int64 = 64 * 1024
	maxNodeTestDataBytes      int64 = 256 * 1024
	maxResolvedFieldBytes     int64 = 256 * 1024
	maxResolvedStepInputBytes int64 = 512 * 1024
	maxStepOutputBytes        int64 = 256 * 1024
	maxRunStepsBytes          int64 = 4 * 1024 * 1024

	// failureRecordHeadroom lets a run persist one compact failed StepResult
	// (omitting oversized inputs/output) when prior succeeded steps already sit
	// near maxRunStepsBytes, so the run finishes cleanly in StateFailed.
	failureRecordHeadroom int64 = 4 * 1024

	// maxInternalControlBytes bounds small internal envelopes (job payloads,
	// authority records, credential redaction tokens, quoted reference keys).
	maxInternalControlBytes int64 = 64 * 1024
)

// sizeLimitError reports that a workflow value or run exceeded a byte budget.
// It matches ErrSizeLimit, ErrInvalid, and bytebudget.ErrExceeded while keeping
// Error() a short, lowercase user-facing sentence consistent with other step errors.
type sizeLimitError struct {
	message string
	cause   error
}

func (e *sizeLimitError) Error() string { return e.message }

func (e *sizeLimitError) Unwrap() []error {
	if e.cause == nil {
		return []error{ErrSizeLimit, ErrInvalid}
	}
	return []error{ErrSizeLimit, ErrInvalid, e.cause}
}

func newSizeLimitError(message string, cause error) error {
	return &sizeLimitError{message: message, cause: cause}
}

func fieldLimitError(cause error) error {
	return newSizeLimitError("resolved field exceeds the 256 KiB limit", cause)
}

func stepInputLimitError(cause error) error {
	return newSizeLimitError("resolved step inputs exceed the 512 KiB limit", cause)
}

func stepOutputLimitError(cause error) error {
	return newSizeLimitError("step output exceeds the 256 KiB limit", cause)
}

func runSizeLimitError(cause error) error {
	return newSizeLimitError("workflow run data exceeds the 4 MiB limit", cause)
}

func translateInputBudgetError(err error) error {
	var exceeded *bytebudget.ExceededError
	if errors.As(err, &exceeded) && exceeded.Scope == "step" {
		return stepInputLimitError(err)
	}
	return fieldLimitError(err)
}

func marshalControlJSON(value any) ([]byte, error) {
	return bytebudget.MarshalJSON(bytebudget.New(maxInternalControlBytes), value)
}

func marshalBudgeted(value any, limit int64, message string) ([]byte, error) {
	raw, err := bytebudget.MarshalJSON(bytebudget.New(limit), value)
	if err != nil {
		if errors.Is(err, bytebudget.ErrExceeded) {
			return nil, newSizeLimitError(message, err)
		}
		return nil, err
	}
	return raw, nil
}

// reserveStepResults explicitly measures each StepResult's plain JSON Inputs
// and Output maps before marshaling results_json.
func reserveStepResults(b *bytebudget.Budget, results []StepResult) error {
	if err := b.Reserve(2); err != nil { // []
		return err
	}
	for i, step := range results {
		// {"step_id":,"kind":,"name":,"state":,"inputs":,"output":,"started_at":""} = 73 bytes
		overhead := int64(73) +
			bytebudget.JSONStringBytes(step.StepID) +
			bytebudget.JSONStringBytes(step.Kind) +
			bytebudget.JSONStringBytes(step.Name) +
			bytebudget.JSONStringBytes(step.State) +
			int64(len(step.StartedAt.Format(time.RFC3339Nano)))
		if step.Error != "" {
			overhead += 9 + bytebudget.JSONStringBytes(step.Error) // ,"error":
		}
		if step.CompletedAt != nil {
			overhead += 18 + int64(len(step.CompletedAt.Format(time.RFC3339Nano))) // ,"completed_at":""
		}
		if i > 0 {
			overhead++
		}
		if err := b.Reserve(overhead); err != nil {
			return err
		}
		if err := bytebudget.ReserveJSON(b, step.Inputs); err != nil {
			return err
		}
		if err := bytebudget.ReserveJSON(b, step.Output); err != nil {
			return err
		}
	}
	return nil
}

func reserveFeedOutput(b *bytebudget.Budget, items []SourceItem) error {
	// {"count":,"items":[]} plus integer count digits
	if err := b.Reserve(32); err != nil {
		return err
	}
	for i, item := range items {
		overhead := int64(64) +
			bytebudget.JSONStringBytes(item.ID) +
			bytebudget.JSONStringBytes(item.Title) +
			bytebudget.JSONStringBytes(item.Body) +
			bytebudget.JSONStringBytes(item.URL)
		if item.PublishedAt != nil {
			overhead += 16 + bytebudget.JSONStringBytes(*item.PublishedAt)
		}
		if i > 0 {
			overhead++
		}
		if err := b.Reserve(overhead); err != nil {
			return err
		}
	}
	return nil
}
