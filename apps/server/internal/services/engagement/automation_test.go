package engagement

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/stretchr/testify/require"
)

type campaignProvider struct {
	moderationProvider
	private, public int
	onPrivate       func()
	privateErr      error
}

func (*campaignProvider) EngagementSupport() platform.EngagementSupport {
	return platform.EngagementSupport{Enabled: true, CanReply: true, RequiredScopes: []string{"instagram_manage_comments"}}
}
func (p *campaignProvider) ReplyPrivatelyToComment(context.Context, string, string, string, string) (string, error) {
	p.private++
	if p.onPrivate != nil {
		p.onPrivate()
	}
	if p.privateErr != nil {
		return "", p.privateErr
	}
	return "dm-1", nil
}
func (p *campaignProvider) ReplyToComment(context.Context, string, string, string, string) (string, error) {
	p.public++
	return "ack-1", nil
}
func campaignTest(t *testing.T) (*Service, AutomationReplyRequest, *campaignProvider) {
	t.Helper()
	s := admissionTestService(t)
	s.SetAutomationRunStopper(workflows.NewService(s.db, nil, nil).CancelCommentReplyRuns)
	now := time.Now().UTC()
	_, featureErr := s.db.NewInsert().Model(&models.AccountFeature{SocialAccountID: "a", WorkspaceID: "w", Feature: "engagement", Enabled: true, DecidedAt: now}).Exec(t.Context())
	require.NoError(t, featureErr)
	_, err := s.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("platform='instagram', granted_scopes='instagram_manage_comments'").Where("id='a'").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.EngagementItem)(nil)).Set("platform='instagram', kind='comment', author_remote_id='reader',conversation_remote_id='sample-reel',remote_created_at=?", now).Where("id='c'").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewRaw(`INSERT INTO workflows(id,workspace_id,name,draft_json,created_at,updated_at) VALUES('wf','w','Playbook','{}',?,?)`, now, now).Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewRaw(`INSERT INTO workflow_runs(id,workflow_id,workspace_id,workflow_name,workflow_revision,mode,state,definition_json,authority_json,source_json,remaining_json,created_at,updated_at) VALUES('run','wf','w','Playbook',1,'live','running','{}','{}','{}','[]',?,?)`, now, now).Exec(t.Context())
	require.NoError(t, err)
	provider := &campaignProvider{}
	platformtest.Add(&s.Adapters, "instagram", provider)
	s.tokenSource = moderationTokens{}
	return s, AutomationReplyRequest{Authority: workspaceaccess.StoredAuthority{UserID: "u", WorkspaceID: "w", OrganizationID: "o", AssuredAt: now}, WorkflowID: "wf", RunID: "run", StepID: "send", ItemID: "c", Channel: "private", Body: "Your playbook: https://example.test/book", Delivery: "automatic"}, provider
}
func completeCampaignJob(t *testing.T, s *Service, id string) {
	t.Helper()
	var job models.Job
	require.NoError(t, s.db.NewSelect().Model(&job).Where("id=?", id).Scan(t.Context()))
	var input engagementActionJob
	require.NoError(t, json.Unmarshal([]byte(job.Payload), &input))
	require.NoError(t, s.performEngagementAction(t.Context(), input))
	_, err := s.db.NewUpdate().Model(&job).Set("status='completed'").WherePK().Exec(t.Context())
	require.NoError(t, err)
}
func TestCommentCampaignPrivateSendReceiptDoesNotResend(t *testing.T) {
	t.Parallel()
	s, in, p := campaignTest(t)
	reply, err := s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	require.Equal(t, "sending", reply.State)
	replay, err := s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	require.Equal(t, reply.JobID, replay.JobID)
	completeCampaignJob(t, s, reply.JobID)
	reply, err = s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	require.Equal(t, "sent", reply.State)
	require.Equal(t, 1, p.private)
	require.Zero(t, p.public)
}

func TestCommentCampaignFailedPrivateReplyNeverQueuesAcknowledgement(t *testing.T) {
	t.Parallel()
	s, in, p := campaignTest(t)
	reply, err := s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.Job)(nil)).Set("status='failed', last_error='uncertain provider outcome'").Where("id=?", reply.JobID).Exec(t.Context())
	require.NoError(t, err)
	reply, err = s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	require.Equal(t, "failed", reply.State)
	require.Zero(t, p.public)
}

