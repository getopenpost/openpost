package engagement

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/stretchr/testify/require"
)

const reviewLocation = "accounts/123/locations/456"
const reviewName = reviewLocation + "/reviews/customer"

type reviewProvider struct {
	platform.Adapter

	reply                  *inboxactivity.ReviewReply
	listingReply           *inboxactivity.ReviewReply
	ambiguous              bool
	writeErr               error
	afterWrite             func()
	getErr                 error
	getReview              func(name string) (platform.AccountActivityItem, error)
	writes, deletes, reads int
}

func (*reviewProvider) AccountActivitySupport() []platform.AccountActivitySupport {
	return []platform.AccountActivitySupport{{Feed: "reviews", RequiredScopes: []string{"https://www.googleapis.com/auth/business.manage"}}}
}
func (p *reviewProvider) ListAccountActivity(context.Context, string, string, platform.AccountActivityRequest) (platform.AccountActivityPage, error) {
	if p.listingReply == nil {
		return platform.AccountActivityPage{}, nil
	}
	return platform.AccountActivityPage{Items: []platform.AccountActivityItem{normalizedReview(p.listingReply)}}, nil
}
func (p *reviewProvider) GetReview(_ context.Context, _, _, name string) (platform.AccountActivityItem, error) {
	p.reads++
	if p.getReview != nil {
		return p.getReview(name)
	}
	if p.getErr != nil {
		return platform.AccountActivityItem{}, p.getErr
	}
	return normalizedReview(p.reply), nil
}
func (p *reviewProvider) SetReviewReply(_ context.Context, _, _, _, message string) (inboxactivity.ReviewReply, error) {
	p.writes++
	if p.afterWrite != nil {
		p.afterWrite()
	}
	if p.writeErr != nil {
		return inboxactivity.ReviewReply{}, p.writeErr
	}
	p.reply = &inboxactivity.ReviewReply{Text: message, State: "PENDING", UpdatedAt: time.Now().UTC()}
	if p.ambiguous {
		return inboxactivity.ReviewReply{}, fmt.Errorf("connection dropped after Google accepted the reply")
	}
	return *p.reply, nil
}
func (p *reviewProvider) DeleteReviewReply(context.Context, string, string, string) error {
	p.deletes++
	p.reply = nil
	return nil
}

func normalizedReview(reply *inboxactivity.ReviewReply) platform.AccountActivityItem {
	stars := 5
	return platform.AccountActivityItem{Kind: "review", ObservedAt: time.Now().UTC(),
		Comment: platform.Comment{ID: reviewName, Text: "Customer review", CanReply: true},
		Subject: inboxactivity.EngagementSubject{Kind: "review", RemoteID: reviewName, Review: &inboxactivity.ReviewContext{Stars: &stars, Anonymous: true, OwnerReply: reply}}}
}

func reviewTestService(t *testing.T) (*Service, *reviewProvider) {
	t.Helper()
	s := admissionTestService(t)
	s.tokenSource = moderationTokens{}
	_, err := s.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("platform='googlebusiness'").Set("account_id=?", reviewLocation).Set("granted_scopes=?", "https://www.googleapis.com/auth/business.manage").Where("id='a'").Exec(t.Context())
	require.NoError(t, err)
	remote := normalizedReview(nil)
	subject, err := json.Marshal(remote.Subject)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.EngagementItem{ID: "review", WorkspaceID: "w", SocialAccountID: "a", Platform: "googlebusiness", Kind: "review", RemoteID: reviewName, SubjectJSON: string(subject), Body: remote.Text, CanReply: true, LastSeenAt: time.Now().UTC()}).Exec(t.Context())
	require.NoError(t, err)
	provider := &reviewProvider{}
	platformtest.Add(&s.Adapters, "googlebusiness", provider)
	return s, provider
}

