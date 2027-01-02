package notifications

import (
	"net/url"

	"github.com/openpost/backend/internal/models"
)

// TypeCopyNeedsDecision covers a copied post that waits for its person,
// because it would lose something or the rule asks first.
const TypeCopyNeedsDecision = "copy_needs_decision"

// HeldCopyFacts describe one noticed post whose copy is a draft.
type HeldCopyFacts struct {
	RecipientUserID, WorkspaceID, ItemID, PublicationID string
	// Reason is a sentence for people. Empty means the rule asks first.
	Reason string
}

func NewHeldCopyOutcome(facts HeldCopyFacts) (Outcome, error) {
	payload := map[string]any{"publication_id": facts.PublicationID}
	putOptionalFact(payload, "reason", facts.Reason)
	return newOutcome(semanticOutcome{
		recipientID: facts.RecipientUserID, workspaceID: facts.WorkspaceID,
		topic: TypeCopyNeedsDecision, eventID: facts.ItemID, payload: payload,
	})
}

func materializeHeldCopy(value semanticOutcome) (createInput, error) {
	input := baseOutcomeInput(value)
	input.Title, input.Body = "A copied post needs you", "Read the draft, then publish it."
	if reason := payloadString(value.payload["reason"]); reason != "" {
		input.Body = reason
	}
	input.Href = "/publications/" + url.PathEscape(payloadString(value.payload["publication_id"])) + "?workspace_id=" + url.QueryEscape(value.workspaceID)
	input.Actions = []models.NotificationAction{{Label: "Open draft", Href: input.Href, Kind: "primary"}}
	return input, nil
}
