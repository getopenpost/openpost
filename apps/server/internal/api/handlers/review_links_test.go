package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/mediasigner"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/reviewlinks"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// reviewLinkFixture serves the real routes twice: signed in as the editor in a
// browser, and as the same editor through an API token.
type reviewLinkFixture struct {
	*reviewInboxFixture
	browser, token *echo.Echo
	mediaDir       string
}

func newReviewLinkFixture(t *testing.T) *reviewLinkFixture {
	t.Helper()
	inbox := newReviewInboxFixture(t)
	dir, signer := t.TempDir(), mediasigner.New("review-link-test-secret-32-bytes")
	limiter := ratelimit.New()
	serve := func(authenticator middleware.Authenticator) *echo.Echo {
		server := echo.New()
		middleware.UseTrustedProxies(server, nil)
		handler := NewPublicationHandler(inbox.srv.db, authenticator, nil)
		handler.SetNotificationService(notifications.NewService(inbox.srv.db, notifications.Options{EmailDelivery: discardNotificationEmail{}, PublicURL: "https://app.example.test"}))
		handler.SetReviewLinks(signer, limiter)
		handler.RegisterRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")))
		NewMediaHandler(inbox.srv.db, mediastore.NewLocalStorage(dir, "/media"), nil, authenticator, signer).RegisterLegacyRoutes(server)
		return server
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "seen.png"), []byte("picture"), 0o600))
	return &reviewLinkFixture{
		reviewInboxFixture: inbox, mediaDir: dir,
		browser: serve(workspaceTestAuthenticator{"web-token": {UserID: "user-1", Email: "user@example.com", SessionID: "browser-session"}}),
		token:   serve(workspaceTestAuthenticator{"web-token": {UserID: "user-1", Email: "user@example.com", Scope: apitokens.ScopeCLI, TokenID: "token-1"}}),
	}
}

func (f *reviewLinkFixture) posts(t *testing.T, posts ...PublicationResponse) map[string]any {
	t.Helper()
	items := make([]map[string]any, 0, len(posts))
	for _, post := range posts {
		items = append(items, map[string]any{"id": post.ID, "expected_revision": f.revision(t, post.ID)})
	}
	return map[string]any{"workspace_id": "ws-1", "note": "Launch week", "publications": items}
}

func (f *reviewLinkFixture) create(t *testing.T, posts ...PublicationResponse) (string, string) {
	t.Helper()
	response := publicationApplicationRequest(t.Context(), t, f.browser, http.MethodPost, "/api/v1/review-links", f.posts(t, posts...))
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, "no-store", response.Header().Get("Cache-Control"))
	var link struct {
		ID, Token string
		ExpiresAt time.Time `json:"expires_at"`
	}
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &link))
	require.Len(t, link.Token, 64)
	require.WithinDuration(t, time.Now().Add(14*24*time.Hour), link.ExpiresAt, time.Minute)
	return link.ID, link.Token
}

// guest calls a public route the way the client's page does: no credentials.
func (f *reviewLinkFixture) guest(t *testing.T, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	return f.guestAt(t, "192.0.2.1:1234", path, body)
}

func (f *reviewLinkFixture) guestAt(t *testing.T, address, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var payload bytes.Buffer
	require.NoError(t, json.NewEncoder(&payload).Encode(body))
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/review-links/"+path, &payload)
	request.Header.Set("Content-Type", "application/json")
	request.RemoteAddr = address
	response := httptest.NewRecorder()
	f.browser.ServeHTTP(response, request)
	return response
}

func (f *reviewLinkFixture) open(t *testing.T, token string) ReviewLinkPage {
	t.Helper()
	response := f.guest(t, "open", map[string]any{"token": token})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, "no-store", response.Header().Get("Cache-Control"))
	require.Equal(t, "no-referrer", response.Header().Get("Referrer-Policy"))
	require.Contains(t, response.Header().Get("X-Robots-Tag"), "noindex")
	var page ReviewLinkPage
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &page))
	return page
}

