package bytebudget

import (
	"encoding/json"
	"errors"
	"unicode/utf8"
)

const maxJSONMeasureDepth = 1000

// ReserveJSON measures plain JSON values without marshaling and reserves their
// projected byte length from b.
func ReserveJSON(b *Budget, value any) error {
	if b == nil {
		return b.overflowError(0)
	}
	m := jsonMeasurer{limit: b.Remaining()}
	if err := m.measure(value, 0); err != nil {
		return err
	}
	return b.Reserve(m.total)
}

// MarshalJSON measures plain JSON strings and containers against b before
// calling json.Marshal. Already-bounded Go structs and scalars are encoded once
// and charged their encoded length.
func MarshalJSON(b *Budget, value any) ([]byte, error) {
	if isMeasuredJSON(value) {
		if err := ReserveJSON(b, value); err != nil {
			return nil, err
		}
		return json.Marshal(value)
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	if err := b.Reserve(int64(len(raw))); err != nil {
		return nil, err
	}
	return raw, nil
}

func isMeasuredJSON(value any) bool {
	switch value.(type) {
	case string, []any, []string, map[string]any, map[string]string, map[string]float64:
		return true
	}
	return false
}

// JSONStringBytes returns the exact byte length of json.Marshal(s).
func JSONStringBytes(s string) int64 {
	total := int64(2)
	for i := 0; i < len(s); {
		if c := s[i]; c < utf8.RuneSelf {
			switch c {
			case '"', '\\', '\b', '\f', '\n', '\r', '\t':
				total += 2
			case '<', '>', '&':
				total += 6
			default:
				if c < 0x20 {
					total += 6
				} else {
					total++
				}
			}
			i++
			continue
		}
		r, width := utf8.DecodeRuneInString(s[i:])
		switch {
		case r == utf8.RuneError && width == 1:
			total += 3
		case r == '\u2028' || r == '\u2029':
			total += 6
		default:
			total += int64(width)
		}
		i += width
	}
	return total
}

type jsonMeasurer struct {
	limit, total int64
	exceeded     bool
}

func (m *jsonMeasurer) add(n int64) {
	m.total += n
	if m.total > m.limit {
		m.exceeded = true
	}
}

func (m *jsonMeasurer) measure(value any, depth int) error {
	if m.exceeded {
		return nil
	}
	if depth > maxJSONMeasureDepth {
		return errors.New("JSON structure exceeds maximum nesting depth")
	}
	switch v := value.(type) {
	case nil:
		m.add(4)
	case bool:
		if v {
			m.add(4)
		} else {
			m.add(5)
		}
	case string:
		m.add(JSONStringBytes(v))
	case json.Number:
		m.add(max(1, int64(len(v))))
	case []any:
		return measureSlice(m, v, func(e any) error { return m.measure(e, depth+1) })
	case []string:
		return measureSlice(m, v, func(e string) error { m.add(JSONStringBytes(e)); return nil })
	case map[string]any:
		return measureMap(m, v, func(e any) error { return m.measure(e, depth+1) })
	case map[string]string:
		return measureMap(m, v, func(e string) error { m.add(JSONStringBytes(e)); return nil })
	case map[string]float64:
		return measureMap(m, v, func(e float64) error { return m.measureRaw(e) })
	default:
		return m.measureRaw(v)
	}
	return nil
}

func (m *jsonMeasurer) measureRaw(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	m.add(int64(len(raw)))
	return nil
}

func measureSlice[T any](m *jsonMeasurer, list []T, elem func(T) error) error {
	if list == nil {
		m.add(4)
		return nil
	}
	m.add(2)
	for i, item := range list {
		if m.exceeded {
			return nil
		}
		if i > 0 {
			m.add(1)
		}
		if err := elem(item); err != nil {
			return err
		}
	}
	return nil
}

func measureMap[V any](m *jsonMeasurer, obj map[string]V, val func(V) error) error {
	if obj == nil {
		m.add(4)
		return nil
	}
	m.add(2)
	first := true
	for k, v := range obj {
		if m.exceeded {
			return nil
		}
		if !first {
			m.add(1)
		}
		first = false
		m.add(JSONStringBytes(k) + 1)
		if err := val(v); err != nil {
			return err
		}
	}
	return nil
}
