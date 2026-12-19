package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
)

var ErrFacebookVideoProcessing = errors.New("video is still processing on Facebook")

// SetVideoThumbnail updates an existing Page video, never its associated feed post.
// https://developers.facebook.com/docs/graph-api/reference/video/thumbnails
func (f *FacebookAdapter) SetVideoThumbnail(ctx context.Context, token, videoID, mime string, source io.Reader) error {
	filename := "cover.jpg"
	switch mime {
	case "image/png":
		filename = "cover.png"
	case "image/jpeg":
	default:
		return errors.New("use a JPEG or PNG image for the Facebook cover")
	}
	endpoint := f.graphURL(url.PathEscape(videoID))
	headers := map[string]string{headerAuthorization: bearerPrefix + token}
	statusBody, err := doMetaRequest(ctx, http.MethodGet, endpoint+"?fields=status", nil, headers)
	if err != nil {
		return normalizeMetaPublishError(err)
	}
	var response struct {
		Status facebookVideoStatus `json:"status"`
	}
	if err := json.Unmarshal(statusBody, &response); err != nil {
		return fmt.Errorf("decoding Facebook video status: %w", err)
	}
	status := response.Status
	if status.failed() {
		return errors.New("video processing failed on Facebook")
	}
	if !status.PublishingPhase.complete() && !status.ProcessingPhase.complete() &&
		status.VideoStatus != "ready" && status.VideoStatus != "published" && status.VideoStatus != "publish_complete" {
		return ErrFacebookVideoProcessing
	}
	// Bound the bytes copied into the multipart buffer even for stale blob metadata.
	image := http.MaxBytesReader(nil, io.NopCloser(source), 10<<20)
	body, err := DoMultipart(ctx, endpoint+"/thumbnails", "source", image, filename, map[string]string{"is_preferred": "true"}, headers)
	if err != nil {
		return normalizeMetaPublishError(err)
	}
	var result struct {
		Success bool `json:"success"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return fmt.Errorf("decoding Facebook thumbnail response: %w", err)
	}
	if !result.Success {
		return errors.New("cover image not accepted by Facebook")
	}
	return nil
}
