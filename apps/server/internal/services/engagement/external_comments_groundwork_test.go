package engagement

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestBackfilledCommentSkipsTriageAndWaitingOnInitialAndRepeatPoll(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	var evalCalls int
	s.SetCommentTriage(commentEvaluator(func(ai.EvaluationRequest) (ai.EvaluationResult, error) {
		evalCalls++
		return triageResult("question", 0.9, 0.01), nil
	}), "fixture")
	require.NoError(t, s.SetTriageEnabled(ctx, actor, "w", true))

	account := models.SocialAccount{ID: "a", WorkspaceID: "w", Platform: "bluesky", AccountID: "remote"}
	subjectRaw, err := json.Marshal(inboxactivity.EngagementSubject{
		Kind:     "comment",
		RemoteID: "ext-post-1",
		URL:      "https://social.example/posts/ext-post-1",
	})
	require.NoError(t, err)

	backfilledComment := platform.Comment{
		ID:             "ext-backfill-1",
		ConversationID: "ext-post-1",
		AuthorID:       "author-1",
		AuthorName:     "Alice",
		Text:           "How much does this cost?",
		CanReply:       true,
		CreatedAt:      now.Add(time.Minute).Format(time.RFC3339),
	}

	var firstItem models.EngagementItem
	var firstIsNew bool
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		firstItem, firstIsNew, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, backfilledComment, string(subjectRaw), true, now.Add(time.Minute))
		return err
	}))
	require.NotEmpty(t, firstItem.ID)
	require.False(t, firstIsNew, "backfilled comments must suppress new-item notifications")

	marked, err := s.db.NewSelect().TableExpr("engagement_item_backfills").Where("engagement_item_id = ?", firstItem.ID).Exists(ctx)
	require.NoError(t, err)
	require.True(t, marked)

	triageJobs, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, triageJobs, "initial backfill must enqueue zero triage jobs")

	// A second poll (even with backfilled=false and edited text) must still enqueue zero triage jobs.
	backfilledComment.Text = "Still wondering how much this costs?"
	var secondIsNew bool
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		_, secondIsNew, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, backfilledComment, string(subjectRaw), false, now.Add(2*time.Minute))
		return err
	}))
	require.False(t, secondIsNew)

	triageJobs, err = s.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, triageJobs, "re-polling a backfilled item must never enqueue triage")
	require.Zero(t, evalCalls)

	// Persist a normal (non-backfilled) comment to verify WaitingItems includes normal items and excludes backfilled items.
	liveComment := platform.Comment{
		ID:             "ext-live-1",
		ConversationID: "ext-post-1",
		AuthorID:       "author-2",
		AuthorName:     "Bob",
		Text:           "When does it ship?",
		CanReply:       true,
		CreatedAt:      now.Add(2 * time.Minute).Format(time.RFC3339),
	}
	var liveItem models.EngagementItem
	var liveIsNew bool
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		liveItem, liveIsNew, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, liveComment, string(subjectRaw), false, now.Add(2*time.Minute))
		return err
	}))
	require.True(t, liveIsNew)

	waiting, total, err := s.ListWaiting(ctx, actor, "w", 50)
	require.NoError(t, err)
	waitingIDs := make([]string, 0, len(waiting))
	for _, w := range waiting {
		waitingIDs = append(waitingIDs, w.ID)
	}
	require.NotContains(t, waitingIDs, firstItem.ID, "backfilled comment must be excluded from WaitingItems")
	require.Contains(t, waitingIDs, liveItem.ID, "non-backfilled comment must appear in WaitingItems")
	require.Equal(t, len(waiting), total)

	// Opt-outs and own-comment takeover must stay active during backfill.
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		_, _, err := s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, platform.Comment{
			ID:        "ext-backfill-stop",
			AuthorID:  "author-optout",
			Text:      "STOP",
			CreatedAt: now.Add(3 * time.Minute).Format(time.RFC3339),
		}, string(subjectRaw), true, now.Add(3*time.Minute))
		if err != nil {
			return err
		}
		_, _, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, platform.Comment{
			ID:        "ext-backfill-our-reply",
			ParentID:  liveComment.ID,
			Text:      "Ships Friday!",
			IsOurs:    true,
			CreatedAt: now.Add(3 * time.Minute).Format(time.RFC3339),
		}, string(subjectRaw), true, now.Add(3*time.Minute))
		return err
	}))

	optedOut, err := s.db.NewSelect().TableExpr("engagement_automation_optouts").
		Where("social_account_id = ? AND author_remote_id = ?", account.ID, "author-optout").Exists(ctx)
	require.NoError(t, err)
	require.True(t, optedOut, "opt-out must still be recorded during backfill")

	var updatedLive models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&updatedLive).Where("id = ?", liveItem.ID).Scan(ctx))
	require.False(t, updatedLive.RepliedAt.IsZero(), "own-comment reconciliation must still mark parent replied during backfill")
}

