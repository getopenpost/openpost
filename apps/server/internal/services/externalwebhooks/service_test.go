package externalwebhooks

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestPublicationEventQueuesAndDeliversSignedWebhook(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := newWebhookTestDB(t)
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.test", CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", Name: "One", CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ExternalApplication{ID: "app-1", ClientID: "client-1", Name: "App", ClientType: "confidential", AllowedScopes: "events:subscribe", CreatedAt: now, UpdatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ExternalAppInstallation{ID: "installation-1", ApplicationID: "app-1", SponsorUserID: "user-1", Scopes: "events:subscribe", TokenFamilyID: "family-1", CreatedAt: now, UpdatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "ws-1", CreatedAt: now, UpdatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{ID: "publication-1", WorkspaceID: "ws-1", CreatedByID: "user-1"}).Exec(ctx)
	require.NoError(t, err)

	var received struct{ signature, timestamp, delivery, event, body string }
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, readErr := io.ReadAll(r.Body)
		require.NoError(t, readErr)
		received.signature = r.Header.Get("X-OpenPost-Signature")
		received.timestamp = r.Header.Get("X-OpenPost-Timestamp")
		received.delivery = r.Header.Get("X-OpenPost-Delivery")
		received.event = r.Header.Get("X-OpenPost-Event")
		received.body = string(body)
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(server.Close)

	service := NewService(db, servicecrypto.NewTokenEncryptor("test-webhook-key"))
	service.httpClient = server.Client()
	service.validateURL = func(context.Context, *url.URL) error { return nil }
	created, err := service.Create(ctx, CreateInput{InstallationID: "installation-1", WorkspaceID: "ws-1", URL: server.URL, EventTypes: []string{"published"}})
	require.NoError(t, err)
	require.NotEmpty(t, created.Secret)

	event := models.PublicationLifecycleEvent{ID: "event-1", WorkspaceID: "ws-1", PublicationID: "publication-1", Type: "published", Status: "succeeded", MetadataJSON: `{}`, CreatedAt: now}
	require.NoError(t, EnqueueEvent(ctx, db, event))
	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).Scan(ctx))
	require.NoError(t, service.HandleJob(ctx, job.Payload))
	require.Equal(t, "published", received.event)
	require.Contains(t, received.body, `"id":"event-1"`)
	require.Equal(t, "v1="+Signature(created.Secret, received.timestamp, received.body), received.signature)
	require.NotEmpty(t, received.delivery)

	var delivery models.ExternalWebhookDelivery
	require.NoError(t, db.NewSelect().Model(&delivery).Scan(ctx))
	require.Equal(t, StatusDelivered, delivery.Status)
	require.Equal(t, 1, delivery.AttemptCount)
	require.Equal(t, http.StatusNoContent, delivery.ResponseStatus)

	deliveries, err := service.ListDeliveries(ctx, "installation-1", 10)
	require.NoError(t, err)
	require.Len(t, deliveries, 1)
	require.Equal(t, delivery.ID, deliveries[0].ID)
}

