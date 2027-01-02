package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	threadsChildren   = "children"
	threadsFinal      = "container"
	threadsPublishing = "publishing"

	// threadsPublishWindow is how long after the publish intent a live post can
	// still be this one.
	threadsPublishWindow = time.Minute
)

// Twenty child IDs plus delimiters and the stage must fit the 512-byte
// provider reference. Only provider IDs and a time ever reach a checkpoint.
var validThreadsContainerID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,24}$`)

func pendingThreads(stage string, ids []string) PublishResult {
	return PublishResult{
		SubmissionState: PublishSubmissionPending, RetrySafety: PublishRetryReconcileOnly,
		ProviderState: "threads:v1:" + stage, ProviderReference: "th1:" + stage + ":" + strings.Join(ids, ","),
		ReconcileAfter: time.Minute,
	}
}

// pendingThreadsPublish is the intent saved before threads_publish. Its write
// time identifies the post later. Intents from older versions have none.
func pendingThreadsPublish(id string, writeTime time.Time) PublishResult {
	intent := pendingThreads(threadsPublishing, []string{id})
	if !writeTime.IsZero() {
		intent.ProviderReference += ":" + strconv.FormatInt(writeTime.Unix(), 10)
	}
	return intent
}

// threadsPending keeps a checkpoint after an error and waits out a rate limit.
func threadsPending(pending PublishResult, err error) (PublishResult, error) {
	pending.ReconcileAfter = max(pending.ReconcileAfter, instagramRateLimitReconcileDelay(err))
	return pending, err
}

type threadsCheckpoint struct {
	stage     string
	ids       []string
	writeTime time.Time
}

func parseThreadsCheckpoint(req *PublishRequest, reference string) (threadsCheckpoint, error) {
	version, value, _ := strings.Cut(reference, ":")
	stage, ids, _ := strings.Cut(value, ":")
	if version != "th1" || req == nil || len(req.Media) > 20 || len(req.Media) != len(req.PlatformMediaIDs) {
		return threadsCheckpoint{}, errors.New("invalid threads checkpoint")
	}
	checkpoint := threadsCheckpoint{stage: stage}
	limit := 1
	switch stage {
	case threadsChildren:
		if len(req.Media) < 2 {
			return threadsCheckpoint{}, errors.New("threads carousel checkpoint does not match the request")
		}
		limit = len(req.Media)
	case threadsPublishing:
		var err error
		if ids, checkpoint.writeTime, err = cutThreadsWriteTime(ids); err != nil {
			return threadsCheckpoint{}, err
		}
	case threadsFinal:
	default:
		return threadsCheckpoint{}, errors.New("unknown threads checkpoint stage")
	}
	checkpoint.ids = strings.Split(ids, ",")
	if len(checkpoint.ids) > limit {
		return threadsCheckpoint{}, errors.New("threads checkpoint names too many containers")
	}
	for _, id := range checkpoint.ids {
		if !validThreadsID(id) {
			return threadsCheckpoint{}, errors.New("invalid threads checkpoint container id")
		}
	}
	return checkpoint, nil
}

func cutThreadsWriteTime(value string) (string, time.Time, error) {
	id, written, ok := strings.Cut(value, ":")
	if !ok {
		return value, time.Time{}, nil
	}
	seconds, err := strconv.ParseInt(written, 10, 64)
	if err != nil || seconds <= 0 {
		return "", time.Time{}, errors.New("invalid threads publish time")
	}
	return id, time.Unix(seconds, 0), nil
}

func validThreadsID(id string) bool {
	return validThreadsContainerID.MatchString(id) && !isAllZeroDigits(id)
}

func (t *ThreadsAdapter) ResumePublish(ctx context.Context, token, userID string, req *PublishRequest, reference string) (PublishResult, error) {
	checkpoint, err := parseThreadsCheckpoint(req, reference)
	if err != nil {
		return UnreadableCheckpointResult(err)
	}
	if checkpoint.stage == threadsPublishing {
		return t.lookForPost(ctx, token, userID, req, checkpoint.ids[0], checkpoint.writeTime)
	}
	return t.publishContainers(ctx, token, userID, req, checkpoint.stage, checkpoint.ids)
}

// publishContainers prepares and publishes one post of any kind. Only the last
// container can still be processing. Earlier carousel items keep their order,
// so a resume can finish without uploading them again.
func (t *ThreadsAdapter) publishContainers(ctx context.Context, token, userID string, req *PublishRequest, stage string, ids []string) (PublishResult, error) {
	started, polls := stage != "", 1
	if !started && len(req.Media) == 0 {
		// Text is ready within seconds, so the parts of a chain need not wait
		// for a later run.
		polls = threadsStatusPolls
	}
	for {
		if stage != "" {
			status, err := t.awaitContainer(ctx, token, ids[len(ids)-1], polls)
			if status != "FINISHED" {
				return threadsPreparationStatus(stage, ids, status, err)
			}
			if stage == threadsFinal {
				return t.publishReadyContainer(ctx, token, userID, req, ids[0])
			}
		}

		id, err := t.createNextContainer(ctx, token, userID, req, ids)
		if err != nil {
			return NotSentResult(PublishResult{}), normalizeMetaPublishError(err)
		}
		if len(ids) < len(req.Media) && len(req.Media) > 1 {
			stage, ids = threadsChildren, append(ids, id)
		} else {
			stage, ids = threadsFinal, []string{id}
		}
		// Save each accepted ID before the first status read. A worker can
		// stop during that read even when the provider is already finished.
		pending := pendingThreads(stage, ids)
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

func (t *ThreadsAdapter) createNextContainer(ctx context.Context, token, userID string, req *PublishRequest, children []string) (string, error) {
	switch {
	case len(req.Media) == 0:
		return t.createContainer(ctx, token, userID, req.Content, "", false, req)
	case len(req.Media) == 1:
		return t.createContainer(ctx, token, userID, req.Content, req.PlatformMediaIDs[0], isVideoMime(req.Media[0].MimeType), req)
	case len(children) < len(req.Media):
		return t.createCarouselChild(ctx, token, userID, req, len(children))
	default:
		return t.createCarouselContainer(ctx, token, userID, req, children)
	}
}

// threadsPreparationStatus settles a container that threads_publish was not
// called for, or refused as not ready.
func threadsPreparationStatus(stage string, ids []string, status string, err error) (PublishResult, error) {
	pending := pendingThreads(stage, ids)
	switch {
	case err != nil:
		return threadsPending(pending, threadsLookupError(stage, ids, err))
	case status == "PUBLISHED" && stage == threadsChildren:
		return UnreadableCheckpointResult(threadsStatusError(stage, ids, errors.New("threads child already published")))
	case status == "PUBLISHED":
		// The container ID is never a post ID.
		return acceptedThreadsPost("", pendingThreadsPublish(ids[0], time.Time{})), nil
	case threadsContainerFailed(status):
		return NotSentResult(PublishResult{}), threadsStatusError(stage, ids, errThreadsNotPublishable)
	default:
		return pending, nil
	}
}

var errThreadsNotPublishable = errors.New("threads container not publishable")

func threadsContainerFailed(status string) bool {
	return status == "ERROR" || status == "EXPIRED" || status == platformStatusFailed
}

func acceptedThreadsPost(externalID string, intent PublishResult) PublishResult {
	result := AcceptedPublishResult(externalID)
	result.ProviderReference = intent.ProviderReference
	return result
}

// lookForPost settles a saved publish intent without ever publishing again.
// Threads can publish a container and answer with a rate limit, so a container
// that still reads FINISHED, or does not read at all, proves nothing. The post
// itself does.
func (t *ThreadsAdapter) lookForPost(ctx context.Context, token, userID string, req *PublishRequest, id string, writeTime time.Time) (PublishResult, error) {
	intent := pendingThreadsPublish(id, writeTime)
	status, err := t.containerStatus(ctx, token, id)
	externalID, lookupErr := t.findPublishedPost(ctx, token, userID, req, writeTime)
	switch {
	case externalID != "" || status == "PUBLISHED":
		return acceptedThreadsPost(externalID, intent), nil
	case threadsContainerFailed(status):
		return ReportedFailureResult(intent), threadsStatusError(threadsPublishing, []string{id}, errThreadsNotPublishable)
	case err != nil:
		return threadsPending(intent, threadsLookupError(threadsPublishing, []string{id}, err))
	default:
		return threadsPending(intent, NotAboutWrite(normalizeMetaPublishError(lookupErr)))
	}
}

// findPublishedPost looks for the live post among the account's recent ones, and
// returns "" without a certain match.
func (t *ThreadsAdapter) findPublishedPost(ctx context.Context, token, userID string, req *PublishRequest, writeTime time.Time) (string, error) {
	text, mediaType := threadsPostIdentity(req)
	if text == "" || writeTime.IsZero() {
		return "", nil
	}
	// Threads lists replies and ghost posts apart from other posts.
	list, fields := "threads", "id,text,media_type,timestamp"
	if req.ReplyToID != "" {
		list, fields = "replies", fields+",replied_to"
	} else if settingBool(req.Settings, "ghost_post") {
		list = "ghost_posts"
	}
	query := url.Values{"fields": {fields}, "limit": {"100"}}
	body, err := doMetaRequest(ctx, http.MethodGet, "https://graph.threads.net/v1.0/"+url.PathEscape(userID)+"/"+list+"?"+query.Encode(), nil, bearerHeaders(token))
	if err != nil {
		return "", fmt.Errorf("threads recent posts: %w", err)
	}
	var response struct {
		Data []threadsGraphComment `json:"data"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return "", fmt.Errorf("decoding threads recent posts: %w", err)
	}
	same := slices.DeleteFunc(response.Data, func(post threadsGraphComment) bool {
		return post.MediaType != mediaType || strings.TrimSpace(post.Text) != text || post.RepliedTo.ID != req.ReplyToID
	})
	return threadsPostIDInWindow(same, writeTime), nil
}

