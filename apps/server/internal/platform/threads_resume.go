package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const (
	threadsChildren   = "children"
	threadsFinal      = "container"
	threadsPublishing = "publishing"
)

// Twenty child IDs plus delimiters and the stage must fit the 512-byte
// provider reference. Only provider IDs ever reach a checkpoint or URL.
var validThreadsContainerID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,24}$`)

func pendingThreadsMedia(stage string, ids []string) PublishResult {
	return PublishResult{
		SubmissionState: PublishSubmissionPending, RetrySafety: PublishRetryReconcileOnly,
		ProviderState: "threads:v1:" + stage, ProviderReference: "th1:" + stage + ":" + strings.Join(ids, ","),
		ReconcileAfter: time.Minute,
	}
}

func (t *ThreadsAdapter) ResumePublish(ctx context.Context, token, userID string, req *PublishRequest, reference string) (PublishResult, error) {
	version, value, _ := strings.Cut(reference, ":")
	stage, raw, _ := strings.Cut(value, ":")
	ids := strings.Split(raw, ",")
	reject := PublishResult{SubmissionState: PublishSubmissionRejected, RetrySafety: PublishRetryNever}
	if version != "th1" || req == nil || len(req.Media) == 0 || len(req.Media) > 20 || len(req.Media) != len(req.PlatformMediaIDs) {
		return reject, errors.New("invalid threads media checkpoint")
	}
	if stage == threadsChildren {
		if len(req.Media) < 2 || len(ids) > len(req.Media) {
			return reject, errors.New("threads carousel checkpoint does not match the request")
		}
	} else if (stage != threadsFinal && stage != threadsPublishing) || len(ids) != 1 {
		return reject, errors.New("invalid threads container checkpoint")
	}
	for _, id := range ids {
		if !validThreadsContainerID.MatchString(id) || isAllZeroDigits(id) {
			return reject, errors.New("invalid threads checkpoint container id")
		}
	}
	return t.publishMedia(ctx, token, userID, req, stage, ids)
}

// Only the last child can still be processing. Preserve earlier children in
// order so a resume can finish the carousel without uploading them again.
func (t *ThreadsAdapter) publishMedia(ctx context.Context, token, userID string, req *PublishRequest, stage string, ids []string) (PublishResult, error) {
	started := stage != ""
	rejected := PublishResult{SubmissionState: PublishSubmissionRejected, RetrySafety: PublishRetrySafe}
	for {
		if stage != "" {
			status, err := t.containerStatus(ctx, token, ids[len(ids)-1])
			if status != "FINISHED" || stage == threadsPublishing {
				return threadsMediaStatus(stage, ids, status, err)
			}
			if stage == threadsFinal {
				return t.publishReadyMedia(ctx, token, userID, req, ids[0])
			}
		}

		var id string
		var err error
		switch {
		case len(req.Media) == 1:
			id, err = t.createContainer(ctx, token, userID, req.Content, req.PlatformMediaIDs[0], isVideoMime(req.Media[0].MimeType), req)
		case len(ids) < len(req.Media):
			id, err = t.createCarouselChild(ctx, token, userID, req, len(ids))
		default:
			id, err = t.createCarouselContainer(ctx, token, userID, req, ids)
		}
		if err != nil {
			return rejected, normalizeMetaPublishError(err)
		}
		if len(req.Media) > 1 && len(ids) < len(req.Media) {
			stage, ids = threadsChildren, append(ids, id)
		} else {
			stage, ids = threadsFinal, []string{id}
		}
		// Save each accepted ID before the first status read. A worker can
		// stop during that read even when the provider is already finished.
		pending := pendingThreadsMedia(stage, ids)
		if !started {
			if err := req.BeginWrite(pending); err != nil {
				return PublishResult{}, err
			}
			started = true
		}
		if err := req.Checkpoint(pending); err != nil {
			return pending, err
		}
	}
}

// A FINISHED container following a publish intent is still ambiguous.
// Only PUBLISHED confirms success. The container ID is never a post ID.
func threadsMediaStatus(stage string, ids []string, status string, err error) (PublishResult, error) {
	result := pendingThreadsMedia(stage, ids)
	switch status {
	case "PUBLISHED":
		if stage == threadsChildren {
			return PublishResult{SubmissionState: PublishSubmissionRejected, RetrySafety: PublishRetrySafe}, threadsStatusError(stage, ids, errors.New("threads child already published"))
		}
		result = AcceptedPublishResult("")
		result.ProviderReference = pendingThreadsMedia(threadsPublishing, ids).ProviderReference
	case "ERROR", "EXPIRED", platformStatusFailed:
		if stage != threadsPublishing {
			result = PublishResult{SubmissionState: PublishSubmissionRejected, RetrySafety: PublishRetrySafe}
		}
		return result, threadsStatusError(stage, ids, errors.New("threads container not publishable"))
	}

	if err != nil {
		return result, threadsStatusError(stage, ids, normalizeMetaPublishError(err))
	}
	return result, nil
}

func (t *ThreadsAdapter) publishReadyMedia(ctx context.Context, token, userID string, req *PublishRequest, id string) (PublishResult, error) {
	intent := pendingThreadsMedia(threadsPublishing, []string{id})

	if err := req.Checkpoint(intent); err != nil {
		return intent, err
	}
	publicID, err := t.publishContainer(ctx, token, userID, id)
	if err == nil {
		result := AcceptedPublishResult(publicID)
		result.ProviderReference = intent.ProviderReference
		return result, req.Checkpoint(result)
	}
	var providerErr *HTTPError
	if errors.As(err, &providerErr) {
		status := providerErr.providerHTTPStatus()
		if status == http.StatusBadRequest && providerErr.Code == "24" && providerErr.Subcode == "4279009" {
			reusable := pendingThreadsMedia(threadsFinal, []string{id})
			if checkpointErr := req.Checkpoint(reusable); checkpointErr != nil {
				return intent, checkpointErr
			}
			return reusable, normalizeThreadsPublishError(err)
		}
		if status >= 400 && status < 500 && status != http.StatusRequestTimeout {
			return PublishResult{SubmissionState: PublishSubmissionRejected, RetrySafety: PublishRetryNever}, normalizeThreadsPublishError(err)
		}
	}
	return intent, normalizeThreadsPublishError(err)
}

func threadsStatusError(stage string, ids []string, err error) error {
	index := 0
	if stage == threadsChildren {
		index = len(ids)
	}
	return &MediaItemError{Index: index, Operation: MediaItemContainerStatus, Err: err}
}

func (t *ThreadsAdapter) containerStatus(ctx context.Context, token, id string) (string, error) {
	body, err := DoRequest(ctx, http.MethodGet, "https://graph.threads.net/v1.0/"+id+"?fields=status", nil, map[string]string{
		headerAuthorization: bearerPrefix + token,
	})
	if err != nil {
		return "", fmt.Errorf("threads container status check: %w", err)
	}
	var response struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return "", fmt.Errorf("decoding threads container status: %w", err)
	}
	return response.Status, nil
}