func TestWebhookDeliveryStopsWhenSponsorLosesWorkspaceAdmin(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := newWebhookTestDB(t)
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.test", CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", Name: "One", CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ExternalApplication{ID: "app-1", ClientID: "client-1", Name: "App", ClientType: "confidential", AllowedScopes: "events:subscribe", CreatedAt: now, UpdatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ExternalAppInstallation{ID: "installation-1", ApplicationID: "app-1", SponsorUserID: "user-1", Scopes: "events:subscribe", TokenFamilyID: "family-1", CreatedAt: now, UpdatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "ws-1", CreatedAt: now, UpdatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{ID: "publication-1", WorkspaceID: "ws-1", CreatedByID: "user-1"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ExternalWebhookSubscription{ID: "subscription-1", InstallationID: "installation-1", WorkspaceID: "ws-1", URL: "https://example.test/hook", SecretEncrypted: []byte("ciphertext"), EventTypes: "published", CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)

	event := models.PublicationLifecycleEvent{ID: "event-1", WorkspaceID: "ws-1", PublicationID: "publication-1", Type: "published", MetadataJSON: `{}`, CreatedAt: now}
	require.NoError(t, EnqueueEvent(ctx, db, event))
	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).Scan(ctx))
	_, err = db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", models.WorkspaceRoleViewer).Where("workspace_id = ?", "ws-1").Exec(ctx)
	require.NoError(t, err)

	called := false
	service := NewService(db, servicecrypto.NewTokenEncryptor("test-webhook-key"))
	service.httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		called = true
		return nil, errors.New("unexpected delivery")
	})}
	require.NoError(t, service.HandleJob(ctx, job.Payload))
	require.False(t, called)
	var cancelled models.ExternalWebhookDelivery
	require.NoError(t, db.NewSelect().Model(&cancelled).Scan(ctx))
	require.Equal(t, StatusCancelled, cancelled.Status)
	require.Equal(t, "authorization revoked", cancelled.LastError)
	subscriptions, err := service.List(ctx, "installation-1")
	require.NoError(t, err)
	require.Empty(t, subscriptions)
	deliveries, err := service.ListDeliveries(ctx, "installation-1", 10)
	require.NoError(t, err)
	require.Empty(t, deliveries)
	require.NoError(t, EnqueueEvent(ctx, db, models.PublicationLifecycleEvent{ID: "event-2", WorkspaceID: "ws-1", PublicationID: "publication-1", Type: "published", MetadataJSON: `{}`, CreatedAt: now}))
	count, err := db.NewSelect().Model((*models.ExternalWebhookDelivery)(nil)).Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
}

func TestRevokedWebhookKeepsNoSecretAndSendsNothing(t *testing.T) {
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
	signatures := map[string]string{}
	service := NewService(db, servicecrypto.NewTokenEncryptor("test-webhook-key"))
	service.validateURL = func(context.Context, *url.URL) error { return nil }
	service.httpClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		body, err := io.ReadAll(request.Body)
		require.NoError(t, err)
		signatures[request.URL.Host] = request.Header.Get("X-OpenPost-Timestamp") + "|" + string(body) + "|" + request.Header.Get("X-OpenPost-Signature")
		return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody, Request: request}, nil
	})}
	// Two revoked rows prove the emptied columns may repeat.
	create := func(host string) *CreateResult {
		created, err := service.Create(ctx, CreateInput{InstallationID: "installation-1", WorkspaceID: "ws-1", URL: "https://" + host, EventTypes: []string{"published"}})
		require.NoError(t, err)
		return created
	}
	first, second, kept := create("first.test"), create("second.test"), create("kept.test")
	require.NoError(t, EnqueueEvent(ctx, db, models.PublicationLifecycleEvent{ID: "event-1", WorkspaceID: "ws-1", PublicationID: "publication-1", Type: "published", MetadataJSON: `{}`, CreatedAt: now}))
	require.NoError(t, service.Revoke(ctx, "installation-1", first.Subscription.ID))
	require.NoError(t, service.Revoke(ctx, "installation-1", second.Subscription.ID))

	for _, id := range []string{first.Subscription.ID, second.Subscription.ID} {
		var row models.ExternalWebhookSubscription
		require.NoError(t, db.NewSelect().Model(&row).Where("id = ?", id).Scan(ctx))
		require.False(t, row.RevokedAt.IsZero())
		require.Empty(t, row.SecretEncrypted)
		require.Empty(t, row.SecretHash)
	}
	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Scan(ctx))
	require.Len(t, jobs, 3)
	for _, job := range jobs {
		require.NoError(t, service.HandleJob(ctx, job.Payload))
	}
	require.Len(t, signatures, 1, "only the live webhook receives the event")
	sent := strings.Split(signatures["kept.test"], "|")
	require.Len(t, sent, 3)
	require.Equal(t, "v1="+Signature(kept.Secret, sent[0], sent[1]), sent[2])
	cancelled, err := db.NewSelect().Model((*models.ExternalWebhookDelivery)(nil)).Where("status = ?", StatusCancelled).Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 2, cancelled)
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) { return fn(request) }

func newWebhookTestDB(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	return db
}
