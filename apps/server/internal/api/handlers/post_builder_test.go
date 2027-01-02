package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/postgeneration"
	"github.com/openpost/backend/internal/services/scratchpad"
	"github.com/openpost/backend/internal/services/voiceprofiles"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type postBuilderFunc func(context.Context, postgeneration.Input) (postgeneration.Result, error)

func (f postBuilderFunc) Build(ctx context.Context, input postgeneration.Input) (postgeneration.Result, error) {
	return f(ctx, input)
}

// recordingPostBuilder captures the inputs the handler sends to the AI service.
type recordingPostBuilder struct {
	built     []postgeneration.Input
	suggested []postgeneration.SuggestInput
	rewritten []postgeneration.RewriteInput
}

func (b *recordingPostBuilder) Build(_ context.Context, input postgeneration.Input) (postgeneration.Result, error) {
	b.built = append(b.built, input)
	renditions := make([]postgeneration.Rendition, 0, len(input.Destinations))
	for _, destination := range input.Destinations {
		renditions = append(renditions, postgeneration.Rendition{AccountID: destination.AccountID, Body: "Shipped"})
	}
	return postgeneration.Result{SourceText: "Shipped", Renditions: renditions, Model: "test"}, nil
}

func (b *recordingPostBuilder) Rewrite(_ context.Context, input postgeneration.RewriteInput) (postgeneration.RewriteResult, error) {
	b.rewritten = append(b.rewritten, input)
	return postgeneration.RewriteResult{Versions: []postgeneration.RewriteVersion{{Text: "Exports are fast.", Fits: true}}, Model: "test"}, nil
}

func (b *recordingPostBuilder) Suggest(_ context.Context, input postgeneration.SuggestInput) (postgeneration.SuggestResult, error) {
	b.suggested = append(b.suggested, input)
	return postgeneration.SuggestResult{Text: "Exports take 3 seconds now.", Model: "test"}, nil
}

func TestSuggestScratchpadDraftUsesItemVoiceWithoutPrivateAnswers(t *testing.T) {
	t.Parallel()
	builder := &recordingPostBuilder{}
	server := newPostBuilderTestServer(t, builder)
	voice, err := voiceprofiles.New(server.db).Create(t.Context(), voiceprofiles.CreateInput{
		WorkspaceID: "ws-1", CreatedByID: "user-1", Name: "Founder",
		Definition: voiceprofiles.Definition{
			Examples:         []voiceprofiles.Example{{Text: "We shipped in a day."}, {Text: "Small fix, big relief."}},
			Corrections:      []voiceprofiles.Correction{{Original: "flawless", Preferred: "works"}},
			InterviewAnswers: []voiceprofiles.InterviewAnswer{{Question: "Salary?", Answer: "private-answer"}},
		},
	})
	require.NoError(t, err)
	item, err := scratchpad.New(server.db).Create(t.Context(), workspaceaccess.ActorFacts{UserID: "user-1"}, scratchpad.ScratchpadInput{
		WorkspaceID: "ws-1", Text: "Exports now take 3 seconds.", SourceAuthor: "Avery", SourceExcerpt: "We have 40 customers.", VoiceProfileID: voice.ID,
	})
	require.NoError(t, err)

	stale := server.post(t, "/api/v1/scratchpad/suggest", map[string]any{"workspace_id": "ws-1", "item_id": item.ID, "expected_revision": item.Revision + 1, "text": "", "mode": "write"})
	require.Equal(t, http.StatusConflict, stale.Code, stale.Body.String())
	require.Empty(t, builder.suggested)

	response := server.post(t, "/api/v1/scratchpad/suggest", map[string]any{"workspace_id": "ws-1", "item_id": item.ID, "expected_revision": item.Revision, "text": "Faster exports", "mode": "adapt"})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var suggestion SuggestScratchpadDraftOutput
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &suggestion.Body))
	require.Equal(t, "Exports take 3 seconds now.", suggestion.Body.Text)
	require.Equal(t, voice.ID, suggestion.Body.VoiceProfileID)
	require.Equal(t, "Founder", suggestion.Body.VoiceName)
	require.Equal(t, 2, suggestion.Body.ExampleCount)
	require.Len(t, builder.suggested, 1)
	sent := builder.suggested[0]
	require.Equal(t, postgeneration.SuggestAdapt, sent.Mode)
	require.Equal(t, "Exports now take 3 seconds.", sent.Notes)
	require.Equal(t, "Faster exports", sent.Draft)
	require.Equal(t, []postgeneration.SuggestSource{{Primary: true, Excerpt: "We have 40 customers."}}, sent.Sources)
	require.Contains(t, sent.Voice.Guidance, `Prefer "works" instead of "flawless"`)
	require.NotContains(t, sent.Voice.Guidance, "private-answer")
}

