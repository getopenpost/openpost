package emailproof_test

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/emailproof"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// An account is verified by the time stored with it, so a proof without one
// must not look like it worked.
func TestProofNeedsATime(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{ID: "person", Email: "old@example.com", Username: "person"}).Exec(t.Context())
	require.NoError(t, err)
	for name, prove := range map[string]func(time.Time) emailproof.Proof{
		"code":     func(at time.Time) emailproof.Proof { return emailproof.ByCode("new@example.com", at) },
		"operator": func(at time.Time) emailproof.Proof { return emailproof.ByOperator("new@example.com", at) },
		"provider": func(at time.Time) emailproof.Proof {
			proof, _ := emailproof.ByProvider(t.Context(), db, models.IdentityProvider{Source: "environment"}, "new@example.com", true, at)
			return proof
		},
	} {
		require.Equal(t, "new@example.com", prove(time.Now()).Address(), name)
		proof := prove(time.Time{})
		require.Empty(t, proof.Address(), name)
		saved, err := proof.Save(t.Context(), db, "person", "old@example.com")
		require.NoError(t, err)
		require.False(t, saved, "%s: a proof without a time was stored", name)
	}
}