func runReviewAction(t *testing.T, s *Service, jobID string) error {
	t.Helper()
	var job models.Job
	require.NoError(t, s.db.NewSelect().Model(&job).Where("id=?", jobID).Scan(t.Context()))
	job.Status, job.Attempts, job.LockedAt = "processing", job.Attempts+1, time.Now().UTC()
	_, err := s.db.NewUpdate().Model(&job).Column("status", "attempts", "locked_at").WherePK().Exec(t.Context())
	require.NoError(t, err)
	return s.HandleJob(providerwrite.WithJobExecution(t.Context(), job.ID, job.Attempts, job.LockedAt), job.Type, job.Payload)
}

func TestReviewReconciliationCanRecordAnAcceptedWriteAfterActorRoleChanges(t *testing.T) {
	s, provider := reviewTestService(t)
	provider.ambiguous = true
	job, err := s.QueueEngagementActionReceipt(t.Context(), Actor{UserID: "u"}, "review", "reply", "Thanks", "role-change")
	require.NoError(t, err)
	err = runReviewAction(t, s, job)
	_, pending := providerwrite.IsPending(err)
	require.True(t, pending)
	_, err = s.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role=?", models.WorkspaceRoleViewer).Where("workspace_id='w' AND user_id='u'").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("reconcile_after=?", time.Now().UTC().Add(-time.Minute)).Where("operation_id=?", "engagement-review:"+job).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, runReviewAction(t, s, job))
	require.Equal(t, 1, provider.writes)
	detail, err := s.GetEngagement(t.Context(), Actor{UserID: "u"}, "w", "review")
	require.NoError(t, err)
	require.Equal(t, "Thanks", detail.Item.Subject.Review.OwnerReply.Text)
}

func TestReviewReplyIsRefusedOnlyWithProof(t *testing.T) {
	for _, tc := range []struct {
		name    string
		err     error
		refused bool
	}{
		{"refused", &platform.HTTPError{StatusCode: http.StatusBadRequest}, true},
		{"too large", &platform.HTTPError{StatusCode: http.StatusRequestEntityTooLarge}, true},
		{"server error", &platform.HTTPError{StatusCode: http.StatusBadGateway}, false},
		{"error about something after the write", platform.NotAboutWrite(&platform.HTTPError{StatusCode: http.StatusNotFound}), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, provider := reviewTestService(t)
			provider.writeErr = tc.err
			actor := Actor{UserID: "u"}
			job, err := s.QueueEngagementActionReceipt(t.Context(), actor, "review", "reply", "Thanks", "first")
			require.NoError(t, err)
			err = runReviewAction(t, s, job)
			require.Error(t, err)
			_, pending := providerwrite.IsPending(err)
			require.Equal(t, !tc.refused, pending, "%v", err)
			var attempt models.ProviderWriteAttempt
			require.NoError(t, s.db.NewSelect().Model(&attempt).Where("operation_id=?", "engagement-review:"+job).Scan(t.Context()))
			require.Equal(t, tc.refused, attempt.Status == providerwrite.StatusDefiniteFailure)

			_, err = s.QueueEngagementActionReceipt(t.Context(), actor, "review", "reply", "Thanks again", "second")
			if tc.refused {
				require.NoError(t, err)
			} else {
				require.ErrorIs(t, err, ErrReviewReplyBusy)
			}
			require.Equal(t, 1, provider.writes)
		})
	}
}

// Checking stops after a day. A reply nobody checks any more must not block
// the next one, which replaces it.
func TestReviewReplyWhoseChecksRanOutAllowsANewOne(t *testing.T) {
	s, provider := reviewTestService(t)
	provider.writeErr = fmt.Errorf("connection dropped")
	actor := Actor{UserID: "u"}
	job, err := s.QueueEngagementActionReceipt(t.Context(), actor, "review", "reply", "Thanks", "first")
	require.NoError(t, err)
	require.Error(t, runReviewAction(t, s, job))
	long := time.Now().UTC().Add(-48 * time.Hour)
	_, err = s.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("sending_started_at=?", long).Set("reconcile_after=?", long).Where("operation_id=?", "engagement-review:"+job).Exec(t.Context())
	require.NoError(t, err)
	require.ErrorIs(t, runReviewAction(t, s, job), providerwrite.ErrReconciliationExpired)
	require.Equal(t, 1, provider.writes)

	provider.writeErr = nil
	next, err := s.QueueEngagementActionReceipt(t.Context(), actor, "review", "reply", "Thanks again", "second")
	require.NoError(t, err)
	require.NoError(t, runReviewAction(t, s, next))
	require.Equal(t, 2, provider.writes)
}

