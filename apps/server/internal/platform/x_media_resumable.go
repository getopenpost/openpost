package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/bounded"
)

func (x *XAdapter) UploadMediaResumable(ctx context.Context, token, _ string, req UploadMediaRequest, state ResumableMediaUploadState, checkpoint MediaUploadCheckpoint) (mediaID string, uploadErr error) {
	defer func() { uploadErr = classifyXMediaUploadError(uploadErr, state) }()
	if checkpoint == nil {
		return "", fmt.Errorf("x media checkpoint is required")
	}
	if req.Size <= 0 || (req.Reader == nil && req.OpenReaderAt == nil) {
		return "", fmt.Errorf("x media requires a reader and known size")
	}
	if err := validateXMediaCheckpoint(state, req.Size); err != nil {
		return "", err
	}
	if state.Status == MediaUploadReady && state.ProviderMediaID != "" {
		return state.ProviderMediaID, nil
	}
	if err := checkXUploadWrite(ctx, req, state); err != nil {
		return "", err
	}
	category := xMediaCategory(req.MimeType)
	source, err := openXMediaSource(req, state)
	if err != nil {
		return "", err
	}
	defer source.Close()
	req.Reader = source
	if state.ProviderMediaID == "" && category == "tweet_image" && req.Size <= xMediaUploadChunkSize {
		var err error
		state, err = x.uploadSimpleMediaRequest(ctx, token, req)
		if err != nil {
			return "", err
		}
		if err := checkpoint(state); err != nil {
			return "", err
		}
		return state.ProviderMediaID, nil
	}
	return x.uploadMediaChunkedResumable(ctx, token, req.MimeType, category, source, req.Size, state, func(next ResumableMediaUploadState) error { state = next; return checkpoint(next) })
}

func checkXUploadWrite(ctx context.Context, req UploadMediaRequest, state ResumableMediaUploadState) error {
	// These durable states only inspect an already accepted upload.
	switch state.OpaqueState {
	case "finalizing", "processing", "append_started":
		return nil
	default:
		return checkUploadWrite(ctx, req)
	}
}

func classifyXMediaUploadError(err error, state ResumableMediaUploadState) error {
	if err == nil || state.ProviderMediaID != "" {
		return err
	}
	var mediaErr *MediaUploadError
	if errors.As(err, &mediaErr) {
		return err
	}
	var providerErr *HTTPError
	if errors.As(err, &providerErr) && (providerErr.StatusCode == 402 || providerErr.StatusCode == 429 || providerErr.StatusCode >= 500) {
		return &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: err}
	}
	return err
}

func validateXMediaCheckpoint(state ResumableMediaUploadState, size int64) error {
	if state.ProviderMediaID == "" {
		return nil
	}
	if !state.SessionExpiresAt.IsZero() && !time.Now().UTC().Before(state.SessionExpiresAt) {
		return &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: fmt.Errorf("x media upload expired")}
	}
	if state.Status == MediaUploadReady {
		return nil
	}
	if state.TotalBytes != size || state.UploadedBytes < 0 || state.UploadedBytes > size {
		return &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: fmt.Errorf("x media checkpoint does not match its source")}
	}
	switch state.OpaqueState {
	case "appending", "append_started", "finalizing", "processing":
		return nil
	default:
		return &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: fmt.Errorf("unsupported X media checkpoint")}
	}
}

func xMediaCategory(mimeType string) string {
	if isVideoMime(mimeType) {
		return "tweet_video"
	}
	if strings.EqualFold(strings.TrimSpace(mimeType), "image/gif") {
		return "tweet_gif"
	}
	return "tweet_image"
}
func openXMediaSource(req UploadMediaRequest, state ResumableMediaUploadState) (io.ReadCloser, error) {
	var offset int64
	if state.ProviderMediaID != "" && state.OpaqueState == "appending" {
		offset = state.UploadedBytes
	}
	if offset == 0 && req.Reader != nil {
		return io.NopCloser(req.Reader), nil
	}
	if req.OpenReaderAt == nil {
		return nil, fmt.Errorf("x upload resume requires a reader at its byte offset")
	}
	return req.OpenReaderAt(offset)
}
func (x *XAdapter) uploadSimpleMediaRequest(ctx context.Context, token string, req UploadMediaRequest) (ResumableMediaUploadState, error) {
	data, err := bounded.Prefix(req.Reader, req.Size+1)
	if err != nil {
		return ResumableMediaUploadState{}, err
	}
	if int64(len(data)) != req.Size {
		return ResumableMediaUploadState{}, fmt.Errorf("x image size changed before upload")
	}
	return x.uploadMediaSimpleResult(ctx, token, data, "tweet_image")
}

func (x *XAdapter) resumeMediaProcessing(ctx context.Context, token string, state ResumableMediaUploadState) (string, error) {
	info, err := x.mediaProcessingStatus(ctx, token, state.ProviderMediaID)
	if err != nil {
		return "", err
	}
	if info == nil || (state.OpaqueState == "append_started" && info.State != "succeeded") {
		return "", &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: fmt.Errorf("x media operation remains unresolved")}
	}
	if err := x.waitForMediaProcessing(ctx, token, state.ProviderMediaID, info, state.SessionExpiresAt); err != nil {
		return "", err
	}
	return state.ProviderMediaID, nil
}