func (f *reviewLinkFixture) decide(t *testing.T, token, decision, feedback string, items ...reviewlinks.ReviewLinkItem) []string {
	t.Helper()
	response := f.guest(t, "decide", decideBody(token, decision, feedback, items...))
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var body struct{ Results []ReviewLinkDecisionResult }
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
	outcomes := make([]string, 0, len(body.Results))
	for _, result := range body.Results {
		outcomes = append(outcomes, result.Outcome)
	}
	return outcomes
}

func decideBody(token, decision, feedback string, items ...reviewlinks.ReviewLinkItem) map[string]any {
	decided := make([]map[string]any, 0, len(items))
	for _, item := range items {
		decided = append(decided, map[string]any{"review_id": item.ReviewID, "epoch": item.Epoch})
	}
	return map[string]any{"token": token, "name": "Marta", "decision": decision, "feedback": feedback, "items": decided}
}

func (f *reviewLinkFixture) edit(t *testing.T, postID, text string) {
	t.Helper()
	require.NoError(t, f.h.publicationApplication().Update(t.Context(), "user-1", postID, PublicationUpdateBody{ExpectedRevision: f.revision(t, postID), SourceText: &text}))
}

func (f *reviewLinkFixture) set(t *testing.T, column string, value any) {
	t.Helper()
	_, err := f.srv.db.NewUpdate().Model((*models.Workspace)(nil)).Set("? = ?", bun.Ident(column), value).Where("id = ?", "ws-1").Exec(t.Context())
	require.NoError(t, err)
}

func (f *reviewLinkFixture) requireReview(t *testing.T, postID string) error {
	t.Helper()
	return publicationauth.RequireReview(t.Context(), f.srv.db, postID)
}

func TestReviewLinkAfterSSOBecomesRequired(t *testing.T) {
	f := newReviewLinkFixture(t)
	_, token := f.create(t, f.createPost(t, "A post"))
	authoritytest.RequireSSO(t, f.srv.db, "organization-1", "user-1")
	page := f.open(t, token)
	require.Equal(t, reviewlinks.StatusOpen, page.Status)
	require.Len(t, page.Items, 1)
}

func TestReviewLinkApprovesWithoutAnAccountAndFinishes(t *testing.T) {
	f := newReviewLinkFixture(t)
	first, second := f.createPost(t, "First post"), f.createPost(t, "Second post")
	linkID, token := f.create(t, first, second)

	page := f.open(t, token)
	require.Equal(t, reviewlinks.StatusOpen, page.Status)
	require.Len(t, page.Items, 2)
	require.Equal(t, "Launch week", page.Items[0].Note)
	require.Equal(t, []string{"recorded", "recorded"}, f.decide(t, token, "approved", "", page.Items...))
	// The answer to the last approval can get lost, so the same request again
	// settles instead of failing, and writes nothing.
	require.Equal(t, []string{"already_decided", "already_decided"}, f.decide(t, token, "approved", "", page.Items...))
	require.Equal(t, reviewlinks.StatusFinished, f.open(t, token).Status)

	require.Equal(t, 2, f.count(t, (*models.PublicationReview)(nil), "link_id = ? AND decision = 'approved' AND decided_by_name = 'Marta' AND reviewer_id = ''", linkID))
	require.Equal(t, 2, f.count(t, (*reviewlinks.Event)(nil), "link_id = ? AND action = 'approved' AND typed_name = 'Marta'", linkID))
	require.Equal(t, 1, f.count(t, (*models.UserNotification)(nil), "user_id = 'user-1' AND title LIKE '%Marta%' AND body LIKE 'Approved through a review link%'"), "one notification for the batch, and it says who typed the name")
}