func TestRenditionlessCommentRequiresRemoteCreatedAtForTriage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	var evalCalls int
	s.SetCommentTriage(commentEvaluator(func(ai.EvaluationRequest) (ai.EvaluationResult, error) {
		evalCalls++
		return triageResult("question", 0.9, 0.01), nil
	}), "fixture")
	require.NoError(t, s.SetTriageEnabled(ctx, actor, "w", true))

	account := models.SocialAccount{ID: "a", WorkspaceID: "w", Platform: "bluesky", AccountID: "remote"}
	var missingTSItem models.EngagementItem
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		missingTSItem, _, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, platform.Comment{
			ID:   "ext-no-ts",
			Text: "Can you help me?",
		}, "", false, now.Add(time.Minute))
		return err
	}))
	require.True(t, missingTSItem.RemoteCreatedAt.IsZero())

	triageJobs, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, triageJobs, "rendition-less comment without RemoteCreatedAt must fail closed for triage")

	// Even if a triage row existed, assessComment (eligibleComment) must exclude it.
	_, fp := commentState(missingTSItem)
	_, err = s.db.ExecContext(ctx, `INSERT INTO engagement_comment_triage (workspace_id, engagement_item_id, content_fingerprint) VALUES (?, ?, ?)`, "w", missingTSItem.ID, fp)
	require.NoError(t, err)
	payload, err := json.Marshal(jobregistry.CommentTriagePayload{WorkspaceID: "w", ItemID: missingTSItem.ID, Fingerprint: fp, Day: now.Format(time.DateOnly)})
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(ctx, jobregistry.TypeEngagementCommentTriage, string(payload)))
	require.Zero(t, evalCalls, "eligibleComment must reject rendition-less comment without remote_created_at")

	// A rendition-less comment WITH a valid RemoteCreatedAt after enabled_at IS triaged.
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		_, _, err := s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, platform.Comment{
			ID:        "ext-with-ts",
			Text:      "Can you help me?",
			CreatedAt: now.Add(time.Minute).Format(time.RFC3339),
		}, "", false, now.Add(time.Minute))
		return err
	}))
	var jobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&jobs).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Scan(ctx))
	require.Len(t, jobs, 1)
	require.NoError(t, s.HandleJob(ctx, jobs[0].Type, jobs[0].Payload))
	require.Equal(t, 1, evalCalls)
}

func TestLongZernioCompositeRemoteIDAndConversationPreserved(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Now().UTC()

	account := models.SocialAccount{ID: "a", WorkspaceID: "w", Platform: "linkedin", AccountID: "remote"}
	longRemoteID := "urn:li:comment:" + strings.Repeat("a", 885)
	longParentID := "urn:li:comment:" + strings.Repeat("b", 885)
	require.Len(t, longRemoteID, 900)
	require.Len(t, longParentID, 900)

	var saved models.EngagementItem
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		saved, _, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, platform.Comment{
			ID:             longRemoteID,
			ParentID:       longParentID,
			ConversationID: "urn:li:share:conv-123",
			Text:           "Long composite ID comment",
			CreatedAt:      now.Format(time.RFC3339),
		}, "", false, now)
		return err
	}))

	var stored models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("id = ?", saved.ID).Scan(ctx))
	require.Equal(t, longRemoteID, stored.RemoteID)
	require.Equal(t, longParentID, stored.ParentRemoteID)
	require.Equal(t, "urn:li:share:conv-123", stored.ConversationRemoteID)

	// A later rendition sync with an empty ConversationID must preserve existing ConversationRemoteID.
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		_, _, err := s.persistEngagementComment(ctx, tx, models.Rendition{ID: "r"}, account, platform.Comment{
			ID:             longRemoteID,
			ParentID:       longParentID,
			ConversationID: "",
			Text:           "Long composite ID comment",
			CreatedAt:      now.Format(time.RFC3339),
		}, now.Add(time.Minute))
		return err
	}))
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("id = ?", saved.ID).Scan(ctx))
	require.Equal(t, "urn:li:share:conv-123", stored.ConversationRemoteID)
	require.Equal(t, "r", stored.RenditionID)
}