// The network may hold a reply it never confirmed. The workflow stops there,
// keeps saying so, and neither sends it again nor goes on as if it was sent.
func TestCommentCampaignUnknownReplyIsNotAFailureAndIsNeverResent(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		err   error
		state string
	}{
		"answer lost":  {errors.New("connection reset"), "unconfirmed"},
		"server error": {&platform.HTTPError{StatusCode: http.StatusBadGateway}, "unconfirmed"},
		"refused":      {&platform.HTTPError{StatusCode: http.StatusBadRequest}, "failed"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, in, p := campaignTest(t)
			p.privateErr = tc.err
			reply, err := s.AdvanceAutomationReply(t.Context(), in)
			require.NoError(t, err)
			require.Error(t, runEngagementJob(t, s, reply.JobID))

			for range 2 {
				reply, err = s.AdvanceAutomationReply(t.Context(), in)
				if tc.state == "unconfirmed" {
					require.ErrorIs(t, err, ErrAutomationReplyUnconfirmed)
				} else {
					require.NoError(t, err)
				}
				require.Equal(t, tc.state, reply.State)
			}
			require.NoError(t, s.StopWorkflowReplies(t.Context(), s.db, in.Authority.WorkspaceID, in.WorkflowID, in.RunID))
			require.NoError(t, s.StopAutomation(t.Context(), Actor{UserID: "u"}, "w", "c"))
			receipts, err := s.AutomationReplies(t.Context(), Actor{UserID: "u"}, "w", "c")
			require.NoError(t, err)
			require.Len(t, receipts, 1)
			require.Equal(t, tc.state, receipts[0].State, "stopping later does not change what happened")
			require.Equal(t, 1, p.private)
			require.Zero(t, p.public)
			jobs, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("type=?", JobTypeEngagementAct).Count(t.Context())
			require.NoError(t, err)
			require.EqualValues(t, 1, jobs)
		})
	}
}

func TestCommentCampaignSeparatePublicStepWaitsForPrivateAcceptance(t *testing.T) {
	t.Parallel()
	s, in, p := campaignTest(t)
	reply, err := s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	completeCampaignJob(t, s, reply.JobID)
	reply, err = s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	require.Equal(t, "sent", reply.State)
	in.Channel = "public"
	in.StepID = "acknowledge"
	in.Body = "Sent!"
	reply, err = s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	require.Equal(t, "sending", reply.State)
	completeCampaignJob(t, s, reply.JobID)
	reply, err = s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	require.Equal(t, "sent", reply.State)
	require.Equal(t, 1, p.private)
	require.Equal(t, 1, p.public)
}

func TestCommentCampaignPrivateReplyIsOncePerPersonPerPost(t *testing.T) {
	t.Parallel()
	s, in, _ := campaignTest(t)
	_, err := s.db.NewUpdate().Model((*models.EngagementItem)(nil)).Set("author_remote_id='reader'").Where("id='c'").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	var item models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&item).Where("id='c'").Scan(t.Context()))
	item.ID = "second"
	item.RemoteID = "second"
	_, err = s.db.NewInsert().Model(&item).Exec(t.Context())
	require.NoError(t, err)
	in.ItemID = "second"
	reply, err := s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	require.Equal(t, "skipped", reply.State)
}

func TestPrivateCommentReplyRequiresStableCommenterAndPost(t *testing.T) {
	t.Parallel()
	for _, field := range []string{"author_remote_id", "conversation_remote_id"} {
		t.Run(field, func(t *testing.T) {
			s, in, p := campaignTest(t)
			_, err := s.db.NewUpdate().Model((*models.EngagementItem)(nil)).Set(field + "=''").Where("id='c'").Exec(t.Context())
			require.NoError(t, err)
			if field == "conversation_remote_id" {
				_, err = s.db.NewUpdate().Model((*models.EngagementItem)(nil)).Set("rendition_id=NULL").Where("id='c'").Exec(t.Context())
				require.NoError(t, err)
			}
			_, err = s.AdvanceAutomationReply(t.Context(), in)
			require.ErrorContains(t, err, "identity is unavailable")
			require.Zero(t, p.private)
		})
	}
}

type campaignWebhookProvider struct {
	campaignProvider
	beforeReturn func()
}

func (p *campaignWebhookProvider) NativePostSupport() platform.NativePostSupport {
	return platform.NativePostSupport{Supported: true}
}

func (p *campaignWebhookProvider) ListNativePosts(context.Context, string, platform.NativePostRequest) (platform.NativePostPage, error) {
	return platform.NativePostPage{}, nil
}

