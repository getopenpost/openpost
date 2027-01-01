package externalwebhooks

import (
	"context"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/stretchr/testify/require"
)

func TestWebhookDeliveryDoesNotFollowRedirects(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newWebhookTestDB(t)
	now := time.Now().UTC()
	for _, row := range []any{
		&models.User{ID: "user-1", Email: "user@example.test", CreatedAt: now},
		&models.Workspace{ID: "ws-1", Name: "One", CreatedAt: now},
		&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&models.ExternalApplication{ID: "app-1", ClientID: "client-1", Name: "App", ClientType: "confidential", AllowedScopes: "events:subscribe", CreatedAt: now, UpdatedAt: now},
		&models.ExternalAppInstallation{ID: "installation-1", ApplicationID: "app-1", SponsorUserID: "user-1", Scopes: "events:subscribe", TokenFamilyID: "family-1", CreatedAt: now, UpdatedAt: now},
		&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "ws-1", CreatedAt: now, UpdatedAt: now},
		&models.Publication{ID: "publication-1", WorkspaceID: "ws-1", CreatedByID: "user-1"},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}

	var forwardedToForeign bool
	service := NewService(db, servicecrypto.NewTokenEncryptor("test-webhook-key"))
	service.validateURL = func(context.Context, *url.URL) error { return nil }
	// Keep the production CheckRedirect configured by NewService and replace only the transport.
	service.httpClient.Transport = roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.URL.Host == "1.1.1.1" {
			forwardedToForeign = true
			return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody, Request: request}, nil
		}
		return &http.Response{
			StatusCode: http.StatusTemporaryRedirect,
			Header:     http.Header{"Location": {"https://1.1.1.1/collect"}},
			Body:       http.NoBody,
			Request:    request,
		}, nil
	})

	_, err := service.Create(ctx, CreateInput{InstallationID: "installation-1", WorkspaceID: "ws-1", URL: "https://8.8.8.8/hook", EventTypes: []string{"published"}})
	require.NoError(t, err)
	require.NoError(t, EnqueueEvent(ctx, db, models.PublicationLifecycleEvent{
		ID: "event-1", WorkspaceID: "ws-1", PublicationID: "publication-1", Type: "published", Status: "succeeded", MetadataJSON: `{}`, CreatedAt: now,
	}))
	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).Scan(ctx))

	err = service.HandleJob(ctx, job.Payload)
	require.Error(t, err, "redirected webhook delivery must fail instead of following 307")
	require.ErrorContains(t, err, "redirects")
	require.ErrorContains(t, err, "use the final address")
	require.False(t, forwardedToForeign, "signed webhook body must never be forwarded across a redirect")
}
