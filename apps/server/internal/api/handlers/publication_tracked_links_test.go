package handlers

import (
	"maps"
	"testing"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/stretchr/testify/require"
)

func seedTrackedLink(t *testing.T, srv *mcpTestServer, id, workspaceID, slug, destination string) {
	t.Helper()
	_, err := srv.db.ExecContext(t.Context(), `INSERT INTO tracked_link_addresses (domain, slug) VALUES ('go.test', ?)`, slug)
	require.NoError(t, err)
	_, err = srv.db.ExecContext(t.Context(), `INSERT INTO tracked_links (id, workspace_id, domain, slug, destination, created_by) VALUES (?, ?, 'go.test', ?, ?, 'user-1')`, id, workspaceID, slug, destination)
	require.NoError(t, err)
}

func trackedChoice() map[string]any {
	const start = 4
	return map[string]any{"account_id": "account-1", "link_id": "link-1", "url": "https://shop.test/new", "short_url": "https://go.test/new", "start": start, "end": start + 21}
}

func trackedSettings(choice map[string]any) map[string]any {
	return map[string]any{"tracked_links": []any{choice}}
}

func TestPublicationKeepsAuthoredURLAndShowsTrackedOutput(t *testing.T) {
	srv := newMCPTestServer(t)
	ctx := t.Context()
	app := srv.handler.publicationHandler().publicationApplication()
	seedTrackedLink(t, srv, "link-1", "ws-1", "new", "https://shop.test/new?utm_source=x")
	post, err := app.Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SocialAccountIDs: []string{"account-1"}, SourceText: "Buy https://shop.test/new", Segments: []PublicationSegmentInput{{Body: "Buy https://shop.test/new", Settings: trackedSettings(trackedChoice())}}})
	require.NoError(t, err)
	require.Equal(t, "Buy https://shop.test/new", post.Segments[0].Body)
	require.Equal(t, "Buy https://go.test/new", post.Renditions[0].Body)
	require.Equal(t, "Buy https://go.test/new", post.Renditions[0].Segments[0].Body)

	// A plain client that sends the whole output back keeps it inherited.
	echo := []RenditionInput{{SocialAccountID: "account-1", Segments: []RenditionSegmentInput{{PublicationSegmentID: post.Segments[0].ID, Body: post.Renditions[0].Segments[0].Body}}}}
	require.NoError(t, app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{ExpectedRevision: post.Revision, Renditions: echo}))
	reload := func() PublicationResponse {
		var row models.Publication
		require.NoError(t, srv.db.NewSelect().Model(&row).Where("id = ?", post.ID).Scan(ctx))
		responses, err := srv.handler.publicationHandler().loadPublicationResponsesWithDB(ctx, srv.db, []models.Publication{row})
		require.NoError(t, err)
		return responses[0]
	}
	post = reload()
	require.Nil(t, post.Renditions[0].Segments[0].BodyOverride)
	require.Equal(t, "Buy https://go.test/new", post.Renditions[0].Body)

	// A text-only edit moves the choice with its URL.
	text := "Now: buy https://shop.test/new"
	require.NoError(t, app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{ExpectedRevision: post.Revision, SourceText: &text}))
	post = reload()
	require.Equal(t, "Now: buy https://go.test/new", post.Renditions[0].Body)
	// Older clients may replace the segment without knowing about tracking.
	replacement := []PublicationSegmentInput{{ID: post.Segments[0].ID, Body: text}}
	require.NoError(t, app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{ExpectedRevision: post.Revision, Segments: replacement}))
	post = reload()
	require.Equal(t, "Now: buy https://go.test/new", post.Renditions[0].Body)
	replacement[0].Settings = map[string]any{"tracked_links": []any{}}
	require.NoError(t, app.Update(ctx, "user-1", post.ID, PublicationUpdateBody{ExpectedRevision: post.Revision, Segments: replacement}))
	post = reload()
	require.Equal(t, text, post.Renditions[0].Body)
}

