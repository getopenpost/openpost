package zernio

import (
	"context"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/weblink"
)

type post struct {
	ID        string
	Platforms []struct {
		Platform, AccountID, Status, PlatformPostID, PlatformPostURL string
	}
}

// Keep only a validated provider reference. A Location is never a request URL.
func postReference(location, id string) string {
	path := strings.TrimPrefix(location, "https://api.zernio.com")
	if jobID, ok := strings.CutPrefix(path, "/v2/jobs/job_post_"); ok && identifier.MatchString(jobID) {
		if id == "" || jobID == id {
			return "job_post_" + jobID
		}
		return ""
	}
	if postID, ok := strings.CutPrefix(path, "/v2/posts/"); ok {
		if id != "" && id != postID {
			return ""
		}
		id = postID
	}
	if !identifier.MatchString(id) {
		return ""
	}
	return "post:" + id
}

func pending(ref string) platform.PublishResult {
	return platform.PublishResult{
		ProviderReference: ref, ProviderState: "processing",
		SubmissionState: platform.PublishSubmissionPending, RetrySafety: platform.PublishRetryReconcileOnly,
		ReconcileAfter: 30 * time.Second,
	}
}

func failed(ref string) (platform.PublishResult, error) {
	return platform.ReportedFailureResult(platform.PublishResult{
		ProviderReference: ref, ProviderState: "failed",
	}), errors.New("failed to publish the post through Zernio")
}

func (p *publisher) ReconcilePublish(ctx context.Context, _, _, ref string) (platform.PublishResult, error) {
	result, err := p.reconcile(ctx, ref)
	p.checkAuthorization(ctx, err)
	return result, err
}

func (p *publisher) reconcile(ctx context.Context, ref string) (platform.PublishResult, error) {
	id, job := strings.CutPrefix(ref, "job_post_")
	if !job {
		var ok bool
		id, ok = strings.CutPrefix(ref, "post:")
		if !ok {
			return platform.UnreadableCheckpointResult(errResponse)
		}
	}
	if !identifier.MatchString(id) {
		return platform.UnreadableCheckpointResult(errResponse)
	}
	if !identifier.MatchString(p.destination) {
		return pending(ref), errResponse
	}
	if job {
		var state struct {
			ID, Type, Status string
			Result           struct{ PostID string }
		}
		if err := p.client.get(ctx, p.key, "/jobs/"+ref, &state); err != nil {
			return pending(ref), platform.NotAboutWrite(err)
		}
		if state.ID != ref || state.Type != "post_publish" {
			return pending(ref), errResponse
		}
		switch state.Status {
		case "queued", "running":
			return pending(ref), nil
		case "failed":
			return failed(ref)
		case "succeeded":
			if state.Result.PostID != id {
				return pending(ref), errResponse
			}
		default:
			return pending(ref), errResponse
		}
	}
	var current post
	if err := p.client.get(ctx, p.key, "/posts/"+id, &current); err != nil {
		return pending(ref), platform.NotAboutWrite(err)
	}
	if current.ID != id {
		return pending(ref), errResponse
	}
	return p.outcome(current, ref)
}

func (p *publisher) outcome(current post, ref string) (platform.PublishResult, error) {
	for _, leg := range current.Platforms {
		if leg.Platform != remoteNetwork(p.network) || leg.AccountID != p.destination {
			continue
		}
		switch leg.Status {
		case "failed", "cancelled":
			return failed(ref)
		case "published":
			if !socialIdentifier.MatchString(leg.PlatformPostID) || strings.Contains(leg.PlatformPostID, p.key) {
				return pending(ref), nil
			}
			result := platform.AcceptedPublishResult(leg.PlatformPostID)
			result.ProviderReference, result.ProviderState = ref, "published"
			result.ExternalURL = weblink.Clean(p.permalink(leg.PlatformPostURL))
			return result, nil
		}
	}
	return pending(ref), nil
}

// Retain only public network permalinks. Query parameters may carry tracking
// data or credentials, so keep only the identifiers needed to open the post.
var permalinkHosts = map[string][]string{
	"instagram": {"instagram.com"}, "facebook": {"facebook.com", "fb.watch"},
	"linkedin": {"linkedin.com"}, "x": {"x.com", "twitter.com"},
	"threads": {"threads.net", "threads.com"}, "bluesky": {"bsky.app"},
	"telegram": {"t.me"}, "discord": {"discord.com"},
	"pinterest": {"pinterest.com", "pin.it"}, "googlebusiness": {"google.com", "maps.google.com", "search.google.com", "business.google.com", "maps.app.goo.gl", "g.co"},
	"youtube": {"youtube.com", "youtu.be"}, "tiktok": {"tiktok.com"},
}

func (p *publisher) permalinkHost(host string) bool {
	if p.network == "slack" {
		workspace, ok := strings.CutSuffix(host, ".slack.com")
		return ok && identifier.MatchString(workspace) && !strings.Contains(workspace, ".")
	}
	return slices.Contains(permalinkHosts[p.network], strings.TrimPrefix(host, "www."))
}

func (p *publisher) permalink(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || !p.permalinkHost(u.Host) || strings.Contains(u.Path, p.key) {
		return ""
	}
	query := url.Values{}
	if p.network == "youtube" || p.network == "facebook" {
		for _, k := range []string{"v", "story_fbid", "id", "fbid"} {
			if v := u.Query().Get(k); identifier.MatchString(v) {
				query.Set(k, v)
			}
		}
	}
	u.RawQuery, u.Fragment, u.ForceQuery = query.Encode(), "", false
	if strings.Contains(u.String(), p.key) {
		return ""
	}
	return u.String()
}
