package mediastore

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/stretchr/testify/require"
)

func TestS3DownloadOutlivesObjectOperationTimeout(t *testing.T) {
	for _, ranged := range []bool{false, true} {
		name := "full"
		if ranged {
			name = "range"
		}
		t.Run(name, func(t *testing.T) {
			finish := make(chan struct{})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Length", "11")
				if ranged {
					w.Header().Set("Content-Range", "bytes 2-12/13")
					w.WriteHeader(http.StatusPartialContent)
				}
				_, _ = io.WriteString(w, "hello ")
				w.(http.Flusher).Flush()
				select {
				case <-finish:
					_, _ = io.WriteString(w, "world")
				case <-r.Context().Done():
				}
			}))
			defer server.Close()
			client := s3.NewFromConfig(aws.Config{
				Region: "us-east-1", Credentials: credentials.NewStaticCredentialsProvider("test", "test", ""), HTTPClient: s3HTTPClient(),
			}, func(options *s3.Options) {
				options.BaseEndpoint = aws.String(server.URL)
				options.UsePathStyle = true
			})
			storage := newS3StorageWithClients(client, nil, S3Config{Bucket: "test", RequestTimeout: 200 * time.Millisecond})
			var reader io.ReadCloser
			var err error
			if ranged {
				reader, err = storage.OpenRange(t.Context(), "video.mp4", 2)
			} else {
				reader, err = storage.Open(t.Context(), "video.mp4")
			}
			require.NoError(t, err)
			defer reader.Close()
			// Hold a real HTTP body beyond the metadata operation's allowance.
			<-time.After(400 * time.Millisecond)
			close(finish)
			body, err := io.ReadAll(reader)
			require.NoError(t, err)
			require.Equal(t, "hello world", string(body))
		})
	}
}

func TestS3DownloadStopsWhenCallerCancels(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()
	client := s3.NewFromConfig(aws.Config{
		Region: "us-east-1", Credentials: credentials.NewStaticCredentialsProvider("test", "test", ""), HTTPClient: s3HTTPClient(),
	}, func(options *s3.Options) {
		options.BaseEndpoint = aws.String(server.URL)
		options.UsePathStyle = true
	})
	storage := newS3StorageWithClients(client, nil, S3Config{Bucket: "test"})
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	reader, err := storage.Open(ctx, "video.mp4")
	require.NoError(t, err)
	defer reader.Close()
	cancel()
	_, err = io.ReadAll(reader)
	require.ErrorIs(t, err, context.Canceled)
}

// A range request reads only the bytes it asks for instead of the whole object.
func TestS3SeekerAnswersByteRanges(t *testing.T) {
	const object = "0123456789"
	var requested []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(object)))
		if r.Method == http.MethodHead {
			return
		}
		byteRange := r.Header.Get("Range")
		requested = append(requested, byteRange)
		start := 0
		if byteRange != "" {
			start, _ = strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(byteRange, "bytes="), "-"))
			w.Header().Set("Content-Length", strconv.Itoa(len(object)-start))
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(object)-1, len(object)))
			w.WriteHeader(http.StatusPartialContent)
		}
		_, _ = io.WriteString(w, object[start:])
	}))
	defer server.Close()
	client := s3.NewFromConfig(aws.Config{
		Region: "us-east-1", Credentials: credentials.NewStaticCredentialsProvider("test", "test", ""), HTTPClient: s3HTTPClient(),
	}, func(options *s3.Options) {
		options.BaseEndpoint = aws.String(server.URL)
		options.UsePathStyle = true
	})
	storage := newS3StorageWithClients(client, nil, S3Config{Bucket: "test"})

	serve := func(byteRange string) *httptest.ResponseRecorder {
		content, err := storage.OpenSeeker(t.Context(), "video.mp4")
		require.NoError(t, err)
		defer content.Close()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/media/video", nil)
		if byteRange != "" {
			req.Header.Set("Range", byteRange)
		}
		response := httptest.NewRecorder()
		// The media handler always names the type, so ServeContent never sniffs the first bytes.
		response.Header().Set("Content-Type", "video/mp4")
		http.ServeContent(response, req, "", time.Time{}, content)
		return response
	}

	partial := serve("bytes=6-8")
	require.Equal(t, http.StatusPartialContent, partial.Code)
	require.Equal(t, "bytes 6-8/10", partial.Header().Get("Content-Range"))
	require.Equal(t, "678", partial.Body.String())
	require.Equal(t, []string{"bytes=6-"}, requested)

	full := serve("")
	require.Equal(t, http.StatusOK, full.Code)
	require.Equal(t, object, full.Body.String())
}

func TestS3SeekerTellsAMissingObjectFromAFailingStore(t *testing.T) {
	status := http.StatusNotFound
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
	}))
	defer server.Close()
	client := s3.NewFromConfig(aws.Config{
		Region: "us-east-1", Credentials: credentials.NewStaticCredentialsProvider("test", "test", ""), HTTPClient: s3HTTPClient(),
		RetryMaxAttempts: 1,
	}, func(options *s3.Options) {
		options.BaseEndpoint = aws.String(server.URL)
		options.UsePathStyle = true
	})
	storage := newS3StorageWithClients(client, nil, S3Config{Bucket: "test"})

	_, err := storage.OpenSeeker(t.Context(), "gone.mp4")
	require.ErrorIs(t, err, fs.ErrNotExist)

	status = http.StatusForbidden
	_, err = storage.OpenSeeker(t.Context(), "video.mp4")
	require.Error(t, err)
	require.NotErrorIs(t, err, fs.ErrNotExist)
}
