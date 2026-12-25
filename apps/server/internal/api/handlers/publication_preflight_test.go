package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/publicationpreflight"
	"github.com/openpost/backend/internal/services/publicationsource"
	renditionservice "github.com/openpost/backend/internal/services/renditions"
	"github.com/openpost/backend/internal/services/voiceprofiles"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type draftEvaluator struct{ calls []ai.EvaluationRequest }

func (e *draftEvaluator) Evaluate(_ context.Context, req ai.EvaluationRequest) (ai.EvaluationResult, error) {
	e.calls = append(e.calls, req)
	answers := map[string]ai.Answer{}
	for key := range req.Questions {
		answers[key] = ai.Answer{Kind: ai.QuestionNoul, Probability: new(0.94)}
	}
	return ai.EvaluationResult{Answers: answers, Model: req.Model}, nil
}

func TestPreflightReadOnly(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	seedPublicationAuthorizationHandlerFixture(t, db)
	_, err := db.NewInsert().Model(&models.Organization{ID: "org", Name: "Studio", CreatedByID: "user-1"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Workspace)(nil)).Set("organization_id = ?", "org").Where("id = ?", "workspace-1").Exec(ctx)
	require.NoError(t, err)
	_, err = voiceprofiles.New(db).Create(ctx, voiceprofiles.CreateInput{WorkspaceID: "workspace-1", CreatedByID: "user-1", Name: "Launches", IsDefault: true, Definition: voiceprofiles.Definition{ForbiddenPhrases: []string{"game changer"}}})
	require.NoError(t, err)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	h := NewPublicationHandler(db, testAuthenticator{}, nil)
	h.RegisterRoutes(api)
	const body = `{"publication_id":"publication-1","expected_revision":1,"disclosure_review":true,"draft":{"workspace_id":"workspace-1","title":"Draft","content_profile":"short_text","source_text":"Source","segments":[{"id":"s","body":"Source"}],"renditions":[{"social_account_id":"account-1","segments":[{"publication_segment_id":"s","body_override":"Game changer TODO"}]}]}}`
	request := func(payload string, status int) publicationpreflight.PreflightResult {
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/publications/preflight", strings.NewReader(payload))
		req.Header.Set("Authorization", "Bearer web-token")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		require.Equal(t, status, rec.Code, rec.Body.String())
		var report publicationpreflight.PreflightResult
		if status == 200 {
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &report))
		}
		return report
	}
	state := func() string {
		var snapshot string
		err := db.NewRaw("SELECT jsonb_build_array((SELECT jsonb_agg(p) FROM publications p),(SELECT jsonb_agg(r) FROM renditions r),(SELECT jsonb_agg(j) FROM jobs j))::text").Scan(ctx, &snapshot)
		require.NoError(t, err)
		return snapshot
	}
	before := state()
	offline := request(body, 200)
	require.False(t, offline.AIEvaluated)
	require.Len(t, offline.Findings, 1)
	require.Equal(t, "rendition-1", offline.Findings[0].RenditionID)
	evaluator := &draftEvaluator{}
	h.SetPreflight(publicationpreflight.New(db, evaluator, "typesafe/jev"))
	request(strings.Replace(body, "revision\":1", "revision\":2", 1), 409)
	request(strings.Replace(body, "account-1", "other", 1), 400)
	report := request(body, 200)
	require.True(t, report.AIEvaluated)
	require.Equal(t, report, request(body, 200))
	require.Len(t, evaluator.calls, 1)
	require.JSONEq(t, `[{"text":"Game changer TODO","avoid":["game changer"]}]`, string(evaluator.calls[0].State))
	require.Len(t, report.Findings, 5)
	require.Equal(t, "voice_avoid_conflict", report.Findings[3].Code)
	require.Equal(t, "disclosure_review_recommended", report.Findings[4].Code)
	require.JSONEq(t, before, state())
}

func TestPreflightResolvedVariant(t *testing.T) {
	sources := []renditionservice.Source{
		{PublicationSegment: models.PublicationSegment{ID: "a", Body: "Original", SettingsJSON: "{}"}, Media: []models.PublicationSegmentMedia{{SegmentID: "a", MediaID: "photo"}}},
		{PublicationSegment: models.PublicationSegment{ID: "b", Body: "Reply", SettingsJSON: "{}"}},
	}
	account := models.SocialAccount{ID: "dest", Platform: "linkedin"}
	segment := RenditionSegmentInput{PublicationSegmentID: "a", SourceOverrides: []publicationsource.RenditionSourceOverride{{PublicationSegmentID: "a", BodyOverride: new("Custom"), MediaInherited: true}}, Settings: map[string]any{"first_comment": "See here"}}
	resolve := func(seg RenditionSegmentInput) publicationpreflight.Variant {
		authoring := renditionservice.Authoring{
			Publication: &models.Publication{ID: "post"}, Sources: sources,
			Accounts: map[string]models.SocialAccount{account.ID: account},
			Resolve: func(account models.SocialAccount, input capabilities.ResolveInput) capabilities.ResolvedCapability {
				resolved := capabilities.Resolve(account.Platform, input)
				resolved.SegmentStrategy = "join"
				return resolved
			},
		}
		written, err := authoring.Variant(RenditionInput{SocialAccountID: account.ID, Segments: []RenditionSegmentInput{seg}})
		require.NoError(t, err)
		v, err := preflightVariant(account, written, sources)
		require.NoError(t, err)
		return v
	}
	v := resolve(segment)
	require.True(t, v.HasMedia)
	require.Equal(t, "See here", v.FirstComment)
	require.Len(t, v.Segments, 1)
	require.Equal(t, "Custom\n\nReply", v.Segments[0].Text)
	segment.SourceOverrides[0].MediaInherited = false
	require.False(t, resolve(segment).HasMedia)
	account.Platform = "x"
	require.Empty(t, resolve(segment).FirstComment)
	segment.SourceOverrides = nil
	segment.MediaInherited = new(false)
	require.False(t, resolve(segment).HasMedia)
	account.Platform = "youtube"
	segment.Description = "Custom video description"
	require.Equal(t, "Custom video description", resolve(segment).Segments[0].Text)
}