func TestPersistWebhookCommentWritesSingleInboxChange(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.notifications = notifications.NewService(s.db)
	s.SetCommentTriage(commentEvaluator(func(ai.EvaluationRequest) (ai.EvaluationResult, error) {
		return triageResult("question", 0.9, 0.01), nil
	}), "fixture")
	require.NoError(t, s.SetTriageEnabled(ctx, actor, "w", true))

	platformtest.Add(&s.Adapters, "instagram", &fakeNativeEngagementProvider{})
	_, err := s.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("platform = 'instagram'").Where("id = 'a'").Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: "a",
		WorkspaceID:     "w",
		Feature:         "engagement",
		Enabled:         true,
		DecidedAt:       now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.SetExternalCommentSetting(ctx, "w", "a", "u", true)
	require.NoError(t, err)

	// Clear any prior inbox_changes (e.g. from SetTriageEnabled).
	_, err = s.db.ExecContext(ctx, "DELETE FROM inbox_changes WHERE workspace_id = 'w'")
	require.NoError(t, err)

	authority, err := s.loadActivityAuthority(ctx, s.db, "a")
	require.NoError(t, err)
	setting, effective, err := s.isExternalCommentsEffective(ctx, s.db, authority.Account)
	require.NoError(t, err)
	require.True(t, effective)

	comment := platform.Comment{
		ID:         "ig-comment-1",
		AuthorID:   "ig-user-1",
		AuthorName: "Nora",
		Text:       "Where can I buy this?",
		CanReply:   true,
		CreatedAt:  now.Add(time.Minute).Format(time.RFC3339),
	}
	require.NoError(t, s.persistExternalWebhookComment(ctx, authority.Account, authority, setting, comment, "https://www.instagram.com/reel/sample/", "ig-post-1"))

	var changeCount int
	require.NoError(t, s.db.NewRaw("SELECT COUNT(*) FROM inbox_changes WHERE workspace_id = 'w'").Scan(ctx, &changeCount))
	require.Equal(t, 1, changeCount, "persistExternalWebhookComment must persist in one atomic saveEngagementItem call")

	var stored models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("social_account_id = 'a' AND remote_id = 'ig-comment-1'").Scan(ctx))
	require.Contains(t, stored.SubjectJSON, "ig-post-1")
	require.Contains(t, stored.SubjectJSON, "https://www.instagram.com/reel/sample/")

	triageJobs, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Count(ctx)
	require.NoError(t, err)
	require.Equal(t, int64(1), triageJobs)
}

func TestMentionDoesNotOverwriteExternalComment(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Now().UTC()

	account := models.SocialAccount{ID: "a", WorkspaceID: "w", Platform: "bluesky", AccountID: "remote"}
	const uri = "at://did:plc:alice/app.bsky.feed.post/ext-reply"
	const commentID = `{"uri":"at://did:plc:alice/app.bsky.feed.post/ext-reply","cid":"cid1"}`
	subjectRaw, err := json.Marshal(inboxactivity.EngagementSubject{
		Kind:     "comment",
		RemoteID: "ext-root-post",
		URL:      "https://bsky.app/profile/alice/post/ext-root-post",
	})
	require.NoError(t, err)

	var external models.EngagementItem
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		external, _, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, platform.Comment{
			ID:             commentID,
			ParentID:       "parent-ext",
			ConversationID: "ext-root-post",
			AuthorName:     "Alice",
			Text:           "Great post @remote",
			CanReply:       true,
			CanLike:        true,
			CreatedAt:      now.Format(time.RFC3339),
		}, string(subjectRaw), false, now)
		return err
	}))
	require.Empty(t, external.RenditionID)
	require.Equal(t, "comment", external.Kind)

	mention := activityMention(uri, "Great post @remote")
	mention.ID = `{"uri":"at://did:plc:alice/app.bsky.feed.post/ext-reply","cid":"cid2"}`
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		return s.persistAccountActivity(ctx, tx, account, mention)
	}))

	var stored models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("id = ?", external.ID).Scan(ctx))
	require.Equal(t, "comment", stored.Kind, "mention sync must not overwrite an external comment's kind")
	require.Empty(t, stored.RenditionID)
	require.Equal(t, "parent-ext", stored.ParentRemoteID)
	require.Equal(t, "ext-root-post", stored.ConversationRemoteID)
	require.True(t, stored.CanLike)
	require.Contains(t, stored.SubjectJSON, "ext-root-post", "mention sync must not overwrite an external comment's subject_json")
}

