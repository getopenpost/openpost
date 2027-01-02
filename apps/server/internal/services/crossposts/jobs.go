package crossposts

import (
	"context"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
)

// Schedule starts the two repeating jobs. They are separate because copying a
// post may move large files while accounts still need to be read on time.
func (s *Service) Schedule(ctx context.Context) error {
	for _, kind := range []string{jobregistry.TypeCrosspostSweep, jobregistry.TypeCrosspostCopy} {
		if _, _, err := jobregistry.Enqueue(ctx, s.db, jobregistry.Spec{
			Type: kind, Payload: "{}", RunAt: time.Now().UTC(),
			Identity: jobregistry.Identity{ScopeID: "crossposts", DedupeKey: kind}, Coalesce: true,
		}); err != nil {
			return fmt.Errorf("schedule %s: %w", kind, err)
		}
	}
	return nil
}

func (s *Service) HandleJob(ctx context.Context, kind, _ string) error {
	switch kind {
	case jobregistry.TypeCrosspostSweep:
		return s.Sweep(ctx)
	case jobregistry.TypeCrosspostCopy:
		return s.CopyDue(ctx)
	}
	return fmt.Errorf("unknown job for copied posts: %s", kind)
}
