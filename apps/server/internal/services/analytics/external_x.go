package analytics

import (
	"context"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/usage"
)

// Deliberately separate from NativePostReader: the Imported posts library
// must never be able to start paid X reads.
type xAnalyticsReader interface {
	ListXAnalyticsPosts(context.Context, string, platform.NativePostRequest) (platform.NativePostPage, map[string]platform.AnalyticsValues, error)
	FetchXAnalyticsPost(ctx context.Context, token, accountID, postID string) (platform.AnalyticsValues, error)
}

// Constructed only for one account and one external sync. Timeline counters
// can satisfy a first measurement without paying for another copy of the post.
type externalXAdapter struct {
	platform.AnalyticsAdapter
	reader  xAnalyticsReader
	service *Service
	account models.SocialAccount
	current map[string]platform.AnalyticsValues
}

func (s *Service) checkExternalX(ctx context.Context, src externalSource) (externalSource, string, error) {
	a := src.account
	reader, ok := src.adapter.(xAnalyticsReader)
	if a.PublishingConnectionID != "" || !ok || !src.adapter.AnalyticsSupport().Content {
		return src, "unsupported", nil
	}
	if !s.isProviderOperationEnabled(ctx, a) {
		return src, "provider_unavailable", nil
	}
	if !s.isAnalyticsEnabled(ctx, a.ID) {
		return src, "analytics_disabled", nil
	}
	if len(platform.MissingAnalyticsScopes(a.GrantedScopes, []string{"tweet.read", "users.read"})) > 0 {
		return src, "reconnect", nil
	}
	if s.usage == nil {
		return src, "x_read_cost", nil
	}
	summaries, err := s.usage.SnapshotProviderCosts(ctx, a.WorkspaceID, s.now())
	if err != nil {
		return src, "", err
	}
	for _, summary := range summaries {
		if summary.Provider == usage.ProviderX && summary.BudgetMicrousd >= platform.XAnalyticsTimelineSize*5_000 {
			src.adapter = &externalXAdapter{AnalyticsAdapter: src.adapter, reader: reader, service: s, account: a}
			return src, "", nil
		}
	}
	return src, "x_read_cost", nil
}

func (x *externalXAdapter) listPage(ctx context.Context, token string, req platform.NativePostRequest) (platform.NativePostPage, error) {
	if req.AccountID != x.account.AccountID {
		return platform.NativePostPage{}, platform.NewAnalyticsError(platform.AnalyticsStatusFailed, "invalid_x_account")
	}
	settle, err := x.service.reserveXRead(ctx, x.account, usage.XOperationPostRead, platform.XAnalyticsTimelineSize, true)
	if err != nil {
		return platform.NativePostPage{}, err
	}
	page, values, err := x.reader.ListXAnalyticsPosts(ctx, token, req)
	settle(err)
	if err == nil {
		x.current = values
	}
	return page, err
}

func (x *externalXAdapter) FetchContentAnalytics(ctx context.Context, token string, req platform.ContentAnalyticsRequest) (platform.AnalyticsValues, error) {
	if req.AccountID != x.account.AccountID || len(req.ExternalIDs) != 1 {
		return nil, platform.NewAnalyticsError(platform.AnalyticsStatusFailed, "invalid_x_measurement")
	}
	id := req.ExternalIDs[0]
	if values, ok := x.current[id]; ok {
		return values, nil
	}
	settle, err := x.service.reserveXRead(ctx, x.account, usage.XOperationPostRead, 1, true)
	if err != nil {
		return nil, err
	}
	values, err := x.reader.FetchXAnalyticsPost(ctx, token, x.account.AccountID, id)
	settle(err)
	return values, err
}
