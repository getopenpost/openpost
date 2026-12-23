package engagement

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/stretchr/testify/require"
)

type refusingReplyProvider struct {
	moderationProvider
	err error
}

func (p *refusingReplyProvider) ReplyToComment(context.Context, string, string, string, string) (string, error) {
	p.calls++
	if p.err != nil {
		return "", p.err
	}
	return "remote-reply", nil
}

// sendReply queues a reply and runs its job once, leaving the job as the worker would.
func sendReply(t *testing.T, s *Service, message, operation string) string {
	t.Helper()
	id, err := s.QueueEngagementActionReceipt(t.Context(), Actor{UserID: "u"}, "c", "reply", message, operation)
	require.NoError(t, err)
	var job models.Job
	require.NoError(t, s.db.NewSelect().Model(&job).Where("id=?", id).Scan(t.Context()))
	job.Status, job.Attempts, job.LockedAt = "processing", 1, time.Now().UTC()
	_, err = s.db.NewUpdate().Model(&job).Column("status", "attempts", "locked_at").WherePK().Exec(t.Context())
	require.NoError(t, err)
	status := "completed"
	if s.HandleJob(providerwrite.WithJobExecution(t.Context(), job.ID, 1, job.LockedAt), job.Type, job.Payload) != nil {
		status = "failed"
	}
	_, err = s.db.NewUpdate().Model((*models.Job)(nil)).Set("status=?", status).Where("id=?", id).Exec(t.Context())
	require.NoError(t, err)
	return id
}

func unresolvedReply(t *testing.T, s *Service) *UnresolvedReply {
	t.Helper()
	detail, err := s.GetEngagement(t.Context(), Actor{UserID: "u"}, "w", "c")
	require.NoError(t, err)
	return detail.UnresolvedReply
}

func TestDetailReturnsTheReplyThatWasNotSentAndWhy(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		err           error
		state, reason string
	}{
		"refused":      {&platform.HTTPError{StatusCode: http.StatusForbidden}, "not_sent", "rejected"},
		"signed out":   {&platform.HTTPError{StatusCode: http.StatusUnauthorized}, "not_sent", "sign_in"},
		"rate limited": {&platform.HTTPError{StatusCode: http.StatusTooManyRequests}, "not_sent", "rate_limited"},
		"server error": {&platform.HTTPError{StatusCode: http.StatusBadGateway}, "unconfirmed", "unknown"},
		"lost answer":  {errors.New("connection reset"), "unconfirmed", "unknown"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := admissionTestService(t)
			s.tokenSource = moderationTokens{}
			provider := &refusingReplyProvider{err: test.err}
			s.SetProvider("bluesky", provider)
			require.Nil(t, unresolvedReply(t, s))

			id := sendReply(t, s, "Yes, it is yours.", "first")
			require.Equal(t, 1, provider.calls)
			reply := unresolvedReply(t, s)
			require.NotNil(t, reply)
			require.Equal(t, id, reply.JobID)
			require.Equal(t, "Yes, it is yours.", reply.Body)
			require.Equal(t, test.state, reply.State)
			require.Equal(t, test.reason, reply.Reason)

			// A reply that goes out settles it.
			provider.err = nil
			sendReply(t, s, "Yes, it is yours.", "second")
			require.Equal(t, 2, provider.calls)
			require.Nil(t, unresolvedReply(t, s))
		})
	}
}

func TestDetailReturnsAReplyThatStoppedBeforeTheNetwork(t *testing.T) {
	t.Parallel()
	s := admissionTestService(t)
	sendReply(t, s, "Come by on Saturday.", "no-provider")
	reply := unresolvedReply(t, s)
	require.NotNil(t, reply)
	require.Equal(t, "not_sent", reply.State)
	require.Equal(t, "not_started", reply.Reason)
}

func TestUnresolvedReplyIsHiddenFromPeopleWhoCannotReply(t *testing.T) {
	t.Parallel()
	s := admissionTestService(t)
	s.tokenSource = moderationTokens{}
	s.SetProvider("bluesky", &refusingReplyProvider{err: &platform.HTTPError{StatusCode: http.StatusForbidden}})
	sendReply(t, s, "Private until sent.", "viewer")
	require.NotNil(t, unresolvedReply(t, s))
	_, err := s.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role=?", models.WorkspaceRoleViewer).Where("workspace_id='w' AND user_id='u'").Exec(t.Context())
	require.NoError(t, err)
	require.Nil(t, unresolvedReply(t, s))
}

func TestCollectionSettlesAnUnconfirmedReplyButNotARefusedOne(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		err     error
		settled bool
	}{
		"unconfirmed": {errors.New("connection reset"), true},
		"refused":     {&platform.HTTPError{StatusCode: http.StatusForbidden}, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := admissionTestService(t)
			s.tokenSource = moderationTokens{}
			s.SetProvider("bluesky", &refusingReplyProvider{err: test.err})
			sendReply(t, s, "Yes, it is yours.", "first")
			_, err := s.db.NewUpdate().Model((*models.EngagementItem)(nil)).Set("replied_at=?", time.Now().UTC().Add(time.Minute)).Where("id='c'").Exec(t.Context())
			require.NoError(t, err)
			require.Equal(t, test.settled, unresolvedReply(t, s) == nil)
		})
	}
}
