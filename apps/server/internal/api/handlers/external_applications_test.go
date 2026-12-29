package handlers

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestConnectedApplicationsBatchOnlySponsoredGrants(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := context.WithValue(t.Context(), middleware.UserIDKey, "user-1")
	seedFKInstallation(t, db)
	seedFKWorkspace(t, db, "ws-a", "", "user-1", "user-2")
	seedFKWorkspace(t, db, "ws-b", "", "user-1")
	later := time.Now().UTC().Add(time.Hour)
	_, err := db.NewInsert().Model(&models.ExternalApplication{
		ID: "app-b", ClientID: "client-b", ClientType: "public", Name: "Other",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&[]models.ExternalAppInstallation{
		{ID: "mine", ApplicationID: "app-b", SponsorUserID: "user-1", CreatedAt: later, RevokedAt: later},
		{ID: "theirs", ApplicationID: "application-1", SponsorUserID: "user-2"},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&[]models.ExternalAppWorkspaceGrant{
		{InstallationID: "installation-1", WorkspaceID: "ws-a"},
		{InstallationID: "installation-1", WorkspaceID: "ws-b", RevokedAt: later},
		{InstallationID: "theirs", WorkspaceID: "ws-b"},
	}).Exec(ctx)
	require.NoError(t, err)
	h := NewExternalApplicationHandler(externalapps.NewService(db, nil, ""), db, nil)
	counter := &countingQueryHook{}
	db.AddQueryHook(counter)
	result, err := h.listInstallations(ctx, nil)
	require.NoError(t, err)
	require.Len(t, result.Body, 2)
	require.Equal(t, "Other", result.Body[0].ApplicationName)
	require.Equal(t, "revoked", result.Body[0].Status)
	require.Equal(t, []string{}, result.Body[0].WorkspaceIDs)
	require.Equal(t, "App", result.Body[1].ApplicationName)
	require.Equal(t, []string{"ws-a"}, result.Body[1].WorkspaceIDs)
	require.LessOrEqual(t, counter.queries.Load(), int32(3))
}
