package notifications

import (
	"context"
	"log/slog"
	"net/url"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// TypeAIWorkFinished covers AI work someone started and may have stopped
// watching: it is ready, or it could not be done.
const TypeAIWorkFinished = "ai_work_finished"

// AIWorkNoticeAfter is how long AI work may take before its end is worth a
// notice. Anything faster ends while the person is still looking at it.
const AIWorkNoticeAfter = 20 * time.Second

// AIWorkKind names what the finished work made, because each reads differently.
type AIWorkKind string

const (
	AIWorkPosts  AIWorkKind = "posts"
	AIWorkPost   AIWorkKind = "post"
	AIWorkSeries AIWorkKind = "series"
	AIWorkIdeas  AIWorkKind = "ideas"
	AIWorkImage  AIWorkKind = "image"
	AIWorkMedia  AIWorkKind = "media"
)

// AIWorkFacts describe one piece of AI work that ended. WorkID is the
// publication build, the planning run or the generation run. SeriesID is the build
// that planned the series a post belongs to. DesignID is where an image was
// asked for.
type AIWorkFacts struct {
	RecipientUserID, WorkspaceID string
	Kind                         AIWorkKind
	WorkID, SeriesID, DesignID   string
	Failed                       bool
	StartedAt, EndedAt           time.Time
}

type aiWorkCopy struct{ ready, readyBody, failed, action string }

var aiWorkCopies = map[AIWorkKind]aiWorkCopy{
	AIWorkPosts:  {"Your posts are ready", "Open them and pick the one you like.", "Your posts could not be written", "See posts"},
	AIWorkPost:   {"Your post is ready", "Open it to read and edit.", "Your post could not be written", "See post"},
	AIWorkSeries: {"Your series is planned", "Open it and choose which posts to write.", "Your series could not be planned", "See series"},
	AIWorkIdeas:  {"Your ideas are ready", "Open them and pick one to write about.", "We could not find ideas this time", "See ideas"},
	AIWorkImage:  {"Your image is ready", "Open your design to use it.", "Your image could not be made", "See image"},
	AIWorkMedia:  {"Your file is ready", "It is saved in Media.", "Your file could not be made", "Open Media"},
}

func NewAIWorkOutcome(facts AIWorkFacts) (Outcome, error) {
	if _, known := aiWorkCopies[facts.Kind]; !known || facts.WorkID == "" {
		return nil, ErrInvalidOutcome
	}
	state := "ready"
	if facts.Failed {
		state = "failed"
	}
	payload := map[string]any{"work_id": facts.WorkID, "kind": string(facts.Kind), "state": state}
	putOptionalFact(payload, "series_id", facts.SeriesID)
	putOptionalFact(payload, "design_id", facts.DesignID)
	return newOutcome(semanticOutcome{
		recipientID: facts.RecipientUserID, workspaceID: facts.WorkspaceID,
		topic: TypeAIWorkFinished, eventID: facts.WorkID + ":" + state, payload: payload,
	})
}

func materializeAIWork(value semanticOutcome) (createInput, error) {
	input := baseOutcomeInput(value)
	kind := AIWorkKind(payloadString(value.payload["kind"]))
	text := aiWorkCopies[kind]
	switch kind {
	case AIWorkImage:
		input.Href = "/image-editor/" + url.PathEscape(payloadString(value.payload["design_id"]))
	case AIWorkMedia:
		input.Href = "/media"
	case AIWorkIdeas:
		input.Href = "/ideas?ideas=" + url.QueryEscape(payloadString(value.payload["work_id"]))
	default:
		input.Href = "/ideas?build=" + url.QueryEscape(payloadString(value.payload["work_id"]))
	}
	input.Title, input.Body = text.ready, text.readyBody
	label := text.action
	if value.payload["state"] == "failed" {
		input.Title, input.Body = text.failed, "What you wrote is saved. Try again when you like."
		label = "Try again"
	}
	input.Actions = []models.NotificationAction{{Label: label, Href: input.Href, Kind: "primary"}}
	return input, nil
}

// RecordAIWork tells the person who started AI work that it ended, in the
// transaction that stored the end. The work itself matters more than its
// notice, so a notice that cannot be stored is dropped and never undoes it.
func (s *Service) RecordAIWork(ctx context.Context, tx bun.IDB, facts AIWorkFacts) {
	if facts.EndedAt.Sub(facts.StartedAt) <= AIWorkNoticeAfter {
		return
	}
	outcome, err := NewAIWorkOutcome(facts)
	if err == nil {
		err = tx.RunInTx(ctx, nil, func(ctx context.Context, savepoint bun.Tx) error {
			return s.RecordWithDB(ctx, savepoint, outcome)
		})
	}
	if err != nil {
		slog.WarnContext(ctx, "Finished AI work has no notification", "work_id", facts.WorkID, "error", err)
	}
}
