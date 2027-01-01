package engagement

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/weblink"
	"github.com/stretchr/testify/require"
)

type fakeZernioFeatures struct {
	platform.ConnectionFeatures
	support          platform.EngagementSupport
	commentedPages   map[string]zernio.CommentedPostsPage
	commentsByPost   map[string][]platform.Comment
	commentsErr      error
	listPostsCalls   int
	listCommentCalls int
	onListPosts      func()
	onListComments   func()
	listCommentsFn   func(ctx context.Context, postID string) ([]platform.Comment, error)
}

func (f *fakeZernioFeatures) EngagementSupport() platform.EngagementSupport {
	return f.support
}

func (f *fakeZernioFeatures) ListCommentedPosts(_ context.Context, _ time.Time, cursor string) (zernio.CommentedPostsPage, error) {
	f.listPostsCalls++
	if f.onListPosts != nil {
		f.onListPosts()
	}
	if f.commentedPages == nil {
		return zernio.CommentedPostsPage{}, nil
	}
	return f.commentedPages[cursor], nil
}

func (f *fakeZernioFeatures) ListComments(ctx context.Context, _, _, postID string) ([]platform.Comment, error) {
	f.listCommentCalls++
	if f.onListComments != nil {
		f.onListComments()
	}
	if f.listCommentsFn != nil {
		return f.listCommentsFn(ctx, postID)
	}
	return f.commentsByPost[postID], f.commentsErr
}

func (f *fakeZernioFeatures) ReplyToComment(context.Context, string, string, string, string) (string, error) {
	return "", nil
}

func (f *fakeZernioFeatures) HideComment(context.Context, string, string, string) error {
	return nil
}

func (f *fakeZernioFeatures) DeleteComment(context.Context, string, string, string) error {
	return nil
}

type fakeNativeEngagementProvider struct {
	moderationProvider
	nativeSupport platform.NativePostSupport
	nativePage    platform.NativePostPage
	comments      map[string][]platform.Comment
	commentsErr   error
	onComments    func()
	fbComment     platform.Comment
	fbPermalink   string
	fbAliases     []string
	fbReadCalls   int
	igComment     platform.Comment
	igPermalink   string
	igReadCalls   int
	onIGRead      func()
}

func (p *fakeNativeEngagementProvider) EngagementSupport() platform.EngagementSupport {
	return platform.EngagementSupport{Enabled: true, CanReply: true}
}

func (p *fakeNativeEngagementProvider) NativePostSupport() platform.NativePostSupport {
	if !p.nativeSupport.Supported && p.nativeSupport.UnavailableReason == "" {
		return platform.NativePostSupport{Supported: true}
	}
	return p.nativeSupport
}

func (p *fakeNativeEngagementProvider) ListNativePosts(context.Context, string, platform.NativePostRequest) (platform.NativePostPage, error) {
	return p.nativePage, nil
}

func (p *fakeNativeEngagementProvider) ListComments(_ context.Context, _, _, postID string) ([]platform.Comment, error) {
	if p.onComments != nil {
		p.onComments()
	}
	return p.comments[postID], p.commentsErr
}

func (p *fakeNativeEngagementProvider) ReadFacebookWebhookComment(_ context.Context, _, _, _, _ string) (platform.Comment, string, []string, error) {
	p.fbReadCalls++
	return p.fbComment, p.fbPermalink, p.fbAliases, nil
}

func (p *fakeNativeEngagementProvider) ReadWebhookComment(_ context.Context, _, _, _, _ string) (platform.Comment, string, error) {
	p.igReadCalls++
	if p.onIGRead != nil {
		p.onIGRead()
	}
	return p.igComment, p.igPermalink, nil
}

type fakeExternalReplyBlueskyProvider struct {
	moderationProvider
	pages   map[string]platform.AccountActivityPage
	errByC  map[string]error
	cursors []string
}

func (*fakeExternalReplyBlueskyProvider) EngagementSupport() platform.EngagementSupport {
	return platform.EngagementSupport{Enabled: true, CanReply: true}
}

func (*fakeExternalReplyBlueskyProvider) AccountActivitySupport() []platform.AccountActivitySupport {
	return []platform.AccountActivitySupport{{Feed: "mentions"}}
}

func (*fakeExternalReplyBlueskyProvider) SupportsExternalReplyFeed() bool {
	return true
}

func (p *fakeExternalReplyBlueskyProvider) ListAccountActivity(_ context.Context, _, _ string, input platform.AccountActivityRequest) (platform.AccountActivityPage, error) {
	p.cursors = append(p.cursors, input.Cursor)
	if p.errByC != nil {
		if err, ok := p.errByC[input.Cursor]; ok {
			return platform.AccountActivityPage{}, err
		}
	}
	return p.pages[input.Cursor], nil
}

func setupZernioAccount(t *testing.T, s *Service, id, platformName, remoteAccountID string, now time.Time) models.SocialAccount {
	t.Helper()
	const connID = "instance:w"
	_, err := s.db.ExecContext(t.Context(), `
		INSERT INTO publishing_connections (
			id, workspace_id, backend, instance_managed, backend_user_id, backend_workspace_id,
			profile_id, server_key_fingerprint
		) VALUES (?, 'w', 'zernio', TRUE, 'zu-1', 'zw-1', 'prof-1', 'fp-1')
		ON CONFLICT (id) DO NOTHING
	`, connID)
	require.NoError(t, err)

	account := models.SocialAccount{
		ID:                     id,
		WorkspaceID:            "w",
		Platform:               platformName,
		AccountID:              remoteAccountID,
		AccountUsername:        "founder",
		Slug:                   id,
		AccessTokenEnc:         []byte{},
		PublishingBackend:      models.PublishingBackendZernio,
		PublishingConnectionID: connID,
		BackendAccountID:       "z_acc_" + id,
		BackendProfileID:       "prof-1",
		CapabilityCheckedAt:    now,
		IsActive:               true,
	}
	_, err = s.db.NewInsert().Model(&account).Exec(t.Context())
	require.NoError(t, err)
	return account
}

func TestJobRegistryExternalSyncDefinitionAndRetention(t *testing.T) {
	t.Parallel()
	def, ok := jobregistry.Lookup(jobregistry.TypeEngagementExternalSync)
	require.True(t, ok)
	require.Equal(t, jobregistry.LaneCollection, def.Lane)
	require.Equal(t, jobregistry.ExecuteEngagement, def.Execution)
	require.Equal(t, jobregistry.FailureProviderRead, def.Failure)
	require.Equal(t, jobregistry.RecoveryRequeue, def.Recovery)

	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	_, err := s.db.NewInsert().Model(&models.Job{
		ID:          "ext-completed-3d",
		Type:        jobregistry.TypeEngagementExternalSync,
		Payload:     `{"id":"state-1"}`,
		Status:      jobregistry.StatusCompleted,
		RunAt:       now.Add(-72 * time.Hour),
		MaxAttempts: 5,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Job{
		ID:          "ext-completed-1d",
		Type:        jobregistry.TypeEngagementExternalSync,
		Payload:     `{"id":"state-2"}`,
		Status:      jobregistry.StatusCompleted,
		RunAt:       now.Add(-24 * time.Hour),
		MaxAttempts: 5,
	}).Exec(t.Context())
	require.NoError(t, err)

	pruned, err := jobregistry.PruneFinishedJobs(t.Context(), s.db, now)
	require.NoError(t, err)
	require.EqualValues(t, 1, pruned)

	existsOld, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("id = 'ext-completed-3d'").Exists(t.Context())
	require.NoError(t, err)
	require.False(t, existsOld)
	existsRecent, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("id = 'ext-completed-1d'").Exists(t.Context())
	require.NoError(t, err)
	require.True(t, existsRecent)
}

func TestExternalCommentsSupportAndSettings(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	s.ConnectionFeatures = func(account models.SocialAccount) platform.ConnectionFeatures {
		if account.ID == "z-disabled" {
			return &fakeZernioFeatures{support: platform.EngagementSupport{Enabled: false}}
		}
		return &fakeZernioFeatures{support: platform.EngagementSupport{Enabled: true, CanReply: true}}
	}
	platformtest.Add(&s.Adapters, "bluesky", &fakeExternalReplyBlueskyProvider{})
	platformtest.Add(&s.Adapters, "instagram", &fakeNativeEngagementProvider{})
	platformtest.Add(&s.Adapters, "youtube", &fakeNativeEngagementProvider{})
	platformtest.Add(&s.Adapters, "x", &fakeNativeEngagementProvider{})

	zIG := setupZernioAccount(t, s, "z-ig", "instagram", "ig-remote", now)
	zX := setupZernioAccount(t, s, "z-x", "x", "x-remote", now)
	zLiPerson := setupZernioAccount(t, s, "z-li-person", "linkedin", "urn:li:person:123", now)
	zLiOrg := setupZernioAccount(t, s, "z-li-org", "linkedin", "urn:li:organization:456", now)
	zDisabled := setupZernioAccount(t, s, "z-disabled", "instagram", "ig-disabled", now)

	require.Equal(t, ExternalCommentSupport{Supported: true, DefaultEnabledForNew: true}, s.externalCommentsSupport(t.Context(), s.db, zIG))
	require.Equal(t, ExternalCommentSupport{Supported: true, DefaultEnabledForNew: false}, s.externalCommentsSupport(t.Context(), s.db, zX))
	require.Equal(t, ExternalCommentSupport{Supported: false, Reason: "linkedin_personal_external_unsupported"}, s.externalCommentsSupport(t.Context(), s.db, zLiPerson))
	require.Equal(t, ExternalCommentSupport{Supported: true, DefaultEnabledForNew: true}, s.externalCommentsSupport(t.Context(), s.db, zLiOrg))
	require.Equal(t, ExternalCommentSupport{Supported: false, Reason: "external_comments_unsupported"}, s.externalCommentsSupport(t.Context(), s.db, zDisabled))

	require.Equal(t, ExternalCommentSupport{Supported: false, Reason: "x_external_unsupported"}, s.externalCommentsSupport(t.Context(), s.db, models.SocialAccount{ID: "d-x", Platform: "x", IsActive: true}))
	require.Equal(t, ExternalCommentSupport{Supported: true, DefaultEnabledForNew: true}, s.externalCommentsSupport(t.Context(), s.db, models.SocialAccount{ID: "d-bsky", Platform: "bluesky", IsActive: true}))
	require.Equal(t, ExternalCommentSupport{Supported: true, DefaultEnabledForNew: true}, s.externalCommentsSupport(t.Context(), s.db, models.SocialAccount{ID: "d-ig", Platform: "instagram", IsActive: true}))
	require.Equal(t, ExternalCommentSupport{Supported: true, DefaultEnabledForNew: false}, s.externalCommentsSupport(t.Context(), s.db, models.SocialAccount{ID: "d-yt", Platform: "youtube", IsActive: true}))

	// Enabling an unsupported account returns ErrExternalCommentsUnsupported.
	_, err := s.SetExternalCommentSetting(ctx, "w", zLiPerson.ID, "u", true)
	require.ErrorIs(t, err, ErrExternalCommentsUnsupported)

	// Initial enable sets enabled_at, generation=1, and enqueues discovery.
	st1, err := s.SetExternalCommentSetting(ctx, "w", zIG.ID, "u", true)
	require.NoError(t, err)
	require.True(t, st1.Enabled)
	require.True(t, st1.EffectiveEnabled)
	require.Equal(t, int64(1), st1.Generation)
	require.True(t, st1.EnabledAt.Equal(now))

	var jobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&jobs).Where("type = ?", jobregistry.TypeEngagementAccountSync).Scan(ctx))
	require.Len(t, jobs, 1)
	var discPayload accountActivityJob
	require.NoError(t, json.Unmarshal([]byte(jobs[0].Payload), &discPayload))
	require.Equal(t, platform.AccountActivityFeedExternalComments, discPayload.Feed)
	require.Equal(t, zIG.ID, discPayload.AccountID)
	require.True(t, externalDiscoveryGenerationMatchesSetting(discPayload.Generation, 1), "expected minted generation token for setting generation 1, got %q", discPayload.Generation)

	// Repeat enable keeps existing enabled_at and generation.
	later := now.Add(time.Hour)
	s.now = func() time.Time { return later }
	st2, err := s.SetExternalCommentSetting(ctx, "w", zIG.ID, "u", true)
	require.NoError(t, err)
	require.Equal(t, int64(1), st2.Generation)
	require.True(t, st2.EnabledAt.Equal(now), "repeat enable must never clobber enabled_at")

	// Disable bumps generation.
	st3, err := s.SetExternalCommentSetting(ctx, "w", zIG.ID, "u", false)
	require.NoError(t, err)
	require.False(t, st3.Enabled)
	require.False(t, st3.EffectiveEnabled)
	require.Equal(t, int64(2), st3.Generation)

	// Re-enable bumps generation and refreshes enabled_at.
	reEnableTime := later.Add(time.Hour)
	s.now = func() time.Time { return reEnableTime }
	st4, err := s.SetExternalCommentSetting(ctx, "w", zIG.ID, "u", true)
	require.NoError(t, err)
	require.True(t, st4.Enabled)
	require.Equal(t, int64(3), st4.Generation)
	require.True(t, st4.EnabledAt.Equal(reEnableTime))

	settings, err := s.GetExternalCommentSettings(ctx, "w", []string{zIG.ID, zLiPerson.ID})
	require.NoError(t, err)
	require.Len(t, settings, 2)
	require.True(t, settings[zIG.ID].EffectiveEnabled)
	require.False(t, settings[zLiPerson.ID].Support.Supported)
}

