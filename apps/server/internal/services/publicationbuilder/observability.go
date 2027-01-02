package publicationbuilder

import (
	"context"
	"encoding/json"
	"math"
	"sort"
	"strings"
	"sync"

	"github.com/openpost/backend/internal/ai"
)

const (
	// Each stage can fall back to a schema prompt once. The initial call
	// and its one repair each allow one transient retry.
	maxGenerationCalls   = (1+maxDestinationCount+2)*(maxGenerationAttempts*2+1) + 1
	maxGenerationModel   = 200
	maxGenerationRequest = 256
	maxGenerationAccount = 200
	maxGenerationTokens  = int64(1_000_000_000_000)
	maxGenerationCostUSD = 1_000_000.0
)

type generationMetrics struct {
	LatencyMS int64    `json:"latency_ms"`
	Outcome   string   `json:"outcome,omitempty"`
	Defects   []string `json:"defects,omitempty"`
}

type generationCall struct {
	generationMetrics
	Stage        string   `json:"stage"`
	AccountID    string   `json:"account_id,omitempty"`
	Model        string   `json:"model,omitempty"`
	RequestID    string   `json:"request_id,omitempty"`
	InputTokens  int64    `json:"input_tokens"`
	OutputTokens int64    `json:"output_tokens"`
	TotalTokens  int64    `json:"total_tokens"`
	CostUSD      *float64 `json:"cost_usd,omitempty"`
}

type generationUsage struct {
	FirstReviewApproved *bool            `json:"first_review_approved,omitempty"`
	Calls               []generationCall `json:"calls"`
	InputTokens         int64            `json:"input_tokens"`
	OutputTokens        int64            `json:"output_tokens"`
	TotalTokens         int64            `json:"total_tokens"`
	CostUSD             float64          `json:"cost_usd"`
}

type generationTraceKey struct{}

type generationTrace struct {
	mu                  sync.Mutex
	calls               []generationCall
	firstReviewApproved *bool
}

func withGenerationTrace(ctx context.Context) (context.Context, *generationTrace) {
	trace := &generationTrace{calls: make([]generationCall, 0, 4)}
	return context.WithValue(ctx, generationTraceKey{}, trace), trace
}

func recordGeneration(ctx context.Context, stage, accountID string, result ai.GenerateResult, metrics generationMetrics) {
	trace, _ := ctx.Value(generationTraceKey{}).(*generationTrace)
	if trace == nil {
		return
	}
	call := generationCall{
		generationMetrics: metrics,
		Stage:             safeGenerationStage(stage),
		AccountID:         boundedGenerationText(accountID, maxGenerationAccount),
		Model:             boundedGenerationText(result.Model, maxGenerationModel),
		RequestID:         boundedGenerationText(result.RequestID, maxGenerationRequest),
		InputTokens:       nonnegative(result.Usage.InputTokens),
		OutputTokens:      nonnegative(result.Usage.OutputTokens),
		TotalTokens:       nonnegative(result.Usage.TotalTokens),
		CostUSD:           safeCost(result.Usage.CostUSD),
	}
	trace.mu.Lock()
	defer trace.mu.Unlock()
	if len(trace.calls) < maxGenerationCalls {
		trace.calls = append(trace.calls, call)
	}
}

// Record the validated first verdict separately from a possible follow-up
// approval. A disagreement is a signal for evaluation, not proof of a miss.
func recordFirstReview(ctx context.Context, approved bool) {
	trace, _ := ctx.Value(generationTraceKey{}).(*generationTrace)
	if trace == nil {
		return
	}
	trace.mu.Lock()
	defer trace.mu.Unlock()
	trace.firstReviewApproved = &approved
}

func (trace *generationTrace) encoded() (model, requestID, usageJSON string) {
	if trace == nil {
		return "", "", "{}"
	}
	trace.mu.Lock()
	calls := append([]generationCall(nil), trace.calls...)
	approved := trace.firstReviewApproved
	trace.mu.Unlock()
	sort.SliceStable(calls, func(left, right int) bool {
		leftRank := generationStageRank(calls[left].Stage)
		rightRank := generationStageRank(calls[right].Stage)
		if leftRank != rightRank {
			return leftRank < rightRank
		}
		if calls[left].AccountID != calls[right].AccountID {
			return calls[left].AccountID < calls[right].AccountID
		}
		return false
	})

	usage := generationUsage{Calls: calls, FirstReviewApproved: approved}
	for _, call := range calls {
		if model == "" && call.Model != "" {
			model = call.Model
		}
		if requestID == "" && call.RequestID != "" {
			requestID = call.RequestID
		}
		usage.InputTokens = boundedSum(usage.InputTokens, call.InputTokens, maxGenerationTokens)
		usage.OutputTokens = boundedSum(usage.OutputTokens, call.OutputTokens, maxGenerationTokens)
		usage.TotalTokens = boundedSum(usage.TotalTokens, call.TotalTokens, maxGenerationTokens)
		if call.CostUSD != nil {
			usage.CostUSD = math.Min(maxGenerationCostUSD, usage.CostUSD+*call.CostUSD)
		}
	}
	encoded, err := json.Marshal(usage)
	if err != nil {
		return model, requestID, "{}"
	}
	return model, requestID, string(encoded)
}

func safeGenerationStage(stage string) string {
	switch stage {
	case "series", "angles", "director", "adapter", "single_decision", "reviewer", "options_director", "options_writer", "options_decision", "options_review":
		return stage
	default:
		return "unknown"
	}
}

func generationStageRank(stage string) int {
	switch stage {
	case "angles":
		return -1
	case "director":
		return 0
	case "adapter":
		return 1
	case "single_decision":
		return 2
	case "reviewer":
		return 3
	default:
		return 3
	}
}

func boundedGenerationText(value string, maximum int) string {
	value = strings.TrimSpace(value)
	runes := []rune(value)
	if len(runes) > maximum {
		value = string(runes[:maximum])
	}
	return value
}

func nonnegative(value int64) int64 {
	if value < 0 {
		return 0
	}
	return min(value, maxGenerationTokens)
}

func safeCost(value *float64) *float64 {
	if value == nil || *value < 0 || *value > maxGenerationCostUSD || math.IsInf(*value, 0) || math.IsNaN(*value) {
		return nil
	}
	copy := *value
	return &copy
}

func boundedSum(left, right, maximum int64) int64 {
	if right > maximum-left {
		return maximum
	}
	return left + right
}

const (
	failureReviewRejected = "review_rejected"
)

type generationFailure struct {
	code  string
	cause error
}

func (failure *generationFailure) Error() string { return failure.cause.Error() }
func (failure *generationFailure) Unwrap() error { return failure.cause }
