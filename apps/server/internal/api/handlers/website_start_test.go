package handlers

import (
	"bufio"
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
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/openpost/backend/internal/services/websitestart"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type websiteReaderFunc func(context.Context, websitestart.Input, func(websitestart.Event)) error

func (function websiteReaderFunc) Read(ctx context.Context, input websitestart.Input, emit func(websitestart.Event)) error {
	return function(ctx, input, emit)
}

func websiteStartServer(t *testing.T, reader WebsiteReader) *echo.Echo {
	t.Helper()
	db := testdb.New(t)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	seedFKWorkspace(t, db, "ws-1", "", "user-1", "user-2")
	_, err := db.NewInsert().Model(&[]models.WorkspaceMember{
		{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "ws-1", UserID: "user-2", Role: models.WorkspaceRoleViewer, Status: models.WorkspaceMemberStatusActive},
	}).Exec(t.Context())
	require.NoError(t, err)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewWebsiteStartHandler(db, publicationDiscoveryAuthenticator{}, reader, ratelimit.New()).RegisterRoutes(api)
	return e
}

func readWebsite(t *testing.T, e *echo.Echo, token, address string) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(map[string]string{"workspace_id": "ws-1", "url": address})
	require.NoError(t, err)
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/website-start/read", bytes.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+token)
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	return response
}

func websiteEvents(t *testing.T, response *httptest.ResponseRecorder) []websitestart.Event {
	t.Helper()
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, "application/x-ndjson", response.Header().Get("Content-Type"))
	var events []websitestart.Event
	lines := bufio.NewScanner(response.Body)
	for lines.Scan() {
		var event websitestart.Event
		require.NoError(t, json.Unmarshal(lines.Bytes(), &event))
		events = append(events, event)
	}
	return events
}

func TestReadWebsiteStreamsFindingsToEditorsOnly(t *testing.T) {
	t.Parallel()
	reads := 0
	e := websiteStartServer(t, websiteReaderFunc(func(_ context.Context, input websitestart.Input, emit func(websitestart.Event)) error {
		reads++
		require.Equal(t, websitestart.Input{WorkspaceID: "ws-1", UserID: "user-1", URL: "harbourlog.example"}, input)
		emit(websitestart.Event{Type: websitestart.EventPage, Page: &websitestart.WebsitePage{Name: "Harbourlog"}})
		emit(websitestart.Event{Type: websitestart.EventLogo})
		return nil
	}))
	require.Equal(t, http.StatusForbidden, readWebsite(t, e, "viewer-token", "harbourlog.example").Code)
	require.Equal(t, http.StatusForbidden, readWebsite(t, e, "other-workspace-token", "harbourlog.example").Code)
	require.Zero(t, reads)

	events := websiteEvents(t, readWebsite(t, e, "web-token", "harbourlog.example"))
	require.Len(t, events, 4)
	require.Equal(t, websitestart.EventStarted, events[0].Type)
	require.Equal(t, "Harbourlog", events[1].Page.Name)
	require.Nil(t, events[2].Logo)
	require.Equal(t, websitestart.EventDone, events[3].Type)

	for range websiteReadsPerMinute - 1 {
		require.Equal(t, http.StatusOK, readWebsite(t, e, "web-token", "harbourlog.example").Code)
	}
	require.Equal(t, http.StatusTooManyRequests, readWebsite(t, e, "web-token", "harbourlog.example").Code)
}

func TestReadWebsiteRefusesPrivateAddressesThroughTheRealLoader(t *testing.T) {
	t.Parallel()
	loader, err := sourcecontext.New(sourcecontext.Config{Timeout: 2 * time.Second})
	require.NoError(t, err)
	e := websiteStartServer(t, websitestart.New(nil, loader, nil, ""))
	events := websiteEvents(t, readWebsite(t, e, "web-token", "http://169.254.169.254/latest/meta-data"))
	require.Len(t, events, 2)
	require.Equal(t, websitestart.EventError, events[1].Type)
	require.Equal(t, websitestart.FailureNotPublic, events[1].Code)
}
