package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func requireInvalidLifecycleConflict(t *testing.T, err error, context string) {
	t.Helper()
	require.Error(t, err, context)
	category, ok := publicationservice.CategoryOf(err)
	require.True(t, ok, "expected categorized publication error (%s): %v", context, err)
	require.Equal(t, publicationservice.ErrorInvalidLifecycleState, category, context)

	httpErr := publicationMutationHTTPError(err, "fallback")
	var problem *ErrorModel
	require.ErrorAs(t, httpErr, &problem, context)
	require.Equal(t, http.StatusConflict, problem.Status, context)
	require.Equal(t, string(publicationservice.ErrorInvalidLifecycleState), problem.Code, context)
}

// savingTest is a workspace with two accounts and the ways a client can save.
type savingTest struct {
	*mcpTestServer
	app publicationApplication
}

func newSavingTest(t *testing.T) savingTest {
	t.Helper()
	srv := newMCPTestServer(t)
	f := savingTest{mcpTestServer: srv, app: srv.handler.publicationHandler().publicationApplication()}
	f.account(t, "account-2", "x")
	ensurePermissiveProviderReadinessFixture(t, srv.db)
	return f
}

func (f savingTest) account(t *testing.T, id, platform string) {
	t.Helper()
	_, err := f.db.NewInsert().Model(&models.SocialAccount{
		ID: id, WorkspaceID: "ws-1", Platform: platform, AccountID: id, Slug: id, AccessTokenEnc: []byte("token"), IsActive: true,
	}).Exec(t.Context())
	require.NoError(t, err)
}

func (f savingTest) image(t *testing.T, id string) {
	t.Helper()
	_, err := f.db.NewInsert().Model(&models.MediaAttachment{
		ID: id, WorkspaceID: "ws-1", FileHash: id, FilePath: "media/" + id + ".jpg", MimeType: "image/jpeg", Size: 4, Width: 100, Height: 100,
		ProcessingStatus: "ready", AnalysisStatus: "ready", CreatedAt: time.Now().UTC(),
	}).Exec(t.Context())
	require.NoError(t, err)
}

func (f savingTest) scheduled(t *testing.T, input CreatePublicationBody) PublicationResponse {
	t.Helper()
	at := time.Now().UTC().Add(2 * time.Hour).Truncate(time.Second)
	input.WorkspaceID, input.ScheduledAt = "ws-1", &at
	created, err := f.app.Create(t.Context(), "user-1", input)
	require.NoError(t, err)
	_, err = f.app.Schedule(t.Context(), "user-1", created.ID, created.Revision, providerreadiness.ExecutionIntentProduction)
	require.NoError(t, err)
	return f.post(t, created.ID)
}

func (f savingTest) post(t *testing.T, id string) PublicationResponse {
	t.Helper()
	post, err := f.app.Get(t.Context(), "user-1", id)
	require.NoError(t, err)
	return post
}

// requireRunnableJobs runs the check the publisher makes before it sends each
// destination, which must have a job of its own.
func (f savingTest) requireRunnableJobs(t *testing.T, publicationID string, destinations int) {
	t.Helper()
	var jobs []models.Job
	require.NoError(t, f.db.NewSelect().Model(&jobs).Where("type = ? AND scope_id = ? AND status = ?", jobTypePublishPublication, publicationID, jobStatusPending).Scan(t.Context()))
	require.Len(t, jobs, destinations)
	sent := map[string]bool{}
	for _, job := range jobs {
		var payload struct {
			BatchID     string `json:"authorization_batch_id"`
			RenditionID string `json:"rendition_id"`
		}
		require.NoError(t, json.Unmarshal([]byte(job.Payload), &payload))
		receipts, err := publicationauth.ValidateBatch(t.Context(), f.db, publicationauth.ValidateInput{
			BatchID: payload.BatchID, PublicationID: publicationID, RenditionID: payload.RenditionID, JobID: job.ID, Action: publicationauth.ActionPublish,
			ExecutionIntent: string(providerreadiness.ExecutionIntentProduction), ScheduledAt: job.RunAt,
		})
		require.NoError(t, err, "the queued job must still be allowed to publish the edited post")
		require.Len(t, receipts, 1)
		sent[receipts[0].RenditionID] = true
	}
	require.Len(t, sent, destinations)
}

type versionIDs struct {
	variant string
	outputs []string
}

