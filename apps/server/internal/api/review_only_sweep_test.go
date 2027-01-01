package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	"github.com/openpost/backend/internal/services/apitokens"
	cliauth "github.com/openpost/backend/internal/services/cli_auth"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/externalapps"
	growthservice "github.com/openpost/backend/internal/services/growth"
	"github.com/openpost/backend/internal/services/mcpoauth"
	messagingservice "github.com/openpost/backend/internal/services/messaging"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/reviewlinks"
	"github.com/openpost/backend/internal/services/scratchpad"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// reviewOnlySweepAuthenticator signs every request in as the confined client
// through a browser session, the widest credential a person can hold.
type reviewOnlySweepAuthenticator struct{}

func (reviewOnlySweepAuthenticator) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	if token != "client-session" {
		return nil, apitokens.ErrInvalidToken
	}
	return &middleware.Principal{UserID: "client-1", Email: "client-1@example.test", SessionID: "session-1"}, nil
}

// sweepValue picks a real fixture id for a parameter or body field by its
// name, so a read or write that forgets the review-only rule reaches the
// record instead of hiding behind a 404 for an id that does not exist.
func sweepValue(name string) (string, bool) {
	name = strings.ToLower(name)
	switch {
	case strings.Contains(name, "workspace"):
		return "ws-1", true
	case strings.Contains(name, "organization"):
		return "organization-1", true
	case strings.Contains(name, "reviewer"), strings.Contains(name, "user"), strings.Contains(name, "member"):
		return "user-1", true
	case strings.Contains(name, "account"):
		return "account-1", true
	case strings.Contains(name, "media"):
		return "media-1", true
	case strings.Contains(name, "publication"), strings.Contains(name, "post"):
		return "draft-1", true
	default:
		return "", false
	}
}

// sweepReviewLinkID names a link another person made.
const sweepReviewLinkID = "0f0c6a52-3a5c-4a70-9d5e-6f7f6f1f8a11"

func sweepPathValue(path, name string) string {
	if value, ok := sweepValue(name); ok {
		return value
	}
	switch {
	case strings.HasPrefix(path, "/workspaces/"):
		return "ws-1"
	case strings.HasPrefix(path, "/organizations/"):
		return "organization-1"
	case strings.HasPrefix(path, "/accounts/"):
		return "account-1"
	case strings.HasPrefix(path, "/media/"):
		return "media-1"
	case strings.HasPrefix(path, "/review-links/"):
		return sweepReviewLinkID
	default:
		return "draft-1"
	}
}

type sweepSchemas map[string]any

func (schemas sweepSchemas) resolve(schema map[string]any) map[string]any {
	for range 8 {
		reference, ok := schema["$ref"].(string)
		if !ok {
			return schema
		}
		schema, _ = schemas[strings.TrimPrefix(reference, "#/components/schemas/")].(map[string]any)
	}
	return schema
}

func sweepType(schema map[string]any) string {
	switch kind := schema["type"].(type) {
	case string:
		return kind
	case []any:
		for _, candidate := range kind {
			if text, ok := candidate.(string); ok && text != "null" {
				return text
			}
		}
	}
	return ""
}

// example builds the smallest body the schema accepts, so the request gets
// past validation and reaches the handler's authorization.
func (schemas sweepSchemas) example(name string, schema map[string]any, depth int) any {
	schema = schemas.resolve(schema)
	if schema == nil || depth > 6 {
		return nil
	}
	if enum, ok := schema["enum"].([]any); ok && len(enum) > 0 {
		return enum[0]
	}
	switch sweepType(schema) {
	case "object":
		object := map[string]any{}
		properties, _ := schema["properties"].(map[string]any)
		required := map[string]bool{}
		for _, key := range anySlice(schema["required"]) {
			required[fmt.Sprint(key)] = true
		}
		for key, property := range properties {
			_, known := sweepValue(key)
			if !required[key] && !known {
				continue
			}
			if child, ok := property.(map[string]any); ok {
				object[key] = schemas.example(key, child, depth+1)
			}
		}
		return object
	case "array":
		items, _ := schema["items"].(map[string]any)
		return []any{schemas.example(name, items, depth+1)}
	case "integer", "number":
		if minimum, ok := schema["minimum"].(float64); ok && minimum > 1 {
			return minimum
		}
		return 1
	case "boolean":
		return true
	case "string":
		if value, ok := sweepValue(name); ok {
			return value
		}
		switch schema["format"] {
		case "date-time":
			return "2031-01-01T10:00:00Z"
		case "date":
			return "2031-01-01"
		case "uri":
			return "https://example.com/"
		case "email":
			return "someone@example.test"
		case "uuid":
			return "5cd9b01c-8e95-41d9-b633-6aef9ab3e956"
		}
		length := 1
		if minimum, ok := schema["minLength"].(float64); ok && minimum > 1 {
			length = int(minimum)
		}
		return strings.Repeat("x", length)
	default:
		return map[string]any{}
	}
}

