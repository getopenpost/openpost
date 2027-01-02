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

func TestMediaAssetLoaderExplainsUnavailableFiles(t *testing.T) {
	db := newBuilderApplicationTestDB(t)
	loader := NewMediaAssetLoader(db, mediastore.NewLocalStorage(t.TempDir(), "/media"))
	for _, tc := range []struct{ id, status, mime, reason string }{
		{"pending", "processing", "image/jpeg", "processing"},
		{"unreadable", "ready", "image/jpeg", "read"},
		{"unsupported", "ready", "audio/webm", "format"},
		{"failed", "failed", "image/jpeg", "processing failed"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			_, err := db.NewInsert().Model(&models.MediaAttachment{ID: tc.id, WorkspaceID: "workspace-1", OriginalFilename: "/private/my-photo.jpg", MimeType: tc.mime, ProcessingStatus: tc.status, FileHash: tc.id, FilePath: "missing", Size: 5}).Exec(t.Context())
			require.NoError(t, err)
			_, err = loader.Load(t.Context(), "workspace-1", []BuildAsset{{MediaID: tc.id}})
			require.Error(t, err)
			message := sourceFailureMessage(err)
			require.Contains(t, message, "my-photo.jpg")
			require.Contains(t, message, tc.reason)
			require.NotContains(t, message, "/private")
		})
	}
	_, err := loader.Load(t.Context(), "another-workspace", []BuildAsset{{MediaID: "pending"}})
	require.Error(t, err)
	require.NotContains(t, sourceFailureMessage(err), "my-photo.jpg")
}
