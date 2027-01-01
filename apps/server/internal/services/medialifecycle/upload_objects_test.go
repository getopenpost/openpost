package medialifecycle

import (
	"context"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestAdoptRefusesAnObjectThatCleanupHasClaimed(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	storage := mediastore.NewLocalStorage(t.TempDir(), "/media")
	adopt := func(cleanup string) error {
		t.Helper()
		_, err := db.NewDelete().Model((*models.Job)(nil)).Where("TRUE").Exec(t.Context())
		require.NoError(t, err)
		_, object, err := ReserveUploadObject(t.Context(), db, storage, models.MediaAttachment{ID: "clip", OriginalFilename: "clip.mp4", FilePath: "clip.mp4"})
		require.NoError(t, err)
		_, err = db.NewUpdate().Model((*models.Job)(nil)).Set(cleanup).Where("TRUE").Exec(t.Context())
		require.NoError(t, err)
		return db.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) error { return object.Adopt(ctx, tx) })
	}
	require.NoError(t, adopt("status = 'pending'"))
	require.Error(t, adopt("status = 'processing', lease_generation = 1"))
	require.Error(t, adopt("status = 'pending', lease_generation = 1"), "cleanup can have deleted the file before its job was requeued")
}
