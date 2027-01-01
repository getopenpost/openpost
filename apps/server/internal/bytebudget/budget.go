// Package bytebudget enforces byte ceilings before strings or JSON payloads
// are allocated.
package bytebudget

import (
	"errors"
	"fmt"
	"math"
	"math/bits"
	"strings"
)

// ErrExceeded reports that an operation would exceed a byte budget or overflow.
var ErrExceeded = errors.New("byte budget exceeded")

// ExceededError describes which budget ceiling rejected an allocation.
type ExceededError struct {
	Scope                  string
	Limit, Used, Requested int64
	Overflow               bool
	DepthExceeded          bool
}

func (e *ExceededError) Error() string {
	prefix := ""
	if e.Scope != "" {
		prefix = e.Scope + " "
	}
	if e.DepthExceeded {
		return prefix + "JSON nesting depth exceeded"
	}
	if e.Overflow {
		return prefix + "byte budget overflow"
	}
	return fmt.Sprintf("%sbyte budget exceeded (%d + %d > %d)", prefix, e.Used, e.Requested, e.Limit)
}

func (e *ExceededError) Is(target error) bool { return target == ErrExceeded }

// Budget tracks a non-negative byte ceiling and optional parent budgets.
type Budget struct {
	scope       string
	limit, used int64
	parent      *Budget
}

func New(limit int64) *Budget                     { return NewScoped("", limit) }
func NewScoped(scope string, limit int64) *Budget { return &Budget{scope: scope, limit: max(0, limit)} }

func (b *Budget) Child(scope string, limit int64) *Budget {
	return &Budget{scope: scope, limit: max(0, limit), parent: b}
}

func (b *Budget) Remaining() int64 {
	if b == nil {
		return 0
	}
	rem := b.limit - b.used
	for cur := b.parent; cur != nil; cur = cur.parent {
		rem = min(rem, cur.limit-cur.used)
	}
	return max(0, rem)
}

func (b *Budget) Check(n int64) error {
	if b == nil || n < 0 || n > int64(math.MaxInt) {
		return b.overflowError(n)
	}
	for cur := b; cur != nil; cur = cur.parent {
		if n > cur.limit-cur.used {
			return &ExceededError{Scope: cur.scope, Limit: cur.limit, Used: cur.used, Requested: n}
		}
	}
	return nil
}

func (b *Budget) Reserve(n int64) error {
	if err := b.Check(n); err != nil {
		return err
	}
	for cur := b; cur != nil; cur = cur.parent {
		cur.used += n
	}
	return nil
}

func (b *Budget) overflowError(requested int64) error {
	if b == nil {
		return &ExceededError{Requested: requested, Overflow: true}
	}
	return &ExceededError{Scope: b.scope, Limit: b.limit, Used: b.used, Requested: requested, Overflow: true}
}

// CheckedMul multiplies a count by an item size (a match count times a
// replacement length can overflow int64 before allocation).
func CheckedMul(a, b int64) (int64, bool) {
	if a < 0 || b < 0 {
		return 0, false
	}
	hi, lo := bits.Mul64(uint64(a), uint64(b))
	return int64(lo), hi == 0 && lo <= uint64(math.MaxInt)
}

// Builder wraps strings.Builder so every write reserves bytes before growing.
type Builder struct {
	budget *Budget
	buf    strings.Builder
}

func NewBuilder(b *Budget) *Builder { return &Builder{budget: b} }
func (w *Builder) String() string   { return w.buf.String() }

func (w *Builder) WriteString(s string) error {
	if err := w.budget.Reserve(int64(len(s))); err != nil {
		return err
	}
	_, _ = w.buf.WriteString(s)
	return nil
}