func TestZernioExternalCommentsEndToEndDiscoverySyncAndInboxHydration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	zAcct := setupZernioAccount(t, s, "z-ig", "instagram", "ig-user-1", now)
	// Seed an OpenPost rendition on the same Zernio account to verify own-post filtering and 10m cadence floor.
	_, err := s.db.NewInsert().Model(&models.Rendition{
		ID:              "r-own-z",
		PublicationID:   "p",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		TargetKey:       "zernio:ig",
		ExternalID:      "own-post-1",
		Status:          models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.Publication)(nil)).Set("actual_run_at = ?", now.Add(-time.Hour)).Where("id = 'p'").Exec(ctx)
	require.NoError(t, err)

	features := &fakeZernioFeatures{
		support: platform.EngagementSupport{Enabled: true, CanReply: true, CanHide: true, CanDelete: true, CanLike: true},
		commentedPages: map[string]zernio.CommentedPostsPage{
			"": {
				Posts: []zernio.CommentedPost{
					{
						ID:           "own-post-1",
						AccountID:    "zacc-1",
						Platform:     "instagram",
						Content:      "Published via OpenPost",
						Permalink:    "https://www.instagram.com/p/own1/",
						CreatedTime:  now.Add(-time.Hour),
						CommentCount: 3,
					},
					{
						ID:           "ext-post-1",
						AccountID:    "zacc-1",
						Platform:     "instagram",
						Content:      "Launched our new release directly on Instagram!",
						Permalink:    "https://www.instagram.com/p/ext1/",
						CreatedTime:  now.Add(-2 * time.Hour),
						CommentCount: 1,
					},
				},
			},
		},
		commentsByPost: map[string][]platform.Comment{
			"ext-post-1": {
				{
					ID:             "zacc-1:ext-post-1:cm-1",
					ConversationID: "ext-post-1",
					AuthorID:       "fan-1",
					AuthorName:     "Maya",
					AuthorHandle:   "maya",
					Text:           "Congrats on the launch!",
					CreatedAt:      now.Add(5 * time.Minute).Format(time.RFC3339),
					CanReply:       true,
				},
			},
			"own-post-1": {
				{
					ID:             "zacc-1:own-post-1:cm-own",
					ConversationID: "own-post-1",
					AuthorID:       "fan-2",
					AuthorName:     "Leo",
					Text:           "Nice OpenPost post",
					CreatedAt:      now.Add(2 * time.Minute).Format(time.RFC3339),
					CanReply:       true,
				},
			},
		},
	}
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures { return features }

	_, err = s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	// Run the discovery job that SetExternalCommentSetting enqueued.
	var discJob models.Job
	require.NoError(t, s.db.NewSelect().Model(&discJob).Where("type = ?", jobregistry.TypeEngagementAccountSync).Scan(ctx))
	require.NoError(t, s.HandleJob(ctx, discJob.Type, discJob.Payload))
	_, err = s.db.NewUpdate().Model(&discJob).Set("status = 'completed'").WherePK().Exec(ctx)
	require.NoError(t, err)

	var extStates []models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&extStates).Where("social_account_id = ?", zAcct.ID).Scan(ctx))
	require.Len(t, extStates, 1, "own OpenPost post must be excluded from external_post_engagement_sync_states")
	require.Equal(t, "ext-post-1", extStates[0].ExternalPostID)
	require.Equal(t, "Launched our new release directly on Instagram!", extStates[0].PostExcerpt)
	require.EqualValues(t, "https://www.instagram.com/p/ext1/", extStates[0].PostURL)
	require.Zero(t, extStates[0].LastCommentCount, "last_comment_count must not update before per-post sync succeeds")

	// Sweep queues JobTypeEngagementExternalSync and ActiveRefreshJobIDs includes it.
	queued, err := s.RefreshWorkspace(ctx, actor, "w", false)
	require.NoError(t, err)
	require.GreaterOrEqual(t, queued, 1)

	activeIDs, err := s.ActiveRefreshJobIDs(ctx, actor, "w")
	require.NoError(t, err)
	var extJob models.Job
	require.NoError(t, s.db.NewSelect().Model(&extJob).Where("type = ?", JobTypeEngagementExternalSync).Scan(ctx))
	require.Contains(t, activeIDs, extJob.ID)

	// Execute external post comment sync.
	syncTime := now.Add(6 * time.Minute)
	s.now = func() time.Time { return syncTime }
	require.NoError(t, s.HandleJob(ctx, extJob.Type, extJob.Payload))

	var updatedState models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&updatedState).Where("id = ?", extStates[0].ID).Scan(ctx))
	require.Equal(t, "ok", updatedState.Status)
	require.Equal(t, 1, updatedState.LastCommentCount)
	require.Equal(t, syncTime.Add(10*time.Minute), updatedState.NextSyncAt, "Zernio <24h cadence must be floored at 10m")

	// Verify Inbox hydration populates PublicationExcerpt and ProviderPostURL from external state.
	page, err := s.ListEngagement(ctx, actor, Query{WorkspaceID: "w", AccountID: zAcct.ID})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Empty(t, page.Items[0].RenditionID)
	require.Equal(t, "zacc-1:ext-post-1:cm-1", page.Items[0].RemoteID)
	require.Equal(t, "Launched our new release directly on Instagram!", page.Items[0].PublicationExcerpt)
	require.EqualValues(t, "https://www.instagram.com/p/ext1/", page.Items[0].ProviderPostURL)

	// Verify Zernio <24h cadence floor on OpenPost rendition sync as well.
	require.NoError(t, s.syncEngagement(ctx, "r-own-z"))
	var renditionSync models.EngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&renditionSync).Where("rendition_id = 'r-own-z'").Scan(ctx))
	require.Equal(t, syncTime.Add(10*time.Minute), renditionSync.NextSyncAt)
}

