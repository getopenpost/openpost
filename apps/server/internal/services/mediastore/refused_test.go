package mediastore

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"
)

// bucketServer keeps objects in memory until it is told to refuse.
type bucketServer struct {
	mu      sync.Mutex
	objects map[string][]byte
	status  int
	code    string
}

func (b *bucketServer) refuse(status int, code string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.status, b.code = status, code
}

func (b *bucketServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.status != 0 {
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(b.status)
		if r.Method != http.MethodHead {
			fmt.Fprintf(w, `<Error><Code>%s</Code><Message>no</Message></Error>`, b.code)
		}
		return
	}
	switch source := r.Header.Get("X-Amz-Copy-Source"); {
	case source != "":
		b.objects[r.URL.Path] = b.objects["/"+strings.TrimPrefix(source, "/")]
		_, _ = io.WriteString(w, `<CopyObjectResult><ETag>"a"</ETag></CopyObjectResult>`)
	case r.Method == http.MethodPut:
		b.objects[r.URL.Path], _ = io.ReadAll(r.Body)
	case r.Method == http.MethodDelete:
		delete(b.objects, r.URL.Path)
		w.WriteHeader(http.StatusNoContent)
	default:
		_, _ = w.Write(b.objects[r.URL.Path])
	}
}

func TestABucketThatRefusesTheServerIsTold(t *testing.T) {
	var told atomic.Int32
	bucket := &bucketServer{objects: map[string][]byte{}}
	server := httptest.NewServer(bucket)
	defer server.Close()
	storage, err := New(t.Context(), Config{Driver: "s3", Refused: func() { told.Add(1) }, S3: S3Config{
		Endpoint: server.URL, ForcePathStyle: true, Bucket: "media", Region: "auto", AccessKeyID: "test", SecretAccessKey: "test",
	}})
	require.NoError(t, err)
	require.Zero(t, told.Load())

	read := func() error {
		file, err := storage.Open(t.Context(), "photo.jpg")
		if err == nil {
			_ = file.Close()
		}
		return err
	}
	write := func() error {
		_, err := storage.Save(t.Context(), "photo.jpg", strings.NewReader("photo"))
		return err
	}
	for _, tc := range []struct {
		name   string
		status int
		code   string
		ask    func() error
		told   bool
	}{
		{"revoked key", 403, "InvalidAccessKeyId", read, true},
		{"bucket is gone", 404, "NoSuchBucket", read, true},
		{"may not write", 403, "AccessDenied", write, true},
		{"missing file without list permission", 403, "AccessDenied", read, false},
		{"missing file", 404, "NoSuchKey", read, false},
		{"rejected upload", 400, "InvalidDigest", write, false},
	} {
		told.Store(0)
		bucket.refuse(tc.status, tc.code)
		require.Error(t, tc.ask(), tc.name)
		require.Equal(t, tc.told, told.Load() > 0, tc.name)
	}
	told.Store(0)
	server.Close()
	require.Error(t, read())
	require.Equal(t, int32(1), told.Load(), "told once after the client's own retries")
}

func TestALocalFolderThatCannotBeReadIsTold(t *testing.T) {
	folder := t.TempDir()
	told := 0
	storage, err := New(t.Context(), Config{Driver: "local", LocalPath: folder, Refused: func() { told++ }})
	require.NoError(t, err)
	_, err = storage.Open(t.Context(), "gone.jpg")
	require.ErrorIs(t, err, os.ErrNotExist)
	require.Zero(t, told)
	require.NoError(t, os.Symlink("loop.jpg", filepath.Join(folder, "loop.jpg")))
	_, err = storage.Open(t.Context(), "loop.jpg")
	require.Error(t, err)
	require.Equal(t, 1, told)
}