func TestReviewLinkNeverApprovesAVersionTheClientDidNotSee(t *testing.T) {
	f := newReviewLinkFixture(t)
	post := f.createPost(t, "Old words")
	linkID, token := f.create(t, post)
	shown := f.open(t, token).Items[0]

	f.edit(t, post.ID, "New words")
	require.Equal(t, []string{"changed"}, f.decide(t, token, "approved", "", shown))
	page := f.open(t, token)
	require.Equal(t, reviewlinks.StateUpdating, page.Items[0].State)
	require.Nil(t, page.Items[0].Post, "an unsent edit stays private")

	resend := publicationApplicationRequest(t.Context(), t, f.browser, http.MethodPost, "/api/v1/review-links/"+linkID+"/posts", f.posts(t, post))
	require.Equal(t, http.StatusNoContent, resend.Code, resend.Body.String())
	require.Equal(t, []string{"changed"}, f.decide(t, token, "approved", "", shown), "the old version stays refused")
	current := f.open(t, token).Items[0]
	require.True(t, current.Resent)
	require.Equal(t, "New words", current.Post.Renditions[0].Body)
	stale := current
	stale.Epoch--
	require.Equal(t, []string{"changed"}, f.decide(t, token, "approved", "", stale))
	require.Zero(t, f.count(t, (*models.PublicationReview)(nil), "decision = 'approved'"))
	require.Equal(t, []string{"recorded"}, f.decide(t, token, "approved", "", current))
}

func TestReviewLinkRequestForChangesKeepsTheLinkOpen(t *testing.T) {
	f := newReviewLinkFixture(t)
	_, token := f.create(t, f.createPost(t, "First post"))
	shown := f.open(t, token).Items[0]
	require.Equal(t, http.StatusBadRequest, f.guest(t, "decide", decideBody(token, "changes_requested", " \u202e ", shown)).Code, "a request for changes needs words")

	body := decideBody(token, "changes_requested", "Use the <b>new</b> logo", shown)
	body["name"] = " Marta\n\u202eAdmin "
	require.Equal(t, http.StatusOK, f.guest(t, "decide", body).Code)
	page := f.open(t, token)
	require.Equal(t, reviewlinks.StateChangesRequested, page.Items[0].State)
	require.Equal(t, "Use the <b>new</b> logo", page.Items[0].Feedback, "kept as plain text")
	require.Equal(t, 1, f.count(t, (*models.PublicationReview)(nil), "decided_by_name = 'Marta Admin'"))
}

func TestReviewLinkNeedsASignedInBrowserToMake(t *testing.T) {
	f := newReviewLinkFixture(t)
	post := f.createPost(t, "First post")
	for name, server := range map[string]*echo.Echo{"API token": f.token, "approver": f.client} {
		response := publicationApplicationRequest(t.Context(), t, server, http.MethodPost, "/api/v1/review-links", f.posts(t, post))
		require.Equal(t, http.StatusForbidden, response.Code, name)
	}
	body := f.posts(t, post)
	body["days"] = 31
	require.Equal(t, http.StatusUnprocessableEntity, publicationApplicationRequest(t.Context(), t, f.browser, http.MethodPost, "/api/v1/review-links", body).Code)
	require.Zero(t, f.count(t, (*reviewlinks.Link)(nil), "TRUE"))
}

func TestReviewLinkDoesNotBypassRequiredReview(t *testing.T) {
	f := newReviewLinkFixture(t)
	post := f.createPost(t, "First post")
	f.set(t, "require_client_review", true)
	refused := publicationApplicationRequest(t.Context(), t, f.browser, http.MethodPost, "/api/v1/review-links", f.posts(t, post))
	require.Equal(t, http.StatusForbidden, refused.Code, "off by default where a named approver is required")

	f.set(t, "allow_review_links", true)
	_, token := f.create(t, post)
	require.Error(t, f.requireReview(t, post.ID))
	require.Equal(t, []string{"recorded"}, f.decide(t, token, "approved", "", f.open(t, token).Items...))
	require.NoError(t, f.requireReview(t, post.ID))

	f.set(t, "allow_review_links", false)
	require.Error(t, f.requireReview(t, post.ID), "turning links off stops their approvals counting")
}

