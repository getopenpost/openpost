package platform

import (
	"errors"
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