func TestZernioWebhookAndPollParityZeroDuplicates(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.notifications = notifications.NewService(s.db)

	zAcct := setupZernioAccount(t, s, "z-ig", "instagram", "ig-user-1", now)
	commentTime := now.Add(5 * time.Minute).Format(time.RFC3339)
	const fullID = "zacc-1:ext-post-parity:cm-99"

	features := &fakeZernioFeatures{
		support: platform.EngagementSupport{Enabled: true, CanReply: true, CanHide: true, CanDelete: true, CanLike: true},
		commentsByPost: map[string][]platform.Comment{
			"ext-post-parity": {
				{
					ID:             fullID,
					ConversationID: "ext-post-parity",
					AuthorID:       "fan-9",
					AuthorName:     "Aria",
					AuthorHandle:   "aria",
					Text:           "Love this!",
					CreatedAt:      commentTime,
					CanReply:       true,
					CanHide:        true,
					CanLike:        true,
					CanUnlike:      true,
				},
			},
		},
	}
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures { return features }

	setting, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	// Seed sync state for polling.
	state := &models.ExternalPostEngagementSyncState{
		ID:              "ext-state-parity",
		WorkspaceID:     "w",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		ExternalPostID:  "ext-post-parity",
		PostExcerpt:     "Parity post excerpt",
		PostURL:         "https://www.instagram.com/p/parity/",
		PostPublishedAt: now,
		Status:          "pending",
		NextSyncAt:      now,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	_, err = s.db.NewInsert().Model(state).Exec(ctx)
	require.NoError(t, err)

	webhookPayload := []byte(`{
		"id": "evt-parity-1",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "` + fullID + `",
				"accountId": "zacc-1",
				"platform": "instagram",
				"platformPostId": "ext-post-parity",
				"message": "Love this!",
				"createdTime": "` + commentTime + `",
				"from": {"id": "fan-9", "name": "Aria", "username": "aria"},
				"canReply": true,
				"canHide": true,
				"canLike": true,
				"post": {"content": "Parity post excerpt", "permalink": "https://www.instagram.com/p/parity/"}
			}
		}
	}`)

	// 1. Webhook arrives first.
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, webhookPayload))
	// 2. Poll runs on the exact same comment.
	require.NoError(t, s.syncExternalPostComments(ctx, state.ID, setting.Generation))
	// 3. Replaying webhook again is also idempotent.
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, webhookPayload))

	var items []models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&items).Where("social_account_id = ?", zAcct.ID).Scan(ctx))
	require.Len(t, items, 1, "webhook and poll on the exact same comment must produce one engagement_items row")
	require.Equal(t, fullID, items[0].RemoteID)
	require.Equal(t, "ext-post-parity", items[0].ConversationRemoteID)

	// OpenPost rendition webhook routes directly to rendition and notifies creator.
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID:              "r-z-own",
		PublicationID:   "p",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		TargetKey:       "zernio:ig-own",
		ExternalID:      "own-post-wh",
		Status:          models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	ownWebhook := []byte(`{
		"id": "evt-own-1",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc-1:own-post-wh:cm-own-1",
				"accountId": "zacc-1",
				"platform": "instagram",
				"platformPostId": "own-post-wh",
				"message": "Comment on OpenPost post",
				"createdTime": "` + commentTime + `",
				"from": {"id": "fan-10", "name": "Noah", "username": "noah"},
				"canReply": true
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, ownWebhook))

	var ownItem models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&ownItem).Where("remote_id = 'zacc-1:own-post-wh:cm-own-1'").Scan(ctx))
	require.Equal(t, "r-z-own", ownItem.RenditionID)
}

func TestExternalCommentsBackfillSuppressionNotificationsTriageAndWaiting(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	enabledAt := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return enabledAt }
	s.notifications = notifications.NewService(s.db)
	s.SetCommentTriage(commentEvaluator(func(ai.EvaluationRequest) (ai.EvaluationResult, error) {
		return triageResult("question", 0.95, 0.01), nil
	}), "fixture")
	require.NoError(t, s.SetTriageEnabled(ctx, actor, "w", true))

	zAcct := setupZernioAccount(t, s, "z-backfill", "instagram", "ig-bf", enabledAt)
	features := &fakeZernioFeatures{
		support: platform.EngagementSupport{Enabled: true, CanReply: true},
		commentsByPost: map[string][]platform.Comment{
			"ext-post-bf": {
				{
					ID:             "zacc:ext-post-bf:old-1",
					ConversationID: "ext-post-bf",
					AuthorID:       "old-author",
					AuthorName:     "Old Reader",
					Text:           "Old question before opt-in?",
					CreatedAt:      enabledAt.Add(-30 * time.Minute).Format(time.RFC3339),
					CanReply:       true,
				},
				{
					ID:             "zacc:ext-post-bf:new-1",
					ConversationID: "ext-post-bf",
					AuthorID:       "new-author",
					AuthorName:     "New Reader",
					Text:           "New question after opt-in?",
					CreatedAt:      enabledAt.Add(10 * time.Minute).Format(time.RFC3339),
					CanReply:       true,
				},
			},
		},
	}
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures { return features }

	setting, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	state := &models.ExternalPostEngagementSyncState{
		ID:              "ext-state-bf",
		WorkspaceID:     "w",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		ExternalPostID:  "ext-post-bf",
		PostPublishedAt: enabledAt.Add(-time.Hour),
		Status:          "pending",
		NextSyncAt:      enabledAt,
		CreatedAt:       enabledAt,
		UpdatedAt:       enabledAt,
	}
	_, err = s.db.NewInsert().Model(state).Exec(ctx)
	require.NoError(t, err)

	// Poll once after enabledAt, then poll a second time to verify repeat poll stays suppressed.
	s.now = func() time.Time { return enabledAt.Add(15 * time.Minute) }
	require.NoError(t, s.syncExternalPostComments(ctx, state.ID, setting.Generation))
	s.now = func() time.Time { return enabledAt.Add(30 * time.Minute) }
	require.NoError(t, s.syncExternalPostComments(ctx, state.ID, setting.Generation))

	// Both comments exist in Inbox.
	page, err := s.ListEngagement(ctx, actor, Query{WorkspaceID: "w", AccountID: zAcct.ID})
	require.NoError(t, err)
	require.Len(t, page.Items, 2)

	var oldItem, newItem models.EngagementItem
	for _, item := range page.Items {
		switch item.RemoteID {
		case "zacc:ext-post-bf:old-1":
			oldItem = item
		case "zacc:ext-post-bf:new-1":
			newItem = item
		}
	}
	require.NotEmpty(t, oldItem.ID)
	require.NotEmpty(t, newItem.ID)

	// Notifications: ONLY newItem triggered a notification.
	notifCountOld, err := s.db.NewSelect().Model((*models.UserNotification)(nil)).
		Where("workspace_id = 'w' AND payload_json::text LIKE ?", "%"+oldItem.ID+"%").Count(ctx)
	require.NoError(t, err)
	notifCountNew, err := s.db.NewSelect().Model((*models.UserNotification)(nil)).
		Where("workspace_id = 'w' AND payload_json::text LIKE ?", "%"+newItem.ID+"%").Count(ctx)
	require.NoError(t, err)
	require.Zero(t, notifCountOld, "backfilled comment must create zero notifications")
	require.Equal(t, int64(1), notifCountNew, "live comment after enabled_at must create notification")

	// Triage jobs: ONLY newItem enqueued triage.
	var triageJobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&triageJobs).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Scan(ctx))
	require.Len(t, triageJobs, 1)
	require.Contains(t, triageJobs[0].Payload, newItem.ID)
	require.NotContains(t, triageJobs[0].Payload, oldItem.ID)

	// WaitingItems: excludes oldItem, includes newItem.
	waiting, _, err := s.ListWaiting(ctx, actor, "w", 50)
	require.NoError(t, err)
	waitingIDs := make([]string, 0, len(waiting))
	for _, w := range waiting {
		waitingIDs = append(waitingIDs, w.ID)
	}
	require.NotContains(t, waitingIDs, oldItem.ID, "backfilled comment must not appear in WaitingItems")
	require.Contains(t, waitingIDs, newItem.ID, "live comment must appear in WaitingItems")
}

func TestExternalCommentsMidJobDisableFence(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.notifications = notifications.NewService(s.db)

	zAcct := setupZernioAccount(t, s, "z-fence", "instagram", "ig-fence", now)

	features := &fakeZernioFeatures{
		support: platform.EngagementSupport{Enabled: true, CanReply: true},
		commentsByPost: map[string][]platform.Comment{
			"ext-post-fence": {
				{
					ID:             "zacc:ext-post-fence:cm-1",
					ConversationID: "ext-post-fence",
					AuthorID:       "fan-1",
					AuthorName:     "Sam",
					Text:           "Must not be stored after disable",
					CreatedAt:      now.Add(time.Minute).Format(time.RFC3339),
					CanReply:       true,
				},
			},
		},
		onListComments: func() {
			_, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", false)
			require.NoError(t, err)
		},
	}
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures { return features }

	setting, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	state := &models.ExternalPostEngagementSyncState{
		ID:              "ext-state-fence",
		WorkspaceID:     "w",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		ExternalPostID:  "ext-post-fence",
		Status:          "pending",
		NextSyncAt:      now,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	_, err = s.db.NewInsert().Model(state).Exec(ctx)
	require.NoError(t, err)

	require.NoError(t, s.syncExternalPostComments(ctx, state.ID, setting.Generation))

	count, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("social_account_id = ?", zAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count, "mid-job disable must fence persistence and store nothing")

	var storedState models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&storedState).Where("id = ?", state.ID).Scan(ctx))
	require.Equal(t, "pending", storedState.Status, "fenced job must not advance sync state")
}

func TestZernioWebhookDefersDuringUnresolvedPublish(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	zAcct := setupZernioAccount(t, s, "z-defer", "instagram", "ig-defer", now)
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures {
		return &fakeZernioFeatures{support: platform.EngagementSupport{Enabled: true, CanReply: true}}
	}
	_, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	// In-flight OpenPost publish with empty external_id.
	attemptAt := now.Add(-2 * time.Minute)
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID:              "r-inflight",
		PublicationID:   "p",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		TargetKey:       "zernio:ig-inflight",
		Status:          models.RenditionStatusPublishing,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.PublicationAuthorization{
		ID:                  "auth-inflight",
		BatchID:             "batch-inflight",
		WorkspaceID:         "w",
		PublicationID:       "p",
		RenditionID:         "r-inflight",
		SocialAccountID:     zAcct.ID,
		TargetKey:           "zernio:ig-inflight",
		Action:              "publish",
		ActorOrigin:         "legacy",
		ActorUserID:         "u",
		PublicationRevision: 1,
		ContentHash:         "sha256:content",
		MediaHash:           "sha256:media",
		SettingsHash:        "sha256:settings",
		PolicyMode:          "immediate",
		ConfirmedAt:         attemptAt,
		ScheduledAt:         attemptAt,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.ProviderWriteAttempt{
		ID:                 "att-inflight",
		AuthorizationID:    "auth-inflight",
		OperationID:        "op-inflight",
		AttemptNumber:      1,
		WorkspaceID:        "w",
		PublicationID:      "p",
		RenditionID:        "r-inflight",
		SocialAccountID:    zAcct.ID,
		TargetKey:          "zernio:ig-inflight",
		Provider:           "instagram",
		Operation:          "publish",
		PayloadFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		Status:             "sending",
		SubmissionState:    "pending",
		RetrySafety:        "reconcile_only",
		CreatedAt:          attemptAt,
		UpdatedAt:          attemptAt,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.ProviderDelivery{
		ID:                      "pd-inflight",
		WorkspaceID:             "w",
		PublicationID:           "p",
		RenditionID:             "r-inflight",
		SocialAccountID:         zAcct.ID,
		TargetKey:               "zernio:ig-inflight",
		Provider:                "instagram",
		State:                   "submitted",
		ExternalID:              "",
		CurrentAttemptID:        "att-inflight",
		CurrentAttemptNumber:    1,
		CurrentAttemptCreatedAt: attemptAt,
		CreatedAt:               attemptAt,
		UpdatedAt:               attemptAt,
	}).Exec(ctx)
	require.NoError(t, err)

	webhookPayload := []byte(`{
		"id": "evt-defer-1",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc:post-just-published:cm-1",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "post-just-published",
				"message": "First comment!",
				"createdTime": "` + now.Add(time.Minute).Format(time.RFC3339) + `",
				"from": {"id": "fan-1", "name": "Eva", "username": "eva"},
				"canReply": true
			}
		}
	}`)

	// While unresolved, webhook returns retryable error and stores nothing.
	err = s.ApplyZernioWebhookEvent(ctx, zAcct.ID, webhookPayload)
	require.ErrorIs(t, err, errExternalPublishPending)

	count, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("social_account_id = ?", zAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count)

	// Once OpenPost publish reconciles its external_id, retry attaches to the rendition.
	_, err = s.db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("status = ?, external_id = 'post-just-published'", models.RenditionStatusPublished).
		Where("id = 'r-inflight'").Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.ProviderDelivery)(nil)).
		Set("state = 'live', external_id = 'post-just-published'").
		Where("id = 'pd-inflight'").Exec(ctx)
	require.NoError(t, err)

	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, webhookPayload))

	var stored models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("remote_id = 'zacc:post-just-published:cm-1'").Scan(ctx))
	require.Equal(t, "r-inflight", stored.RenditionID, "reconciled OpenPost post must never be labeled external")
}

func TestZernioHourlyCommentReadBudgetExhaustionDefersWithoutFailure(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 23, 0, 0, time.UTC)
	windowStart := now.Truncate(time.Hour)
	nextHour := windowStart.Add(time.Hour)
	s.now = func() time.Time { return now }

	zAcct := setupZernioAccount(t, s, "z-budget", "instagram", "ig-budget", now)
	features := &fakeZernioFeatures{
		support: platform.EngagementSupport{Enabled: true, CanReply: true},
		commentsByPost: map[string][]platform.Comment{
			"ext-post-b": {{ID: "zacc:ext-post-b:c1", Text: "hi", CreatedAt: now.Add(time.Minute).Format(time.RFC3339)}},
			"own-post-b": {{ID: "zacc:own-post-b:c1", Text: "hi", CreatedAt: now.Add(time.Minute).Format(time.RFC3339)}},
		},
	}
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures { return features }

	setting, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID:              "r-budget",
		PublicationID:   "p",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		TargetKey:       "zernio:ig-b",
		ExternalID:      "own-post-b",
		Status:          models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	state := &models.ExternalPostEngagementSyncState{
		ID:              "ext-state-budget",
		WorkspaceID:     "w",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		ExternalPostID:  "ext-post-b",
		Status:          "pending",
		NextSyncAt:      now,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	_, err = s.db.NewInsert().Model(state).Exec(ctx)
	require.NoError(t, err)

	// Pre-fill hourly budget to 1499; 1 more reservation succeeds, next fails.
	_, err = s.db.NewInsert().Model(&models.ZernioCommentReadBudget{
		BudgetKey:    "instance",
		WindowStart:  windowStart,
		RequestsUsed: zernioCommentHourlyBudget - 1,
		UpdatedAt:    now,
	}).Exec(ctx)
	require.NoError(t, err)

	ok, err := s.reserveZernioCommentRead(ctx, zAcct)
	require.NoError(t, err)
	require.True(t, ok)

	// Budget is now at 1500/1500: rendition sync, external post sync, and discovery all defer to nextHour without calling Zernio.
	require.NoError(t, s.syncEngagement(ctx, "r-budget"))
	require.NoError(t, s.syncExternalPostComments(ctx, state.ID, setting.Generation))
	require.NoError(t, s.syncExternalCommentsDiscovery(ctx, accountActivityJob{AccountID: zAcct.ID, Feed: platform.AccountActivityFeedExternalComments}))

	require.Zero(t, features.listCommentCalls, "exhausted budget must not invoke ListComments")
	require.Zero(t, features.listPostsCalls, "exhausted budget must not invoke ListCommentedPosts")

	var rendSync models.EngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&rendSync).Where("rendition_id = 'r-budget'").Scan(ctx))
	require.Equal(t, "budget_exhausted", rendSync.Status)
	require.True(t, rendSync.NextSyncAt.Equal(nextHour))

	var extSync models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&extSync).Where("id = ?", state.ID).Scan(ctx))
	require.Equal(t, "budget_exhausted", extSync.Status)
	require.True(t, extSync.NextSyncAt.Equal(nextHour))

	var discSync models.EngagementAccountSyncState
	require.NoError(t, s.db.NewSelect().Model(&discSync).Where("social_account_id = ? AND feed = ?", zAcct.ID, platform.AccountActivityFeedExternalComments).Scan(ctx))
	require.Equal(t, "budget_exhausted", discSync.Status)
	require.True(t, discSync.NextSyncAt.Equal(nextHour))

	// Next UTC hour resets the window and allows reads again.
	s.now = func() time.Time { return nextHour.Add(time.Minute) }
	require.NoError(t, s.syncExternalPostComments(ctx, state.ID, setting.Generation))
	require.Equal(t, 1, features.listCommentCalls)
}

func TestDirectFacebookWebhookExternalCommentAndOpenPostAliasMatch(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.tokenSource = moderationTokens{}
	s.notifications = notifications.NewService(s.db)

	fbAcct := models.SocialAccount{
		ID:              "fb-1",
		WorkspaceID:     "w",
		Platform:        "facebook",
		AccountID:       "page-1",
		AccountUsername: "founderpage",
		Slug:            "fb-1",
		AccessTokenEnc:  []byte("token"),
		IsActive:        true,
	}
	_, err := s.db.NewInsert().Model(&fbAcct).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: fbAcct.ID,
		WorkspaceID:     "w",
		Feature:         "engagement",
		Enabled:         true,
		DecidedAt:       now,
	}).Exec(ctx)
	require.NoError(t, err)

	provider := &fakeNativeEngagementProvider{
		fbComment: platform.Comment{
			ID:             "fb-comment-1",
			ConversationID: "page-1_ext99",
			AuthorID:       "fb-user-1",
			AuthorName:     "Clara",
			Text:           "Great Facebook post!",
			CreatedAt:      now.Add(5 * time.Minute).Format(time.RFC3339),
			CanReply:       true,
		},
		fbPermalink: "https://www.facebook.com/founderpage/posts/ext99",
	}
	platformtest.Add(&s.Adapters, "facebook", provider)

	// Case 1: Disabled -> external Facebook comment webhook stores nothing.
	extEvent := json.RawMessage(`{"field":"feed","value":{"item":"comment","verb":"add","comment_id":"fb-comment-1","post_id":"page-1_ext99"}}`)
	require.NoError(t, s.RefreshFromWebhook(ctx, fbAcct.ID, extEvent))
	count, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("social_account_id = ?", fbAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count)

	// Case 2: Enabled -> external Facebook comment webhook hydrates and persists.
	_, err = s.SetExternalCommentSetting(ctx, "w", fbAcct.ID, "u", true)
	require.NoError(t, err)
	require.NoError(t, s.RefreshFromWebhook(ctx, fbAcct.ID, extEvent))

	var stored models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("social_account_id = ? AND remote_id = 'fb-comment-1'", fbAcct.ID).Scan(ctx))
	require.Empty(t, stored.RenditionID)
	require.Equal(t, "page-1_ext99", stored.ConversationRemoteID)
	require.Contains(t, stored.SubjectJSON, "https://www.facebook.com/founderpage/posts/ext99")

	// Case 3: OpenPost photo post alias match -> enqueues rendition sync instead of storing external.
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID:              "r-fb-photo",
		PublicationID:   "p",
		SocialAccountID: fbAcct.ID,
		Platform:        "facebook",
		TargetKey:       "facebook:page-1",
		ExternalID:      "photo-555",
		Status:          models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	provider.fbComment = platform.Comment{
		ID:             "fb-comment-photo",
		ConversationID: "page-1_story555",
		AuthorID:       "fb-user-2",
		AuthorName:     "Dan",
		Text:           "Nice photo!",
		CreatedAt:      now.Add(6 * time.Minute).Format(time.RFC3339),
		CanReply:       true,
	}
	provider.fbAliases = []string{"photo-555"}

	photoEvent := json.RawMessage(`{"field":"feed","value":{"item":"comment","verb":"add","comment_id":"fb-comment-photo","post_id":"page-1_story555"}}`)
	require.NoError(t, s.RefreshFromWebhook(ctx, fbAcct.ID, photoEvent))

	existsExternal, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("remote_id = 'fb-comment-photo'").Exists(ctx)
	require.NoError(t, err)
	require.False(t, existsExternal, "OpenPost photo post must not be persisted as external comment")

	var syncJobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&syncJobs).Where("type = ? AND payload::text LIKE '%r-fb-photo%'", JobTypeEngagementSync).Scan(ctx))
	require.Len(t, syncJobs, 1, "OpenPost photo post alias match must enqueue rendition sync")
}

func TestDirectBlueskyExternalReplyFeedDiscovery(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	enabledAt := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return enabledAt }
	s.tokenSource = moderationTokens{}
	s.notifications = notifications.NewService(s.db)

	const ownRootURI = "at://did:plc:me/app.bsky.feed.post/own-post"
	const extRootURI = "at://did:plc:me/app.bsky.feed.post/ext-post"

	_, err := s.db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("external_id = ?", `{"uri":"`+ownRootURI+`","cid":"cid-own"}`).
		Where("id = 'r'").Exec(ctx)
	require.NoError(t, err)

	provider := &fakeExternalReplyBlueskyProvider{
		pages: map[string]platform.AccountActivityPage{
			"": {
				Items: []platform.AccountActivityItem{
					{
						Kind:       "comment",
						ObservedAt: enabledAt.Add(2 * time.Minute),
						Comment: platform.Comment{
							ID:             `{"uri":"at://did:plc:fan/app.bsky.feed.post/r-own","cid":"c1"}`,
							ConversationID: ownRootURI,
							AuthorID:       "did:plc:fan",
							AuthorName:     "Fan",
							Text:           "Reply on OpenPost post",
							CreatedAt:      enabledAt.Add(2 * time.Minute).Format(time.RFC3339),
							CanReply:       true,
						},
						Subject: inboxactivity.EngagementSubject{Kind: "comment", RemoteID: ownRootURI},
					},
					{
						Kind:       "comment",
						ObservedAt: enabledAt.Add(-10 * time.Minute),
						Comment: platform.Comment{
							ID:             `{"uri":"at://did:plc:fan/app.bsky.feed.post/r-ext-old","cid":"c2"}`,
							ConversationID: extRootURI,
							AuthorID:       "did:plc:fan",
							AuthorName:     "Old Fan",
							Text:           "Old reply on external post?",
							CreatedAt:      enabledAt.Add(-10 * time.Minute).Format(time.RFC3339),
							CanReply:       true,
						},
						Subject: inboxactivity.EngagementSubject{Kind: "comment", RemoteID: extRootURI, URL: "https://bsky.app/profile/me/post/ext-post"},
					},
					{
						Kind:       "comment",
						ObservedAt: enabledAt.Add(5 * time.Minute),
						Comment: platform.Comment{
							ID:             `{"uri":"at://did:plc:fan/app.bsky.feed.post/r-ext-new","cid":"c3"}`,
							ConversationID: extRootURI,
							AuthorID:       "did:plc:fan",
							AuthorName:     "New Fan",
							Text:           "New reply on external post?",
							CreatedAt:      enabledAt.Add(5 * time.Minute).Format(time.RFC3339),
							CanReply:       true,
						},
						Subject: inboxactivity.EngagementSubject{Kind: "comment", RemoteID: extRootURI, URL: "https://bsky.app/profile/me/post/ext-post"},
					},
				},
			},
		},
	}
	platformtest.Add(&s.Adapters, "bluesky", provider)

	_, err = s.SetExternalCommentSetting(ctx, "w", "a", "u", true)
	require.NoError(t, err)

	var discJob models.Job
	require.NoError(t, s.db.NewSelect().Model(&discJob).Where("type = ?", jobregistry.TypeEngagementAccountSync).Scan(ctx))
	s.now = func() time.Time { return enabledAt.Add(6 * time.Minute) }
	require.NoError(t, s.HandleJob(ctx, discJob.Type, discJob.Payload))

	var extItems []models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&extItems).Where("social_account_id = 'a' AND rendition_id IS NULL").Order("remote_created_at ASC").Scan(ctx))
	require.Len(t, extItems, 2, "own OpenPost post reply must be skipped; 2 external replies stored")
	require.Equal(t, "Old reply on external post?", extItems[0].Body)
	require.Equal(t, "New reply on external post?", extItems[1].Body)

	// Old reply is backfilled (not in WaitingItems, zero notifications); new reply is live.
	waiting, _, err := s.ListWaiting(ctx, actor, "w", 50)
	require.NoError(t, err)
	waitingIDs := make([]string, 0, len(waiting))
	for _, w := range waiting {
		waitingIDs = append(waitingIDs, w.ID)
	}
	require.NotContains(t, waitingIDs, extItems[0].ID)
	require.Contains(t, waitingIDs, extItems[1].ID)

	notifOld, err := s.db.NewSelect().Model((*models.UserNotification)(nil)).
		Where("workspace_id = 'w' AND payload_json::text LIKE ?", "%"+extItems[0].ID+"%").Count(ctx)
	require.NoError(t, err)
	notifNew, err := s.db.NewSelect().Model((*models.UserNotification)(nil)).
		Where("workspace_id = 'w' AND payload_json::text LIKE ?", "%"+extItems[1].ID+"%").Count(ctx)
	require.NoError(t, err)
	require.Zero(t, notifOld)
	require.Equal(t, int64(1), notifNew)

	var acctState models.EngagementAccountSyncState
	require.NoError(t, s.db.NewSelect().Model(&acctState).Where("social_account_id = 'a' AND feed = ?", platform.AccountActivityFeedExternalComments).Scan(ctx))
	require.Equal(t, "ok", acctState.Status)
	require.Equal(t, enabledAt.Add(6*time.Minute+externalDiscoveryCadence), acctState.NextSyncAt)
}

func TestErrCommentThreadTruncatedPersistsPartialComments(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	zAcct := setupZernioAccount(t, s, "z-trunc", "instagram", "ig-trunc", now)
	_, err := s.db.NewInsert().Model(&models.Rendition{
		ID:              "r-trunc",
		PublicationID:   "p",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		TargetKey:       "zernio:ig-t",
		ExternalID:      "own-post-trunc",
		Status:          models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)

	features := &fakeZernioFeatures{
		support: platform.EngagementSupport{Enabled: true, CanReply: true},
		commentsByPost: map[string][]platform.Comment{
			"own-post-trunc": {
				{ID: "zacc:own-post-trunc:c1", ConversationID: "own-post-trunc", AuthorName: "Pat", Text: "Partial own comment", CreatedAt: now.Add(time.Minute).Format(time.RFC3339), CanReply: true},
			},
			"ext-post-trunc": {
				{ID: "zacc:ext-post-trunc:c1", ConversationID: "ext-post-trunc", AuthorName: "Kim", Text: "Partial external comment", CreatedAt: now.Add(time.Minute).Format(time.RFC3339), CanReply: true},
			},
			"empty-post-trunc": nil,
		},
		commentsErr: platform.ErrCommentThreadTruncated,
	}
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures { return features }

	setting, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	// 1. OpenPost rendition sync with truncated thread + partial comments -> persists cleanly & status == "ok".
	require.NoError(t, s.syncEngagement(ctx, "r-trunc"))
	var ownItem models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&ownItem).Where("remote_id = 'zacc:own-post-trunc:c1'").Scan(ctx))
	require.Equal(t, "Partial own comment", ownItem.Body)
	var rendState models.EngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&rendState).Where("rendition_id = 'r-trunc'").Scan(ctx))
	require.Equal(t, "ok", rendState.Status)

	// 2. External post sync with truncated thread + partial comments -> persists cleanly & status == "ok".
	extState := &models.ExternalPostEngagementSyncState{
		ID:              "ext-state-trunc",
		WorkspaceID:     "w",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		ExternalPostID:  "ext-post-trunc",
		Status:          "pending",
		NextSyncAt:      now,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	_, err = s.db.NewInsert().Model(extState).Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, s.syncExternalPostComments(ctx, extState.ID, setting.Generation))

	var extItem models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&extItem).Where("remote_id = 'zacc:ext-post-trunc:c1'").Scan(ctx))
	require.Equal(t, "Partial external comment", extItem.Body)
	var updatedExt models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&updatedExt).Where("id = ?", extState.ID).Scan(ctx))
	require.Equal(t, "ok", updatedExt.Status)
	require.Equal(t, 1, updatedExt.LastCommentCount)

	// 3. Truncated error with zero comments still records a read failure.
	emptyExtState := &models.ExternalPostEngagementSyncState{
		ID:              "ext-state-trunc-empty",
		WorkspaceID:     "w",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		ExternalPostID:  "empty-post-trunc",
		Status:          "pending",
		NextSyncAt:      now,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	_, err = s.db.NewInsert().Model(emptyExtState).Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, s.syncExternalPostComments(ctx, emptyExtState.ID, setting.Generation))
	var failedExt models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&failedExt).Where("id = ?", emptyExtState.ID).Scan(ctx))
	require.NotEqual(t, "ok", failedExt.Status)
}

func TestDirectYouTubeNativePostDiscoveryCapAndLateReceiptCleanup(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.tokenSource = moderationTokens{}

	ytAcct := models.SocialAccount{
		ID:              "yt-1",
		WorkspaceID:     "w",
		Platform:        "youtube",
		AccountID:       "UC-chan-1",
		AccountUsername: "founderchan",
		Slug:            "yt-1",
		AccessTokenEnc:  []byte("token"),
		IsActive:        true,
	}
	_, err := s.db.NewInsert().Model(&ytAcct).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: ytAcct.ID,
		WorkspaceID:     "w",
		Feature:         "engagement",
		Enabled:         true,
		DecidedAt:       now,
	}).Exec(ctx)
	require.NoError(t, err)

	// Seed 7 external videos so YouTube discovery caps at 5 newest, and sweep caps at 2 per sweep.
	items := make([]platform.NativePostItem, 0, 7)
	for i := range 7 {
		items = append(items, platform.NativePostItem{
			ProviderPostID: "vid-" + string(rune('a'+i)),
			Title:          "Video " + string(rune('A'+i)),
			ExternalURL:    weblink.Clean("https://www.youtube.com/watch?v=vid-" + string(rune('a'+i))),
			PublishedAt:    now.Add(-time.Duration(i+1) * time.Hour),
			Origin:         platform.ImportedPostOriginExternal,
		})
	}
	provider := &fakeNativeEngagementProvider{
		nativePage: platform.NativePostPage{Items: items, Coverage: platform.NativePostComplete},
	}
	platformtest.Add(&s.Adapters, "youtube", provider)

	setting, err := s.SetExternalCommentSetting(ctx, "w", ytAcct.ID, "u", true)
	require.NoError(t, err)

	var discJob models.Job
	require.NoError(t, s.db.NewSelect().Model(&discJob).Where("type = ?", jobregistry.TypeEngagementAccountSync).Scan(ctx))
	require.NoError(t, s.HandleJob(ctx, discJob.Type, discJob.Payload))

	var extStates []models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&extStates).Where("social_account_id = ?", ytAcct.ID).Order("external_post_id ASC").Scan(ctx))
	require.Len(t, extStates, 5, "direct YouTube discovery must cap at 5 newest external posts")

	_, err = s.RefreshWorkspace(ctx, actor, "w", false)
	require.NoError(t, err)
	extJobsCount, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", JobTypeEngagementExternalSync).Count(ctx)
	require.NoError(t, err)
	require.Equal(t, int64(2), extJobsCount, "direct YouTube sweep must cap per-post syncs at 2")

	// Late receipt reconciliation: vid-a now matches a published OpenPost rendition -> syncExternalPostComments deletes the external state row.
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID:              "r-yt-late",
		PublicationID:   "p",
		SocialAccountID: ytAcct.ID,
		Platform:        "youtube",
		TargetKey:       "youtube:UC-chan-1",
		ExternalID:      "vid-a",
		Status:          models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)

	require.NoError(t, s.syncExternalPostComments(ctx, extStates[0].ID, setting.Generation))
	stillExists, err := s.db.NewSelect().Model((*models.ExternalPostEngagementSyncState)(nil)).Where("id = ?", extStates[0].ID).Exists(ctx)
	require.NoError(t, err)
	require.False(t, stillExists, "late-reconciled OpenPost rendition must delete the external sync state row")
}

func seedUnresolvedPublish(t *testing.T, s *Service, account models.SocialAccount, renditionID, deliveryState string, now time.Time) {
	t.Helper()
	ctx := t.Context()
	attemptAt := now.Add(-2 * time.Minute)
	_, err := s.db.NewInsert().Model(&models.Rendition{
		ID:              renditionID,
		PublicationID:   "p",
		SocialAccountID: account.ID,
		Platform:        account.Platform,
		TargetKey:       account.Platform + ":" + renditionID,
		Status:          models.RenditionStatusPublishing,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.PublicationAuthorization{
		ID:                  "auth-" + renditionID,
		BatchID:             "batch-" + renditionID,
		WorkspaceID:         account.WorkspaceID,
		PublicationID:       "p",
		RenditionID:         renditionID,
		SocialAccountID:     account.ID,
		TargetKey:           account.Platform + ":" + renditionID,
		Action:              "publish",
		ActorOrigin:         "legacy",
		ActorUserID:         "u",
		PublicationRevision: 1,
		ContentHash:         "sha256:content",
		MediaHash:           "sha256:media",
		SettingsHash:        "sha256:settings",
		PolicyMode:          "immediate",
		ConfirmedAt:         attemptAt,
		ScheduledAt:         attemptAt,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.ProviderWriteAttempt{
		ID:                 "att-" + renditionID,
		AuthorizationID:    "auth-" + renditionID,
		OperationID:        "op-" + renditionID,
		AttemptNumber:      1,
		WorkspaceID:        account.WorkspaceID,
		PublicationID:      "p",
		RenditionID:        renditionID,
		SocialAccountID:    account.ID,
		TargetKey:          account.Platform + ":" + renditionID,
		Provider:           account.Platform,
		Operation:          "publish",
		PayloadFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		Status:             "sending",
		SubmissionState:    "pending",
		RetrySafety:        "reconcile_only",
		CreatedAt:          attemptAt,
		UpdatedAt:          attemptAt,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.ProviderDelivery{
		ID:                      "pd-" + renditionID,
		WorkspaceID:             account.WorkspaceID,
		PublicationID:           "p",
		RenditionID:             renditionID,
		SocialAccountID:         account.ID,
		TargetKey:               account.Platform + ":" + renditionID,
		Provider:                account.Platform,
		State:                   deliveryState,
		ExternalID:              "",
		CurrentAttemptID:        "att-" + renditionID,
		CurrentAttemptNumber:    1,
		CurrentAttemptCreatedAt: attemptAt,
		CreatedAt:               attemptAt,
		UpdatedAt:               attemptAt,
	}).Exec(ctx)
	require.NoError(t, err)
}

// Regression test for P0 #1: Authority, lease, and generation fencing.
func TestExternalCommentsAuthorityLeaseAndGenerationFencing(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.tokenSource = moderationTokens{}

	// 1. Grant rotation mints a new generation token even when setting.Generation stays 1.
	grantID := "grant-ext-1"
	_, err := s.db.NewInsert().Model(&models.OAuthGrant{
		ID:             grantID,
		WorkspaceID:    "w",
		Provider:       "instagram",
		AccessTokenEnc: []byte("token"),
		GrantedScopes:  "instagram_basic",
		ConsentedAt:    now.Add(-time.Hour),
	}).Exec(ctx)
	require.NoError(t, err)
	igAcct := models.SocialAccount{
		ID:              "ig-gen",
		WorkspaceID:     "w",
		Platform:        "instagram",
		AccountID:       "ig-remote-gen",
		AccountUsername: "founderig",
		Slug:            "ig-gen",
		OAuthGrantID:    grantID,
		GrantedScopes:   "instagram_basic",
		AccessTokenEnc:  []byte("token"),
		IsActive:        true,
	}
	_, err = s.db.NewInsert().Model(&igAcct).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: igAcct.ID,
		WorkspaceID:     "w",
		Feature:         "engagement",
		Enabled:         true,
		DecidedAt:       now,
	}).Exec(ctx)
	require.NoError(t, err)

	provider := &fakeNativeEngagementProvider{
		nativePage: platform.NativePostPage{
			Items: []platform.NativePostItem{{ProviderPostID: "stale-post", Title: "Should be fenced", PublishedAt: now.Add(-time.Hour)}},
		},
	}
	platformtest.Add(&s.Adapters, "instagram", provider)

	setting, err := s.SetExternalCommentSetting(ctx, "w", igAcct.ID, "u", true)
	require.NoError(t, err)
	var firstState models.EngagementAccountSyncState
	require.NoError(t, s.db.NewSelect().Model(&firstState).Where("social_account_id = ? AND feed = ?", igAcct.ID, platform.AccountActivityFeedExternalComments).Scan(ctx))
	require.True(t, externalDiscoveryGenerationMatchesSetting(firstState.Generation, setting.Generation))

	// Rotate grant consent timestamp -> prepareExternalDiscoveryState must mint a fresh generation token.
	_, err = s.db.NewUpdate().Model((*models.OAuthGrant)(nil)).
		Set("consented_at = ?", now.Add(time.Minute)).
		Where("id = ?", grantID).Exec(ctx)
	require.NoError(t, err)
	rotatedState, err := s.prepareExternalDiscoveryState(ctx, igAcct, models.AccountExternalCommentSetting{
		SocialAccountID: igAcct.ID, WorkspaceID: "w", Enabled: true, EnabledAt: now, Generation: setting.Generation,
	}, false)
	require.NoError(t, err)
	require.NotEqual(t, firstState.Generation, rotatedState.Generation, "grant rotation must mint a fresh generation token")
	require.True(t, externalDiscoveryGenerationMatchesSetting(rotatedState.Generation, setting.Generation))

	// Stale discovery job carrying the pre-rotation generation token must be fenced out.
	require.NoError(t, s.syncExternalCommentsDiscovery(ctx, accountActivityJob{
		AccountID:  igAcct.ID,
		Feed:       platform.AccountActivityFeedExternalComments,
		Generation: firstState.Generation,
	}))
	extCount, err := s.db.NewSelect().Model((*models.ExternalPostEngagementSyncState)(nil)).Where("social_account_id = ?", igAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, extCount, "stale generation discovery job must not write posts")

	// 2. Zernio publishing_connections.revoked_at mid-ListComments fences both commit and recordExternalPostError.
	zAcct := setupZernioAccount(t, s, "z-revoke", "instagram", "ig-rev", now)
	features := &fakeZernioFeatures{
		support: platform.EngagementSupport{Enabled: true, CanReply: true},
		commentsByPost: map[string][]platform.Comment{
			"ext-rev-1": {{ID: "zacc:ext-rev-1:c1", Text: "must not persist", CreatedAt: now.Add(time.Minute).Format(time.RFC3339)}},
		},
		onListComments: func() {
			_, revErr := s.db.ExecContext(ctx, "UPDATE publishing_connections SET revoked_at = ? WHERE id = ?", now, "instance:w")
			require.NoError(t, revErr)
		},
	}
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures { return features }

	zSetting, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)
	revState := &models.ExternalPostEngagementSyncState{
		ID:              "ext-state-rev",
		WorkspaceID:     "w",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		ExternalPostID:  "ext-rev-1",
		Status:          "pending",
		NextSyncAt:      now,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	_, err = s.db.NewInsert().Model(revState).Exec(ctx)
	require.NoError(t, err)

	// Commit path fenced on revoked connection.
	require.NoError(t, s.syncExternalPostComments(ctx, revState.ID, zSetting.Generation))
	itemCount, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("social_account_id = ?", zAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, itemCount, "revoked Zernio connection must fence comment persistence")
	var storedRev models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&storedRev).Where("id = ?", revState.ID).Scan(ctx))
	require.Equal(t, "pending", storedRev.Status)

	// Unrevoke, then test error path fenced when revoked mid-call.
	_, err = s.db.ExecContext(ctx, "UPDATE publishing_connections SET revoked_at = NULL WHERE id = ?", "instance:w")
	require.NoError(t, err)
	features.commentsErr = &platform.HTTPError{StatusCode: http.StatusUnauthorized, Code: "unauthorized"}
	require.NoError(t, s.syncExternalPostComments(ctx, revState.ID, zSetting.Generation))
	require.NoError(t, s.db.NewSelect().Model(&storedRev).Where("id = ?", revState.ID).Scan(ctx))
	require.Equal(t, "pending", storedRev.Status, "recordExternalPostError must fence when connection was revoked mid-call")

	// 3. Stale job lease fences late-reconciled delete.
	_, err = s.db.ExecContext(ctx, "UPDATE publishing_connections SET revoked_at = NULL WHERE id = ?", "instance:w")
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID:              "r-late-lease",
		PublicationID:   "p",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		TargetKey:       "zernio:rev",
		ExternalID:      "ext-rev-1",
		Status:          models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Job{
		ID:              "job-stale-lease",
		Type:            JobTypeEngagementExternalSync,
		Payload:         "{}",
		Status:          jobregistry.StatusProcessing,
		LeaseGeneration: 2,
		MaxAttempts:     5,
	}).Exec(ctx)
	require.NoError(t, err)
	staleCtx := providerwrite.WithJobExecution(ctx, "job-stale-lease", 1, now, 1)
	require.NoError(t, s.syncExternalPostComments(staleCtx, revState.ID, zSetting.Generation))
	stillThere, err := s.db.NewSelect().Model((*models.ExternalPostEngagementSyncState)(nil)).Where("id = ?", revState.ID).Exists(ctx)
	require.NoError(t, err)
	require.True(t, stillThere, "stale job lease must fence late-reconciled external state deletion")
}

// Regression test for P1 #2: comment.deleted ghost rows, parent preservation, and metadata skip.
func TestCommentDeletedNoGhostRowsPreservesParentAndSkipsPostMetadata(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	zAcct := setupZernioAccount(t, s, "z-del", "instagram", "ig-del", now)
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures {
		return &fakeZernioFeatures{support: platform.EngagementSupport{Enabled: true, CanReply: true}}
	}
	_, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	// 1. Unknown platformless comment.deleted must NOT create a ghost row or external post sync state.
	ghostDelete := []byte(`{
		"id": "evt-del-ghost",
		"type": "comment.deleted",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc:ext-post-ghost:cm-unknown",
				"accountId": "zacc",
				"platformPostId": "ext-post-ghost",
				"post": {"content": "Should not be upserted on delete", "permalink": "https://www.instagram.com/p/ghost/"}
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, ghostDelete))

	itemCount, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("social_account_id = ?", zAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, itemCount, "comment.deleted for an unknown comment must not insert a ghost row")

	extStateCount, err := s.db.NewSelect().Model((*models.ExternalPostEngagementSyncState)(nil)).Where("social_account_id = ?", zAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, extStateCount, "comment.deleted must skip upsertZernioWebhookPostMetadataTx")

	// 2. Existing reply comment soft-deleted without parentId preserves ParentRemoteID.
	const parentID = "zacc:ext-post-parent:cm-root"
	const replyID = "zacc:ext-post-parent:cm-reply"
	createReply := []byte(`{
		"id": "evt-create-reply",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "` + replyID + `",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "ext-post-parent",
				"parentId": "` + parentID + `",
				"message": "Reply text",
				"createdTime": "` + now.Add(time.Minute).Format(time.RFC3339) + `",
				"from": {"id": "fan-1", "name": "Lee"}
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, createReply))

	deleteReply := []byte(`{
		"id": "evt-del-reply",
		"type": "comment.deleted",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "` + replyID + `",
				"accountId": "zacc",
				"platformPostId": "ext-post-parent"
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, deleteReply))

	var stored models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("remote_id = ?", replyID).Scan(ctx))
	require.False(t, stored.DeletedAt.IsZero(), "existing comment must be soft-deleted")
	require.Empty(t, stored.Body)
	require.Equal(t, parentID, stored.ParentRemoteID, "existing ParentRemoteID must be preserved on delete")
}