func TestAdaptLinkedSource(t *testing.T) {
	t.Parallel()
	builder := &recordingPostBuilder{}
	server := newPostBuilderTestServer(t, builder)
	service := scratchpad.New(server.db)
	actor := workspaceaccess.ActorFacts{UserID: "user-1"}
	ref, err := service.Create(t.Context(), actor, scratchpad.ScratchpadInput{WorkspaceID: "ws-1", SourceExcerpt: "We have 40 customers.", SourceAuthor: "Avery"})
	require.NoError(t, err)
	note, err := service.Create(t.Context(), actor, scratchpad.ScratchpadInput{WorkspaceID: "ws-1", Text: "My real story", ReferenceIDs: []string{ref.ID}})
	require.NoError(t, err)
	response := server.post(t, "/api/v1/scratchpad/suggest", map[string]any{"workspace_id": "ws-1", "item_id": note.ID, "expected_revision": note.Revision, "text": "My real story", "mode": "adapt"})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, []postgeneration.SuggestSource{{Primary: true, Excerpt: "We have 40 customers."}}, builder.suggested[0].Sources)
}

func TestGeneratePostUsesAccountAssignedVoice(t *testing.T) {
	t.Parallel()
	builder := &recordingPostBuilder{}
	server := newPostBuilderTestServer(t, builder)
	voices := voiceprofiles.New(server.db)
	_, err := voices.Create(t.Context(), voiceprofiles.CreateInput{WorkspaceID: "ws-1", CreatedByID: "user-1", Name: "Workspace default"})
	require.NoError(t, err)
	voice, err := voices.Create(t.Context(), voiceprofiles.CreateInput{WorkspaceID: "ws-1", CreatedByID: "user-1", Name: "Founder"})
	require.NoError(t, err)
	_, err = voices.AssignAccount(t.Context(), voiceprofiles.AssignmentInput{WorkspaceID: "ws-1", AccountID: "account-x", VoiceProfileID: voice.ID})
	require.NoError(t, err)

	response := server.request(t, []string{"account-x"})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Len(t, builder.built, 1)
	require.Equal(t, "Founder", builder.built[0].Destinations[0].Voice.Name)
}

func TestAnUntaughtVoiceLearnsFromWhatItsAuthorPublished(t *testing.T) {
	t.Parallel()
	builder := &recordingPostBuilder{}
	server := newPostBuilderTestServer(t, builder)
	voices := voiceprofiles.New(server.db)
	voice, err := voices.Create(t.Context(), voiceprofiles.CreateInput{WorkspaceID: "ws-1", CreatedByID: "user-1", Name: "Workspace default"})
	require.NoError(t, err)
	now := time.Now().UTC()
	published := func(id, workspaceID, status, source, text string, age time.Duration) {
		publication := models.Publication{ID: id, WorkspaceID: workspaceID, CreatedByID: "user-1", Status: status, CreationSource: source, ActualRunAt: now.Add(-age), CreatedAt: now, UpdatedAt: now}
		_, err := server.db.NewInsert().Model(&publication).Exec(t.Context())
		require.NoError(t, err)
		_, err = server.db.NewInsert().Model(&models.PublicationSegment{ID: "segment-" + id, PublicationID: id, Body: text, CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
		require.NoError(t, err)
	}
	mine := "ok so I finally shipped the thing I kept talking about lol"
	published("mine", "ws-1", "published", "web", mine, time.Hour)
	published("again", "ws-1", "published", "web", mine+" (again)", 2*time.Hour)
	published("draft", "ws-1", "draft", "web", "a draft that nobody has ever seen, so it proves nothing yet", 0)
	published("feed", "ws-1", "published", "autopost", "New release available: version 9.29.0 is out now, read more", 0)
	published("theirs", "ws-2", "published", "web", "somebody else wrote this in a workspace that is not mine", 0)

	response := server.request(t, []string{"account-x"})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, []postgeneration.VoiceExample{{Text: mine}}, builder.built[0].Destinations[0].Voice.Examples)

	saved, err := voices.Get(t.Context(), "ws-1", voice.ID)
	require.NoError(t, err)
	require.Empty(t, saved.Definition.Examples, "borrowed examples are never saved as the author's own choice")
	_, err = voices.Update(t.Context(), voice.ID, voiceprofiles.UpdateInput{WorkspaceID: "ws-1", ExpectedRevision: saved.Revision, Name: saved.Name, Definition: voiceprofiles.Definition{Examples: []voiceprofiles.Example{{Text: "The example I picked."}}}})
	require.NoError(t, err)
	response = server.request(t, []string{"account-x"})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, []postgeneration.VoiceExample{{Text: "The example I picked."}}, builder.built[1].Destinations[0].Voice.Examples)
}

