package emailverification

import (
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Closed registration keeps new people out, not those who already sign in
// through an identity provider and were asked to prove their address again.
func TestClosedRegistrationOnlyStopsNewAccounts(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	for _, statement := range []string{
		`INSERT INTO users (id, email, username, email_verified_at) VALUES ('owner', 'owner@example.com', 'owner', now())`,
		`INSERT INTO users (id, email, username) VALUES
			('linked', 'linked@example.com', 'linked'), ('newcomer', 'newcomer@example.com', 'newcomer')`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org', 'Org', 'owner')`,
		`INSERT INTO identity_providers (id, organization_id, source, issuer, name, client_id)
			VALUES ('company', 'org', 'database', 'https://company.example', 'Company', 'c')`,
		`INSERT INTO user_identities (id, provider_id, subject, user_id) VALUES ('identity', 'company', 'subject', 'linked')`,
	} {
		_, err := db.ExecContext(t.Context(), statement)
		require.NoError(t, err, statement)
	}
	service := NewService(db, Config{Secret: "secret", RegistrationsDisabled: true})
	confirm := func(userID string) error {
		pending, err := service.CurrentOrCreate(t.Context(), userID)
		require.NoError(t, err)
		_, err = service.Verify(t.Context(), pending.Challenge.ID, pending.Code)
		return err
	}

	require.ErrorIs(t, confirm("newcomer"), ErrRegistrationsClosed)
	require.NoError(t, confirm("linked"))
}