// Regression test for P1 #3: event.Truncated == true on rendition and external paths.
func TestZernioTruncatedWebhookPreservesExistingAndEnqueuesSync(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	zAcct := setupZernioAccount(t, s, "z-trunc-wh", "instagram", "ig-tw", now)
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures {
		return &fakeZernioFeatures{support: platform.EngagementSupport{Enabled: true, CanReply: true}}
	}
	setting, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	// 1. Rendition path: truncated webhook does NOT overwrite existing comment and enqueues JobTypeEngagementSync.
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID:              "r-trunc-wh",
		PublicationID:   "p",
		SocialAccountID: zAcct.ID,
		Platform:        "instagram",
		TargetKey:       "zernio:tw",
		ExternalID:      "own-post-tw",
		Status:          models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	fullRendition := []byte(`{
		"id": "evt-r-full",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc:own-post-tw:cm-1",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "own-post-tw",
				"message": "Full original rendition comment",
				"createdTime": "` + now.Add(time.Minute).Format(time.RFC3339) + `",
				"from": {"id": "fan-1", "name": "Sam"}
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, fullRendition))

	truncRendition := []byte(`{
		"id": "evt-r-trunc",
		"type": "comment.updated",
		"apiVersion": 2,
		"truncated": true,
		"data": {
			"object": {
				"id": "zacc:own-post-tw:cm-1",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "own-post-tw",
				"message": "Full orig...",
				"from": {"id": "fan-1", "name": "Sam"}
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, truncRendition))

	var rendItem models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&rendItem).Where("remote_id = 'zacc:own-post-tw:cm-1'").Scan(ctx))
	require.Equal(t, "Full original rendition comment", rendItem.Body, "truncated rendition webhook must not overwrite existing body")
	var rendJobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&rendJobs).Where("type = ? AND payload::text LIKE '%r-trunc-wh%'", JobTypeEngagementSync).Scan(ctx))
	require.Len(t, rendJobs, 1, "truncated rendition webhook must enqueue immediate rendition sync")

	// 2. External path with existing comment & post_excerpt: preserves both, bumps next_sync_at=now, enqueues external sync.
	fullExternal := []byte(`{
		"id": "evt-ext-full",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc:ext-post-tw:cm-1",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "ext-post-tw",
				"message": "Full original external comment",
				"createdTime": "` + now.Add(time.Minute).Format(time.RFC3339) + `",
				"from": {"id": "fan-2", "name": "Kai"},
				"post": {"content": "Full original post excerpt", "permalink": "https://www.instagram.com/p/tw/"}
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, fullExternal))

	truncExternal := []byte(`{
		"id": "evt-ext-trunc",
		"type": "comment.updated",
		"apiVersion": 2,
		"truncated": true,
		"data": {
			"object": {
				"id": "zacc:ext-post-tw:cm-1",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "ext-post-tw",
				"message": "Trunc...",
				"from": {"id": "fan-2", "name": "Kai"},
				"post": {"content": "Trunc post..."}
			}
		}
	}`)
	syncNow := now.Add(2 * time.Minute)
	s.now = func() time.Time { return syncNow }
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, truncExternal))

	var extItem models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&extItem).Where("remote_id = 'zacc:ext-post-tw:cm-1'").Scan(ctx))
	require.Equal(t, "Full original external comment", extItem.Body, "truncated external webhook must not overwrite existing item body")

	var extState models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&extState).Where("social_account_id = ? AND external_post_id = 'ext-post-tw'", zAcct.ID).Scan(ctx))
	require.Equal(t, "Full original post excerpt", extState.PostExcerpt, "truncated external webhook must not overwrite existing post_excerpt")
	require.True(t, extState.NextSyncAt.Equal(syncNow))

	// 3. Brand-new external post with truncated webhook and NO excerpt or URL still inserts pending state and enqueues JobTypeEngagementExternalSync.
	truncNewExternal := []byte(`{
		"id": "evt-ext-new-trunc",
		"type": "comment.received",
		"apiVersion": 2,
		"truncated": true,
		"data": {
			"object": {
				"id": "zacc:ext-post-new-tw:cm-1",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "ext-post-new-tw",
				"message": "Truncated new...",
				"from": {"id": "fan-3", "name": "Bo"}
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, truncNewExternal))

	var newExtState models.ExternalPostEngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&newExtState).Where("social_account_id = ? AND external_post_id = 'ext-post-new-tw'", zAcct.ID).Scan(ctx))
	require.Equal(t, "pending", newExtState.Status)
	require.True(t, newExtState.NextSyncAt.Equal(syncNow))

	var extJobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&extJobs).Where("type = ?", JobTypeEngagementExternalSync).Scan(ctx))
	require.Len(t, extJobs, 2)
	var decoded externalPostSyncJob
	for _, j := range extJobs {
		require.NoError(t, json.Unmarshal([]byte(j.Payload), &decoded))
		require.Equal(t, setting.Generation, decoded.Generation)
	}
}

