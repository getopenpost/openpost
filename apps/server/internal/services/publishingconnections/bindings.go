package publishingconnections

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/uptrace/bun"
)

func (c connection) checkCurrent(ctx context.Context, tx bun.IDB, workspaceID string) error {
	current, err := load(ctx, tx, workspaceID)
	if err != nil {
		return err
	}
	if current.ID != c.ID || current.Generation != c.Generation || current.ServerKeyFingerprint != c.ServerKeyFingerprint || !current.RevokedAt.Equal(c.RevokedAt) || !bytes.Equal(current.CredentialEncrypted, c.CredentialEncrypted) {
		return ErrConflict
	}
	return nil
}

func (c connection) match(ctx context.Context, tx bun.Tx, destinations []zernio.Destination, key string, rotating bool) ([]*models.SocialAccount, error) {
	var rows []*models.SocialAccount
	if err := tx.NewSelect().Model(&rows).Where("workspace_id = ? AND publishing_connection_id = ?", c.WorkspaceID, c.ID).For("UPDATE").Scan(ctx); err != nil {
		return nil, err
	}
	existing := make(map[string]*models.SocialAccount, len(rows))
	for _, a := range rows {
		existing[a.BackendAccountID] = a
	}
	result := make([]*models.SocialAccount, 0, len(destinations))
	seen := make(map[string]bool, len(destinations))
	for _, d := range destinations {
		if seen[d.ID] || !validDestination(d, key) {
			return nil, ErrDiscovery
		}
		seen[d.ID] = true
		a, err := c.bind(ctx, tx, existing[d.ID], d, rotating)
		if err != nil {
			return nil, err
		}
		if d.TemporarilyBlocked {
			continue
		}
		a.AccountUsername = d.Username
		a.AccountAvatarURL = d.AvatarURL
		result = append(result, a)
	}
	// A replacement credential must cover every active binding. A narrower
	// key must not silently break accounts outside the selection.
	if rotating {
		for _, a := range rows {
			if a.IsActive && !seen[a.BackendAccountID] {
				return nil, ErrConflict
			}
		}
	}
	return result, nil
}

func validDestination(d zernio.Destination, key string) bool {
	for _, value := range []string{d.ID, d.PlatformUserID, d.ProfileID, d.Username, d.AvatarURL} {
		if strings.Contains(value, key) {
			return false
		}
	}
	return capabilities.SupportsZernio(d.Platform) && d.ID != "" && d.PlatformUserID != "" && d.ProfileID != "" && d.Username != ""
}

// Keep profile scope alongside the last verified account capabilities.
// An existing destination cannot silently move to another Zernio profile.
func (c connection) bind(ctx context.Context, tx bun.Tx, a *models.SocialAccount, d zernio.Destination, rotating bool) (*models.SocialAccount, error) {
	switch {
	case a == nil:
		a = &models.SocialAccount{
			WorkspaceID: c.WorkspaceID, PublishingBackend: c.Backend, PublishingConnectionID: c.ID, BackendAccountID: d.ID,
			Platform: d.Platform, AccountID: d.PlatformUserID,
		}
	case a.Platform != d.Platform:
		return nil, ErrConflict
	case a.AccountID == d.PlatformUserID:
		if profile, err := accountProfile(*a); err != nil || profile != d.ProfileID {
			return nil, ErrConflict
		}
	case d.Platform == "youtube" && !rotating && !d.TemporarilyBlocked && !a.IsActive:
		if err := c.restoreYouTubeIdentity(ctx, tx, a, d); err != nil {
			return nil, err
		}
	default:
		return nil, ErrConflict
	}
	state := zernio.AccountState{ProfileID: d.ProfileID, FeatureAccess: d.Features}
	encoded, err := json.Marshal(state)
	if err != nil {
		return nil, err
	}
	a.CapabilityState = string(encoded)
	return a, nil
}

// Retirement clears the account profile. Only a fresh callback for the pinned
// connection profile can restore the channel ID. The saver still owns quota
// and activation, and checks the restored ID in this same transaction.
func (c connection) restoreYouTubeIdentity(ctx context.Context, tx bun.Tx, a *models.SocialAccount, d zernio.Destination) error {
	if d.ProfileID != c.ProfileID || a.AccountID != dataretention.RetiredYouTubeIdentity(c.WorkspaceID, d.PlatformUserID) {
		return ErrConflict
	}
	result, err := tx.NewUpdate().Model(a).Set("account_id = ?", d.PlatformUserID).
		WherePK().Where("workspace_id = ? AND publishing_connection_id = ? AND backend_account_id = ?", c.WorkspaceID, c.ID, d.ID).
		Where("platform = 'youtube' AND NOT is_active AND capability_state_json = '{}' AND account_id = ?", a.AccountID).Exec(ctx)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return ErrConflict
	}
	a.AccountID = d.PlatformUserID
	return nil
}

func accountProfile(a models.SocialAccount) (string, error) {
	var state zernio.AccountState
	if json.Unmarshal([]byte(a.CapabilityState), &state) != nil || state.ProfileID == "" {
		return "", ErrConflict
	}
	return state.ProfileID, nil
}
func (c connection) refreshBound(ctx context.Context, tx bun.Tx, destinations []zernio.Destination, key string) error {
	accounts, err := c.match(ctx, tx, destinations, key, true)
	if err != nil {
		return err
	}
	// Refresh readiness only after revalidating all current bindings.
	// Missing or unhealthy accounts must lose readiness even on an empty page.
	if _, err := tx.NewUpdate().Model((*models.SocialAccount)(nil)).
		Set("capability_checked_at = NULL").
		Where("publishing_connection_id = ? AND workspace_id = ? AND is_active", c.ID, c.WorkspaceID).Exec(ctx); err != nil {
		return err
	}
	for _, a := range accounts {
		if a.ID == "" || !a.IsActive {
			continue
		}
		update := tx.NewUpdate().Model((*models.SocialAccount)(nil)).
			Set("capability_checked_at = CURRENT_TIMESTAMP").Set("capability_state_json = ?", a.CapabilityState).
			Where("publishing_connection_id = ? AND workspace_id = ? AND is_active", c.ID, c.WorkspaceID).
			Where("backend_account_id = ?", a.BackendAccountID)
		update = update.Set("error_message = ''")
		if _, err := update.Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}
