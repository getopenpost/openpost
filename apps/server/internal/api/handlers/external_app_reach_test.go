package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/analytics"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/externalwebhooks"
	"github.com/openpost/backend/internal/services/trackedlinks"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// An installation is given one of two accounts in a workspace. Everything that
// belongs to an account carries its word in its ID and its text, so one search
// finds any trace of the other account in an answer, a row or a request.
const (
	reachGiven    = "larkspur"
	reachWithheld = "foxglove"
	// reachShared names posts that go to both accounts.
	reachShared = "sharedpost"

	reachInstallation = "installation-reach"
)

// reachSide is the account and the posts one call aims at.
type reachSide struct {
	world   *reachWorld
	word    string
	account string
}

func (s reachSide) id(kind string) string { return s.word + "-" + kind }

// variant is the destination of one post on the account of this side.
func (s reachSide) variant(post string) string { return s.id(post) + "-" + s.account }

func (s reachSide) comment(post string) string {
	ref, err := encodeCommentReference(commentReference{RenditionID: s.variant(post), ProviderCommentID: s.word + "-provider-comment"})
	require.NoError(s.world.t, err)
	return ref
}

// post returns the arguments of a tool that changes one stored post.
func (s reachSide) post(kind string, extra ...any) map[string]any {
	var revision int
	require.NoError(s.world.t, s.world.srv.db.NewSelect().Table("publications").Column("revision").Where("id = ?", s.id(kind)).Scan(s.world.t.Context(), &revision))
	return reachArgs(append([]any{"post_id", s.id(kind), "expected_revision", revision}, extra...)...)
}

func reachArgs(pairs ...any) map[string]any {
	out := map[string]any{"workspace_id": "ws-1"}
	for i := 0; i < len(pairs); i += 2 {
		out[pairs[i].(string)] = pairs[i+1]
	}
	return out
}

type reachWorld struct {
	t      *testing.T
	srv    *mcpTestServer
	tokens *reachTokens
}

// reachTokens hands out a credential per account and remembers whose was asked
// for. Nothing reaches a provider without one.
type reachTokens struct {
	mu    sync.Mutex
	asked []string
}

func (s *reachTokens) GetValidAccessToken(_ context.Context, accountID string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, accountID)
	return "token-" + accountID, nil
}

func (s *reachTokens) take() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	asked := s.asked
	s.asked = nil
	return asked
}

// reachAdapter answers comments and mentions with the word of the credential.
type reachAdapter struct{ fakeCommentAdapter }

func (reachAdapter) ListComments(_ context.Context, token, _, _ string) ([]platform.Comment, error) {
	return []platform.Comment{{ID: token + "-comment", Text: "A reply for " + token, AuthorName: token}}, nil
}

func (reachAdapter) LookupMentions(_ context.Context, token, _ string) ([]platform.MentionCandidate, error) {
	return []platform.MentionCandidate{{Label: "@" + token, Target: posttext.MentionTarget{Provider: "bluesky", Kind: "person", ID: "did:plc:" + token}}}, nil
}

func (reachAdapter) ResolveAccountPublishingCapabilities(context.Context, string, platform.AccountCapabilityInput) (platform.AccountCapabilityResult, error) {
	return platform.AccountCapabilityResult{Revision: "reach"}, nil
}

func (reachAdapter) SearchPublishingOptions(_ context.Context, token string, _ platform.PublishingOptionsInput) (platform.PublishingOptionsPage, error) {
	return platform.PublishingOptionsPage{Options: []platform.DestinationOption{{Value: token, Label: token}}}, nil
}

