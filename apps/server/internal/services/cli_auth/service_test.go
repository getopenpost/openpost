package cli_auth

import (
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestExpireIfNeededDoesNotOverwriteAConcurrentApproval(t *testing.T) {
	db := newCLIAuthServiceTestDB(t)
	now := time.Now().UTC()
	stored := &models.CLIAuthSession{
		ID: "approved-session", DeviceCodeHash: strings.Repeat("a", 64),
		UserCodeHash: strings.Repeat("b", 64), ClientName: "OpenPost CLI",
		RequestedScopes: apitokens.ScopeCLI, Status: statusApproved,
		IntervalSeconds: DefaultInterval, ExpiresAt: now.Add(-time.Minute), CreatedAt: now.Add(-time.Hour),
	}
	_, err := db.NewInsert().Model(stored).Exec(t.Context())
	require.NoError(t, err)
	stale := *stored
	stale.Status = statusPending

	service := NewService(db, apitokens.NewService(db))
	err = service.expireIfNeeded(t.Context(), &stale, now)
	require.ErrorIs(t, err, ErrAlreadyUsed)
	require.Equal(t, statusApproved, stale.Status)
	status, err := service.sessionStatus(t.Context(), stored.ID)
	require.NoError(t, err)
	require.Equal(t, statusApproved, status)
}

func newCLIAuthServiceTestDB(t *testing.T) *bun.DB {
	t.Helper()
	return testdb.NewNoFK(t)
}
