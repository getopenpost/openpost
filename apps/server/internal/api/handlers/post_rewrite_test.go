package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/postgeneration"
	"github.com/openpost/backend/internal/services/voiceprofiles"
	"github.com/stretchr/testify/require"
)

type rewriteGenerator func(ai.GenerateRequest) string

func (g rewriteGenerator) Generate(_ context.Context, request ai.GenerateRequest) (ai.GenerateResult, error) {
	return ai.GenerateResult{Text: g(request), Model: request.Model, Usage: ai.Usage{InputTokens: 10, OutputTokens: 5, TotalTokens: 15}}, nil
}

func TestRewritePostTextReturnsVersionsAndRecordsTheCall(t *testing.T) {
	t.Parallel()
	service, err := postgeneration.New(rewriteGenerator(func(ai.GenerateRequest) string {
		return `{"versions":[{"text":"Mugs with @ana, out now","removed_on_request":[]},{"text":"Mugs, out now","removed_on_request":[]}]}`
	}), "cheap-model", nil)
	require.NoError(t, err)
	server := newPostBuilderTestServer(t, service)
	service.SetUsage(aiusage.NewService(server.db))

	response := server.post(t, "/api/v1/post-builder/rewrite", map[string]any{
		"workspace_id": "ws-1", "intent": "punchier", "before": "Hello. ", "selection": "The mugs I made with @ana are out now",
		"mentions": []string{"@ana"}, "limits": []map[string]any{{"platform": "x", "max_characters": 280}},
	})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var result postgeneration.RewriteResult
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &result))
	require.Equal(t, []postgeneration.RewriteVersion{{Text: "Mugs with @ana, out now", Fits: true}}, result.Versions)

	calls, err := aiusage.NewService(server.db).List(t.Context(), "ws-1", "user-1")
	require.NoError(t, err)
	require.Len(t, calls, 1)
	require.Equal(t, "post_rewrite", calls[0].Operation)
	require.Equal(t, "completed", calls[0].State)
	require.EqualValues(t, 15, *calls[0].TotalTokens)
}

func TestRewritePostTextPicksOneVoice(t *testing.T) {
	t.Parallel()
	builder := &recordingPostBuilder{}
	server := newPostBuilderTestServer(t, builder)
	voices := voiceprofiles.New(server.db)
	for _, name := range []string{"Workspace default", "Founder", "Chosen"} {
		profile, err := voices.Create(t.Context(), voiceprofiles.CreateInput{WorkspaceID: "ws-1", CreatedByID: "user-1", Name: name})
		require.NoError(t, err)
		if name == "Founder" {
			_, err = voices.AssignAccount(t.Context(), voiceprofiles.AssignmentInput{WorkspaceID: "ws-1", AccountID: "account-x", VoiceProfileID: profile.ID})
			require.NoError(t, err)
		}
		if name != "Chosen" {
			continue
		}
		for _, test := range []struct {
			want     string
			voice    string
			accounts []string
		}{
			{"Chosen", profile.ID, []string{"account-x"}},
			{"Founder", "", []string{"account-x"}},
			{"Workspace default", "", []string{"account-x", "account-linkedin"}},
			{"Workspace default", "", nil},
		} {
			response := server.post(t, "/api/v1/post-builder/rewrite", map[string]any{
				"workspace_id": "ws-1", "intent": "clearer", "selection": "Exports are quick.", "voice_profile_id": test.voice, "social_account_ids": append([]string{}, test.accounts...),
			})
			require.Equal(t, http.StatusOK, response.Code, response.Body.String())
			require.Equal(t, test.want, builder.rewritten[len(builder.rewritten)-1].Voice.Name)
		}
	}
	require.Len(t, builder.rewritten, 4)
}

func TestRewritePostTextStopsOtherWorkspacesBeforeTheModel(t *testing.T) {
	t.Parallel()
	builder := &recordingPostBuilder{}
	server := newPostBuilderTestServer(t, builder)
	response := server.post(t, "/api/v1/post-builder/rewrite", map[string]any{"workspace_id": "ws-2", "intent": "clearer", "selection": "Exports are quick."})
	require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
	require.Empty(t, builder.rewritten)
}

func TestPostBuilderStatusFollowsConfiguration(t *testing.T) {
	t.Parallel()
	for _, builder := range []postgeneration.Builder{nil, &recordingPostBuilder{}} {
		server := newPostBuilderTestServer(t, builder)
		request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/post-builder/status", nil)
		request.Header.Set("Authorization", "Bearer web-token")
		recorder := httptest.NewRecorder()
		server.echo.ServeHTTP(recorder, request)
		require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
		var status struct {
			Rewrite bool `json:"rewrite"`
		}
		require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), &status))
		require.Equal(t, builder != nil, status.Rewrite)
	}
}
