package organizationdeletion

import (
	"context"
	"database/sql"
	"errors"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/appbranding"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/services/workspacedeletion"
	"github.com/uptrace/bun"
)

const ReauthAction = "organization.delete"

type ErrorKind string

const (
	ErrorInvalid   ErrorKind = "invalid"
	ErrorAuth      ErrorKind = "auth"
	ErrorForbidden ErrorKind = "forbidden"
	ErrorNotFound  ErrorKind = "not_found"
	ErrorConflict  ErrorKind = "conflict"
)

type UseCaseError struct {
	Kind    ErrorKind
	Message string
}

func (e *UseCaseError) Error() string { return e.Message }

type Confirmation struct{ CanonicalName, CurrentPassword, ReauthGrant string }
type Blocker struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}
type Workspace struct {
	ID   string `json:"workspace_id"`
	Name string `json:"workspace_name"`
}
type Preview struct {
	OrganizationID   string                        `json:"organization_id"`
	OrganizationName string                        `json:"organization_name"`
	Workspaces       []Workspace                   `json:"workspaces"`
	BillingState     string                        `json:"billing_state"`
	PendingWork      workspacedeletion.PendingWork `json:"pending_work"`
	AccessEffects    []string                      `json:"access_effects"`
	Retained         []string                      `json:"retained"`
	IrreversibleLoss []string                      `json:"irreversible_loss"`
	RecoveryPossible bool                          `json:"recovery_possible"`
	Blockers         []Blocker                     `json:"blockers"`
}

type Service struct {
	db        *bun.DB
	auth      *auth.Service
	identity  *identity.Service
	now       func() time.Time
	decryptor workspacedeletion.AcceptURLDecryptor
}

func NewService(db *bun.DB, authService *auth.Service, identityService *identity.Service, decryptors ...workspacedeletion.AcceptURLDecryptor) *Service {
	service := &Service{db: db, auth: authService, identity: identityService, now: func() time.Time { return time.Now().UTC() }}
	if len(decryptors) > 0 {
		service.decryptor = decryptors[0]
	}
	return service
}

func (s *Service) Preview(ctx context.Context, organizationID string, actor workspaceaccess.ActorFacts) (Preview, error) {
	organization, err := s.authorizeOwner(ctx, s.db, organizationID, actor)
	if err != nil {
		return Preview{}, err
	}
	return s.preview(ctx, s.db, organization)
}

func (s *Service) CancelPendingCheckouts(ctx context.Context, organizationID string, actor workspaceaccess.ActorFacts) (int64, error) {
	if _, err := s.authorizeOwner(ctx, s.db, organizationID, actor); err != nil {
		return 0, err
	}
	var canceled int64
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockOrganization(txCtx, tx, organizationID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return &UseCaseError{Kind: ErrorNotFound, Message: "Organization not found"}
			}
			return err
		}
		if _, err := loadCurrentOwner(txCtx, tx, organizationID, actor.UserID); err != nil {
			return err
		}
		var attempts []models.BillingCheckoutAttempt
		if err := tx.NewSelect().Model(&attempts).
			Where("organization_id = ? AND status = ? AND provider_subscription_id = ''", organizationID, "created").
			Scan(txCtx); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		for _, attempt := range attempts {
			boundary := &models.BillingCheckoutCancellation{
				CheckoutAttemptID: attempt.CheckoutAttemptID, OrganizationID: organizationID,
				Provider: attempt.Provider, CanceledAt: s.now().UTC(),
			}
			if _, err := tx.NewInsert().Model(boundary).On("CONFLICT DO NOTHING").Exec(txCtx); err != nil {
				return err
			}
		}
		result, err := tx.NewUpdate().Model((*models.BillingCheckoutAttempt)(nil)).Set("status = ?", "canceled").Set("updated_at = ?", s.now()).Where("organization_id = ? AND status = ? AND provider_subscription_id = ''", organizationID, "created").Exec(txCtx)
		if err != nil {
			return err
		}
		canceled, _ = result.RowsAffected()
		return nil
	})
	return canceled, err
}

