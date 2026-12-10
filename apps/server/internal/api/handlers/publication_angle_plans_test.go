package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/services/planningruns"
	"github.com/openpost/backend/internal/services/publicationbuilder"
	"github.com/stretchr/testify/require"
)

func TestPublicationAnglePlanAnswersBeforeTheProviderAndCompletesInTheJob(t *testing.T) {
	t.Parallel()
	server := newPublicationBuildTestServer(t)
	var planned []publicationbuilder.AnglePlanRequest
	runs := planningruns.New(server.db)
	runs.Register(planningruns.KindAngles, func(_ context.Context, task planningruns.Task) (planningruns.Outcome, error) {
		var request publicationbuilder.AnglePlanRequest
		require.NoError(t, json.Unmarshal(task.Request, &request))
		planned = append(planned, request)
		return planningruns.Outcome{Result: []publicationbuilder.AngleOption{{ID: "practical", Label: "Practical"}}, Model: "test-model"}, nil
	}, "AI directions could not be created. Try again.")
	server.handler.SetPlanningRuns(runs)

	started := time.Now()
	response := server.request(t, http.MethodPost, "/api/v1/publication-builds/angles", publicationBuildRequest(map[string]any{}), "angle-plan-request", "web-token")
	require.Equal(t, http.StatusAccepted, response.Code, response.Body.String())
	require.Less(t, time.Since(started), 5*time.Second)
	var queued PublicationAnglePlan
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &queued))
	require.Equal(t, "queued", queued.State)
	require.Empty(t, queued.Angles)
	require.Empty(t, planned, "the request must not wait on the provider")

	repeated := server.request(t, http.MethodPost, "/api/v1/publication-builds/angles", publicationBuildRequest(map[string]any{}), "angle-plan-request", "web-token")
	require.Equal(t, http.StatusAccepted, repeated.Code, repeated.Body.String())
	var again PublicationAnglePlan
	require.NoError(t, json.Unmarshal(repeated.Body.Bytes(), &again))
	require.Equal(t, queued.ID, again.ID, "a repeated Idempotency-Key returns the original plan")

	runPendingPlanningJobs(t, server.db, runs)
	require.Len(t, planned, 1)
	require.NotEmpty(t, planned[0].Input.Destinations)

	read := server.request(t, http.MethodGet, "/api/v1/publication-builds/angles/"+queued.ID, nil, "", "web-token")
	require.Equal(t, http.StatusOK, read.Code, read.Body.String())
	var ready PublicationAnglePlan
	require.NoError(t, json.Unmarshal(read.Body.Bytes(), &ready))
	require.Equal(t, "ready", ready.State)
	require.Equal(t, []publicationbuilder.AngleOption{{ID: "practical", Label: "Practical"}}, ready.Angles)

	foreign := server.request(t, http.MethodGet, "/api/v1/publication-builds/angles/"+queued.ID, nil, "", "other-user-token")
	require.Equal(t, http.StatusNotFound, foreign.Code, foreign.Body.String())
}
