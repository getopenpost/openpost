package workflows

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/bytebudget"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/stretchr/testify/require"
)

// rejectedExpansionBytes is far above what matching a template takes, also under
// the race detector, which makes the regexp package allocate its buffers anew.
const rejectedExpansionBytes = 2 << 20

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
	template := strings.Repeat("{{source.body}}", 1250) // ~25 MiB projected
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
	require.Less(t, allocated, uint64(rejectedExpansionBytes), "rejected expansion must abort before allocating projected output")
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
		require.Less(t, allocated, uint64(rejectedExpansionBytes), "must allocate far less than the ~900 MiB projected expansion")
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
	require.Equal(t, "resolved field exceeds the 288 KiB limit", final.Error)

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

		// Each field is ~160 KiB (under 288 KiB), but 4 fields (~640 KiB) exceed the 576 KiB step budget.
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
		require.Equal(t, "resolved step inputs exceed the 576 KiB limit", err.Error())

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
		require.Equal(t, "resolved field exceeds the 288 KiB limit", err.Error())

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

		// HTML characters count by their own UTF-8 bytes, not 6-byte JSON escapes.
		htmlValues := map[string]any{"source": map[string]any{"html": strings.Repeat("<p>&amp;</p>", 16*1024)}} // 192 KiB raw
		htmlStep := Step{
			ID:     "html",
			Kind:   KindDraft,
			Inputs: map[string]Value{"text": literal("{{source.html}}")},
		}
		resolved, err := resolveInputs(htmlStep, htmlValues)
		require.NoError(t, err)
		require.Equal(t, htmlValues["source"].(map[string]any)["html"], resolved["text"])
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
			"text":      "<p>" + strings.Repeat("a", 290*1024) + "</p>",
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

	t.Run("external AI output exceeding step budget compacts output and succeeds without re-running", func(t *testing.T) {
		s, actor := workflowTestService(t, nil)
		s.SetAI(generatorFunc(func(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
			return ai.GenerateResult{Text: strings.Repeat("x", 320*1024), Model: "model"}, nil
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
		require.Equal(t, StateSucceeded, final.State, final.Error)
		require.Equal(t, true, final.Steps[0].Output["output_truncated"])
		require.NotEmpty(t, final.Steps[0].Output["output_note"])
		require.Contains(t, final.Steps[0].Output, "usage")
		require.NotContains(t, final.Steps[0].Output, "text")
	})

	t.Run("reserveStepResults matches ReserveValue on decoded JSON", func(t *testing.T) {
		now := time.Date(2026, 9, 28, 10, 0, 0, 123456000, time.UTC)
		done := now.Add(time.Second)
		results := []StepResult{
			{StepID: "s1", Kind: KindText, Name: "Format", State: StateSucceeded, Inputs: map[string]any{"text": "<b>hi & bye</b>"}, Output: map[string]any{"text": "hi & bye", "length": 8}, StartedAt: now, CompletedAt: &done},
			{StepID: "s2", Kind: KindDraft, Name: "Draft", State: StateFailed, Inputs: nil, Output: map[string]any{}, Error: "failed", StartedAt: now},
		}
		raw, err := bytebudget.MarshalJSON(bytebudget.New(1024*1024), stepResults(results))
		require.NoError(t, err)
		require.NotContains(t, string(raw), `\u003c`)
		var decoded any
		require.NoError(t, json.Unmarshal(raw, &decoded))

		bStruct := bytebudget.New(1024 * 1024)
		require.NoError(t, reserveStepResults(bStruct, results))
		bDecoded := bytebudget.New(1024 * 1024)
		require.NoError(t, bytebudget.ReserveValue(bDecoded, decoded))
		require.Equal(t, bDecoded.Remaining(), bStruct.Remaining(), "struct and decoded measures must agree")
	})

	t.Run("stringMap preserves null values as empty strings and normalizeIdentifier handles unicode", func(t *testing.T) {
		fields, err := stringMap(map[string]any{"X-Empty": nil, "X-Val": "ok"})
		require.NoError(t, err)
		require.Equal(t, map[string]string{"X-Empty": "", "X-Val": "ok"}, fields)

		require.Equal(t, "xⱥtoken", normalizeIdentifier("X-Ⱥ_Token."))
		require.True(t, secretHeader(strings.Repeat("a", 150)+"-Authorization"))
	})

	t.Run("stripHTMLText preserves untrimmed text for feeds and rejects overflow", func(t *testing.T) {
		raw, err := stripHTMLText(t.Context(), "<p>  Hello  </p><script>bad()</script>", bytebudget.New(1024))
		require.NoError(t, err)
		require.Equal(t, "  Hello  ", raw)

		_, err = stripHTMLText(t.Context(), "<p>"+strings.Repeat("a", 100)+"</p>", bytebudget.New(10))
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

func TestHTMLWebPageUpTo256KiBFitsHTTPOutputAndNextStep(t *testing.T) {
	t.Parallel()
	// Heavy HTML markup: <, >, & would expand 6x under JSON HTML escaping.
	unit := `<div class="post">&amp;<span>hi</span></div>`
	htmlPage := strings.Repeat(unit, (256*1024)/len(unit))
	require.LessOrEqual(t, len(htmlPage), 256*1024)
	require.Greater(t, len(htmlPage), 255*1024)

	s, actor := workflowTestService(t, nil)
	s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header: http.Header{
				"Content-Type":  []string{"text/html; charset=utf-8"},
				"ETag":          []string{`"v1-html-page"`},
				"Last-Modified": []string{"Mon, 28 Sep 2026 10:00:00 GMT"},
			},
			Body: io.NopCloser(strings.NewReader(htmlPage)),
		}, nil
	})}

	wf := saveTestWorkflow(t, s, actor, []Step{
		{
			ID:   "fetch",
			Kind: KindHTTP,
			Inputs: map[string]Value{
				"url":             literal("https://8.8.8.8/page"),
				"method":          literal(http.MethodGet),
				"response_format": literal("text"),
			},
		},
		{
			ID:   "use_body",
			Kind: KindText,
			Inputs: map[string]Value{
				"operation": literal("trim"),
				"text":      literal("{{fetch.body}}"),
			},
		},
		{
			ID:   "code_body",
			Kind: KindCode,
			Inputs: map[string]Value{
				"code": literal(`return { size: input.length, head: input.slice(0, 5) };`),
				"data": reference("fetch.body"),
			},
		},
	})
	run, err := s.Start(t.Context(), actor, "ws", wf.ID, ModeLive, map[string]any{}, wf.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	runJob(t, s, run.ID)
	runJob(t, s, run.ID)
	final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, final.State, final.Error)
	require.Equal(t, htmlPage, final.Steps[0].Output["body"])
	require.Equal(t, htmlPage, final.Steps[1].Output["text"])
	require.Equal(t, map[string]any{"size": float64(len(htmlPage)), "head": "<div "}, final.Steps[2].Output["data"])

	// Stored results_json should not inflate HTML with \u003c escaping.
	var stored runRecord
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("id = ?", run.ID).Scan(t.Context()))
	require.NotContains(t, stored.ResultsJSON, `\u003c`)

	// Dense 256 KiB JSON response ([1,1,...]) also fits HTTP output and a next step.
	denseJSON := "[" + strings.Repeat("1,", 131070) + "1]"
	require.Equal(t, 256*1024-1, len(denseJSON))
	sDense, actorDense := workflowTestService(t, nil)
	sDense.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": []string{"application/json"}, "ETag": []string{`"dense"`}},
			Body:       io.NopCloser(strings.NewReader(denseJSON)),
		}, nil
	})}
	denseWf := saveTestWorkflow(t, sDense, actorDense, []Step{
		{ID: "fetch", Kind: KindHTTP, Inputs: map[string]Value{"url": literal("https://8.8.8.8/nums"), "method": literal(http.MethodGet), "response_format": literal("json")}},
		{ID: "wrap", Kind: KindFields, Inputs: map[string]Value{"fields": literal(map[string]any{"ok": true}), "all": reference("fetch.body")}},
	})
	denseRun, err := sDense.Start(t.Context(), actorDense, "ws", denseWf.ID, ModeLive, map[string]any{}, denseWf.Revision)
	require.NoError(t, err)
	runJob(t, sDense, denseRun.ID)
	runJob(t, sDense, denseRun.ID)
	denseFinal, err := sDense.GetRun(t.Context(), actorDense, "ws", denseRun.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, denseFinal.State, denseFinal.Error)
}

