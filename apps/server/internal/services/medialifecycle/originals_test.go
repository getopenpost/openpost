package medialifecycle

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

func TestTheOriginalOfAFittedCopyCanBeDeletedAndIsKeptUntilTheCopyGoes(t *testing.T) {
	db := newVideoProjectLifecycleTestDB(t)
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&[]models.MediaAttachment{
		{ID: "original", WorkspaceID: "workspace", FilePath: "original.png", FileHash: "a", AssetKind: "library"},
		{ID: "copy", WorkspaceID: "workspace", FilePath: "copy.png", FileHash: "b", AssetKind: "library", ParentMediaID: "original"},
	}).Exec(t.Context())
	require.NoError(t, err)
	service := NewService(db, mediastore.NewLocalStorage(t.TempDir(), "/media"))

	trashed, err := service.TrashManual(t.Context(), "original", "workspace")
	require.NoError(t, err)
	require.True(t, trashed)

	afterTrash := now.Add(TrashRetentionAge + time.Hour)
	require.NoError(t, service.Sweep(t.Context(), "workspace", afterTrash))
	require.True(t, rowExists(t, db, (*models.MediaAttachment)(nil), "id = ?", "original"))

	trashed, err = service.TrashManual(t.Context(), "copy", "workspace")
	require.NoError(t, err)
	require.True(t, trashed)
	afterCopy := afterTrash.Add(TrashRetentionAge + time.Hour)
	require.NoError(t, service.Sweep(t.Context(), "workspace", afterCopy))
	require.NoError(t, service.Sweep(t.Context(), "workspace", afterCopy))
	require.False(t, rowExists(t, db, (*models.MediaAttachment)(nil), "id IN ('original', 'copy')"))
}
