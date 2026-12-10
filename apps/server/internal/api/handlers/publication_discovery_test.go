package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/planningruns"
	"github.com/openpost/backend/internal/services/publicationdiscovery"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/openpost/backend/internal/services/voiceprofiles"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type publicationDiscoveryStub struct {
	result publicationdiscovery.Result
	err    error
	calls  int
	input  publicationdiscovery.Input
}

func (stub *publicationDiscoveryStub) Discover(
	_ context.Context,
	input publicationdiscovery.Input,
) (publicationdiscovery.Result, error) {
	stub.calls++
	stub.input = input
	return stub.result, stub.err
}

type publicationDiscoveryAuthenticator struct{}

func (publicationDiscoveryAuthenticator) AuthenticateBearer(
	_ context.Context,
	token string,
) (*middleware.Principal, error) {
	switch token {
	case "web-token":
		return &middleware.Principal{UserID: "user-1", Email: "editor@example.com"}, nil
	case "viewer-token":
		return &middleware.Principal{UserID: "user-2", Email: "viewer@example.com"}, nil
	case "other-workspace-token":
		return &middleware.Principal{
			UserID: "user-1", Email: "editor@example.com", WorkspaceID: "ws-2",
			TokenID: "other-workspace-token", ClientID: "test-client",
		}, nil
	default:
		return nil, apitokens.ErrInvalidToken
	}
}

func TestPublicationDiscoveryHandlerKeepsScheduledPostsInRecentContext(t *testing.T) {
	t.Parallel()
	now := time.Now().UTC()
	generated := false
	generator := editorUsageGenerator(func(_ context.Context, request ai.GenerateRequest) (ai.GenerateResult, error) {
		generated = true
		require.Contains(t, request.UserPrompt, "An upcoming launch already planned.")
		return ai.GenerateResult{}, errors.New("test provider reached")
	})
	loader, err := sourcecontext.New(sourcecontext.Config{})
	require.NoError(t, err)
	service, err := publicationdiscovery.New(generator, publicationdiscovery.Config{Model: "test-model", SourceLoader: loader})
	require.NoError(t, err)
	server := newPublicationDiscoveryTestServer(t, service)
	_, err = server.db.NewInsert().Model(&models.Publication{
		ID: "scheduled-post", WorkspaceID: "ws-1", CreatedByID: "user-1",
		SourceText: "An upcoming launch already planned.", Status: "scheduled",
		CreatedAt: now.Add(-time.Hour), UpdatedAt: now, ActualRunAt: now.Add(48 * time.Hour),
	}).Exec(t.Context())
	require.NoError(t, err)

	response := publicationDiscoveryRequest(t, server.echo, "web-token", publicationDiscoveryRequestBody())
	require.Equal(t, http.StatusAccepted, response.Code, response.Body.String())
	runPendingPlanningJobs(t, server.db, server.runs)

	run := publicationDiscoveryRun(t, server.echo, decodeDiscoveryRun(t, response).ID)
	require.True(t, generated, "valid stored planning context must reach the AI provider")
	require.Equal(t, "failed", run.State)
	require.Equal(t, "Publication discovery failed.", run.ErrorMessage)
}

func TestPublicationDiscoveryAnswersBeforeTheProviderAndCompletesInTheJob(t *testing.T) {
	t.Parallel()
	stub := &publicationDiscoveryStub{result: publicationDiscoveryHandlerResult()}
	server := newPublicationDiscoveryTestServer(t, stub)

	started := time.Now()
	response := publicationDiscoveryRequest(t, server.echo, "web-token", publicationDiscoveryRequestBody())
	require.Equal(t, http.StatusAccepted, response.Code, response.Body.String())
	require.Less(t, time.Since(started), 5*time.Second)
	queued := decodeDiscoveryRun(t, response)
	require.Equal(t, "queued", queued.State)
	require.Nil(t, queued.Result)
	require.Zero(t, stub.calls, "the request must not wait on the provider")

	runPendingPlanningJobs(t, server.db, server.runs)
	run := publicationDiscoveryRun(t, server.echo, queued.ID)
	require.Equal(t, "ready", run.State)
	require.NotNil(t, run.Result)
	require.Len(t, run.Result.Opportunities, 1)
	require.Equal(t, 1, stub.calls)
	require.Equal(t, "developer tools", stub.input.Focus)
	require.Equal(t, []string{"linkedin", "x"}, stub.input.Platforms)

	repeated := publicationDiscoveryRun(t, server.echo, queued.ID)
	require.Equal(t, run.Revision, repeated.Revision)
}

func decodeDiscoveryRun(t *testing.T, response *httptest.ResponseRecorder) PublicationDiscoveryRun {
	t.Helper()
	var run PublicationDiscoveryRun
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &run), response.Body.String())
	return run
}

func publicationDiscoveryRun(t *testing.T, e *echo.Echo, id string) PublicationDiscoveryRun {
	t.Helper()
	request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1"+publicationDiscoveryPath+"/"+id, nil)
	request.Header.Set("Authorization", "Bearer web-token")
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	return decodeDiscoveryRun(t, response)
}

// runPendingPlanningJobs runs queued planning jobs the way the worker does.
func runPendingPlanningJobs(t *testing.T, db *bun.DB, runs *planningruns.Service) {
	t.Helper()
	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Where("type = ? AND status = ?", jobregistry.TypePlanningRun, jobregistry.StatusPending).Scan(t.Context()))
	require.NotEmpty(t, jobs)
	for _, job := range jobs {
		require.NoError(t, runs.HandleJob(t.Context(), job.Payload))
	}
}

