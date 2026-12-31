package videoprojects

import (
	"bytes"
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
)

func FuzzVideoProjectApplyOperations(f *testing.F) {
	f.Add(
		`{"name":"Launch","timeline":{"items":[{"id":"i1","duration":5}]},"currentFrame":12,"selection":{"id":"i1"}}`,
		MutationSet, "item:i1", "/timeline/items/0/duration", `10`,
	)
	f.Add(
		`{"name":"Demo","a/b":{"c~d":1,"zoomLevel":2},"panelLayout":{"left":100}}`,
		MutationSet, "project:meta", "/a~1b/c~0d", `{"nested":"ok","scrollPosition":42}`,
	)
	f.Add(
		`{"name":"Demo","items":[1,2,3]}`,
		MutationDelete, "timeline:items", "/items/1", ``,
	)
	f.Add(
		`{"name":"Demo","items":[1,2,3]}`,
		MutationDelete, "timeline:items", "/items/99", ``,
	)
	f.Add(
		`{"name":"With\u0000Nul","nested":{"rootFolderHandle":"secret","keep":"yes"}}`,
		MutationSet, "project:meta", "/name", `"Clean\u0000Name"`,
	)
	// Escaped backslash text, which reads as \u0000 and holds no NUL.
	f.Add(`{}`, MutationSet, "project:meta", "/name", `"\\u0000"`)
	f.Add(`{"\\u0000":"\\u0000"}`, MutationSet, "project:meta", "/name", `"x"`)
	// Real NULs, in a value, a nested value and a key.
	f.Add(`{}`, MutationSet, "project:meta", "/name", `"\u0000"`)
	f.Add(`{}`, MutationSet, "project:meta", "/nested", `{"k\u0000ey":["a\u0000b","\\\u0000"]}`)
	f.Add(`not-json`, MutationSet, "project:meta", "/name", `"x"`)
	f.Add(`[]`, MutationSet, "project:meta", "/0", `"x"`)
	f.Add(`{}`, MutationDelete, "project:meta", "/", ``)

	deviceKeys := map[string]bool{
		"rootFolderHandle": true, "rootFolderName": true, "currentFrame": true, "zoomLevel": true,
		"scrollPosition": true, "selection": true, "selections": true, "panelLayout": true,
	}
	var hasDeviceKey func(any) bool
	hasDeviceKey = func(v any) bool {
		switch node := v.(type) {
		case map[string]any:
			for k, child := range node {
				if deviceKeys[k] || hasDeviceKey(child) {
					return true
				}
			}
		case []any:
			for _, child := range node {
				if hasDeviceKey(child) {
					return true
				}
			}
		}
		return false
	}

	var hasNUL func(any) bool
	hasNUL = func(v any) bool {
		switch node := v.(type) {
		case string:
			return strings.ContainsRune(node, '\x00')
		case map[string]any:
			for k, child := range node {
				if strings.ContainsRune(k, '\x00') || hasNUL(child) {
					return true
				}
			}
		case []any:
			return slices.ContainsFunc(node, hasNUL)
		}
		return false
	}

	f.Fuzz(func(t *testing.T, rawDoc, kind, target, path, rawVal string) {
		// 1. normalizeDocument + stripDeviceState idempotence and device-key removal.
		if norm1, err := normalizeDocument(json.RawMessage(rawDoc)); err == nil {
			if !json.Valid(norm1) {
				t.Fatalf("normalizeDocument produced invalid JSON: %q", norm1)
			}
			var decoded any
			if err := json.Unmarshal(norm1, &decoded); err != nil {
				t.Fatalf("unmarshal normalized doc failed: %v", err)
			}
			if hasDeviceKey(decoded) {
				t.Fatalf("normalizeDocument left device-state key in %s", norm1)
			}
			norm2, err := normalizeDocument(norm1)
			if err != nil {
				t.Fatalf("second normalizeDocument failed: %v", err)
			}
			if !bytes.Equal(norm1, norm2) {
				t.Fatalf("normalizeDocument not idempotent:\nfirst:  %s\nsecond: %s", norm1, norm2)
			}
			// stripDeviceState directly is also idempotent.
			var clone1, clone2 any
			_ = json.Unmarshal(json.RawMessage(rawDoc), &clone1)
			_ = json.Unmarshal(json.RawMessage(rawDoc), &clone2)
			stripDeviceState(clone1)
			stripDeviceState(clone2)
			stripDeviceState(clone2)
			if !reflect.DeepEqual(clone1, clone2) {
				t.Fatalf("stripDeviceState not idempotent")
			}
		}

		// 2. validateOperations + applyOperations must never panic and must keep valid JSON.
		ops := []MutationOperation{{
			Kind:   kind,
			Target: target,
			Path:   path,
			Value:  json.RawMessage(rawVal),
		}}
		_, validErr := validateOperations(ops)
		out, err := applyOperations(json.RawMessage(rawDoc), ops)
		if err == nil {
			if !json.Valid(out) {
				t.Fatalf("applyOperations produced invalid JSON: %q", out)
			}
			if len(out) > MaxDocumentBytes {
				t.Fatalf("applyOperations exceeded MaxDocumentBytes")
			}
			var decoded any
			if err := json.Unmarshal(out, &decoded); err != nil {
				t.Fatalf("unmarshal applied doc failed: %v", err)
			}
			if hasNUL(decoded) {
				t.Fatalf("applyOperations left a NUL character in %s", out)
			}
		}
		_ = validErr
	})
}