// Regression test for P1 #4: direct Facebook remove, Instagram alias order, and unresolved publish deferral.
func TestDirectFacebookRemoveAndInstagramAliasAndUnresolvedPublish(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.tokenSource = moderationTokens{}

	// 1. Direct Facebook verb == "remove": soft-deletes without calling Graph API and enqueues rendition sync when matched.
	fbAcct := models.SocialAccount{
		ID: "fb-rem", WorkspaceID: "w", Platform: "facebook", AccountID: "page-rem",
		AccountUsername: "fbrem", Slug: "fb-rem", AccessTokenEnc: []byte("tok"), IsActive: true,
	}
	_, err := s.db.NewInsert().Model(&fbAcct).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: fbAcct.ID, WorkspaceID: "w", Feature: "engagement", Enabled: true, DecidedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID: "r-fb-rem", PublicationID: "p", SocialAccountID: fbAcct.ID, Platform: "facebook",
		TargetKey: "facebook:page-rem", ExternalID: "page-rem_post1", Status: models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.EngagementItem{
		ID: "item-fb-rem", WorkspaceID: "w", RenditionID: "r-fb-rem", Kind: "comment",
		SocialAccountID: fbAcct.ID, Platform: "facebook", RemoteID: "fb-cm-rem",
		NativeRemoteID: "fb-cm-rem", ConversationRemoteID: "page-rem_post1",
		AuthorName: "Pat", Body: "To be removed", CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	fbProvider := &fakeNativeEngagementProvider{}
	platformtest.Add(&s.Adapters, "facebook", fbProvider)

	removeEvent := json.RawMessage(`{"field":"feed","value":{"item":"comment","verb":"remove","comment_id":"fb-cm-rem","post_id":"page-rem_post1"}}`)
	require.NoError(t, s.RefreshFromWebhook(ctx, fbAcct.ID, removeEvent))
	require.Zero(t, fbProvider.fbReadCalls, "Facebook verb==remove must not call ReadFacebookWebhookComment")

	var removedItem models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&removedItem).Where("id = 'item-fb-rem'").Scan(ctx))
	require.False(t, removedItem.DeletedAt.IsZero())
	require.Empty(t, removedItem.Body)

	var fbSyncJobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&fbSyncJobs).Where("type = ? AND payload::text LIKE '%r-fb-rem%'", JobTypeEngagementSync).Scan(ctx))
	require.Len(t, fbSyncJobs, 1, "Facebook comment remove on rendition must enqueue JobTypeEngagementSync")

	// 2. Direct Instagram carousel alias match BEFORE isExternalCommentsEffective and ReadWebhookComment.
	igAcct := models.SocialAccount{
		ID: "ig-wh", WorkspaceID: "w", Platform: "instagram", AccountID: "ig-acc-wh",
		AccountUsername: "igwh", Slug: "ig-wh", AccessTokenEnc: []byte("tok"), IsActive: true,
	}
	_, err = s.db.NewInsert().Model(&igAcct).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: igAcct.ID, WorkspaceID: "w", Feature: "engagement", Enabled: true, DecidedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID: "r-ig-carousel", PublicationID: "p", SocialAccountID: igAcct.ID, Platform: "instagram",
		TargetKey: "instagram:ig-acc-wh", ExternalID: "179001,179002", Status: models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)

	igProvider := &fakeNativeEngagementProvider{
		igComment: platform.Comment{
			ID: "ig-cm-ext", ConversationID: "179999", AuthorName: "Fan", Text: "External!", CreatedAt: now.Add(time.Minute).Format(time.RFC3339),
		},
		igPermalink: "https://www.instagram.com/p/ext/",
	}
	platformtest.Add(&s.Adapters, "instagram", igProvider)

	// External comments are DISABLED; webhook for carousel child 179002 still matches OpenPost rendition without calling ReadWebhookComment.
	carouselEvent := json.RawMessage(`{"field":"comments","value":{"id":"ig-cm-car","media":{"id":"179002"}}}`)
	require.NoError(t, s.RefreshFromWebhook(ctx, igAcct.ID, carouselEvent))
	require.Zero(t, igProvider.igReadCalls, "Instagram OpenPost carousel alias must not call ReadWebhookComment")
	var igSyncJobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&igSyncJobs).Where("type = ? AND payload::text LIKE '%r-ig-carousel%'", JobTypeEngagementSync).Scan(ctx))
	require.Len(t, igSyncJobs, 1, "Instagram carousel alias must enqueue JobTypeEngagementSync even when external comments are off")

	// 3. Direct Instagram unresolved publish deferral (both before ReadWebhookComment and inside persistExternalWebhookComment tx).
	_, err = s.SetExternalCommentSetting(ctx, "w", igAcct.ID, "u", true)
	require.NoError(t, err)
	seedUnresolvedPublish(t, s, igAcct, "r-ig-inflight", "processing", now)

	unknownIGEvent := json.RawMessage(`{"field":"comments","value":{"id":"ig-cm-unk","media":{"id":"179999"}}}`)
	err = s.RefreshFromWebhook(ctx, igAcct.ID, unknownIGEvent)
	require.ErrorIs(t, err, errExternalPublishPending)
	require.Zero(t, igProvider.igReadCalls, "unresolved publish before read must defer without calling ReadWebhookComment")

	// Resolve first publish, then start a second unresolved publish DURING ReadWebhookComment to test tx re-check.
	_, err = s.db.NewUpdate().Model((*models.ProviderDelivery)(nil)).
		Set("state = 'live', external_id = '179888'").Where("id = 'pd-r-ig-inflight'").Exec(ctx)
	require.NoError(t, err)
	igProvider.onIGRead = func() {
		seedUnresolvedPublish(t, s, igAcct, "r-ig-race", "processing", now)
	}
	err = s.RefreshFromWebhook(ctx, igAcct.ID, unknownIGEvent)
	require.ErrorIs(t, err, errExternalPublishPending, "persistExternalWebhookComment tx must re-check HasActiveUnresolvedPublish")
	igExtCount, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("social_account_id = ?", igAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, igExtCount)
}