func TestAssessCommentScansExplicitColumnsDuringRollingDeploy(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	s.SetCommentTriage(commentEvaluator(func(ai.EvaluationRequest) (ai.EvaluationResult, error) {
		return triageResult("lead", 0.92, 0.02), nil
	}), "fixture")
	require.NoError(t, s.SetTriageEnabled(ctx, actor, "w", true))

	// Simulate a rolling deploy where a newer migration added an unknown column to engagement_items.
	_, err := s.db.ExecContext(ctx, `ALTER TABLE engagement_items ADD COLUMN rolling_deploy_extra text NOT NULL DEFAULT 'extra'`)
	require.NoError(t, err)

	account := models.SocialAccount{ID: "a", WorkspaceID: "w", Platform: "bluesky", AccountID: "remote"}
	subjectRaw, err := json.Marshal(inboxactivity.EngagementSubject{Kind: "comment", RemoteID: "post-1", URL: "https://social.example/posts/1"})
	require.NoError(t, err)

	var item models.EngagementItem
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		item, _, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{ID: "r"}, account, platform.Comment{
			ID:             "explicit-cols-1",
			ParentID:       "parent-1",
			ConversationID: "conv-1",
			AuthorID:       "author-1",
			AuthorName:     "Sam",
			AuthorHandle:   "sam.bsky.social",
			Text:           "Interested in pricing!",
			CanReply:       true,
			CreatedAt:      now.Add(time.Minute).Format(time.RFC3339),
		}, string(subjectRaw), false, now.Add(time.Minute))
		return err
	}))
	_, err = s.db.ExecContext(ctx, `UPDATE engagement_items SET follow_up_at = ?, reply_text = 'draft' WHERE id = ?`, now.Add(2*time.Minute), item.ID)
	require.NoError(t, err)

	var jobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&jobs).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Scan(ctx))
	require.Len(t, jobs, 1)
	require.NoError(t, s.HandleJob(ctx, jobs[0].Type, jobs[0].Payload))

	detail, err := s.GetEngagement(ctx, actor, "w", item.ID)
	require.NoError(t, err)
	require.NotNil(t, detail.Item.Triage)
	require.Equal(t, "lead", detail.Item.Triage.Intent)
	require.True(t, detail.Item.Triage.NeedsReply)
}

func TestSaveEngagementItemConflictNeverPoisonsLiveCommentAsBackfilled(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	account := models.SocialAccount{ID: "a", WorkspaceID: "w", Platform: "bluesky", AccountID: "remote"}
	comment := platform.Comment{
		ID:        "live-race-1",
		AuthorID:  "author-1",
		Text:      "First live comment",
		CanReply:  true,
		CreatedAt: now.Add(time.Minute).Format(time.RFC3339),
	}

	var live models.EngagementItem
	var isNew bool
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		live, isNew, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, comment, "", false, now.Add(time.Minute))
		return err
	}))
	require.True(t, isNew)

	// Re-polling the existing live comment must return isNew == false even when item.ID matches existing.ID.
	var repolledIsNew bool
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		_, repolledIsNew, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, comment, "", false, now.Add(2*time.Minute))
		return err
	}))
	require.False(t, repolledIsNew, "re-polling an existing comment must not report isNew")

	// Simulate a concurrent backfill write colliding on (social_account_id, remote_id) with a fresh candidate ID.
	colliding := engagementItemFromComment(models.Rendition{}, account, models.EngagementItem{}, comment, now.Add(3*time.Minute))
	require.NotEqual(t, live.ID, colliding.ID)
	var inserted bool
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		inserted, err = s.saveEngagementItemWithOptions(ctx, tx, &colliding, true, true, now.Add(3*time.Minute))
		return err
	}))
	require.False(t, inserted, "conflict update must report inserted=false")
	require.Equal(t, live.ID, colliding.ID)

	marked, err := s.db.NewSelect().TableExpr("engagement_item_backfills").Where("engagement_item_id = ?", live.ID).Exists(ctx)
	require.NoError(t, err)
	require.False(t, marked, "conflict with a pre-existing live comment must never poison engagement_item_backfills")

	// Also verify same-transaction insert followed by conflicting backfill update does not report inserted=true.
	comment2 := platform.Comment{
		ID:        "live-race-same-tx",
		AuthorID:  "author-2",
		Text:      "Same tx live comment",
		CanReply:  true,
		CreatedAt: now.Add(time.Minute).Format(time.RFC3339),
	}
	var sameTxLiveID string
	var sameTxInserted bool
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		first, firstNew, err := s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, comment2, "", false, now.Add(time.Minute))
		if err != nil {
			return err
		}
		require.True(t, firstNew)
		sameTxLiveID = first.ID

		duplicate := engagementItemFromComment(models.Rendition{}, account, models.EngagementItem{}, comment2, now.Add(2*time.Minute))
		sameTxInserted, err = s.saveEngagementItemWithOptions(ctx, tx, &duplicate, true, true, now.Add(2*time.Minute))
		return err
	}))
	require.False(t, sameTxInserted)
	marked, err = s.db.NewSelect().TableExpr("engagement_item_backfills").Where("engagement_item_id = ?", sameTxLiveID).Exists(ctx)
	require.NoError(t, err)
	require.False(t, marked)
}