func TestSideEffectNeverActsAndReportsFailure(t *testing.T) {
	t.Parallel()

	t.Run("preflight rejects side effect before acting when run headroom is below max step output", func(t *testing.T) {
		var draftCalls atomic.Int32
		s, actor := workflowTestService(t, actionFunc(func(_ context.Context, _ EffectRequest) (EffectResult, error) {
			draftCalls.Add(1)
			return EffectResult{Output: map[string]any{"id": "post-created", "status": "draft", "text": strings.Repeat("x", 260*1024)}}, nil
		}))
		// 8 text steps x ~480 KiB = ~3.84 MiB (< 4 MiB), leaving ~256 KiB (< 288 KiB headroom).
		steps := make([]Step, 0, 10)
		steps = append(steps, Step{
			ID:     "seed",
			Kind:   KindText,
			Inputs: map[string]Value{"operation": literal("trim"), "text": literal(strings.Repeat("{{source.chunk}}", 4))},
		})
		for i := 1; i <= 7; i++ {
			steps = append(steps, Step{
				ID:     fmt.Sprintf("copy%d", i),
				Kind:   KindText,
				Inputs: map[string]Value{"operation": literal("trim"), "text": reference("seed.text")},
			})
		}
		steps = append(steps, Step{
			ID:     "publish_draft",
			Kind:   KindDraft,
			Inputs: map[string]Value{"text": literal("Short launch post")},
		})

		wf := saveTestWorkflow(t, s, actor, steps)
		run, err := s.Start(t.Context(), actor, "ws", wf.ID, ModeLive, map[string]any{"chunk": strings.Repeat("a", 60*1024)}, wf.Revision)
		require.NoError(t, err)
		for range len(steps) {
			runJob(t, s, run.ID)
		}
		final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
		require.NoError(t, err)
		require.Equal(t, StateFailed, final.State)
		require.Equal(t, "workflow run data exceeds the 4 MiB limit", final.Error)
		require.Equal(t, int32(0), draftCalls.Load(), "side effect must not run when run headroom cannot hold its output")
	})

	t.Run("oversized output after an effect already ran keeps compact identifying output and succeeds", func(t *testing.T) {
		var draftCalls atomic.Int32
		s, actor := workflowTestService(t, actionFunc(func(_ context.Context, _ EffectRequest) (EffectResult, error) {
			draftCalls.Add(1)
			return EffectResult{Output: map[string]any{
				"id":        "post-99",
				"revision":  1,
				"status":    "draft",
				"short_url": "https://links.example.com/post-99",
				"text":      strings.Repeat("z", 800*1024),
			}}, nil
		}))
		// 7 steps (~3.36 MiB) leave >= 288 KiB headroom so the action is allowed
		// to run, then its 800 KiB output crosses both step and run limits.
		steps := make([]Step, 0, 9)
		steps = append(steps, Step{
			ID:     "seed",
			Kind:   KindText,
			Inputs: map[string]Value{"operation": literal("trim"), "text": literal(strings.Repeat("{{source.chunk}}", 4))},
		})
		for i := 1; i <= 6; i++ {
			steps = append(steps, Step{
				ID:     fmt.Sprintf("copy%d", i),
				Kind:   KindText,
				Inputs: map[string]Value{"operation": literal("trim"), "text": reference("seed.text")},
			})
		}
		steps = append(steps, Step{
			ID:     "create",
			Kind:   KindDraft,
			Inputs: map[string]Value{"text": literal("Launch update")},
		})
		wf := saveTestWorkflow(t, s, actor, steps)
		run, err := s.Start(t.Context(), actor, "ws", wf.ID, ModeLive, map[string]any{"chunk": strings.Repeat("a", 60*1024)}, wf.Revision)
		require.NoError(t, err)
		for range len(steps) {
			runJob(t, s, run.ID)
		}
		final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
		require.NoError(t, err)
		require.Equal(t, int32(1), draftCalls.Load())
		require.Equal(t, StateSucceeded, final.State, final.Error)
		createStep := final.Steps[len(final.Steps)-1]
		require.Equal(t, StateSucceeded, createStep.State)
		require.Equal(t, "post-99", createStep.Output["id"])
		require.Equal(t, "draft", createStep.Output["status"])
		require.Equal(t, "https://links.example.com/post-99", createStep.Output["short_url"])
		require.Equal(t, true, createStep.Output["output_truncated"])
		require.NotEmpty(t, createStep.Output["output_note"])
		require.NotContains(t, createStep.Output, "text")
	})
}

