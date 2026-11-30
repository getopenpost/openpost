package engagement

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Stored attachments come back in jsonb's formatting; an unchanged comment
// must not be marked edited on every sync.
func TestUnchangedAttachmentsDoNotMarkACommentEdited(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	attachments := `[{"url":"https://cdn.example/a.png","type":"image"}]`
	var stored string
	require.NoError(t, db.NewRaw("SELECT ?::jsonb::text", attachments).Scan(t.Context(), &stored))
	require.NotEqual(t, attachments, stored, "jsonb re-serializes the document")

	editedAt := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	existing := models.EngagementItem{ID: "item-1", Body: "Hello", AttachmentsJSON: stored, EditedAt: editedAt}
	now := editedAt.Add(time.Hour)
	require.Equal(t, editedAt, engagementEditedAt(existing, platform.Comment{Text: "Hello"}, attachments, now))
	require.Equal(t, now, engagementEditedAt(existing, platform.Comment{Text: "Hello"}, `[]`, now))
}
