package crossposts

import (
	"context"
	"errors"
	"log/slog"
	"math/rand/v2"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/usage"
)

const (
	// A metered network charges for what it returns, so these bound one read.
	meteredListPosts   = 20
	meteredThreadPosts = 30
)

// errBudgetUsed stops a metered read before it costs anything.
var errBudgetUsed = errors.New("the monthly X budget is used up")

func (s *Service) reader(ctx context.Context, account models.SocialAccount) platform.AuthoredPostReader {
	if account.PublishingConnectionID != "" {
		reader, _ := s.connections.For(account).(platform.AuthoredPostReader)
		return reader
	}
	reader, _ := s.adapters.ForAccount(ctx, s.db, account).(platform.AuthoredPostReader)
	return reader
}

// support is what the account's network can tell now.
func (s *Service) support(ctx context.Context, account models.SocialAccount) platform.AuthoredPostSupport {
	if reader := s.reader(ctx, account); reader != nil {
		return reader.AuthoredPostSupport()
	}
	return platform.AuthoredPostSupport{}
}

// origin says whether the account's new posts can be noticed now.
func (s *Service) origin(ctx context.Context, account models.SocialAccount, budget bool) CrosspostOrigin {
	origin := CrosspostOrigin{AccountID: account.ID}
	name := capabilities.ProviderDisplayName(account.Platform)
	reader := s.reader(ctx, account)
	if reader == nil {
		origin.Unavailable = "OpenPost cannot read new posts from " + name + " yet."
		return origin
	}
	support := reader.AuthoredPostSupport()
	origin.Metered = support.Metered
	switch {
	case !support.Supported:
		origin.Unavailable = support.UnavailableReason
		if origin.Unavailable == "" {
			origin.Unavailable = "OpenPost cannot read new posts from " + name + "."
		}
	case support.Metered && !budget:
		origin.Unavailable = "This server has no budget for reading posts from " + name + ", which charges for each one."
	case missesPermission(account, support):
		origin.Unavailable = reconnectSentence(account)
	default:
		origin.Available, origin.Typical = true, "minutes"
		origin.ReviewRequired, origin.Note = support.NeedsReview, support.Note
		if support.MinInterval >= time.Hour {
			origin.Typical = "hours"
		}
	}
	return origin
}

func missesPermission(account models.SocialAccount, support platform.AuthoredPostSupport) bool {
	return account.PublishingConnectionID == "" && len(platform.MissingAnalyticsScopes(account.GrantedScopes, support.RequiredScopes)) > 0
}

func accountLabel(account models.SocialAccount) string {
	name := capabilities.ProviderDisplayName(account.Platform)
	if handle := strings.TrimPrefix(strings.TrimSpace(account.AccountUsername), "@"); handle != "" {
		return name + " (@" + handle + ")"
	}
	return name
}

func reconnectSentence(account models.SocialAccount) string {
	return "Reconnect " + accountLabel(account) + " so OpenPost can read its new posts."
}

// xBudget reports whether this server pays for reading X at all.
func (s *Service) xBudget(ctx context.Context, workspaceID string) (bool, error) {
	if s.costs == nil {
		return false, nil
	}
	summaries, err := s.costs.SnapshotProviderCosts(ctx, workspaceID, s.now())
	if err != nil {
		return false, err
	}
	for _, summary := range summaries {
		if summary.Provider == usage.ProviderX && summary.BudgetMicrousd > 0 {
			return true, nil
		}
	}
	return false, nil
}

// readThread asks for one post with the author's own replies.
func (s *Service) readThread(ctx context.Context, account models.SocialAccount, postID string) (platform.AuthoredPostPage, error) {
	return s.read(ctx, account, meteredThreadPosts, func(reader platform.AuthoredPostReader, token string, input platform.AuthoredPostRequest) (platform.AuthoredPostPage, error) {
		return reader.ReadAuthoredThread(ctx, token, input, postID)
	})
}

