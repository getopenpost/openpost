package mediastore

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"io/fs"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

// sealedTestMedia stores a file under a row that recorded "0123456789".
func sealedTestMedia(t *testing.T, storage BlobStorage, stored string) models.MediaAttachment {
	t.Helper()
	const recorded = "0123456789"
	path, err := storage.Save(t.Context(), NewSealedKey("clip.mp4").String(), bytes.NewBufferString(stored))
	require.NoError(t, err)
	digest := sha256.Sum256([]byte(recorded))
	return models.MediaAttachment{ID: "clip", FilePath: path, Size: int64(len(recorded)), FileHash: hex.EncodeToString(digest[:])}
}

// openCounter counts the reads that start at the beginning of a file.
type openCounter struct {
	*LocalStorage
	opened int
}

func (c *openCounter) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	c.opened++
	return c.LocalStorage.Open(ctx, key)
}

func TestEveryReadFromTheStartIsChecked(t *testing.T) {
	t.Parallel()
	for name, stored := range map[string]string{"unchanged": "0123456789", "replaced": "012345678X", "early change": "X123456789", "shorter": "01234", "longer": "0123456789X"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			storage := NewLocalStorage(t.TempDir(), "/media")
			media := sealedTestMedia(t, storage, stored)
			for range 2 {
				reader, err := OpenMediaAt(t.Context(), storage, media, 0)
				require.NoError(t, err)
				got, err := io.ReadAll(reader)
				require.NoError(t, reader.Close())
				if name == "unchanged" {
					require.NoError(t, err)
					require.Equal(t, stored, string(got))
					continue
				}
				require.ErrorIs(t, err, ErrObjectChanged)
				require.Less(t, len(got), 10, "the file is never handed over whole")
			}
		})
	}
}

func TestAReadFromFurtherOnDoesNotReadTheStart(t *testing.T) {
	t.Parallel()
	storage := &openCounter{LocalStorage: NewLocalStorage(t.TempDir(), "/media")}
	media := sealedTestMedia(t, storage, "0123456789")
	reader, err := OpenMediaAt(t.Context(), storage, media, 4)
	require.NoError(t, err)
	defer reader.Close()
	rest, err := io.ReadAll(reader)
	require.NoError(t, err)
	require.Equal(t, "456789", string(rest))
	require.Zero(t, storage.opened)
}

func TestASealedFileNeedsItsRecordedHashAndSize(t *testing.T) {
	t.Parallel()
	storage := NewLocalStorage(t.TempDir(), "/media")
	media := sealedTestMedia(t, storage, "0123456789")
	// What a query leaves when it does not select one of the columns.
	withoutHash, withoutSize := media, media
	withoutHash.FileHash, withoutSize.Size = "", 0
	for _, partial := range []models.MediaAttachment{withoutHash, withoutSize} {
		for _, offset := range []int64{0, 4} {
			_, err := OpenMediaAt(t.Context(), storage, partial, offset)
			require.ErrorIs(t, err, ErrIncompleteRow)
			require.NotErrorIs(t, err, ErrObjectChanged)
		}
		require.ErrorIs(t, CheckMedia(t.Context(), storage, partial), ErrIncompleteRow)
	}
}

func TestUnfinishedUploadsHaveNoReadableFile(t *testing.T) {
	t.Parallel()
	storage := NewLocalStorage(t.TempDir(), "/media")
	media := sealedTestMedia(t, storage, "0123456789")
	media.FileHash = "pending:clip"
	_, err := OpenMedia(t.Context(), storage, media)
	require.ErrorIs(t, err, fs.ErrNotExist)
	require.ErrorIs(t, CheckMedia(t.Context(), storage, media), fs.ErrNotExist)
}
