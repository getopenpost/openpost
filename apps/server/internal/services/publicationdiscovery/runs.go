package publicationdiscovery

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/planningruns"
)

// RunExecutor discovers opportunities inside a planning run job. The stored
// request is an Input whose Voice Profile and recent work were authorized
// and loaded when the run was admitted.
func RunExecutor(discoverer Discoverer) planningruns.Executor {
	return func(ctx context.Context, task planningruns.Task) (planningruns.Outcome, error) {
		if discoverer == nil {
			return planningruns.Outcome{}, ErrUnavailable
		}
		var input Input
		if err := json.Unmarshal(task.Request, &input); err != nil {
			return planningruns.Outcome{}, &planningruns.Failure{Message: "The saved request is invalid.", Cause: err}
		}
		result, err := discoverer.Discover(aiusage.WithActor(ctx, task.WorkspaceID, task.UserID), input)
		if err != nil {
			if errors.Is(err, context.Canceled) && ctx.Err() != nil {
				return planningruns.Outcome{}, ctx.Err()
			}
			return planningruns.Outcome{}, &planningruns.Failure{Message: FailureMessage(err), Cause: err}
		}
		return planningruns.Outcome{Result: result, Model: result.Model}, nil
	}
}

// NoIdeas says that a search ended without a result.
const NoIdeas = "OpenPost could not find ideas."

// FailureMessage tells the person why the search ended, without provider
// details. The page shows it beside its own button to try again.
func FailureMessage(err error) string {
	switch {
	case errors.Is(err, ErrInvalidInput):
		return "OpenPost could not use these choices to find ideas."
	case errors.Is(err, ErrUnavailable):
		return "Finding ideas is not available on this server."
	case errors.Is(err, context.DeadlineExceeded):
		return "Finding ideas took too long."
	case errors.Is(err, ErrInvalidOutput):
		return "The model answered with ideas OpenPost could not use."
	default:
		return NoIdeas
	}
}