func TestPublicationRejectsForgedTrackedLinks(t *testing.T) {
	srv := newMCPTestServer(t)
	app := srv.handler.publicationHandler().publicationApplication()
	seedTrackedLink(t, srv, "link-1", "ws-1", "new", "https://shop.test/new")
	seedTrackedLink(t, srv, "foreign", "ws-2", "foreign", "https://shop.test/new")
	seedTrackedLink(t, srv, "elsewhere", "ws-1", "elsewhere", "https://shop.test/other")
	for name, change := range map[string]map[string]any{
		"another workspace's link":   {"link_id": "foreign", "short_url": "https://go.test/foreign"},
		"arbitrary replacement":      {"short_url": "https://phish.test"},
		"unknown account":            {"account_id": "account-x"},
		"link to a different page":   {"link_id": "elsewhere", "short_url": "https://go.test/elsewhere"},
		"replacement of plain words": {"url": "Buy https://shop.test", "start": 0},
	} {
		t.Run(name, func(t *testing.T) {
			choice := trackedChoice()
			maps.Copy(choice, change)
			_, err := app.Create(t.Context(), "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SocialAccountIDs: []string{"account-1"}, Segments: []PublicationSegmentInput{{Body: "Buy https://shop.test/new", Settings: trackedSettings(choice)}}})
			require.ErrorContains(t, err, "tracked link")
		})
	}
}

func TestTrackedLinkReadinessAndScheduleFence(t *testing.T) {
	srv := newMCPTestServer(t)
	ctx := t.Context()
	h := srv.handler.publicationHandler()
	seedTrackedLink(t, srv, "link-1", "ws-1", "new", "https://shop.test/new")
	at := time.Now().UTC().Add(2 * time.Hour)
	post, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", ScheduledAt: &at, SocialAccountIDs: []string{"account-1"}, Segments: []PublicationSegmentInput{{Body: "Buy https://shop.test/new", Settings: trackedSettings(trackedChoice())}}})
	require.NoError(t, err)
	tracked := func() []capabilities.ValidationIssue {
		issues, err := h.validatePublicationByID(ctx, post.ID)
		require.NoError(t, err)
		found := []capabilities.ValidationIssue{}
		for _, issue := range issues {
			if issue.Code == "tracked_link_invalid" {
				found = append(found, issue)
			}
		}
		return found
	}
	require.Empty(t, tracked())
	// Expiry is judged at the scheduled time, not at the time of scheduling.
	_, err = srv.db.ExecContext(ctx, `UPDATE tracked_links SET expires_at = now() + interval '1 hour'`)
	require.NoError(t, err)
	require.Len(t, tracked(), 1)
	_, err = h.publicationApplication().Schedule(ctx, "user-1", post.ID, post.Revision, providerreadiness.ExecutionIntentProduction)
	require.Error(t, err)
	locked := func() bool {
		var link models.TrackedLink
		require.NoError(t, srv.db.NewSelect().Model(&link).Where("id = 'link-1'").Scan(ctx))
		return link.Locked
	}
	require.False(t, locked())
	_, err = srv.db.ExecContext(ctx, `UPDATE tracked_links SET expires_at = NULL`)
	require.NoError(t, err)
	_, err = h.publicationApplication().Schedule(ctx, "user-1", post.ID, post.Revision, providerreadiness.ExecutionIntentProduction)
	require.NoError(t, err)
	require.True(t, locked())
}

func TestReviewPinsTrackedDestination(t *testing.T) {
	srv := newMCPTestServer(t)
	ctx := t.Context()
	h := srv.handler.publicationHandler()
	seedTrackedLink(t, srv, "link-1", "ws-1", "new", "https://shop.test/new")
	seedHandlerUsers(t, srv.db, "client-1")
	_, err := srv.db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "client-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	post, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SocialAccountIDs: []string{"account-1"}, Segments: []PublicationSegmentInput{{Body: "Buy https://shop.test/new", Settings: trackedSettings(trackedChoice())}}})
	require.NoError(t, err)
	tx, err := srv.db.BeginTx(ctx, nil)
	require.NoError(t, err)
	input := &PublicationReviewInput{PathID: post.ID}
	input.Body.ReviewerID, input.Body.ExpectedRevision = "client-1", post.Revision
	_, created, err := h.requestPublicationReviewTx(ctx, tx, "user-1", "ws-1", "", input, false)
	require.NoError(t, err)
	require.True(t, created)
	require.NoError(t, tx.Commit())
	var link models.TrackedLink
	require.NoError(t, srv.db.NewSelect().Model(&link).Where("id = 'link-1'").Scan(ctx))
	require.True(t, link.Locked)

	approved, err := publicationauth.ReviewFingerprints(ctx, srv.db, post.ID)
	require.NoError(t, err)
	_, err = srv.db.ExecContext(ctx, `UPDATE tracked_links SET destination = 'https://shop.test/new?utm_source=changed'`)
	require.NoError(t, err)
	current, err := publicationauth.ReviewFingerprints(ctx, srv.db, post.ID)
	require.NoError(t, err)
	require.NotEqual(t, approved, current)
}
