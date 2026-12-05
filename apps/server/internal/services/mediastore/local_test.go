package mediastore

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestLocalStorageNestedObjectLifecycle(t *testing.T) {
	ctx := context.Background()
	dir := filepath.Join(t.TempDir(), "media")
	storage := NewLocalStorage(dir, "/media")
	const key = "workspace/video.bin"

	path, err := storage.Save(ctx, key, strings.NewReader("original"))
	require.NoError(t, err)
	require.Equal(t, filepath.Join(dir, "workspace", "video.bin"), path)

	readErr := errors.New("upload interrupted")
	_, err = storage.Save(ctx, key, io.MultiReader(strings.NewReader("partial"), failingReader{readErr}))
	require.ErrorIs(t, err, readErr)
	files, err := os.ReadDir(filepath.Dir(path))
	require.NoError(t, err)
	require.Len(t, files, 1)

	stream, err := storage.OpenRange(ctx, key, 3)
	require.NoError(t, err)
	content, err := io.ReadAll(stream)
	require.NoError(t, err)
	require.NoError(t, stream.Close())
	require.Equal(t, "ginal", string(content))

	require.NoError(t, storage.Delete(ctx, key))
	require.NoError(t, storage.Delete(ctx, key))
	_, err = storage.Open(ctx, key)
	require.ErrorIs(t, err, os.ErrNotExist)
}

type failingReader struct{ err error }

func (r failingReader) Read([]byte) (int, error) { return 0, r.err }
