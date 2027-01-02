package workflowcode

import (
	"context"
	"runtime"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/openpost/backend/internal/bytebudget"
	"github.com/stretchr/testify/require"
)

func TestEvaluateHasOnlyExplicitInputAndJSONOutput(t *testing.T) {
	t.Parallel()
	value, err := Evaluate(t.Context(), `globalThis.previous = 'private'; return {title: input.title.toUpperCase(), environment: typeof process, network: typeof fetch, filesystem: typeof std};`, map[string]any{"title": "Launch"})
	require.NoError(t, err)
	require.Equal(t, map[string]any{"title": "LAUNCH", "environment": "undefined", "network": "undefined", "filesystem": "undefined"}, value)
	value, err = Evaluate(t.Context(), `return typeof previous;`, nil)
	require.NoError(t, err)
	require.Equal(t, "undefined", value)
}

func TestEvaluateBoundsUntrustedPrograms(t *testing.T) {
	t.Parallel()
	for _, code := range []string{`while(true){}`, `return 'x'.repeat(300000);`, `const data=[]; while(true) data.push('x'.repeat(1000000));`, `return ;`, `return import('std');`} {
		t.Run(code[:min(20, len(code))], func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			_, err := Evaluate(ctx, code, nil)
			require.Error(t, err)
		})
	}
}

// Not parallel: it takes every slot, and another test would find none.
func TestEvaluateRejectsExcessConcurrentGuestsAndReleasesSlots(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{}, 4)
	for range 4 {
		go func() { defer func() { done <- struct{}{} }(); _, _ = Evaluate(ctx, `while(true){}`, nil) }()
	}
	require.Eventually(t, func() bool { return len(guests) == 4 }, time.Second, time.Millisecond)
	started := time.Now()
	_, err := Evaluate(t.Context(), `return 1;`, nil)
	require.ErrorContains(t, err, "busy")
	require.Less(t, time.Since(started), time.Second)
	cancel()
	for range 4 {
		<-done
	}
	value, err := Evaluate(t.Context(), `return 1;`, nil)
	require.NoError(t, err)
	require.Equal(t, float64(1), value)
}

func TestEvaluatePreservesJSONKeys(t *testing.T) {
	input := map[string]any{"__proto__": map[string]any{"label": "nested"}, "text": "quotes \" and newlines\n"}
	value, err := Evaluate(t.Context(), `return input;`, input)
	require.NoError(t, err)
	require.Equal(t, input, value)
}

func TestEvaluateRespectsCanceledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err := Evaluate(ctx, `return 1;`, nil)
	require.ErrorIs(t, err, context.Canceled)
}

func TestEvaluateRejectsOversizedInputBeforeMarshaling(t *testing.T) {
	chunk := strings.Repeat("a", 64*1024)
	items := make([]any, 64) // ~4 MiB projected JSON
	for i := range items {
		items[i] = chunk
	}
	input := map[string]any{"items": items}

	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, err := Evaluate(t.Context(), `return input;`, input)
	runtime.ReadMemStats(&after)

	require.ErrorIs(t, err, bytebudget.ErrExceeded)
	require.ErrorContains(t, err, "too large")
	require.Less(t, after.TotalAlloc-before.TotalAlloc, uint64(64*1024), "oversized JS input must be rejected before json.Marshal allocates")
}

func TestEvaluateTruncatesErrorAt500CharactersValidUTF8(t *testing.T) {
	// "Error: ab" (9 bytes) + 600 4-byte emojis: slicing at 500 bytes splits
	// mid-rune and returns only ~131 characters instead of 500.
	_, err := Evaluate(t.Context(), `throw new Error("ab" + "🎉".repeat(600));`, nil)
	require.Error(t, err)
	require.True(t, utf8.ValidString(err.Error()), "error text must stay valid UTF-8")
	msg := strings.TrimPrefix(err.Error(), "JavaScript: ")
	require.Equal(t, 500, utf8.RuneCountInString(msg), "error text must be capped at 500 characters, not 500 bytes")
}
