-- Accounts created by an organization's own sign-in provider were stored with a
-- verified address, whatever the provider said about it. An organization only
-- vouches for domains it verified, so the claim is removed from accounts outside
-- them. People keep signing in through their provider as before. Their address is
-- verified again when the organization verifies the domain and they sign in. An
-- account that also has a password can prove it with a mailed code at its next
-- password sign-in. One without a password has only the first way.
--
-- Only accounts that never proved their address another way match: confirming a
-- new address stores a later time than the account's creation. The instance must
-- keep a verified account, because the first one to verify becomes administrator.
WITH unproven AS (
    SELECT person.id
    FROM users AS person
    JOIN identity_audit_events AS created
      ON created.subject_user_id = person.id
     AND created.action = 'identity.jit_provisioned'
     AND created.organization_id IS NOT NULL
    WHERE person.email_verified_at = person.created_at
      AND NOT EXISTS (
          SELECT 1 FROM identity_provider_domains AS owned
          WHERE owned.organization_id = created.organization_id
            AND owned.verified_at IS NOT NULL
            AND person.email NOT LIKE '%@%@%'
            AND owned.domain = split_part(person.email, '@', 2)
      )
)
UPDATE users SET email_verified_at = NULL
WHERE id IN (SELECT id FROM unproven)
  AND EXISTS (
      SELECT 1 FROM users AS proven
      WHERE proven.email_verified_at IS NOT NULL
        AND proven.id NOT IN (SELECT id FROM unproven)
  );
