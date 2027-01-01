package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"

	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/platform/snapchat"
)

type snapchatResponse struct {
	Status       string `json:"request_status"`
	RequestID    string `json:"request_id"`
	MediaID      string `json:"media_id"`
	AddPath      string `json:"add_path"`
	FinalizePath string `json:"finalize_path"`
	ErrorCode    string `json:"error_code"`
}

var snapchatRegion = regexp.MustCompile(`^/[a-z0-9-]{1,32}$`)

func snapchatUploadPath(path, profile, mediaID string) bool {
	suffix := profile + "/media/" + mediaID + "/multipart-upload"
	region, ok := strings.CutSuffix(path, suffix)
	return ok && (region == "" || snapchatRegion.MatchString(region))
}

func snapchatPost(ctx context.Context, token, path, contentType string, body io.Reader) (snapchatResponse, error) {
	headers := bearerHeaders(token)
	headers[headerContentType] = contentType
	raw, err := requestWithoutRedirect(ctx, mediaHTTPClient(httpClient), http.MethodPost, snapchatAPI+path, body, headers)
	var response snapchatResponse
	if err != nil {
		var status *HTTPError
		if errors.As(err, &status) && status.Code == "MEDIA_POSTING_ALREADY_IN_PROGRESS" {
			return response, errors.New("this media is already being posted to Snapchat")
		}
		return response, err
	}
	if json.Unmarshal(raw, &response) != nil {
		return snapchatResponse{}, errors.New("invalid Snapchat response")
	}
	if response.Status != "SUCCESS" {
		if response.Status == "ERROR" && response.ErrorCode == "MEDIA_EXPIRED" {
			return response, errors.New("expired Snapchat media")
		}
		return response, errors.New("unconfirmed Snapchat request")
	}
	return response, nil
}

func stageSnapchatImage(ctx context.Context, token, profile, workspaceID string, media UploadMediaRequest) (string, error) {
	image, err := snapchat.EncryptJPEG(ctx, imageprepare.WorkspaceCaller(workspaceID), media.Reader, media.Size)
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(map[string]any{"type": "IMAGE", "name": "story.jpg", "key": image.Key, "iv": image.IV})
	if err != nil {
		return "", err
	}
	if err := checkUploadWrite(ctx, media); err != nil {
		return "", err
	}
	container, err := snapchatPost(ctx, token, profile+"/media", contentTypeJSON, bytes.NewReader(payload))
	if err != nil {
		return "", fmt.Errorf("create Snapchat media: %w", err)
	}
	if !snapchatID(container.MediaID) || !snapchatUploadPath(container.AddPath, profile, container.MediaID) || !snapchatUploadPath(container.FinalizePath, profile, container.MediaID) {
		return "", errors.New("invalid Snapchat upload destination")
	}
	for i, path := range []string{container.AddPath, container.FinalizePath} {
		body, kind, err := image.Multipart(i == 1)
		if err != nil {
			return "", err
		}
		if err := checkUploadWrite(ctx, media); err != nil {
			return "", err
		}
		if _, err = snapchatPost(ctx, token, path, kind, body); err != nil {
			return "", fmt.Errorf("upload Snapchat image: %w", err)
		}
	}
	return container.MediaID, nil
}

func validSnapchatStory(req *PublishRequest, media []UploadMediaRequest) bool {
	return req != nil && req.Profile == "story" &&
		(req.OutputProfile == "" || req.OutputProfile == "snapchat.story") &&
		req.ReplyToID == "" && len(req.PlatformMediaIDs) == 0 &&
		strings.TrimSpace(req.Content+req.Title+req.Description) == "" &&
		len(media) == 1 && media[0].MimeType == "image/jpeg"
}

func (*snapchatAdapter) PublishWithMedia(ctx context.Context, token, accountID string, req *PublishRequest, media []UploadMediaRequest) (PublishResult, error) {
	if !snapchatID(accountID) || strings.TrimSpace(token) == "" {
		return PublishResult{}, errors.New("connect an authorized Snapchat Public Profile")
	}
	if !validSnapchatStory(req, media) {
		return PublishResult{}, errSnapchatStory
	}
	profile := snapchatProfiles + accountID
	mediaID, err := stageSnapchatImage(ctx, token, profile, req.WorkspaceID, media[0])
	if err != nil {
		return PublishResult{}, err
	}
	payload, err := json.Marshal(map[string]string{"media_id": mediaID})
	if err != nil {
		return PublishResult{}, err
	}

	// Container creation and upload are private. Only POST /stories makes a
	// visible change, and Snap supplies no idempotency key or lookup for it.
	prepared := PublishResult{ProviderState: "snapchat_story", RetrySafety: PublishRetryNever, SubmissionState: PublishSubmissionUnknown}
	if err := req.BeginWrite(prepared); err != nil {
		return PublishResult{}, err
	}
	receipt, err := snapchatPost(ctx, token, profile+"/stories", contentTypeJSON, bytes.NewReader(payload))
	if err != nil {
		if receipt.Status == "ERROR" && receipt.ErrorCode == "MEDIA_EXPIRED" {
			prepared = RefusedResult(prepared)
		}
		return prepared, fmt.Errorf("publish Snapchat Story: %w", err)
	}
	if !snapchatID(receipt.RequestID) {
		return prepared, errors.New("missing Snapchat Story receipt")
	}
	// The provider returns a request receipt, not a Snap ID or a permalink.
	result := AcceptedPublishResult("request:" + receipt.RequestID)
	result.ProviderState = prepared.ProviderState
	result.ProviderReference = receipt.RequestID
	return result, req.Checkpoint(result)
}
