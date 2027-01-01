package mediastore

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"io/fs"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func sealedTestMedia(t *testing.T, storage BlobStorage, recorded, stored string) models.MediaAttachment {
	t.Helper()
	path, err := storage.Save(t.Context(), NewSealedKey("clip.mp4").String(), bytes.NewBufferString(stored))
	require.NoError(t, err)
	digest := sha256.Sum256([]byte(recorded))
	return models.MediaAttachment{ID: "clip", FilePath: path, Size: int64(len(recorded)), FileHash: hex.EncodeToString(digest[:])}
}

func TestMediaSourceReadsThePiecesOfAnUnchangedFile(t *testing.T) {
	t.Parallel()
	storage := NewLocalStorage(t.TempDir(), "/media")
	source := NewMediaSource(storage, sealedTestMedia(t, storage, "0123456789", "0123456789"))
	// A provider upload that resumes at byte 4, repeats a piece, then ends.
	for _, piece := range []struct {
		offset int64
		want   string
	}{{4, "456"}, {4, "456"}, {7, "789"}} {
		reader, err := source.OpenAt(t.Context(), piece.offset)
		require.NoError(t, err)
		got := make([]byte, len(piece.want))
		_, err = io.ReadFull(reader, got)
		require.NoError(t, err)
		require.NoError(t, reader.Close())
		require.Equal(t, piece.want, string(got))
	}
	reader, err := source.OpenAt(t.Context(), 0)
	require.NoError(t, err)
	defer reader.Close()
	whole, err := io.ReadAll(reader)
	require.NoError(t, err)
	require.Equal(t, "0123456789", string(whole))
}

func TestMediaSourceWithholdsAChangedFile(t *testing.T) {
	t.Parallel()
	for name, stored := range map[string]string{"replaced": "012345678X", "early change": "X123456789", "shorter": "01234", "longer": "0123456789X"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			storage := NewLocalStorage(t.TempDir(), "/media")
			media := sealedTestMedia(t, storage, "0123456789", stored)
			reader, err := OpenMedia(t.Context(), storage, media)
			require.NoError(t, err)
			defer reader.Close()
			got, err := io.ReadAll(reader)
			require.ErrorIs(t, err, ErrObjectChanged)
			require.Less(t, len(got), 10, "the file is never handed over whole")

			if name == "longer" {
				return // reading exactly the recorded size never reaches the added byte
			}
			require.ErrorIs(t, readPieces(t, NewMediaSource(storage, media), 5, media.Size), ErrObjectChanged,
				"consecutive pieces are compared as one file")
		})
	}
}

func TestUnfinishedUploadsHaveNoReadableFile(t *testing.T) {
	t.Parallel()
	storage := NewLocalStorage(t.TempDir(), "/media")
	media := sealedTestMedia(t, storage, "0123456789", "0123456789")
	media.FileHash = "pending:clip"
	_, err := OpenMedia(t.Context(), storage, media)
	require.ErrorIs(t, err, fs.ErrNotExist)
	require.ErrorIs(t, CheckMedia(t.Context(), storage, media), fs.ErrNotExist)
}

// readPieces opens every piece anew, the way resumable provider uploads do.
func readPieces(t *testing.T, source *MediaSource, length, size int64) error {
	t.Helper()
	for offset := int64(0); offset < size; offset += length {
		piece, err := source.OpenAt(t.Context(), offset)
		if err != nil {
			return err
		}
		_, err = io.ReadFull(piece, make([]byte, length))
		require.NoError(t, piece.Close())
		if err != nil {
			return err
		}
	}
	return nil
}