func TestReviewLinkEnds(t *testing.T) {
	for name, tc := range map[string]struct {
		end    func(*testing.T, *reviewLinkFixture, string)
		status string
	}{
		"stopped": {func(t *testing.T, f *reviewLinkFixture, linkID string) {
			response := publicationApplicationRequest(t.Context(), t, f.browser, http.MethodPost, "/api/v1/review-links/"+linkID+"/stop", map[string]string{"workspace_id": "ws-1"})
			require.Equal(t, http.StatusNoContent, response.Code, response.Body.String())
		}, reviewlinks.StatusStopped},
		"expired": {func(t *testing.T, f *reviewLinkFixture, linkID string) {
			_, err := f.srv.db.ExecContext(t.Context(), "UPDATE review_links SET created_at = created_at - interval '20 days', expires_at = expires_at - interval '20 days' WHERE id = ?", linkID)
			require.NoError(t, err)
		}, reviewlinks.StatusExpired},
		"maker can no longer edit": {func(t *testing.T, f *reviewLinkFixture, _ string) {
			_, err := f.srv.db.ExecContext(t.Context(), "UPDATE workspace_members SET role = 'approver', updated_at = clock_timestamp() WHERE workspace_id = 'ws-1' AND user_id = 'user-1'")
			require.NoError(t, err)
		}, reviewlinks.StatusUnavailable},
		"links turned off": {func(t *testing.T, f *reviewLinkFixture, _ string) {
			f.set(t, "require_client_review", true)
		}, reviewlinks.StatusUnavailable},
		"post sent to a person": {func(t *testing.T, f *reviewLinkFixture, _ string) {
			var post models.Publication
			require.NoError(t, f.srv.db.NewSelect().Model(&post).Where("workspace_id = 'ws-1' AND review_id <> ''").Scan(t.Context()))
			f.sendReview(t, post.ID, "client-1")
		}, reviewlinks.StatusFinished},
	} {
		t.Run(name, func(t *testing.T) {
			f := newReviewLinkFixture(t)
			post := f.createPost(t, "First post")
			linkID, token := f.create(t, post)
			shown := f.open(t, token).Items[0]
			tc.end(t, f, linkID)

			page := f.open(t, token)
			require.Equal(t, tc.status, page.Status)
			require.Empty(t, page.Items)
			response := f.guest(t, "decide", decideBody(token, "approved", "", shown))
			if response.Code == http.StatusOK {
				require.Contains(t, response.Body.String(), `"changed"`)
			} else {
				require.Equal(t, http.StatusGone, response.Code)
			}
			require.Zero(t, f.count(t, (*models.PublicationReview)(nil), "decision = 'approved'"))
		})
	}
}

func TestReviewLinkMediaFollowsTheLinkAndItsVersion(t *testing.T) {
	f := newReviewLinkFixture(t)
	db := f.srv.db
	seen, other := f.createPost(t, "With a picture"), f.createPost(t, "Another post")
	for id, post := range map[string]PublicationResponse{"media-seen": seen, "media-other": other} {
		_, err := db.NewInsert().Model(&models.MediaAttachment{ID: id, WorkspaceID: "ws-1", FilePath: "seen.png", MimeType: "image/png", FileHash: id}).Exec(t.Context())
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.RenditionMedia{RenditionID: post.Renditions[0].ID, MediaID: id}).Exec(t.Context())
		require.NoError(t, err)
	}
	seenLink, token := f.create(t, seen)
	_, otherToken := f.create(t, other)
	url := f.open(t, token).Items[0].Media["media-seen"]
	otherURL := f.open(t, otherToken).Items[0].Media["media-other"]
	require.NotEmpty(t, url)
	require.NotEmpty(t, otherURL)
	require.NotContains(t, url, token)
	get := func(url string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		f.browser.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodGet, url, nil))
		return response
	}
	ok := get(url)
	require.Equal(t, http.StatusOK, ok.Code)
	require.Equal(t, "picture", ok.Body.String())
	require.Equal(t, "private, no-store", ok.Header().Get("Cache-Control"))

	_, query, _ := strings.Cut(url, "?")
	for name, refused := range map[string]string{
		"another post's file":  "/api/v1/review-links/" + seenLink + "/media/media-other?" + query,
		"another link's sign":  strings.Replace(otherURL, "media-other", "media-seen", 1),
		"no signature":         strings.Split(url, "?")[0],
		"ordinary media route": "/media/media-seen?" + query,
	} {
		require.Contains(t, []int{http.StatusNotFound, http.StatusUnauthorized, http.StatusForbidden}, get(refused).Code, name)
	}
	require.NoError(t, reviewlinks.Stop(t.Context(), db, "user-1", "ws-1", seenLink))
	require.Equal(t, http.StatusNotFound, get(url).Code, "stopping the link stops its media")
	require.Equal(t, http.StatusOK, get(otherURL).Code)
}