func anySlice(value any) []any {
	slice, _ := value.([]any)
	return slice
}

type sweepResult struct {
	status int // 0 when the handler panicked on a dependency this test does not wire
	line   string
}

func runReviewOnlySweep(t *testing.T) map[string]sweepResult {
	t.Helper()
	t.Setenv("OPENPOST_CLIENT_REVIEWS_ENABLED", "true")
	db := testdb.New(t)
	ctx := t.Context()
	insert := func(model any) {
		t.Helper()
		_, err := db.NewInsert().Model(model).Exec(ctx)
		require.NoError(t, err)
	}
	insert(&[]models.User{{ID: "user-1", Email: "admin@example.test"}, {ID: "client-1", Email: "client-1@example.test"}})
	insert(&models.Organization{ID: "organization-1", Name: "Agency", CreatedByID: "user-1"})
	insert(&models.Workspace{ID: "ws-1", OrganizationID: "organization-1", Name: "Confined", ApproverReviewOnly: true})
	insert(&[]models.WorkspaceMember{
		{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "ws-1", UserID: "client-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive},
	})
	insert(&models.SocialAccount{ID: "account-1", WorkspaceID: "ws-1", Platform: "x", AccountID: "x-1", AccountUsername: "agency", Slug: "x-agency", AccessTokenEnc: []byte("token"), IsActive: true})
	insert(&models.Publication{ID: "draft-1", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Secret", SourceText: "Secret draft", SourceContent: "Secret draft", Status: models.PublicationStatusDraft})
	insert(&models.MediaAttachment{ID: "media-1", WorkspaceID: "ws-1", FilePath: "media-1.png", MimeType: "image/png", FileHash: "media-1"})
	insert(&models.PublicationAsset{PublicationID: "draft-1", MediaID: "media-1"})

	// Give the client a real target and a pending sign-in from its own session.
	// Missing revisions, invalid dates and expired state fail before authorization.
	note, err := scratchpad.New(db).Create(ctx, workspaceaccess.ActorFacts{UserID: "user-1"}, scratchpad.ScratchpadInput{
		WorkspaceID: "ws-1", Text: "Private launch notes",
	})
	require.NoError(t, err)
	const state = "239b9359-97be-49f4-a64a-6c8c7707b302"
	insert(&models.AuthChallenge{
		ID:   fmt.Sprintf("%x", sha256.Sum256([]byte("session-1\x00"+state))),
		Type: "zernio_connect", UserID: "client-1", CreatedAt: time.Now(), ExpiresAt: time.Now().Add(time.Hour),
		Payload: `{"Workspace":"ws-1","Network":"linkedin","RemoteID":"pending-1"}`,
	})
	issued := time.Now().UTC().Truncate(time.Microsecond)
	insert(&reviewlinks.Link{ID: sweepReviewLinkID, WorkspaceID: "ws-1", IssuerID: "user-1", MembershipAt: issued, TokenHash: strings.Repeat("b", 64), CreatedAt: issued, ExpiresAt: issued.Add(time.Hour)})
	unknownToken := strings.Repeat("a", 64)
	weekCard := map[string]any{
		"workspace_id": note.WorkspaceID, "shape": "square", "appearance": "light",
		"labels": map[string]any{
			"period": "last week", "seen": "views", "sent": "posts sent", "followers": "followers", "streak": "weeks in a row",
			"answered": "replies", "versus": "on the week before", "days": []string{"M", "T", "W", "T", "F", "S", "S"},
		},
	}
	bodies := map[string]any{
		"preview-week-card":      weekCard,
		"export-week-card":       weekCard,
		"open-review-link":       map[string]any{"token": unknownToken},
		"decide-review-link":     map[string]any{"token": unknownToken, "name": "Client", "decision": "approved", "items": []map[string]any{{"review_id": "review-1", "epoch": 1}}},
		"revoke-connection-link": map[string]string{"workspace_id": "ws-1", "id": "5cd9b01c-8e95-41d9-b633-6aef9ab3e956"},
		"complete-zernio":        map[string]string{"state": state},
		"update-scratchpad-item": scratchpad.ScratchpadInput{WorkspaceID: note.WorkspaceID, Text: "Client edit", ExpectedRevision: note.Revision},
		"plan-scratchpad": map[string]any{"workspace_id": note.WorkspaceID, "items": []scratchpad.ScratchpadPlanChange{
			{ID: note.ID, ExpectedRevision: note.Revision, PlannedDate: "2031-01-01"},
		}},
	}

	tokens := apitokens.NewService(db)
	notificationService := notifications.NewService(db)
	server := echo.New()
	middleware.UseTrustedProxies(server, nil)
	humaAPI := humaecho.NewV4WithGroup(server, server.Group("/api/v1"), OpenAPIConfig("1.0.0"))
	RegisterHumaRoutes(humaAPI, RouteDeps{
		DB:                    db,
		Authenticator:         reviewOnlySweepAuthenticator{},
		PublicProfilesEnabled: true,
		APITokenService:       tokens,
		SessionService:        sessions.NewService(db),
		CLIAuthService:        cliauth.NewService(db, tokens),
		MCPOAuthService:       mcpoauth.NewService(db, tokens),
		ExternalApps:          externalapps.NewService(db, tokens, "https://app.example.test"),
		NotificationService:   notificationService,
		AnalyticsService:      analyticsservice.NewService(db, nil),
		MessagingService:      messagingservice.NewService(db, nil, notificationService),
		EngagementService:     engagementservice.NewService(db, nil, notificationService),
		GrowthService:         growthservice.NewService(db, nil, nil),
	})

	raw, err := json.Marshal(humaAPI.OpenAPI())
	require.NoError(t, err)
	var document struct {
		Paths      map[string]map[string]map[string]any `json:"paths"`
		Components struct {
			Schemas sweepSchemas `json:"schemas"`
		} `json:"components"`
	}
	require.NoError(t, json.Unmarshal(raw, &document))
	schemas := document.Components.Schemas

	// Some operations change the caller's own account, so run in a fixed order.
	type registered struct {
		path, method string
		operation    map[string]any
	}
	operations := map[string]registered{}
	for path, methods := range document.Paths {
		for method, operation := range methods {
			if operationID, _ := operation["operationId"].(string); operationID != "" {
				operations[operationID] = registered{path: path, method: method, operation: operation}
			}
		}
	}
	operationIDs := make([]string, 0, len(operations))
	for operationID := range operations {
		operationIDs = append(operationIDs, operationID)
	}
	sort.Strings(operationIDs)

	results := map[string]sweepResult{}
	for _, operationID := range operationIDs {
		{
			path, method, operation := operations[operationID].path, operations[operationID].method, operations[operationID].operation
			url := path
			if strings.HasPrefix(path, "/scratchpad/{id}") {
				url = strings.ReplaceAll(path, "{id}", note.ID)
			}
			query := []string{}
			for _, raw := range anySlice(operation["parameters"]) {
				parameter, _ := raw.(map[string]any)
				name := fmt.Sprint(parameter["name"])
				schema, _ := parameter["schema"].(map[string]any)
				required, _ := parameter["required"].(bool)
				switch parameter["in"] {
				case "path":
					value := sweepPathValue(path, name)
					if kind := sweepType(schemas.resolve(schema)); kind == "integer" || kind == "number" {
						value = fmt.Sprint(schemas.example(name, schema, 0))
					}
					url = strings.ReplaceAll(url, "{"+name+"}", value)
				case "query":
					value, known := sweepValue(name)
					switch {
					case known:
					case name == "confirm":
						value = "true"
					case name == "expected_revision":
						value = "1"
					case name == "q" || name == "query":
						value = "Secret"
					case required:
						value = fmt.Sprint(schemas.example(name, schema, 0))
					default:
						continue
					}
					query = append(query, name+"="+value)
				}
			}
			if len(query) > 0 {
				url += "?" + strings.Join(query, "&")
			}
			body := bytes.NewBuffer(nil)
			if requestBody, ok := operation["requestBody"].(map[string]any); ok {
				content, _ := requestBody["content"].(map[string]any)
				if media, ok := content["application/json"].(map[string]any); ok {
					schema, _ := media["schema"].(map[string]any)
					payload, fixture := bodies[operationID]
					if !fixture {
						payload = schemas.example("", schema, 0)
					}
					require.NoError(t, json.NewEncoder(body).Encode(payload))
				}
			}
			request := httptest.NewRequestWithContext(ctx, strings.ToUpper(method), "/api/v1"+url, body)
			request.Header.Set("Authorization", "Bearer client-session")
			request.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			status := func() (status int) {
				defer func() {
					if recover() != nil {
						status = 0
					}
				}()
				server.ServeHTTP(response, request)
				return response.Code
			}()
			line := fmt.Sprintf("%d %s %s", status, strings.ToUpper(method), url)
			if os.Getenv("OPENPOST_SWEEP_BODIES") != "" && status != http.StatusForbidden && status != http.StatusNotFound {
				line += " " + strings.ReplaceAll(response.Body.String(), "\n", " ")
				if len(line) > 420 {
					line = line[:420]
				}
			}
			results[operationID] = sweepResult{status: status, line: line}
		}
	}
	return results
}

// TestReviewOnlyClientIsRefusedEveryUnlistedOperation calls every registered
// operation as a confined client, naming a private draft, its media file, the
// workspace's account and its admin. Each operation must refuse (403 or 404)
// unless it is listed in reviewOnlySweepReachable with the decision taken
// for it, or in reviewOnlySweepNotExercised because this test cannot get a
// request past validation or an unwired dependency. A new route fails here
// until someone decides what a confined client gets from it.
func TestReviewOnlyClientIsRefusedEveryUnlistedOperation(t *testing.T) {
	results := runReviewOnlySweep(t)
	ids := make([]string, 0, len(results))
	for id := range results {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	notExercised := map[string]bool{}
	for _, id := range strings.Fields(reviewOnlySweepNotExercised) {
		notExercised[id] = true
	}
	for _, id := range ids {
		result := results[id]
		refused := result.status == http.StatusForbidden || result.status == http.StatusNotFound
		_, reachable := reviewOnlySweepReachable[id]
		if os.Getenv("OPENPOST_SWEEP_BODIES") != "" {
			t.Logf("%-52s %s", id, result.line)
			continue
		}
		switch {
		case refused:
			require.False(t, reachable, "%s is listed as reachable but a review-only approver is refused: %s", id, result.line)
			require.False(t, notExercised[id], "%s is listed as not exercised but a review-only approver is refused; remove it from the list: %s", id, result.line)
		case reachable:
		case notExercised[id]:
			require.NotEqual(t, http.StatusOK, result.status, "%s is listed as not exercised but answered a review-only approver: %s", id, result.line)
		default:
			t.Errorf("%s answered a review-only approver with %s. Refuse it through workspaceaccess, or decide what a confined client gets and list it in reviewOnlySweepReachable.", id, result.line)
		}
	}
	for id := range reviewOnlySweepReachable {
		_, registered := results[id]
		require.True(t, registered, "%s is listed as reachable but is not a registered operation", id)
	}
	for id := range notExercised {
		_, registered := results[id]
		require.True(t, registered, "%s is listed as not exercised but is not a registered operation", id)
	}
}

// reviewOnlySweepReachable is every operation that answers a confined client
// with something other than a refusal, and why that is acceptable.
var reviewOnlySweepReachable = map[string]string{
	"submit-diagnostics":                  "reports an error of their own browser, holds nothing of a workspace",
	"unsubscribe-owner-email-form":        "public form with no account details or state change",
	"unsubscribe-owner-email":             "only possession of the email's random token can stop founder emails for its recipient",
	"preview-connection-link":             "public, only a valid single-use link reveals the destination name and allowed networks",
	"start-connection-link":               "public, requires a live connection link independent of the signed-in user",
	"review-connection-link":              "public, requires the recipient tab and matching provider challenge",
	"confirm-connection-link":             "public, requires the recipient tab, exact reviewed account set and current issuing editor",
	"open-review-link":                    "public, only the secret of a live link shows the versions sent through it; being signed in adds nothing",
	"decide-review-link":                  "public, only the secret of a live link can answer for the versions sent through it; an unknown one is refused",
	"approve-publication-reviews":         "decides the caller's own reviews; any other post answers unavailable",
	"batch-delete-media":                  "answers 200 with every id in failed_ids; nothing is deleted",
	"confirm-batch-schedule":              "answers 200 with a per-post access failure; nothing is scheduled",
	"delete-profile-avatar":               "the caller's own account, sessions or credentials; no workspace content",
	"discover-oidc-provider":              "instance configuration or a public catalogue; the same for every signed-in user",
	"editor-agent-assistant-status":       "reports only whether the assistant is available to the caller; a client gets no_edit_access",
	"get-account-deletion-impact":         "the caller's own account, sessions or credentials; no workspace content",
	"get-app-branding":                    "the look of the workspace the client is working in: its theme and branding, no content",
	"resolve-theme":                       "the look of the workspace the client is working in: its theme and branding, no content",
	"get-app-bootstrap":                   "app shell: the caller, their workspaces and the non-sensitive workspace settings",
	"get-auth-configuration":              "instance configuration or a public catalogue; the same for every signed-in user",
	"get-auth-session-state":              "the caller's own account, sessions or credentials; no workspace content",
	"get-diagnostics-config":              "instance configuration or a public catalogue; the same for every signed-in user",
	"get-diagnostics-public-config":       "instance configuration or a public catalogue; the same for every signed-in user",
	"get-email-change":                    "the caller's own account, sessions or credentials; no workspace content",
	"get-feedback-config":                 "instance configuration or a public catalogue; the same for every signed-in user",
	"get-github-star-count":               "instance configuration or a public catalogue; the same for every signed-in user",
	"get-me":                              "the caller's own account, sessions or credentials; no workspace content",
	"get-notification-preferences":        "the caller's own account, sessions or credentials; no workspace content",
	"get-organization-ownership-transfer": "answers pending:false to anyone outside the organization's owners",
	"get-post-builder-status":             "instance configuration or a public catalogue; the same for every signed-in user",
	"get-prompt-categories":               "instance configuration or a public catalogue; the same for every signed-in user",
	"get-publication-builder-config":      "instance configuration or a public catalogue; the same for every signed-in user",
	"get-running-version":                 "instance configuration or a public catalogue; the same for every signed-in user",
	"get-security-status":                 "the caller's own account, sessions or credentials; no workspace content",
	"get-telemetry-config":                "instance configuration or a public catalogue; the same for every signed-in user",
	"get-workspace-settings":              "workspace name, colour, timezone, posting hours and the review settings",
	"health-check":                        "instance configuration or a public catalogue; the same for every signed-in user",
	"image-generation-config":             "instance configuration or a public catalogue; the same for every signed-in user",
	"list-api-tokens":                     "the caller's own account, sessions or credentials; no workspace content",
	"list-assigned-publication-reviews":   "reviews assigned to the caller",
	"list-auth-sessions":                  "the caller's own account, sessions or credentials; no workspace content",
	"list-built-in-themes":                "instance configuration or a public catalogue; the same for every signed-in user",
	"list-capabilities":                   "instance configuration or a public catalogue; the same for every signed-in user",
	"list-external-app-installations":     "the caller's own account, sessions or credentials; no workspace content",
	"list-image-editor-presets":           "instance configuration or a public catalogue; the same for every signed-in user",
	"list-linked-oidc-identities":         "the caller's own account, sessions or credentials; no workspace content",
	"list-mastodon-servers":               "instance configuration or a public catalogue; the same for every signed-in user",
	"list-notifications":                  "the caller's own notifications; producers skip out-of-scope topics for a review-only approver",
	"list-organizations":                  "the caller's own organization memberships; a client has none here",
	"list-pixelfed-servers":               "instance configuration or a public catalogue; the same for every signed-in user",
	"list-public-image-editor-templates":  "instance configuration or a public catalogue; the same for every signed-in user",
	"list-publications":                   "post list confined by publicationauth.ScopeToReviewer; the private draft is absent",
	"list-stock-media-providers":          "instance configuration or a public catalogue; the same for every signed-in user",
	"search-workspace":                    "posts confined by publicationauth.ScopeToReviewer; the private draft and every other kind are absent",
	"list-workspaces":                     "the caller's own memberships, with review_only_access set",
	"logout":                              "the caller's own account, sessions or credentials; no workspace content",
	"readiness-check":                     "instance configuration or a public catalogue; the same for every signed-in user",
	"refresh-engagement":                  "answers 200 with error_code access_denied; nothing is queued",
	"refresh-engagement-and-messaging":    "answers 200 with error_code access_denied for both; nothing is queued",
	"refresh-messaging":                   "answers 200 with error_code access_denied; nothing is queued",
	"start-cli-auth":                      "instance configuration or a public catalogue; the same for every signed-in user",
	"update-profile":                      "the caller's own account, sessions or credentials; no workspace content",
}

// reviewOnlySweepNotExercised lists operations this sweep reaches but cannot
// judge: the generated request fails validation or needs a fresh password or
// second factor, the handler needs a service this test does not wire (billing,
// AI builders, image generation, X messaging, OIDC), or the answer is a
// conflict unrelated to access. They are NOT proven safe here. The workspace
// ones rely on workspaceaccess refusing every level but review and approve.
const reviewOnlySweepNotExercised = `
accept-account-policy accept-workspace-invitation accept-workspace-invitation-by-id
activate-regenerated-totp-recovery-codes append-provider-approval-review
append-provider-certification append-provider-runtime-control apply-video-project-mutation
authorize-external-application authorize-x-messaging begin-email-change begin-login-passkey
begin-passkey-reauthentication begin-passkey-registration begin-totp-recovery-code-regeneration
begin-totp-setup cancel-publication-angle-plan cancel-publication-build cancel-publication-discovery-run
cancel-repurpose-suggestions change-organization-plan change-password
commit-publication-build commit-publication-option complete-account-selection complete-x-messaging
confirm-email-change confirm-email-verification confirm-first-workspace-purchase confirm-totp-setup
consume-billing-checkout-return consume-user-impersonation-link create-billing-checkout
create-billing-portal-session create-image-editor-template create-image-generation
create-mcp-oauth-authorization create-notification-mute create-organization-billing-checkout
create-organization-billing-portal-session create-publication-build create-purchase-choice
create-repurpose-suggestions delete-account delete-comment delete-image-editor-effect-preset
delete-notifications disable-totp discover-publication-opportunities
enable-totp-after-recovery-code-acknowledgement exchange-native-oidc-handoff export-account-data
finish-login-passkey finish-passkey-reauthentication finish-passkey-registration
generate-series-post get-billing-checkout-config get-billing-status
get-external-authorization-request get-image-generation get-link-preview
get-organization-billing-status get-publication-angle-plan get-publication-discovery-run
get-repurpose-suggestions get-theme-asset-content
get-totp-recovery-code-status get-x-messaging-readiness hide-comment
ingest-diagnostics issue-telegram-connection-code list-image-generations
list-linkable-oidc-providers list-login-oidc-providers login logout-oidc-session
mark-notifications-read plan-publication-angles preview-organization-plan-change queue-engagement-action
reauthenticate-with-password register remove-passkey reply-to-comment request-password-reset
resend-email-change resend-email-verification reset-password resume-billing-checkout
retry-publication-build retry-repurpose-suggestions rollback-theme save-image-editor-effect-preset
save-publication-option search-stock-media select-stock-media set-conversation-state
set-engagement-state start-oidc-identity-link start-oidc-reauthentication
stop-x-messaging-subscription submit-feedback subscribe-x-messaging
unlink-oidc-identity update-image-editor-design update-image-editor-template
update-notification-preferences update-series-concept update-theme-draft upload-theme-asset
verify-login-recovery-code verify-login-totp
`
