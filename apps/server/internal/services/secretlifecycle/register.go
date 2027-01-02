// Package secretlifecycle is the register of every stored secret and of what
// ends it. Key rotation, the hourly purge and instance backups all read it, and
// a test compares it with the migrated schema, so a new secret column cannot
// ship without saying who removes it.
package secretlifecycle

import (
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/platform"
)

// Kind is how a secret is stored.
type Kind string

const (
	// Encrypted values are ciphertext under the instance encryption key.
	Encrypted Kind = "encrypted"
	// Hashed values can confirm a presented secret but not reveal it.
	Hashed Kind = "hashed"
	// Plain values are readable by anyone who can read the database.
	Plain Kind = "plain"
	// EncryptedJSON values are ciphertext in one field of a JSON column.
	EncryptedJSON Kind = "encrypted_json"
)

// Secret is one secret-bearing column, or one field of a JSON column.
type Secret struct {
	Column  string
	Kind    Kind
	Purpose string
	// RowType and Field locate an EncryptedJSON value: rows whose type column
	// is RowType keep it in this field of Column.
	RowType string
	Field   string
	// NotRotated says why key rotation leaves an encrypted value alone.
	NotRotated string
}

// Purge deletes rows whose useful life is over. Rows go once Since is older
// than Grace, or at once when Done is set.
type Purge struct {
	// Since is the time column a row's remaining life counts from.
	Since string
	Grace time.Duration
	// Done optionally names a column that is set when the row has served its
	// purpose and nothing reads it again.
	Done string
	// Companions are removed by ON DELETE CASCADE and must be omitted
	// alongside their parent in a backup.
	Companions []string
}

// Recovery is what happens to the rows of a table when a person gets their
// account back after someone else may have been in it. The zero value is
// refused by a test, so a new secret cannot ship without an answer.
type Recovery string

const (
	// RecoveryEnds rows let someone act for the person. accountaccess.End
	// removes or revokes them.
	RecoveryEnds Recovery = "ends"
	// RecoveryFollows rows are useless once the sign-in, token or row they
	// belong to has ended, and every reader checks that.
	RecoveryFollows Recovery = "follows"
	// RecoverySignIn rows are how the person proves who they are. A mailbox
	// alone must not remove a second factor, so a reset replaces the password
	// and nothing else.
	RecoverySignIn Recovery = "sign_in"
	// RecoveryWorkspace rows belong to a workspace and its members, who rely on
	// them. The account security guide tells people to look through them.
	RecoveryWorkspace Recovery = "workspace"
	// RecoveryUnrelated rows belong to the instance or an organization, or
	// cannot act for anyone.
	RecoveryUnrelated Recovery = "unrelated"
)

// Table is one table that stores secrets, and what ends them.
type Table struct {
	Name       string
	PrimaryKey []string
	// Recovery says what an account recovery does to the rows.
	Recovery Recovery
	// Secrets is empty only for a companion table that shares the life of a
	// secret stored elsewhere.
	Secrets []Secret
	// Ends says what removes the secrets, including what is missing.
	Ends string
	// Parents are tables whose deleted rows take these rows with them.
	Parents []string
	// Purge is set for short-lived credentials only. Their rows are also left
	// out of instance backups.
	Purge *Purge
}

// dayAfterExpiry keeps an expired row for a day, so someone who returns late
// still reads "expired" and can ask for a new one, rather than "not found".
func dayAfterExpiry(companions ...string) *Purge {
	return &Purge{Since: "expires_at", Grace: 24 * time.Hour, Companions: companions}
}

