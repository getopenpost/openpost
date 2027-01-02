package publicationbuilder

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

func TestBuildModelReplies(t *testing.T) {
	for _, tc := range []struct {
		name         string
		status       int
		finish, code string
		calls        int32
	}{
		{"wrapped", 0, "", "", 3},
		{"overlong", 0, "", "", 4},
		{"partial", 0, "", "", 5},
		{"long wait", 429, "", "generation_busy", 1},
		{"unstructured", 400, "", "", 4},
		{"busy", 429, "", "", 4},
		{"outage", 503, "", "", 4},
		{"timeout", 408, "", "", 4},
		{"cut off", 0, "length", "answer_cut_off", 2},
		{"empty", 0, "stop", "empty_answer", 2},
		{"refusal", 0, "content_filter", "answer_refused", 1},
		{"missing", 404, "", "model_unavailable", 1},
		{"key", 401, "", "key_refused", 1},
		{"access", 403, "", "model_access_denied", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				call := calls.Add(1)
				if tc.status != 0 && call == 1 {
					if tc.name == "long wait" {
						w.Header().Set("Retry-After", "3600")
					}
					w.WriteHeader(tc.status)
					fmt.Fprint(w, `{"error":{"message":"private detail"}}`)
					return
				}
				var body struct {
					Messages       []struct{ Content any } `json:"messages"`
					ResponseFormat struct {
						Type   string                `json:"type"`
						Schema struct{ Name string } `json:"json_schema"`
					} `json:"response_format"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
					return
				}
				text := ""
				if tc.name == "unstructured" && call == 2 {
					if body.ResponseFormat.Type != "" || len(body.Messages) == 0 || !strings.Contains(fmt.Sprint(body.Messages[0].Content), "JSON Schema") {
						t.Error("expected a schema in the prompt without a response format")
					}
					body.ResponseFormat.Schema.Name = "openpost_publication_direction"
				}
				switch body.ResponseFormat.Schema.Name {
				case "openpost_publication_direction":
					text = `{"canonical_text":"One idea.","factual_kernel":["One idea."],"thesis":"One idea.","outcome":"shares","audience":"founders","angle":"a change","route":"thesis_led","media":{"treatment":"none","role":"none","brief":"Text."},"destinations":[{"account_id":"account-1","include":true,"reason":"A fit."}]}`
					if tc.name == "partial" {
						text = strings.TrimSuffix(text, "]}") + `,{"account_id":"account-2","include":true,"reason":"A fit."}]}`
					}
					if tc.name == "wrapped" {
						text = "Here is the draft:\n\x60\x60\x60json\n" + text + "\n\x60\x60\x60\nDone."
					}
				case "openpost_destination_rendition":
					text = `{"account_id":"account-1","objective":"shares","archetype":"announcement","output_profile":"x.short_text","preview":"One idea.","segments":[{"body":"One idea."}],"media":{"treatment":"none","role":"none","brief":"Text."}}`
					if tc.name == "overlong" && call == 2 {
						text = strings.Replace(text, `"body":"One idea."`, `"body":"`+strings.Repeat("x", 281)+`"`, 1)
					}
				case "openpost_publication_review":
					text = `{"approved":true,"flags":[],"replacements":[]}`
				}
				if tc.finish != "" {
					text = ""
				}
				if tc.finish == "length" {
					text = `{"canonical_text":"private detail`
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"id": fmt.Sprint(call), "choices": []any{map[string]any{"finish_reason": tc.finish, "message": map[string]string{"content": text}}}, "usage": map[string]int{"total_tokens": 8}})
			}))
			defer server.Close()
			model, err := ai.NewOpenRouter(ai.OpenRouterConfig{APIKey: "test", BaseURL: server.URL, HTTPClient: server.Client(), CompatibleEndpoint: true})
			require.NoError(t, err)
			db := newBuilderApplicationTestDB(t)
			ledger := aiusage.NewService(db)
			service, err := New(ledger.Track(model, "post_builder"), Config{Model: "small-model"})
			require.NoError(t, err)
			app, err := NewApplication(db, service, ApplicationConfig{Model: "small-model", AuthorizeStored: func(context.Context, workspaceaccess.StoredAuthority) error { return nil }})
			require.NoError(t, err)
			req := testBuildRequest(time.Now(), "model-replies")
			if tc.name == "partial" {
				other := req.Input.Destinations[0]
				other.AccountID = "account-2"
				req.Input.Destinations = append(req.Input.Destinations, other)
			}
			build, _, err := app.Enqueue(t.Context(), req)
			require.NoError(t, err)
			payload, err := EncodeBuildJobPayload(build.ID)
			require.NoError(t, err)
			runErr := app.HandleJob(t.Context(), jobregistry.TypePublicationBuild, payload)
			got, err := app.Get(t.Context(), "user-1", build.ID)
			require.NoError(t, err)
			require.Equal(t, tc.code, got.ErrorCode)
			if tc.code == "" {
				require.NoError(t, runErr)
				require.Equal(t, BuildStateReady, got.State)
				require.Equal(t, "One idea.", got.Result.CanonicalText)
				if tc.name == "partial" {
					require.Len(t, got.Result.Destinations, 1)
					require.Equal(t, "account-1", got.Result.Destinations[0].AccountID)
					require.Len(t, got.Result.Skipped, 1)
					require.Equal(t, "account-2", got.Result.Skipped[0].AccountID)
				}
			} else {
				require.Error(t, runErr)
				require.Equal(t, BuildStateFailed, got.State)
				require.NotEmpty(t, got.ErrorMessage)
				require.NotContains(t, got.ErrorMessage, "private detail")
				if tc.status == 401 || tc.status == 403 || tc.status == 404 {
					require.Equal(t, ai.Unavailable, got.ErrorMessage)
				}
				require.Equal(t, req.Input.Idea, got.Input.Idea)
			}
			require.Equal(t, tc.calls, calls.Load())
			var record BuildRecord
			require.NoError(t, db.NewSelect().Model(&record).Where("id = ?", build.ID).Scan(t.Context()))
			var usage generationUsage
			require.NoError(t, json.Unmarshal([]byte(record.UsageJSON), &usage))
			require.Len(t, usage.Calls, int(tc.calls))
			receipts, err := ledger.List(t.Context(), req.WorkspaceID, req.CreatedByID)
			require.NoError(t, err)
			require.Len(t, receipts, int(tc.calls))
			want := tc.calls
			if tc.status != 0 {
				want--
			}
			require.EqualValues(t, want*8, usage.TotalTokens)
		})
	}
}

