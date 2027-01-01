package bytebudget

import (
	"encoding/json"
	"math"
	"net/url"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"unicode"

	"github.com/stretchr/testify/require"
)

func TestBudgetHierarchyAndAtomicity(t *testing.T) {
	t.Parallel()
	step := NewScoped("step", 100)
	field := step.Child("field", 60)

	require.NoError(t, field.Reserve(40))
	require.Equal(t, int64(40), field.used)
	require.Equal(t, int64(40), step.used)
	require.Equal(t, int64(20), field.Remaining())

	// Exceeding the child limit leaves neither budget modified and attributes "field".
	err := field.Reserve(21)
	require.ErrorIs(t, err, ErrExceeded)
	var exceeded *ExceededError
	require.ErrorAs(t, err, &exceeded)
	require.Equal(t, "field", exceeded.Scope)
	require.Equal(t, int64(40), field.used)
	require.Equal(t, int64(40), step.used)

	// A second child hitting the parent limit attributes "step" without mutating either.
	field2 := step.Child("field", 80)
	require.Equal(t, int64(60), field2.Remaining())
	err = field2.Reserve(61)
	require.ErrorIs(t, err, ErrExceeded)
	require.ErrorAs(t, err, &exceeded)
	require.Equal(t, "step", exceeded.Scope)
	require.Equal(t, int64(0), field2.used)
	require.Equal(t, int64(40), step.used)

	// Nil budgets and negative values fail closed.
	var nilBudget *Budget
	require.ErrorIs(t, nilBudget.Reserve(1), ErrExceeded)
	require.ErrorIs(t, step.Reserve(-1), ErrExceeded)
}

func TestOverflowRejectedNeverWrapped(t *testing.T) {
	t.Parallel()
	_, ok := CheckedMul(math.MaxInt64, 2)
	require.False(t, ok)
	_, ok = CheckedMul(1<<32, 1<<32)
	require.False(t, ok)
	_, ok = CheckedMul(-2, 10)
	require.False(t, ok)

	// Projected replacement overflow on synthetic huge count.
	_, ok = projectedReplaceSize(10, math.MaxInt64/2, 1, 10)
	require.False(t, ok)
	_, ok = projectedReplaceSize(math.MaxInt64-5, 1, 0, 10)
	require.False(t, ok)
}

func TestReplaceAllMatchesStdlibAndEnforcesBudget(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name, s, old, repl string
	}{
		{"plain", "hello world", "world", "openpost"},
		{"empty old ascii", "abc", "", "-"},
		{"empty old utf8", "a🎉b日本語", "", "|"},
		{"empty old empty repl", "abc", "", ""},
		{"empty string empty old", "", "", "xyz"},
		{"invalid utf8 empty old", "a\xff\xfeb", "", "|"},
		{"shrinking", "aaaa", "a", ""},
		{"same length", "foo bar foo", "foo", "baz"},
		{"no matches", "hello", "zzz", "12345"},
		{"overlapping", "aaaa", "aa", "xyz"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			want := strings.ReplaceAll(tc.s, tc.old, tc.repl)
			b := New(int64(len(want)))
			got, err := ReplaceAll(b, tc.s, tc.old, tc.repl)
			require.NoError(t, err)
			require.Equal(t, want, got)
			require.Equal(t, int64(len(want)), b.used)

			if len(want) > 0 {
				tooSmall := New(int64(len(want) - 1))
				_, err = ReplaceAll(tooSmall, tc.s, tc.old, tc.repl)
				require.ErrorIs(t, err, ErrExceeded)
				require.Equal(t, int64(0), tooSmall.used)
			}
		})
	}
}