func FuzzVideoProjectPointerParts(f *testing.F) {
	f.Add("timeline", "items", "0", "/timeline/items/0", "timeline:items", "item:1")
	f.Add("a/b", "c~d", "~0~1/~", "/a~1b/c~0d/~00~01~1~0", "project:timeline", "track:main")
	f.Add("a~1b", "x/y/z", "🚀", "//bad", "item:1", "item:1.duration")
	f.Add("", "k", "v", "/", "timeline:sources", "source:s1")
	f.Add("key", "sub", "leaf", "no-leading-slash", "project:meta", "project:timeline")

	encodePointer := func(parts []string) string {
		var b strings.Builder
		for _, p := range parts {
			b.WriteByte('/')
			escaped := strings.ReplaceAll(p, "~", "~0")
			escaped = strings.ReplaceAll(escaped, "/", "~1")
			b.WriteString(escaped)
		}
		return b.String()
	}

	f.Fuzz(func(t *testing.T, p1, p2, p3, rawPointer, targetA, targetB string) {
		// 1. Arbitrary pointer never panics; any accepted pointer has non-empty parts.
		if parts, err := pointerParts(rawPointer); err == nil {
			if len(parts) == 0 {
				t.Fatalf("pointerParts(%q) returned empty slice without error", rawPointer)
			}
			for _, part := range parts {
				if part == "" {
					t.Fatalf("pointerParts(%q) returned empty component", rawPointer)
				}
			}
		}

		// 2. RFC 6901 encode -> decode round-trip for non-empty parts.
		if utf8.ValidString(p1) && utf8.ValidString(p2) && utf8.ValidString(p3) && p1 != "" && p2 != "" && p3 != "" {
			want := []string{p1, p2, p3}
			ptr := encodePointer(want)
			got, err := pointerParts(ptr)
			if err != nil {
				t.Fatalf("pointerParts(%q) failed for parts %q: %v", ptr, want, err)
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("RFC 6901 round-trip mismatch: want %q, encoded %q, got %q", want, ptr, got)
			}
		}

		// 3. mutationTargetsOverlap reflexivity and symmetry.
		if !mutationTargetsOverlap(targetA, targetA) {
			t.Fatalf("mutationTargetsOverlap not reflexive for %q", targetA)
		}
		if !mutationTargetsOverlap(targetB, targetB) {
			t.Fatalf("mutationTargetsOverlap not reflexive for %q", targetB)
		}
		if mutationTargetsOverlap(targetA, targetB) != mutationTargetsOverlap(targetB, targetA) {
			t.Fatalf("mutationTargetsOverlap not symmetric for (%q, %q)", targetA, targetB)
		}
	})
}
