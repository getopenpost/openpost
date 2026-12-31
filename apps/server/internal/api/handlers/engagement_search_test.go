package handlers

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestEngagementSearchMatchesTextAndAuthorForListAndBulkRead(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFeatureUserWorkspace(t, db)
	account := &models.SocialAccount{ID: "x-account", Slug: "x", WorkspaceID: "ws-1", Platform: "x", AccountID: "remote-x", IsActive: true, AccessTokenEnc: []byte("synthetic")}
	_, err := db.NewInsert().Model(account).Exec(t.Context())
	require.NoError(t, err)
	now := time.Now().UTC()
	for index, item := range []models.EngagementItem{
		{ID: "pricing-body", RemoteID: "r1", Kind: "comment", AuthorName: "Ana", AuthorHandle: "@ana", Body: "What is the PRICING for teams?"},
		{ID: "pricing-author", RemoteID: "r2", Kind: "mention", AuthorName: "Pricing Watch", AuthorHandle: "@watch", Body: "Nice launch"},
		{ID: "handle-match", RemoteID: "r3", Kind: "comment", AuthorName: "Bo", AuthorHandle: "@100%_real", Body: "Congrats"},
		{ID: "unrelated", RemoteID: "r4", Kind: "comment", AuthorName: "Cy", AuthorHandle: "@cy", Body: "Ship it"},
	} {
		item.WorkspaceID, item.SocialAccountID, item.Platform = "ws-1", account.ID, "x"
		item.RemoteCreatedAt = now.Add(-time.Duration(index) * time.Minute)
		item.LastSeenAt = now
		_, err := db.NewInsert().Model(&item).Exec(t.Context())
		require.NoError(t, err)
	}
	svc := engagementservice.NewService(db, commentsTokenSource{}, nil)
	svc.SetFeatureGate(alwaysEnabledCommentsGate{})
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewEngagementMessagingHandler(testAuthenticator{}, nil, svc).RegisterRoutes(api)
	srv := &commentsTestServer{echo: e, db: db}

	list := func(search string) []string {
		t.Helper()
		response := srv.request(t, http.MethodGet, "/api/v1/engagement?workspace_id=ws-1&search="+url.QueryEscape(search), nil)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var page EngagementPage
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &page))
		ids := make([]string, 0, len(page.Items))
		for _, item := range page.Items {
			ids = append(ids, item.ID)
		}
		require.Equal(t, len(ids), page.Total, "the total counts the same matches as the page")
		return ids
	}

	require.Equal(t, []string{"pricing-body", "pricing-author"}, list("pricing"), "search ignores case across text and author name")
	require.Equal(t, []string{"handle-match"}, list("100%_"), "LIKE wildcards in the query match literally")
	require.Len(t, list(""), 4)

	for _, row := range []any{
		&models.Workspace{ID: "ws-2", OrganizationID: "org-1", Name: "Other"},
		&models.SocialAccount{ID: "x-account-2", Slug: "x2", WorkspaceID: "ws-2", Platform: "x", AccountID: "remote-x2", IsActive: true, AccessTokenEnc: []byte("synthetic")},
		&models.EngagementItem{ID: "accented", WorkspaceID: "ws-1", SocialAccountID: account.ID, Platform: "x", RemoteID: "r5", Kind: "comment", AuthorName: "José Núñez", AuthorHandle: "@jnunez", Body: "Crème brûlée at the LAUNCH party?", RemoteCreatedAt: now.Add(-5 * time.Minute), LastSeenAt: now},
		&models.EngagementItem{ID: "other-workspace", WorkspaceID: "ws-2", SocialAccountID: "x-account-2", Platform: "x", RemoteID: "r6", Kind: "comment", AuthorName: "Jose Nunez", Body: "creme brulee launch party pricing", RemoteCreatedAt: now, LastSeenAt: now},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	require.Equal(t, []string{"accented"}, list("CREME brul"), "text matches word prefixes without accents or case")
	require.Equal(t, []string{"accented"}, list(`"launch party"`), "text matches phrases")
	require.Empty(t, list(`"party launch"`))
	require.Equal(t, []string{"pricing-body"}, list("pricing -watch"), "exclusions apply to the text")
	require.Equal(t, []string{"accented"}, list("josé núñ"), "author names match substrings without accents")
	require.Equal(t, []string{"pricing-body", "pricing-author"}, list("pricing"), "other workspaces never match")

	read := srv.request(t, http.MethodPost, "/api/v1/engagement/read", map[string]any{"workspace_id": "ws-1", "search": "pricing"})
	require.Equal(t, http.StatusOK, read.Code, read.Body.String())
	var unread []string
	require.NoError(t, db.NewSelect().Model((*models.EngagementItem)(nil)).Column("id").Where("read_at IS NULL").Order("id ASC").Scan(t.Context(), &unread))
	require.Equal(t, []string{"accented", "handle-match", "other-workspace", "unrelated"}, unread, "mark all read only touches the searched items")
}