func TestMentionPromotesToCommentAndSuppressesTriageDuringBackfill(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	s.SetCommentTriage(commentEvaluator(func(ai.EvaluationRequest) (ai.EvaluationResult, error) {
		return triageResult("question", 0.9, 0.01), nil
	}), "fixture")
	require.NoError(t, s.SetTriageEnabled(ctx, actor, "w", true))

	account := models.SocialAccount{ID: "a", WorkspaceID: "w", Platform: "bluesky", AccountID: "remote"}

	// Case 1: Mention arrives first, then comment arrives during a backfill pass.
	const backfillURI = "at://did:plc:alice/app.bsky.feed.post/mention-backfill"
	mentionBackfill := activityMention(backfillURI, "Does this support SSO?")
	mentionBackfill.ID = `{"uri":"` + backfillURI + `","cid":"cid1"}`
	mentionBackfill.CreatedAt = now.Add(time.Minute).Format(time.RFC3339)
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		return s.persistAccountActivity(ctx, tx, account, mentionBackfill)
	}))

	var promotedBackfill models.EngagementItem
	var backfillIsNew bool
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		promotedBackfill, backfillIsNew, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, platform.Comment{
			ID:             `{"uri":"` + backfillURI + `","cid":"cid2"}`,
			ParentID:       "parent-1",
			ConversationID: "conv-1",
			AuthorName:     "Alice",
			Text:           "Does this support SSO?",
			CanReply:       true,
			CreatedAt:      now.Add(time.Minute).Format(time.RFC3339),
		}, "", true, now.Add(2*time.Minute))
		return err
	}))
	require.False(t, backfillIsNew)

	var storedBackfill models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&storedBackfill).Where("id = ?", promotedBackfill.ID).Scan(ctx))
	require.Equal(t, "comment", storedBackfill.Kind, "mention-first followed by comment-second must promote kind to comment")

	marked, err := s.db.NewSelect().TableExpr("engagement_item_backfills").Where("engagement_item_id = ?", storedBackfill.ID).Exists(ctx)
	require.NoError(t, err)
	require.False(t, marked, "promoting an existing mention during backfill must not mark it as backfilled")

	triageJobs, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, triageJobs, "promoting an existing mention during a backfill pass must suppress triage")

	// Case 2: Mention arrives first, then comment arrives on a live pass.
	const liveURI = "at://did:plc:bob/app.bsky.feed.post/mention-live"
	mentionLive := activityMention(liveURI, "How do I upgrade?")
	mentionLive.ID = `{"uri":"` + liveURI + `","cid":"cid1"}`
	mentionLive.CreatedAt = now.Add(time.Minute).Format(time.RFC3339)
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		return s.persistAccountActivity(ctx, tx, account, mentionLive)
	}))

	var promotedLive models.EngagementItem
	var liveIsNew bool
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		promotedLive, liveIsNew, err = s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, platform.Comment{
			ID:             `{"uri":"` + liveURI + `","cid":"cid2"}`,
			ParentID:       "parent-2",
			ConversationID: "conv-2",
			AuthorName:     "Bob",
			Text:           "How do I upgrade?",
			CanReply:       true,
			CreatedAt:      now.Add(time.Minute).Format(time.RFC3339),
		}, "", false, now.Add(3*time.Minute))
		return err
	}))
	require.False(t, liveIsNew, "updating an existing mention must not emit duplicate new-item notification")

	var storedLive models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&storedLive).Where("id = ?", promotedLive.ID).Scan(ctx))
	require.Equal(t, "comment", storedLive.Kind)

	triageJobs, err = s.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Count(ctx)
	require.NoError(t, err)
	require.Equal(t, int64(1), triageJobs, "promoting an existing mention on a live pass must enqueue triage")
}