func newReachWorld(t *testing.T, accountPlatform string) *reachWorld {
	t.Helper()
	w := &reachWorld{t: t, srv: newMCPTestServer(t), tokens: &reachTokens{}}
	now := time.Now().UTC().Truncate(time.Second)
	scopes := apitokens.MCPDelegatedScopes(apitokens.ScopeMCP)
	rest := strings.Join(slices.Sorted(maps.Values(middleware.DelegatedOperations())), " ")
	w.insert(
		&models.ExternalApplication{ID: "app-reach", ClientID: "client-reach", Name: "Studio", ClientType: "public", AllowedScopes: apitokens.ScopeMCP + " " + rest},
		&models.ExternalAppInstallation{ID: reachInstallation, ApplicationID: "app-reach", SponsorUserID: "user-1", Scopes: apitokens.ScopeMCP + " " + rest, TokenFamilyID: "family-reach"},
		&models.ExternalAppWorkspaceGrant{InstallationID: reachInstallation, WorkspaceID: "ws-1", OrganizationID: "organization-1"},
		&models.APIToken{ID: "token-mcp", Name: "MCP", TokenHash: "token-mcp", UserID: "user-1", ClientID: "app-reach", Scope: apitokens.ScopeMCP, InstallationID: reachInstallation, ExpiresAt: now.Add(time.Hour)},
		&models.APIToken{ID: "token-rest", Name: "REST", TokenHash: "token-rest", UserID: "user-1", ClientID: "app-reach", Scope: apitokens.ScopeExternalApp, InstallationID: reachInstallation, ExpiresAt: now.Add(time.Hour)},
	)
	auth := mcpScopeAuthenticator{
		"web-token": {UserID: "user-1", Scope: apitokens.ScopeMCP},
		"app-mcp":   {UserID: "user-1", TokenID: "token-mcp", ClientID: "app-reach", Scope: apitokens.ScopeMCP, InstallationID: reachInstallation, DelegatedScopes: scopes},
		"app-rest":  {UserID: "user-1", TokenID: "token-rest", ClientID: "app-reach", Scope: apitokens.ScopeExternalApp, Audience: "https://app.openpost.test/api/v1", InstallationID: reachInstallation, DelegatedScopes: rest},
	}
	adapters := platform.NewRegistry(map[string]platform.Adapter{"x": reachAdapter{}, "bluesky": reachAdapter{}, "pinterest": reachAdapter{}}, nil)

	handler := w.srv.handler
	handler.auth = auth
	handler.SetAdapters(adapters)
	handler.SetTokenSource(w.tokens)
	handler.SetTrackedLinks(trackedlinks.Config{})
	inbox := engagement.NewService(w.srv.db, w.tokens, nil)
	inbox.SetFeatureGate(alwaysEnabledCommentsGate{})
	platformtest.Add(&inbox.Adapters, "x", reachAdapter{})
	handler.SetEngagementService(inbox)
	tracking := analytics.NewService(w.srv.db, w.tokens)
	tracking.SetFeatureGate(externalTestGate{})
	platformtest.Add(&tracking.Adapters, "youtube", platform.NewYouTubeAdapter("", "", ""))
	handler.SetAnalytics(tracking)
	resolver := NewCapabilityResolverHandler(w.srv.db, auth, adapters, w.tokens)
	handler.SetPublishingHandlers(resolver, NewDestinationOptionsHandler(w.srv.db, auth, adapters, w.tokens))
	handler.mediaHandler.SetCapabilityResolver(resolver)
	w.registerREST(auth, adapters)

	for _, word := range []string{reachGiven, reachWithheld} {
		w.seedAccount(word, accountPlatform, now)
	}
	w.insert(&models.ExternalAppAccountGrant{InstallationID: reachInstallation, WorkspaceID: "ws-1", SocialAccountID: reachGiven})
	ensurePermissiveProviderReadinessFixture(t, w.srv.db)
	w.exec("UPDATE oauth_grants SET granted_scopes = granted_scopes || ' https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly'")
	for _, word := range []string{reachGiven, reachWithheld} {
		w.seedPosts(word, accountPlatform, now, word)
		w.seedBelongings(word, accountPlatform, now)
	}
	w.seedPosts(reachShared, accountPlatform, now, reachGiven, reachWithheld)
	return w
}