func (s *Service) Delete(ctx context.Context, organizationID string, actor workspaceaccess.ActorFacts, confirmation Confirmation) error {
	organization, err := s.authorizeOwner(ctx, s.db, organizationID, actor)
	if err != nil {
		return err
	}
	if confirmation.CanonicalName != organization.Name {
		return &UseCaseError{Kind: ErrorInvalid, Message: "Organization name confirmation does not match the canonical name"}
	}
	preview, err := s.preview(ctx, s.db, organization)
	if err != nil {
		return err
	}
	if len(preview.Blockers) > 0 {
		return &UseCaseError{Kind: ErrorConflict, Message: preview.Blockers[0].Message}
	}
	if err := s.reauthenticate(ctx, actor, confirmation); err != nil {
		return err
	}
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return s.deleteInTx(txCtx, tx, organizationID, actor.UserID, confirmation.CanonicalName)
	})
}

func (s *Service) deleteInTx(ctx context.Context, tx bun.Tx, organizationID, actorUserID, canonicalName string) error {
	// A missing Organization is reported by loadCurrentOwner.
	if err := organizationguard.LockOrganization(ctx, tx, organizationID); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	current, err := loadCurrentOwner(ctx, tx, organizationID, actorUserID)
	if err != nil {
		return err
	}
	if current.Name != canonicalName {
		return &UseCaseError{Kind: ErrorConflict, Message: "The Organization name changed; review deletion again and enter the current canonical name"}
	}
	preview, err := s.preview(ctx, tx, current)
	if err != nil {
		return err
	}
	if len(preview.Blockers) > 0 {
		return &UseCaseError{Kind: ErrorConflict, Message: preview.Blockers[0].Message}
	}
	workspaceIDs := workspaceIDs(preview.Workspaces)
	if _, _, err := PrepareBoundaryDeletion(ctx, tx, current.ID, workspaceIDs); err != nil {
		return err
	}
	event := &models.OrganizationLifecycleAuditEvent{ID: uuid.NewString(), OrganizationID: current.ID, OrganizationName: current.Name, WorkspaceCount: len(workspaceIDs), BillingState: preview.BillingState, ActorUserID: actorUserID, Action: "organization.deleted", CreatedAt: s.now()}
	if _, err := tx.NewInsert().Model(event).Exec(ctx); err != nil {
		return err
	}
	if err := workspacedeletion.DeleteWorkspaceData(ctx, tx, workspaceIDs, s.decryptor); err != nil {
		return err
	}
	if err := DeleteOrganizationData(ctx, tx, current.ID); err != nil {
		return err
	}
	result, err := tx.NewDelete().Model((*models.Organization)(nil)).Where("id = ?", current.ID).Exec(ctx)
	if err != nil {
		return err
	}
	if count, _ := result.RowsAffected(); count != 1 {
		return &UseCaseError{Kind: ErrorConflict, Message: "Organization changed; review deletion again"}
	}
	return nil
}

func workspaceIDs(workspaces []Workspace) []string {
	ids := make([]string, 0, len(workspaces))
	for _, workspace := range workspaces {
		ids = append(ids, workspace.ID)
	}
	return ids
}

// DeleteOrganizationInTx locks organizationID, inventories its current
// Workspaces under the lock, and removes the Organization and its Workspaces
// inside an existing transaction. It returns the collected object keys and
// enqueued storage-cleanup job IDs so callers can attempt immediate blob
// deletion after commit.
func DeleteOrganizationInTx(
	ctx context.Context,
	tx bun.Tx,
	organizationID string,
	decryptors ...workspacedeletion.AcceptURLDecryptor,
) ([]string, []string, error) {
	if err := organizationguard.LockOrganization(ctx, tx, organizationID); err != nil {
		return nil, nil, err
	}
	var workspaces []models.Workspace
	if err := tx.NewSelect().Model(&workspaces).Column("id").Where("organization_id = ?", organizationID).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, err
	}
	ids := make([]string, 0, len(workspaces))
	for _, workspace := range workspaces {
		ids = append(ids, workspace.ID)
	}
	keys, jobIDs, err := PrepareBoundaryDeletion(ctx, tx, organizationID, ids)
	if err != nil {
		return nil, nil, err
	}
	if len(ids) > 0 {
		if err := workspacedeletion.DeleteWorkspaceData(ctx, tx, ids, decryptors...); err != nil {
			return nil, nil, err
		}
	}
	if err := DeleteOrganizationData(ctx, tx, organizationID); err != nil {
		return nil, nil, err
	}
	if _, err := tx.NewDelete().Model((*models.Organization)(nil)).Where("id = ?", organizationID).Exec(ctx); err != nil {
		return nil, nil, err
	}
	return keys, jobIDs, nil
}

