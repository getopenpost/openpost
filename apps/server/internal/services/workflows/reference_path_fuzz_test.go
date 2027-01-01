package workflows

import (
	"encoding/json"
	"math"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/openpost/backend/internal/bytebudget"
	"github.com/stretchr/testify/require"
)

func TestFilterAndSortItemsSupportBracketedFieldPaths(t *testing.T) {
	t.Parallel()
	dottedItems := []any{
		map[string]any{"a.b": float64(30), "name": "C"},
		map[string]any{"a.b": float64(10), "name": "A"},
		map[string]any{"a.b": float64(20), "name": "B"},
	}
	filtered, err := filterItems(dottedItems, map[string]any{
		"field":    `["a.b"]`,
		"operator": "at_least",
		"right":    float64(20),
	})
	require.NoError(t, err)
	require.Len(t, filtered, 2)
	require.Equal(t, "C", filtered[0].(map[string]any)["name"])
	require.Equal(t, "B", filtered[1].(map[string]any)["name"])

	sorted, err := sortItems(dottedItems, map[string]any{
		"field":     `["a.b"]`,
		"direction": "ascending",
	})
	require.NoError(t, err)
	require.Equal(t, []any{"A", "B", "C"}, []any{
		sorted[0].(map[string]any)["name"],
		sorted[1].(map[string]any)["name"],
		sorted[2].(map[string]any)["name"],
	})

	// Array index field path on list items.
	listItems := []any{
		[]any{float64(9), "last"},
		[]any{float64(1), "first"},
		[]any{float64(5), "mid"},
	}
	sortedList, err := sortItems(listItems, map[string]any{
		"field":     "[0]",
		"direction": "ascending",
	})
	require.NoError(t, err)
	require.Equal(t, "first", sortedList[0].([]any)[1])
	require.Equal(t, "mid", sortedList[1].([]any)[1])
	require.Equal(t, "last", sortedList[2].([]any)[1])

	filteredList, err := filterItems(listItems, map[string]any{
		"field":    "[1]",
		"operator": "equals",
		"right":    "mid",
	})
	require.NoError(t, err)
	require.Len(t, filteredList, 1)
	require.Equal(t, "mid", filteredList[0].([]any)[1])

	// Legacy free-text field keys starting with '[' (not bracket reference syntax)
	// must continue resolving as dot-path keys.
	legacyBracketItems := []any{
		map[string]any{"[USD] Price": float64(30), "name": "C"},
		map[string]any{"[USD] Price": float64(10), "name": "A"},
		map[string]any{"[USD] Price": float64(20), "name": "B"},
	}
	filteredLegacy, err := filterItems(legacyBracketItems, map[string]any{
		"field":    "[USD] Price",
		"operator": "at_least",
		"right":    float64(20),
	})
	require.NoError(t, err)
	require.Len(t, filteredLegacy, 2)
	require.Equal(t, "C", filteredLegacy[0].(map[string]any)["name"])
	require.Equal(t, "B", filteredLegacy[1].(map[string]any)["name"])

	sortedLegacy, err := sortItems(legacyBracketItems, map[string]any{
		"field":     "[USD] Price",
		"direction": "ascending",
	})
	require.NoError(t, err)
	require.Equal(t, []any{"A", "B", "C"}, []any{
		sortedLegacy[0].(map[string]any)["name"],
		sortedLegacy[1].(map[string]any)["name"],
		sortedLegacy[2].(map[string]any)["name"],
	})
}

