package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestInstagramProfessionalLookupUsesConnectedAccountAndGrant(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "workspace-1", "", "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(t.Context())
	require.NoError(t, err)
	account := models.SocialAccount{
		ID: "ig", WorkspaceID: "workspace-1", Slug: "ig", Platform: "instagram", AccountID: "17841405309211844",
		AccessTokenEnc: []byte("encrypted"), IsActive: true,
		GrantedScopes: "instagram_basic instagram_content_publish pages_show_list",
	}
	_, err = db.NewInsert().Model(&account).Exec(t.Context())
	require.NoError(t, err)
	adapter := &destinationOptionsTestAdapter{}
	token := &destinationOptionsTokenSource{}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	NewDestinationOptionsHandler(db, testAuthenticator{}, platform.NewRegistry(map[string]platform.Adapter{"instagram": adapter}, nil), token).RegisterRoutes(api)
	invoke := func(search string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), "GET", "/api/v1/accounts/ig/publishing-options/instagram_professional_accounts?context=123&search="+search, nil)
		req.Header.Set("Authorization", "Bearer web-token")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec
	}
	out := invoke("bluebottle")
	require.Equal(t, http.StatusForbidden, out.Code, out.Body.String())
	require.Empty(t, token.accountID)
	_, err = db.NewUpdate().Model(&account).Set("granted_scopes = ?", account.GrantedScopes+" instagram_manage_insights").WherePK().Exec(t.Context())
	require.NoError(t, err)
	out = invoke("")
	require.Equal(t, http.StatusOK, out.Code, out.Body.String())
	require.Empty(t, token.accountID)
	out = invoke("bluebottle")
	require.Equal(t, http.StatusOK, out.Code, out.Body.String())
	require.Equal(t, "ig", token.accountID)
	require.Equal(t, "17841405309211844", adapter.searchInput.Context["instagram_user_id"])
	require.Equal(t, "bluebottle", adapter.searchInput.Search)
}

func TestInstagramCollaboratorLookupAvailability(t *testing.T) {
	t.Parallel()
	const scopes = "instagram_basic instagram_manage_insights"
	for _, tc := range []struct {
		name, state, scopes, connection string
		want                            string
	}{
		{"page", `{"facebook_page_id":"456"}`, scopes + " pages_read_engagement", "", "instagram_professional_accounts"},
		{"unified", `{"connection_type":"unified_login"}`, scopes, "", "instagram_professional_accounts"},
		{"missing Page read", `{}`, scopes, "", ""},
		{"missing insights", `{}`, "instagram_basic pages_show_list", "", ""},
		{"Instagram Login", `{"connection_type":"instagram_login"}`, scopes + " pages_read_engagement", "", ""},
		{"managed", `{}`, scopes + " pages_read_engagement", "connection", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			account := models.SocialAccount{Platform: "instagram", AccountID: "123", CapabilityState: tc.state, GrantedScopes: tc.scopes, PublishingConnectionID: tc.connection}
			resolved := capabilities.Resolve("instagram", capabilities.ResolveInput{RequestedOutputProfile: "instagram.feed", Segments: []capabilities.ResolveSegment{{Media: []capabilities.MediaItem{{MimeType: "image/jpeg"}}}}})
			applyAccountDestinationSettings(account, nil, &resolved)
			for _, field := range resolved.Settings {
				if field.Key == "collaborators" {
					require.Equal(t, "user_picker", field.Control)
					require.Equal(t, tc.want, field.OptionsSource)
					return
				}
			}
			t.Fatal("manual collaborator entry missing")
		})
	}
}