// PrepareBoundaryDeletion inventories workspace media, branding, and theme
// asset object keys for organizationID and enqueues durable storage cleanup
// jobs inside tx.
func PrepareBoundaryDeletion(ctx context.Context, tx bun.Tx, organizationID string, workspaceIDs []string) ([]string, []string, error) {
	keys, err := workspacedeletion.StoredObjectKeys(ctx, tx, workspaceIDs)
	if err != nil {
		return nil, nil, err
	}
	brandingKeys, err := appbranding.StoredObjectKeys(ctx, tx, organizationID)
	if err != nil {
		return nil, nil, err
	}
	keys = append(keys, brandingKeys...)
	var themeAssets []struct {
		ObjectKey       string `bun:"object_key"`
		NativeObjectKey string `bun:"native_object_key"`
	}
	if err := tx.NewSelect().Table("organization_theme_assets").
		Column("object_key", "native_object_key").
		Where("organization_id = ?", organizationID).
		Scan(ctx, &themeAssets); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, err
	}
	for _, asset := range themeAssets {
		for _, key := range []string{asset.ObjectKey, asset.NativeObjectKey} {
			if validThemeCleanupObjectKey(organizationID, key) {
				keys = append(keys, key)
			}
		}
	}
	jobIDs, err := workspacedeletion.EnqueueStorageCleanup(ctx, tx, keys)
	if err != nil {
		return nil, nil, err
	}
	return keys, jobIDs, nil
}

func validThemeCleanupObjectKey(organizationID, objectKey string) bool {
	objectKey = strings.TrimSpace(objectKey)
	prefix := path.Join("theme-assets", strings.TrimSpace(organizationID)) + "/"
	return len(objectKey) > len(prefix) && path.Clean(objectKey) == objectKey && strings.HasPrefix(objectKey, prefix)
}

