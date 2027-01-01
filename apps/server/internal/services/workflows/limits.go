package workflows

import (
	"errors"
	"time"

	"github.com/openpost/backend/internal/bytebudget"
)

const (
	// Workflow size limits enforced before allocating expanded values or
	// encoding run snapshots. All data limits share one content-byte measure
	// (bytebudget.ReserveValue: text's own UTF-8 bytes plus a small fixed cost
	// per JSON node, without JSON HTML-escape inflation).
	//
	//   - maxDefinitionBytes (256 KiB): authored workflow definition JSON.
	//   - maxSourceInputBytes (64 KiB): manually supplied trigger/preview source JSON.
	//   - maxNodeTestDataBytes (256 KiB): single-node test supplied data JSON.
	//   - maxHTTPResponseBytes (256 KiB): raw HTTP response body cap.
	//   - maxHTTPHeadersBytes (16 KiB): combined cap on retained safe HTTP headers.
	//   - maxStepOutputBytes (288 KiB): one step output (always fits a 256 KiB
	//     HTTP response body together with its status, headers, and metadata).
	//   - maxResolvedFieldBytes (288 KiB): one resolved input field (matches
	//     maxStepOutputBytes so a next step can use any full HTTP body or step
	//     output whole, including with a template wrapper).
	//   - maxResolvedStepInputBytes (576 KiB): all resolved inputs of one step
	//     combined (fits two full outputs, e.g. merge or body + headers).
	//   - maxRunStepsBytes (4 MiB): total measured content across all steps in
	//     workflow_runs.results_json.
	//   - failureRecordHeadroom (4 KiB): headroom to persist one compact failed
	//     StepResult when prior steps already sit near maxRunStepsBytes.
	//   - compactEffectHeadroom (16 KiB) / maxCompactOutputBytes (8 KiB): headroom
	//     and output cap when compacting an already-executed side-effecting step's
	//     oversized output so its IDs, status, and links stay recorded as succeeded.
	//   - maxInternalControlBytes (64 KiB): small internal envelopes (job payloads,
	//     authority records, redaction variants, quoted reference keys).
	//   - bytebudget.MaxJSONDepth (10000): nesting limit matching Go's encoding/json.
	//
	// Worst-case encoded size of a run: run snapshots are encoded without HTML
	// escaping (SetEscapeHTML(false)) into PostgreSQL jsonb, so ordinary text,
	// HTML, and JSON runs encode at ~1.0x measured size (~4 MiB). Pathological
	// inputs expand at most 6x for strings of ASCII control bytes (\u0001) and
	// 6.25x for dense 24-byte float64 arrays, bounding the worst encoded
	// results_json row at 6.25 * (4 MiB + 16 KiB) = 25.1 MiB (24 MiB for text).
	maxDefinitionBytes        int64 = 256 * 1024
	maxSourceInputBytes       int64 = 64 * 1024
	maxNodeTestDataBytes      int64 = 256 * 1024
	maxHTTPResponseBytes      int64 = 256 * 1024
	maxHTTPHeadersBytes       int64 = 16 * 1024
	maxStepOutputBytes        int64 = 288 * 1024
	maxResolvedFieldBytes     int64 = 288 * 1024
	maxResolvedStepInputBytes int64 = 576 * 1024
	maxRunStepsBytes          int64 = 4 * 1024 * 1024
	failureRecordHeadroom     int64 = 4 * 1024
	compactEffectHeadroom     int64 = 16 * 1024
	maxCompactOutputBytes     int64 = 8 * 1024
	maxInternalControlBytes   int64 = 64 * 1024
)

// sizeLimitError reports that a workflow value or run exceeded a size or depth
// budget. It matches ErrSizeLimit, ErrInvalid, and bytebudget.ErrExceeded while
// keeping Error() a short, lowercase user-facing sentence.
type sizeLimitError struct {
	message string
	cause   error
}

func (e *sizeLimitError) Error() string { return e.message }

func (e *sizeLimitError) Unwrap() []error {
	if e.cause == nil {
		return []error{ErrSizeLimit, ErrInvalid, bytebudget.ErrExceeded}
	}
	if errors.Is(e.cause, bytebudget.ErrExceeded) {
		return []error{ErrSizeLimit, ErrInvalid, e.cause}
	}
	return []error{ErrSizeLimit, ErrInvalid, bytebudget.ErrExceeded, e.cause}
}

func newSizeLimitError(message string, cause error) error {
	return &sizeLimitError{message: message, cause: cause}
}

func isDepthExceeded(err error) bool {
	var exceeded *bytebudget.ExceededError
	return errors.As(err, &exceeded) && exceeded.DepthExceeded
}

func depthLimitError(cause error) error {
	return newSizeLimitError("data exceeds the 10000-level nesting limit", cause)
}

func fieldLimitError(cause error) error {
	if isDepthExceeded(cause) {
		return depthLimitError(cause)
	}
	return newSizeLimitError("resolved field exceeds the 288 KiB limit", cause)
}

func stepInputLimitError(cause error) error {
	if isDepthExceeded(cause) {
		return depthLimitError(cause)
	}
	return newSizeLimitError("resolved step inputs exceed the 576 KiB limit", cause)
}

func stepOutputLimitError(cause error) error {
	if isDepthExceeded(cause) {
		return depthLimitError(cause)
	}
	return newSizeLimitError("step output exceeds the 288 KiB limit", cause)
}

func runSizeLimitError(cause error) error {
	if isDepthExceeded(cause) {
		return depthLimitError(cause)
	}
	return newSizeLimitError("workflow run data exceeds the 4 MiB limit", cause)
}

