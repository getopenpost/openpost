package zernio

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"time"

	"github.com/openpost/backend/internal/platform"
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
	return platform.PublishResult{
		ProviderReference: ref, ProviderState: "failed",
		SubmissionState: platform.PublishSubmissionRejected, RetrySafety: platform.PublishRetryNever,
	}, errors.New("failed to publish the Instagram post through Zernio")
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
			return platform.PublishResult{}, errResponse
		}
	}
	if !identifier.MatchString(id) || !identifier.MatchString(p.destination) {
		return platform.PublishResult{}, errResponse
	}
	if job {
		var state struct {
			ID, Type, Status string
			Result           struct{ PostID string }
		}
		if err := p.client.get(ctx, p.key, "/jobs/"+ref, &state); err != nil {
			return pending(ref), err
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
		return pending(ref), err
	}
	if current.ID != id {
		return pending(ref), errResponse
	}
	return p.outcome(current, ref)
}

func (p *publisher) outcome(current post, ref string) (platform.PublishResult, error) {
	for _, leg := range current.Platforms {
		if leg.Platform != "instagram" || leg.AccountID != p.destination {
			continue
		}
		switch leg.Status {
		case "failed", "cancelled":
			return failed(ref)
		case "published":
			if !identifier.MatchString(leg.PlatformPostID) || strings.Contains(leg.PlatformPostID, p.key) {
				return pending(ref), nil
			}
			result := platform.AcceptedPublishResult(leg.PlatformPostID)
			result.ProviderReference, result.ProviderState = ref, "published"
			u, err := url.Parse(leg.PlatformPostURL)
			if err == nil && u.Scheme == "https" && u.User == nil && (u.Host == "www.instagram.com" || u.Host == "instagram.com") {
				u.RawQuery, u.Fragment, u.ForceQuery = "", "", false
				if !strings.Contains(u.Path, p.key) && !strings.Contains(u.String(), p.key) {
					result.ExternalURL = u.String()
				}
			}
			return result, nil
		}
	}
	return pending(ref), nil
}