// DeleteOrganizationData removes what the Organization's foreign keys do not:
// jobs that name it, ownership transfer notifications, and theme asset links
// that protect their assets (ON DELETE RESTRICT). Credentials and CLI sessions
// scoped to its Workspaces cascade with them.
func DeleteOrganizationData(ctx context.Context, tx bun.Tx, organizationID string) error {
	var transferIDs []string
	if err := tx.NewSelect().Model((*models.OrganizationOwnershipTransfer)(nil)).Column("id").Where("organization_id = ?", organizationID).Scan(ctx, &transferIDs); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	jobReferences := []string{organizationID}
	dedupKeys := make([]string, 0, len(transferIDs))
	for _, transferID := range transferIDs {
		jobReferences = append(jobReferences, transferID, "/ownership-transfer?id="+transferID)
		dedupKeys = append(dedupKeys, "ownership-transfer:"+transferID)
	}
	if len(dedupKeys) > 0 {
		if _, err := tx.NewDelete().Model((*models.UserNotification)(nil)).Where("dedup_key IN (?)", bun.List(dedupKeys)).Exec(ctx); err != nil {
			return err
		}
	}
	billingReferences, err := workspacedeletion.OrganizationBillingReferences(ctx, tx, organizationID)
	if err != nil {
		return err
	}
	if err := workspacedeletion.DeleteJobsReferencing(ctx, tx, append(jobReferences, billingReferences...)); err != nil {
		return err
	}
	for _, statement := range []string{
		`DELETE FROM organization_theme_draft_assets WHERE theme_id IN (SELECT id FROM organization_themes WHERE organization_id = ?0)`,
		`DELETE FROM organization_theme_revision_assets WHERE theme_id IN (SELECT id FROM organization_themes WHERE organization_id = ?0)`,
	} {
		if _, err := tx.NewRaw(statement, organizationID).Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}

type organizationDB interface {
	NewSelect() *bun.SelectQuery
	NewRaw(query string, args ...any) *bun.RawQuery
}

func (s *Service) preview(ctx context.Context, db organizationDB, organization *models.Organization) (Preview, error) {
	workspaces, ids, err := loadOrganizationWorkspaces(ctx, db, organization.ID)
	if err != nil {
		return Preview{}, err
	}
	billingReferences, err := workspacedeletion.OrganizationBillingReferences(ctx, db, organization.ID)
	if err != nil {
		return Preview{}, err
	}
	pending, err := workspacedeletion.InspectPendingWorkWithReferences(ctx, db, ids, billingReferences, s.decryptor)
	if err != nil {
		return Preview{}, err
	}
	state, err := loadOrganizationPreviewState(ctx, db, organization.ID, s.now())
	if err != nil {
		return Preview{}, err
	}
	billingState := "none"
	if state.HasBillingSubscription {
		billingState = strings.ToLower(strings.TrimSpace(state.BillingStatus))
		if billingState == "" {
			billingState = "unknown"
		}
	}
	blockers := deletionBlockers(billingState, state.PendingCheckout, state.PendingTransfer, pending)
	return Preview{OrganizationID: organization.ID, OrganizationName: organization.Name, Workspaces: workspaces, BillingState: billingState, PendingWork: pending,
		AccessEffects:    []string{"organization_memberships", "workspace_memberships", "organization_credentials"},
		Retained:         []string{"required_audit_evidence", "required_billing_evidence"},
		IrreversibleLoss: []string{"workspaces", "content", "connected_accounts", "media", "settings"},
		RecoveryPossible: false, Blockers: blockers}, nil
}

type organizationPreviewState struct {
	HasBillingSubscription bool   `bun:"has_billing_subscription"`
	BillingStatus          string `bun:"billing_status"`
	PendingCheckout        bool   `bun:"pending_checkout"`
	PendingTransfer        bool   `bun:"pending_transfer"`
}

func loadOrganizationPreviewState(ctx context.Context, db organizationDB, organizationID string, now time.Time) (organizationPreviewState, error) {
	var state organizationPreviewState
	err := db.NewRaw(`SELECT
			EXISTS (SELECT 1 FROM billing_subscriptions WHERE organization_id = ?0) AS has_billing_subscription,
			COALESCE((SELECT status FROM billing_subscriptions WHERE organization_id = ?0 LIMIT 1), '') AS billing_status,
			EXISTS (SELECT 1 FROM billing_checkout_attempts WHERE organization_id = ?0 AND LOWER(status) != 'canceled') AS pending_checkout,
			EXISTS (SELECT 1 FROM organization_ownership_transfers WHERE organization_id = ?0 AND status = 'pending' AND expires_at > ?1) AS pending_transfer`,
		organizationID, now,
	).Scan(ctx, &state)
	return state, err
}

func loadOrganizationWorkspaces(ctx context.Context, db organizationDB, organizationID string) ([]Workspace, []string, error) {
	var rows []models.Workspace
	if err := db.NewSelect().Model(&rows).Where("organization_id = ?", organizationID).Order("name ASC", "id ASC").Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, err
	}
	workspaces := make([]Workspace, 0, len(rows))
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		workspaces = append(workspaces, Workspace{ID: row.ID, Name: row.Name})
		ids = append(ids, row.ID)
	}
	return workspaces, ids, nil
}

func deletionBlockers(billingState string, pendingCheckout, pendingTransfer bool, pending workspacedeletion.PendingWork) []Blocker {
	blockers := []Blocker{}
	if billingState != "none" && billingState != "canceled" {
		blockers = append(blockers, Blocker{Code: "active_billing", Message: "Resolve the Paddle subscription and wait for Paddle to confirm a canceled state before deleting this Organization"})
	}
	if pendingCheckout {
		blockers = append(blockers, Blocker{Code: "pending_billing_checkout", Message: "Resolve the pending Paddle checkout before deleting this Organization"})
	}
	if pendingTransfer {
		blockers = append(blockers, Blocker{Code: "pending_ownership_transfer", Message: "Revoke or complete the pending ownership transfer before deleting this Organization"})
	}
	if pending.ProviderWrites > 0 || pending.Jobs > 0 {
		blockers = append(blockers, Blocker{Code: "pending_external_writes", Message: "Wait for publishing and provider actions to finish or resolve them before deleting this Organization"})
	}
	if pending.CleanupJobs > 0 {
		blockers = append(blockers, Blocker{Code: "pending_cleanup", Message: "Wait for active cleanup jobs to finish before deleting this Organization"})
	}
	return blockers
}

