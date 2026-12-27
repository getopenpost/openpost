package feedback

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strings"

	"github.com/openpost/backend/internal/services/ownerissues"
	"github.com/uptrace/bun"
)

// Both the public relay and the legacy Hosted job sanitize before delivery.
// Only the maintainer destination keeps text. Attachments, breadcrumbs and
// sender profiles never enter the operator queue.
type receiverDestination struct {
	db   *bun.DB
	next Destination
}

func (d receiverDestination) Deliver(ctx context.Context, r Report) error {
	// The anonymous relay has no request ID. Group identical messages for a
	// release, without guessing how many different people submitted them.
	parts := []string{r.Category, r.Message, r.AppVersion}
	if r.UserID != "" {
		parts = append(parts, r.UserID, r.CreatedAt)
	}
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	title, _, _ := strings.Cut(r.Message, "\n")
	_, err := ownerissues.Upsert(ctx, d.db, ownerissues.Input{
		Source: "feedback", DedupeKey: fmt.Sprintf("%x", digest), Category: r.Category,
		Title: title, Summary: r.Message, Version: r.AppVersion, UserID: r.UserID,
	})
	if err != nil {
		return fmt.Errorf("store received feedback: %w", err)
	}
	return d.next.Deliver(ctx, r)
}
