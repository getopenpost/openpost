package handlers

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/trackedlinks"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

func TestMCPTrackedLinksKeepRetryIdentityAndWorkspacePermissions(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	srv.handler.auth = mcpScopeAuthenticator{
		"read":  {UserID: "user-1", WorkspaceID: "ws-1", Scope: "mcp:read"},
		"admin": {UserID: "user-1", WorkspaceID: "ws-1", Scope: "mcp:full"},
		// user-1 is an editor, not an admin, in ws-2.
		"editor": {UserID: "user-1", WorkspaceID: "ws-2", Scope: "mcp:full"},
	}
	call := func(token, name string, args map[string]any) map[string]any {
		t.Helper()
		return mcpCallOperation(t, srv, token, name, name, args)
	}
	ok := func(token, name string, args map[string]any) map[string]any {
		t.Helper()
		return mcpStructuredContent(t, call(token, name, args))
	}
	failed := func(reason, token, name string, args map[string]any) {
		t.Helper()
		_, message := mcpToolFailure(t, call(token, name, args))
		require.Contains(t, message, reason, name)
	}
	failed("unavailable", "admin", "list_tracked_links", map[string]any{"workspace_id": "ws-1"})
	srv.handler.SetTrackedLinks(trackedlinks.Config{SharedHost: "go.example.net", CNAME: "links.example.net"})

	batch := map[string]any{"workspace_id": "ws-1", "request_id": "launch", "links": []any{
		map[string]any{"destination": "https://example.com/launch?utm_source=x", "title": "Launch", "tags": []any{"spring"}},
		map[string]any{"destination": "https://example.com/pricing"},
	}}
	created := ok("admin", "create_tracked_links", batch)["links"].([]any)
	require.Len(t, created, 2)
	first := created[0].(map[string]any)
	require.Equal(t, "https://example.com/launch?utm_source=x", first["destination"])
	require.Equal(t, created, ok("admin", "create_tracked_links", batch)["links"])
	library := ok("read", "query_operation", map[string]any{"operation": "list_tracked_links", "arguments": map[string]any{"workspace_id": "ws-1"}})
	require.EqualValues(t, 2, library["total"])

	update := map[string]any{"workspace_id": "ws-1", "link_id": first["id"], "revision": 1, "status": "paused", "destination": first["destination"], "title": "Launch day"}
	require.Equal(t, "paused", ok("admin", "update_tracked_link", update)["status"])
	failed("changed", "admin", "update_tracked_link", update)

	qr := call("read", "query_operation", map[string]any{"operation": "get_tracked_link_qr", "arguments": map[string]any{"workspace_id": "ws-1", "link_id": first["id"]}})
	image := qr["result"].(map[string]any)["content"].([]any)[0].(map[string]any)
	require.Equal(t, "image/png", image["mimeType"])
	require.Contains(t, image["data"], "iVBOR")
	report := ok("read", "query_operation", map[string]any{"operation": "get_link_report", "arguments": map[string]any{"workspace_id": "ws-1", "link_id": first["id"], "days": 7}})
	require.Len(t, report["daily"], 7)

	failed("not found", "editor", "get_tracked_link_qr", map[string]any{"workspace_id": "ws-2", "link_id": first["id"]})
	failed("not found", "editor", "get_link_report", map[string]any{"workspace_id": "ws-2", "link_id": first["id"]})
	failed("outside token scope", "editor", "list_tracked_links", map[string]any{"workspace_id": "ws-1"})
	failed("admin", "editor", "manage_link_domain", map[string]any{"workspace_id": "ws-2", "action": "add", "hostname": "go.customer.com"})
	domain := ok("admin", "manage_link_domain", map[string]any{"workspace_id": "ws-1", "action": "add", "hostname": "go.customer.com"})
	require.Equal(t, "pending", domain["status"])
	require.NotEmpty(t, domain["challenge"])
	failed("confirm=true", "admin", "manage_link_domain", map[string]any{"workspace_id": "ws-1", "action": "disable", "hostname": "go.customer.com"})
	disabled := ok("admin", "manage_link_domain", map[string]any{"workspace_id": "ws-1", "action": "disable", "hostname": "go.customer.com", "confirm": true})
	require.Equal(t, "disabled", disabled["status"])
}

func TestWorkflowTrackedLinkReplaysOnceAndLeavesPostsAlone(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	publications := srv.handler.publicationHandler()
	input := workflows.EffectRequest{Kind: workflows.KindCreateLink, Inputs: map[string]any{"destination": "https://example.com/launch", "title": "Launch", "tags": "spring, launch"}, Authority: workspaceaccess.StoredAuthority{UserID: "user-1", WorkspaceID: "ws-1", OrganizationID: "organization-1", AssuredAt: time.Now().UTC()}, RunID: "run", StepID: "link", ExpiresAt: time.Now().Add(time.Hour)}
	_, err := newTestWorkflowActions(publications).Execute(t.Context(), input)
	require.ErrorContains(t, err, "tracked links are unavailable")

	actions := NewWorkflowActionsWithEngagement(publications, nil, nil, nil, trackedlinks.Config{SharedHost: "go.example.net"})
	first, err := actions.Execute(t.Context(), input)
	require.NoError(t, err)
	require.Equal(t, "https://go.example.net/"+first.Output["slug"].(string), first.Output["short_url"])
	replay, err := actions.Execute(t.Context(), input)
	require.NoError(t, err)
	require.Equal(t, first, replay)
	var links []models.TrackedLink
	require.NoError(t, srv.db.NewSelect().Model(&links).Scan(t.Context()))
	require.Len(t, links, 1)
	require.Equal(t, []string{"spring", "launch"}, links[0].Tags)
	posts, err := srv.db.NewSelect().Model((*models.Publication)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, posts)

	input.Kind, input.StepID, input.Inputs = workflows.KindLinkReport, "report", map[string]any{"link_id": first.Output["id"], "days": "7"}
	report, err := actions.Execute(t.Context(), input)
	require.NoError(t, err)
	require.EqualValues(t, 0, report.Output["clicks"])
	require.Len(t, report.Output["daily"], 7)
	input.Authority.WorkspaceID = "ws-2"
	_, err = actions.Execute(t.Context(), input)
	require.Error(t, err, "another Workspace must not read this link")
}