func (s *Service) authorizeOwner(ctx context.Context, db organizationDB, organizationID string, actor workspaceaccess.ActorFacts) (*models.Organization, error) {
	if strings.TrimSpace(actor.CredentialWorkspaceID) != "" || actor.ExternalInstallationID != "" {
		return nil, &UseCaseError{Kind: ErrorForbidden, Message: "workspace-bound tokens cannot access organization-level resources"}
	}
	var organization models.Organization
	if err := db.NewSelect().Model(&organization).Where("id = ?", strings.TrimSpace(organizationID)).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, &UseCaseError{Kind: ErrorNotFound, Message: "Organization not found"}
		}
		return nil, err
	}
	decision, err := identity.EvaluateOrganizationAccess(ctx, s.db, organization.ID, actor.UserID, actor.SessionID, actor.TokenID)
	if err != nil {
		return nil, err
	}
	if !decision.Allowed {
		return nil, &UseCaseError{Kind: ErrorForbidden, Message: "organization SSO authentication is required"}
	}
	count, err := db.NewSelect().Model((*models.OrganizationMember)(nil)).Where("organization_id = ? AND user_id = ? AND role = ?", organization.ID, actor.UserID, models.OrganizationRoleOwner).Count(ctx)
	if err != nil {
		return nil, err
	}
	if count != 1 {
		return nil, &UseCaseError{Kind: ErrorForbidden, Message: "Organization Owner role required"}
	}
	return &organization, nil
}

func loadCurrentOwner(ctx context.Context, db organizationDB, organizationID, userID string) (*models.Organization, error) {
	var organization models.Organization
	if err := db.NewSelect().Model(&organization).Where("id = ?", organizationID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, &UseCaseError{Kind: ErrorNotFound, Message: "Organization not found"}
		}
		return nil, err
	}
	count, err := db.NewSelect().Model((*models.OrganizationMember)(nil)).Where("organization_id = ? AND user_id = ? AND role = ?", organizationID, userID, models.OrganizationRoleOwner).Count(ctx)
	if err != nil {
		return nil, err
	}
	if count != 1 {
		return nil, &UseCaseError{Kind: ErrorForbidden, Message: "Organization Owner role required"}
	}
	return &organization, nil
}

func (s *Service) reauthenticate(ctx context.Context, actor workspaceaccess.ActorFacts, confirmation Confirmation) error {
	var user models.User
	if err := s.db.NewSelect().Model(&user).Where("id = ?", actor.UserID).Scan(ctx); err != nil {
		return &UseCaseError{Kind: ErrorAuth, Message: "account not found"}
	}
	if s.identity != nil && strings.TrimSpace(confirmation.ReauthGrant) != "" {
		if err := s.identity.ConsumeReauthGrant(ctx, confirmation.ReauthGrant, actor.UserID, actor.SessionID, ReauthAction); err == nil {
			return nil
		}
		return &UseCaseError{Kind: ErrorAuth, Message: "recent reauthentication is required"}
	}
	passwordAllowed := true
	if s.identity != nil {
		allowed, err := s.identity.PasswordCredentialAllowed(ctx, actor.UserID)
		if err != nil {
			return err
		}
		passwordAllowed = allowed
	}
	if passwordAllowed && s.auth != nil && s.auth.CheckPassword(confirmation.CurrentPassword, user.PasswordHash) {
		return nil
	}
	if strings.TrimSpace(confirmation.CurrentPassword) == "" && strings.TrimSpace(confirmation.ReauthGrant) == "" {
		return &UseCaseError{Kind: ErrorInvalid, Message: "a current password or one-time reauthentication grant is required"}
	}
	return &UseCaseError{Kind: ErrorAuth, Message: "recent reauthentication is required"}
}