func TestUnsentReviewReplyHonorsRoleRevocationAndAllowsANewIntent(t *testing.T) {
	s, provider := reviewTestService(t)
	job, err := s.QueueEngagementActionReceipt(t.Context(), Actor{UserID: "u"}, "review", "reply", "Old intent", "old")
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role=?", models.WorkspaceRoleViewer).Where("workspace_id='w' AND user_id='u'").Exec(t.Context())
	require.NoError(t, err)
	require.ErrorIs(t, runReviewAction(t, s, job), ErrAccessDenied)
	require.Zero(t, provider.writes)
	_, err = s.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role=?", models.WorkspaceRoleAdmin).Where("workspace_id='w' AND user_id='u'").Exec(t.Context())
	require.NoError(t, err)
	next, err := s.QueueEngagementActionReceipt(t.Context(), Actor{UserID: "u"}, "review", "reply", "New intent", "new")
	require.NoError(t, err)
	require.NoError(t, runReviewAction(t, s, next))
	require.Equal(t, 1, provider.writes)
}

func TestAcceptedReviewReplySurvivesStaleListingOnlyDuringPropagation(t *testing.T) {
	s, provider := reviewTestService(t)
	actor := Actor{UserID: "u"}
	job, err := s.QueueEngagementActionReceipt(t.Context(), actor, "review", "reply", "New reply", "new-reply")
	require.NoError(t, err)
	require.NoError(t, runReviewAction(t, s, job))
	provider.listingReply = &inboxactivity.ReviewReply{Text: "Old reply", State: "APPROVED"}
	sync := accountActivityReceipt(t, s)
	executeAccountActivity(t, s, sync)
	detail, err := s.GetEngagement(t.Context(), actor, "w", "review")
	require.NoError(t, err)
	require.Equal(t, "New reply", detail.Item.Subject.Review.OwnerReply.Text)
	_, err = s.db.NewUpdate().Model((*models.EngagementItem)(nil)).Set("review_reply_written_at=?", time.Now().UTC().Add(-3*time.Minute)).Where("id='review'").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.Job)(nil)).Set("status='completed'").Where("id=?", sync.ID).Exec(t.Context())
	require.NoError(t, err)
	executeAccountActivity(t, s, accountActivityReceipt(t, s))
	detail, err = s.GetEngagement(t.Context(), actor, "w", "review")
	require.NoError(t, err)
	require.Equal(t, "Old reply", detail.Item.Subject.Review.OwnerReply.Text, "later provider edits remain authoritative")
}