// registerREST serves the routes an installation may call beside the MCP ones.
func (w *reachWorld) registerREST(auth middleware.Authenticator, adapters *platform.Registry) {
	db := w.srv.db
	api := humaecho.NewV4WithGroup(w.srv.echo, w.srv.echo.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	posts := NewPublicationHandler(db, auth, nil)
	posts.SetTextCardStorage(w.srv.handler.mediaStorage)
	posts.providers, posts.tokenSource, posts.readiness = adapters, w.tokens, w.srv.handler.readiness
	posts.RegisterRoutes(api)
	media := w.srv.handler.mediaHandler
	media.authn = auth
	media.RegisterRoutes(api)
	NewDestinationOptionsHandler(db, auth, adapters, w.tokens).RegisterRoutes(api)
	NewOAuthHandler(db, nil, adapters, auth, false, "").ListAccounts(api)
	NewWorkspaceHandler(db, auth).ListWorkspaces(api)
	NewExternalWebhookHandler(externalwebhooks.NewService(db, nil), db, auth).RegisterRoutes(api)
}

func (w *reachWorld) insert(rows ...any) {
	w.t.Helper()
	for _, row := range rows {
		_, err := w.srv.db.NewInsert().Model(row).Exec(w.t.Context())
		require.NoError(w.t, err, "%T", row)
	}
}

func (w *reachWorld) exec(query string, args ...any) {
	w.t.Helper()
	_, err := w.srv.db.ExecContext(w.t.Context(), query, args...)
	require.NoError(w.t, err)
}

func (w *reachWorld) seedAccount(word, accountPlatform string, now time.Time) {
	w.insert(&models.SocialAccount{
		ID: word, WorkspaceID: "ws-1", Platform: accountPlatform, AccountID: word + "-remote", AccountUsername: word + "_handle",
		Slug: word + "-slug", AccessTokenEnc: []byte("token"), IsActive: true, CreatedAt: now,
		GrantedScopes: "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly",
	})
}

// seedPosts stores one post per state, each with a destination per account.
func (w *reachWorld) seedPosts(word, accountPlatform string, now time.Time, accounts ...string) {
	w.t.Helper()
	for kind, state := range map[string]struct{ post, destination string }{
		"draft":  {models.PublicationStatusDraft, models.RenditionStatusDraft},
		"booked": {models.PublicationStatusDraft, models.RenditionStatusDraft},
		"failed": {models.PublicationStatusFailed, models.RenditionStatusFailed},
		"live":   {models.PublicationStatusPublished, models.RenditionStatusPublished},
	} {
		id, text := word+"-"+kind, word+" "+kind+" words that are long enough to learn a voice from"
		post := &models.Publication{
			ID: id, WorkspaceID: "ws-1", CreatedByID: "user-1", Title: word + " title", SourceText: text, SourceContent: text,
			ContentProfile: models.ContentProfileShortText, Status: state.post, Revision: 1, MetadataJSON: "{}", ReleasePlanJSON: "{}",
			ScheduledAt: now.Add(24 * time.Hour), CreatedAt: now, UpdatedAt: now,
		}
		if state.post == models.PublicationStatusPublished {
			post.ActualRunAt = now.Add(-time.Hour)
		}
		w.insert(post, &models.PublicationSegment{ID: id + "-segment", PublicationID: id, Body: text})
		for position, account := range accounts {
			variant := id + "-" + account
			rendition := &models.Rendition{
				ID: variant, PublicationID: id, SocialAccountID: account, TargetKey: accountPlatform + ":" + account, Position: position,
				Platform: accountPlatform, Profile: models.ContentProfileShortText, Body: account + " body", SettingsJSON: "{}", Status: state.destination,
			}
			switch kind {
			case "failed":
				rendition.ErrorMessage, rendition.ErrorRetryable = account+" was refused", true
			case "live":
				rendition.ExternalID = account + "-remote-post"
			}
			w.insert(rendition, &models.RenditionSegment{ID: variant + "-segment", RenditionID: variant, PublicationSegmentID: id + "-segment", Body: account + " body"})
			if kind == "live" {
				w.insert(&models.AnalyticsRenditionSnapshot{
					ID: variant + "-snapshot", WorkspaceID: "ws-1", PublicationID: id, RenditionID: variant, SocialAccountID: account,
					Platform: accountPlatform, MetricsJSON: fmt.Sprintf(`{"likes":5,"note":%q}`, account), CapturedAt: now,
				})
			}
			w.insert(&models.PublicationLifecycleEvent{ID: variant + "-event", WorkspaceID: "ws-1", PublicationID: id, RenditionID: variant, Type: "rendition.updated", Message: account + " event", CreatedAt: now})
		}
	}
	// Calls aimed at an account of another network need no scheduled post.
	if accountPlatform == "x" {
		mcpStructuredContent(w.t, mcpCallOperation(w.t, w.srv, "web-token", "booked", mcpToolSchedulePub, map[string]any{"post_id": word + "-booked", "expected_revision": 1}))
	}
}

// seedBelongings stores what an account owns besides its posts.
func (w *reachWorld) seedBelongings(word, accountPlatform string, now time.Time) {
	w.t.Helper()
	w.insert(
		&models.EngagementItem{
			ID: word + "-item", WorkspaceID: "ws-1", RenditionID: word + "-live-" + word, SocialAccountID: word, Platform: accountPlatform,
			RemoteID: word + "-remote-comment", Kind: "comment", Body: word + " asked about the price", CanReply: true, RemoteCreatedAt: now, LastSeenAt: now,
		},
		&models.Conversation{ID: word + "-conversation", WorkspaceID: "ws-1", SocialAccountID: word, Platform: accountPlatform, RemoteConversationID: word + "-remote-conversation"},
		&models.MediaAttachment{ID: word + "-media", WorkspaceID: "ws-1", FilePath: word + "-media.png", MimeType: "image/png", FileHash: word + "-media", OriginalFilename: "photo.png"},
		&models.PublicationAsset{PublicationID: word + "-draft", MediaID: word + "-media"},
		&models.TrackedLinkAddress{Domain: "app.openpost.test", Slug: reachNoteID(word)},
		&models.TrackedLink{ID: reachNoteID(word), WorkspaceID: "ws-1", Domain: "app.openpost.test", Slug: reachNoteID(word), Destination: "https://example.com/offer", Title: "Offer", Tags: []string{}, Targets: []models.TrackedLinkTarget{}, Status: "active", Revision: 1, Origin: models.TrackedLinkStandalone, CreatedBy: "user-1", CreatedAt: now, UpdatedAt: now},
	)
	w.exec("INSERT INTO tracked_link_placements (link_id,publication_id,rendition_id,account_id,platform,revision) VALUES (?,?,?,?,?,1)", reachNoteID(word), word+"-live", word+"-live-"+word, word, accountPlatform)
	w.exec("INSERT INTO scratchpad_items (id,workspace_id,publication_id,text,source_url,source_author,source_excerpt,draft_text) VALUES (?,?,?,'An idea','','','','')", reachNoteID(word), "ws-1", word+"-draft")
}

// reachNoteID names the Scratchpad item linked to a side's draft and the tracked
// link used in its live post. Both belong to the workspace, so the ID carries no
// word: only what they say about a post or an account may not reach the app.
func reachNoteID(word string) string { return "note-" + word[:1] }

// rows fingerprints every stored row that names the given words. What a shared
// post stores for the given account alone is the application's own.
func (w *reachWorld) rows(words ...string) map[string]string {
	w.t.Helper()
	var tables []string
	require.NoError(w.t, w.srv.db.NewRaw(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p') AND n.nspname=current_schema() AND c.relname NOT IN ('mcp_tool_calls') ORDER BY 1`).Scan(w.t.Context(), &tables))
	require.NotEmpty(w.t, tables)
	parts := make([]string, len(tables))
	for i, table := range tables {
		parts[i] = fmt.Sprintf(`SELECT '%[1]s' AS name, coalesce(string_agg(t::text, E'\n' ORDER BY t::text),'') AS content FROM %[1]q t WHERE t::text ~ '%[2]s' AND (t::text ~ '%[3]s' OR t::text !~ '%[4]s')`, table, strings.Join(words, "|"), reachWithheld, reachGiven)
	}
	var found []struct{ Name, Content string }
	require.NoError(w.t, w.srv.db.NewRaw(strings.Join(parts, " UNION ALL ")).Scan(w.t.Context(), &found))
	out := map[string]string{}
	for _, row := range found {
		if row.Content != "" {
			out[row.Name] = row.Content
		}
	}
	return out
}

// reachAnswer is what the application got back.
type reachAnswer struct {
	body    string
	refused bool
}

func (w *reachWorld) callTool(name string, args map[string]any) reachAnswer {
	w.t.Helper()
	recorder := w.srv.request(w.t, "app-mcp", map[string]any{"jsonrpc": "2.0", "id": "reach", "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
	require.Equal(w.t, http.StatusOK, recorder.Code, recorder.Body.String())
	var out struct {
		Error  any `json:"error"`
		Result struct {
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	require.NoError(w.t, json.Unmarshal(recorder.Body.Bytes(), &out))
	return reachAnswer{body: recorder.Body.String(), refused: out.Error != nil || out.Result.IsError}
}

type reachRequest struct {
	method, path string
	body         any
}

func (w *reachWorld) callREST(in reachRequest) reachAnswer {
	w.t.Helper()
	var payload bytes.Buffer
	if in.body != nil {
		require.NoError(w.t, json.NewEncoder(&payload).Encode(in.body))
	}
	request := httptest.NewRequestWithContext(w.t.Context(), in.method, "/api/v1"+in.path, &payload)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer app-rest")
	recorder := httptest.NewRecorder()
	w.srv.echo.ServeHTTP(recorder, request)
	return reachAnswer{body: recorder.Body.String(), refused: recorder.Code >= 400}
}

// reachProbe describes one tool or operation. It either aims at an account
// through tool or rest, or says in none why it touches no account.
type reachProbe struct {
	none string
	tool func(reachSide) map[string]any
	rest func(reachSide) reachRequest
	// reads marks an answer that lists what the installation may see instead of
	// refusing the whole call.
	reads bool
	// post marks a call about one post, which is also tried on a post that goes
	// to both accounts.
	post bool
	// silent marks an answer that does not name the account it worked for.
	silent bool
	// perItem marks an answer that repeats each ID it was sent with its own
	// outcome, with the words that show the item was refused.
	perItem string
	// stops marks a call that cannot finish in this fixture even for the given
	// account, with the words that show it got past the account check.
	stops    string
	platform string
}

func (p reachProbe) call(w *reachWorld, name string, side reachSide) reachAnswer {
	if p.rest != nil {
		return w.callREST(p.rest(side))
	}
	return w.callTool(name, p.tool(side))
}

func (p reachProbe) run(t *testing.T, name string) {
	t.Parallel()
	require.True(t, (p.none != "") != (p.tool != nil || p.rest != nil), "say how %s reaches an account, or why it does not", name)
	if p.none != "" {
		return
	}
	w := newReachWorld(t, publicationFirstNonEmpty(p.platform, "x"))
	w.tokens.take()
	sides := []reachSide{{w, reachWithheld, reachWithheld}}
	if p.post {
		sides = append(sides, reachSide{w, reachShared, reachWithheld})
	}
	for _, side := range sides {
		before := w.rows(reachWithheld, reachShared)
		answer := p.call(w, name, side)
		if p.stops != "" {
			assert.NotContains(t, answer.body, p.stops, "the call got past the account check")
		}
		if p.perItem != "" {
			assert.Contains(t, answer.body, p.perItem)
			answer.body = strings.ReplaceAll(answer.body, side.id("draft"), "")
		} else if !p.reads {
			assert.True(t, answer.refused, "%s worked on %s: %s", name, side.word, answer.body)
		}
		assert.NotContains(t, strings.ToLower(answer.body), reachWithheld, "the answer names the account that was not given")
		assert.Equal(t, before, w.rows(reachWithheld, reachShared), "the call changed something of the account that was not given")
		assert.NotContains(t, w.tokens.take(), reachWithheld, "the call used the credential of the account that was not given")
	}
	given := p.call(w, name, reachSide{w, reachGiven, reachGiven})
	if p.stops != "" {
		require.Contains(t, given.body, p.stops)
		return
	}
	require.False(t, given.refused, given.body)
	if !p.silent {
		require.Contains(t, given.body, reachGiven, "the same call must work for the given account")
	}
}

// Every MCP tool has to appear in externalAppTools. A new one fails here until
// it says how it reaches an account, and then has to respect the grant.
func TestExternalAppReachesOnlyItsAccountsThroughEveryMCPTool(t *testing.T) {
	t.Parallel()
	registered := map[string]bool{}
	for _, tool := range mcpAdvertisedTools() {
		registered[tool["name"].(string)] = true
	}
	for _, operation := range append(mcpOperationCatalog(), mcpUnlistedAliasCatalog()...) {
		registered[operation.Descriptor["name"].(string)] = true
	}
	probes := externalAppTools()
	require.ElementsMatch(t, slices.Sorted(maps.Keys(registered)), slices.Sorted(maps.Keys(probes)), "every MCP tool needs an entry in externalAppTools")
	for name, probe := range probes {
		t.Run(name, func(t *testing.T) { probe.run(t, name) })
	}
}

// Every REST operation an installation may call has to appear in
// externalAppOperations, under the same rule.
func TestExternalAppReachesOnlyItsAccountsThroughEveryRESTOperation(t *testing.T) {
	t.Parallel()
	probes := externalAppOperations()
	require.ElementsMatch(t, slices.Sorted(maps.Keys(middleware.DelegatedOperations())), slices.Sorted(maps.Keys(probes)), "every delegated operation needs an entry in externalAppOperations")
	for name, probe := range probes {
		t.Run(name, func(t *testing.T) { probe.run(t, name) })
	}
}

// externalAppEditorTools work on Video and Image Editor projects, their library,
// styles and preferences, and on library files opened in an editor.
const externalAppEditorTools = `
	editor_sessions editor_reference editor_context editor_job_status editor_job_cancel editor_reveal
	editor_history_inspect editor_history editor_history_undo editor_history_redo editor_work_status editor_work_cancel
	library_read library_manage library_search library_inspect library_apply library_save
	style_read style_manage style_list style_inspect style_capture style_save style_archive style_preview
	preferences_get preferences_manage preferences_set preferences_remove
	timeline_inspect item_inspect transcript_inspect review_inspect image_inspect
	project_list project_create project_open video_edit image_edit
	media_search media_inspect media_library media_analysis media_analysis_status media_analyze media_analysis_cancel
	media_frame media_storyboard media_overview media_parts audio_analyze
	scene_analysis scene_analysis_status scene_search scene_inspect scene_analyze scene_analysis_cancel
	preview_render preview_storyboard preview_audio export_preflight export_start export_status export_cancel`

func externalAppTools() map[string]reachProbe {
	workspace := func(extra ...any) func(reachSide) map[string]any {
		return func(reachSide) map[string]any { return reachArgs(extra...) }
	}
	account := func(extra ...any) func(reachSide) map[string]any {
		return func(s reachSide) map[string]any {
			return reachArgs(append([]any{"account_id", s.account}, extra...)...)
		}
	}
	post := func(kind string, extra ...any) func(reachSide) map[string]any {
		return func(s reachSide) map[string]any { return s.post(kind, extra...) }
	}
	comment := func(extra ...any) func(reachSide) map[string]any {
		return func(s reachSide) map[string]any {
			return reachArgs(append([]any{"comment_id", s.comment("live")}, extra...)...)
		}
	}
	probes := map[string]reachProbe{
		// Posts.
		"list_posts": {reads: true, tool: workspace()},
		"get_post":   {reads: true, post: true, tool: func(s reachSide) map[string]any { return reachArgs("post_id", s.id("live"), "detail", "full") }},
		"create_post": {silent: true, tool: func(s reachSide) map[string]any {
			return reachArgs("content_profile", "short_text", "source_text", "New words", "social_account_ids", []string{s.account})
		}},
		"update_post": {post: true, tool: post("draft", "source_text", "Changed words")},
		"set_post_variants": {post: true, tool: func(s reachSide) map[string]any {
			return s.post("draft", "variants", []map[string]any{{"social_account_id": s.account, "body": "Changed words"}})
		}},
		"validate_post":    {post: true, silent: true, tool: func(s reachSide) map[string]any { return reachArgs("post_id", s.id("draft")) }},
		"schedule_post":    {post: true, tool: post("draft")},
		"cancel_post":      {post: true, tool: post("booked")},
		"publish_post_now": {post: true, tool: post("draft", "confirm", true)},
		"delete_post":      {post: true, tool: post("draft", "confirm", true)},
		"batch_delete_publications": {post: true, perItem: "account_not_granted", tool: func(s reachSide) map[string]any {
			return reachArgs("confirm", true, "publications", []map[string]any{{"id": s.id("draft"), "expected_revision": 1}})
		}},
		"retry_failed_variants": {post: true, tool: post("failed"), stops: "no retryable failed destinations"},
		"retry_variant":         {post: true, tool: func(s reachSide) map[string]any { return s.post("failed", "variant_id", s.variant("failed")) }, stops: "safe delivery outcome"},
		"reply_to_variant":      {post: true, silent: true, tool: func(s reachSide) map[string]any { return reachArgs("variant_id", s.variant("live"), "body", "Thanks") }},
		"list_post_events":      {post: true, tool: func(s reachSide) map[string]any { return reachArgs("post_id", s.id("live")) }},
		"get_post_metrics":      {reads: true, post: true, tool: func(s reachSide) map[string]any { return reachArgs("post_id", s.id("live")) }},
		"get_content_week":      {reads: true, tool: workspace("start_date", time.Now().UTC().AddDate(0, 0, -2).Format(time.DateOnly))},
		"search_workspace":      {reads: true, tool: func(s reachSide) map[string]any { return reachArgs("q", s.word) }},
		"list_jobs":             {reads: true, tool: workspace("limit", 100)},

		// Comments and inbox.
		"list_variant_comments": {post: true, tool: func(s reachSide) map[string]any { return reachArgs("variant_id", s.variant("live")) }},
		"reply_to_comment":      {post: true, silent: true, tool: comment("body", "Thanks")},
		"hide_comment":          {post: true, silent: true, tool: comment()},
		"delete_comment":        {post: true, silent: true, tool: comment("confirm", true)},
		"list_inbox":            {reads: true, tool: workspace()},
		"get_inbox_item":        {tool: func(s reachSide) map[string]any { return reachArgs("item_id", s.id("item")) }},
		"refresh_inbox":         {reads: true, silent: true, tool: workspace()},
		"set_inbox_state":       {reads: true, silent: true, tool: func(s reachSide) map[string]any { return reachArgs("ids", []string{s.id("item")}, "read", true) }},
		"mark_inbox_read":       {reads: true, silent: true, tool: workspace()},
		"act_on_inbox_item": {silent: true, tool: func(s reachSide) map[string]any {
			return reachArgs("item_id", s.id("item"), "action", "reply", "message", "Thanks", "client_operation_id", "6c2d3a4e-98a7-4a1b-9f0e-3f6d0f6b8a11")
		}},

		// Accounts and what they allow.
		"list_accounts":          {reads: true, tool: workspace()},
		"get_provider_readiness": {reads: true, tool: workspace()},
		"lookup_mentions":        {platform: "bluesky", tool: account("query", "alice")},
		"resolve_publishing_capabilities": {tool: func(s reachSide) map[string]any {
			return reachArgs("account_ids", []string{s.account}, "segments", []map[string]any{{"id": "one", "content": "Words"}})
		}},
		"search_account_publishing_options": {platform: "pinterest", tool: account("source", "pinterest_boards")},
		"preview_text_card":                 {platform: "pixelfed", silent: true, tool: func(s reachSide) map[string]any { return reachArgs("social_account_id", s.account, "text", "Words") }},
		"prepare_media_image": {stops: "image", tool: func(s reachSide) map[string]any {
			return reachArgs("account_id", s.account, "media_id", reachGiven+"-media", "output_profile", "short_text")
		}},
		"get_external_analytics":       {platform: "youtube", tool: account()},
		"track_external_post":          {platform: "youtube", tool: account("url", "https://youtu.be/H3lloWoRld1")},
		"configure_external_analytics": {platform: "youtube", tool: account("enabled", true, "automatic", true, "history_days", 30)},

		// Links, notes and media that can name a post or an account.
		"list_tracked_links":    {none: "Lists the workspace's own short links; the posts and networks it counts are checked by TestExternalAppLinkReportsCountOnlyItsPosts."},
		"get_link_report":       {tool: func(s reachSide) map[string]any { return reachArgs("post_id", s.id("live")) }},
		"get_writing_context":   {reads: true, tool: func(s reachSide) map[string]any { return reachArgs("item_id", reachNoteID(s.word)) }},
		"list_scratchpad":       {reads: true, tool: workspace()},
		"get_scratchpad_item":   {reads: true, tool: func(s reachSide) map[string]any { return reachArgs("item_id", reachNoteID(s.word)) }},
		"link_scratchpad_draft": {post: true, tool: func(s reachSide) map[string]any { return reachArgs("post_id", s.id("draft")) }},
		"get_media":             {none: "Media belongs to the workspace, and the answer names no post or account."},
	}
	for reason, names := range map[string][]string{
		"Forwards to an operation listed here.":                     {"search_operations", "query_operation", "execute_operation"},
		"Opens an interface that calls the operations listed here.": {"render_scheduler_widget"},
		"Adds a file to the workspace library.":                     {"render_local_media_upload", "create_local_media_upload_ticket", "upload_media_from_url", "upload_media_base64"},
		"Works on library files, which belong to the workspace.":    {"list_media", "update_media", "delete_media"},
		"Works on notes, which belong to the workspace.":            {"create_scratchpad_item", "update_scratchpad_item", "plan_scratchpad"},
		"Creates a post without destinations.":                      {"create_scratchpad_draft"},
		"Works on short links, which belong to the workspace.":      {"create_tracked_links", "update_tracked_link", "manage_link_domain", "get_tracked_link_qr"},
		"Names workspaces, not accounts.":                           {"list_workspaces"},
		"Describes networks, not accounts.":                         {"list_provider_catalog"},
		"Reads the workspace schedule and returns one free time.":   {"suggest_next_slot"},
		"Builds an address of the app without reading anything.":    {"get_dashboard_link"},
		"Searches the public documentation.":                        {"search_docs"},
	} {
		for _, name := range names {
			probes[name] = reachProbe{none: reason}
		}
	}
	for _, name := range strings.Fields(externalAppEditorTools) {
		probes[name] = reachProbe{none: "Works on editor projects, which hold no account or post."}
	}
	return probes
}

func externalAppOperations() map[string]reachProbe {
	get := func(path string, args ...any) func(reachSide) reachRequest {
		return func(reachSide) reachRequest {
			return reachRequest{method: http.MethodGet, path: fmt.Sprintf(path, args...)}
		}
	}
	post := func(method, kind, path string, extra ...any) func(reachSide) reachRequest {
		return func(s reachSide) reachRequest {
			body := s.post(kind, extra...)
			delete(body, "workspace_id")
			delete(body, "post_id")
			return reachRequest{method: method, path: "/publications/" + s.id(kind) + path, body: body}
		}
	}
	probes := map[string]reachProbe{
		"list-accounts": {reads: true, rest: get("/accounts?workspace_id=ws-1")},
		"lookup-account-mentions": {platform: "bluesky", rest: func(s reachSide) reachRequest {
			return reachRequest{method: http.MethodGet, path: "/accounts/" + s.account + "/mentions?query=alice"}
		}},
		"list-publications": {reads: true, rest: get("/publications?workspace_id=ws-1")},
		"get-publication": {reads: true, post: true, rest: func(s reachSide) reachRequest {
			return reachRequest{method: http.MethodGet, path: "/publications/" + s.id("live")}
		}},
		"list-publication-events": {post: true, rest: func(s reachSide) reachRequest {
			return reachRequest{method: http.MethodGet, path: "/publications/" + s.id("live") + "/events"}
		}},
		"validate-publication": {post: true, silent: true, rest: func(s reachSide) reachRequest {
			return reachRequest{method: http.MethodPost, path: "/publications/" + s.id("draft") + "/validate"}
		}},
		"preview-text-card": {platform: "pixelfed", silent: true, rest: func(s reachSide) reachRequest {
			return reachRequest{http.MethodPost, "/publications/preview-text-card", map[string]any{"social_account_id": s.account, "text": "Words"}}
		}},
		"create-publication": {rest: func(s reachSide) reachRequest {
			return reachRequest{http.MethodPost, "/publications", map[string]any{"workspace_id": "ws-1", "title": "", "content_profile": "short_text", "source_text": "New words", "renditions": []map[string]any{{"social_account_id": s.account, "profile": "short_text"}}}}
		}},
		"update-publication": {post: true, rest: post(http.MethodPut, "draft", "", "source_text", "Changed words")},
		"upsert-publication-renditions": {post: true, rest: func(s reachSide) reachRequest {
			return post(http.MethodPut, "draft", "/renditions", "renditions", []map[string]any{{"social_account_id": s.account, "profile": "short_text", "body": "Changed words"}})(s)
		}},
		"prepare-media-image": {stops: "image", rest: func(s reachSide) reachRequest {
			return reachRequest{http.MethodPost, "/media/" + reachGiven + "-media/prepare-image", map[string]any{"account_id": s.account, "output_profile": "short_text"}}
		}},
		"schedule-publication":    {post: true, rest: post(http.MethodPost, "draft", "/schedule")},
		"publish-publication-now": {post: true, rest: post(http.MethodPost, "draft", "/publish-now")},
		"cancel-publication":      {post: true, rest: post(http.MethodPost, "booked", "/cancel")},
	}
	for reason, names := range map[string][]string{
		"Names workspaces, not accounts.":                                                                           {"list-workspaces"},
		"Lists library files, which belong to the workspace.":                                                       {"list-media"},
		"Works on library files, which belong to the workspace.":                                                    {"optimize-media-image", "create-media-upload-session", middleware.RESTOperationUploadMediaSessionContent, "complete-media-upload-session", "sign-media-upload-session-parts", "abort-media-upload-session"},
		"Works on the installation's own subscriptions; what they receive is checked in services/externalwebhooks.": {"create-external-webhook", "list-external-webhooks", "list-external-webhook-deliveries", "delete-external-webhook"},
	} {
		for _, name := range names {
			probes[name] = reachProbe{none: reason}
		}
	}
	return probes
}

// One link can be used in posts of several accounts. The application reads the
// link and its clicks, and counts only the posts of its own accounts.
func TestExternalAppLinkReportsCountOnlyItsPosts(t *testing.T) {
	t.Parallel()
	w := newReachWorld(t, "x")
	link := reachNoteID(reachWithheld)
	w.exec("INSERT INTO tracked_link_placements (link_id,publication_id,rendition_id,account_id,platform,revision) VALUES (?,?,?,?,'x',1)", link, reachGiven+"-live", reachGiven+"-live-"+reachGiven, reachGiven)
	w.exec("UPDATE tracked_link_placements SET platform='mastodon' WHERE account_id=?", reachWithheld)
	for token, want := range map[string]struct {
		posts     float64
		platforms []any
		placed    int
	}{
		"web-token": {2, []any{"mastodon", "x"}, 2},
		"app-mcp":   {1, []any{"x"}, 1},
	} {
		links := mcpStructuredContent(t, mcpCallOperation(t, w.srv, token, "links", "list_tracked_links", reachArgs()))["links"].([]any)
		found := false
		for _, raw := range links {
			if row := raw.(map[string]any); row["id"] == link {
				found = true
				require.Equal(t, want.posts, row["posts"], token)
				require.Equal(t, want.platforms, row["platforms"], token)
			}
		}
		require.True(t, found, "a link belongs to the workspace, so %s lists it", token)
		report := mcpStructuredContent(t, mcpCallOperation(t, w.srv, token, "report", "get_link_report", reachArgs("link_id", link)))
		require.Len(t, report["placements"], want.placed, token)
	}
}

// A retried request answers from its first result. The grant is checked before
// that, so an application whose grant ended does not get the answer again.
func TestExternalAppGrantEndsReplays(t *testing.T) {
	t.Parallel()
	for name, args := range map[string]func(reachSide) map[string]any{
		"create_post": func(s reachSide) map[string]any {
			return reachArgs("content_profile", "short_text", "source_text", "New", "social_account_ids", []string{s.account})
		},
		"update_post":      func(s reachSide) map[string]any { return s.post("draft", "title", "New") },
		"schedule_post":    func(s reachSide) map[string]any { return s.post("draft") },
		"publish_post_now": func(s reachSide) map[string]any { return s.post("draft", "confirm", true) },
		"cancel_post":      func(s reachSide) map[string]any { return s.post("booked") },
		"delete_post":      func(s reachSide) map[string]any { return s.post("draft", "confirm", true) },
		"reply_to_variant": func(s reachSide) map[string]any {
			return reachArgs("variant_id", s.variant("live"), "body", "Thanks", "run_at", time.Now().UTC().Add(time.Hour).Format(time.RFC3339))
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			w := newReachWorld(t, "x")
			request := args(reachSide{w, reachGiven, reachGiven})
			request["idempotency_key"] = "retry-" + name
			first := w.callTool(name, request)
			require.False(t, first.refused, first.body)
			if name != "delete_post" { // The post is gone, and so is what its grant covered.
				again := w.callTool(name, request)
				require.False(t, again.refused, again.body)
			}
			w.exec("DELETE FROM external_app_account_grants")
			before := w.rows(reachGiven)
			after := w.callTool(name, request)
			require.True(t, after.refused, after.body)
			require.Equal(t, before, w.rows(reachGiven))
		})
	}
}
