package mediastore

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/stretchr/testify/require"
)

// fakeMultipartS3 speaks the S3 REST multipart protocol for one bucket. Its
// XML documents follow the AWS S3 API reference, not the SDK's serializers.
type fakeMultipartS3 struct {
	mu        sync.Mutex
	t         *testing.T
	pageSize  int
	uploads   map[string]map[int]fakePart
	completed map[string][]fakeCompletedPart
	aborted   []string
	requests  []string
}

type fakePart struct {
	body []byte
	etag string
}

type fakeCompletedPart struct {
	PartNumber int    `xml:"PartNumber"`
	ETag       string `xml:"ETag"`
}

func newFakeMultipartS3(t *testing.T) (*fakeMultipartS3, *S3Storage) {
	fake := &fakeMultipartS3{t: t, pageSize: 2, uploads: map[string]map[int]fakePart{}, completed: map[string][]fakeCompletedPart{}}
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	client := s3.NewFromConfig(aws.Config{
		Region: "auto", Credentials: credentials.NewStaticCredentialsProvider("test", "test", ""), HTTPClient: s3HTTPClient(),
	}, func(options *s3.Options) {
		options.BaseEndpoint = aws.String(server.URL)
		options.UsePathStyle = true
	})
	return fake, newS3StorageWithClients(client, s3.NewPresignClient(client), S3Config{Bucket: "media"})
}

func (f *fakeMultipartS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	query := r.URL.Query()
	f.requests = append(f.requests, r.Method+" "+r.URL.Path+"?"+sortedQueryKeys(query))
	require.Equal(f.t, "/media/videos/clip.mp4", r.URL.Path)
	uploadID := query.Get("uploadId")
	switch {
	case r.Method == http.MethodPost && query.Has("uploads"):
		uploadID = fmt.Sprintf("upload-%d", len(f.uploads)+1)
		f.uploads[uploadID] = map[int]fakePart{}
		writeXML(w, http.StatusOK, `<?xml version="1.0" encoding="UTF-8"?>
<InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>media</Bucket><Key>videos/clip.mp4</Key><UploadId>`+uploadID+`</UploadId></InitiateMultipartUploadResult>`)
	case f.uploads[uploadID] == nil:
		writeXML(w, http.StatusNotFound, `<?xml version="1.0" encoding="UTF-8"?>
<Error><Code>NoSuchUpload</Code><Message>The specified upload does not exist.</Message><UploadId>`+uploadID+`</UploadId></Error>`)
	case r.Method == http.MethodPut:
		require.NotEmpty(f.t, query.Get("X-Amz-Signature"), "part uploads must use the presigned URL")
		partNumber, err := strconv.Atoi(query.Get("partNumber"))
		require.NoError(f.t, err)
		body, err := io.ReadAll(r.Body)
		require.NoError(f.t, err)
		require.Equal(f.t, r.ContentLength, int64(len(body)))
		etag := fmt.Sprintf(`"etag-%d-%d"`, partNumber, len(body))
		f.uploads[uploadID][partNumber] = fakePart{body: body, etag: etag}
		w.Header().Set("ETag", etag)
		w.WriteHeader(http.StatusOK)
	case r.Method == http.MethodGet:
		f.writeListParts(w, uploadID, query)
	case r.Method == http.MethodPost:
		var request struct {
			Parts []fakeCompletedPart `xml:"Part"`
		}
		require.NoError(f.t, xml.NewDecoder(r.Body).Decode(&request))
		f.completed[uploadID] = request.Parts
		delete(f.uploads, uploadID)
		writeXML(w, http.StatusOK, `<?xml version="1.0" encoding="UTF-8"?>
<CompleteMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>media</Bucket><Key>videos/clip.mp4</Key><ETag>"final-3"</ETag></CompleteMultipartUploadResult>`)
	case r.Method == http.MethodDelete:
		f.aborted = append(f.aborted, uploadID)
		delete(f.uploads, uploadID)
		w.WriteHeader(http.StatusNoContent)
	default:
		f.t.Errorf("unexpected request %s %s", r.Method, r.URL)
		w.WriteHeader(http.StatusBadRequest)
	}
}