func TestReviewRecheckIsolatesPerReviewFailureAndKeepsAccountErrors(t *testing.T) {
	t.Parallel()
	reviewItem := func(name string, reply *inboxactivity.ReviewReply) platform.AccountActivityItem {
		item := normalizedReview(reply)
		item.ID = name
		item.Subject.RemoteID = name
		return item
	}
	seedDueReviews := func(t *testing.T, s *Service, now time.Time) (string, string) {
		t.Helper()
		first := reviewLocation + "/reviews/first"
		second := reviewLocation + "/reviews/second"
		for index, row := range []struct {
			id, name string
			checkAt  time.Time
		}{
			{"review-1", first, now.Add(-20 * time.Minute)},
			{"review-2", second, now.Add(-10 * time.Minute)},
		} {
			remote := reviewItem(row.name, &inboxactivity.ReviewReply{Text: "Pending", State: "PENDING"})
			subject, err := json.Marshal(remote.Subject)
			require.NoError(t, err)
			_, err = s.db.NewInsert().Model(&models.EngagementItem{
				ID: row.id, WorkspaceID: "w", SocialAccountID: "a", Platform: "googlebusiness",
				Kind: "review", RemoteID: row.name, SubjectJSON: string(subject), Body: remote.Text,
				CanReply: true, ReviewReplyCheckAt: row.checkAt, LastSeenAt: now.Add(-time.Hour),
			}).Exec(t.Context())
			require.NoError(t, err, index)
		}
		return first, second
	}

	for _, status := range []int{http.StatusNotFound, http.StatusForbidden} {
		t.Run(fmt.Sprintf("per_review_%d", status), func(t *testing.T) {
			t.Parallel()
			s, provider := reviewTestService(t)
			now := time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)
			s.now = func() time.Time { return now }
			first, second := seedDueReviews(t, s, now)
			provider.getReview = func(name string) (platform.AccountActivityItem, error) {
				if name == first {
					return platform.AccountActivityItem{}, &platform.HTTPError{StatusCode: status}
				}
				return reviewItem(second, &inboxactivity.ReviewReply{Text: "Approved", State: "APPROVED"}), nil
			}

			executeAccountActivity(t, s, accountActivityReceipt(t, s))

			var feedState models.EngagementAccountSyncState
			require.NoError(t, s.db.NewSelect().Model(&feedState).Where("social_account_id='a' AND feed='reviews'").Scan(t.Context()))
			require.Equal(t, "ok", feedState.Status, "one review lookup failure must not fail the reviews feed")

			var failedItem models.EngagementItem
			require.NoError(t, s.db.NewSelect().Model(&failedItem).Where("id='review-1'").Scan(t.Context()))
			require.True(t, failedItem.DeletedAt.IsZero(), "a failed lookup must never mark a review deleted")
			require.True(t, failedItem.ReviewReplyCheckAt.After(now), "failed review must move out of the head of the queue")

			detail, err := s.GetEngagement(t.Context(), Actor{UserID: "u"}, "w", "review-2")
			require.NoError(t, err)
			require.Equal(t, "APPROVED", detail.Item.Subject.Review.OwnerReply.State)
			due, err := s.dueReviewReplies(t.Context(), "a")
			require.NoError(t, err)
			require.Empty(t, due)
		})
	}

	for _, tc := range []struct {
		name           string
		status         int
		expectedStatus string
		expectedReads  int
	}{
		{"revoked_token", http.StatusUnauthorized, "permission_required", 1},
		{"rate_limited", http.StatusTooManyRequests, "rate_limited", 1},
		{"all_forbidden", http.StatusForbidden, "permission_required", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			s, provider := reviewTestService(t)
			now := time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)
			s.now = func() time.Time { return now }
			seedDueReviews(t, s, now)
			provider.getReview = func(string) (platform.AccountActivityItem, error) {
				return platform.AccountActivityItem{}, &platform.HTTPError{StatusCode: tc.status}
			}

			executeAccountActivity(t, s, accountActivityReceipt(t, s))

			require.Equal(t, tc.expectedReads, provider.reads)
			var feedState models.EngagementAccountSyncState
			require.NoError(t, s.db.NewSelect().Model(&feedState).Where("social_account_id='a' AND feed='reviews'").Scan(t.Context()))
			require.Equal(t, tc.expectedStatus, feedState.Status)
		})
	}
}

func TestStoredWorkReviewReply(t *testing.T) {
	t.Parallel()
	authoritytest.StoredWork(t, func(t *testing.T, change authoritytest.Change) {
		s, provider := reviewTestService(t)
		actor, apply := change.Submitter(t, s.db, "u", "w", "a")
		job, err := s.QueueEngagementActionReceipt(t.Context(), actor, "review", "reply", "Thanks", "review")
		require.NoError(t, err)
		apply()
		err = runReviewAction(t, s, job)
		if change.Allowed {
			require.NoError(t, err)
		} else {
			require.ErrorIs(t, err, ErrAccessDenied)
		}
		if change.Allowed {
			require.Equal(t, 1, provider.writes)
		} else {
			require.Zero(t, provider.writes)
		}
	})
}
