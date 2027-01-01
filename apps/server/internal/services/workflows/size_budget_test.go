package workflows

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/bytebudget"
	"github.com/stretchr/testify/require"
)

func measureAllocatedBytes(fn func()) uint64 {
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	fn()
	runtime.ReadMemStats(&after)
	if after.TotalAlloc < before.TotalAlloc {
		return 0
	}
	return after.TotalAlloc - before.TotalAlloc
}

func TestResolveInputsRejectsUnboundedTemplateExpansion(t *testing.T) {
	sourceBody := strings.Repeat("a", 20*1024)
	template := strings.Repeat("{{source.body}}", 50) // ~1 MiB projected
	step := Step{
		ID:   "draft",
		Kind: KindDraft,
		Inputs: map[string]Value{
			"text": literal(template),
		},
	}
	values := map[string]any{"source": map[string]any{"body": sourceBody}}

	var err error
	allocated := measureAllocatedBytes(func() {
		_, err = resolveInputs(step, values)
	})
	require.ErrorIs(t, err, ErrSizeLimit, "template expansion exceeding field budget must fail")
	require.ErrorIs(t, err, bytebudget.ErrExceeded)
	require.Less(t, allocated, uint64(256*1024), "rejected expansion must abort before allocating projected output")
}

func TestRealLimitsRejectGigabyteAmplificationBeforeAllocating(t *testing.T) {
	t.Run("multi-input template amplification", func(t *testing.T) {
		sourceBody := strings.Repeat("a", 60*1024)
		// 12 inputs x 1,250 placeholders x 60 KiB = ~900 MiB projected.
		template := strings.Repeat("{{source.body}}", 1250)
		inputs := make(map[string]Value, 12)
		for i := range 12 {
			inputs[string(rune('a'+i))] = literal(template)
		}
		step := Step{ID: "draft", Kind: KindDraft, Inputs: inputs}
		values := map[string]any{"source": map[string]any{"body": sourceBody}}

		var err error
		allocated := measureAllocatedBytes(func() {
			_, err = resolveInputs(step, values)
		})
		require.ErrorIs(t, err, ErrSizeLimit)
		require.Less(t, allocated, uint64(256*1024), "must allocate far less than the ~900 MiB projected expansion")
	})

	t.Run("text replace single-byte match at real limits", func(t *testing.T) {
		// 60 KiB x 20,000 byte replacement = ~1.23 GB projected.
		inputs := map[string]any{
			"operation":   "replace",
			"text":        strings.Repeat("a", 60*1024),
			"find":        "a",
			"replacement": strings.Repeat("x", MaxTextBytes),
		}
		var err error
		allocated := measureAllocatedBytes(func() {
			_, err = transform(t.Context(), KindText, inputs)
		})
		require.ErrorIs(t, err, ErrSizeLimit)
		require.Less(t, allocated, uint64(64*1024), "must allocate far less than the ~1.23 GB projected output")
	})

	t.Run("text replace empty find at real limits", func(t *testing.T) {
		// (60 KiB + 1) x 20,000 byte replacement = ~1.23 GB projected.
		inputs := map[string]any{
			"operation":   "replace",
			"text":        strings.Repeat("a", 60*1024),
			"find":        "",
			"replacement": strings.Repeat("x", MaxTextBytes),
		}
		var err error
		allocated := measureAllocatedBytes(func() {
			_, err = transform(t.Context(), KindText, inputs)
		})
		require.ErrorIs(t, err, ErrSizeLimit)
		require.Less(t, allocated, uint64(64*1024), "must allocate far less than the ~1.23 GB projected output")
	})
}

func TestTransformTextReplaceRejectsBeforeAllocating(t *testing.T) {
	for _, tc := range []struct {
		name string
		find string
	}{
		{name: "single byte match", find: "a"},
		{name: "empty find matches between every rune", find: ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			inputs := map[string]any{
				"operation":   "replace",
				"text":        strings.Repeat("a", 1024),
				"find":        tc.find,
				"replacement": strings.Repeat("x", 4096), // >4 MiB projected
			}
			var err error
			allocated := measureAllocatedBytes(func() {
				_, err = transform(t.Context(), KindText, inputs)
			})
			require.ErrorIs(t, err, ErrSizeLimit, "oversized replace must fail")
			require.Less(t, allocated, uint64(256*1024), "rejected replace must abort before allocating projected output")
		})
	}
}

