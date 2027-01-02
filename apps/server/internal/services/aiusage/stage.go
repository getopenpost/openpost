package aiusage

import (
	"context"
	"sync"

	"github.com/uptrace/bun"
)

type stageKey struct{}
type stage struct {
	mu          sync.Mutex
	key         string
	allowance   *Allowance
	reservation hold
	used        int64
}

// StartBuild holds a shared five-cent reserve for the plan, its parallel
// drafts and any repairs. Larger calls extend it before dispatch. A crash
// leaves the whole outstanding amount charged to the starting period.
func StartBuild(ctx context.Context, key string) (context.Context, func()) {
	s := &stage{key: key}
	return context.WithValue(ctx, stageKey{}, s), func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.allowance != nil {
			s.allowance.finish(ctx, s.reservation, s.used)
		}
	}
}
func (s *stage) hold(ctx context.Context, a *Allowance, p payer, estimate int64) (func(int64), error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.allowance == nil {
		p.key = "build:" + s.key
		h, err := a.reserve(ctx, p, max(50000, estimate))
		if err != nil {
			return nil, err
		}
		s.allowance, s.reservation = a, h
	} else if extra := s.used + estimate - s.reservation.amount; extra > 0 {
		h := s.reservation
		err := a.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			if err := h.increase(ctx, tx, extra, a.now()); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "UPDATE ai_allowance_calls SET amount=amount+? WHERE receipt=?", extra, h.id)
			return err
		})
		if err != nil {
			return nil, err
		}
		s.reservation.amount += extra
	}
	s.used += estimate
	return func(cost int64) {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.used += cost - estimate
	}, nil
}