func versionIdentities(post PublicationResponse) map[string]versionIDs {
	ids := map[string]versionIDs{}
	for _, rendition := range post.Renditions {
		entry := versionIDs{variant: rendition.ID}
		for _, segment := range rendition.Segments {
			entry.outputs = append(entry.outputs, segment.ID)
		}
		ids[rendition.SocialAccountID] = entry
	}
	return ids
}

// Automations, comments, analytics and history all point at a version by ID.
// Saving a post must never replace the versions it already has (#642).
func TestEveryWayOfSavingKeepsVersionsAndTheirJob(t *testing.T) {
	t.Parallel()
	edited := "Edited for this account"
	variants := func(post PublicationResponse, accounts ...string) []RenditionInput {
		inputs := make([]RenditionInput, 0, len(accounts))
		for _, account := range accounts {
			inputs = append(inputs, RenditionInput{SocialAccountID: account, Segments: []RenditionSegmentInput{{PublicationSegmentID: post.Segments[0].ID, BodyOverride: &edited}}})
		}
		return inputs
	}
	mcpVariants := func(post PublicationResponse) map[string]any {
		return map[string]any{"post_id": post.ID, "expected_revision": post.Revision, "variants": []any{
			map[string]any{"social_account_id": "account-1", "body": edited}, map[string]any{"social_account_id": "account-2", "body": edited},
		}}
	}
	for _, save := range []struct {
		name string
		run  func(ctx context.Context, t *testing.T, f savingTest, post PublicationResponse) error
	}{
		{"composer autosave", func(ctx context.Context, _ *testing.T, f savingTest, post PublicationResponse) error {
			return f.app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{
				ExpectedRevision: post.Revision, Segments: []PublicationSegmentInput{{ID: post.Segments[0].ID, Body: "Changed"}}, Renditions: variants(post, "account-1", "account-2"),
			})
		}},
		{"composer autosave without the new post's ID", func(ctx context.Context, _ *testing.T, f savingTest, post PublicationResponse) error {
			return f.app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{
				ExpectedRevision: post.Revision, Segments: []PublicationSegmentInput{{Body: "Changed"}},
				Renditions: []RenditionInput{{SocialAccountID: "account-1", Body: edited}, {SocialAccountID: "account-2", Body: edited}},
			})
		}},
		{"shared text only", func(ctx context.Context, _ *testing.T, f savingTest, post PublicationResponse) error {
			body := "Changed"
			return f.app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{ExpectedRevision: post.Revision, SourceText: &body})
		}},
		{"one account", func(ctx context.Context, _ *testing.T, f savingTest, post PublicationResponse) error {
			_, err := f.app.SetVariants(ctx, "user-1", post.ID, post.Revision, variants(post, "account-2"), nil)
			return err
		}},
		{"assistant tool", func(_ context.Context, t *testing.T, f savingTest, post PublicationResponse) error {
			mcpRequireToolSuccess(t, f.mcpTestServer, "set", "set_post_variants", mcpVariants(post))
			return nil
		}},
		{"assistant tool with a retry key", func(_ context.Context, t *testing.T, f savingTest, post PublicationResponse) error {
			args := mcpVariants(post)
			args["idempotency_key"] = "set-once"
			mcpRequireToolSuccess(t, f.mcpTestServer, "set", "set_post_variants", args)
			return nil
		}},
	} {
		t.Run(save.name, func(t *testing.T) {
			t.Parallel()
			f := newSavingTest(t)
			ctx := t.Context()
			post := f.scheduled(t, CreatePublicationBody{SourceText: "Launch", SocialAccountIDs: []string{"account-1", "account-2"}})
			before := versionIdentities(post)
			require.Len(t, before, 2)
			now := time.Now().UTC()
			_, err := f.db.NewInsert().Model(&models.EngagementItem{
				ID: "comment", WorkspaceID: "ws-1", SocialAccountID: "account-1", RenditionID: before["account-1"].variant, Platform: "x",
				RemoteID: "comment", Kind: "comment", Body: "GRIND", RemoteCreatedAt: now, LastSeenAt: now,
			}).Exec(ctx)
			require.NoError(t, err)

			require.NoError(t, save.run(ctx, t, f, post))

			saved := f.post(t, post.ID)
			require.Equal(t, post.Revision+1, saved.Revision)
			require.Equal(t, before, versionIdentities(saved))
			kept, err := f.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("id = ? AND rendition_id = ?", "comment", before["account-1"].variant).Exists(ctx)
			require.NoError(t, err)
			require.True(t, kept, "what belongs to a version must survive a save")
			f.requireRunnableJobs(t, post.ID, 2)
		})
	}
}

