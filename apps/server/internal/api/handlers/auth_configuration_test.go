package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/stretchr/testify/require"
)

func TestAuthConfigurationOffersWorkAccountsOnlyWithAVerifiedDomain(t *testing.T) {
	t.Parallel()

	db := createHandlerTestDB(t, (*models.IdentityProvider)(nil), (*models.IdentityProviderDomain)(nil))
	authHandler := NewAuthHandler(db, auth.NewService("auth-config-sso-test-secret"), nil, nil, nil, false)
	authHandler.SetIdentityService(identity.NewService(db, nil, identity.Config{}))
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	authHandler.Configuration(api)
	workAccountSignIn := func() bool {
		response := jsonRequest(t, e, http.MethodGet, "/api/v1/auth/config", nil, "")
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var body struct {
			WorkAccountSignIn bool `json:"work_account_sign_in"`
		}
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
		return body.WorkAccountSignIn
	}

	require.False(t, workAccountSignIn(), "no provider")

	now := time.Now().UTC()
	seedFKWorkspace(t, db, "workspace-1", "organization-1", "user-1")
	_, err := db.NewInsert().Model(&models.IdentityProvider{
		ID: "provider-1", OrganizationID: "organization-1", Issuer: "https://id.example.com",
		Name: "Example", ClientID: "client", IsActive: true, CreatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	domain := &models.IdentityProviderDomain{
		ID: "domain-1", ProviderID: "provider-1", OrganizationID: "organization-1",
		Domain: "example.com", VerificationHash: "hash", CreatedByUserID: "user-1", CreatedAt: now,
	}
	_, err = db.NewInsert().Model(domain).Exec(t.Context())
	require.NoError(t, err)
	require.False(t, workAccountSignIn(), "unverified domain")

	_, err = db.NewUpdate().Model(domain).Set("verified_at = ?", now).WherePK().Exec(t.Context())
	require.NoError(t, err)
	require.True(t, workAccountSignIn(), "verified domain")
}
