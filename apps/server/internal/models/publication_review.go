package models

import (
	"time"

	"github.com/uptrace/bun"
)

// PublicationReview keeps the submitted version immutable. A later edit changes
// the Publication epoch, never the evidence the reviewer originally saw.
type PublicationReview struct {
	bun.BaseModel    `bun:"table:publication_reviews"`
	ID               string    `bun:",pk" json:"id"`
	PublicationID    string    `bun:",notnull" json:"publication_id"`
	WorkspaceID      string    `bun:",notnull" json:"workspace_id"`
	RequestedBy      string    `bun:",notnull" json:"requested_by"`
	ReviewerID       string    `bun:",notnull" json:"reviewer_id"`
	Epoch            int       `bun:",notnull" json:"epoch"`
	IncludesSchedule bool      `bun:",notnull" json:"includes_schedule"`
	FingerprintsJSON string    `bun:",notnull,default:'{}'" json:"-"`
	SnapshotJSON     string    `bun:",notnull,default:'{}'" json:"-"`
	Note             string    `bun:",notnull" json:"note"`
	Decision         string    `bun:",notnull,default:''" json:"decision,omitempty"`
	Feedback         string    `bun:",notnull,default:''" json:"feedback,omitempty"`
	CreatedAt        time.Time `bun:",notnull" json:"created_at"`
	DecidedAt        time.Time `bun:",nullzero" json:"decided_at,omitempty"`
	// LinkID names the review link this version was sent through. ReviewerID is
	// empty then: whoever holds the link decides.
	LinkID string `bun:"link_id,nullzero" json:"link_id,omitempty" doc:"Review link this version was sent through, instead of to a named approver"`
	// DecidedByName is what the link's holder typed. It is never verified.
	DecidedByName string `bun:"decided_by_name,notnull,default:''" json:"decided_by_name,omitempty" doc:"Name typed by the person who decided through a review link. Not verified."`
}