func TestWebhookUpdateMergesSubjectJSONWithoutClobberingExistingFields(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	platformtest.Add(&s.Adapters, "instagram", &fakeNativeEngagementProvider{})
	_, err := s.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("platform = 'instagram'").Where("id = 'a'").Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: "a",
		WorkspaceID:     "w",
		Feature:         "engagement",
		Enabled:         true,
		DecidedAt:       now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.SetExternalCommentSetting(ctx, "w", "a", "u", true)
	require.NoError(t, err)

	authority, err := s.loadActivityAuthority(ctx, s.db, "a")
	require.NoError(t, err)
	setting, effective, err := s.isExternalCommentsEffective(ctx, s.db, authority.Account)
	require.NoError(t, err)
	require.True(t, effective)

	stars := 5
	initialSubject := inboxactivity.EngagementSubject{
		Kind:       "comment",
		RemoteID:   "ig-post-merge",
		URL:        "https://www.instagram.com/reel/original/",
		Visibility: "public",
		Root:       &inboxactivity.PostReference{URI: "at://root", CID: "cid-root"},
		Parent:     &inboxactivity.PostReference{URI: "at://parent", CID: "cid-parent"},
		Review:     &inboxactivity.ReviewContext{Stars: &stars},
	}
	initialRaw, err := json.Marshal(initialSubject)
	require.NoError(t, err)

	comment := platform.Comment{
		ID:         "ig-comment-merge",
		AuthorID:   "ig-user-1",
		AuthorName: "Nora",
		Text:       "Initial text",
		CanReply:   true,
		CreatedAt:  now.Add(time.Minute).Format(time.RFC3339),
	}
	require.NoError(t, s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		_, _, err := s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, authority.Account, comment, string(initialRaw), false, now.Add(time.Minute))
		return err
	}))

	// Webhook update arrives with an empty permalink: must preserve existing URL, Visibility, Root, Parent, Review.
	comment.Text = "Updated text"
	require.NoError(t, s.persistExternalWebhookComment(ctx, authority.Account, authority, setting, comment, "", "ig-post-merge"))

	var stored models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("social_account_id = 'a' AND remote_id = 'ig-comment-merge'").Scan(ctx))
	var merged inboxactivity.EngagementSubject
	require.NoError(t, json.Unmarshal([]byte(stored.SubjectJSON), &merged))
	require.Equal(t, "comment", merged.Kind)
	require.Equal(t, "ig-post-merge", merged.RemoteID)
	require.EqualValues(t, "https://www.instagram.com/reel/original/", merged.URL)
	require.Equal(t, "public", merged.Visibility)
	require.Equal(t, initialSubject.Root, merged.Root)
	require.Equal(t, initialSubject.Parent, merged.Parent)
	require.NotNil(t, merged.Review)
	require.NotNil(t, merged.Review.Stars)
	require.Equal(t, 5, *merged.Review.Stars)

	// Webhook update with a new valid permalink updates URL while still preserving the other fields.
	require.NoError(t, s.persistExternalWebhookComment(ctx, authority.Account, authority, setting, comment, "https://www.instagram.com/reel/updated/", "ig-post-merge"))

	require.NoError(t, s.db.NewSelect().Model(&stored).Where("social_account_id = 'a' AND remote_id = 'ig-comment-merge'").Scan(ctx))
	var updated inboxactivity.EngagementSubject
	require.NoError(t, json.Unmarshal([]byte(stored.SubjectJSON), &updated))
	require.EqualValues(t, "https://www.instagram.com/reel/updated/", updated.URL)
	require.Equal(t, "public", updated.Visibility)
	require.Equal(t, initialSubject.Root, updated.Root)
	require.Equal(t, initialSubject.Parent, updated.Parent)
	require.NotNil(t, updated.Review)
	require.NotNil(t, updated.Review.Stars)
	require.Equal(t, 5, *updated.Review.Stars)
}