// Saved workflows read a field that starts with '[' as a key of the item. Those
// keys win over bracket syntax, which applies only where the item has none.
func TestFilterAndSortItemsPreferLiteralBracketKeys(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, field string
		item        func(value float64) any
	}{
		{"index-like key", `[0]`, func(value float64) any { return map[string]any{"[0]": value, "0": -value} }},
		{"index-like key alone", `[0]`, func(value float64) any { return map[string]any{"[0]": value} }},
		{"quoted-like key", `["x"]`, func(value float64) any { return map[string]any{`["x"]`: value, "x": -value} }},
		{"quoted-like key with a dot", `["a.b"]`, func(value float64) any { return map[string]any{`["a.b"]`: value, "a.b": -value} }},
		{"path below an index-like key", `[0].price`, func(value float64) any {
			return map[string]any{"[0]": map[string]any{"price": value}, "0": map[string]any{"price": -value}}
		}},
		{"bracket syntax without the literal key", `["x"]`, func(value float64) any { return map[string]any{"x": value} }},
		{"list index", `[0]`, func(value float64) any { return []any{value, -value} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			low, middle, high := tc.item(3), tc.item(5), tc.item(7)
			filtered, err := filterItems([]any{high, low, middle}, map[string]any{"field": tc.field, "operator": "equals", "right": float64(7)})
			require.NoError(t, err)
			require.Equal(t, []any{high}, filtered)

			sorted, err := sortItems([]any{high, low, middle}, map[string]any{"field": tc.field, "direction": "ascending"})
			require.NoError(t, err)
			require.Equal(t, []any{low, middle, high}, sorted)
		})
	}

	for _, tc := range []struct {
		name, field, want string
		item              any
	}{
		{"null literal key", `[0]`, "is null", map[string]any{"[0]": nil, "0": float64(2)}},
		{"missing everywhere", `[0]`, "is missing", map[string]any{"1": float64(2)}},
		{"quoted prototype", `["__proto__"]`, "invalid field reference", map[string]any{"__proto__": float64(2)}},
		{"prototype", `__proto__`, "invalid field reference", map[string]any{"__proto__": float64(2)}},
		{"constructor below a literal key", `[0].constructor`, "invalid field reference", map[string]any{"[0]": map[string]any{"constructor": float64(2)}}},
	} {
		t.Run("reject/"+tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := filterItems([]any{tc.item}, map[string]any{"field": tc.field, "operator": "equals", "right": float64(2)})
			require.ErrorContains(t, err, tc.want)
			_, err = sortItems([]any{tc.item}, map[string]any{"field": tc.field, "direction": "ascending"})
			require.ErrorContains(t, err, tc.want)
		})
	}
}

func TestEqualValuesNormalizesNumericTypesSymmetricallyAndRejectsNonFinite(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name  string
		left  any
		right any
		want  bool
	}{
		{"int and numeric string", int(1), "1", true},
		{"numeric string and int", "1", int(1), true},
		{"int and float64", int(1), float64(1), true},
		{"float64 and int", float64(1), int(1), true},
		{"json.Number and int", json.Number("42"), int(42), true},
		{"json.Number and string", json.Number("42"), "42", true},
		{"float64 and numeric string", float64(3.5), " 3.5 ", true},
		{"exact text preserves leading zeros", "001", "1", false},
		{"bool and string", true, "TRUE", true},
		{"string and bool", "false", false, true},
		{"int and bool distinct", int(1), true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			gotLR, errLR := equalValues(tc.left, tc.right)
			require.NoError(t, errLR)
			require.Equal(t, tc.want, gotLR)

			gotRL, errRL := equalValues(tc.right, tc.left)
			require.NoError(t, errRL)
			require.Equal(t, tc.want, gotRL, "equalValues must be symmetric")
		})
	}

	for _, tc := range []struct {
		name  string
		left  any
		right any
	}{
		{"NaN vs NaN", math.NaN(), math.NaN()},
		{"NaN vs 1", math.NaN(), float64(1)},
		{"+Inf vs +Inf", math.Inf(1), math.Inf(1)},
		{"-Inf vs string", math.Inf(-1), "1"},
		{"int vs NaN string", int(1), "NaN"},
		{"float vs Inf string", float64(1), "Inf"},
		{"int vs non-numeric string", int(1), "abc"},
	} {
		t.Run("reject/"+tc.name, func(t *testing.T) {
			t.Parallel()
			_, errLR := equalValues(tc.left, tc.right)
			require.Error(t, errLR)
			_, errRL := equalValues(tc.right, tc.left)
			require.Error(t, errRL)
		})
	}
}

func TestReferencePartsPreservesLegacyDotPathsAndRejectsPrototypePollution(t *testing.T) {
	t.Parallel()
	// Existing saved dot-path bindings (including raw bracket characters from
	// v7.2.0-v7.6.x workflows) remain accepted identically to web reference-path.ts.
	for _, tc := range []struct {
		ref  string
		want []string
	}{
		{"source.legacy key", []string{"source", "legacy key"}},
		{"source.tags[]", []string{"source", "tags[]"}},
		{"source.Price [USD]", []string{"source", "Price [USD]"}},
	} {
		t.Run("legacy/"+tc.ref, func(t *testing.T) {
			t.Parallel()
			parts, err := referenceParts(tc.ref)
			require.NoError(t, err)
			require.Equal(t, tc.want, parts)
		})
	}

	// Prototype-pollution keys (raw and JSON-escaped) and structurally invalid
	// references must always be rejected.
	for _, bad := range []string{
		``,
		`source.`,
		`source..a`,
		`1bad.a`,
		`source.a.b.c.d.e.f.g.h`,
		`source["unclosed`,
		`source["invalid\q"]`,
		`source["\u005f_proto__"]`,
		`source["\u0063onstructor"]`,
		`source["\u0070rototype"]`,
		`source.__proto__`,
		`source.constructor`,
		`source.prototype`,
	} {
		t.Run("reject/"+bad, func(t *testing.T) {
			t.Parallel()
			_, err := referenceParts(bad)
			require.ErrorIs(t, err, ErrInvalid, "reference %q must be rejected", bad)
		})
	}
}