func TestSetPostVariantsReplacesEveryAccountWithOrWithoutARetryKey(t *testing.T) {
	t.Parallel()
	for _, key := range []string{"", "replace-once"} {
		f := newSavingTest(t)
		created, err := f.app.Create(t.Context(), "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SourceText: "Launch", SocialAccountIDs: []string{"account-1", "account-2"}})
		require.NoError(t, err)
		args := map[string]any{"post_id": created.ID, "expected_revision": created.Revision, "variants": []any{map[string]any{"social_account_id": "account-2", "body": "Only here"}}}
		if key != "" {
			args["idempotency_key"] = key
		}
		mcpRequireToolSuccess(t, f.mcpTestServer, "set", "set_post_variants", args)
		saved := f.post(t, created.ID)
		require.Len(t, saved.Renditions, 1, "retry key %q", key)
		require.Equal(t, "account-2", saved.Renditions[0].SocialAccountID)
	}
}

func TestRemovingAnAccountFromAScheduledPost(t *testing.T) {
	t.Parallel()
	f := newSavingTest(t)
	ctx := t.Context()
	post := f.scheduled(t, CreatePublicationBody{SourceText: "Launch", SocialAccountIDs: []string{"account-1", "account-2"}})

	_, err := f.app.RemoveVariant(ctx, "user-1", post.ID, post.Revision, "account-1", "")
	require.NoError(t, err)
	f.requireRunnableJobs(t, post.ID, 1)

	_, err = f.app.RemoveVariant(ctx, "user-1", post.ID, post.Revision+1, "account-2", "")
	require.ErrorContains(t, err, "cancel the schedule")
	require.Len(t, f.post(t, post.ID).Renditions, 1)
}

// One account of a scheduled post can already be live while another waits.
// Saving must not touch the live one, or it would be published twice.
func TestSavingNeverRewritesAPublishedVersion(t *testing.T) {
	t.Parallel()
	f := newSavingTest(t)
	ctx := t.Context()
	post := f.scheduled(t, CreatePublicationBody{SourceText: "Launch", SocialAccountIDs: []string{"account-1", "account-2"}})
	live := versionIdentities(post)["account-1"]
	_, err := f.db.NewUpdate().Model((*models.Rendition)(nil)).Set("status = ?, external_id = ?", models.RenditionStatusPublished, "remote-1").Where("id = ?", live.variant).Exec(ctx)
	require.NoError(t, err)
	_, err = f.db.NewUpdate().Model((*models.RenditionSegment)(nil)).Set("status = ?, external_id = ?", models.RenditionStatusPublished, "remote-1").Where("rendition_id = ?", live.variant).Exec(ctx)
	require.NoError(t, err)

	changed := "Changed"
	inputs := func(accounts ...string) []RenditionInput {
		out := make([]RenditionInput, 0, len(accounts))
		for _, account := range accounts {
			out = append(out, RenditionInput{SocialAccountID: account, Segments: []RenditionSegmentInput{{PublicationSegmentID: post.Segments[0].ID, Body: changed}}})
		}
		return out
	}
	require.NoError(t, f.app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{
		ExpectedRevision: post.Revision, Segments: []PublicationSegmentInput{{ID: post.Segments[0].ID, Body: changed}}, Renditions: inputs("account-1", "account-2"),
	}))
	saved := f.post(t, post.ID)
	for _, rendition := range saved.Renditions {
		if rendition.SocialAccountID == "account-1" {
			require.Equal(t, live.variant, rendition.ID)
			require.Equal(t, models.RenditionStatusPublished, rendition.Status)
			require.Equal(t, "remote-1", rendition.ExternalID)
			require.Equal(t, "Launch", rendition.Segments[0].Body, "the stored version stays what people can read online")
		} else {
			require.Equal(t, changed, rendition.Segments[0].Body)
			require.Equal(t, models.RenditionStatusScheduled, rendition.Status)
		}
	}

	err = f.app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{ExpectedRevision: saved.Revision, Renditions: inputs("account-2")})
	require.Error(t, err, "leaving a live account out of a save must not delete its record")
	require.Len(t, f.post(t, post.ID).Renditions, 2)

	_, err = f.app.RemoveVariant(ctx, "user-1", post.ID, saved.Revision, "account-1", "")
	requireInvalidLifecycleConflict(t, err, "deleting a published destination must return HTTP 409 invalid_lifecycle_state")
	require.Len(t, f.post(t, post.ID).Renditions, 2)

	removed, err := f.app.RemoveVariant(ctx, "user-1", post.ID, saved.Revision, "account-2", "")
	require.NoError(t, err)
	require.Equal(t, models.PublicationStatusPublished, removed.Status, "nothing is left to publish")
}

