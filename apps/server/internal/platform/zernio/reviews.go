package zernio

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/platform"
)

type review struct {
	ID, AccountID, Platform, Text string
	CreatedAt, UpdatedAt          time.Time
	Rating                        *int
	Reviewer                      struct {
		Name        string
		IsAnonymous bool
	}
	HasReply bool
	Reply    *struct {
		Text      string
		UpdatedAt time.Time
	}
}

func (f *Features) AccountActivitySupport() []platform.AccountActivitySupport {
	if f.state.Comments != "" && (f.network == "googlebusiness" || f.network == "facebook") {
		return []platform.AccountActivitySupport{{Feed: "reviews"}}
	}
	return nil
}

func (f *Features) reviewID(id string) bool {
	remote, ok := strings.CutPrefix(id, f.account+":")
	return ok && socialIdentifier.MatchString(remote)
}

func (f *Features) projectReview(r review) (platform.AccountActivityItem, error) {
	if !f.matches(r.AccountID, r.Platform) || !f.reviewID(r.ID) || r.HasReply != (r.Reply != nil) || r.CreatedAt.IsZero() {
		return platform.AccountActivityItem{}, errResponse
	}
	subject := &inboxactivity.ReviewContext{Stars: r.Rating, Anonymous: r.Reviewer.IsAnonymous}
	if r.Reply != nil {
		// Zernio returns the owner's reply without Google's moderation status.
		subject.OwnerReply = &inboxactivity.ReviewReply{Text: r.Reply.Text, UpdatedAt: r.Reply.UpdatedAt, State: "UNAVAILABLE"}
	}
	if r.UpdatedAt.IsZero() {
		r.UpdatedAt = r.CreatedAt
	}
	return platform.AccountActivityItem{Kind: "review", ObservedAt: r.UpdatedAt,
		Comment: platform.Comment{ID: r.ID, AuthorName: r.Reviewer.Name, Text: r.Text, CreatedAt: r.CreatedAt.Format(time.RFC3339Nano), UpdatedAt: r.UpdatedAt.Format(time.RFC3339Nano), CanReply: f.state.Comments == write},
		Subject: inboxactivity.EngagementSubject{Kind: "review", RemoteID: r.ID, Review: subject},
	}, nil
}

func (f *Features) ListAccountActivity(ctx context.Context, _ string, account string, input platform.AccountActivityRequest) (platform.AccountActivityPage, error) {
	var result platform.AccountActivityPage
	if input.Feed != "reviews" || account != f.user || len(f.AccountActivitySupport()) == 0 {
		return result, ErrForbidden
	}
	q := url.Values{"accountId": {f.account}, "limit": {"50"}}
	if input.Cursor != "" {
		q.Set("cursor", input.Cursor)
	}
	var page struct {
		Data       []review
		Pagination *pagination
	}
	if err := f.get(ctx, "/reviews?"+q.Encode(), &page); err != nil {
		return result, err
	}
	if page.Data == nil || page.Pagination == nil || !page.Pagination.valid(input.Cursor) {
		return result, errResponse
	}
	for _, r := range page.Data {
		item, err := f.projectReview(r)
		if err != nil {
			return platform.AccountActivityPage{}, err
		}
		result.Items = append(result.Items, item)
	}
	result.NextCursor = page.Pagination.NextCursor
	return result, nil
}

func (f *Features) review(ctx context.Context, method, account, id string, payload any) (platform.AccountActivityItem, error) {
	var result platform.AccountActivityItem
	if account != f.user || !f.reviewID(id) || len(f.AccountActivitySupport()) == 0 {
		return result, ErrForbidden
	}
	path := "/reviews/" + url.PathEscape(id)
	if method != http.MethodGet {
		if f.state.Comments != write || platform.WriteKey(ctx) == "" {
			return result, ErrForbidden
		}
		path += "/replies"
	}
	var remote review
	if err := f.call(ctx, method, path, payload, &remote); err != nil {
		return result, err
	}
	if remote.ID != id {
		return result, errResponse
	}
	return f.projectReview(remote)
}

func (f *Features) GetReview(ctx context.Context, _ string, account, id string) (platform.AccountActivityItem, error) {
	return f.review(ctx, http.MethodGet, account, id, nil)
}

// The review worker only releases a pending write for a definite rejection.
// Keep the original sentinel for the caller and leave uncertain errors intact.
func reviewWriteError(err error) error {
	switch {
	case errors.Is(err, ErrUnauthorized):
		return errors.Join(err, platform.NewHTTPError(http.StatusUnauthorized, nil, nil))
	case errors.Is(err, ErrForbidden):
		return errors.Join(err, platform.NewHTTPError(http.StatusForbidden, nil, nil))
	default:
		return err
	}
}

func (f *Features) SetReviewReply(ctx context.Context, _ string, account, id, text string) (inboxactivity.ReviewReply, error) {
	r, err := f.review(ctx, http.MethodPost, account, id, map[string]string{"text": text})
	if err != nil {
		return inboxactivity.ReviewReply{}, reviewWriteError(err)
	}
	reply := r.Subject.Review.OwnerReply
	if reply == nil || reply.Text != text {
		return inboxactivity.ReviewReply{}, errResponse
	}
	return *reply, nil
}

func (f *Features) DeleteReviewReply(ctx context.Context, _ string, account, id string) error {
	if f.network != "googlebusiness" {
		return reviewWriteError(ErrForbidden)
	}
	r, err := f.review(ctx, http.MethodDelete, account, id, nil)
	if err != nil {
		return reviewWriteError(err)
	}
	if r.Subject.Review.OwnerReply != nil {
		return errResponse
	}
	return nil
}
