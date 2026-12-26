package platform

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/http"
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

// storedMedia returns a request whose file has a known size and can be opened at
// any offset, so an upload never needs the whole file in memory. Only content
// that is not a stored file, such as a converted GIF, is read first.
func storedMedia(req UploadMediaRequest) (UploadMediaRequest, error) {
	if req.OpenReaderAt != nil && req.Size > 0 {
		return req, nil
	}
	reader, err := openMediaSource(req)
	if err != nil {
		return req, err
	}
	defer reader.Close()
	data, err := io.ReadAll(reader)
	if err != nil {
		return req, &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: fmt.Errorf("reading media: %w", err)}
	}
	req.Reader, req.Size = nil, int64(len(data))
	req.OpenReaderAt = func(offset int64) (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(data[offset:])), nil
	}
	return req, nil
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

// mediaParts reads the parts of a stored file one at a time. Parts that follow
// each other share one reader.
type mediaParts struct {
	req    UploadMediaRequest
	reader io.ReadCloser
	offset int64
}

func (p *mediaParts) read(first, length int64) ([]byte, error) {
	if p.reader == nil || p.offset != first {
		p.close()
		reader, err := p.req.OpenReaderAt(first)
		if err != nil {
			return nil, &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: fmt.Errorf("reading media: %w", err)}
		}
		p.reader, p.offset = reader, first
	}
	part := make([]byte, length)
	if _, err := io.ReadFull(p.reader, part); err != nil {
		return nil, &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: fmt.Errorf("reading media: %w", err)}
	}
	p.offset += length
	return part, nil
}

func (p *mediaParts) close() {
	if p.reader != nil {
		_ = p.reader.Close()
	}
	p.reader = nil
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
