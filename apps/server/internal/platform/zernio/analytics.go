package zernio

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"time"

	"github.com/openpost/backend/internal/platform"
)

type measurement struct {
	AccountID, ProfileID, Platform, PlatformPostID, SyncStatus string
	Metrics                                                    map[string]*json.Number
}

var postMetrics = map[string]string{
	"likes": platform.MetricLikes, "comments": platform.MetricComments, "shares": platform.MetricShares,
	"saves": platform.MetricSaves, "clicks": platform.MetricClicks, "impressions": platform.MetricImpressions,
	"reach": platform.MetricReach, "views": platform.MetricViews, "engagement": platform.MetricEngagements,
}
var accountMetrics = map[string]string{
	"followers": platform.MetricFollowers, "following": platform.MetricFollowing,
	"mediaCount": platform.MetricPosts, "videoCount": platform.MetricPosts,
}

func (f *Features) metrics(ctx context.Context, path, post string, names map[string]string) (platform.AnalyticsValues, error) {
	var page struct{ Data []measurement }
	if err := f.get(ctx, path, &page); err != nil {
		if errors.Is(err, ErrForbidden) || errors.Is(err, ErrUnauthorized) {
			return nil, platform.NewAnalyticsError(platform.AnalyticsStatusPermissionRequired, "zernio_access")
		}
		return nil, err
	}
	for _, row := range page.Data {
		if !f.matches(row.AccountID, row.Platform) || row.ProfileID != f.state.ProfileID || row.PlatformPostID != post {
			continue
		}
		if post != "" && row.SyncStatus != "synced" {
			if row.SyncStatus == "unavailable" {
				return nil, platform.NewAnalyticsError(platform.AnalyticsStatusUnsupported, "zernio_unavailable")
			}
			if row.SyncStatus == "failed" {
				return nil, platform.NewAnalyticsError(platform.AnalyticsStatusFailed, "zernio_sync_failed")
			}
			break
		}
		values, err := row.normalized(names)
		if err != nil {
			return nil, err
		}
		if len(values) > 0 {
			return values, nil
		}
	}
	return nil, platform.NewAnalyticsError(platform.AnalyticsStatusPending, "zernio_not_synced")
}

func (f *Features) FetchAccountAnalytics(ctx context.Context, _ string, input platform.AccountAnalyticsRequest) (platform.AnalyticsValues, error) {
	if input.AccountID != f.user || !f.AnalyticsSupport().Account {
		return nil, ErrForbidden
	}
	q := url.Values{"accountId": {f.account}}
	if !input.ReportingPeriodStart.IsZero() && input.ReportingPeriodEnd.After(input.ReportingPeriodStart) {
		q.Set("fromDate", input.ReportingPeriodStart.UTC().Format(time.DateOnly))
		q.Set("toDate", input.ReportingPeriodEnd.UTC().Format(time.DateOnly))
	}
	return f.metrics(ctx, "/metrics/accounts?"+q.Encode(), "", accountMetrics)
}

func (f *Features) FetchContentAnalytics(ctx context.Context, _ string, input platform.ContentAnalyticsRequest) (platform.AnalyticsValues, error) {
	if input.AccountID != f.user || !f.AnalyticsSupport().Content || len(input.ExternalIDs) != 1 {
		return nil, ErrForbidden
	}
	post := input.ExternalIDs[0]
	if !socialIdentifier.MatchString(post) {
		return nil, errRequest
	}
	return f.metrics(ctx, "/metrics/posts?platformPostId="+url.QueryEscape(post), post, postMetrics)
}

func (row measurement) normalized(names map[string]string) (platform.AnalyticsValues, error) {
	values := make(platform.AnalyticsValues)
	for key, metric := range names {
		if row.Metrics[key] == nil {
			continue
		}
		v, err := row.Metrics[key].Int64()
		if err != nil || v < 0 {
			return nil, errResponse
		}
		if previous, ok := values[metric]; !ok || previous < v {
			values[metric] = v
		}
	}
	return values, nil
}
