package sessions_test

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/secondfactor"
	"github.com/openpost/backend/internal/services/accountaccess"
	"github.com/openpost/backend/internal/services/credentialguard"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// Validating a session records activity at a bounded resolution instead of
// writing the session row on every authenticated request.
func TestValidateSessionRecordsActivityAtBoundedResolution(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.com", PasswordHash: "hash"}).Exec(ctx)
	require.NoError(t, err)
	service := sessions.NewService(db)
	session, err := service.CreateSession(ctx, secondfactor.ByTrustedProxy(&models.User{ID: "user-1", PasswordHash: "hash"}), sessions.CreateInput{ExpiresAt: time.Now().Add(time.Hour)})
	require.NoError(t, err)
	lastUsed := func() time.Time {
		var stored models.UserSession
		require.NoError(t, db.NewSelect().Model(&stored).Where("id = ?", session.ID).Scan(ctx))
		return stored.LastUsedAt
	}
	created := lastUsed()

	_, err = service.ValidateSession(ctx, "user-1", session.ID)
	require.NoError(t, err)
	require.True(t, lastUsed().Equal(created), "a session used moments ago must not be rewritten")

	stale := time.Now().UTC().Add(-10 * time.Minute)
	_, err = db.NewUpdate().Model((*models.UserSession)(nil)).Set("last_used_at = ?", stale).Where("id = ?", session.ID).Exec(ctx)
	require.NoError(t, err)
	validated, err := service.ValidateSession(ctx, "user-1", session.ID)
	require.NoError(t, err)
	require.WithinDuration(t, time.Now(), lastUsed(), time.Minute, "stale activity must be recorded")
	require.WithinDuration(t, time.Now(), validated.LastUsedAt, time.Minute)
}

// Someone who checked the old password just before it changed gets no session.
func TestASignInWithTheOldPasswordOpensNoSession(t *testing.T) {
	t.Parallel()
	ctx, db := t.Context(), testdb.New(t)
	user := &models.User{ID: "user-1", Email: "user@example.com", PasswordHash: "old"}
	_, err := db.NewInsert().Model(user).Exec(ctx)
	require.NoError(t, err)
	answer := secondfactor.ByTrustedProxy(user)
	require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		_, err := accountaccess.SetPassword(ctx, tx, user.ID, "new", accountaccess.Keep{}, time.Now().UTC())
		return err
	}))
	_, err = sessions.NewService(db).CreateSession(ctx, answer, sessions.CreateInput{ExpiresAt: time.Now().Add(time.Hour)})
	require.ErrorIs(t, err, credentialguard.ErrAccessEnded)
	count, err := db.NewSelect().Model((*models.UserSession)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count)
}