func TestRemoveVariantRefusesPublishingDestination(t *testing.T) {
	t.Parallel()
	f := newSavingTest(t)
	ctx := t.Context()
	post := f.scheduled(t, CreatePublicationBody{SourceText: "Launch", SocialAccountIDs: []string{"account-1", "account-2"}})
	live := versionIdentities(post)["account-1"]
	_, err := f.db.NewUpdate().Model((*models.Rendition)(nil)).Set("status = ?", models.RenditionStatusPublishing).Where("id = ?", live.variant).Exec(ctx)
	require.NoError(t, err)

	_, err = f.app.RemoveVariant(ctx, "user-1", post.ID, post.Revision, "account-1", "")
	requireInvalidLifecycleConflict(t, err, "deleting an in-flight publishing destination must return HTTP 409 invalid_lifecycle_state")
	require.Len(t, f.post(t, post.ID).Renditions, 2)
}

// Adding a brand-new thread part after one account has already published a
// 1-part post must not trap that new part as unremovable.
func TestAddingAndRemovingThreadPartAfterPartialDeliverySucceeds(t *testing.T) {
	t.Parallel()
	f := newSavingTest(t)
	ctx := t.Context()
	post := f.scheduled(t, CreatePublicationBody{SourceText: "Part one", SocialAccountIDs: []string{"account-1", "account-2"}})
	live := versionIdentities(post)["account-1"]
	_, err := f.db.NewUpdate().Model((*models.Rendition)(nil)).Set("status = ?, external_id = ?", models.RenditionStatusPublished, "remote-1").Where("id = ?", live.variant).Exec(ctx)
	require.NoError(t, err)
	_, err = f.db.NewUpdate().Model((*models.RenditionSegment)(nil)).Set("status = ?, external_id = ?", models.RenditionStatusPublished, "remote-1").Where("rendition_id = ?", live.variant).Exec(ctx)
	require.NoError(t, err)

	// Step 1: Add a second thread part while account-1 is live and account-2 is still scheduled.
	added, err := f.app.updateWithResponse(ctx, "user-1", post.ID, PublicationUpdateBody{
		ExpectedRevision: post.Revision,
		Segments: []PublicationSegmentInput{
			{ID: post.Segments[0].ID, Body: "Part one"},
			{Body: "Part two"},
		},
	})
	require.NoError(t, err)
	require.Len(t, added.Segments, 2)

	// Step 2: Removing the original part (S1) while keeping only S2 must still return HTTP 409 invalid_lifecycle_state.
	err = f.app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{
		ExpectedRevision: added.Revision,
		Segments: []PublicationSegmentInput{
			{ID: added.Segments[1].ID, Body: "Part two"},
		},
	})
	requireInvalidLifecycleConflict(t, err, "removing the canonical source published by account-1 must return HTTP 409 invalid_lifecycle_state")

	// Step 3: Removing the newly added second part (S2) while keeping S1 must succeed.
	removed, err := f.app.updateWithResponse(ctx, "user-1", post.ID, PublicationUpdateBody{
		ExpectedRevision: added.Revision,
		Segments: []PublicationSegmentInput{
			{ID: added.Segments[0].ID, Body: "Part one"},
		},
	})
	require.NoError(t, err)
	require.Len(t, removed.Segments, 1)
	require.Equal(t, added.Segments[0].ID, removed.Segments[0].ID)
}