func TestPublicationDiscoveryHandlerRejectsCredentialCrossingAndViewers(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name  string
		token string
	}{
		{name: "workspace-bound credential", token: "other-workspace-token"},
		{name: "viewer role", token: "viewer-token"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			stub := &publicationDiscoveryStub{result: publicationDiscoveryHandlerResult()}
			server := newPublicationDiscoveryTestServer(t, stub)

			response := publicationDiscoveryRequest(t, server.echo, test.token, publicationDiscoveryRequestBody())

			require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
			require.Zero(t, stub.calls)
		})
	}
}

type publicationDiscoveryTestServer struct {
	echo    *echo.Echo
	db      *bun.DB
	handler *PublicationDiscoveryHandler
	runs    *planningruns.Service
}

func newPublicationDiscoveryTestServer(
	t *testing.T,
	discoverer publicationdiscovery.Discoverer,
) *publicationDiscoveryTestServer {
	t.Helper()
	db := createHandlerTestDB(
		t,
		(*models.WorkspaceMember)(nil),
		(*models.SocialAccount)(nil),
		(*models.Publication)(nil),
	)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	seedFKWorkspace(t, db, "ws-1", "", "user-1", "user-2")
	members := []models.WorkspaceMember{
		{
			WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin,
			Status: models.WorkspaceMemberStatusActive,
		},
		{
			WorkspaceID: "ws-1", UserID: "user-2", Role: models.WorkspaceRoleViewer,
			Status: models.WorkspaceMemberStatusActive,
		},
	}
	_, err := db.NewInsert().Model(&members).Exec(t.Context())
	require.NoError(t, err)
	now := time.Date(2026, 8, 22, 12, 0, 0, 0, time.UTC)
	_, err = voiceprofiles.SeedDefault(t.Context(), db, voiceprofiles.DefaultSeed{
		WorkspaceID: "ws-1", CreatedByID: "user-1", Name: "Rodrigo", Now: now,
	})
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{
		ID: "publication-1", WorkspaceID: "ws-1", CreatedByID: "user-1",
		Title: "Reliable agents", SourceText: "A stored post about reliable agents.",
		SourceContent: "A stored post about reliable agents.", Status: "published",
		CreatedAt: now, UpdatedAt: now.Add(time.Hour), ActualRunAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewPublicationDiscoveryHandler(db, publicationDiscoveryAuthenticator{}, discoverer)
	runs := planningruns.New(db)
	runs.Register(planningruns.KindDiscovery, publicationdiscovery.RunExecutor(discoverer), "Publication discovery failed.")
	handler.SetPlanningRuns(runs)
	handler.RegisterRoutes(api)
	return &publicationDiscoveryTestServer{echo: e, db: db, handler: handler, runs: runs}
}

func publicationDiscoveryRequest(
	t *testing.T,
	e *echo.Echo,
	token string,
	body map[string]any,
) *httptest.ResponseRecorder {
	t.Helper()
	var payload bytes.Buffer
	require.NoError(t, json.NewEncoder(&payload).Encode(body))
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1"+publicationDiscoveryPath, &payload)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+token)
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	return response
}

func publicationDiscoveryRequestBody() map[string]any {
	return map[string]any{
		"workspace_id": "ws-1",
		"focus":        "developer tools",
		"audience":     "technical founders",
		"platforms":    []string{"linkedin", "x"},
		"recent_publications": []map[string]any{{
			"published_at": "2026-08-20T10:00:00Z",
			"summary":      "A prior post about agent pricing.",
			"platforms":    []string{"x"},
			"topics":       []string{"AI agents"},
		}},
		"limit": 4,
	}
}

func publicationDiscoveryHandlerResult() publicationdiscovery.Result {
	return publicationdiscovery.Result{
		GeneratedAt: time.Date(2026, 8, 23, 14, 0, 0, 0, time.UTC),
		Model:       "test-model",
		Opportunities: []publicationdiscovery.Opportunity{{
			ID: "opportunity-1", Title: "A current technical change", WhyItFits: "It matches the voice.",
			WhyNow: "An official source was published today.", SignalDate: "2026-08-23",
			Hook: "One technical change worth a closer look.",
			Angles: []publicationdiscovery.Angle{
				{ID: "angle-1", Label: "Practical", Thesis: "Explain the tradeoff.", Approach: "Use evidence."},
				{ID: "angle-2", Label: "Contrarian", Thesis: "Question the default.", Approach: "Compare constraints."},
				{ID: "angle-3", Label: "Technical", Thesis: "Show the mechanism.", Approach: "Use the source."},
			},
			Sources: []publicationdiscovery.SourceCitation{{
				Title: "Official update", URL: "https://example.com/update", Publisher: "Example",
				PublishedAt: "2026-08-23", Supports: "The current change.", Primary: true,
			}},
			PlatformTreatments: []publicationdiscovery.PlatformTreatment{
				{Platform: "linkedin", Objective: "authority", Format: "analysis", Rationale: "Add context.", Media: "Source excerpt."},
				{Platform: "x", Objective: "conversation", Format: "short take", Rationale: "Use one tradeoff.", Media: "None."},
			},
		}},
	}
}