// Regression test for P1 #5: findPublishedRenditionByCandidates searches segments, deliveries, TikTok URLs, and >200 renditions.
func TestFindPublishedRenditionByCandidatesNormalizedFallback(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)

	// 1. Bluesky rendition_segments JSON receipt buried past 205 newer renditions.
	bskyAcct := models.SocialAccount{ID: "a", WorkspaceID: "w", Platform: "bluesky"}
	oldTime := now.Add(-10 * time.Hour)
	_, err := s.db.NewInsert().Model(&models.Rendition{
		ID: "r-bsky-old-seg", PublicationID: "p", SocialAccountID: "a", Platform: "bluesky",
		TargetKey: "bluesky:seg", ExternalID: "root-id", Status: models.RenditionStatusPublished,
		CreatedAt: oldTime, UpdatedAt: oldTime,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.PublicationSegment{
		ID: "ps-old-1", PublicationID: "p", Position: 0,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.RenditionSegment{
		ID: "rs-old-1", RenditionID: "r-bsky-old-seg", PublicationSegmentID: "ps-old-1", Position: 1,
		ExternalID: `{"uri":"at://did:plc:me/app.bsky.feed.post/seg-deep","cid":"bafy1"}`,
		Status:     "published",
	}).Exec(ctx)
	require.NoError(t, err)

	bulk := make([]models.Rendition, 0, 205)
	for i := range 205 {
		ts := now.Add(-time.Duration(i) * time.Second)
		bulk = append(bulk, models.Rendition{
			ID: fmt.Sprintf("r-filler-%03d", i), PublicationID: "p", SocialAccountID: "a", Platform: "bluesky",
			TargetKey: fmt.Sprintf("bluesky:f:%d", i), ExternalID: fmt.Sprintf("other-%d", i),
			Status: models.RenditionStatusPublished, CreatedAt: ts, UpdatedAt: ts,
		})
	}
	_, err = s.db.NewInsert().Model(&bulk).Exec(ctx)
	require.NoError(t, err)

	found, ok, err := s.findPublishedRenditionByCandidates(ctx, bskyAcct, []string{"at://did:plc:me/app.bsky.feed.post/seg-deep"})
	require.NoError(t, err)
	require.True(t, ok, "must find rendition_segments normalized receipt past 200 newer rows")
	require.Equal(t, "r-bsky-old-seg", found.ID)

	// 2. Instagram comma-separated ID in provider_deliveries.
	igAcct := models.SocialAccount{
		ID: "ig-cand", WorkspaceID: "w", Platform: "instagram", AccountID: "ig-c",
		Slug: "ig-cand", AccessTokenEnc: []byte("tok"), IsActive: true,
	}
	_, err = s.db.NewInsert().Model(&igAcct).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID: "r-ig-pd", PublicationID: "p", SocialAccountID: igAcct.ID, Platform: "instagram",
		TargetKey: "instagram:pd", ExternalID: "primary-only", Status: models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.PublicationAuthorization{
		ID: "auth-ig-pd", BatchID: "b-ig-pd", WorkspaceID: "w", PublicationID: "p", RenditionID: "r-ig-pd",
		SocialAccountID: igAcct.ID, TargetKey: "instagram:pd", Action: "publish", ActorOrigin: "legacy",
		ActorUserID: "u", PublicationRevision: 1, ContentHash: "sha256:content", MediaHash: "sha256:media", SettingsHash: "sha256:settings",
		PolicyMode: "immediate", ConfirmedAt: now, ScheduledAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.ProviderWriteAttempt{
		ID: "att-ig-pd", AuthorizationID: "auth-ig-pd", OperationID: "op-ig-pd", AttemptNumber: 1,
		WorkspaceID: "w", PublicationID: "p", RenditionID: "r-ig-pd", SocialAccountID: igAcct.ID,
		TargetKey: "instagram:pd", Provider: "instagram", Operation: "publish",
		PayloadFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		Status:             "accepted", SubmissionState: "accepted", RetrySafety: "never", CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.ProviderDelivery{
		ID: "pd-ig-multi", WorkspaceID: "w", PublicationID: "p", RenditionID: "r-ig-pd",
		SocialAccountID: igAcct.ID, TargetKey: "instagram:pd", Provider: "instagram", State: "live",
		ExternalID: "179111,179222", CurrentAttemptID: "att-ig-pd", CurrentAttemptNumber: 1,
		CurrentAttemptCreatedAt: now, CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	foundIG, ok, err := s.findPublishedRenditionByCandidates(ctx, igAcct, []string{"179222"})
	require.NoError(t, err)
	require.True(t, ok, "must find comma-separated Instagram ID in provider_deliveries")
	require.Equal(t, "r-ig-pd", foundIG.ID)

	// 3. TikTok rendition with empty external_id and populated external_url.
	ttAcct := models.SocialAccount{
		ID: "tt-cand", WorkspaceID: "w", Platform: "tiktok", AccountID: "tt-c",
		Slug: "tt-cand", AccessTokenEnc: []byte("tok"), IsActive: true,
	}
	_, err = s.db.NewInsert().Model(&ttAcct).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID: "r-tt-url", PublicationID: "p", SocialAccountID: ttAcct.ID, Platform: "tiktok",
		TargetKey: "tiktok:url", ExternalID: "", ExternalURL: "https://www.tiktok.com/@creator/video/7399887766554433221",
		Status: models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)

	foundTT, ok, err := s.findPublishedRenditionByCandidates(ctx, ttAcct, []string{"7399887766554433221"})
	require.NoError(t, err)
	require.True(t, ok, "must find TikTok rendition matched via external_url when external_id is empty")
	require.Equal(t, "r-tt-url", foundTT.ID)
}

// Regression test for P1 #6: initial 30-day cutoff advances watermark and stuck cursor resets on 400/loop.
func TestDirectExternalReplyFeedInitialCutoffAndCursorReset(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.tokenSource = moderationTokens{}

	provider := &fakeExternalReplyBlueskyProvider{
		pages: map[string]platform.AccountActivityPage{
			"": {
				Items: []platform.AccountActivityItem{
					{
						Kind:       "comment",
						ObservedAt: now.Add(-2 * time.Hour),
						Comment: platform.Comment{
							ID: `{"uri":"at://did:plc:fan/app.bsky.feed.post/recent","cid":"c1"}`, ConversationID: "at://did:plc:me/app.bsky.feed.post/ext",
							AuthorID: "did:plc:fan", AuthorName: "Recent", Text: "Within 30 days", CreatedAt: now.Add(-2 * time.Hour).Format(time.RFC3339),
						},
						Subject: inboxactivity.EngagementSubject{Kind: "comment", RemoteID: "at://did:plc:me/app.bsky.feed.post/ext"},
					},
					{
						Kind:       "comment",
						ObservedAt: now.AddDate(0, 0, -35),
						Comment: platform.Comment{
							ID: `{"uri":"at://did:plc:fan/app.bsky.feed.post/ancient","cid":"c2"}`, ConversationID: "at://did:plc:me/app.bsky.feed.post/ext",
							AuthorID: "did:plc:fan", AuthorName: "Old", Text: "Older than 30 days", CreatedAt: now.AddDate(0, 0, -35).Format(time.RFC3339),
						},
						Subject: inboxactivity.EngagementSubject{Kind: "comment", RemoteID: "at://did:plc:me/app.bsky.feed.post/ext"},
					},
				},
				NextCursor: "page-2-should-not-fetch",
			},
			"page-2-should-not-fetch": {
				Items: []platform.AccountActivityItem{},
			},
		},
	}
	platformtest.Add(&s.Adapters, "bluesky", provider)

	_, err := s.SetExternalCommentSetting(ctx, "w", "a", "u", true)
	require.NoError(t, err)
	var discJob models.Job
	require.NoError(t, s.db.NewSelect().Model(&discJob).Where("type = ?", jobregistry.TypeEngagementAccountSync).Scan(ctx))
	require.NoError(t, s.HandleJob(ctx, discJob.Type, discJob.Payload))

	require.Equal(t, []string{""}, provider.cursors, "initial sync must stop at 30-day cutoff instead of fetching page 2")
	var state models.EngagementAccountSyncState
	require.NoError(t, s.db.NewSelect().Model(&state).Where("social_account_id = 'a' AND feed = ?", platform.AccountActivityFeedExternalComments).Scan(ctx))
	require.Equal(t, "ok", state.Status)
	require.Empty(t, state.Cursor)
	require.False(t, state.Watermark.IsZero(), "initial sync stopped by 30-day cutoff must advance watermark")

	// Stuck cursor reset on HTTP 400.
	_, err = s.db.NewUpdate().Model((*models.EngagementAccountSyncState)(nil)).
		Set("cursor = 'bad-cursor'").
		Set("cycle_started_at = ?", now).
		Set("pending_watermark = ?", now).
		Where("social_account_id = 'a' AND feed = ?", platform.AccountActivityFeedExternalComments).Exec(ctx)
	require.NoError(t, err)
	provider.errByC = map[string]error{"bad-cursor": &platform.HTTPError{StatusCode: http.StatusBadRequest, Code: "invalid_cursor"}}
	require.NoError(t, s.HandleJob(ctx, discJob.Type, discJob.Payload))

	require.NoError(t, s.db.NewSelect().Model(&state).Where("social_account_id = 'a' AND feed = ?", platform.AccountActivityFeedExternalComments).Scan(ctx))
	require.Empty(t, state.Cursor, "HTTP 400 on non-empty cursor must reset cursor")
	require.True(t, state.CycleStartedAt.IsZero())
	require.True(t, state.PendingWatermark.IsZero())

	// Stuck cursor reset on repeated cursor loop.
	_, err = s.db.NewUpdate().Model((*models.EngagementAccountSyncState)(nil)).
		Set("cursor = 'loop-cursor'").
		Set("cycle_started_at = ?", now).
		Set("pending_watermark = ?", now).
		Where("social_account_id = 'a' AND feed = ?", platform.AccountActivityFeedExternalComments).Exec(ctx)
	require.NoError(t, err)
	provider.errByC = nil
	provider.pages["loop-cursor"] = platform.AccountActivityPage{NextCursor: "loop-cursor"}
	require.NoError(t, s.HandleJob(ctx, discJob.Type, discJob.Payload))

	require.NoError(t, s.db.NewSelect().Model(&state).Where("social_account_id = 'a' AND feed = ?", platform.AccountActivityFeedExternalComments).Scan(ctx))
	require.Empty(t, state.Cursor, "cursor loop error must reset stuck cursor")
	require.True(t, state.CycleStartedAt.IsZero())
	require.True(t, state.PendingWatermark.IsZero())
}

// Regression test for P1 #7: zero PublishedAt candidate guarded when an active unresolved publish exists.
func TestDirectNativePostDiscoveryZeroPublishedAtOverlapGuard(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.tokenSource = moderationTokens{}

	igAcct := models.SocialAccount{
		ID: "ig-zero-ts", WorkspaceID: "w", Platform: "instagram", AccountID: "ig-zts",
		Slug: "ig-zero-ts", AccessTokenEnc: []byte("tok"), IsActive: true,
	}
	_, err := s.db.NewInsert().Model(&igAcct).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: igAcct.ID, WorkspaceID: "w", Feature: "engagement", Enabled: true, DecidedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	provider := &fakeNativeEngagementProvider{
		nativePage: platform.NativePostPage{
			Items: []platform.NativePostItem{
				{ProviderPostID: "zero-ts-post", Title: "No timestamp", PublishedAt: time.Time{}},
			},
		},
	}
	platformtest.Add(&s.Adapters, "instagram", provider)
	_, err = s.SetExternalCommentSetting(ctx, "w", igAcct.ID, "u", true)
	require.NoError(t, err)

	seedUnresolvedPublish(t, s, igAcct, "r-ig-zts", "processing", now)

	var discJob models.Job
	require.NoError(t, s.db.NewSelect().Model(&discJob).Where("type = ?", jobregistry.TypeEngagementAccountSync).Scan(ctx))
	require.NoError(t, s.HandleJob(ctx, discJob.Type, discJob.Payload))

	count, err := s.db.NewSelect().Model((*models.ExternalPostEngagementSyncState)(nil)).Where("social_account_id = ?", igAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count, "zero-PublishedAt candidate must be filtered out while an active unresolved publish exists")

	// Once resolved, re-running discovery stores the post.
	_, err = s.db.NewUpdate().Model((*models.ProviderDelivery)(nil)).
		Set("state = 'live', external_id = 'other-own-post'").Where("id = 'pd-r-ig-zts'").Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(ctx, discJob.Type, discJob.Payload))

	count, err = s.db.NewSelect().Model((*models.ExternalPostEngagementSyncState)(nil)).Where("social_account_id = ?", igAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Equal(t, int64(1), count)
}

// Regression test for P1 #8: multi-page Zernio budget metering, 48h pruning in sweep, and force-refresh skip.
func TestZernioMultiPageBudgetMeteringPruningAndForceSkip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	now := time.Date(2026, 12, 26, 12, 20, 0, 0, time.UTC)
	windowStart := now.Truncate(time.Hour)
	s.now = func() time.Time { return now }

	zAcct := setupZernioAccount(t, s, "z-mp", "instagram", "ig-mp", now)

	// Pre-fill budget so only 2 HTTP calls remain in this hour (1 initial + 1 extra page).
	_, err := s.db.NewInsert().Model(&models.ZernioCommentReadBudget{
		BudgetKey:    "instance",
		WindowStart:  windowStart,
		RequestsUsed: zernioCommentHourlyBudget - 2,
		UpdatedAt:    now,
	}).Exec(ctx)
	require.NoError(t, err)

	pagesServed := 0
	features := &fakeZernioFeatures{
		support: platform.EngagementSupport{Enabled: true, CanReply: true},
		listCommentsFn: func(listCtx context.Context, postID string) ([]platform.Comment, error) {
			pagesServed = 1
			collected := []platform.Comment{
				{ID: "zacc:" + postID + ":p1", ConversationID: postID, AuthorName: "P1", Text: "Page 1", CreatedAt: now.Add(time.Minute).Format(time.RFC3339)},
			}
			for pageNum := 2; pageNum <= 4; pageNum++ {
				allowed, rErr := zernio.ReserveCommentPage(listCtx)
				if rErr != nil {
					return nil, rErr
				}
				if !allowed {
					return collected, zernio.ErrCommentThreadTruncated
				}
				pagesServed++
				collected = append(collected, platform.Comment{
					ID:             fmt.Sprintf("zacc:%s:p%d", postID, pageNum),
					ConversationID: postID,
					AuthorName:     fmt.Sprintf("P%d", pageNum),
					Text:           fmt.Sprintf("Page %d", pageNum),
					CreatedAt:      now.Add(time.Minute).Format(time.RFC3339),
				})
			}
			return collected, nil
		},
	}
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures { return features }

	setting, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)
	extState := &models.ExternalPostEngagementSyncState{
		ID: "ext-mp-1", WorkspaceID: "w", SocialAccountID: zAcct.ID, Platform: "instagram",
		ExternalPostID: "ext-post-mp", Status: "pending", NextSyncAt: now, CreatedAt: now, UpdatedAt: now,
	}
	_, err = s.db.NewInsert().Model(extState).Exec(ctx)
	require.NoError(t, err)

	require.NoError(t, s.syncExternalPostComments(ctx, extState.ID, setting.Generation))
	require.Equal(t, 2, pagesServed, "multi-page ListComments must stop cleanly when hourly budget hits 0")

	var budget models.ZernioCommentReadBudget
	require.NoError(t, s.db.NewSelect().Model(&budget).Where("budget_key = 'instance' AND window_start = ?", windowStart).Scan(ctx))
	require.Equal(t, zernioCommentHourlyBudget, budget.RequestsUsed, "every additional page must be metered into zernio_comment_read_budgets")

	var items []models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&items).Where("social_account_id = ?", zAcct.ID).Scan(ctx))
	require.Len(t, items, 2, "partial comments from metered pages must still be persisted")

	// Sweep prunes budget rows older than 48h while retaining recent rows.
	oldWindow := windowStart.Add(-49 * time.Hour)
	_, err = s.db.NewInsert().Model(&models.ZernioCommentReadBudget{
		BudgetKey: "instance", WindowStart: oldWindow, RequestsUsed: 42, UpdatedAt: oldWindow,
	}).Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, s.handleSweep(ctx))

	oldExists, err := s.db.NewSelect().Model((*models.ZernioCommentReadBudget)(nil)).Where("window_start = ?", oldWindow).Exists(ctx)
	require.NoError(t, err)
	require.False(t, oldExists, "handleSweep must prune zernio_comment_read_budgets older than 48h")
	curExists, err := s.db.NewSelect().Model((*models.ZernioCommentReadBudget)(nil)).Where("window_start = ?", windowStart).Exists(ctx)
	require.NoError(t, err)
	require.True(t, curExists)

	// Force refresh skips Zernio renditions with status == 'budget_exhausted' && next_sync_at > now.
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID: "r-z-force", PublicationID: "p", SocialAccountID: zAcct.ID, Platform: "instagram",
		TargetKey: "zernio:force", ExternalID: "own-force", Status: models.RenditionStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.Publication)(nil)).Set("actual_run_at = ?", now.Add(-time.Hour)).Where("id = 'p'").Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.EngagementSyncState{
		ID: syncStateID("r-z-force"), WorkspaceID: "w", RenditionID: "r-z-force", SocialAccountID: zAcct.ID,
		Platform: "instagram", Status: "budget_exhausted", ErrorCode: "hourly_read_budget",
		NextSyncAt: windowStart.Add(time.Hour), CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewDelete().Model((*models.Job)(nil)).Where("type = ?", JobTypeEngagementSync).Exec(ctx)
	require.NoError(t, err)

	_, err = s.RefreshWorkspace(ctx, actor, "w", true)
	require.NoError(t, err)
	forceJobs, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("type = ? AND payload::text LIKE '%r-z-force%'", JobTypeEngagementSync).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, forceJobs, "force refresh must skip Zernio renditions with active budget_exhausted deferral")
}