// Clients can change only the shared content. Every version that inherits it
// has to follow, whatever the change is.
func TestVersionsFollowTheSharedContent(t *testing.T) {
	t.Parallel()
	f := newSavingTest(t)
	ctx := t.Context()
	f.image(t, "first")
	f.image(t, "second")
	media := func(id, alt string) []PublicationMediaInput {
		return []PublicationMediaInput{{MediaID: id, AltText: alt}}
	}
	own, no := "Own words", false
	created, err := f.app.Create(ctx, "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1", Segments: []PublicationSegmentInput{{ID: "one", Title: "Before", Body: "Launch", URL: "https://example.com/before", Media: media("first", "Before")}},
		Renditions: []RenditionInput{
			{SocialAccountID: "account-1"},
			{SocialAccountID: "account-2", Segments: []RenditionSegmentInput{{PublicationSegmentID: "one", BodyOverride: &own, MediaInherited: &no, Media: media("first", "Own")}}},
		},
	})
	require.NoError(t, err)

	saved, err := f.app.updateWithResponse(ctx, "user-1", created.ID, PublicationUpdateBody{ExpectedRevision: created.Revision, Segments: []PublicationSegmentInput{
		{ID: created.Segments[0].ID, Title: "After", Body: "Launch today", URL: "https://example.com/after", Media: media("second", "After")},
		{Body: "Next post"},
	}})
	require.NoError(t, err)

	inherits, decides := saved.Renditions[0], saved.Renditions[1]
	require.Equal(t, "account-1", inherits.SocialAccountID)
	require.Len(t, inherits.Segments, 2, "a longer thread stays a thread instead of one joined post")
	require.Equal(t, "Launch today", inherits.Segments[0].Body)
	require.Equal(t, "After", inherits.Segments[0].Title)
	require.Equal(t, "https://example.com/after", inherits.Segments[0].URL)
	require.Equal(t, "second", inherits.Segments[0].Media[0].ID)
	require.Equal(t, "After", inherits.Segments[0].Media[0].AltText)
	require.Equal(t, "Next post", inherits.Segments[1].Body)
	require.Equal(t, []string{"second"}, mediaIDs(inherits.Media), "the summary shows the files of the outputs")

	require.Equal(t, own, decides.Segments[0].Body)
	require.Equal(t, "first", decides.Segments[0].Media[0].ID)
	require.Equal(t, "Own", decides.Segments[0].Media[0].AltText)
	require.Equal(t, "Next post", decides.Segments[1].Body)
}

// A first comment is a setting of its post. Counted as a post, a Reel asked
// the comment for a video of its own (#641).
func TestFirstCommentIsNotAPost(t *testing.T) {
	t.Parallel()
	f := newSavingTest(t)
	f.account(t, "ig", "instagram")
	_, err := f.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("granted_scopes = ?", "instagram_basic instagram_content_publish instagram_manage_comments").Where("id = ?", "ig").Exec(t.Context())
	require.NoError(t, err)
	_, err = f.db.NewInsert().Model(&models.MediaAttachment{
		ID: "clip", WorkspaceID: "ws-1", FileHash: "clip", FilePath: "media/clip.mp4", MimeType: "video/mp4", Size: 1 << 20, Width: 1080, Height: 1920, DurationMS: 9000,
		ProcessingStatus: "ready", AnalysisStatus: "ready", PublicURLReady: true, PublicURLStatus: 200, CreatedAt: time.Now().UTC(),
	}).Exec(t.Context())
	require.NoError(t, err)
	reel := func(segments ...RenditionSegmentInput) CreatePublicationBody {
		return CreatePublicationBody{
			WorkspaceID: "ws-1", Segments: []PublicationSegmentInput{{ID: "post", Body: "Launch", Media: []PublicationMediaInput{{MediaID: "clip"}}}},
			Renditions: []RenditionInput{{SocialAccountID: "ig", OutputProfile: "instagram.reel", Segments: segments}},
		}
	}
	comment := "Link in bio"
	for name, input := range map[string]CreatePublicationBody{
		"written on the post":              reel(RenditionSegmentInput{PublicationSegmentID: "post", Settings: map[string]any{"first_comment": comment}}),
		"sent as one more post, as before": reel(RenditionSegmentInput{PublicationSegmentID: "post"}, RenditionSegmentInput{PublicationSegmentID: "post", BodyOverride: &comment}),
	} {
		t.Run(name, func(t *testing.T) {
			created, err := f.app.Create(t.Context(), "user-1", input)
			require.NoError(t, err)
			post := f.post(t, created.ID)
			require.Len(t, post.Renditions[0].Segments, 1)
			require.Equal(t, comment, post.Renditions[0].Segments[0].Settings["first_comment"])
			require.True(t, post.Renditions[0].Segments[0].MediaInherited)
			issues, err := f.handler.publicationHandler().validatePublicationByIDWithDB(t.Context(), f.db, post.ID)
			require.NoError(t, err)
			require.Empty(t, issues)

			body := "Changed"
			require.NoError(t, f.app.Update(t.Context(), "user-1", post.ID, PublicationUpdateBody{ExpectedRevision: post.Revision, SourceText: &body}))
			followed := f.post(t, post.ID)
			require.Equal(t, comment, followed.Renditions[0].Segments[0].Settings["first_comment"], "editing the post keeps its comment")
			require.Equal(t, versionIdentities(post), versionIdentities(followed))
		})
	}
}

