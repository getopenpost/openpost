package platform

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"time"
)

// Open the source only when an upload is necessary. A status check must
// remain possible without fetching the original file from storage.
func openMediaSource(req UploadMediaRequest) (io.ReadCloser, error) {
	if req.Reader != nil {
		return io.NopCloser(req.Reader), nil
	}
	if req.OpenReaderAt == nil {
		return nil, errors.New("missing media upload reader")
	}
	reader, err := req.OpenReaderAt(0)
	if err != nil {
		return nil, &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: err}
	}
	return reader, nil
}

const (
	maxMediaFile    = 16 << 30
	maxMediaSidecar = 50 << 20
)

// A non-reopenable source needs a private file for retries and offset reads.
// Close removes it, including after a partially written or cancelled upload.
type mediaSpool struct {
	file *os.File
	size int64
}

func (s *mediaSpool) close() {
	_ = s.file.Close()
	_ = os.Remove(s.file.Name())
}

func spoolMedia(reader io.Reader, size, limit int64) (*mediaSpool, error) {
	if size > limit {
		return nil, errors.New("media exceeds upload limit")
	}
	file, err := os.CreateTemp("", "openpost-upload-*")
	if err != nil {
		return nil, err
	}
	spool := &mediaSpool{file: file}
	if size > 0 {
		limit = size
	}
	spool.size, err = io.Copy(file, io.LimitReader(reader, limit+1))
	switch {
	case err != nil:
	case size > 0 && spool.size != size:
		err = fmt.Errorf("media upload size mismatch: expected %d bytes, read %d", size, spool.size)
	case spool.size > limit:
		err = errors.New("media exceeds upload limit")
	default:
		return spool, nil
	}
	spool.close()
	return nil, err
}

func (s *mediaSpool) reader() io.Reader { return io.NewSectionReader(s.file, 0, s.size) }

func storedMedia(req UploadMediaRequest) (UploadMediaRequest, func(), error) {
	if req.OpenReaderAt != nil && req.Size > 0 {
		return req, func() {}, nil
	}
	reader, err := openMediaSource(req)
	if err != nil {
		return req, nil, err
	}
	defer reader.Close()
	spool, err := spoolMedia(reader, req.Size, maxMediaFile)
	if err != nil {
		return req, nil, &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: fmt.Errorf("reading media: %w", err)}
	}
	spool.attach(&req)
	return req, spool.close, nil
}

func (s *mediaSpool) attach(req *UploadMediaRequest) {
	req.Reader, req.Size = nil, s.size
	req.OpenReaderAt = func(offset int64) (io.ReadCloser, error) {
		if offset < 0 || offset > s.size {
			return nil, errors.New("invalid media offset")
		}
		return io.NopCloser(io.NewSectionReader(s.file, offset, s.size-offset)), nil
	}
}

// Only the multipart envelope is built in memory.
func (s *mediaSpool) multipart(field, filename string, fields map[string]string) (*mediaBody, string, error) {
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	for k, v := range fields {
		if err := writer.WriteField(k, v); err != nil {
			return nil, "", err
		}
	}
	if _, err := writer.CreateFormFile(field, filename); err != nil {
		return nil, "", err
	}
	split := buf.Len()
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	return mediaEnvelope(buf.Bytes(), mediaInsertion{split, s}), writer.FormDataContentType(), nil
}

type mediaInsertion struct {
	offset int
	source *mediaSpool
}

// The envelope contains the fields and part headers. Each offset marks
// where a fresh file reader belongs when sending or replaying the body.
func mediaEnvelope(buf []byte, files ...mediaInsertion) *mediaBody {
	size := int64(len(buf))
	for _, file := range files {
		size += file.source.size
	}
	open := func() (io.ReadCloser, error) {
		parts := make([]io.Reader, 0, 2*len(files)+1)
		previous := 0
		for _, file := range files {
			parts = append(parts, bytes.NewReader(buf[previous:file.offset]), file.source.reader())
			previous = file.offset
		}
		parts = append(parts, bytes.NewReader(buf[previous:]))
		return io.NopCloser(io.MultiReader(parts...)), nil
	}
	reader, _ := open()
	return &mediaBody{ReadCloser: reader, size: size, reopen: open}
}

func uploadCommunityImage(ctx context.Context, endpoint, field, mimeType string, reader io.Reader, headers map[string]string) ([]byte, error) {
	spool, err := spoolMedia(reader, 0, maxMediaSidecar)
	if err != nil {
		return nil, err
	}
	defer spool.close()
	if spool.size == 0 {
		return nil, errors.New("image upload requires a non-empty image")
	}
	ext := ".bin"
	if exts, err := mime.ExtensionsByType(mimeType); err == nil && len(exts) > 0 {
		ext = exts[0]
	}
	body, contentType, err := spool.multipart(field, "upload"+ext, nil)
	if err != nil {
		return nil, err
	}
	headers[headerContentType] = contentType
	return DoRequest(ctx, http.MethodPost, endpoint, body, headers)
}

// mediaBody sends a stored file as a request body while reading it. The
// request declares its size and can start over on a fresh connection.
type mediaBody struct {
	io.ReadCloser
	size   int64
	reopen func() (io.ReadCloser, error)
}

func newMediaBody(req UploadMediaRequest) (*mediaBody, error) {
	open := func() (io.ReadCloser, error) { return req.OpenReaderAt(0) }
	reader, err := open()
	if err != nil {
		return nil, &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: fmt.Errorf("reading media: %w", err)}
	}
	return &mediaBody{ReadCloser: reader, size: req.Size, reopen: open}, nil
}

// A provider-supplied range sets the request length, never an allocation.
func newMediaPart(req UploadMediaRequest, first, length int64) (*mediaBody, error) {
	open := func() (io.ReadCloser, error) {
		r, err := req.OpenReaderAt(first)
		if err != nil {
			return nil, err
		}
		return struct {
			io.Reader
			io.Closer
		}{io.LimitReader(r, length), r}, nil
	}
	reader, err := open()
	if err != nil {
		return nil, &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: err}
	}
	return &mediaBody{ReadCloser: reader, size: length, reopen: open}, nil
}

func checkpointProcessingMedia(checkpoint MediaUploadCheckpoint, id string, size int64) error {
	return checkpoint(ResumableMediaUploadState{
		ProviderMediaID: id, TotalBytes: size, UploadedBytes: size,
		LastCheckedAt: time.Now().UTC(), Status: MediaUploadUploaded, RetryClassification: MediaRetryReconcile,
	})
}

// A failed status request may have left a failure on the delivery. Record the
// current provider state before scheduling another check of the same upload.
func checkpointMediaPoll(state ResumableMediaUploadState, checkpoint MediaUploadCheckpoint, err error) error {
	if state.ProviderMediaID != "" && checkpoint != nil && errors.Is(err, ErrMediaProcessingPending) {
		if saveErr := checkpointProcessingMedia(checkpoint, state.ProviderMediaID, state.TotalBytes); saveErr != nil {
			return saveErr
		}
	}
	return err
}

// A rejection before the provider issues an upload receipt does not invalidate
// the source. Keep HTTP status and Retry-After visible to delivery policy.
func unacceptedMediaError(err error) error {
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return err
	}
	code := providerErr.StatusCode
	if code == http.StatusUnauthorized || code == http.StatusForbidden ||
		code == http.StatusTooManyRequests || code >= http.StatusInternalServerError {
		return &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: err}
	}
	return err
}
