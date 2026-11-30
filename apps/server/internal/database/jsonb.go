package database

import (
	"bytes"
	"encoding/json"
	"reflect"
)

var jsonNULEscape = []byte(`\u0000`)

// StripJSONNUL removes \u0000 escapes from encoded JSON, which jsonb rejects.
// An escaped backslash followed by "u0000" is text, not NUL, and stays.
func StripJSONNUL(raw []byte) []byte {
	if !bytes.Contains(raw, jsonNULEscape) {
		return raw
	}
	out := make([]byte, 0, len(raw))
	for i := 0; i < len(raw); i++ {
		if raw[i] != '\\' || i+1 == len(raw) {
			out = append(out, raw[i])
			continue
		}
		if bytes.HasPrefix(raw[i:], jsonNULEscape) {
			i += len(jsonNULEscape) - 1
			continue
		}
		out = append(out, raw[i], raw[i+1])
		i++
	}
	return out
}

// SameJSON reports whether two JSON documents hold the same value. jsonb
// re-serializes what it stores with its own key order and spacing, so a value
// read back never matches a fresh encoding as text. Invalid JSON is never
// the same as anything.
func SameJSON(left, right string) bool {
	var a, b any
	if json.Unmarshal([]byte(left), &a) != nil || json.Unmarshal([]byte(right), &b) != nil {
		return false
	}
	return reflect.DeepEqual(a, b)
}
