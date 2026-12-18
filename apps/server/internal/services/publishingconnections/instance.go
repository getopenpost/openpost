package publishingconnections

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const instanceProfilePrefix = "openpost-managed-"

// provision runs only for an authorized sign-in, never during discovery or
// callback. Profile creation uses the client's deterministic idempotency key.
// Keep remote I/O outside the workspace lock, then recheck the grant and row.
func (s Service) provision(ctx context.Context, actor workspaceaccess.ActorFacts, workspace string, before connection) (connection, error) {
	key := s.ServerKey.InstanceAPIKey
	identity, profiles, err := s.Client.Profiles(ctx, key)
	if err != nil {
		return connection{}, s.providerError(ctx, before, key, err)
	}
	if err := before.validateDiscovery(key, identity, profiles); err != nil {
		return connection{}, err
	}
	if err := authorizeConnect(ctx, s.DB, actor, workspace); err != nil {
		return connection{}, err
	}
	setup := configuration{before: before, key: key, identity: identity, profiles: profiles}
	profile, err := s.managedProfile(ctx, workspace, setup)
	if err != nil {
		return connection{}, err
	}
	verified, err := s.verifyBoundAccounts(ctx, setup)
	if err != nil {
		return connection{}, err
	}

	return s.commitManagedProfile(ctx, actor, workspace, setup, profile, verified)
}

func (s Service) commitManagedProfile(ctx context.Context, actor workspaceaccess.ActorFacts, workspace string, setup configuration, profile zernio.Profile, verified []zernio.Destination) (connection, error) {
	before, identity, key := setup.before, setup.identity, setup.key
	var c connection
	err := s.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, workspace); err != nil {
			return err
		}
		if err := authorizeConnect(ctx, tx, actor, workspace); err != nil {
			return err
		}
		current, err := loadBinding(ctx, tx, workspace, true)
		if err != nil {
			return err
		}
		if current.ID != before.ID || current.Generation != before.Generation {
			// A concurrent first login can reuse exactly the same verified binding.
			if before.ID == "" && current.matches(identity) && current.ProfileID == profile.ID {
				c = current
				_, err = s.key(c)
				return err
			}
			return ErrConflict
		}
		if err := checkProfileOwnership(ctx, tx, before.ID, profile.ID, verified); err != nil {
			return err
		}
		c = before
		if c.ID == "" {
			c = connection{
				ID: "instance:" + uuid.NewString(), WorkspaceID: workspace, Backend: backend, InstanceManaged: true,
				BackendUserID: identity.UserID, BackendWorkspaceID: identity.WorkspaceID,
				ProfileID: profile.ID, ProfileName: profile.Name, EnabledPlatforms: []string{},
			}
		}
		if err := s.store(ctx, tx, &c, key); err != nil {
			return err
		}
		return c.refreshBound(ctx, tx, verified, key)
	})
	return c, err
}

func (s Service) managedProfile(ctx context.Context, workspace string, setup configuration) (zernio.Profile, error) {
	external := instanceProfilePrefix + workspace
	for _, profile := range setup.profiles {
		if profile.ExternalID == external && (setup.before.ID == "" || setup.before.ProfileID == profile.ID) {
			return profile, nil
		}
	}
	if setup.before.ID != "" {
		return zernio.Profile{}, ErrConflict
	}
	profile, err := s.Client.CreateProfile(ctx, setup.key, "OpenPost "+workspace, external)
	if err != nil {
		return zernio.Profile{}, s.providerError(ctx, setup.before, setup.key, err)
	}
	if profile.ExternalID != external || profile.ID == "" || strings.Contains(profile.ID, setup.key) || strings.Contains(profile.Name, setup.key) {
		return zernio.Profile{}, ErrDiscovery
	}
	return profile, nil
}
