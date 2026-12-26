package publicationbuilder

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/planningruns"
)

// AnglePlanRequest is the stored request of a direction planning run. Source
// URLs and Workspace media are loaded by the worker, as for a build.
type AnglePlanRequest struct {
	Input       BuildInput   `json:"input"`
	ContextURLs []string     `json:"context_urls,omitempty"`
	Assets      []BuildAsset `json:"assets,omitempty"`
}

// AnglePlanExecutor plans creative directions inside a planning run job.
func AnglePlanExecutor(application *Application, planner *Service) planningruns.Executor {
	return func(ctx context.Context, task planningruns.Task) (planningruns.Outcome, error) {
		if planner == nil {
			return planningruns.Outcome{}, ErrRuntimeUnavailable
		}
		var request AnglePlanRequest
		if err := json.Unmarshal(task.Request, &request); err != nil {
			return planningruns.Outcome{}, &planningruns.Failure{Message: "The saved request is invalid.", Cause: err}
		}
		input := request.Input
		if len(request.ContextURLs) > 0 || len(request.Assets) > 0 {
			if application == nil {
				return planningruns.Outcome{}, &planningruns.Failure{Message: "AI source loading is not configured.", Cause: ErrRuntimeUnavailable}
			}
			resolved, err := application.ResolvePlanningInput(ctx, task.WorkspaceID, input, request.ContextURLs, request.Assets)
			if err != nil {
				if ctx.Err() != nil {
					return planningruns.Outcome{}, ctx.Err()
				}
				return planningruns.Outcome{}, &planningruns.Failure{Message: "One of the selected sources could not be read.", Cause: err}
			}
			input = resolved
		}
		voice := VoiceSnapshot{}
		if len(input.Destinations) > 0 {
			voice = input.Destinations[0].Voice
		}
		traced, trace := withGenerationTrace(aiusage.WithActor(ctx, task.WorkspaceID, task.UserID))
		angles, err := planner.PlanAngles(traced, AngleInput{
			Idea: input.Idea, Sources: input.Sources, Destinations: input.Destinations, Voice: voice,
			Parts: input.Parts, Images: input.Images, Files: input.Files, Audio: input.Audio, Videos: input.Videos,
		})
		model, requestID, usageJSON := trace.encoded()
		outcome := planningruns.Outcome{Model: model, RequestID: requestID, UsageJSON: usageJSON}
		if err != nil {
			if errors.Is(err, context.Canceled) && ctx.Err() != nil {
				return outcome, ctx.Err()
			}
			return outcome, err
		}
		outcome.Result = angles
		return outcome, nil
	}
}
