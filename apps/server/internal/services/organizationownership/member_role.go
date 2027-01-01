package organizationownership

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// MemberRoleReauthAction is the reauthentication grant action that authorizes
// promoting or demoting an Organization member.
const MemberRoleReauthAction = "organization.member.role.change"

// ActionMemberRoleChanged is the identity audit action recorded when the Owner
// changes a member's Organization role. Detail holds "previous:current".
const ActionMemberRoleChanged = "organization.member_role_changed"

var (
	ErrMemberNotFound    = errors.New("organization member not found")
	ErrMemberRoleInvalid = errors.New("role must be admin or member")
	ErrOwnerRoleLocked   = errors.New("the Organization Owner role changes only through ownership transfer")
)

type ChangeMemberRoleInput struct {
	OrganizationID string
	SubjectUserID  string
	Role           string
	ReauthGrant    string
	Credential     workspaceaccess.ActorFacts
}

type MemberRoleChange struct {
	UserID  string
	Role    string
	Changed bool
}

// ChangeMemberRole promotes a member to Organization Admin or demotes an Admin
// to member. Only the current Owner may do it, from an unscoped browser
// session with recent reauthentication, the same rules ownership transfer uses.
func (s *Service) ChangeMemberRole(ctx context.Context, input ChangeMemberRoleInput) (MemberRoleChange, error) {
	input.OrganizationID = strings.TrimSpace(input.OrganizationID)
	input.SubjectUserID = strings.TrimSpace(input.SubjectUserID)
	actorUserID := strings.TrimSpace(input.Credential.UserID)
	if err := s.authorizeMemberRoleChange(ctx, input); err != nil {
		return MemberRoleChange{}, err
	}
	change := MemberRoleChange{UserID: input.SubjectUserID, Role: input.Role}
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := requireOwner(txCtx, tx, input.OrganizationID, actorUserID); err != nil {
			return err
		}
		previous, err := organizationMemberRole(txCtx, tx, input.OrganizationID, input.SubjectUserID, true)
		if err != nil {
			return err
		}
		if previous == models.OrganizationRoleOwner {
			return ErrOwnerRoleLocked
		}
		if previous == input.Role {
			return nil
		}
		if _, err := tx.NewUpdate().Model((*models.OrganizationMember)(nil)).Set("role = ?", input.Role).
			Where("organization_id = ? AND user_id = ?", input.OrganizationID, input.SubjectUserID).Exec(txCtx); err != nil {
			return err
		}
		change.Changed = true
		_, err = tx.NewInsert().Model(&models.IdentityAuditEvent{
			ID: uuid.NewString(), OrganizationID: input.OrganizationID, ActorUserID: actorUserID,
			SubjectUserID: input.SubjectUserID, Action: ActionMemberRoleChanged,
			Detail: previous + ":" + input.Role, CreatedAt: s.now(),
		}).Exec(txCtx)
		return err
	})
	if err != nil {
		return MemberRoleChange{}, err
	}
	return change, nil
}

func (s *Service) authorizeMemberRoleChange(ctx context.Context, input ChangeMemberRoleInput) error {
	if err := requireBrowserCredential(input.Credential); err != nil {
		return err
	}
	if err := s.requireOrganizationAccess(ctx, input.OrganizationID, input.Credential); err != nil {
		return err
	}
	if err := requireOwner(ctx, s.db, input.OrganizationID, input.Credential.UserID); err != nil {
		return err
	}
	if input.Role != models.OrganizationRoleAdmin && input.Role != models.OrganizationRoleMember {
		return ErrMemberRoleInvalid
	}
	previous, err := organizationMemberRole(ctx, s.db, input.OrganizationID, input.SubjectUserID, false)
	if err != nil {
		return err
	}
	if previous == models.OrganizationRoleOwner {
		return ErrOwnerRoleLocked
	}
	if s.reauth == nil {
		return ErrReauthUnavailable
	}
	if strings.TrimSpace(input.ReauthGrant) == "" {
		return ErrReauthRequired
	}
	if err := s.reauth.ConsumeReauthGrant(ctx, input.ReauthGrant, strings.TrimSpace(input.Credential.UserID), strings.TrimSpace(input.Credential.SessionID), MemberRoleReauthAction); err != nil {
		return ErrReauthRequired
	}
	return nil
}

func organizationMemberRole(ctx context.Context, db bun.IDB, organizationID, userID string, lock bool) (string, error) {
	var role string
	query := db.NewSelect().Model((*models.OrganizationMember)(nil)).Column("role").
		Where("organization_id = ? AND user_id = ?", organizationID, userID)
	if lock {
		query = query.For("UPDATE")
	}
	if err := query.Scan(ctx, &role); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrMemberNotFound
		}
		return "", err
	}
	return role, nil
}