func TestGeneratePostRejectsAccountFromAnotherWorkspaceBeforeGeneration(t *testing.T) {
	t.Parallel()
	called := false
	server := newPostBuilderTestServer(t, postBuilderFunc(func(_ context.Context, _ postgeneration.Input) (postgeneration.Result, error) {
		called = true
		return postgeneration.Result{}, nil
	}))

	response := server.request(t, []string{"account-other"})
	require.Equal(t, http.StatusBadRequest, response.Code, response.Body.String())
	require.False(t, called)
}

type postBuilderTestServer struct {
	echo *echo.Echo
	db   *bun.DB
}

func (f postBuilderFunc) Rewrite(context.Context, postgeneration.RewriteInput) (postgeneration.RewriteResult, error) {
	return postgeneration.RewriteResult{}, nil
}

func (f postBuilderFunc) Suggest(context.Context, postgeneration.SuggestInput) (postgeneration.SuggestResult, error) {
	return postgeneration.SuggestResult{}, nil
}

func newPostBuilderTestServer(t *testing.T, builder postgeneration.Builder) *postBuilderTestServer {
	t.Helper()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "ws-1", "", "user-1")
	seedFKWorkspace(t, db, "ws-2", "", "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(t.Context())
	require.NoError(t, err)
	accounts := []models.SocialAccount{
		{ID: "account-x", WorkspaceID: "ws-1", Slug: "x", Platform: "x", AccountID: "remote-x", AccessTokenEnc: []byte("token"), IsActive: true},
		{ID: "account-linkedin", WorkspaceID: "ws-1", Slug: "linkedin", Platform: "linkedin", AccountID: "remote-linkedin", AccessTokenEnc: []byte("token"), IsActive: true},
		{ID: "account-other", WorkspaceID: "ws-2", Slug: "other", Platform: "x", AccountID: "remote-other", AccessTokenEnc: []byte("token"), IsActive: true},
	}
	_, err = db.NewInsert().Model(&accounts).Exec(t.Context())
	require.NoError(t, err)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewPostBuilderHandler(db, testAuthenticator{}, builder).RegisterRoutes(api)
	return &postBuilderTestServer{echo: e, db: db}
}

func (s *postBuilderTestServer) request(t *testing.T, accountIDs []string) *httptest.ResponseRecorder {
	t.Helper()
	return s.post(t, "/api/v1/post-builder/generate", map[string]any{
		"workspace_id": "ws-1", "idea": "Shipped offline drafts", "social_account_ids": accountIDs,
	})
}

func (s *postBuilderTestServer) post(t *testing.T, path string, payload map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	require.NoError(t, json.NewEncoder(&body).Encode(payload))
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, &body)
	request.Header.Set("Authorization", "Bearer web-token")
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	s.echo.ServeHTTP(recorder, request)
	return recorder
}

func TestGeneratePostReportsAllowanceReset(t *testing.T) {
	reset := time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC)
	server := newPostBuilderTestServer(t, postBuilderFunc(func(context.Context, postgeneration.Input) (postgeneration.Result, error) {
		return postgeneration.Result{}, &aiusage.Exhausted{Reset: reset}
	}))
	response := server.request(t, []string{"account-x"})
	require.Equal(t, 402, response.Code, response.Body.String())
	var body map[string]any
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
	require.Equal(t, "ai_allowance_used", body["code"])
	require.Equal(t, "2027-02-01T00:00:00Z", body["reset_at"])
	require.Contains(t, body["detail"], "February 1")
}