func TestWorkflowPreviewAndNodeTestRejectOversizedExpansion(t *testing.T) {
	s, actor := workflowTestService(t, nil)
	sourceBody := strings.Repeat("a", 20*1024)
	template := strings.Repeat("{{source.body}}", 50) // ~1 MiB projected
	workflow := saveTestWorkflow(t, s, actor, []Step{{
		ID:     "draft",
		Kind:   KindDraft,
		Inputs: map[string]Value{"text": literal(template)},
	}})

	textWf := saveTestWorkflow(t, s, actor, []Step{{
		ID:     "fmt",
		Kind:   KindText,
		Inputs: map[string]Value{"operation": literal("trim"), "text": literal(template)},
	}})
	_, err := s.TestNode(t.Context(), actor, "ws", textWf.ID, WorkflowNodeTestRequest{
		ExpectedRevision: textWf.Revision,
		StepID:           "fmt",
		Data:             map[string]any{"source": map[string]any{"body": sourceBody}},
	})
	require.ErrorIs(t, err, ErrSizeLimit, "TestNode must reject inputs whose expanded size exceeds budget")

	// Preview runs fail cleanly on the oversized step through the same path as live runs.
	failedPreview, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModePreview, map[string]any{"body": sourceBody}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, failedPreview.ID)
	final, err := s.GetRun(t.Context(), actor, "ws", failedPreview.ID)
	require.NoError(t, err)
	require.Equal(t, StateFailed, final.State)
	require.Equal(t, "resolved field exceeds the 256 KiB limit", final.Error)

	// Counter case: reasonable expansion succeeds cleanly in preview.
	smallBody := "Launch notes"
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModePreview, map[string]any{"body": smallBody}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	final, err = s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, final.State, final.Error)
	require.Equal(t, strings.Repeat(smallBody, 50), final.Steps[0].Inputs["text"])
}