var tables = []Table{
	// Short-lived credentials. Each is useless soon after it is issued.
	{
		Name: "oauth_account_selections", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"users", "workspaces"},
		Secrets: []Secret{
			{Column: "access_token_encrypted", Kind: Encrypted, Purpose: "the person's whole network sign-in while they pick an account"},
			{Column: "refresh_token_encrypted", Kind: Encrypted, Purpose: "renews that sign-in"},
		},
		Ends: "Deleted in the transaction that saves the picked accounts. Abandoned rows are purged.",
		// The grace outlasts a pick that began just before expiry. Only the
		// previous release still sets consumed_at, after saving the accounts.
		Purge: &Purge{Since: "expires_at", Grace: 10 * time.Minute, Done: "consumed_at"},
	},
	{
		Name: "oauth_account_selection_reservations", PrimaryKey: []string{"selection_id"}, Recovery: RecoveryFollows,
		Ends:  "Deleted with its selection, or when the attempt that holds it fails. One left by a crash is purged once another attempt may take it over.",
		Purge: &Purge{Since: "reserved_at", Grace: 10 * time.Minute},
	},
	{
		Name: "unverified_reports", PrimaryKey: []string{"day", "dedupe_key", "network"}, Recovery: RecoveryUnrelated,
		Secrets: []Secret{{Column: "network", Kind: Hashed, Purpose: "tells apart the networks that send unverified diagnostic reports on one day"}},
		Ends:    "Purged a day after the network last reported the failure.",
		Purge:   &Purge{Since: "seen_at", Grace: 24 * time.Hour},
	},
	{
		Name: "auth_challenges", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"users"},
		Secrets: []Secret{
			{Column: "payload", Kind: EncryptedJSON, RowType: "totp_setup", Field: "secret_encrypted", Purpose: "authenticator secret until the person confirms it"},
			{
				Column: "payload", Kind: EncryptedJSON, RowType: "oauth_state", Field: "code_verifier_encrypted", Purpose: "proves that a network sign-in returns to the server that began it",
				NotRotated: "It lives ten minutes. A sign-in that spans the removal of a previous key fails and is started again.",
			},
		},
		Ends:  "Deleted on use. Abandoned rows are purged; every reader refuses an expired one.",
		Purge: &Purge{Since: "expires_at", Grace: time.Hour},
	},
	{
		Name: "oidc_auth_requests", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"identity_providers", "organizations", "user_sessions", "users"},
		Secrets: []Secret{
			{Column: "pkce_verifier_encrypted", Kind: Encrypted, Purpose: "proves that a single sign-on returns to the server that began it"},
			{Column: "state_hash", Kind: Hashed, Purpose: "matches the returning sign-in"},
			{Column: "nonce_hash", Kind: Hashed, Purpose: "matches the identity token to the sign-in"},
			{Column: "browser_binding_hash", Kind: Hashed, Purpose: "matches the browser that began the sign-in"},
		},
		Ends:  "Used once, then purged at expiry. The next sign-in also deletes expired rows.",
		Purge: &Purge{Since: "expires_at"},
	},
	{
		// Nothing writes here any more. Drop the table, and this entry, once the
		// release that still could is no longer one to roll back to.
		Name: "oidc_native_handoffs", PrimaryKey: []string{"id"}, Recovery: RecoveryFollows, Parents: []string{"user_sessions", "users"},
		Secrets: []Secret{
			{Column: "token_encrypted", Kind: Encrypted, Purpose: "a session token that older versions handed to a phone app"},
			{Column: "code_hash", Kind: Hashed, Purpose: "the code that was exchanged for it"},
		},
		Ends:  "Purged at expiry, two minutes after it was written.",
		Purge: &Purge{Since: "expires_at"},
	},
	{
		Name: "oidc_logout_events", PrimaryKey: []string{"provider_id", "token_hash"}, Recovery: RecoveryUnrelated, Parents: []string{"identity_providers"},
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "recognizes a logout token that was already applied"}},
		Ends:    "Needed only while the logout token itself is still valid.",
		// The verifier may accept a token slightly past its expiry.
		Purge: dayAfterExpiry(),
	},
	{
		Name: "reauth_grants", PrimaryKey: []string{"id"}, Recovery: RecoveryFollows, Parents: []string{"identity_providers", "user_sessions", "users"},
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "one confirmed sensitive action"}},
		Ends:    "Used once, then purged at expiry. The next confirmation also deletes expired rows.",
		Purge:   &Purge{Since: "expires_at"},
	},
	{
		Name: "mcp_oauth_codes", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"organizations", "users", "workspaces"},
		Secrets: []Secret{{Column: "code_hash", Kind: Hashed, Purpose: "authorization code of an MCP client"}},
		Ends:    "Used once. A used, expired or missing code gets the same refusal.",
		Purge:   dayAfterExpiry(),
	},
	{
		Name: "external_oauth_codes", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"external_app_installations"},
		Secrets: []Secret{{Column: "code_hash", Kind: Hashed, Purpose: "authorization code of an external app"}},
		Ends:    "Used once. A used, expired or missing code gets the same refusal.",
		Purge:   dayAfterExpiry(),
	},
	{
		Name: "cli_auth_sessions", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"organizations", "users", "workspaces"},
		Secrets: []Secret{
			{Column: "device_code_hash", Kind: Hashed, Purpose: "the code a command line polls with"},
			{Column: "user_code_hash", Kind: Hashed, Purpose: "the code the person types in the browser"},
		},
		Ends:  "Used once. The command line may still ask once more why its request ended.",
		Purge: dayAfterExpiry(),
	},
	{
		Name: "password_reset_tokens", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"users"},
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "password reset link"}},
		Ends:    "Used once, and replaced by the next request.",
		Purge:   dayAfterExpiry(),
	},
	{
		Name: "email_verification_challenges", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"users"},
		Secrets: []Secret{{Column: "code_hash", Kind: Hashed, Purpose: "code that verifies an email address"}},
		Ends:    "Used once. An expired challenge can still ask for a new code for a day.",
		Purge:   dayAfterExpiry(),
	},
	{
		Name: "email_change_challenges", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"users"},
		Secrets: []Secret{{Column: "code_hash", Kind: Hashed, Purpose: "code that confirms a new email address"}},
		Ends:    "Used once or canceled.",
		Purge:   dayAfterExpiry(),
	},
	{
		Name: "bot_connection_nonces", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"users", "workspaces"},
		Secrets: []Secret{{Column: "nonce_hash", Kind: Hashed, Purpose: "one bot connection link"}},
		Ends:    "Used once. The bot explains a used or expired link for a day.",
		Purge:   dayAfterExpiry(),
	},
	{
		Name: "mcp_media_upload_tickets", PrimaryKey: []string{"id"}, Recovery: RecoveryFollows, Parents: []string{"users", "workspaces"},
		Secrets: []Secret{{Column: "ticket_hash", Kind: Hashed, Purpose: "one file upload by an agent"}},
		Ends:    "Used once. A used, expired or missing ticket gets the same refusal.",
		Purge:   dayAfterExpiry("mcp_media_upload_authorities"),
	},
	{
		Name: "design_return_tokens", PrimaryKey: []string{"id"}, Recovery: RecoveryFollows, Parents: []string{"users", "workspaces"},
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "brings an Image Editor export back to the page that asked for it"}},
		Ends:    "Used once. The exported pictures belong to the media library, not to this row.",
		Purge:   dayAfterExpiry(),
	},
	{
		Name: "x_oauth_request_tokens", PrimaryKey: []string{"request_token"}, Recovery: RecoveryEnds, Parents: []string{"users", "workspaces"},
		Secrets: []Secret{
			{Column: "request_token", Kind: Plain, Purpose: "identifies one X sign-in"},
			{Column: "request_secret", Kind: Plain, Purpose: "signs that sign-in; encrypted inside the text when a key ID is configured"},
		},
		Ends:  "Deleted on use. Key rotation refuses to run while one is left.",
		Purge: &Purge{Since: "created_at", Grace: platform.XOAuthRequestLifetime},
	},
	{
		Name: "x_messaging_auth_requests", PrimaryKey: []string{"state"}, Recovery: RecoveryEnds, Parents: []string{"social_accounts", "users", "workspaces"},
		Secrets: []Secret{{Column: "verifier_encrypted", Kind: Encrypted, Purpose: "proves that an X messaging sign-in returns to the server that began it"}},
		Ends:    "Deleted on use, and when the account is disconnected.",
		Purge:   &Purge{Since: "expires_at"},
	},

	// Connections a workspace keeps until someone ends them.
	{
		Name: "oauth_grants", PrimaryKey: []string{"id"}, Recovery: RecoveryWorkspace, Parents: []string{"workspaces"},
		Secrets: []Secret{
			{Column: "access_token_encrypted", Kind: Encrypted, Purpose: "publishes and reads for connected accounts"},
			{Column: "refresh_token_encrypted", Kind: Encrypted, Purpose: "renews that access"},
		},
		Ends: "Erased when the authorization is revoked. The row stays as the record of consent.",
	},
	{
		Name: "social_accounts", PrimaryKey: []string{"id"}, Recovery: RecoveryWorkspace, Parents: []string{"workspaces"},
		Secrets: []Secret{
			{Column: "access_token_encrypted", Kind: Encrypted, Purpose: "access of accounts connected before shared grants"},
			{Column: "refresh_token_encrypted", Kind: Encrypted, Purpose: "renews that access"},
		},
		Ends: "Erased when the authorization is revoked, and on the next connection, which moves it to a grant.",
	},
	{
		Name: "x_messaging_grants", PrimaryKey: []string{"social_account_id"}, Recovery: RecoveryWorkspace, Parents: []string{"social_accounts", "workspaces"},
		Secrets: []Secret{
			{Column: "access_token_encrypted", Kind: Encrypted, Purpose: "reads and sends X messages for one account"},
			{Column: "refresh_token_encrypted", Kind: Encrypted, Purpose: "renews that access"},
		},
		Ends: "Deleted when the account or its publishing connection is disconnected. X maintenance sweeps what an older release left.",
	},
	{
		Name: "publishing_connections", PrimaryKey: []string{"id"}, Recovery: RecoveryWorkspace, Parents: []string{"workspaces"},
		Secrets: []Secret{{Column: "credential_encrypted", Kind: Encrypted, Purpose: "the workspace's own publishing service key"}},
		Ends:    "Erased when an admin disconnects the service, and when the service rejects the key.",
	},
	{
		Name: "workflow_connections", PrimaryKey: []string{"id"}, Recovery: RecoveryWorkspace, Parents: []string{"workspaces"},
		Secrets: []Secret{{Column: "ciphertext", Kind: Encrypted, Purpose: "credential a Workflow sends to another service"}},
		Ends:    "Deleted by the person who manages it, once no Workflow uses it.",
	},
	{
		Name: "external_webhook_subscriptions", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"external_app_workspace_grants"},
		Secrets: []Secret{
			{Column: "secret_encrypted", Kind: Encrypted, Purpose: "signs deliveries to an external app"},
			{Column: "secret_hash", Kind: Hashed, Purpose: "fingerprint of that signing secret"},
		},
		Ends: "Both are emptied when the webhook, the app, its installation or its workspace access is revoked, and when the app is authorized again.",
	},
	{
		Name: "external_refresh_tokens", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"external_app_installations"},
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "renews the access of an external app"}},
		Ends:    "Goes with the installation. Used and expired rows stay, because presenting one again revokes its whole family.",
	},
	{
		Name: "api_tokens", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds, Parents: []string{"organizations", "users", "workspaces"},
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "API, command line and agent access"}},
		Ends:    "Refused once revoked or expired. The row stays for the token list and for attribution.",
	},

	// Invitations and links people still see in a list after they end.
	{
		Name: "workspace_invitations", PrimaryKey: []string{"id"}, Recovery: RecoveryWorkspace, Parents: []string{"users", "workspaces"},
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "invitation link"}},
		Ends:    "Refused once accepted, revoked or expired. The row stays for the team list and its delivery history.",
	},
	{
		Name: "organization_invitations", PrimaryKey: []string{"id"}, Recovery: RecoveryWorkspace, Parents: []string{"organizations", "users"},
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "invitation link of an earlier version; nothing writes it now"}},
		Ends:    "Goes with the organization.",
	},
	{
		Name: "account_connection_links", PrimaryKey: []string{"id"}, Recovery: RecoveryFollows, Parents: []string{"users", "workspaces"},
		Secrets: []Secret{
			{Column: "token_hash", Kind: Hashed, Purpose: "link that lets a client connect an account"},
			{Column: "attempt_hash", Kind: Hashed, Purpose: "the browser using that link"},
		},
		Ends: "Refused once completed, revoked or expired. The row stays for the list of sent links.",
	},
	{
		Name: "review_links", PrimaryKey: []string{"id"}, Recovery: RecoveryWorkspace, Parents: []string{"workspaces"},
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "link that lets someone review posts"}},
		Ends:    "Refused once revoked or expired. Deleting the row would delete the reviews it collected.",
	},
	{
		Name: "user_impersonation_grants", PrimaryKey: []string{"id"}, Recovery: RecoveryEnds,
		Secrets: []Secret{{Column: "token_hash", Kind: Hashed, Purpose: "one support sign-in as a customer"}},
		Ends:    "Used once within five minutes. The row is the audit record and outlives both users.",
	},

	// A person's own credentials.
	{
		Name: "users", PrimaryKey: []string{"id"}, Recovery: RecoverySignIn,
		Secrets: []Secret{
			{Column: "password_hash", Kind: Hashed, Purpose: "password sign-in"},
			{Column: "totp_secret_encrypted", Kind: Encrypted, Purpose: "checks authenticator codes"},
		},
		Ends: "The authenticator secret is erased when the person turns it off. Both go with the user.",
	},
	{
		Name: "user_mfa_recovery_codes", PrimaryKey: []string{"id"}, Recovery: RecoverySignIn, Parents: []string{"users"},
		Secrets: []Secret{{Column: "code_hash", Kind: Hashed, Purpose: "one recovery code"}},
		Ends:    "Deleted when the codes are replaced or the authenticator is turned off. A used code stays so it cannot be used twice.",
	},
	{
		Name: "owner_emails", PrimaryKey: []string{"id"}, Recovery: RecoveryUnrelated, Parents: []string{"users"},
		Secrets: []Secret{{Column: "unsubscribe_token", Kind: Plain, Purpose: "unsubscribe link of one sent email; it can do nothing else"}},
		Ends:    "Goes with the user. It has to work for as long as someone keeps the email.",
	},

	// Settings of the instance or an organization.
	{
		Name: "identity_providers", PrimaryKey: []string{"id"}, Recovery: RecoveryUnrelated, Parents: []string{"organizations"},
		Secrets: []Secret{{Column: "client_secret_encrypted", Kind: Encrypted, Purpose: "signs OpenPost in to an organization's identity provider"}},
		Ends:    "Replaced by an admin, or deleted with the organization. Turning the provider off keeps it.",
	},
	{
		Name: "external_applications", PrimaryKey: []string{"id"}, Recovery: RecoveryUnrelated,
		Secrets: []Secret{{Column: "client_secret_hash", Kind: Hashed, Purpose: "checks the secret of an external app"}},
		Ends:    "Refused once the app is revoked. The row stays for the list of apps.",
	},
	{
		Name: "provider_apps", PrimaryKey: []string{"id"}, Recovery: RecoveryUnrelated,
		Secrets: []Secret{
			{Column: "client_secret_encrypted", Kind: Encrypted, Purpose: "signs the instance in to a network"},
			{Column: "bot_token_encrypted", Kind: Encrypted, Purpose: "runs the instance's bot"},
			{Column: "webhook_secret_encrypted", Kind: Encrypted, Purpose: "checks deliveries from a network"},
		},
		Ends: "Replaced or deleted by an instance admin.",
	},
	{
		Name: "mastodon_instances", PrimaryKey: []string{"id"}, Recovery: RecoveryUnrelated,
		Secrets: []Secret{{Column: "client_secret_encrypted", Kind: Encrypted, Purpose: "signs the instance in to one Mastodon server"}},
		Ends:    "Replaced when the app is registered again. Every workspace on that server shares it, so none of them ends it.",
	},
	{
		Name: "instance_settings", PrimaryKey: []string{"key"}, Recovery: RecoveryUnrelated,
		Secrets: []Secret{{Column: "value_encrypted", Kind: Encrypted, Purpose: "instance setting, which may be a service key"}},
		Ends:    "Replaced or unset by an instance admin.",
	},
	{
		Name: "ai_prompt_overrides", PrimaryKey: []string{"key"}, Recovery: RecoveryUnrelated,
		Secrets: []Secret{{Column: "value_encrypted", Kind: Encrypted, Purpose: "instance instructions for AI"}},
		Ends:    "Deleted when an instance admin restores the default.",
	},

	// Work in progress.
	{
		Name: "rendition_media_deliveries", PrimaryKey: []string{"rendition_id", "media_id"}, Recovery: RecoveryUnrelated, Parents: []string{"media_attachments", "publications", "renditions", "social_accounts"},
		Secrets: []Secret{{Column: "session_state_encrypted", Kind: Encrypted, Purpose: "resumes one upload to a network"}},
		Ends:    "Erased when the upload finishes. A failed upload keeps it so a retry can resume; it goes with the post.",
	},
	{
		Name: "provider_inbox_receipts", PrimaryKey: []string{"id"}, Recovery: RecoveryUnrelated, Parents: []string{"oauth_grants", "social_accounts"},
		Secrets: []Secret{{Column: "payload_encrypted", Kind: Encrypted, Purpose: "private message or comment waiting to be stored"}},
		Ends:    "Erased once processed. Inbox maintenance deletes the row a week later.",
	},
	{
		Name: "zernio_webhook_receipts", PrimaryKey: []string{"id"}, Recovery: RecoveryUnrelated, Parents: []string{"publishing_connections", "social_accounts"},
		Secrets: []Secret{{Column: "payload_encrypted", Kind: Encrypted, Purpose: "private message or comment waiting to be stored"}},
		Ends:    "Erased once processed or given up. Inbox maintenance deletes the row a week later.",
	},
	{
		Name: "x_messaging_receipts", PrimaryKey: []string{"event_uuid"}, Recovery: RecoveryUnrelated, Parents: []string{"social_accounts", "x_messaging_subscriptions"},
		Secrets: []Secret{{Column: "payload_encrypted", Kind: Encrypted, Purpose: "private X message waiting to be stored"}},
		Ends:    "Emptied once the message is processed or its account is disconnected. The row stays to recognize a repeated delivery.",
	},
	{
		Name: "jobs", PrimaryKey: []string{"id"}, Recovery: RecoveryUnrelated,
		Secrets: []Secret{{
			Column: "payload", Kind: EncryptedJSON, RowType: jobregistry.TypeNotificationEmail, Field: "accept_url_encrypted",
			Purpose: "invitation link waiting to be emailed",
		}},
		Ends: "Job retention deletes finished jobs, and deleting the workspace deletes its jobs.",
	},
}