// threadsPostIdentity returns the text and media_type the live post has.
func threadsPostIdentity(req *PublishRequest) (text, mediaType string) {
	text, mediaType = req.Content, "TEXT_POST"
	switch {
	case len(req.Media) > 1:
		text, mediaType = threadsCarouselText(req), "CAROUSEL_ALBUM"
	case len(req.Media) == 1 && isVideoMime(req.Media[0].MimeType):
		mediaType = "VIDEO"
	case len(req.Media) == 1:
		mediaType = "IMAGE"
	}
	return strings.TrimSpace(text), mediaType
}

// threadsPostIDInWindow returns the only post that appeared right after the
// write. A post without a readable time makes the match uncertain.
func threadsPostIDInWindow(posts []threadsGraphComment, writeTime time.Time) string {
	match := ""
	for _, post := range posts {
		at := ProviderTime(post.Timestamp)
		if at.IsZero() {
			return ""
		}
		if at.Before(writeTime) || at.After(writeTime.Add(threadsPublishWindow)) {
			continue
		}
		if match != "" || !validThreadsID(post.ID) {
			return ""
		}
		match = post.ID
	}
	return match
}

// publishReadyContainer repeats the call while Threads answers that a container
// it reported as finished is not ready.
func (t *ThreadsAdapter) publishReadyContainer(ctx context.Context, token, userID string, req *PublishRequest, id string) (PublishResult, error) {
	return retryMetaPropagation(ctx, func() (PublishResult, error) {
		return t.publishContainerOnce(ctx, token, userID, req, id)
	}, threadsNotReady)
}