func mediaIDs(media []MediaSummary) []string {
	ids := make([]string, 0, len(media))
	for _, item := range media {
		ids = append(ids, item.ID)
	}
	return ids
}

// A version can order a thread differently. Its files belong to the shared
// post they came from, not to the same place in the list.
func TestInheritedMediaComesFromItsOwnSource(t *testing.T) {
	t.Parallel()
	f := newSavingTest(t)
	f.image(t, "picture-a")
	f.image(t, "picture-b")
	created, err := f.app.Create(t.Context(), "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1",
		Segments: []PublicationSegmentInput{
			{ID: "a", Body: "A", Media: []PublicationMediaInput{{MediaID: "picture-a"}}},
			{ID: "b", Body: "B", Media: []PublicationMediaInput{{MediaID: "picture-b"}}},
		},
		Renditions: []RenditionInput{{SocialAccountID: "account-1", Segments: []RenditionSegmentInput{{PublicationSegmentID: "b"}, {PublicationSegmentID: "a"}}}},
	})
	require.NoError(t, err)
	outputs := created.Renditions[0].Segments
	require.Len(t, outputs, 2)
	require.Equal(t, []string{"B", "picture-b"}, []string{outputs[0].Body, outputs[0].Media[0].ID})
	require.Equal(t, []string{"A", "picture-a"}, []string{outputs[1].Body, outputs[1].Media[0].ID})
}

type statementCounter struct{ count atomic.Int64 }

func (*statementCounter) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}
func (c *statementCounter) AfterQuery(context.Context, *bun.QueryEvent) { c.count.Add(1) }

// The composer saves after every pause in typing, so a save must not cost more
// for each account and each post of a thread.
func TestSavingCostDoesNotGrowWithThePost(t *testing.T) {
	t.Parallel()
	statements := func(accounts, posts int) int64 {
		f := newSavingTest(t)
		ctx := t.Context()
		input := CreatePublicationBody{WorkspaceID: "ws-1"}
		for i := range accounts {
			id := fmt.Sprintf("saver-%d", i)
			f.account(t, id, []string{"x", "threads", "bluesky", "linkedin"}[i%4])
			input.SocialAccountIDs = append(input.SocialAccountIDs, id)
		}
		for i := range posts {
			id := fmt.Sprintf("image-%d", i)
			f.image(t, id)
			input.Segments = append(input.Segments, PublicationSegmentInput{Body: fmt.Sprintf("Post %d", i), Media: []PublicationMediaInput{{MediaID: id}}})
		}
		created, err := f.app.Create(ctx, "user-1", input)
		require.NoError(t, err)
		update := PublicationUpdateBody{ExpectedRevision: created.Revision}
		for _, segment := range created.Segments {
			update.Segments = append(update.Segments, PublicationSegmentInput{ID: segment.ID, Body: segment.Body + " edited", Media: []PublicationMediaInput{{MediaID: segment.Media[0].ID, AltText: "Edited"}}})
		}
		for _, account := range input.SocialAccountIDs {
			variant := RenditionInput{SocialAccountID: account}
			for _, segment := range update.Segments {
				variant.Segments = append(variant.Segments, RenditionSegmentInput{PublicationSegmentID: segment.ID, Body: segment.Body, Media: segment.Media})
			}
			update.Renditions = append(update.Renditions, variant)
		}
		counter := &statementCounter{}
		f.db.AddQueryHook(counter)
		_, err = f.app.updateWithResponse(ctx, "user-1", created.ID, update)
		require.NoError(t, err)
		return counter.count.Load()
	}
	require.Equal(t, statements(1, 1), statements(8, 10))
}
