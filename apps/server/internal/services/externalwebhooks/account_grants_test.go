package externalwebhooks

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// seedGrantedApp stores an application that was given one of the two accounts
// of a workspace, with a post to each account and one to both.
func seedGrantedApp(t *testing.T, db *bun.DB) {
	t.Helper()
	now := time.Now().UTC()
	rows := []any{
		&models.User{ID: "user-1", Email: "user@example.test", CreatedAt: now},
		&models.Workspace{ID: "ws-1", Name: "One", CreatedAt: now},
		&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&models.ExternalApplication{ID: "app-1", ClientID: "client-1", Name: "App", ClientType: "confidential", AllowedScopes: "events:subscribe"},
		&models.ExternalAppInstallation{ID: "installation-1", ApplicationID: "app-1", SponsorUserID: "user-1", Scopes: "events:subscribe", TokenFamilyID: "family-1"},
		&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "ws-1"},
		&models.Publication{ID: "undecided", WorkspaceID: "ws-1", CreatedByID: "user-1"},
	}
	for _, account := range []string{"given", "withheld"} {
		rows = append(rows, &models.SocialAccount{ID: account, WorkspaceID: "ws-1", Platform: "x", AccountID: account, Slug: account, AccessTokenEnc: []byte("token"), IsActive: true})
	}
	for post, accounts := range map[string][]string{"given-post": {"given"}, "withheld-post": {"withheld"}, "shared-post": {"given", "withheld"}} {
		rows = append(rows, &models.Publication{ID: post, WorkspaceID: "ws-1", CreatedByID: "user-1"})
		for _, account := range accounts {
			rows = append(rows, &models.Rendition{ID: post + "/" + account, PublicationID: post, SocialAccountID: account, TargetKey: "x:" + account, Platform: "x", Profile: models.ContentProfileShortText, SettingsJSON: "{}"})
		}
	}
	rows = append(rows, &models.ExternalAppAccountGrant{InstallationID: "installation-1", WorkspaceID: "ws-1", SocialAccountID: "given"})
	for _, row := range rows {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err, "%T", row)
	}
}

func TestApplicationReceivesEventsOfItsAccountsOnly(t *testing.T) {
	t.Parallel()
	type about struct{ post, destination string }
	events := map[string]struct {
		about
		recorded bool
	}{
		"given post":               {about{"given-post", ""}, true},
		"given destination":        {about{"given-post", "given-post/given"}, true},
		"post without one":         {about{"undecided", ""}, true},
		"shared post":              {about{"shared-post", ""}, true},
		"its part of a shared":     {about{"shared-post", "shared-post/given"}, true},
		"other part of a shared":   {about{"shared-post", "shared-post/withheld"}, false},
		"withheld post":            {about{"withheld-post", ""}, false},
		"withheld destination":     {about{"withheld-post", "withheld-post/withheld"}, false},
		"destination of another":   {about{"given-post", "withheld-post/withheld"}, false},
		"post that does not exist": {about{"unknown", ""}, false},
	}
	// What may end between recording and delivery, and which events it stops.
	for name, change := range map[string]struct {
		query string
		stops func(about) bool
	}{
		"nothing changes":        {"SELECT 1", func(about) bool { return false }},
		"account grant removed":  {"DELETE FROM external_app_account_grants", func(a about) bool { return a.post != "undecided" }},
		"workspace grant ended":  {"UPDATE external_app_workspace_grants SET revoked_at = now()", func(about) bool { return true }},
		"post deleted":           {"DELETE FROM publications WHERE id = 'given-post'", func(a about) bool { return a.post == "given-post" }},
		"destination taken away": {"DELETE FROM renditions WHERE id = 'shared-post/given'", func(a about) bool { return a.post == "shared-post" }},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			db := newWebhookTestDB(t)
			seedGrantedApp(t, db)
			var sent []string
			service := NewService(db, servicecrypto.NewTokenEncryptor("test-webhook-key"))
			service.validateURL = func(context.Context, *url.URL) error { return nil }
			service.httpClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
				body, err := io.ReadAll(request.Body)
				require.NoError(t, err)
				sent = append(sent, string(body))
				return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody, Request: request}, nil
			})}
			_, err := service.Create(ctx, CreateInput{InstallationID: "installation-1", WorkspaceID: "ws-1", URL: "https://hooks.test", EventTypes: []string{"published"}})
			require.NoError(t, err)

			var recorded, expected []string
			for id, event := range events {
				require.NoError(t, EnqueueEvent(ctx, db, models.PublicationLifecycleEvent{
					ID: id, WorkspaceID: "ws-1", PublicationID: event.post, RenditionID: event.destination, Type: "published", MetadataJSON: `{}`,
				}))
				if event.recorded {
					recorded = append(recorded, id)
					if !change.stops(event.about) {
						expected = append(expected, id)
					}
				}
			}
			var deliveries []models.ExternalWebhookDelivery
			require.NoError(t, db.NewSelect().Model(&deliveries).Scan(ctx))
			stored := make([]string, 0, len(deliveries))
			for _, delivery := range deliveries {
				stored = append(stored, delivery.EventID)
			}
			require.ElementsMatch(t, recorded, stored, "events recorded for the application")

			_, err = db.ExecContext(ctx, change.query)
			require.NoError(t, err)
			var jobs []models.Job
			require.NoError(t, db.NewSelect().Model(&jobs).Scan(ctx))
			require.Len(t, jobs, len(recorded))
			for _, job := range jobs {
				require.NoError(t, service.HandleJob(ctx, job.Payload))
			}
			require.Len(t, sent, len(expected))
			for _, id := range expected {
				require.Contains(t, strings.Join(sent, "\n"), `"id":"`+id+`"`)
			}
			cancelled, err := db.NewSelect().Model((*models.ExternalWebhookDelivery)(nil)).Where("status = ?", StatusCancelled).Count(ctx)
			require.NoError(t, err)
			require.EqualValues(t, len(recorded)-len(expected), cancelled, "a stopped delivery is not tried again")
		})
	}
}
