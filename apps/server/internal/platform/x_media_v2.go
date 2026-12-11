package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/url"
	"time"
)

// X API v2 media endpoints, used with OAuth 2.0 user tokens. OAuth 1.0a
// credentials keep the v1.1 upload host. Responses wrap the payload in data.

type xMediaV2Response struct {
	Data struct {
		ID               string                `json:"id"`
		ExpiresAfterSecs int                   `json:"expires_after_secs"`
		ProcessingInfo   *xMediaProcessingInfo `json:"processing_info"`
	} `json:"data"`
}

func decodeXMediaV2(body []byte, operation string) (xMediaV2Response, error) {
	var response xMediaV2Response
	if err := json.Unmarshal(body, &response); err != nil {
		return response, fmt.Errorf("decoding X %s: %w", operation, err)
	}
	return response, nil
}

func (x *XAdapter) uploadMediaSimpleV2(ctx context.Context, accessToken string, data []byte, mediaCategory string) (ResumableMediaUploadState, error) {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if err := writer.WriteField("media_category", mediaCategory); err != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("writing media_category: %w", err)
	}
	part, err := writer.CreateFormFile("media", "upload.bin")
	if err != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("creating media form file: %w", err)
	}
	if _, err := part.Write(data); err != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("writing media content: %w", err)
	}
	if err := writer.Close(); err != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("closing multipart writer: %w", err)
	}
	respBody, err := x.doBearerRequest(ctx, accessToken, http.MethodPost, x.oauth2URL("/2/media/upload"), &body, map[string]string{
		headerContentType: writer.FormDataContentType(),
	}, nil)
	if err != nil {
		return ResumableMediaUploadState{}, err
	}
	response, err := decodeXMediaV2(respBody, "media upload")
	if err != nil {
		return ResumableMediaUploadState{}, err
	}
	if response.Data.ID == "" {
		return ResumableMediaUploadState{}, fmt.Errorf("missing data.id in X media response")
	}
	size := int64(len(data))
	state := ResumableMediaUploadState{ProviderMediaID: response.Data.ID, TotalBytes: size, UploadedBytes: size, Status: MediaUploadReady, RetryClassification: MediaRetryNone}
	if response.Data.ExpiresAfterSecs > 0 {
		state.SessionExpiresAt = time.Now().UTC().Add(time.Duration(response.Data.ExpiresAfterSecs) * time.Second)
	}
	return state, nil
}

func (x *XAdapter) initChunkedMediaV2(ctx context.Context, accessToken, mimeType, mediaCategory string, totalBytes int64, checkpoint MediaUploadCheckpoint) (ResumableMediaUploadState, error) {
	payload, err := json.Marshal(map[string]interface{}{
		"media_type":     mimeType,
		"total_bytes":    totalBytes,
		"media_category": mediaCategory,
	})
	if err != nil {
		return ResumableMediaUploadState{}, err
	}
	respBody, err := x.doBearerRequest(ctx, accessToken, http.MethodPost, x.oauth2URL("/2/media/upload/initialize"), bytes.NewReader(payload), map[string]string{
		headerContentType: contentTypeJSON,
	}, nil)
	if err != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("x INIT failed: %w", err)
	}
	response, err := decodeXMediaV2(respBody, "INIT")
	if err != nil {
		return ResumableMediaUploadState{}, err
	}
	if response.Data.ID == "" {
		return ResumableMediaUploadState{}, fmt.Errorf("missing data.id in X INIT")
	}
	return checkpointInitializedXMedia(response.Data.ID, totalBytes, response.Data.ExpiresAfterSecs, checkpoint)
}

func (x *XAdapter) finalizeMediaV2(ctx context.Context, accessToken, mediaID string) (*xMediaProcessingInfo, error) {
	respBody, err := x.doBearerRequest(ctx, accessToken, http.MethodPost, x.oauth2URL("/2/media/upload/"+url.PathEscape(mediaID)+"/finalize"), nil, nil, nil)
	if err != nil {
		return nil, fmt.Errorf("x FINALIZE: %w", err)
	}
	response, err := decodeXMediaV2(respBody, "FINALIZE")
	if err != nil {
		return nil, err
	}
	return response.Data.ProcessingInfo, nil
}

func (x *XAdapter) mediaProcessingStatusV2(ctx context.Context, accessToken, mediaID string) (*xMediaProcessingInfo, error) {
	query := url.Values{"command": {"STATUS"}, "media_id": {mediaID}}
	respBody, err := x.doBearerRequest(ctx, accessToken, http.MethodGet, x.oauth2URL("/2/media/upload")+"?"+query.Encode(), nil, nil, nil)
	if err != nil {
		return nil, fmt.Errorf("x media status: %w", err)
	}
	response, err := decodeXMediaV2(respBody, "STATUS")
	if err != nil {
		return nil, err
	}
	return response.Data.ProcessingInfo, nil
}

// setMediaAltTextV2 follows the CreateMediaMetadataRequest schema:
// {"id": "<media id>", "metadata": {"alt_text": {"text": "..."}}}.
func (x *XAdapter) setMediaAltTextV2(ctx context.Context, accessToken, mediaID, altText string) error {
	payload, err := json.Marshal(map[string]interface{}{
		"id": mediaID,
		"metadata": map[string]interface{}{
			"alt_text": map[string]string{jsonFieldText: altText},
		},
	})
	if err != nil {
		return fmt.Errorf("marshaling X media metadata: %w", err)
	}
	_, err = x.doBearerRequest(ctx, accessToken, http.MethodPost, x.oauth2URL("/2/media/metadata"), bytes.NewReader(payload), map[string]string{
		headerContentType: contentTypeJSON,
	}, nil)
	return err
}