func FuzzWorkflowReferencePath(f *testing.F) {
	f.Add("source", "a.b", "c", `source["a.b"].c`)
	f.Add("step1", "quote\"key", "back\\slash", `step1["quote\"key"]["back\\slash"]`)
	f.Add("source", "items", "0", `source.items[0]`)
	f.Add("source", "__proto__", "x", `source["\u005f_proto__"]`)
	f.Add("source", "constructor", "x", `source["\u0063onstructor"]`)
	f.Add("source", "prototype", "x", `source["\u0070rototype"]`)
	f.Add("source", "has[bracket]", "end]", `source.foo[bar]`)
	f.Add("source", "", "a\nb", `source.foo["unclosed`)
	f.Add("source", "legacy key", "sub", `source.legacy key`)
	f.Add("source", "tags[]", "Price [USD]", `source.Price [USD]`)
	f.Add("source", "日本語", "🚀", `source["日本語"]["🚀"]`)

	isForbidden := func(s string) bool {
		return s == "__proto__" || s == "constructor" || s == "prototype"
	}

	f.Fuzz(func(t *testing.T, root, k1, k2, raw string) {
		// 1. Arbitrary raw input must never panic and must never allow forbidden keys.
		if parsed, err := referenceParts(raw); err == nil {
			if len(parsed) == 0 || len(parsed) > 8 {
				t.Fatalf("parsed reference %q has invalid length %d", raw, len(parsed))
			}
			for _, part := range parsed {
				if isForbidden(part) {
					t.Fatalf("referenceParts(%q) allowed forbidden component %q", raw, part)
				}
			}
		}

		// 2. Round-trip bijectivity: formatReferenceParts -> referenceParts == identity.
		if !utf8.ValidString(root) || !utf8.ValidString(k1) || !utf8.ValidString(k2) {
			return
		}
		if !stepIDPattern.MatchString(root) || isForbidden(root) || isForbidden(k1) || isForbidden(k2) {
			return
		}
		parts := []string{root, k1, k2}
		formatted := formatReferenceParts(parts)
		roundTripped, err := referenceParts(formatted)
		if err != nil {
			t.Fatalf("referenceParts(formatReferenceParts(%q)) failed for %q: %v", parts, formatted, err)
		}
		if !reflect.DeepEqual(roundTripped, parts) {
			t.Fatalf("round-trip mismatch for %q -> %q -> %q", parts, formatted, roundTripped)
		}

		// 3. Literal dotted key vs nested dot path stay distinct in resolveReference.
		if k1 != "" && k2 != "" && !strings.ContainsAny(k1, ".") && !strings.ContainsAny(k2, ".") && referenceKey.MatchString(k1) && referenceKey.MatchString(k2) {
			dottedKey := k1 + "." + k2
			values := map[string]any{
				root: map[string]any{
					dottedKey: "LITERAL",
					k1:        map[string]any{k2: "NESTED"},
				},
			}
			litVal, err := resolveReference(formatReferenceParts([]string{root, dottedKey}), values)
			if err != nil || litVal != "LITERAL" {
				t.Fatalf("literal dotted key failed: val=%v err=%v", litVal, err)
			}
			nestVal, err := resolveReference(formatReferenceParts([]string{root, k1, k2}), values)
			if err != nil || nestVal != "NESTED" {
				t.Fatalf("nested dot path failed: val=%v err=%v", nestVal, err)
			}
		}
	})
}