// reviewedNonSecrets are columns whose name or type looks like a secret and
// that someone checked. The reason is the evidence, so keep it specific.
var reviewedNonSecrets = map[string]string{
	"api_tokens.token_prefix":                               "first characters, shown in the token list",
	"auth_rate_limits.key_hash":                             "hash of a rate-limit bucket name",
	"billing_checkout_attempts.confirmation_key":            "idempotency key chosen by the browser",
	"bot_ingress_events.connection_nonce_id":                "row ID of a connection link, not the nonce",
	"cli_auth_sessions.token_expires_at":                    "time",
	"crosspost_items.text_hash":                             "hash of a post, to recognize the same words",
	"decision_ai_calls.input_tokens":                        "AI usage count",
	"decision_ai_calls.output_tokens":                       "AI usage count",
	"decision_ai_calls.total_tokens":                        "AI usage count",
	"design_revisions.snapshot":                             "compressed design document",
	"editor_ai_calls.input_tokens":                          "AI usage count",
	"editor_ai_calls.output_tokens":                         "AI usage count",
	"editor_ai_calls.total_tokens":                          "AI usage count",
	"engagement_operations.body_hash":                       "hash of a reply, for idempotency",
	"external_app_installations.token_family_id":            "row ID shared by rotated tokens",
	"external_app_workspace_grants.credential_expires_at":   "time",
	"external_oauth_codes.code_challenge":                   "public half of PKCE",
	"external_refresh_tokens.token_prefix":                  "first characters, for support",
	"founder_messages.request_hash":                         "hash of a request, for idempotency",
	"idempotency_records.request_hash":                      "hash of a request, for idempotency",
	"identity_provider_domains.verification_hash":           "hash of a value the organization publishes in DNS",
	"image_generation_runs.lease_token":                     "names the worker that holds a run",
	"link_site_icons.image":                                 "public website icon",
	"mcp_media_upload_tickets.token_id":                     "row ID of an API token",
	"mcp_oauth_codes.code_challenge":                        "public half of PKCE",
	"mcp_oauth_codes.code_challenge_method":                 "name of the PKCE method",
	"mcp_oauth_codes.token_expires_at":                      "time",
	"mcp_tool_calls.client_token_prefix":                    "first characters, for the activity log",
	"media_attachments.file_hash":                           "hash of an uploaded file",
	"media_attachments.upload_verified_hash":                "hash of an uploaded file",
	"media_attachments.upload_verified_prefix":              "first bytes of an uploaded file, for its type",
	"message_operations.body_hash":                          "hash of a message, for idempotency",
	"oauth_account_selections.token_expires_at":             "time",
	"oauth_account_selections.token_extra_json":             "scopes and public account IDs from the network",
	"oauth_account_selections.token_type":                   "name of the token type",
	"oauth_grants.access_token_expires_at":                  "time",
	"oauth_grants.refresh_token_expires_at":                 "time",
	"oauth_grants.token_type":                               "name of the token type",
	"oauth_grants.token_version":                            "counter that fences token refreshes",
	"organization_sso_policies.api_token_mode":              "policy",
	"organization_sso_policies.max_token_lifetime_seconds":  "policy",
	"organization_sso_policies.password_login_allowed":      "policy",
	"organization_sso_policies.require_token_reauth":        "policy",
	"owner_ai_reviews.tokens":                               "AI usage count",
	"owner_email_batches.request_hash":                      "hash of a request, for idempotency",
	"planning_runs.lease_token":                             "names the worker that holds a run",
	"provider_certification_checks.external_reference_hash": "hash of a public post reference",
	"provider_certification_runs.account_reference_hash":    "hash of a public account reference",
	"publication_authorizations.actor_token_id":             "row ID of an API token",
	"publication_authorizations.content_hash":               "fingerprint of approved content",
	"publication_authorizations.media_hash":                 "fingerprint of approved content",
	"publication_authorizations.settings_hash":              "fingerprint of approved content",
	"publication_builds.lease_token":                        "names the worker that holds a build",
	"repurpose_suggestions.lease_token":                     "names the worker that holds a run",
	"social_accounts.credential_failure_generation":         "counter",
	"social_accounts.token_expires_at":                      "time",
	"stock_search_cache.query_hash":                         "hash of a search",
	"tracked_link_domains.challenge":                        "value the workspace publishes in DNS",
	"tracked_link_requests.payload_hash":                    "hash of a request, for idempotency",
	"user_passkeys.credential_id":                           "public passkey identifier",
	"user_passkeys.credential_json":                         "public key of a passkey",
	"users.totp_enabled_at":                                 "time",
	"workflow_ai_usage.input_tokens":                        "AI usage count",
	"workflow_ai_usage.output_tokens":                       "AI usage count",
	"workflow_ai_usage.total_tokens":                        "AI usage count",
	"workflow_runs.lease_token":                             "names the worker that holds a run",
}

// Tables returns the register. Callers must not change it.
func Tables() []Table { return tables }

// ShortLivedTables names the tables whose rows only hand a credential over.
// They are worthless in a backup and dangerous in a stolen one.
func ShortLivedTables() map[string]bool {
	names := make(map[string]bool)
	for _, table := range tables {
		if table.Purge != nil {
			names[table.Name] = true
			for _, companion := range table.Purge.Companions {
				names[companion] = true
			}
		}
	}
	return names
}
