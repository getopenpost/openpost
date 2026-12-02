package publicationbuilder

import (
	"bytes"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestMediaAssetLoaderReadsLocallyStoredUploads(t *testing.T) {
	db := testdb.New(t)
	for _, model := range []any{
		&models.Organization{ID: "org", Name: "Org"},
		&models.Workspace{ID: "ws", OrganizationID: "org", Name: "Workspace"},
	} {
		_, err := db.NewInsert().Model(model).Exec(t.Context())
		require.NoError(t, err)
	}
	storage := mediastore.NewLocalStorage(t.TempDir(), "/media")
	content := []byte("jpeg bytes")
	// Uploads store the path Save returns, which is absolute for local storage.
	stored, err := storage.Save(t.Context(), "photo.jpg", bytes.NewReader(content))
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.MediaAttachment{
		ID: "photo", WorkspaceID: "ws", FilePath: stored, OriginalFilename: "photo.jpg",
		MimeType: "image/jpeg", Size: int64(len(content)), AssetKind: "library", ProcessingStatus: "ready",
	}).Exec(t.Context())
	require.NoError(t, err)

	loaded, err := NewMediaAssetLoader(db, storage).Load(t.Context(), "ws", []BuildAsset{{MediaID: "photo", Role: "source"}})

	require.NoError(t, err)
	require.Len(t, loaded.Parts, 1)
	require.NotNil(t, loaded.Parts[0].Image)
	require.Equal(t, content, loaded.Parts[0].Image.Data)
}