func TestReviewLinkListShowsTheTeamEverythingButTheSecret(t *testing.T) {
	f := newReviewLinkFixture(t)
	_, token := f.create(t, f.createPost(t, "First post"))
	require.Equal(t, []string{"recorded"}, f.decide(t, token, "changes_requested", "Shorter", f.open(t, token).Items...))
	path := "/api/v1/review-links?workspace_id=ws-1"
	response := publicationApplicationRequest(t.Context(), t, f.browser, http.MethodGet, path, nil)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.NotContains(t, response.Body.String(), token)
	var links []reviewlinks.ReviewLinkInfo
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &links))
	require.Len(t, links, 1)
	require.Equal(t, "First post", links[0].Posts[0].Label)
	require.False(t, links[0].OpenedAt.IsZero())
	require.Equal(t, "Marta", links[0].LastDecision.Name)
	require.Equal(t, http.StatusForbidden, publicationApplicationRequest(t.Context(), t, f.client, http.MethodGet, path, nil).Code)
	require.Zero(t, f.count(t, (*reviewlinks.Link)(nil), "token_hash = ?", token), "only a hash is stored")
}

func TestReviewLinkLimitsRepeatedTries(t *testing.T) {
	f := newReviewLinkFixture(t)
	guess := strings.Repeat("a", 64)
	require.Equal(t, reviewlinks.StatusUnavailable, f.open(t, guess).Status)
	limited := 0
	for range 125 {
		if f.guest(t, "open", map[string]any{"token": guess}).Code == http.StatusTooManyRequests {
			limited++
		}
	}
	require.Equal(t, 6, limited)
	_, token := f.create(t, f.createPost(t, "Another client's post"))
	require.Equal(t, http.StatusOK, f.guestAt(t, "198.51.100.7:1234", "open", map[string]any{"token": token}).Code, "one address must not lock out every other client")
}

func TestReviewLinkRequestSentTwiceNeverLeavesAnEmptyLink(t *testing.T) {
	f := newReviewLinkFixture(t)
	body := f.posts(t, f.createPost(t, "Sent twice"))
	send := func(path string, body map[string]any) *httptest.ResponseRecorder {
		return publicationApplicationRequest(t.Context(), t, f.browser, http.MethodPost, "/api/v1/review-links"+path, body)
	}
	require.Equal(t, http.StatusOK, send("", body).Code)
	require.Equal(t, http.StatusConflict, send("", body).Code)
	require.Equal(t, 1, f.count(t, (*reviewlinks.Link)(nil), "workspace_id = 'ws-1'"))
}

func TestReviewLinkApprovalOutlivesItsAuthor(t *testing.T) {
	f := newReviewLinkFixture(t)
	_, token := f.create(t, f.createPost(t, "Written before leaving"))
	page := f.open(t, token)
	_, err := f.srv.db.NewUpdate().Model((*models.PublicationReview)(nil)).Set("requested_by = 'deleted-user'").Where("id = ?", page.Items[0].ReviewID).Exec(t.Context())
	require.NoError(t, err)
	require.Equal(t, []string{"recorded"}, f.decide(t, token, "approved", "", page.Items...))
}