func TestSizeBudgetsEnforceFieldStepOutputAndRunLimits(t *testing.T) {
	t.Parallel()

	t.Run("aggregate step input budget across multiple inputs and nested containers", func(t *testing.T) {
		chunk := strings.Repeat("a", 160*1024)
		values := map[string]any{"source": map[string]any{"chunk": chunk}}

		// Each field is ~160 KiB (under 256 KiB), but 4 fields (~640 KiB) exceed the 512 KiB step budget.
		step := Step{
			ID:   "fields",
			Kind: KindFields,
			Inputs: map[string]Value{
				"a": literal("{{source.chunk}}"),
				"b": literal("{{source.chunk}}"),
				"c": literal("{{source.chunk}}"),
				"d": literal("{{source.chunk}}"),
			},
		}
		_, err := resolveInputs(step, values)
		require.ErrorIs(t, err, ErrSizeLimit)
		require.Equal(t, "resolved step inputs exceed the 512 KiB limit", err.Error())

		// Nested arrays and objects count toward the field budget.
		nestedStep := Step{
			ID:   "nested",
			Kind: KindFields,
			Inputs: map[string]Value{
				"fields": literal(map[string]any{
					"list": []any{
						map[string]any{"x": "{{source.chunk}}"},
						map[string]any{"y": "{{source.chunk}}"},
					},
				}),
			},
		}
		_, err = resolveInputs(nestedStep, values)
		require.ErrorIs(t, err, ErrSizeLimit)
		require.Equal(t, "resolved field exceeds the 256 KiB limit", err.Error())

		// Whole-value references are also charged against field and step budgets.
		refStep := Step{
			ID:   "refs",
			Kind: KindMerge,
			Inputs: map[string]Value{
				"first":  reference("source.chunk"),
				"second": reference("source.chunk"),
				"third":  reference("source.chunk"),
				"fourth": reference("source.chunk"),
			},
		}
		_, err = resolveInputs(refStep, values)
		require.ErrorIs(t, err, ErrSizeLimit)

		// Control characters that expand 6x in JSON are bounded too.
		ctrlValues := map[string]any{"source": map[string]any{"ctrl": strings.Repeat("\x01", 50*1024)}}
		ctrlStep := Step{
			ID:     "ctrl",
			Kind:   KindDraft,
			Inputs: map[string]Value{"text": literal("{{source.ctrl}}")},
		}
		_, err = resolveInputs(ctrlStep, ctrlValues)
		require.ErrorIs(t, err, ErrSizeLimit)
	})

	t.Run("transform output limits across casing, html, merge, and url encoding", func(t *testing.T) {
		// Uppercase Unicode growth: U+023F (ȿ, 2 bytes) -> U+2C7E (Ȿ, 3 bytes).
		_, err := transform(t.Context(), KindText, map[string]any{
			"operation": "uppercase",
			"text":      strings.Repeat("ȿ", 100*1024), // 200 KiB -> 300 KiB
		})
		require.ErrorIs(t, err, ErrSizeLimit)

		// Lowercase Unicode growth: U+023A (Ⱥ, 2 bytes) -> U+2C65 (ⱥ, 3 bytes).
		_, err = transform(t.Context(), KindText, map[string]any{
			"operation": "lowercase",
			"text":      strings.Repeat("Ⱥ", 100*1024), // 200 KiB -> 300 KiB
		})
		require.ErrorIs(t, err, ErrSizeLimit)

		// strip_html aborts when extracted text exceeds output budget.
		_, err = transform(t.Context(), KindText, map[string]any{
			"operation": "strip_html",
			"text":      "<p>" + strings.Repeat("a", 260*1024) + "</p>",
		})
		require.ErrorIs(t, err, ErrSizeLimit)

		// Merge lists rejects combined payload exceeding output budget.
		_, err = transform(t.Context(), KindMerge, map[string]any{
			"first":  []any{strings.Repeat("a", 150*1024)},
			"second": []any{strings.Repeat("b", 150*1024)},
		})
		require.ErrorIs(t, err, ErrSizeLimit)

		// Merge objects rejects combined payload exceeding output budget.
		_, err = transform(t.Context(), KindMerge, map[string]any{
			"first":  map[string]any{"a": strings.Repeat("x", 150*1024)},
			"second": map[string]any{"b": strings.Repeat("y", 150*1024)},
		})
		require.ErrorIs(t, err, ErrSizeLimit)

		// URL query percent-encoding 3x expansion rejects before encoding.
		_, err = transform(t.Context(), KindURL, map[string]any{
			"url":      "https://example.com/",
			"source":   strings.Repeat("%", 100*1024), // 100 KiB -> 300 KiB
			"medium":   "social",
			"campaign": "launch",
		})
		require.ErrorIs(t, err, ErrSizeLimit)
	})

	t.Run("run results_json 4 MiB budget ends step cleanly without retry loops", func(t *testing.T) {
		s, actor := workflowTestService(t, nil)
		// Step 0 builds a ~240 KiB text (under 256 KiB field and output limits).
		// Each subsequent step carries ~240 KiB input + ~240 KiB output (~480 KiB),
		// crossing the 4 MiB run budget around step 9.
		steps := make([]Step, 0, 12)
		steps = append(steps, Step{
			ID:   "seed",
			Kind: KindText,
			Inputs: map[string]Value{
				"operation": literal("trim"),
				"text":      literal(strings.Repeat("{{source.chunk}}", 4)),
			},
		})
		for i := 1; i <= 11; i++ {
			steps = append(steps, Step{
				ID:   fmt.Sprintf("step%d", i),
				Kind: KindText,
				Inputs: map[string]Value{
					"operation": literal("trim"),
					"text":      reference("seed.text"),
				},
			})
		}
		workflow := saveTestWorkflow(t, s, actor, steps)
		run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{"chunk": strings.Repeat("a", 60*1024)}, workflow.Revision)
		require.NoError(t, err)
		for range len(steps) {
			runJob(t, s, run.ID)
		}
		final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
		require.NoError(t, err)
		require.Equal(t, StateFailed, final.State)
		require.Equal(t, "workflow run data exceeds the 4 MiB limit", final.Error)
		last := final.Steps[len(final.Steps)-1]
		require.Equal(t, StateFailed, last.State)
		require.Equal(t, final.Error, last.Error)
	})

	t.Run("http short-secret redaction growth fails closed without leaking secret", func(t *testing.T) {
		resp := &http.Response{
			StatusCode: 200,
			Header:     http.Header{"Content-Type": []string{"text/plain"}},
			Body:       io.NopCloser(strings.NewReader(strings.Repeat("a", 40*1024))),
		}
		// Replacing every 1-byte "a" with 10-byte "[redacted]" projects 400 KiB > 256 KiB limit.
		out, err := decodeHTTPResponse(resp, "a", "text")
		require.ErrorIs(t, err, ErrSizeLimit)
		require.Nil(t, out, "must never return unredacted data when redaction exceeds budget")
	})

	t.Run("external AI output exceeding step budget marks receipt failed cleanly", func(t *testing.T) {
		s, actor := workflowTestService(t, nil)
		s.SetAI(generatorFunc(func(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
			return ai.GenerateResult{Text: strings.Repeat("x", 270*1024), Model: "model"}, nil
		}), "model")
		workflow := saveTestWorkflow(t, s, actor, []Step{{
			ID:     "gen",
			Kind:   KindAIText,
			Inputs: map[string]Value{"text": literal("Write something")},
		}})
		run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
		require.NoError(t, err)
		runJob(t, s, run.ID)
		final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
		require.NoError(t, err)
		require.Equal(t, StateFailed, final.State)
		require.Equal(t, "step output exceeds the 256 KiB limit", final.Error)
	})

	t.Run("reserveStepResults matches exact json.Marshal size", func(t *testing.T) {
		now := time.Date(2026, 9, 28, 10, 0, 0, 123456000, time.UTC)
		done := now.Add(time.Second)
		results := []StepResult{
			{StepID: "s1", Kind: KindText, Name: "Format", State: StateSucceeded, Inputs: map[string]any{"text": "<b>hi</b>"}, Output: map[string]any{"text": "hi", "length": 2}, StartedAt: now, CompletedAt: &done},
			{StepID: "s2", Kind: KindDraft, Name: "Draft", State: StateFailed, Inputs: nil, Output: map[string]any{}, Error: "failed", StartedAt: now},
		}
		raw, err := json.Marshal(results)
		require.NoError(t, err)
		b := bytebudget.New(int64(len(raw)))
		require.NoError(t, reserveStepResults(b, results))
		require.Equal(t, int64(0), b.Remaining())
		require.ErrorIs(t, reserveStepResults(bytebudget.New(int64(len(raw)-1)), results), bytebudget.ErrExceeded)
	})

	t.Run("stringMap preserves null values as empty strings and normalizeIdentifier handles unicode", func(t *testing.T) {
		fields, err := stringMap(map[string]any{"X-Empty": nil, "X-Val": "ok"})
		require.NoError(t, err)
		require.Equal(t, map[string]string{"X-Empty": "", "X-Val": "ok"}, fields)

		require.Equal(t, "xⱥtoken", normalizeIdentifier("X-Ⱥ_Token."))
		require.True(t, secretHeader(strings.Repeat("a", 150)+"-Authorization"))
	})

	t.Run("stripHTMLText preserves untrimmed text for feeds and rejects overflow", func(t *testing.T) {
		raw, err := stripHTMLText("<p>  Hello  </p><script>bad()</script>", bytebudget.New(1024))
		require.NoError(t, err)
		require.Equal(t, "  Hello  ", raw)

		_, err = stripHTMLText("<p>"+strings.Repeat("a", 100)+"</p>", bytebudget.New(10))
		require.ErrorIs(t, err, bytebudget.ErrExceeded)
	})
}