func translateInputBudgetError(err error) error {
	if isDepthExceeded(err) {
		return depthLimitError(err)
	}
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
		if isDepthExceeded(err) {
			return nil, depthLimitError(err)
		}
		if errors.Is(err, bytebudget.ErrExceeded) {
			return nil, newSizeLimitError(message, err)
		}
		return nil, err
	}
	return raw, nil
}

// hasSideEffect reports whether running step in mode performs an external or
// native action that must not be executed and then reported as failed.
func hasSideEffect(kind, mode string) bool {
	if mode == ModePreview {
		return false
	}
	return !isTransform(kind) && kind != KindCondition && kind != KindWait && kind != KindFeed
}

// checkEffectRunHeadroom verifies that a run still has room for a side-effecting
// step's maximum possible output before the effect runs.
func checkEffectRunHeadroom(results []StepResult) error {
	b := bytebudget.NewScoped("run", maxRunStepsBytes)
	if err := reserveStepResults(b, results); err != nil {
		return err
	}
	return b.Check(maxStepOutputBytes)
}

var compactEffectKeys = []string{
	"id", "publication_id", "rendition_id", "engagement_id", "build_id", "job_id",
	"status", "state", "phase", "revision", "approved", "approved_by", "scheduled_at",
	"short_url", "url", "link", "external_url", "domain", "slug",
	"channel", "route", "matched", "probability", "margin", "uncertainty_reason",
	"clicks", "partial", "days", "observed_at", "updated_at", "usage",
}

// compactEffectOutput keeps identifying fields (IDs, status, links, usage) and
// a truncation note when an already-executed effect returned an oversized output.
func compactEffectOutput(output map[string]any) map[string]any {
	compact := map[string]any{
		"output_truncated": true,
		"output_note":      "step output exceeded the size limit; identifying fields were kept and the rest was omitted",
	}
	budget := bytebudget.New(maxCompactOutputBytes)
	_ = bytebudget.ReserveValue(budget, compact)
	for _, key := range compactEffectKeys {
		val, exists := output[key]
		if !exists {
			continue
		}
		keyCost := bytebudget.StringBytes(key) + 1
		probe := bytebudget.New(budget.Remaining())
		if probe.Reserve(keyCost) != nil || bytebudget.ReserveValue(probe, val) != nil {
			continue
		}
		if budget.Reserve(keyCost) == nil && bytebudget.ReserveValue(budget, val) == nil {
			compact[key] = val
		}
	}
	return compact
}

// stepResults wraps []StepResult so bytebudget.MarshalJSON measures every
// step's inputs and output using the shared content-byte measure before encoding.
type stepResults []StepResult

func (results stepResults) ReserveBytes(b *bytebudget.Budget) error {
	if err := b.Reserve(bytebudget.NodeBytes); err != nil {
		return err
	}
	for _, step := range results {
		// Fixed object overhead + metadata keys ("step_id", "kind", "name",
		// "state", "inputs", "output", "started_at") using content-byte costs.
		overhead := bytebudget.NodeBytes +
			(bytebudget.StringBytes("step_id") + 1 + bytebudget.StringBytes(step.StepID)) +
			(bytebudget.StringBytes("kind") + 1 + bytebudget.StringBytes(step.Kind)) +
			(bytebudget.StringBytes("name") + 1 + bytebudget.StringBytes(step.Name)) +
			(bytebudget.StringBytes("state") + 1 + bytebudget.StringBytes(step.State)) +
			(bytebudget.StringBytes("inputs") + 1) +
			(bytebudget.StringBytes("output") + 1) +
			(bytebudget.StringBytes("started_at") + 1 + bytebudget.StringBytes(step.StartedAt.Format(time.RFC3339Nano)))
		if step.Error != "" {
			overhead += bytebudget.StringBytes("error") + 1 + bytebudget.StringBytes(step.Error)
		}
		if step.CompletedAt != nil {
			overhead += bytebudget.StringBytes("completed_at") + 1 + bytebudget.StringBytes(step.CompletedAt.Format(time.RFC3339Nano))
		}
		if err := b.Reserve(overhead); err != nil {
			return err
		}
		// Inputs and Output sit inside []StepResult -> StepResult (enclosing depth 2).
		if err := bytebudget.ReserveValueAtDepth(b, step.Inputs, 2); err != nil {
			return err
		}
		if err := bytebudget.ReserveValueAtDepth(b, step.Output, 2); err != nil {
			return err
		}
	}
	return nil
}

func reserveStepResults(b *bytebudget.Budget, results []StepResult) error {
	return stepResults(results).ReserveBytes(b)
}

// feedItemList wraps []SourceItem so ReserveValue measures feed outputs with
// the exact same content-byte measure as decoded JSON objects.
type feedItemList []SourceItem

func (items feedItemList) ReserveBytes(b *bytebudget.Budget) error {
	if err := b.Reserve(bytebudget.NodeBytes); err != nil {
		return err
	}
	for _, item := range items {
		overhead := bytebudget.NodeBytes +
			(bytebudget.StringBytes("id") + 1 + bytebudget.StringBytes(item.ID)) +
			(bytebudget.StringBytes("title") + 1 + bytebudget.StringBytes(item.Title)) +
			(bytebudget.StringBytes("body") + 1 + bytebudget.StringBytes(item.Body)) +
			(bytebudget.StringBytes("url") + 1 + bytebudget.StringBytes(string(item.URL)))
		if item.PublishedAt != nil {
			overhead += bytebudget.StringBytes("published_at") + 1 + bytebudget.StringBytes(*item.PublishedAt)
		}
		if err := b.Reserve(overhead); err != nil {
			return err
		}
	}
	return nil
}