func (f *fakeMultipartS3) writeListParts(w http.ResponseWriter, uploadID string, query map[string][]string) {
	marker, _ := strconv.Atoi(firstValue(query, "part-number-marker"))
	numbers := make([]int, 0, len(f.uploads[uploadID]))
	for number := range f.uploads[uploadID] {
		if number > marker {
			numbers = append(numbers, number)
		}
	}
	sort.Ints(numbers)
	truncated := len(numbers) > f.pageSize
	if truncated {
		numbers = numbers[:f.pageSize]
	}
	var parts strings.Builder
	next := marker
	for _, number := range numbers {
		part := f.uploads[uploadID][number]
		fmt.Fprintf(&parts, `<Part><PartNumber>%d</PartNumber><LastModified>2026-12-10T12:00:00.000Z</LastModified><ETag>%s</ETag><Size>%d</Size></Part>`, number, xmlEscape(part.etag), len(part.body))
		next = number
	}
	writeXML(w, http.StatusOK, fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<ListPartsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>media</Bucket><Key>videos/clip.mp4</Key><UploadId>%s</UploadId><PartNumberMarker>%d</PartNumberMarker><NextPartNumberMarker>%d</NextPartNumberMarker><MaxParts>%d</MaxParts><IsTruncated>%t</IsTruncated>%s</ListPartsResult>`,
		uploadID, marker, next, f.pageSize, truncated, parts.String()))
}

func firstValue(query map[string][]string, key string) string {
	if values := query[key]; len(values) > 0 {
		return values[0]
	}
	return ""
}

func sortedQueryKeys(query map[string][]string) string {
	keys := make([]string, 0, len(query))
	for key := range query {
		if !strings.HasPrefix(key, "X-Amz-") && key != "x-id" {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	return strings.Join(keys, "&")
}

func xmlEscape(value string) string {
	var escaped bytes.Buffer
	_ = xml.EscapeText(&escaped, []byte(value))
	return escaped.String()
}

func writeXML(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

func putPresignedPart(t *testing.T, storage *S3Storage, uploadID string, partNumber int32, body []byte) {
	t.Helper()
	signed, err := storage.PresignUploadPart(t.Context(), PresignUploadPartInput{
		Key: "videos/clip.mp4", UploadID: uploadID, PartNumber: partNumber, Size: int64(len(body)), ExpiresIn: time.Minute,
	})
	require.NoError(t, err)
	require.Equal(t, http.MethodPut, signed.Method)
	for name := range signed.Headers {
		// A browser cannot send any other signed header without a CORS
		// preflight allowance, so the signature must need none.
		require.Contains(t, []string{"content-length"}, strings.ToLower(name))
	}
	request, err := http.NewRequestWithContext(t.Context(), signed.Method, signed.URL, bytes.NewReader(body))
	require.NoError(t, err)
	response, err := http.DefaultClient.Do(request)
	require.NoError(t, err)
	require.NoError(t, response.Body.Close())
	require.Equal(t, http.StatusOK, response.StatusCode)
}

func TestS3MultipartUploadCompletesFromListedParts(t *testing.T) {
	fake, storage := newFakeMultipartS3(t)
	layout := MultipartLayout{Size: 10, PartSize: 4}
	uploadID, err := storage.CreateMultipartUpload(t.Context(), SealedKey{name: "videos/clip.mp4"}, "video/mp4")
	require.NoError(t, err)
	require.Equal(t, "upload-1", uploadID)

	putPresignedPart(t, storage, uploadID, 1, []byte("abcd"))
	putPresignedPart(t, storage, uploadID, 3, []byte("ij"))
	err = storage.CompleteMultipartUpload(t.Context(), "videos/clip.mp4", uploadID, layout)
	require.ErrorIs(t, err, ErrMultipartUploadIncomplete, "a missing part must not complete the object")

	putPresignedPart(t, storage, uploadID, 2, []byte("efg"))
	err = storage.CompleteMultipartUpload(t.Context(), "videos/clip.mp4", uploadID, layout)
	require.ErrorIs(t, err, ErrMultipartUploadIncomplete, "a short middle part must not complete the object")

	putPresignedPart(t, storage, uploadID, 2, []byte("efgh"))
	require.NoError(t, storage.CompleteMultipartUpload(t.Context(), "videos/clip.mp4", uploadID, layout))
	require.Equal(t, []fakeCompletedPart{
		{PartNumber: 1, ETag: `"etag-1-4"`},
		{PartNumber: 2, ETag: `"etag-2-4"`},
		{PartNumber: 3, ETag: `"etag-3-2"`},
	}, fake.completed[uploadID])

	listPages := 0
	for _, request := range fake.requests {
		if strings.HasPrefix(request, "GET ") {
			listPages++
		}
	}
	require.Equal(t, 5, listPages, "completion reads every two-part ListParts page: 1 + 2 + 2")

	err = storage.CompleteMultipartUpload(t.Context(), "videos/clip.mp4", uploadID, layout)
	require.ErrorIs(t, err, ErrMultipartUploadNotFound)
}

func TestS3MultipartUploadAbortIsIdempotent(t *testing.T) {
	fake, storage := newFakeMultipartS3(t)
	uploadID, err := storage.CreateMultipartUpload(t.Context(), SealedKey{name: "videos/clip.mp4"}, "video/mp4")
	require.NoError(t, err)
	putPresignedPart(t, storage, uploadID, 1, []byte("abcd"))

	require.NoError(t, storage.AbortMultipartUpload(t.Context(), "videos/clip.mp4", uploadID))
	require.NoError(t, storage.AbortMultipartUpload(t.Context(), "videos/clip.mp4", uploadID))
	require.Equal(t, []string{uploadID}, fake.aborted, "the second abort finds no upload and still succeeds")
}

func TestMultipartLayoutFitsStorageLimits(t *testing.T) {
	small, err := NewMultipartLayout(100 * 1024 * 1024)
	require.NoError(t, err)
	require.Equal(t, int64(16*1024*1024), small.PartSize)
	require.Equal(t, 7, small.PartCount())
	last, ok := small.PartLength(7)
	require.True(t, ok)
	require.Equal(t, int64(4*1024*1024), last)
	_, ok = small.PartLength(8)
	require.False(t, ok)

	// 200 GiB needs parts of at least 200 GiB / 10,000, rounded up to 21 MiB.
	large, err := NewMultipartLayout(200 * 1024 * 1024 * 1024)
	require.NoError(t, err)
	require.Equal(t, int64(21*1024*1024), large.PartSize)
	require.LessOrEqual(t, large.PartCount(), 10_000)
}
