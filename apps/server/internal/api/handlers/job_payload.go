package handlers

import (
	"encoding/json"
	"strings"

	"github.com/openpost/backend/internal/models"
)

// jobRenditionID names the destination a delivery job sends. It is empty for
// other jobs and for jobs an older release queued for a whole post.
func jobRenditionID(job models.Job) string {
	var payload struct {
		RenditionID string `json:"rendition_id"`
	}
	_ = json.Unmarshal([]byte(job.Payload), &payload)
	return strings.TrimSpace(payload.RenditionID)
}

func primaryPublishPublicationJobWhere() string {
	return "type = ? AND scope_id = ? AND COALESCE(payload ->> 'action', '') = ''"
}

// aliasedPrimaryPublishPublicationJobWhere qualifies every jobs column so the
// predicate stays unambiguous when joined with tables sharing column names.
func aliasedPrimaryPublishPublicationJobWhere(alias string) string {
	return alias + ".type = ? AND " + alias + ".scope_id = ? AND COALESCE(" + alias + ".payload ->> 'action', '') = ''"
}

func replyPublishPublicationJobWhere() string {
	return "type = ? AND scope_id = ? AND payload ->> 'action' = 'reply'"
}

// jobPayloadTextExpr reads one top-level payload key as text. The key is a
// compile-time constant at every call site.
func jobPayloadTextExpr(key string) string {
	return "(payload ->> '" + key + "')"
}