func (p *campaignWebhookProvider) ReadWebhookComment(_ context.Context, _, _, commentID, mediaID string) (platform.Comment, string, error) {
	if p.beforeReturn != nil {
		p.beforeReturn()
	}
	return platform.Comment{ID: commentID, ConversationID: mediaID, AuthorID: "reader", Text: "GRIND please", CanReply: true, CreatedAt: time.Now().UTC().Format(time.RFC3339)}, "https://www.instagram.com/reel/sample/", nil
}
func TestExternalReelCommentUsesCanonicalInboxIdentityAndCurrentGrantFence(t *testing.T) {
	t.Parallel()
	s, _, _ := campaignTest(t)
	provider := &campaignWebhookProvider{}
	platformtest.Add(&s.Adapters, "instagram", provider)
	_, err := s.SetExternalCommentSetting(t.Context(), "w", "a", "u", true)
	require.NoError(t, err)
	event := json.RawMessage(`{"field":"comments","value":{"id":"outside-comment","media":{"id":"outside-reel"}}}`)
	require.NoError(t, s.RefreshFromWebhook(t.Context(), "a", event))
	require.NoError(t, s.RefreshFromWebhook(t.Context(), "a", event))
	var rows []models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&rows).Where("remote_id='outside-comment'").Scan(t.Context()))
	require.Len(t, rows, 1)
	require.Empty(t, rows[0].RenditionID)
	require.Equal(t, "outside-reel", rows[0].ConversationRemoteID)
	require.Contains(t, rows[0].SubjectJSON, "https://www.instagram.com/reel/sample/")
	provider.beforeReturn = func() {
		_, err := s.db.NewUpdate().Model((*models.AccountFeature)(nil)).Set("decided_at=?", time.Now().UTC().Add(time.Minute)).Where("social_account_id='a' AND feature='engagement'").Exec(t.Context())
		require.NoError(t, err)
	}
	err = s.RefreshFromWebhook(t.Context(), "a", json.RawMessage(`{"field":"comments","value":{"id":"changed-grant-comment","media":{"id":"outside-reel"}}}`))
	require.ErrorIs(t, err, errActivityChanged)
	count, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("remote_id='changed-grant-comment'").Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
}

func TestAcceptedPrivateReplyRemainsSentAfterTakeoverDuringProviderCall(t *testing.T) {
	t.Parallel()
	s, in, p := campaignTest(t)
	reply, err := s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	p.onPrivate = func() { require.NoError(t, s.StopAutomation(t.Context(), Actor{UserID: "u"}, "w", "c")) }
	completeCampaignJob(t, s, reply.JobID)
	receipts, err := s.AutomationReplies(t.Context(), Actor{UserID: "u"}, "w", "c")
	require.NoError(t, err)
	require.Len(t, receipts, 1)
	require.Equal(t, "sent", receipts[0].State)
	var state string
	require.NoError(t, s.db.NewSelect().Table("workflow_runs").Column("state").Where("id='run'").Scan(t.Context(), &state))
	require.Equal(t, "cancelled", state)
	require.Zero(t, p.public)
}

func TestTakeoverAfterPrivateAcceptanceCancelsRemainingWorkflow(t *testing.T) {
	t.Parallel()
	s, in, _ := campaignTest(t)
	reply, err := s.AdvanceAutomationReply(t.Context(), in)
	require.NoError(t, err)
	completeCampaignJob(t, s, reply.JobID)
	require.NoError(t, s.StopAutomation(t.Context(), Actor{UserID: "u"}, "w", "c"))
	var state string
	require.NoError(t, s.db.NewSelect().Table("workflow_runs").Column("state").Where("id='run'").Scan(t.Context(), &state))
	require.Equal(t, "cancelled", state)
	receipts, err := s.AutomationReplies(t.Context(), Actor{UserID: "u"}, "w", "c")
	require.NoError(t, err)
	require.Equal(t, "sent", receipts[0].State)
}

func TestStoredWorkAutomationRule(t *testing.T) {
	t.Parallel()
	authoritytest.StoredWork(t, func(t *testing.T, change authoritytest.Change) {
		s, in, provider := campaignTest(t)
		actor, apply := change.Submitter(t, s.db, "u", "w", "a")
		in.Authority = actor.WorkSnapshot("w", workspaceaccess.Decision{OrganizationID: "o"}, time.Now().UTC())
		apply()
		reply, err := s.AdvanceAutomationReply(t.Context(), in)
		if change.Allowed {
			require.NoError(t, err)
			require.Equal(t, "sending", reply.State)
			completeCampaignJob(t, s, reply.JobID)
			require.Equal(t, 1, provider.private)
		} else {
			require.ErrorIs(t, err, ErrAccessDenied)
			require.Empty(t, reply.JobID)
		}
	})
}
