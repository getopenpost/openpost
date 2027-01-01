package publishingconnections

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/uptrace/bun"
)

type reviewedLink struct {
	link         clientLink
	binding      connection
	key          string
	destinations []zernio.Destination
	review       LinkReview
}

// Review and save both read the provider. Pin the exact identity set and
// displayed names the recipient saw, without saving any provider credentials.
func (s Service) reviewLink(ctx context.Context, browser, state string) (reviewedLink, error) {
	attempt := linkDigest(browser + "." + state)
	l, name, err := currentLink(ctx, s.DB, "", attempt)
	if err != nil {
		return reviewedLink{}, err
	}
	p := l.Pending
	if p == nil || p.Workspace != l.WorkspaceID || !slices.Contains(l.Platforms, p.Network) {
		return reviewedLink{}, ErrState
	}
	if err := s.spendLink(l, p.Network); err != nil {
		return reviewedLink{}, err
	}
	c, key, err := s.loginKey(ctx, l.issuer(), l.WorkspaceID, p.Network, false)
	if err != nil {
		return reviewedLink{}, err
	}
	if c.ID != p.Binding || c.ProfileID != p.Profile || c.Generation != p.Generation {
		return reviewedLink{}, ErrState
	}
	ds, err := s.confirm(ctx, *p, c, key)
	if err != nil {
		return reviewedLink{}, err
	}
	slices.SortFunc(ds, func(a, b zernio.Destination) int { return strings.Compare(a.ID, b.ID) })
	r := LinkReview{WorkspaceName: name, Platform: p.Network}
	identities := make([][3]string, 0, len(ds))
	for _, d := range ds {
		if d.TemporarilyBlocked || !validDestination(d, key) {
			return reviewedLink{}, ErrSelection
		}
		identities = append(identities, [3]string{d.ID, d.PlatformUserID, d.Username})
		r.Accounts = append(r.Accounts, d.Username)
	}
	bytes, err := json.Marshal(identities)
	if err != nil {
		return reviewedLink{}, err
	}
	r.Confirmation = linkDigest(attempt + "." + name + "." + string(bytes))
	return reviewedLink{l, c, key, ds, r}, nil
}

func (s Service) ReviewLink(ctx context.Context, browser, state string) (LinkReview, error) {
	r, err := s.reviewLink(ctx, browser, state)
	return r.review, err
}

func (s Service) ConfirmLink(ctx context.Context, browser, state, confirmation string) error {
	r, err := s.reviewLink(ctx, browser, state)
	if err != nil {
		return err
	}
	if confirmation != r.review.Confirmation {
		return ErrState
	}
	return s.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, r.link.WorkspaceID); err != nil {
			return err
		}
		l, name, err := currentLink(ctx, tx, "", r.link.AttemptHash)
		if err != nil {
			return err
		}
		if name != r.review.WorkspaceName || l.ID != r.link.ID {
			return ErrState
		}
		if err := r.binding.checkCurrent(ctx, tx, l.WorkspaceID); err != nil {
			return err
		}
		if err := rejectReplacements(ctx, tx, l.WorkspaceID, r.destinations); err != nil {
			return err
		}
		accounts, err := r.binding.match(ctx, tx, r.destinations, r.key, false)
		if err != nil {
			return err
		}
		if len(accounts) != len(r.destinations) {
			return ErrSelection
		}
		for _, a := range accounts {
			if a.ID != "" {
				return ErrConflict
			}
		}
		if err = s.Saver.SavePublishingAccounts(ctx, tx, l.issuer(), l.WorkspaceID, accounts); err != nil {
			return err
		}
		return l.complete(ctx, tx, accounts)
	})
}

func rejectReplacements(ctx context.Context, tx bun.Tx, workspace string, ds []zernio.Destination) error {
	ids := make([]string, 0, len(ds))
	for _, d := range ds {
		ids = append(ids, d.PlatformUserID)
	}
	exists, err := tx.NewSelect().Model((*models.SocialAccount)(nil)).
		Where("workspace_id=? AND platform=? AND account_id IN (?)", workspace, ds[0].Platform, bun.List(ids)).Exists(ctx)
	if err != nil {
		return err
	}
	if exists {
		return ErrConflict
	}
	return nil
}

func (l clientLink) complete(ctx context.Context, tx bun.Tx, accounts []*models.SocialAccount) error {
	for _, a := range accounts {
		l.AccountIDs = append(l.AccountIDs, a.ID)
	}
	ids, err := json.Marshal(l.AccountIDs)
	if err != nil {
		return err
	}
	result, err := tx.NewUpdate().Model(&l).Set("account_ids = ?::jsonb", string(ids)).
		Set("completed_at=clock_timestamp(), attempt_hash=NULL, pending=NULL, pending_until=NULL").
		WherePK().Where("attempt_hash=? AND revoked_at IS NULL AND completed_at IS NULL AND expires_at>clock_timestamp() AND pending_until>clock_timestamp()", l.AttemptHash).Exec(ctx)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return ErrState
	}
	return nil
}