func TestToLowerAndToUpperEnforceBudgetOnGrowingUnicode(t *testing.T) {
	t.Parallel()
	for r := rune(0); r <= unicode.MaxRune; r++ {
		if r >= 0xD800 && r <= 0xDFFF {
			continue
		}
		s := string(r)
		gotL, err := ToLower(New(16), s)
		require.NoError(t, err)
		require.Equal(t, strings.ToLower(s), gotL)

		gotU, err := ToUpper(New(16), s)
		require.NoError(t, err)
		require.Equal(t, strings.ToUpper(s), gotU)
	}

	// U+023A (Ⱥ, 2 bytes) lowercases to U+2C65 (ⱥ, 3 bytes).
	growLower := strings.Repeat("Ⱥ", 10)
	_, err := ToLower(New(25), growLower)
	require.ErrorIs(t, err, ErrExceeded)
	got, err := ToLower(New(30), growLower)
	require.NoError(t, err)
	require.Equal(t, strings.ToLower(growLower), got)

	// U+023F (ȿ, 2 bytes) uppercases to U+2C7E (Ȿ, 3 bytes).
	growUpper := strings.Repeat("ȿ", 10)
	_, err = ToUpper(New(25), growUpper)
	require.ErrorIs(t, err, ErrExceeded)
	got, err = ToUpper(New(30), growUpper)
	require.NoError(t, err)
	require.Equal(t, strings.ToUpper(growUpper), got)
}

func TestTruncateRunesMatchesRuneSliceWithoutAllocating(t *testing.T) {
	text := "Hello 🌍 世界! " + strings.Repeat("é", 500)
	got, err := TruncateRunes(New(1024), text, 9)
	require.NoError(t, err)
	require.Equal(t, string([]rune(text)[:9]), got)

	allocs := testing.AllocsPerRun(100, func() {
		b := New(1024)
		_, _ = TruncateRunes(b, text, 9)
	})
	require.LessOrEqual(t, allocs, float64(1), "TruncateRunes must not allocate a []rune copy")
}

func TestExpandTemplateAbortsBeforeAllocating(t *testing.T) {
	pattern := regexp.MustCompile(`\{\{\s*([a-z]+)\s*\}\}`)
	big := strings.Repeat("a", 1000)
	tmpl := strings.Repeat("{{x}}", 50) // 50,000 bytes projected

	calls := 0
	b := New(2500)
	_, err := ExpandTemplate(b, tmpl, pattern, func(_ string, _ []string) (string, error) {
		calls++
		return big, nil
	})
	require.ErrorIs(t, err, ErrExceeded)
	require.Equal(t, int64(0), b.used)
	require.Equal(t, 3, calls, "must stop resolving tokens as soon as projected size exceeds budget")

	okBudget := New(3000)
	got, err := ExpandTemplate(okBudget, "hi {{x}} and {{y}}!", pattern, func(_ string, subs []string) (string, error) {
		return strings.ToUpper(subs[0]), nil
	})
	require.NoError(t, err)
	require.Equal(t, "hi X and Y!", got)
	require.Equal(t, int64(len(got)), okBudget.used)
}

func TestURLEncodeQueryMatchesStdlibAndEnforcesBudget(t *testing.T) {
	t.Parallel()
	vals := url.Values{
		"utm_source":   {"hello world"},
		"utm_campaign": {"launch/2026?a=b&c=🚀"},
		"multi":        {"one", "two%three"},
	}
	want := vals.Encode()
	b := New(int64(len(want)))
	got, err := URLEncodeQuery(b, vals)
	require.NoError(t, err)
	require.Equal(t, want, got)
	require.Equal(t, int64(len(want)), b.used)

	_, err = URLEncodeQuery(New(int64(len(want)-1)), vals)
	require.ErrorIs(t, err, ErrExceeded)
}