func TestDeepJSONHTTPAndRunSettling(t *testing.T) {
	t.Parallel()

	t.Run("1200-level JSON HTTP reply succeeds instead of stalling in running", func(t *testing.T) {
		deep := strings.Repeat("[", 1200) + "1" + strings.Repeat("]", 1200)
		s, actor := workflowTestService(t, nil)
		s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(strings.NewReader(deep)),
			}, nil
		})}
		wf := saveTestWorkflow(t, s, actor, []Step{{
			ID:     "fetch",
			Kind:   KindHTTP,
			Inputs: map[string]Value{"url": literal("https://8.8.8.8/deep"), "method": literal(http.MethodGet), "response_format": literal("json")},
		}})
		run, err := s.Start(t.Context(), actor, "ws", wf.ID, ModeLive, map[string]any{}, wf.Revision)
		require.NoError(t, err)
		payload, err := json.Marshal(map[string]string{"run_id": run.ID})
		require.NoError(t, err)
		require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowRun, string(payload)))
		final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
		require.NoError(t, err)
		require.Equal(t, StateSucceeded, final.State, final.Error)
	})

	t.Run("HTTP reply deeper than 10000 levels fails cleanly and saves its receipt", func(t *testing.T) {
		// 10,000 nested arrays pass Go's json.Unmarshal, then wrapped inside
		// {"status":200,"body":...,"headers":{}} reaches 10,001 levels.
		tooDeep := strings.Repeat("[", 10000) + strings.Repeat("]", 10000)
		s, actor := workflowTestService(t, nil)
		s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(strings.NewReader(tooDeep)),
			}, nil
		})}
		wf := saveTestWorkflow(t, s, actor, []Step{{
			ID:     "fetch",
			Kind:   KindHTTP,
			Inputs: map[string]Value{"url": literal("https://8.8.8.8/too-deep"), "method": literal(http.MethodGet), "response_format": literal("json")},
		}})
		run, err := s.Start(t.Context(), actor, "ws", wf.ID, ModeLive, map[string]any{}, wf.Revision)
		require.NoError(t, err)
		payload, err := json.Marshal(map[string]string{"run_id": run.ID})
		require.NoError(t, err)
		require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowRun, string(payload)))

		final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
		require.NoError(t, err)
		require.Equal(t, StateFailed, final.State)
		require.Contains(t, final.Error, "10000")

		var receipt externalEffectRecord
		require.NoError(t, s.db.NewSelect().Model(&receipt).Where("run_id = ? AND step_id = ?", run.ID, "fetch").Scan(t.Context()))
		require.Equal(t, StateFailed, receipt.State, "deep HTTP reply must save a failed receipt instead of leaving it running")
	})
}