func TestFourPostBuildKeepsValidVersions(t *testing.T) {
	model := &optionModel{write: func(attempt int, request ai.GenerateRequest) optionDraft {
		label, _, _ := strings.Cut(request.UserPrompt, "\n")
		if label != "The result" {
			return optionDraft{Text: label}
		}
		return optionDraft{Text: fmt.Sprintf("Version %d", attempt), Versions: []optionVersion{{Account: "a1", Parts: []string{strings.Repeat("x", 281)}}}}
	}}
	service, err := New(model, Config{Model: "writer"})
	require.NoError(t, err)
	result, err := service.Build(t.Context(), BuildInput{OptionCount: 4, Idea: "One idea.", DestinationPolicy: DestinationPolicyRequireAll, Destinations: []Destination{
		{AccountID: "x-1", Platform: "x", AllowedOutputProfiles: []OutputProfile{xPost}},
		{AccountID: "blue", Platform: "bluesky", AllowedOutputProfiles: []OutputProfile{{Key: "bluesky.post", TextLimit: 300, MaxSegments: 1}}},
	}})
	require.NoError(t, err)
	require.Len(t, result.Options, 4)
	first := result.Options[0]
	require.Len(t, first.Destinations, 1)
	require.Equal(t, "blue", first.Destinations[0].AccountID)
	require.Equal(t, "Version 1", first.Destinations[0].Segments[0].Body)
	require.Len(t, first.Skipped, 1)
	require.Equal(t, "x-1", first.Skipped[0].AccountID)
	require.NotEmpty(t, first.Skipped[0].Reason)
	require.Equal(t, 2, model.tries["The result"])
}
