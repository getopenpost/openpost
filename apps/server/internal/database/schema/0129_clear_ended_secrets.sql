-- Earlier releases kept some secrets after nothing could use them any more.
-- The services now clear them when access ends. This clears what is stored, and
-- the previous release, which still runs during a deploy, refuses or skips every
-- row changed here.

-- A pending account selection holds the person's whole network sign-in until
-- they pick an account. The row stayed, tokens included, after the pick and
-- after it expired.
DELETE FROM oauth_account_selections
WHERE consumed_at IS NOT NULL OR expires_at <= CURRENT_TIMESTAMP;

DELETE FROM oauth_account_selection_reservations AS reservation
WHERE NOT EXISTS (
    SELECT 1 FROM oauth_account_selections AS selection
    WHERE selection.id = reservation.selection_id
);

-- Both tables only matter for minutes. Unlogged, their tokens stay out of the
-- write-ahead log, and the rewrite drops the rows deleted above from disk. After
-- a PostgreSQL crash the tables come back empty and the person connects again.
-- consumed_at stays: the previous release still writes it during a deploy.
ALTER TABLE oauth_account_selections SET UNLOGGED;
ALTER TABLE oauth_account_selection_reservations SET UNLOGGED;

-- X refuses a request token after ten minutes, and so does OpenPost.
DELETE FROM x_oauth_request_tokens
WHERE created_at <= CURRENT_TIMESTAMP - INTERVAL '10 minutes';

-- A revoked key is refused. Connecting again always stores a fresh one.
UPDATE publishing_connections SET credential_encrypted = NULL
WHERE revoked_at IS NOT NULL AND credential_encrypted IS NOT NULL;

-- Revoking a webhook, its workspace access, its installation or its app is
-- final: authorizing the app again creates a new installation. Deliveries check
-- this before they read the secret.
UPDATE external_webhook_subscriptions AS subscription
SET secret_encrypted = ''::bytea,
    secret_hash = '',
    revoked_at = COALESCE(subscription.revoked_at, workspace_grant.revoked_at, installation.revoked_at, application.revoked_at)
FROM external_app_workspace_grants AS workspace_grant
JOIN external_app_installations AS installation ON installation.id = workspace_grant.installation_id
JOIN external_applications AS application ON application.id = installation.application_id
WHERE workspace_grant.installation_id = subscription.installation_id
    AND workspace_grant.workspace_id = subscription.workspace_id
    AND COALESCE(subscription.revoked_at, workspace_grant.revoked_at, installation.revoked_at, application.revoked_at) IS NOT NULL;

-- Direct-message access of accounts that are no longer connected. Maintenance
-- does the same, but only where X messaging is still configured.
DELETE FROM x_messaging_grants AS messaging_grant
USING social_accounts AS account
WHERE account.id = messaging_grant.social_account_id AND NOT account.is_active;

DELETE FROM x_messaging_auth_requests AS request
USING social_accounts AS account
WHERE account.id = request.social_account_id AND NOT account.is_active;

-- A receipt keeps its event ID to recognize a repeated delivery. The private
-- message goes once it is stored in the inbox or can no longer be.
UPDATE x_messaging_receipts AS receipt
SET processed = TRUE, payload_encrypted = ''::bytea
FROM social_accounts AS account
WHERE account.id = receipt.social_account_id
    AND (receipt.processed OR NOT account.is_active)
    AND (NOT receipt.processed OR octet_length(receipt.payload_encrypted) > 0);