func FuzzWorkflowResolveLiteral(f *testing.F) {
	f.Add("Hello {{source.title}}", "Release 2.0", "a.b", "DOT")
	f.Add(`{{source["a.b"]}} / {{source.nested.x}}`, "val", "a.b", "DOT")
	f.Add(`{{source["__proto__"]}}`, "x", "k", "v")
	f.Add("No tokens here", "x", "k", "v")
	f.Add("Broken {{source.foo[bar]}}", "x", "k", "v")
	f.Add("Count={{source.num}} ok={{source.flag}}", "x", "k", "v")

	f.Fuzz(func(_ *testing.T, template, title, key, val string) {
		if !utf8.ValidString(template) || !utf8.ValidString(title) || !utf8.ValidString(key) || !utf8.ValidString(val) {
			return
		}
		values := map[string]any{
			"source": map[string]any{
				"title":  title,
				"num":    float64(42),
				"flag":   true,
				"nested": map[string]any{"x": val},
				key:      val,
			},
		}
		// Never panics on arbitrary template strings, nested maps, or slices.
		_, _ = resolveLiteral(template, values, bytebudget.New(maxResolvedFieldBytes))
		_, _ = resolveLiteral(map[string]any{"a": template, "b": []any{template, float64(1)}}, values, bytebudget.New(maxResolvedFieldBytes))
		_ = validateTextBinding(template, map[string]bool{"source": true}, true)
	})
}

func FuzzWorkflowCompareAndSort(f *testing.F) {
	f.Add("1", "001", 1, float64(1), float64(2), float64(3), "ascending")
	f.Add("hello", "HELLO", 0, float64(-5.5), float64(0), float64(5.5), "descending")
	f.Add("true", "FALSE", 42, float64(10), float64(10), float64(2), "ascending")
	f.Add("NaN", "Inf", -1, float64(1e100), float64(-1e100), float64(0), "descending")

	f.Fuzz(func(t *testing.T, s1, s2 string, n int, f1, f2, f3 float64, dir string) {
		if !utf8.ValidString(s1) || !utf8.ValidString(s2) {
			return
		}
		// equalValues symmetry across string, int, float64, json.Number, bool.
		operands := []any{s1, s2, n, float64(n), f1, true, false}
		for _, a := range operands {
			for _, b := range operands {
				eqAB, errAB := equalValues(a, b)
				eqBA, errBA := equalValues(b, a)
				if (errAB == nil) != (errBA == nil) {
					t.Fatalf("equalValues error asymmetry for (%#v, %#v): %v vs %v", a, b, errAB, errBA)
				}
				if errAB == nil && eqAB != eqBA {
					t.Fatalf("equalValues value asymmetry for (%#v, %#v): %v vs %v", a, b, eqAB, eqBA)
				}
			}
		}

		// Reflexivity for strings and finite floats.
		if eq, err := equalValues(s1, s1); err != nil || !eq {
			t.Fatalf("string equality not reflexive for %q: eq=%v err=%v", s1, eq, err)
		}
		if !math.IsNaN(f1) && !math.IsInf(f1, 0) {
			if eq, err := equalValues(f1, f1); err != nil || !eq {
				t.Fatalf("finite float equality not reflexive for %v: eq=%v err=%v", f1, eq, err)
			}
		}

		// sortItems stability and ordering on finite numeric items with bracketed key.
		if !math.IsNaN(f1) && !math.IsInf(f1, 0) &&
			!math.IsNaN(f2) && !math.IsInf(f2, 0) &&
			!math.IsNaN(f3) && !math.IsInf(f3, 0) {
			items := []any{
				map[string]any{"k.v": f1, "idx": 0},
				map[string]any{"k.v": f2, "idx": 1},
				map[string]any{"k.v": f3, "idx": 2},
			}
			direction := "ascending"
			if dir == "descending" {
				direction = "descending"
			}
			sorted, err := sortItems(items, map[string]any{"field": `["k.v"]`, "direction": direction})
			if err != nil {
				t.Fatalf("sortItems failed on valid numeric items: %v", err)
			}
			if len(sorted) != len(items) {
				t.Fatalf("sortItems changed item count")
			}
			for i := 1; i < len(sorted); i++ {
				prev := sorted[i-1].(map[string]any)
				cur := sorted[i].(map[string]any)
				pv, cv := prev["k.v"].(float64), cur["k.v"].(float64)
				if direction == "ascending" && pv > cv {
					t.Fatalf("ascending sort violated: %v > %v", pv, cv)
				}
				if direction == "descending" && pv < cv {
					t.Fatalf("descending sort violated: %v < %v", pv, cv)
				}
				if pv == cv && prev["idx"].(int) > cur["idx"].(int) {
					t.Fatalf("sortItems was not stable for equal keys %v", pv)
				}
			}
		}
	})
}
