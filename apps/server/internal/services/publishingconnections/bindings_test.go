package publishingconnections

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/stretchr/testify/require"
)

func TestZernioReconnectRetiredYouTubeChannel(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	channel := zernio.Destination{ID: "destination", ProfileID: "p1", Platform: "youtube", PlatformUserID: "channel", Username: "creator"}
	remote.accounts[0] = channel
	require.NoError(t, s.Configure(ctx, actor, "one", "test-key", "p1", []string{"youtube", "linkedin"}))
	rows, err := s.Complete(ctx, actor, begin(t, s, actor, "youtube"))
	require.NoError(t, err)
	require.Len(t, rows, 1)
	id := rows[0].ID
	stored := func() models.SocialAccount {
		t.Helper()
		var a models.SocialAccount
		require.NoError(t, s.DB.NewSelect().Model(&a).Where("id = ?", id).Scan(ctx))
		return a
	}
	_, err = s.DB.ExecContext(ctx, "UPDATE social_accounts SET is_active = false WHERE id = ?", id)
	require.NoError(t, err)
	require.NoError(t, dataretention.RetireYouTubeAccount(ctx, s.DB, time.Now().UTC(), "one", id))
	retired := stored()
	require.Equal(t, dataretention.RetiredYouTubeIdentity("one", channel.PlatformUserID), retired.AccountID)
	require.JSONEq(t, "{}", retired.CapabilityState)

	_, err = s.Complete(ctx, actor, begin(t, s, actor, "linkedin"))
	require.NoError(t, err)
	state := begin(t, s, actor, "youtube")
	for _, invalid := range []string{"other-channel", retired.AccountID} {
		remote.accounts[0].PlatformUserID = invalid
		_, err = s.Complete(ctx, actor, state)
		require.ErrorIs(t, err, ErrConflict)
	}
	remote.accounts[0] = channel
	remote.accounts[0].ProfileID = "p2"
	_, err = s.Complete(ctx, actor, state)
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts[0] = channel
	remote.accounts[0].TemporarilyBlocked = true
	_, err = s.Complete(ctx, actor, state)
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts[0] = channel

	// A quota refusal must roll back any restoration and leave the callback retryable.
	s.Saver.SetEntitlement(entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitSocialAccounts: 1}}))
	_, err = s.Complete(ctx, actor, state)
	var limit account_saver.SocialAccountLimitError
	require.ErrorAs(t, err, &limit)
	unchanged := stored()
	require.False(t, unchanged.IsActive)
	require.Equal(t, retired.AccountID, unchanged.AccountID)
	require.JSONEq(t, "{}", unchanged.CapabilityState)

	s.Saver.SetEntitlement(entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitSocialAccounts: 2}}))
	remote.accounts[0].Username = "updated"
	remote.accounts[0].Features.Analytics = "read"
	rows, err = s.Complete(ctx, actor, state)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, id, rows[0].ID)
	restored := stored()
	require.True(t, restored.IsActive)
	require.Equal(t, channel.PlatformUserID, restored.AccountID)
	require.Equal(t, "updated", restored.AccountUsername)
	require.Equal(t, "p1", restored.BackendProfileID)
	require.JSONEq(t, `{"zernio_analytics":"read"}`, restored.CapabilityState)
}
