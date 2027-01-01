package engagement

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/weblink"
	"github.com/stretchr/testify/require"
)

type activityProvider struct {
	platform.Adapter

	pages      map[string]platform.AccountActivityPage
	err        error
	cursors    []string
	duringRead func()
}

type mastodonActivityProvider struct {
	*activityProvider
}

func (*mastodonActivityProvider) AccountActivitySupport() []platform.AccountActivitySupport {
	return (&platform.MastodonAdapter{}).AccountActivitySupport()
}

func TestMastodonMentionsSyncWithParentScope(t *testing.T) {
	t.Parallel()
	s := admissionTestService(t)
	s.tokenSource = moderationTokens{}
	instance := "https://mastodon.example"
	grant := &models.OAuthGrant{ID: "mastodon-grant", WorkspaceID: "w", Provider: "mastodon", InstanceURL: instance, AccessTokenEnc: []byte("token"), GrantedScopes: "read write"}
	_, err := s.db.NewInsert().Model(grant).Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.SocialAccount)(nil)).
		Set("platform='mastodon'").Set("instance_url=?", instance).Set("oauth_grant_id=?", grant.ID).Where("id='a'").Exec(t.Context())
	require.NoError(t, err)
	provider := &activityProvider{pages: map[string]platform.AccountActivityPage{"": {Items: []platform.AccountActivityItem{activityMention("mention", "Hello")}}}}
	platformtest.Add(&s.Adapters, platform.AccountProviderKey("mastodon", instance, ""), &mastodonActivityProvider{provider})

	_, err = s.RefreshWorkspace(t.Context(), Actor{UserID: "u"}, "w", true)
	require.NoError(t, err)
	var state models.EngagementAccountSyncState
	require.NoError(t, s.db.NewSelect().Model(&state).Where("social_account_id='a' AND feed='mentions'").Scan(t.Context()))
	require.Equal(t, "pending", state.Status, state.ErrorCode)
	executeAccountActivity(t, s, accountActivityReceipt(t, s))
	require.NoError(t, s.db.NewSelect().Model(&state).Where("social_account_id='a' AND feed='mentions'").Scan(t.Context()))
	require.Equal(t, "ok", state.Status, state.ErrorCode)
	require.Equal(t, []string{""}, provider.cursors)
}

func (*activityProvider) AccountActivitySupport() []platform.AccountActivitySupport {
	return []platform.AccountActivitySupport{{Feed: "mentions"}}
}
func (p *activityProvider) ListAccountActivity(_ context.Context, _, _ string, input platform.AccountActivityRequest) (platform.AccountActivityPage, error) {
	p.cursors = append(p.cursors, input.Cursor)
	if p.duringRead != nil {
		p.duringRead()
	}
	if p.err != nil {
		return platform.AccountActivityPage{}, p.err
	}
	page, found := p.pages[input.Cursor]
	if !found {
		return platform.AccountActivityPage{}, fmt.Errorf("unexpected cursor %q", input.Cursor)
	}
	return page, nil
}

func activityMention(id, body string) platform.AccountActivityItem {
	return platform.AccountActivityItem{Kind: "mention", ObservedAt: time.Now().UTC(),
		Comment: platform.Comment{ID: id, Text: body, AuthorName: "Alice", CanReply: true},
		Subject: inboxactivity.EngagementSubject{Kind: "post", RemoteID: id, URL: weblink.Clean("https://social.example/posts/" + id)}}
}

func accountActivityReceipt(t *testing.T, s *Service) models.Job {
	t.Helper()
	_, err := s.RefreshWorkspace(t.Context(), Actor{UserID: "u"}, "w", true)
	require.NoError(t, err)
	var job models.Job
	require.NoError(t, s.db.NewSelect().Model(&job).Where("type=? AND status='pending'", jobregistry.TypeEngagementAccountSync).Order("created_at DESC").Limit(1).Scan(t.Context()))
	job.Status, job.Attempts, job.LockedAt = "processing", 1, time.Now().UTC()
	_, err = s.db.NewUpdate().Model(&job).Column("status", "attempts", "locked_at").WherePK().Exec(t.Context())
	require.NoError(t, err)
	return job
}

func executeAccountActivity(t *testing.T, s *Service, job models.Job) {
	t.Helper()
	ctx := providerwrite.WithJobExecution(t.Context(), job.ID, job.Attempts, job.LockedAt)
	require.NoError(t, s.HandleJob(ctx, job.Type, job.Payload))
}

func TestMentionPermissionFailureSurvivesScheduledRefresh(t *testing.T) {
	t.Parallel()
	s := admissionTestService(t)
	s.tokenSource = moderationTokens{}
	ctx := t.Context()
	provider := &activityProvider{err: &platform.HTTPError{StatusCode: http.StatusForbidden}}
	platformtest.Add(&s.Adapters, "bluesky", provider)
	executeAccountActivity(t, s, accountActivityReceipt(t, s))
	var before, after models.EngagementAccountSyncState
	require.NoError(t, s.db.NewSelect().Model(&before).Where("feed = 'mentions'").Scan(ctx))
	s.now = func() time.Time { return before.UpdatedAt.Add(time.Minute) }
	_, err := s.RefreshWorkspace(ctx, Actor{UserID: "u"}, "w", false)
	require.NoError(t, err)
	require.NoError(t, s.db.NewSelect().Model(&after).Where("feed = 'mentions'").Scan(ctx))
	require.Equal(t, before, after, "a sweep must not rewrite unchanged permission failures")
	states, err := s.ListEngagementSyncStates(ctx, Actor{UserID: "u"}, "w")
	require.NoError(t, err)
	require.Len(t, states, 1)
	require.Equal(t, "permission_required", states[0].Status)
	require.True(t, states[0].NextSyncAt.After(s.now()))
}