// Regression test for P2 #9: ApplyZernioWebhookEvent tx fencing against revoked connection.
func TestZernioWebhookTxFencingRevokedConnection(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	zAcct := setupZernioAccount(t, s, "z-wh-rev", "instagram", "ig-wr", now)
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures {
		return &fakeZernioFeatures{support: platform.EngagementSupport{Enabled: true, CanReply: true}}
	}
	_, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	_, err = s.db.ExecContext(ctx, "UPDATE publishing_connections SET revoked_at = ? WHERE id = ?", now, "instance:w")
	require.NoError(t, err)

	payload := []byte(`{
		"id": "evt-rev-1",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc:ext-post-rev:cm-1",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "ext-post-rev",
				"message": "Must be ignored after revocation",
				"createdTime": "` + now.Add(time.Minute).Format(time.RFC3339) + `",
				"from": {"id": "fan-1", "name": "Sam"}
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, payload))
	count, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("social_account_id = ?", zAcct.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count, "revoked publishing_connection must reject Zernio webhook intake")
}

// Regression test for P2 #10: hydration workspace/pair scoping, YouTube freshness fallback, and ListEngagementSyncStates roll-up.
func TestInboxHydrationScopingYouTubeFreshnessAndSyncStateRollup(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	platformtest.Add(&s.Adapters, "youtube", &fakeNativeEngagementProvider{})

	ytAcct := models.SocialAccount{
		ID: "yt-hyd", WorkspaceID: "w", Platform: "youtube", AccountID: "UC-hyd",
		AccountUsername: "ythyd", Slug: "yt-hyd", AccessTokenEnc: []byte("tok"), IsActive: true,
	}
	_, err := s.db.NewInsert().Model(&ytAcct).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: ytAcct.ID, WorkspaceID: "w", Feature: "engagement", Enabled: true, DecidedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.SetExternalCommentSetting(ctx, "w", ytAcct.ID, "u", true)
	require.NoError(t, err)

	// 1. Stale YouTube state with zero MetadataFetchedAt and CreatedAt older than YouTubeCacheAge (22d) must NOT hydrate.
	staleTime := now.Add(-25 * 24 * time.Hour)
	_, err = s.db.NewInsert().Model(&models.ExternalPostEngagementSyncState{
		ID: "ext-yt-stale", WorkspaceID: "w", SocialAccountID: ytAcct.ID, Platform: "youtube",
		ExternalPostID: "vid-stale", PostExcerpt: "Stale YT excerpt", PostURL: "https://www.youtube.com/watch?v=stale",
		MetadataFetchedAt: time.Time{}, Status: "ok", CreatedAt: staleTime, UpdatedAt: staleTime,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.ExternalPostEngagementSyncState{
		ID: "ext-yt-fresh", WorkspaceID: "w", SocialAccountID: ytAcct.ID, Platform: "youtube",
		ExternalPostID: "vid-fresh", PostExcerpt: "Fresh YT excerpt", PostURL: "https://www.youtube.com/watch?v=fresh",
		MetadataFetchedAt: now.Add(-time.Hour), Status: "permission_required", ErrorCode: "authentication",
		ErrorMessage: "Reconnect this account to resume engagement collection.",
		NextSyncAt:   now.Add(24 * time.Hour), CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	for _, item := range []models.EngagementItem{
		{
			ID: "yt-item-stale", WorkspaceID: "w", Kind: "comment", SocialAccountID: ytAcct.ID, Platform: "youtube",
			RemoteID: "yt-c-stale", NativeRemoteID: "yt-c-stale", ConversationRemoteID: "vid-stale",
			AuthorName: "A", Body: "On stale video", LastSeenAt: now, CreatedAt: now, UpdatedAt: now,
		},
		{
			ID: "yt-item-fresh", WorkspaceID: "w", Kind: "comment", SocialAccountID: ytAcct.ID, Platform: "youtube",
			RemoteID: "yt-c-fresh", NativeRemoteID: "yt-c-fresh", ConversationRemoteID: "vid-fresh",
			AuthorName: "B", Body: "On fresh video", LastSeenAt: now, CreatedAt: now, UpdatedAt: now,
		},
	} {
		_, err = s.db.NewInsert().Model(&item).Exec(ctx)
		require.NoError(t, err)
	}

	page, err := s.ListEngagement(ctx, actor, Query{WorkspaceID: "w", AccountID: ytAcct.ID})
	require.NoError(t, err)
	require.Len(t, page.Items, 2)
	byID := map[string]models.EngagementItem{}
	for _, it := range page.Items {
		byID[it.ID] = it
	}
	require.Empty(t, byID["yt-item-stale"].PublicationExcerpt, "stale YouTube metadata with zero MetadataFetchedAt must not hydrate")
	require.Empty(t, byID["yt-item-stale"].ProviderPostURL)
	require.Equal(t, "Fresh YT excerpt", byID["yt-item-fresh"].PublicationExcerpt)
	require.EqualValues(t, "https://www.youtube.com/watch?v=fresh", byID["yt-item-fresh"].ProviderPostURL)

	// 2. ListEngagementSyncStates rolls up failing external_post_engagement_sync_states even when discovery row is ok.
	_, err = s.db.NewUpdate().Model((*models.EngagementAccountSyncState)(nil)).
		Set("status = 'ok'").Set("error_code = ''").Set("error_message = ''").
		Where("social_account_id = ? AND feed = ?", ytAcct.ID, platform.AccountActivityFeedExternalComments).Exec(ctx)
	require.NoError(t, err)

	states, err := s.ListEngagementSyncStates(ctx, actor, "w")
	require.NoError(t, err)
	var extFeedState *models.EngagementSyncState
	for i := range states {
		if states[i].SocialAccountID == ytAcct.ID && states[i].Feed == platform.AccountActivityFeedExternalComments {
			extFeedState = &states[i]
			break
		}
	}
	require.NotNil(t, extFeedState)
	require.Equal(t, "permission_required", extFeedState.Status, "per-post failure must roll up over an ok discovery row")
	require.Equal(t, "authentication", extFeedState.ErrorCode)

	// Disabling external comments stops rolling up stale per-post failures.
	_, err = s.SetExternalCommentSetting(ctx, "w", ytAcct.ID, "u", false)
	require.NoError(t, err)
	statesAfterDisable, err := s.ListEngagementSyncStates(ctx, actor, "w")
	require.NoError(t, err)
	for _, st := range statesAfterDisable {
		if st.SocialAccountID == ytAcct.ID && st.Feed == platform.AccountActivityFeedExternalComments {
			require.Equal(t, "disabled", st.Status)
		}
	}
}

// Regression test for P2 #11: comment.updated without createdTime still invalidates and re-enqueues triage on live comments.
func TestCommentUpdatedWithoutCreatedTimeInvalidatesTriage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	enabledAt := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return enabledAt }

	s.SetCommentTriage(commentEvaluator(func(ai.EvaluationRequest) (ai.EvaluationResult, error) {
		return triageResult("lead", 0.92, 0.01), nil
	}), "fixture")
	require.NoError(t, s.SetTriageEnabled(ctx, actor, "w", true))

	zAcct := setupZernioAccount(t, s, "z-triage-edit", "instagram", "ig-te", enabledAt)
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures {
		return &fakeZernioFeatures{support: platform.EngagementSupport{Enabled: true, CanReply: true}}
	}
	_, err := s.SetExternalCommentSetting(ctx, "w", zAcct.ID, "u", true)
	require.NoError(t, err)

	// 1. Live comment arrives after enabledAt -> triage enqueued and assessed.
	livePayload := []byte(`{
		"id": "evt-te-1",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc:ext-post-te:cm-live",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "ext-post-te",
				"message": "Nice post!",
				"createdTime": "` + enabledAt.Add(5*time.Minute).Format(time.RFC3339) + `",
				"from": {"id": "fan-1", "name": "Dana"}
			}
		}
	}`)
	s.now = func() time.Time { return enabledAt.Add(6 * time.Minute) }
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, livePayload))

	var liveItem models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&liveItem).Where("remote_id = 'zacc:ext-post-te:cm-live'").Scan(ctx))
	_, err = s.db.ExecContext(ctx, "UPDATE engagement_comment_triage SET intent = 'praise' WHERE workspace_id = 'w' AND engagement_item_id = ?", liveItem.ID)
	require.NoError(t, err)
	_, err = s.db.NewDelete().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Exec(ctx)
	require.NoError(t, err)

	// 2. comment.updated arrives WITHOUT createdTime and new text -> must invalidate intent and enqueue fresh triage!
	editWithoutCreatedTime := []byte(`{
		"id": "evt-te-2",
		"type": "comment.updated",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc:ext-post-te:cm-live",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "ext-post-te",
				"message": "How much does the Pro plan cost?",
				"from": {"id": "fan-1", "name": "Dana"}
			}
		}
	}`)
	s.now = func() time.Time { return enabledAt.Add(10 * time.Minute) }
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, editWithoutCreatedTime))

	var intent *string
	require.NoError(t, s.db.NewSelect().TableExpr("engagement_comment_triage").Column("intent").
		Where("workspace_id = 'w' AND engagement_item_id = ?", liveItem.ID).Scan(ctx, &intent))
	require.Nil(t, intent, "editing a live comment without createdTime must invalidate previous triage intent")

	var newTriageJobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&newTriageJobs).Where("type = ?", jobregistry.TypeEngagementCommentTriage).Scan(ctx))
	require.Len(t, newTriageJobs, 1, "editing a live comment without createdTime must enqueue re-evaluation triage job")
	require.Contains(t, newTriageJobs[0].Payload, liveItem.ID)

	// 3. Editing an already-backfilled comment without createdTime still must NOT enqueue triage.
	backfilledPayload := []byte(`{
		"id": "evt-te-bf-1",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc:ext-post-te:cm-bf",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "ext-post-te",
				"message": "Old comment",
				"createdTime": "` + enabledAt.Add(-time.Hour).Format(time.RFC3339) + `",
				"from": {"id": "fan-2", "name": "Old"}
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, backfilledPayload))
	editBackfilled := []byte(`{
		"id": "evt-te-bf-2",
		"type": "comment.updated",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "zacc:ext-post-te:cm-bf",
				"accountId": "zacc",
				"platform": "instagram",
				"platformPostId": "ext-post-te",
				"message": "Edited old comment",
				"from": {"id": "fan-2", "name": "Old"}
			}
		}
	}`)
	require.NoError(t, s.ApplyZernioWebhookEvent(ctx, zAcct.ID, editBackfilled))

	var bfItem models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&bfItem).Where("remote_id = 'zacc:ext-post-te:cm-bf'").Scan(ctx))
	bfTriageCount, err := s.db.NewSelect().Model((*models.Job)(nil)).
		Where("type = ? AND payload::text LIKE ?", jobregistry.TypeEngagementCommentTriage, "%"+bfItem.ID+"%").Count(ctx)
	require.NoError(t, err)
	require.Zero(t, bfTriageCount, "editing a backfilled comment must remain excluded from triage")
}
