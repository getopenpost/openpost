package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

// PublishRecheck is what a provider shows about a post that an earlier release
// recorded as refused.
type PublishRecheck struct {
	// Live is set only with proof: the container reads as published, or the
	// account holds exactly one post that matches the request.
	Live bool
	// Result accepts the write when Live is set. Its external id stays empty
	// when the post itself could not be told apart.
	Result PublishResult
	// WrittenAt is when the publish request went out, or zero when the
	// checkpoint did not keep it.
	WrittenAt time.Time
}

// PublishRechecker looks up an old publish by its saved reference. An
// implementation only reads from the provider.
type PublishRechecker interface {
	RecheckPublish(ctx context.Context, accessToken, accountID string, req *PublishRequest, providerReference string) (PublishRecheck, error)
}

// RecheckPublish looks up what became of a saved publish intent. It only reads:
// unlike ResumePublish it has no path that creates or publishes a container.
// An error means that the lookup did not get an answer worth keeping.
func (i *InstagramAdapter) RecheckPublish(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest, providerReference string) (PublishRecheck, error) {
	checkpoint, err := parseInstagramPublishCheckpoint(providerReference)
	if err != nil {
		return PublishRecheck{}, fmt.Errorf("%w: %w", ErrUnreadableCheckpoint, err)
	}
	switch checkpoint.kind {
	case instagramCheckpointPublishKind:
	case instagramCheckpointStoryPostKind:
		// Only the last Story of a sequence settles the whole post. Accepting
		// an earlier one would hide the Stories that never went out.
		if err := validateInstagramStoryCheckpoint(req, checkpoint); err != nil {
			return PublishRecheck{}, fmt.Errorf("%w: %w", ErrUnreadableCheckpoint, err)
		}
		if checkpoint.currentIndex != len(req.PlatformMediaIDs)-1 {
			return PublishRecheck{}, nil
		}
	default:
		return PublishRecheck{}, nil
	}

	status, _, err := i.containerStatus(ctx, accessToken, checkpoint.containerID)
	if err != nil {
		// Meta forgets old containers. That alone says nothing about the post.
		if err = normalizeMetaPublishError(err); !instagramObjectUnavailable(err) {
			return PublishRecheck{}, err
		}
	}
	published := status == "PUBLISHED"
	if checkpoint.kind == instagramCheckpointStoryPostKind {
		// Stories are not in the media list, so only the container can tell.
		if !published {
			return PublishRecheck{}, nil
		}
		ids := append(append([]string(nil), checkpoint.references...), instagramUnknownPublishedIDPrefix+checkpoint.containerID)
		return PublishRecheck{Live: true, Result: acceptedInstagramStoryResult(ids, providerReference)}, nil
	}

	// Any other status, even EXPIRED, leaves the question open: Meta can keep
	// the container of a live post at FINISHED until it expires.
	externalID, permalink, err := i.findPublishedMedia(ctx, accessToken, instagramUserID, req, checkpoint.writeTime)
	if err != nil {
		return PublishRecheck{}, err
	}
	if externalID == "" && !published {
		return PublishRecheck{}, nil
	}
	result := acceptedInstagramPost(externalID, providerReference)
	if IsSafeContentURL(permalink) {
		result.ExternalURL = weblink.Clean(permalink)
	}
	return PublishRecheck{Live: true, Result: result, WrittenAt: checkpoint.writeTime}, nil
}

// findPublishedMedia applies the same identity match as recoverPublishedMediaID
// to the seconds around an old write, however many posts followed it. It
// returns empty values without a certain match, and reports a failed read.
func (i *InstagramAdapter) findPublishedMedia(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest, writeTime time.Time) (externalID, permalink string, err error) {
	caption := strings.TrimSpace(req.Content)
	if caption == "" || writeTime.IsZero() || len(req.Media) == 0 {
		return "", "", nil
	}
	expectedType := "IMAGE"
	if len(req.Media) > 1 {
		expectedType = "CAROUSEL_ALBUM"
	} else if isVideoMime(req.Media[0].MimeType) {
		expectedType = "VIDEO"
	}
	query := url.Values{
		"fields": {"id,caption,media_type,timestamp,permalink"},
		"limit":  {"50"},
		// One second of slack on both sides, whether Meta counts the bounds in
		// or out. The match itself keeps the exact window.
		"since":               {strconv.FormatInt(writeTime.Add(-time.Second).Unix(), 10)},
		"until":               {strconv.FormatInt(writeTime.Add(31*time.Second).Unix(), 10)},
		oauthParamAccessToken: {accessToken},
	}
	body, err := doMetaRequest(ctx, http.MethodGet, i.graphURL(instagramUserID+"/media")+"?"+query.Encode(), nil, nil)
	if err != nil {
		return "", "", normalizeMetaPublishError(NotAboutWrite(fmt.Errorf("instagram media lookup: %w", err)))
	}
	var page struct {
		Data []struct {
			ID        string `json:"id"`
			Permalink string `json:"permalink"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &page); err != nil {
		return "", "", fmt.Errorf("decoding instagram media lookup: %w", err)
	}
	if page.Data == nil {
		return "", "", errors.New("instagram media lookup returned no list")
	}
	externalID = instagramMediaIDInWindow(body, caption, expectedType, writeTime)
	for _, item := range page.Data {
		if externalID != "" && item.ID == externalID {
			permalink = item.Permalink
		}
	}
	return externalID, permalink, nil
}

// instagramObjectUnavailable reports that Meta answered but no longer has the
// object, as opposed to a limit, a credential or an outage.
func instagramObjectUnavailable(err error) bool {
	var answer *HTTPError
	return errors.As(err, &answer) && (answer.Code == metaUnavailableTargetCode || answer.providerHTTPStatus() == http.StatusNotFound)
}