func (x *XAdapter) mediaProcessingStatus(ctx context.Context, token, mediaID string) (*xMediaProcessingInfo, error) {
	if isXBearerToken(token) {
		return x.mediaProcessingStatusV2(ctx, token, mediaID)
	}
	endpoint := x.uploadURL("/1.1/media/upload.json") + "?command=STATUS&media_id=" + url.QueryEscape(mediaID)
	body, err := x.doSignedRequest(ctx, token, http.MethodGet, endpoint, nil, nil)
	if err != nil {
		return nil, fmt.Errorf("x media status: %w", err)
	}
	var response struct {
		ProcessingInfo *xMediaProcessingInfo `json:"processing_info"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, err
	}
	return response.ProcessingInfo, nil
}

var _ ResumableMetadataMediaUploader = (*XAdapter)(nil)

func (x *XAdapter) initChunkedMedia(ctx context.Context, accessToken, mimeType, mediaCategory string, totalBytes int64, checkpoint MediaUploadCheckpoint) (ResumableMediaUploadState, error) {
	if isXBearerToken(accessToken) {
		return x.initChunkedMediaV2(ctx, accessToken, mimeType, mediaCategory, totalBytes, checkpoint)
	}
	initValues := url.Values{}
	initValues.Set("command", "INIT")
	initValues.Set("total_bytes", strconv.FormatInt(totalBytes, 10))
	initValues.Set("media_type", mimeType)
	initValues.Set("media_category", mediaCategory)

	respBody, err := x.doSignedRequest(ctx, accessToken, "POST", x.uploadURL("/1.1/media/upload.json"), strings.NewReader(initValues.Encode()), map[string]string{
		headerContentType: contentTypeForm,
	})
	if err != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("x INIT failed: %w", err)
	}

	var initResp struct {
		MediaIDString    string                `json:"media_id_string"`
		ExpiresAfterSecs int                   `json:"expires_after_secs"`
		ProcessingInfo   *xMediaProcessingInfo `json:"processing_info"`
	}
	if unmarshalErr := json.Unmarshal(respBody, &initResp); unmarshalErr != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("decoding X INIT: %w", unmarshalErr)
	}
	if initResp.MediaIDString == "" {
		return ResumableMediaUploadState{}, fmt.Errorf("missing media_id_string in X INIT")
	}
	return checkpointInitializedXMedia(initResp.MediaIDString, totalBytes, initResp.ExpiresAfterSecs, checkpoint)
}

func checkpointInitializedXMedia(mediaID string, totalBytes int64, expiresAfterSecs int, checkpoint MediaUploadCheckpoint) (ResumableMediaUploadState, error) {
	state := ResumableMediaUploadState{
		ProviderMediaID:     mediaID,
		TotalBytes:          totalBytes,
		Status:              MediaUploadUploading,
		RetryClassification: MediaRetrySafeResume,
		OpaqueState:         "appending",
	}
	if expiresAfterSecs > 0 {
		state.SessionExpiresAt = time.Now().UTC().Add(time.Duration(expiresAfterSecs) * time.Second)
	}
	if err := checkpoint(state); err != nil {
		return ResumableMediaUploadState{}, err
	}
	return state, nil
}

func (x *XAdapter) appendMediaChunks(ctx context.Context, accessToken string, reader io.Reader, state ResumableMediaUploadState, checkpoint MediaUploadCheckpoint) (ResumableMediaUploadState, error) {
	segmentIndex := int(state.UploadedBytes / xMediaUploadChunkSize)
	remaining := state.TotalBytes - state.UploadedBytes
	chunk := make([]byte, xMediaUploadChunkSize)
	for remaining > 0 {
		chunkBytes := int64(len(chunk))
		if remaining < chunkBytes {
			chunkBytes = remaining
		}
		n, readErr := io.ReadFull(reader, chunk[:chunkBytes])
		if readErr != nil {
			return state, fmt.Errorf("reading X media segment %d: %w", segmentIndex, readErr)
		}

		state.OpaqueState = "append_started"
		state.RetryClassification = MediaRetryReconcile
		if err := checkpoint(state); err != nil {
			return state, err
		}
		if err := x.appendMediaSegment(ctx, accessToken, state.ProviderMediaID, segmentIndex, chunk[:n]); err != nil {
			return state, fmt.Errorf("x APPEND segment %d: %w", segmentIndex, err)
		}
		segmentIndex++
		remaining -= int64(n)
		state.UploadedBytes += int64(n)
		state.OpaqueState = "appending"
		state.RetryClassification = MediaRetrySafeResume
		if err := checkpoint(state); err != nil {
			return state, err
		}
	}

	return state, nil
}

func (x *XAdapter) appendMediaSegment(ctx context.Context, accessToken, mediaID string, segmentIndex int, segment []byte) error {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	endpoint := x.uploadURL("/1.1/media/upload.json")
	if isXBearerToken(accessToken) {
		endpoint = x.oauth2URL("/2/media/upload/" + url.PathEscape(mediaID) + "/append")
	} else {
		_ = writer.WriteField("command", "APPEND")
		_ = writer.WriteField("media_id", mediaID)
	}
	_ = writer.WriteField("segment_index", strconv.Itoa(segmentIndex))
	part, err := writer.CreateFormFile("media", "chunk.bin")
	if err != nil {
		return fmt.Errorf("create form file: %w", err)
	}
	if _, err := part.Write(segment); err != nil {
		return fmt.Errorf("write segment: %w", err)
	}
	if err := writer.Close(); err != nil {
		return fmt.Errorf("close writer: %w", err)
	}
	_, err = x.doSignedRequest(ctx, accessToken, http.MethodPost, endpoint, &body, map[string]string{
		headerContentType: writer.FormDataContentType(),
	})
	return err
}