func TestEveryTransformProducesByteIdenticalOutputWithinBudget(t *testing.T) {
	t.Parallel()
	parsedTime, err := time.Parse(time.RFC3339, "2026-09-28T10:30:00Z")
	require.NoError(t, err)

	cases := []struct {
		name   string
		kind   string
		inputs map[string]any
		want   map[string]any
	}{
		{
			name:   "set_fields",
			kind:   KindFields,
			inputs: map[string]any{"fields": map[string]any{"title": "Launch", "count": float64(3)}},
			want:   map[string]any{"title": "Launch", "count": float64(3)},
		},
		{
			name:   "parse_json",
			kind:   KindJSON,
			inputs: map[string]any{"text": `{"ok":true,"items":[1,2]}`},
			want:   map[string]any{"data": map[string]any{"ok": true, "items": []any{float64(1), float64(2)}}},
		},
		{
			name:   "text trim",
			kind:   KindText,
			inputs: map[string]any{"operation": "trim", "text": "  Hello world \n\t "},
			want:   map[string]any{"text": "Hello world", "length": 11},
		},
		{
			name:   "text lowercase",
			kind:   KindText,
			inputs: map[string]any{"operation": "lowercase", "text": "Hello Ⱥ WORLD"},
			want:   map[string]any{"text": "hello ⱥ world", "length": 13},
		},
		{
			name:   "text uppercase",
			kind:   KindText,
			inputs: map[string]any{"operation": "uppercase", "text": "Hello ȿ world"},
			want:   map[string]any{"text": "HELLO Ȿ WORLD", "length": 13},
		},
		{
			name:   "text replace",
			kind:   KindText,
			inputs: map[string]any{"operation": "replace", "text": "v1 -> v1", "find": "v1", "replacement": "v2.0"},
			want:   map[string]any{"text": "v2.0 -> v2.0", "length": 12},
		},
		{
			name:   "text replace empty find",
			kind:   KindText,
			inputs: map[string]any{"operation": "replace", "text": "a🌍b", "find": "", "replacement": "-"},
			want:   map[string]any{"text": "-a-🌍-b-", "length": 7},
		},
		{
			name:   "text strip_html",
			kind:   KindText,
			inputs: map[string]any{"operation": "strip_html", "text": "<div><style>.x{}</style><p>Hello <strong>world</strong></p><script>alert(1)</script></div>"},
			want:   map[string]any{"text": "Hello world", "length": 11},
		},
		{
			name:   "text truncate",
			kind:   KindText,
			inputs: map[string]any{"operation": "truncate", "text": "Hello 🌍 world", "limit": float64(7)},
			want:   map[string]any{"text": "Hello 🌍", "length": 7},
		},
		{
			name: "list_filter",
			kind: KindFilter,
			inputs: map[string]any{
				"items":    []any{map[string]any{"title": "Alpha"}, map[string]any{"title": "Beta Release"}},
				"field":    "title",
				"operator": "contains",
				"right":    "release",
			},
			want: map[string]any{
				"items": []any{map[string]any{"title": "Beta Release"}},
				"count": 1,
			},
		},
		{
			name: "list_sort",
			kind: KindSort,
			inputs: map[string]any{
				"items":     []any{map[string]any{"n": float64(3)}, map[string]any{"n": float64(1)}, map[string]any{"n": float64(2)}},
				"field":     "n",
				"direction": "ascending",
			},
			want: map[string]any{
				"items": []any{map[string]any{"n": float64(1)}, map[string]any{"n": float64(2)}, map[string]any{"n": float64(3)}},
				"count": 3,
			},
		},
		{
			name: "list_limit",
			kind: KindLimit,
			inputs: map[string]any{
				"items": []any{"a", "b", "c"},
				"limit": float64(2),
			},
			want: map[string]any{"items": []any{"a", "b"}, "count": 2},
		},
		{
			name:   "merge lists",
			kind:   KindMerge,
			inputs: map[string]any{"first": []any{"a"}, "second": []any{"b", "c"}},
			want:   map[string]any{"data": []any{"a", "b", "c"}},
		},
		{
			name:   "merge objects",
			kind:   KindMerge,
			inputs: map[string]any{"first": map[string]any{"a": 1, "b": 2}, "second": map[string]any{"b": 9, "c": 3}},
			want:   map[string]any{"data": map[string]any{"a": 1, "b": 9, "c": 3}},
		},
		{
			name:   "date",
			kind:   KindDate,
			inputs: map[string]any{"date": "2026-09-28T10:30:00Z", "format": "readable", "timezone": "UTC"},
			want:   map[string]any{"text": "28 September 2026", "timestamp": parsedTime.Unix()},
		},
		{
			name:   "tracking_link",
			kind:   KindURL,
			inputs: map[string]any{"url": "https://example.com/post?ref=home", "source": "x", "medium": "social", "campaign": "launch"},
			want:   map[string]any{"url": "https://example.com/post?ref=home&utm_campaign=launch&utm_medium=social&utm_source=x"},
		},
		{
			name:   "code",
			kind:   KindCode,
			inputs: map[string]any{"code": `return { upper: input.word.toUpperCase() };`, "data": map[string]any{"word": "hello"}},
			want:   map[string]any{"data": map[string]any{"upper": "HELLO"}},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := transform(t.Context(), tc.kind, tc.inputs)
			require.NoError(t, err)
			require.Equal(t, tc.want, got)
		})
	}
}