// threadsNotReady is the only answer to threads_publish that leaves a container
// usable.
func threadsNotReady(err *HTTPError) bool {
	answer := err.providerFacts()
	return answer.status == http.StatusBadRequest && answer.code == "24" && answer.subcode == "4279009"
}

// publishContainerOnce makes the one irreversible call. Once its intent is
// saved, only an explicit "not ready" answer makes the container usable again.
func (t *ThreadsAdapter) publishContainerOnce(ctx context.Context, token, userID string, req *PublishRequest, id string) (PublishResult, error) {
	if pending, err := req.MaySend(pendingThreads(threadsFinal, []string{id})); err != nil {
		return pending, err
	}
	intent := pendingThreadsPublish(id, time.Now())
	if err := req.Checkpoint(intent); err != nil {
		return intent, err
	}
	publicID, err := t.publishContainer(ctx, token, userID, id)
	if err == nil {
		result := acceptedThreadsPost(publicID, intent)
		return result, req.Checkpoint(result)
	}
	err = normalizeThreadsPublishError(err)
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return intent, err
	}
	if threadsNotReady(providerErr) {
		reusable := pendingThreads(threadsFinal, []string{id})
		if checkpointErr := req.Checkpoint(reusable); checkpointErr != nil {
			return intent, checkpointErr
		}
		return reusable, err
	}
	// A container Meta no longer finds right after it was ready may have been
	// used up by this very call.
	if ErrorProvesRefusal(err) && providerErr.Code != metaUnavailableTargetCode {
		return RefusedResult(intent), err
	}
	return threadsPending(intent, err)
}

// threadsLookupError marks a failed status read. It says nothing about the
// post, whatever its status.
func threadsLookupError(stage string, ids []string, err error) error {
	return NotAboutWrite(threadsStatusError(stage, ids, normalizeMetaPublishError(err)))
}

func threadsStatusError(stage string, ids []string, err error) error {
	index := 0
	if stage == threadsChildren {
		index = len(ids)
	}
	return &MediaItemError{Index: index, Operation: MediaItemContainerStatus, Err: err}
}

const threadsStatusPolls = 10

var threadsStatusPollDelay = 3 * time.Second

// awaitContainer reads the status until the container settles, Threads refuses
// the read, or the polls run out.
func (t *ThreadsAdapter) awaitContainer(ctx context.Context, token, id string, polls int) (string, error) {
	for attempt := 1; ; attempt++ {
		status, err := t.containerStatus(ctx, token, id)
		unsettled := status == "IN_PROGRESS" || (status == "" && !ErrorProvesRefusal(err))
		if attempt >= polls || !unsettled {
			return status, err
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(threadsStatusPollDelay):
		}
	}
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
