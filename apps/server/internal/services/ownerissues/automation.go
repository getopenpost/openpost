package ownerissues

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/uptrace/bun"
)

// Automation runs independently of the console. No account credentials or
// customer billing context are needed for either job.
type Automation struct {
	db             *bun.DB
	github         *http.Client
	evaluator      ai.Evaluator
	ownerID, model string
}

func NewAutomation(db *bun.DB, edition, ownerID string, evaluator ai.Evaluator, model string) *Automation {
	if edition != "cloud" || ownerID == "" {
		return nil
	}
	return &Automation{
		db: db, ownerID: ownerID, evaluator: evaluator, model: model,
		github: &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
}

func (a *Automation) Enabled(kind string) bool {
	return a != nil && (kind == jobregistry.TypeOwnerGitHub || (kind == jobregistry.TypeOwnerTriage && a.evaluator != nil && a.model != ""))
}

func (a *Automation) Schedule(ctx context.Context) error {
	var errs []error
	for _, kind := range []string{jobregistry.TypeOwnerGitHub, jobregistry.TypeOwnerTriage} {
		if !a.Enabled(kind) {
			continue
		}
		_, _, err := jobregistry.Enqueue(ctx, a.db, jobregistry.Spec{
			Type: kind, Payload: "{}", Identity: jobregistry.Identity{ScopeID: "global", DedupeKey: kind}, Coalesce: true,
		})
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}

// A disabled job from an earlier deployment is completed without a successor.
func (a *Automation) Run(ctx context.Context, kind string) error {
	if !a.Enabled(kind) {
		return nil
	}
	if kind == jobregistry.TypeOwnerGitHub {
		return a.syncGitHub(ctx)
	}
	return a.triage(ctx)
}