// read checks the connection, holds the cost of a metered read and settles it
// with what the network returned.
func (s *Service) read(ctx context.Context, account models.SocialAccount, meteredPosts int, ask func(platform.AuthoredPostReader, string, platform.AuthoredPostRequest) (platform.AuthoredPostPage, error)) (platform.AuthoredPostPage, error) {
	reader := s.reader(ctx, account)
	if reader == nil {
		return platform.AuthoredPostPage{}, platform.NewNativePostError(platform.NativePostUnsupported, "", 0)
	}
	support := reader.AuthoredPostSupport()
	if !support.Supported {
		return platform.AuthoredPostPage{}, platform.NewNativePostError(platform.NativePostUnsupported, "", 0)
	}
	if !account.IsActive || missesPermission(account, support) {
		return platform.AuthoredPostPage{}, platform.NewNativePostError(platform.NativePostPermissionRequired, "", 0)
	}
	token := ""
	if account.PublishingConnectionID == "" {
		var err error
		if token, err = s.tokens.GetValidAccessToken(ctx, account.ID); err != nil {
			if s.connectionEnded(ctx, account.ID) {
				err = platform.NewNativePostError(platform.NativePostPermissionRequired, "", 0)
			}
			return platform.AuthoredPostPage{}, err
		}
	}
	input := platform.AuthoredPostRequest{AccountID: account.AccountID, AccountHandle: account.AccountUsername, InstanceURL: account.InstanceURL}
	if !support.Metered {
		return ask(reader, token, input)
	}
	input.MaxPosts = meteredPosts
	settle, err := s.reserve(ctx, account.WorkspaceID, int64(meteredPosts))
	if err != nil {
		return platform.AuthoredPostPage{}, err
	}
	page, err := ask(reader, token, input)
	settle(page, err)
	return page, err
}

// connectionEnded separates a connection that needs its person from one that
// could not be refreshed just now.
func (s *Service) connectionEnded(ctx context.Context, accountID string) bool {
	account := models.SocialAccount{ID: accountID}
	if err := s.db.NewSelect().Model(&account).Column("id", "is_active", "preflight_failure", "oauth_grant_id", "workspace_id").WherePK().Scan(ctx); err != nil {
		return false
	}
	if !account.IsActive || account.PreflightFailure == "auth_expired" {
		return true
	}
	revoked, err := s.db.NewSelect().Model((*models.OAuthGrant)(nil)).Where("id = ? AND revoked_at IS NOT NULL", account.OAuthGrantID).Exists(ctx)
	return err == nil && revoked
}

func (s *Service) reserve(ctx context.Context, workspaceID string, posts int64) (func(platform.AuthoredPostPage, error), error) {
	if s.costs == nil {
		return nil, errBudgetUsed
	}
	key := "crosspost:" + uuid.NewString()
	occurred := s.now()
	event := func(operation, suffix string, units int64) usage.ProviderCostEventInput {
		return usage.ProviderCostEventInput{
			WorkspaceID: workspaceID, Provider: usage.ProviderX, Operation: operation,
			OperationKey: key + suffix, Units: units, OccurredAt: occurred,
		}
	}
	reserved, err := s.costs.ReserveProviderCost(ctx, event(usage.XOperationPostRead, "", posts))
	if errors.Is(err, usage.ErrProviderCostBudgetExceeded) {
		return nil, errBudgetUsed
	}
	if err != nil {
		return nil, err
	}
	if !reserved.Enabled || !reserved.Reserved || reserved.CostMicrousd <= 0 {
		return nil, errBudgetUsed
	}
	return func(page platform.AuthoredPostPage, readErr error) {
		settleCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if chargeUnknown(readErr) {
			if err := s.costs.MarkProviderCostUnknown(settleCtx, key); err != nil {
				slog.WarnContext(ctx, "Cost of a read stays open", "error", err)
			}
			return
		}
		// The reservation covered the most this read could return. What it did
		// return replaces it.
		err := s.costs.ReleaseProviderCost(settleCtx, key)
		for _, charge := range []struct {
			operation, suffix string
			units             int
		}{
			{usage.XOperationPostRead, ":posts", page.BilledPosts},
			{usage.XOperationMediaRead, ":media", page.BilledMedia},
			{usage.XOperationUserRead, ":users", page.BilledUsers},
		} {
			if charge.units > 0 {
				_, recordErr := s.costs.RecordProviderCost(settleCtx, event(charge.operation, charge.suffix, int64(charge.units)))
				err = errors.Join(err, recordErr)
			}
		}
		if err != nil {
			slog.WarnContext(ctx, "Cost of a read could not be recorded", "error", err)
		}
	}, nil
}

// chargeUnknown reports a failure that leaves open whether the network
// charged for the request.
func chargeUnknown(err error) bool {
	if err == nil || errors.Is(err, platform.ErrAuthoredPostGone) {
		return false
	}
	var known *platform.NativePostError
	return !errors.As(err, &known) || known.Status == platform.NativePostFailed
}

// budgetSentence says when reading starts again: the budget is monthly.
func budgetSentence(now time.Time) string {
	next := usage.MonthStart(now).AddDate(0, 1, 0)
	return "This workspace used its monthly X budget. Copying starts again on " + next.Format("2 January") + "."
}

// randomJitter spreads checks over a tenth of their interval, so accounts
// connected together do not stay in step.
func randomJitter(interval time.Duration) time.Duration {
	if interval < 10 {
		return 0
	}
	return rand.N(interval / 10)
}