func TestMentionSyncKeepsOneThreadedReplyAcrossFeeds(t *testing.T) {
	t.Parallel()
	s := admissionTestService(t)
	s.tokenSource = moderationTokens{}
	ctx := t.Context()
	const uri = "at://did:plc:alice/app.bsky.feed.post/reply"
	const previous = `{"uri":"at://did:plc:alice/app.bsky.feed.post/reply","cid":"old"}`
	_, err := s.db.NewUpdate().Model((*models.EngagementItem)(nil)).
		Set("remote_id=?", previous).Set("native_remote_id=?", uri).Set("parent_remote_id='parent'").
		Set("can_like=true").Set("read_at=CURRENT_TIMESTAMP").Where("id='c'").Exec(ctx)
	require.NoError(t, err)

	mention := activityMention(uri, "question")
	mention.ID = `{"uri":"at://did:plc:alice/app.bsky.feed.post/reply","cid":"new","_root":{"uri":"at://root","cid":"root"}}`
	provider := &activityProvider{pages: map[string]platform.AccountActivityPage{
		"":     {Items: []platform.AccountActivityItem{mention}, NextCursor: "next"},
		"next": {Items: []platform.AccountActivityItem{mention}},
	}}
	platformtest.Add(&s.Adapters, "bluesky", provider)
	executeAccountActivity(t, s, accountActivityReceipt(t, s))

	mentions, err := s.ListEngagement(ctx, Actor{UserID: "u"}, Query{WorkspaceID: "w", Kind: "mention"})
	require.NoError(t, err)
	require.Empty(t, mentions.Items)

	page, err := s.ListEngagement(ctx, Actor{UserID: "u"}, Query{WorkspaceID: "w", Kind: "comment"})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	item := page.Items[0]
	require.Equal(t, "c", item.ID)
	require.Equal(t, "comment", item.Kind)
	require.Equal(t, "p", item.PublicationID)
	require.False(t, item.ReadAt.IsZero())
	require.Equal(t, uri, item.Subject.RemoteID)
	require.Equal(t, "parent", item.ParentRemoteID)
	require.True(t, item.CanLike)
	require.Equal(t, []string{"", "next"}, provider.cursors)
}

func TestAccountActivityRejectsStaleAuthorityAndWorkerLeases(t *testing.T) {
	t.Parallel()
	for _, reason := range []string{"disabled", "reactivated", "grant replaced", "lease replaced"} {
		t.Run(reason, func(t *testing.T) {
			s := admissionTestService(t)
			s.tokenSource = moderationTokens{}
			_, err := s.db.NewInsert().Model(&models.AccountFeature{SocialAccountID: "a", WorkspaceID: "w", Feature: "engagement", Enabled: true, DecidedAt: time.Now().UTC()}).Exec(t.Context())
			require.NoError(t, err)
			provider := &activityProvider{pages: map[string]platform.AccountActivityPage{"": {Items: []platform.AccountActivityItem{activityMention("stale", "Must not commit")}, NextCursor: "later"}}}
			platformtest.Add(&s.Adapters, "bluesky", provider)
			job := accountActivityReceipt(t, s)
			provider.duringRead = func() {
				var err error
				switch reason {
				case "disabled":
					_, err = s.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("is_active=?", false).Where("id='a'").Exec(t.Context())
				case "reactivated":
					_, err = s.db.NewUpdate().Model((*models.AccountFeature)(nil)).Set("decided_at=?", time.Now().UTC().Add(time.Second)).Where("social_account_id='a' AND feature='engagement'").Exec(t.Context())
				case "grant replaced":
					_, err = s.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("oauth_grant_id=?", "replacement").Where("id='a'").Exec(t.Context())
				case "lease replaced":
					_, err = s.db.NewUpdate().Model((*models.Job)(nil)).Set("locked_at=?", time.Now().UTC().Add(time.Second)).Where("id=?", job.ID).Exec(t.Context())
				}
				require.NoError(t, err)
			}
			executeAccountActivity(t, s, job)
			count, err := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("kind='mention'").Count(t.Context())
			require.NoError(t, err)
			require.Zero(t, count)
			var payload accountActivityJob
			require.NoError(t, json.Unmarshal([]byte(job.Payload), &payload))
			var state models.EngagementAccountSyncState
			require.NoError(t, s.db.NewSelect().Model(&state).Where("social_account_id=? AND feed=?", payload.AccountID, payload.Feed).Scan(t.Context()))
			require.Empty(t, state.Cursor)
			require.True(t, state.Watermark.IsZero())
		})
	}
}