func TestFeedReadsTheTextOfHTMLThatIsTooDeepToParse(t *testing.T) {
	t.Parallel()
	// >512 open elements causes golang.org/x/net/html to return a parse error.
	deepHTML := strings.Repeat("<div>", 520) + "deep entry" + strings.Repeat("</div>", 520)
	rss := `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Blog</title>` +
		`<item><guid>1</guid><title>Deep</title><link>javascript:alert(1)</link><description><![CDATA[` + deepHTML + `]]></description></item>` +
		`<item><guid>2</guid><title>Normal</title><link>https://blog.example/2</link><description>&lt;p&gt;Clean entry&lt;/p&gt;</description></item>` +
		`</channel></rss>`

	s, _ := workflowTestService(t, nil)
	s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": []string{"application/rss+xml"}},
			Body:       io.NopCloser(strings.NewReader(rss)),
		}, nil
	})}

	items, err := s.feedItems(t.Context(), "https://8.8.8.8/feed.xml")
	require.NoError(t, err)
	require.Len(t, items, 2)
	require.Empty(t, items[0].URL)
	require.EqualValues(t, "https://blog.example/2", items[1].URL)
	require.Equal(t, "deep entry", items[0].Body)
	require.Equal(t, "Clean entry", items[1].Body)
}

func TestOversizedStepInputsCrossRunLimitAndFinishCleanly(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, nil)
	// 8 steps x ~480 KiB = ~3.84 MiB (< 4 MiB). Then step8 carries two 240 KiB
	// inputs (~480 KiB total, under step input limit) so step8's INPUTS cross
	// the 4 MiB run limit during prepareRunStep before evaluateStep runs.
	steps := make([]Step, 0, 10)
	steps = append(steps, Step{
		ID:     "seed",
		Kind:   KindText,
		Inputs: map[string]Value{"operation": literal("trim"), "text": literal(strings.Repeat("{{source.chunk}}", 4))},
	})
	for i := 1; i <= 7; i++ {
		steps = append(steps, Step{
			ID:     fmt.Sprintf("copy%d", i),
			Kind:   KindText,
			Inputs: map[string]Value{"operation": literal("trim"), "text": reference("seed.text")},
		})
	}
	steps = append(steps, Step{
		ID:   "oversized_inputs",
		Kind: KindFields,
		Inputs: map[string]Value{
			"fields": literal(map[string]any{"ok": true}),
			"first":  reference("seed.text"),
			"second": reference("seed.text"),
		},
	})

	wf := saveTestWorkflow(t, s, actor, steps)
	run, err := s.Start(t.Context(), actor, "ws", wf.ID, ModeLive, map[string]any{"chunk": strings.Repeat("a", 60*1024)}, wf.Revision)
	require.NoError(t, err)
	for range len(steps) {
		runJob(t, s, run.ID)
	}
	final, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateFailed, final.State)
	require.Equal(t, "workflow run data exceeds the 4 MiB limit", final.Error)
	last := final.Steps[len(final.Steps)-1]
	require.Equal(t, "oversized_inputs", last.StepID)
	require.Equal(t, StateFailed, last.State)
	require.Nil(t, last.Inputs, "prepareRunStep must drop oversized inputs so the failure commits cleanly")
}