func TestMarshalJSONUsesContentMeasureWithoutHTMLEscaping(t *testing.T) {
	t.Parallel()
	values := []any{
		nil,
		true,
		false,
		"plain",
		"<html>&amp; \"quotes\" \\ \n \r \t \x01 \u2028 \u2029</html>",
		int(42),
		int64(-99),
		float64(0),
		float64(1e-7),
		float64(1e21),
		float64(3.14159),
		json.Number("42"),
		[]string{"a", "<b>&</b>"},
		[]any{1, "two", nil, map[string]any{"nested": []string{"a", "b"}}},
		map[string]any{"k": "v", "empty": map[string]any{}, "nil": nil},
		map[string]string{"a": "x&y", "b": "plain"},
		map[string]float64{"p1": 0.25, "p2": 0.75},
	}
	for _, value := range values {
		b := New(1024 * 1024)
		got, err := MarshalJSON(b, value)
		require.NoError(t, err)
		require.NotContains(t, string(got), `\u003c`)
		require.NotContains(t, string(got), `\u003e`)
		require.NotContains(t, string(got), `\u0026`)

		// Exact budget succeeds; one byte less rejects without mutating budget.
		exact := b.used
		exactBudget := New(exact)
		got2, err := MarshalJSON(exactBudget, value)
		require.NoError(t, err)
		require.Equal(t, got, got2)
		require.Equal(t, int64(0), exactBudget.Remaining())

		tooSmall := New(exact - 1)
		_, err = MarshalJSON(tooSmall, value)
		require.ErrorIs(t, err, ErrExceeded)
		require.Equal(t, int64(0), tooSmall.used)
	}

	// HTML markup counts by its own UTF-8 bytes plus NodeBytes, not 6x escapes.
	html := strings.Repeat("<div>&amp;</div>", 1000) // 16,000 bytes
	b := New(StringBytes(html))
	got, err := MarshalJSON(b, html)
	require.NoError(t, err)
	require.Equal(t, int64(0), b.Remaining())
	require.Equal(t, `"`+html+`"`, string(got))

	// Dense valid JSON never measures larger than len(raw)+1.
	for _, rawJSON := range []string{
		"[" + strings.Repeat("1,", 10000) + "1]",
		"[" + strings.Repeat("0.1,", 5000) + "0.1]",
		"[" + strings.Repeat(`"",`, 5000) + `""]`,
		"[" + strings.Repeat("[],", 5000) + "[]]",
		"{" + strings.Repeat(`"k":1,`, 0) + `"a":1,"b":2,"c":3}`,
	} {
		var parsed any
		require.NoError(t, json.Unmarshal([]byte(rawJSON), &parsed))
		require.NoError(t, ReserveValue(New(int64(len(rawJSON))+1), parsed), "raw len %d", len(rawJSON))
	}
}

func TestToLowerAndToUpperReserveBeforeAllocating(t *testing.T) {
	largeUpper := strings.Repeat("A", 256*1024)
	largeLower := strings.Repeat("a", 256*1024)

	measureAllocs := func(fn func()) uint64 {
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

	var err error
	allocLower := measureAllocs(func() {
		_, err = ToLower(New(64), largeUpper)
	})
	require.ErrorIs(t, err, ErrExceeded)
	require.Less(t, allocLower, uint64(8*1024), "ToLower must reserve before allocating output")

	allocUpper := measureAllocs(func() {
		_, err = ToUpper(New(64), largeLower)
	})
	require.ErrorIs(t, err, ErrExceeded)
	require.Less(t, allocUpper, uint64(8*1024), "ToUpper must reserve before allocating output")
}

func TestDeepJSONAccepts10000LevelsAndFlagsDeeperAsExceeded(t *testing.T) {
	t.Parallel()
	nested := func(depth int) any {
		var cur any = 1
		for range depth {
			cur = []any{cur}
		}
		return cur
	}

	// Go's encoding/json accepts 10,000 nested levels.
	ok10k := nested(10000)
	require.NoError(t, ReserveValue(New(1024*1024), ok10k))

	// Anything deeper than 10,000 levels must report ErrExceeded with DepthExceeded.
	tooDeep := nested(10001)
	err := ReserveValue(New(1024*1024), tooDeep)
	require.ErrorIs(t, err, ErrExceeded)
	var exceeded *ExceededError
	require.ErrorAs(t, err, &exceeded)
	require.True(t, exceeded.DepthExceeded)
}
