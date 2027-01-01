package bytebudget

import (
	"bytes"
	"encoding/json"
	"errors"
)

const (
	// MaxJSONDepth matches Go's encoding/json decoder nesting limit.
	MaxJSONDepth = 10000

	// NodeBytes is the fixed content-measure cost per JSON container or string node.
	NodeBytes int64 = 2
)

// Measurer lets a domain type measure its content bytes with ReserveValue
// before MarshalJSON encodes it.
type Measurer interface {
	ReserveBytes(b *Budget) error
}

// StringBytes returns the content-measure cost of one string or object key:
// its own UTF-8 byte length plus NodeBytes, without JSON escape inflation.
func StringBytes(s string) int64 {
	return NodeBytes + int64(len(s))
}

// ReserveValue measures a value by its text's own bytes plus a small fixed cost
// per JSON node, without marshaling, and reserves that cost from b.
func ReserveValue(b *Budget, value any) error {
	return ReserveValueAtDepth(b, value, 0)
}

// ReserveValueAtDepth works like ReserveValue starting at an enclosing JSON depth.
func ReserveValueAtDepth(b *Budget, value any, depth int) error {
	if b == nil {
		return b.overflowError(0)
	}
	m := valueMeasurer{scope: b.scope, limit: b.Remaining()}
	if err := m.measure(value, depth); err != nil {
		return err
	}
	if m.exceeded {
		return b.Reserve(max(m.total, m.limit+1))
	}
	return b.Reserve(m.total)
}

// MarshalJSON measures plain JSON values and Measurer types against b before
// encoding without HTML escaping so stored JSON stays close to content size.
func MarshalJSON(b *Budget, value any) ([]byte, error) {
	if m, ok := value.(Measurer); ok {
		if err := m.ReserveBytes(b); err != nil {
			return nil, err
		}
		return encodeJSON(value)
	}
	if isMeasuredJSON(value) {
		if err := ReserveValue(b, value); err != nil {
			return nil, err
		}
		return encodeJSON(value)
	}
	raw, err := encodeJSON(value)
	if err != nil {
		return nil, err
	}
	if err := b.Reserve(int64(len(raw))); err != nil {
		return nil, err
	}
	return raw, nil
}

func encodeJSON(value any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(value); err != nil {
		return nil, err
	}
	raw := buf.Bytes()
	if len(raw) > 0 && raw[len(raw)-1] == '\n' {
		raw = raw[:len(raw)-1]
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

type valueMeasurer struct {
	scope        string
	limit, total int64
	exceeded     bool
}

func (m *valueMeasurer) add(n int64) {
	m.total += n
	if m.total > m.limit {
		m.exceeded = true
	}
}

func (m *valueMeasurer) enter(depth int) error {
	if depth >= MaxJSONDepth {
		return &ExceededError{Scope: m.scope, DepthExceeded: true}
	}
	return nil
}

func (m *valueMeasurer) measure(value any, depth int) error {
	if m.exceeded {
		return nil
	}
	if n, ok := scalarBytes(value); ok {
		m.add(n)
		return nil
	}
	switch v := value.(type) {
	case []any:
		return measureSlice(m, v, depth, func(e any) error { return m.measure(e, depth+1) })
	case []string:
		return measureSlice(m, v, depth, func(e string) error { m.add(StringBytes(e)); return nil })
	case map[string]any:
		return measureMap(m, v, depth, func(e any) error { return m.measure(e, depth+1) })
	case map[string]string:
		return measureMap(m, v, depth, func(e string) error { m.add(StringBytes(e)); return nil })
	case map[string]float64:
		return measureMap(m, v, depth, func(e float64) error { m.add(floatCost(e)); return nil })
	case Measurer:
		return m.measureCustom(v)
	default:
		return m.measureRaw(v)
	}
}

func scalarBytes(value any) (int64, bool) {
	switch v := value.(type) {
	case nil, bool:
		return 4, true
	case int:
		return intCost(int64(v)), true
	case int64:
		return intCost(v), true
	case float64:
		return floatCost(v), true
	case json.Number:
		return max(NodeBytes, int64(len(v))), true
	case string:
		return StringBytes(v), true
	default:
		return 0, false
	}
}

// Numbers in [-9, 99] take 1-2 bytes in JSON (2-3 with a comma); all others
// take at least 3 bytes (4+ with a comma). This keeps measured size <= raw JSON
// for every valid JSON payload while bounding float64 encoding expansion to <= 6.25x.
func intCost(n int64) int64 {
	if n >= -9 && n <= 99 {
		return NodeBytes
	}
	return 4
}

func floatCost(v float64) int64 {
	if v >= -9 && v <= 99 && v == float64(int(v)) {
		return NodeBytes
	}
	return 4
}

func (m *valueMeasurer) measureCustom(v Measurer) error {
	probe := NewScoped(m.scope, max(0, m.limit-m.total))
	if err := v.ReserveBytes(probe); err != nil {
		var exceeded *ExceededError
		if errors.As(err, &exceeded) && !exceeded.DepthExceeded {
			m.exceeded = true
			return nil
		}
		return err
	}
	m.add(probe.used)
	return nil
}

func (m *valueMeasurer) measureRaw(v any) error {
	raw, err := encodeJSON(v)
	if err != nil {
		return err
	}
	m.add(int64(len(raw)))
	return nil
}

func measureSlice[T any](m *valueMeasurer, list []T, depth int, elem func(T) error) error {
	if list == nil {
		m.add(4)
		return nil
	}
	if err := m.enter(depth); err != nil {
		return err
	}
	m.add(NodeBytes)
	for _, item := range list {
		if m.exceeded {
			return nil
		}
		if err := elem(item); err != nil {
			return err
		}
	}
	return nil
}

func measureMap[V any](m *valueMeasurer, obj map[string]V, depth int, val func(V) error) error {
	if obj == nil {
		m.add(4)
		return nil
	}
	if err := m.enter(depth); err != nil {
		return err
	}
	m.add(NodeBytes)
	for k, v := range obj {
		if m.exceeded {
			return nil
		}
		m.add(StringBytes(k) + 1)
		if err := val(v); err != nil {
			return err
		}
	}
	return nil
}
