package notifications

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/models"
)

const TypePostReview = "post_review"

type PostReviewFacts struct {
	RecipientUserID, WorkspaceID, PublicationID, ReviewID, State string
}

func NewPostReviewOutcome(facts PostReviewFacts) (Outcome, error) {
	switch facts.State {
	case "pending", "approved", "changes_requested":
	default:
		return nil, ErrInvalidOutcome
	}
	return newOutcome(semanticOutcome{recipientID: facts.RecipientUserID, workspaceID: facts.WorkspaceID, topic: TypePostReview, eventID: facts.ReviewID + ":" + facts.State, payload: map[string]any{"publication_id": facts.PublicationID, "review_id": facts.ReviewID, "state": facts.State}})
}

// PostReviewBatchFacts describes several reviews requested or approved in one
// action, so the recipient gets one notification instead of one per post.
type PostReviewBatchFacts struct {
	RecipientUserID, WorkspaceID, State string
	ReviewIDs                           []string
	// ActorName names the client in an approval; empty falls back to generic copy.
	ActorName string
}

func NewPostReviewBatchOutcome(facts PostReviewBatchFacts) (Outcome, error) {
	if (facts.State != "pending" && facts.State != "approved") || len(facts.ReviewIDs) == 0 {
		return nil, ErrInvalidOutcome
	}
	ids := slices.Clone(facts.ReviewIDs)
	slices.Sort(ids)
	digest := sha256.Sum256([]byte(strings.Join(ids, "\x00")))
	payload := map[string]any{"review_ids": ids, "state": facts.State}
	if name := []rune(strings.Join(strings.Fields(facts.ActorName), " ")); len(name) > 0 {
		payload["actor_name"] = string(name[:min(len(name), 120)])
	}
	return newOutcome(semanticOutcome{recipientID: facts.RecipientUserID, workspaceID: facts.WorkspaceID, topic: TypePostReview, eventID: "batch:" + hex.EncodeToString(digest[:16]) + ":" + facts.State, payload: payload})
}

func materializePostReview(value semanticOutcome) (createInput, error) {
	if ids, ok := value.payload["review_ids"].([]string); ok {
		return materializePostReviewBatch(value, len(ids)), nil
	}
	input := baseOutcomeInput(value)
	id, _ := value.payload["publication_id"].(string)
	state, _ := value.payload["state"].(string)
	input.Title = "Post ready for your review"
	input.Body = "Review the submitted version and approve it or request changes."
	input.Href = reviewInboxHref(value.workspaceID)
	if state == "approved" {
		input.Title = "Post approved"
		input.Body = "The client approved this version. You can now schedule or publish it."
		input.Href = "/publications/" + url.PathEscape(id) + "?workspace_id=" + url.QueryEscape(value.workspaceID)
	}
	if state == "changes_requested" {
		input.Title = "Client requested changes"
		input.Body = "Read the feedback and send a revised version for review."
		input.Href = "/publications/" + url.PathEscape(id) + "?workspace_id=" + url.QueryEscape(value.workspaceID)
	}
	input.Actions = []models.NotificationAction{{Label: "Review post", Href: input.Href, Kind: "primary"}}
	return input, nil
}

func materializePostReviewBatch(value semanticOutcome, count int) createInput {
	input := baseOutcomeInput(value)
	posts := fmt.Sprintf("%d posts", count)
	if count == 1 {
		posts = "1 post"
	}
	if state, _ := value.payload["state"].(string); state == "approved" {
		actor, _ := value.payload["actor_name"].(string)
		if actor == "" {
			actor = "Your client"
		}
		input.Title = actor + " approved " + posts
		input.Body = "You can now schedule or publish the approved versions."
		input.Href = "/publications?workspace_id=" + url.QueryEscape(value.workspaceID)
		input.Actions = []models.NotificationAction{{Label: "View posts", Href: input.Href, Kind: "primary"}}
		return input
	}
	input.Title = posts + " ready for your review"
	if count == 1 {
		input.Title = "Post ready for your review"
	}
	input.Body = "Review the submitted versions and approve them or request changes."
	input.Href = reviewInboxHref(value.workspaceID)
	input.Actions = []models.NotificationAction{{Label: "Review posts", Href: input.Href, Kind: "primary"}}
	return input
}

func reviewInboxHref(workspaceID string) string {
	return "/review?workspace_id=" + url.QueryEscape(workspaceID)
}
