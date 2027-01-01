package handlers

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/auditprojection"
	authservice "github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/organizationdeletion"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/setupprojection"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/services/workspacedeletion"
	"github.com/openpost/backend/internal/services/workspaceprovisioning"
	"github.com/openpost/backend/internal/services/workspaceteam"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/uptrace/bun"
)

type WorkspaceHandler struct {
	db                   *bun.DB
	auth                 middleware.Authenticator
	entitlement          entitlements.Service
	telemetry            telemetry.Recorder
	notifications        *notifications.Service
	team                 *workspaceteam.Service
	setup                *setupprojection.Service
	audit                *auditprojection.Service
	deletion             *workspacedeletion.Service
	organizationDeletion *organizationdeletion.Service
	frontendURL          string
	inviteLimiter        *ratelimit.Limiter
}

const (
	workspaceInvitationCreateLimit = 20
)

func NewWorkspaceHandler(db *bun.DB, authenticator middleware.Authenticator, entitlement ...entitlements.Service) *WorkspaceHandler {
	entitlementService := entitlements.Service(entitlements.NewSelfHostedService())
	if len(entitlement) > 0 && entitlement[0] != nil {
		entitlementService = entitlement[0]
	}
	return &WorkspaceHandler{
		db: db, auth: authenticator, entitlement: entitlementService,
		team:          workspaceteam.NewService(db, entitlementService, nil),
		setup:         setupprojection.NewService(db),
		audit:         auditprojection.NewService(db),
		inviteLimiter: ratelimit.NewShared(db),
	}
}

func (h *WorkspaceHandler) SetFrontendURL(frontendURL string) {
	h.frontendURL = strings.TrimRight(strings.TrimSpace(frontendURL), "/")
}

func (h *WorkspaceHandler) SetTelemetry(recorder telemetry.Recorder) {
	h.telemetry = recorder
}

func (h *WorkspaceHandler) SetNotificationService(service *notifications.Service) {
	h.notifications = service
	h.team = workspaceteam.NewService(h.db, h.entitlement, service)
}

func (h *WorkspaceHandler) SetSensitiveActionServices(authService *authservice.Service, identityService *identity.Service, decryptors ...workspacedeletion.AcceptURLDecryptor) {
	h.deletion = workspacedeletion.NewService(h.db, authService, identityService, decryptors...)
	h.organizationDeletion = organizationdeletion.NewService(h.db, authService, identityService, decryptors...)
}

type CreateWorkspaceInput struct {
	IdempotencyKey string `header:"Idempotency-Key" maxLength:"200" doc:"Reuse this key with the same request to retry workspace creation for this user within 24 hours."`
	Body           struct {
		Name           string `json:"name" minLength:"1" maxLength:"100" doc:"Workspace name"`
		OrganizationID string `json:"organization_id,omitempty" doc:"Organization ID. Omit to use the signed-in owner's active subscribed organization when available, or create a personal organization."`
	}
}

type CreateWorkspaceOutput struct {
	Body struct {
		WorkspaceID        string `json:"id"`
		OrganizationID     string `json:"organization_id"`
		WorkspaceName      string `json:"name"`
		WorkspaceCreatedAt string `json:"created_at"`
	}
}

type WorkspaceResponse struct {
	WorkspaceID          string `json:"id"`
	OrganizationID       string `json:"organization_id"`
	OrganizationName     string `json:"organization_name"`
	WorkspaceName        string `json:"name"`
	AvatarURL            string `json:"avatar_url"`
	Color                string `json:"color"`
	WorkspaceCreatedAt   string `json:"created_at"`
	Role                 string `json:"role" enum:"admin,editor,approver,viewer" doc:"Current user's workspace role"`
	OrganizationRole     string `json:"organization_role" enum:"owner,admin,member" doc:"Current user's role in the workspace's Organization"`
	CanEdit              bool   `json:"can_edit" doc:"Whether the current user can change workspace content"`
	CanConnect           bool   `json:"can_connect" doc:"Whether the current user can connect or reconnect social accounts"`
	ClientReviewsEnabled bool   `json:"client_reviews_enabled,omitempty" doc:"Whether this deployment accepts new client review requests"`
	CanApprove           bool   `json:"can_approve" doc:"Whether the current user can decide an assigned publication review"`
	ReviewOnlyAccess     bool   `json:"review_only_access" doc:"Whether the current user is an approver limited to posts sent to them for review plus scheduled and published posts. Everything else in the workspace is refused."`
	PlanRequired         bool   `json:"plan_required,omitempty" doc:"Hosted only: this workspace has no plan, so its owner chooses one before anyone works in it"`
	SSORequired          bool   `json:"sso_required" doc:"Whether this workspace requires organization SSO"`
	SSOAuthenticated     bool   `json:"sso_authenticated" doc:"Whether the current credential satisfies organization SSO"`
	SSOProviderID        string `json:"sso_provider_id,omitempty" doc:"Identity provider required for this workspace"`
	SSOProviderName      string `json:"sso_provider_name,omitempty" doc:"Identity provider name required for this workspace"`
	SSOIdentityLinked    bool   `json:"sso_identity_linked" doc:"Whether the required provider is explicitly linked to this user"`
}

type ListWorkspacesOutput struct {
	Body []WorkspaceResponse
}

type WorkspaceSetupStepResponse struct {
	ID        string `json:"id" enum:"workspace,destination,composition,publication" doc:"Setup step derived from Workspace state"`
	Completed bool   `json:"completed" doc:"Whether the authoritative product state completes this step"`
}

type WorkspaceSetupResponse struct {
	Visible        bool                         `json:"visible" doc:"Whether the current user has an applicable, authorized incomplete setup step"`
	Activated      bool                         `json:"activated" doc:"Whether the Workspace has a connected destination and a scheduled or submitted Publication"`
	CompletedSteps int                          `json:"completed_steps" doc:"Number of completed setup steps"`
	TotalSteps     int                          `json:"total_steps" doc:"Number of applicable setup steps"`
	NextStep       string                       `json:"next_step,omitempty" enum:"workspace,destination,composition,publication" doc:"First incomplete setup step available to the current user"`
	NextAction     string                       `json:"next_action,omitempty" enum:"name_workspace,connect_destination,create_publication" doc:"Authorized action for the next setup step"`
	ActionHref     string                       `json:"action_href,omitempty" doc:"Safe same-origin application route for the next setup action"`
	Steps          []WorkspaceSetupStepResponse `json:"steps" doc:"Ordered authoritative setup progress applicable to the current user's role and deployment"`
}

type GetWorkspaceSetupInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
}

type GetWorkspaceSetupOutput struct {
	Body WorkspaceSetupResponse
}

type StartWorkspaceCompositionInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
	Body   struct {
		Signal    string `json:"signal" enum:"text,media,content_mode" doc:"Meaningful composer interaction category"`
		OriginKey string `json:"origin_key" minLength:"16" maxLength:"100" doc:"Opaque browser-generated key used to reconcile an uncertain claim response"`
	}
}

type StartWorkspaceCompositionResponse struct {
	Claimed bool `json:"claimed" doc:"Whether this request recorded the Workspace's first meaningful composition"`
}

type StartWorkspaceCompositionOutput struct {
	Body StartWorkspaceCompositionResponse
}

type DeleteWorkspaceInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
	Body   struct {
		ConfirmName     string `json:"confirm_name" minLength:"1" doc:"Exact canonical Workspace name"`
		CurrentPassword string `json:"current_password,omitempty" doc:"Current account password"`
		ReauthGrant     string `json:"reauth_grant,omitempty" doc:"One-time grant for workspace.delete"`
	}
}

type DeleteWorkspaceOutput struct {
	Body struct {
		Deleted bool `json:"deleted"`
	}
}

type WorkspaceDeletionBlocker struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type WorkspaceDeletionPreview struct {
	WorkspaceID      string                     `json:"workspace_id"`
	WorkspaceName    string                     `json:"workspace_name"`
	Removed          []string                   `json:"removed" enum:"access,content,connected_assets"`
	Retained         []string                   `json:"retained" enum:"required_records"`
	RecoveryPossible bool                       `json:"recovery_possible"`
	Blockers         []WorkspaceDeletionBlocker `json:"blockers"`
}

type GetWorkspaceDeletionPreviewInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
}

type GetWorkspaceDeletionPreviewOutput struct {
	Body WorkspaceDeletionPreview
}

type OrganizationDeletionInput struct {
	PathID string `path:"id" doc:"Organization ID"`
	Body   struct {
		ConfirmName     string `json:"confirm_name" minLength:"1" doc:"Exact canonical Organization name"`
		CurrentPassword string `json:"current_password,omitempty" doc:"Current account password"`
		ReauthGrant     string `json:"reauth_grant,omitempty" doc:"One-time grant for organization.delete"`
	}
}

type OrganizationDeletionOutput struct {
	Body struct {
		Deleted bool `json:"deleted"`
	}
}
type OrganizationDeletionPreviewInput struct {
	PathID string `path:"id" doc:"Organization ID"`
}
type OrganizationDeletionWorkspace struct {
	WorkspaceID   string `json:"workspace_id"`
	WorkspaceName string `json:"workspace_name"`
}
type OrganizationDeletionPendingWork struct {
	PendingProviderWrites int `json:"pending_provider_writes"`
	PendingJobs           int `json:"pending_jobs"`
	PendingCleanupJobs    int `json:"pending_cleanup_jobs"`
}
type OrganizationDeletionPreview struct {
	OrganizationID   string                          `json:"organization_id"`
	OrganizationName string                          `json:"organization_name"`
	Workspaces       []OrganizationDeletionWorkspace `json:"workspaces"`
	BillingState     string                          `json:"billing_state" doc:"Latest local Paddle subscription state, or none"`
	PendingWork      OrganizationDeletionPendingWork `json:"pending_work"`
	AccessEffects    []string                        `json:"access_effects" enum:"organization_memberships,workspace_memberships,organization_credentials"`
	Retained         []string                        `json:"retained" enum:"required_audit_evidence,required_billing_evidence"`
	IrreversibleLoss []string                        `json:"irreversible_loss" enum:"workspaces,content,connected_accounts,media,settings"`
	RecoveryPossible bool                            `json:"recovery_possible"`
	Blockers         []WorkspaceDeletionBlocker      `json:"blockers"`
}
type OrganizationDeletionPreviewOutput struct{ Body OrganizationDeletionPreview }
type CancelOrganizationCheckoutAttemptsInput struct {
	PathID string `path:"id" doc:"Organization ID"`
}
type CancelOrganizationCheckoutAttemptsOutput struct {
	Body struct {
		Canceled int64 `json:"canceled"`
	}
}

type OrganizationResponse struct {
	ID        string `json:"id" doc:"Organization ID"`
	Name      string `json:"name" doc:"Organization name"`
	Role      string `json:"role" doc:"Current user's organization role"`
	CreatedAt string `json:"created_at" doc:"Organization creation time"`
}

type ListOrganizationsOutput struct {
	Body []OrganizationResponse
}

type OrganizationTeamInput struct {
	PathID string `path:"id" doc:"Organization ID"`
}

type OrganizationMemberResponse struct {
	UserID      string `json:"user_id" doc:"User ID"`
	Email       string `json:"email" doc:"User email"`
	DisplayName string `json:"display_name" doc:"User display name; empty when the user has not set one"`
	Role        string `json:"role" enum:"owner,admin,member" doc:"Organization role"`
}

type OrganizationTeamOutput struct {
	Body struct {
		Members      []OrganizationMemberResponse `json:"members"`
		CurrentSeats int64                        `json:"current_seats"`
	}
}

type WorkspaceMemberResponse struct {
	UserID        string  `json:"user_id" doc:"User ID"`
	Email         string  `json:"email" doc:"User email"`
	DisplayName   string  `json:"display_name" doc:"User display name; empty when the user has not set one"`
	AvatarURL     string  `json:"avatar_url" doc:"Profile avatar URL; empty when the user has none"`
	Role          string  `json:"role" enum:"admin,editor,approver,viewer" doc:"Workspace role"`
	Status        string  `json:"status" enum:"active,inactive" doc:"Workspace access state"`
	CreatedAt     string  `json:"created_at" doc:"When access was first granted"`
	UpdatedAt     string  `json:"updated_at" doc:"When access last changed"`
	DeactivatedAt *string `json:"deactivated_at,omitempty" doc:"When access was temporarily deactivated"`
}

type WorkspaceInvitationResponse struct {
	ID                     string  `json:"id" doc:"Invitation ID"`
	WorkspaceID            string  `json:"workspace_id" doc:"Workspace ID"`
	Email                  string  `json:"email" doc:"Invited email"`
	Role                   string  `json:"role" doc:"Workspace role to grant"`
	InvitedByUserID        string  `json:"invited_by_user_id" doc:"Inviting user ID"`
	AcceptedByUserID       *string `json:"accepted_by_user_id,omitempty" doc:"Accepting user ID"`
	AcceptURL              string  `json:"accept_url,omitempty" doc:"Browser URL that accepts the invitation"`
	ExpiresAt              string  `json:"expires_at" doc:"Invitation expiry time"`
	AcceptedAt             *string `json:"accepted_at,omitempty" doc:"When the invitation was accepted"`
	RevokedAt              *string `json:"revoked_at,omitempty" doc:"When the invitation was revoked"`
	LastSentAt             string  `json:"last_sent_at" doc:"When the invitation was most recently sent"`
	EmailDeliveryStatus    string  `json:"email_delivery_status" enum:"created,queued,sent,delivered,failed,unavailable" doc:"Truthful transport outcome for the latest Transactional invitation email. Sent means provider accepted; Delivered requires an authenticated callback."`
	EmailDeliveryUpdatedAt *string `json:"email_delivery_updated_at,omitempty" doc:"Provider callback time for the latest terminal delivery outcome"`
	Status                 string  `json:"status" enum:"created,queued,sent,delivered,delivery_failed,delivery_unavailable,expired,revoked,accepted" doc:"Current invitation lifecycle, with terminal invitation state taking precedence over email delivery state"`
	CreatedAt              string  `json:"created_at" doc:"Invitation creation time"`
}

type WorkspaceTeamOutput struct {
	Body struct {
		Members      []WorkspaceMemberResponse     `json:"members"`
		Invitations  []WorkspaceInvitationResponse `json:"invitations"`
		CurrentSeats int64                         `json:"current_seats"`
		CanManage    bool                          `json:"can_manage" doc:"Whether the current user may administer workspace access"`
	}
}

type WorkspaceTeamInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
	Query  string `query:"q" maxLength:"200" doc:"Case-insensitive member or invitation email search"`
	Role   string `query:"role" enum:"all,admin,editor,approver,viewer" default:"all" doc:"Filter by role"`
	Status string `query:"status" enum:"all,active,inactive,pending,created,queued,sent,delivered,delivery_failed,delivery_unavailable,expired,revoked,accepted" default:"all" doc:"Filter by member access or exact invitation lifecycle state"`
}

type CreateWorkspaceInvitationInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
	Body   struct {
		Email string `json:"email" format:"email" doc:"Email address to invite"`
		Role  string `json:"role" enum:"admin,editor,approver,viewer" doc:"Workspace role to grant"`
	}
}

type CreateWorkspaceInvitationOutput struct {
	Body WorkspaceInvitationResponse
}

type RevokeWorkspaceInvitationInput struct {
	PathID       string `path:"id" doc:"Workspace ID"`
	InvitationID string `path:"invitation_id" doc:"Invitation ID"`
}

type RevokeWorkspaceInvitationOutput struct {
	Body struct {
		Revoked bool `json:"revoked"`
	}
}

type ResendWorkspaceInvitationInput struct {
	PathID       string `path:"id" doc:"Workspace ID"`
	InvitationID string `path:"invitation_id" doc:"Invitation ID"`
}

type ResendWorkspaceInvitationOutput struct {
	Body WorkspaceInvitationResponse
}

type UpdateWorkspaceMemberInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
	UserID string `path:"user_id" doc:"Workspace member user ID"`
	Body   struct {
		Role   string `json:"role,omitempty" enum:"admin,editor,approver,viewer" doc:"Replacement workspace role"`
		Status string `json:"status,omitempty" enum:"active,inactive" doc:"Replacement workspace access state"`
	}
}

type UpdateWorkspaceMemberOutput struct {
	Body WorkspaceMemberResponse
}

type RemoveWorkspaceMemberInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
	UserID string `path:"user_id" doc:"Workspace member user ID"`
}

type RemoveWorkspaceMemberOutput struct {
	Body struct {
		Removed bool `json:"removed"`
	}
}

type WorkspaceAccessAuditInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
	Limit  int    `query:"limit" minimum:"1" maximum:"200" default:"50" doc:"Maximum events to return"`
}

type WorkspaceAccessAuditResponse struct {
	ID             string `json:"id"`
	WorkspaceID    string `json:"workspace_id"`
	ActorUserID    string `json:"actor_user_id,omitempty"`
	SubjectUserID  string `json:"subject_user_id,omitempty"`
	InvitationID   string `json:"invitation_id,omitempty"`
	SubjectEmail   string `json:"subject_email,omitempty"`
	Action         string `json:"action"`
	PreviousRole   string `json:"previous_role,omitempty"`
	Role           string `json:"role,omitempty"`
	PreviousStatus string `json:"previous_status,omitempty"`
	Status         string `json:"status,omitempty"`
	CreatedAt      string `json:"created_at"`
}

type WorkspaceAccessAuditOutput struct {
	Body []WorkspaceAccessAuditResponse
}

type AcceptWorkspaceInvitationInput struct {
	Body struct {
		Token string `json:"token" minLength:"16" doc:"Raw invitation token"`
	}
}

type AcceptWorkspaceInvitationByIDInput struct {
	PathID string `path:"id" doc:"Invitation ID shown to the invited signed-in user"`
}

type AcceptWorkspaceInvitationOutput struct {
	Body struct {
		WorkspaceID   string `json:"workspace_id"`
		WorkspaceName string `json:"workspace_name" doc:"Name of the joined workspace"`
		Role          string `json:"role"`
		Accepted      bool   `json:"accepted"`
	}
}

type WorkspaceInvitationPreviewInput struct {
	Token string `query:"token" minLength:"16" doc:"Raw invitation token from the invitation link"`
}

type WorkspaceInvitationPreviewByIDInput struct {
	PathID string `path:"id" doc:"Invitation ID shown to the invited signed-in user"`
}

// WorkspaceInvitationPreviewResponse is what the holder of an invitation link
// may see before signing in: the workspace, who invited them, and the address
// the invitation belongs to.
type WorkspaceInvitationPreviewResponse struct {
	WorkspaceName string `json:"workspace_name" doc:"Workspace the invitation joins"`
	InviterName   string `json:"inviter_name" doc:"Display name, username, or email of the person who sent the invitation"`
	Email         string `json:"email" doc:"Email address the invitation belongs to"`
	Role          string `json:"role" doc:"Workspace role granted on acceptance"`
	Status        string `json:"status" enum:"pending,accepted,revoked,expired" doc:"Whether the invitation can still be accepted"`
}

type WorkspaceInvitationPreviewOutput struct {
	Body WorkspaceInvitationPreviewResponse
}

const createWorkspaceOperation = "create-workspace"

func (h *WorkspaceHandler) CreateWorkspace(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID:   createWorkspaceOperation,
		Method:        http.MethodPost,
		Path:          "/workspaces",
		Summary:       "Create a new workspace",
		Tags:          []string{tagWorkspaces},
		DefaultStatus: http.StatusOK,
		Middlewares:   huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:        []int{400, 402, 403, 409, 500},
	}, h.createWorkspace)
}

func (h *WorkspaceHandler) createWorkspace(ctx context.Context, input *CreateWorkspaceInput) (*CreateWorkspaceOutput, error) {
	userID := middleware.GetUserID(ctx)
	if middleware.GetWorkspaceID(ctx) != "" {
		return nil, huma.Error403Forbidden(errWorkspaceAccessDenied)
	}
	create := func(ctx context.Context, tx bun.Tx) (*CreateWorkspaceOutput, error) {
		return h.provisionWorkspace(ctx, tx, userID, input)
	}
	key := strings.TrimSpace(input.IdempotencyKey)
	if key == "" {
		var output *CreateWorkspaceOutput
		err := h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			var err error
			output, err = create(ctx, tx)
			return err
		})
		if err != nil {
			return nil, workspaceCreationError(err)
		}
		return output, nil
	}

	// Claim before resolving the default organization or checking remaining quota.
	// Either may have changed because the first attempt succeeded.
	hash, err := idempotency.Hash(input.Body)
	if err != nil {
		return nil, workspaceCreationError(err)
	}
	result, err := idempotency.ExecuteWithIdentity(ctx, h.db, idempotency.Request{
		PrincipalID: "user:" + userID, WorkspaceID: idempotency.PrincipalScope,
		OperationID: createWorkspaceOperation, Key: key, RequestHash: hash,
	}, create, func(output *CreateWorkspaceOutput) (string, string) {
		return output.Body.WorkspaceID, ""
	})
	if err != nil {
		return nil, workspaceCreationError(err)
	}
	if result.Replayed {
		if err := h.requireOrganizationAdmin(ctx, result.Value.Body.OrganizationID, userID); err != nil {
			return nil, err
		}
		if err := requireWorkspaceLevel(ctx, h.db, result.Value.Body.WorkspaceID, userID, workspaceaccess.LevelRead); err != nil {
			return nil, err
		}
	}
	return result.Value, nil
}

func workspaceCreationError(err error) error {
	var statusError huma.StatusError
	switch {
	case errors.As(err, &statusError):
		return statusError
	case errors.Is(err, idempotency.ErrConflict), errors.Is(err, idempotency.ErrInProgress):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, idempotency.ErrInvalid):
		return huma.Error400BadRequest("invalid idempotency key")
	case errors.Is(err, errOrganizationChangedDuringWorkspaceCreation):
		return huma.Error409Conflict("Organization access changed; review the Workspace destination and try again")
	default:
		return huma.Error500InternalServerError("failed to create workspace")
	}
}

func (h *WorkspaceHandler) provisionWorkspace(ctx context.Context, tx bun.Tx, userID string, input *CreateWorkspaceInput) (*CreateWorkspaceOutput, error) {
	name := strings.TrimSpace(input.Body.Name)
	if name == "" {
		return nil, huma.Error400BadRequest("Enter a name for the workspace.")
	}
	organizationID := strings.TrimSpace(input.Body.OrganizationID)
	if organizationID == "" {
		var resolveErr error
		organizationID, resolveErr = preferredOrganizationForNewWorkspace(ctx, tx, userID)
		if resolveErr != nil {
			return nil, huma.Error500InternalServerError("failed to resolve workspace organization")
		}
	}
	if organizationID != "" {
		if err := requireOrganizationAdminAccess(ctx, tx, organizationID, userID); err != nil {
			return nil, err
		}
	}
	if err := h.checkCreateWorkspaceEntitlement(ctx, tx, organizationID, userID); err != nil {
		return nil, err
	}
	if err := lockWorkspaceCreation(ctx, tx, organizationID, userID); err != nil {
		return nil, err
	}
	if err := h.checkCreateWorkspaceEntitlement(ctx, tx, organizationID, userID); err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	var organization *models.Organization
	var organizationMember *models.OrganizationMember
	if organizationID == "" {
		organization = &models.Organization{
			ID:          uuid.New().String(),
			Name:        name,
			CreatedByID: userID,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		organizationID = organization.ID
		organizationMember = &models.OrganizationMember{
			OrganizationID: organizationID,
			UserID:         userID,
			Role:           models.OrganizationRoleOwner,
			CreatedAt:      now,
		}
	}

	workspace := &models.Workspace{
		ID:             uuid.New().String(),
		OrganizationID: organizationID,
		Name:           name,
		WeekStart:      1,
		CreatedAt:      now,
	}

	member := &models.WorkspaceMember{
		WorkspaceID: workspace.ID,
		UserID:      userID,
		Role:        models.WorkspaceRoleAdmin,
		Status:      models.WorkspaceMemberStatusActive,
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	if err := workspaceprovisioning.Create(ctx, tx, workspaceprovisioning.Boundary{
		Organization:       organization,
		OrganizationMember: organizationMember,
		Workspace:          workspace,
		WorkspaceMember:    member,
	}); err != nil {
		return nil, err
	}
	resp := &CreateWorkspaceOutput{}
	resp.Body.WorkspaceID = workspace.ID
	resp.Body.OrganizationID = workspace.OrganizationID
	resp.Body.WorkspaceName = workspace.Name
	resp.Body.WorkspaceCreatedAt = workspace.CreatedAt.Format(time.RFC3339)
	return resp, nil
}

var errOrganizationChangedDuringWorkspaceCreation = errors.New("organization changed during workspace creation")

func lockWorkspaceCreation(ctx context.Context, tx bun.Tx, organizationID, userID string) error {
	if organizationID == "" {
		// Serialize Organization creation by actor, before counting
		// memberships, on the key billing's first-Workspace confirmation
		// also takes. FOR KEY SHARE keeps the user from being deleted.
		if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('openpost:first-workspace:' || ?, 0))", userID); err != nil {
			return err
		}
		var lockedUserID string
		if err := tx.NewSelect().Model((*models.User)(nil)).Column("id").Where("id = ?", userID).For("KEY SHARE").Scan(ctx, &lockedUserID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return errOrganizationChangedDuringWorkspaceCreation
			}
			return err
		}
		return nil
	}

	if err := organizationguard.LockOrganization(ctx, tx, organizationID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return errOrganizationChangedDuringWorkspaceCreation
		}
		return err
	}
	adminCount, err := tx.NewSelect().Model((*models.OrganizationMember)(nil)).Where("organization_id = ? AND user_id = ? AND role IN (?)", organizationID, userID, bun.List([]string{models.OrganizationRoleOwner, models.OrganizationRoleAdmin})).Count(ctx)
	if err != nil {
		return err
	}
	if adminCount != 1 {
		return errOrganizationChangedDuringWorkspaceCreation
	}
	return nil
}

func preferredOrganizationForNewWorkspace(ctx context.Context, db bun.IDB, userID string) (string, error) {
	var organizationID string
	err := db.NewSelect().
		TableExpr("organizations AS o").
		ColumnExpr("o.id").
		Join("JOIN organization_members AS om ON om.organization_id = o.id").
		Join("JOIN billing_subscriptions AS bs ON bs.organization_id = o.id").
		Where("om.user_id = ?", userID).
		Where("bs.provider IN (?)", bun.List(models.BillingGrantingProviders)).
		Where("o.created_by = ?", userID).
		Where("om.role IN (?)", bun.List([]string{models.OrganizationRoleOwner, models.OrganizationRoleAdmin})).
		Where("LOWER(bs.status) IN (?)", bun.List([]string{"active", "trialing"})).
		OrderExpr("bs.updated_at DESC").
		Limit(1).
		Scan(ctx, &organizationID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return organizationID, nil
}

func (h *WorkspaceHandler) ListWorkspaceTeam(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-workspace-team",
		Method:      http.MethodGet,
		Path:        "/workspaces/{id}/team",
		Summary:     "List workspace members and pending invitations",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404},
	}, func(ctx context.Context, input *WorkspaceTeamInput) (*WorkspaceTeamOutput, error) {
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, middleware.GetUserID(ctx), workspaceaccess.LevelRead); err != nil {
			return nil, err
		}
		team, err := h.team.List(ctx, input.PathID, middleware.GetUserID(ctx), workspaceteam.Filters{
			Query: input.Query, Role: input.Role, Status: input.Status,
		})
		if err != nil {
			return nil, workspaceTeamHTTPError(err, "failed to fetch workspace team")
		}

		resp := &WorkspaceTeamOutput{}
		resp.Body.Members = workspaceMemberResponses(team.Members)
		resp.Body.Invitations = workspaceTeamInvitationResponses(team.Invitations)
		resp.Body.CurrentSeats = team.CurrentSeats
		resp.Body.CanManage = team.CanManage
		return resp, nil
	})
}

func (h *WorkspaceHandler) ListOrganizations(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-organizations",
		Method:      http.MethodGet,
		Path:        "/organizations",
		Summary:     "List organizations for the current user",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 500},
	}, func(ctx context.Context, _ *struct{}) (*ListOrganizationsOutput, error) {
		if err := requireUnscopedOrganizationCredential(ctx); err != nil {
			return nil, err
		}
		userID := middleware.GetUserID(ctx)
		var rows []struct {
			ID        string    `bun:"id"`
			Name      string    `bun:"name"`
			Role      string    `bun:"role"`
			CreatedAt time.Time `bun:"created_at"`
		}
		err := h.db.NewSelect().
			TableExpr("organizations AS o").
			ColumnExpr("o.id, o.name, om.role, o.created_at").
			Join("JOIN organization_members AS om ON om.organization_id = o.id").
			Where("om.user_id = ?", userID).
			Order("o.name ASC").
			Scan(ctx, &rows)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to fetch organizations")
		}
		resp := &ListOrganizationsOutput{Body: []OrganizationResponse{}}
		for _, row := range rows {
			if tokenID := middleware.GetTokenID(ctx); tokenID != "" {
				decision, err := identity.EvaluateOrganizationAccess(
					ctx,
					h.db,
					row.ID,
					userID,
					middleware.GetSessionID(ctx),
					tokenID,
				)
				if err != nil {
					return nil, huma.Error500InternalServerError("failed to validate organization access")
				}
				if !decision.Allowed {
					continue
				}
			}
			resp.Body = append(resp.Body, OrganizationResponse{
				ID:        row.ID,
				Name:      row.Name,
				Role:      row.Role,
				CreatedAt: row.CreatedAt.UTC().Format(time.RFC3339),
			})
		}
		return resp, nil
	})
}

func (h *WorkspaceHandler) ListOrganizationTeam(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-organization-team",
		Method:      http.MethodGet,
		Path:        "/organizations/{id}/team",
		Summary:     "List organization members",
		Description: "Requires the Organization Owner or Admin role.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404},
	}, func(ctx context.Context, input *OrganizationTeamInput) (*OrganizationTeamOutput, error) {
		// Accepting any Workspace invitation, client ones included, adds an
		// Organization membership, so membership alone must not reveal every
		// member's email address.
		if err := h.requireOrganizationAdmin(ctx, input.PathID, middleware.GetUserID(ctx)); err != nil {
			return nil, err
		}
		members, err := h.listOrganizationMembers(ctx, input.PathID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to fetch organization members")
		}
		resp := &OrganizationTeamOutput{}
		resp.Body.Members = members
		resp.Body.CurrentSeats = int64(len(members))
		return resp, nil
	})
}

func (h *WorkspaceHandler) CreateWorkspaceInvitation(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID:   "create-workspace-invitation",
		Method:        http.MethodPost,
		Path:          "/workspaces/{id}/invitations",
		Summary:       "Create a workspace invitation",
		Tags:          []string{tagWorkspaces},
		DefaultStatus: http.StatusOK,
		Middlewares:   huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:        []int{400, 402, 403, 404, 409, 429},
	}, func(ctx context.Context, input *CreateWorkspaceInvitationInput) (*CreateWorkspaceInvitationOutput, error) {
		actorUserID := middleware.GetUserID(ctx)
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, actorUserID, workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		if !h.inviteLimiter.Allow(
			ratelimit.Per("workspace-invitation-create", workspaceInvitationCreateLimit, time.Hour),
			ratelimit.WorkspaceUser(input.PathID, actorUserID),
		) {
			return nil, huma.Error429TooManyRequests("workspace invitation limit reached; try again later")
		}
		invitation, token, err := h.team.Invite(ctx, workspaceteam.InviteInput{
			WorkspaceID: input.PathID, ActorUserID: actorUserID,
			Email: input.Body.Email, Role: input.Body.Role,
		})
		if err != nil {
			return nil, workspaceTeamHTTPError(err, "failed to create workspace invitation")
		}

		resp := &CreateWorkspaceInvitationOutput{}
		resp.Body = workspaceInvitationResponse(invitation, h.acceptWorkspaceInvitationURL(token), workspaceteam.InvitationLifecycleStatus(invitation, time.Now().UTC()))
		return resp, nil
	})
}

func (h *WorkspaceHandler) RevokeWorkspaceInvitation(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "revoke-workspace-invitation",
		Method:      http.MethodDelete,
		Path:        "/workspaces/{id}/invitations/{invitation_id}",
		Summary:     "Revoke a pending workspace invitation",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404, 409},
	}, func(ctx context.Context, input *RevokeWorkspaceInvitationInput) (*RevokeWorkspaceInvitationOutput, error) {
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, middleware.GetUserID(ctx), workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		if err := h.team.RevokeInvitation(ctx, input.PathID, input.InvitationID, middleware.GetUserID(ctx)); err != nil {
			return nil, workspaceTeamHTTPError(err, "failed to revoke workspace invitation")
		}

		return &RevokeWorkspaceInvitationOutput{Body: struct {
			Revoked bool `json:"revoked"`
		}{Revoked: true}}, nil
	})
}

func (h *WorkspaceHandler) ResendWorkspaceInvitation(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "resend-workspace-invitation",
		Method:      http.MethodPost,
		Path:        "/workspaces/{id}/invitations/{invitation_id}/resend",
		Summary:     "Resend a pending or expired workspace invitation",
		Description: "Rotates the invitation secret and returns the new invitation URL once.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404, 409, 429},
	}, func(ctx context.Context, input *ResendWorkspaceInvitationInput) (*ResendWorkspaceInvitationOutput, error) {
		actorUserID := middleware.GetUserID(ctx)
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, actorUserID, workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		invitation, token, err := h.team.ResendInvitation(ctx, input.PathID, input.InvitationID, actorUserID)
		if err != nil {
			return nil, workspaceTeamHTTPError(err, "failed to resend workspace invitation")
		}
		return &ResendWorkspaceInvitationOutput{Body: workspaceInvitationResponse(
			invitation, h.acceptWorkspaceInvitationURL(token), workspaceteam.InvitationLifecycleStatus(invitation, time.Now().UTC()),
		)}, nil
	})
}

func (h *WorkspaceHandler) UpdateWorkspaceMember(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "update-workspace-member",
		Method:      http.MethodPatch,
		Path:        "/workspaces/{id}/members/{user_id}",
		Summary:     "Change a workspace member's role or access state",
		Description: "Temporarily deactivate or reactivate access, or change the member role. The last active administrator cannot be demoted or deactivated.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 402, 403, 404, 409},
	}, func(ctx context.Context, input *UpdateWorkspaceMemberInput) (*UpdateWorkspaceMemberOutput, error) {
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, middleware.GetUserID(ctx), workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		member, err := h.team.UpdateMember(ctx, workspaceteam.UpdateMemberInput{
			WorkspaceID: input.PathID, ActorUserID: middleware.GetUserID(ctx),
			SubjectUserID: input.UserID, Role: input.Body.Role, Status: input.Body.Status,
		})
		if err != nil {
			return nil, workspaceTeamHTTPError(err, "failed to update workspace member")
		}
		return &UpdateWorkspaceMemberOutput{Body: workspaceMemberResponse(member)}, nil
	})
}

func (h *WorkspaceHandler) RemoveWorkspaceMember(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "remove-workspace-member",
		Method:      http.MethodDelete,
		Path:        "/workspaces/{id}/members/{user_id}",
		Summary:     "Permanently remove a workspace member",
		Description: "Removes workspace access. The last active administrator cannot be removed.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404, 409},
	}, func(ctx context.Context, input *RemoveWorkspaceMemberInput) (*RemoveWorkspaceMemberOutput, error) {
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, middleware.GetUserID(ctx), workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		if err := h.team.RemoveMember(ctx, input.PathID, input.UserID, middleware.GetUserID(ctx)); err != nil {
			return nil, workspaceTeamHTTPError(err, "failed to remove workspace member")
		}
		return &RemoveWorkspaceMemberOutput{Body: struct {
			Removed bool `json:"removed"`
		}{Removed: true}}, nil
	})
}

func (h *WorkspaceHandler) ListWorkspaceAccessAudit(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-workspace-access-audit",
		Method:      http.MethodGet,
		Path:        "/workspaces/{id}/access-audit",
		Summary:     "List workspace access changes",
		Description: "Returns the newest role, member-state, invitation, and removal events. Requires an active workspace administrator.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404},
	}, func(ctx context.Context, input *WorkspaceAccessAuditInput) (*WorkspaceAccessAuditOutput, error) {
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, middleware.GetUserID(ctx), workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		events, err := h.team.ListAudit(ctx, input.PathID, middleware.GetUserID(ctx), input.Limit)
		if err != nil {
			return nil, workspaceTeamHTTPError(err, "failed to fetch workspace access history")
		}
		out := make([]WorkspaceAccessAuditResponse, 0, len(events))
		for _, event := range events {
			out = append(out, WorkspaceAccessAuditResponse{
				ID: event.ID, WorkspaceID: event.WorkspaceID, ActorUserID: event.ActorUserID,
				SubjectUserID: event.SubjectUserID, InvitationID: event.InvitationID,
				SubjectEmail: event.SubjectEmail, Action: event.Action,
				PreviousRole: event.PreviousRole, Role: event.Role,
				PreviousStatus: event.PreviousStatus, Status: event.Status,
				CreatedAt: event.CreatedAt.UTC().Format(time.RFC3339),
			})
		}
		return &WorkspaceAccessAuditOutput{Body: out}, nil
	})
}

func (h *WorkspaceHandler) AcceptWorkspaceInvitation(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "preview-workspace-invitation",
		Method:      http.MethodGet,
		Path:        "/workspace-invitations/preview",
		Summary:     "Preview a workspace invitation",
		Description: "Names the workspace, the inviter, and the invited email for the holder of an invitation link, before they sign in or create an account.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.LimitNetwork(api, h.inviteLimiter, ratelimit.Per("workspace-invitation-preview", 60, 15*time.Minute))},
		Errors:      []int{404, 429},
	}, func(ctx context.Context, input *WorkspaceInvitationPreviewInput) (*WorkspaceInvitationPreviewOutput, error) {
		invitation, err := h.team.FindInvitationByToken(ctx, input.Token)
		if err != nil {
			if workspaceteam.ErrorKindOf(err) == workspaceteam.ErrorNotFound {
				return nil, huma.Error404NotFound("This invitation link isn't valid. Ask a workspace admin for a new one.")
			}
			return nil, huma.Error500InternalServerError("failed to load workspace invitation")
		}
		preview, err := h.invitationPreview(ctx, invitation)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load workspace invitation")
		}
		return &WorkspaceInvitationPreviewOutput{Body: preview}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "preview-workspace-invitation-by-id",
		Method:      http.MethodGet,
		Path:        "/workspace-invitations/{id}/preview",
		Summary:     "Preview the current user's workspace invitation",
		Description: "Names the workspace, the inviter, and the role for an invitation only when it belongs to the signed-in user's verified email address. With an unverified address, use the token from the invitation link instead.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404, 409},
	}, func(ctx context.Context, input *WorkspaceInvitationPreviewByIDInput) (*WorkspaceInvitationPreviewOutput, error) {
		if middleware.GetWorkspaceID(ctx) != "" {
			return nil, huma.Error403Forbidden(errWorkspaceAccessDenied)
		}
		invitation, err := h.team.FindInvitationForUser(ctx, input.PathID, middleware.GetUserID(ctx))
		if errors.Is(err, workspaceteam.ErrInvitationLinkRequired) {
			return nil, invitationAcceptanceHTTPError(err)
		}
		if err != nil {
			switch workspaceteam.ErrorKindOf(err) {
			case workspaceteam.ErrorNotFound:
				return nil, huma.Error404NotFound("This invitation link isn't valid. Ask a workspace admin for a new one.")
			case workspaceteam.ErrorForbidden:
				return nil, huma.Error403Forbidden("workspace invitation belongs to a different email address")
			default:
				return nil, huma.Error500InternalServerError("failed to load workspace invitation")
			}
		}
		preview, err := h.invitationPreview(ctx, invitation)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load workspace invitation")
		}
		return &WorkspaceInvitationPreviewOutput{Body: preview}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "accept-workspace-invitation",
		Method:        http.MethodPost,
		Path:          "/workspace-invitations/accept",
		Summary:       "Accept a workspace invitation",
		Tags:          []string{tagWorkspaces},
		DefaultStatus: http.StatusOK,
		Middlewares:   huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:        []int{400, 403, 404, 409},
	}, func(ctx context.Context, input *AcceptWorkspaceInvitationInput) (*AcceptWorkspaceInvitationOutput, error) {
		invitation, err := h.team.FindInvitationByToken(ctx, input.Body.Token)
		if err != nil {
			return nil, invitationAcceptanceHTTPError(err)
		}
		return h.acceptWorkspaceInvitation(ctx, invitation, input.Body.Token, middleware.GetUserID(ctx))
	})

	huma.Register(api, huma.Operation{
		OperationID:   "accept-workspace-invitation-by-id",
		Method:        http.MethodPost,
		Path:          "/workspace-invitations/{id}/accept",
		Summary:       "Accept the current user's workspace invitation",
		Description:   "Accepts a pending invitation only when its email matches the signed-in user. This supports safe in-app invitation notifications without storing the invitation token.",
		Tags:          []string{tagWorkspaces},
		DefaultStatus: http.StatusOK,
		Middlewares:   huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:        []int{400, 403, 404, 409},
	}, func(ctx context.Context, input *AcceptWorkspaceInvitationByIDInput) (*AcceptWorkspaceInvitationOutput, error) {
		invitation, err := h.team.FindInvitationByID(ctx, input.PathID)
		if err != nil {
			return nil, invitationAcceptanceHTTPError(err)
		}
		return h.acceptWorkspaceInvitation(ctx, invitation, "", middleware.GetUserID(ctx))
	})
}

func (h *WorkspaceHandler) acceptWorkspaceInvitation(
	ctx context.Context,
	invitation models.WorkspaceInvitation,
	token,
	userID string,
) (*AcceptWorkspaceInvitationOutput, error) {
	decision, err := workspaceaccess.NewAuthorizer(h.db).AuthorizePreMembership(ctx, invitation.WorkspaceID, workspaceActor(ctx, userID))
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to evaluate workspace SSO policy")
	}
	if !decision.Allowed {
		return nil, huma.Error403Forbidden("workspace SSO authentication is required")
	}
	if err := h.team.AcceptInvitation(ctx, invitation, token, userID); err != nil {
		return nil, invitationAcceptanceHTTPError(err)
	}
	var workspaceName string
	if err := h.db.NewSelect().Model((*models.Workspace)(nil)).Column("name").
		Where("id = ?", invitation.WorkspaceID).Scan(ctx, &workspaceName); err != nil {
		return nil, huma.Error500InternalServerError("failed to load the joined workspace")
	}

	out := &AcceptWorkspaceInvitationOutput{}
	out.Body.WorkspaceID = invitation.WorkspaceID
	out.Body.WorkspaceName = workspaceName
	out.Body.Role = invitation.Role
	out.Body.Accepted = true
	return out, nil
}

func (h *WorkspaceHandler) invitationPreview(ctx context.Context, invitation models.WorkspaceInvitation) (WorkspaceInvitationPreviewResponse, error) {
	var workspaceName string
	if err := h.db.NewSelect().Model((*models.Workspace)(nil)).Column("name").
		Where("id = ?", invitation.WorkspaceID).Scan(ctx, &workspaceName); err != nil {
		return WorkspaceInvitationPreviewResponse{}, err
	}
	var inviter models.User
	if err := h.db.NewSelect().Model(&inviter).Column("email", "username", "display_name").
		Where("id = ?", invitation.InvitedByUserID).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return WorkspaceInvitationPreviewResponse{}, err
	}
	inviterName := strings.TrimSpace(inviter.DisplayName)
	if inviterName == "" {
		inviterName = strings.TrimSpace(inviter.Username)
	}
	if inviterName == "" {
		inviterName = inviter.Email
	}
	status := "pending"
	switch {
	case !invitation.AcceptedAt.IsZero():
		status = "accepted"
	case !invitation.RevokedAt.IsZero():
		status = "revoked"
	case !invitation.ExpiresAt.After(time.Now().UTC()):
		status = "expired"
	}
	return WorkspaceInvitationPreviewResponse{
		WorkspaceName: workspaceName,
		InviterName:   inviterName,
		Email:         invitation.Email,
		Role:          invitation.Role,
		Status:        status,
	}, nil
}

func (h *WorkspaceHandler) checkCreateWorkspaceEntitlement(ctx context.Context, db bun.IDB, organizationID, userID string) error {
	var current int
	if organizationID != "" {
		if err := db.NewSelect().
			ColumnExpr("COUNT(*)").
			Model((*models.Workspace)(nil)).
			Where("organization_id = ?", organizationID).
			Scan(ctx, &current); err != nil {
			return huma.Error500InternalServerError("failed to check workspace limit")
		}
	} else {
		if err := db.NewSelect().
			ColumnExpr("COUNT(*)").
			Model((*models.WorkspaceMember)(nil)).
			Where("user_id = ? AND status = ?", userID, models.WorkspaceMemberStatusActive).
			Scan(ctx, &current); err != nil {
			return huma.Error500InternalServerError("failed to check workspace limit")
		}
	}

	decision, err := entitlements.CheckWithDB(ctx, h.entitlement, db, entitlements.Request{
		OrganizationID: organizationID,
		UserID:         userID,
		Limit:          entitlements.LimitWorkspaces,
		Current:        int64(current),
		Amount:         1,
	})
	if err != nil {
		return huma.Error500InternalServerError("failed to check workspace limit")
	}
	if !decision.Allowed {
		reason := decision.Reason
		if reason == "" {
			reason = "workspace limit exceeded"
		}
		return huma.NewError(http.StatusPaymentRequired, reason)
	}
	return nil
}

func requireUnscopedOrganizationCredential(ctx context.Context) error {
	if strings.TrimSpace(middleware.GetWorkspaceID(ctx)) != "" {
		return huma.Error403Forbidden("workspace-bound tokens cannot access organization-level resources")
	}
	return nil
}

func (h *WorkspaceHandler) requireOrganizationAdmin(ctx context.Context, organizationID, userID string) error {
	return requireOrganizationAdminAccess(ctx, h.db, organizationID, userID)
}

func (h *WorkspaceHandler) requireOrganizationMember(ctx context.Context, organizationID, userID string) (*models.OrganizationMember, error) {
	return organizationMemberRecord(ctx, h.db, organizationID, userID)
}

func (h *WorkspaceHandler) listOrganizationMembers(ctx context.Context, organizationID string) ([]OrganizationMemberResponse, error) {
	var rows []OrganizationMemberResponse
	err := h.db.NewSelect().
		TableExpr("organization_members AS om").
		ColumnExpr("om.user_id, u.email, u.display_name, om.role").
		Join("JOIN users AS u ON u.id = om.user_id").
		Where("om.organization_id = ?", organizationID).
		Order("u.email ASC").
		Scan(ctx, &rows)
	return rows, err
}

func (h *WorkspaceHandler) ListWorkspaces(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-workspaces",
		Method:      http.MethodGet,
		Path:        "/workspaces",
		Summary:     "List workspaces for the current user",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(ctx context.Context, _ *struct{}) (*ListWorkspacesOutput, error) {
		userID := middleware.GetUserID(ctx)
		workspaces, err := (appReadModel{db: h.db}).workspaces(ctx, userID)
		if err != nil {
			switch {
			case errors.Is(err, errEvaluateWorkspaceReadAccess):
				return nil, huma.Error500InternalServerError("failed to evaluate workspace SSO policy")
			case errors.Is(err, errInspectWorkspaceSSOIdentity):
				return nil, huma.Error500InternalServerError("failed to inspect workspace SSO identity")
			default:
				return nil, huma.Error500InternalServerError("failed to fetch workspaces")
			}
		}
		if installationID := middleware.GetInstallationID(ctx); installationID != "" {
			var grants []models.ExternalAppWorkspaceGrant
			if err := h.db.NewSelect().Model(&grants).
				Where("installation_id = ? AND revoked_at IS NULL", installationID).Scan(ctx); err != nil {
				return nil, huma.Error500InternalServerError("failed to apply external application workspace grants")
			}
			grantIDs := make([]string, len(grants))
			for i, grant := range grants {
				grantIDs[i] = grant.WorkspaceID
			}
			decisions, accessErr := workspaceDecisions(ctx, h.db, grantIDs, userID, workspaceaccess.LevelAdminister)
			if accessErr != nil {
				return nil, huma.Error500InternalServerError("failed to apply external application workspace grants")
			}
			filtered := workspaces[:0]
			for _, workspace := range workspaces {
				if decisions[workspace.WorkspaceID].Allowed {
					filtered = append(filtered, workspace)
				}
			}
			workspaces = filtered
		}
		return &ListWorkspacesOutput{Body: workspaces}, nil
	})
}

func (h *WorkspaceHandler) GetWorkspaceSetup(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-workspace-setup",
		Method:      http.MethodGet,
		Path:        "/workspaces/{id}/setup",
		Summary:     "Get workspace setup progress",
		Description: "Projects role- and deployment-applicable setup progress from the Workspace, connected-destination, and Publication state without storing a separate onboarding step index.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404},
	}, func(ctx context.Context, input *GetWorkspaceSetupInput) (*GetWorkspaceSetupOutput, error) {
		userID := middleware.GetUserID(ctx)
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, userID, workspaceaccess.LevelRead); err != nil {
			return nil, err
		}
		canEdit, err := workspaceEditAllowed(ctx, h.db, input.PathID, userID)
		if err != nil {
			return nil, huma.Error500InternalServerError(errValidateWorkspaceAccess)
		}
		canManageWorkspace, err := workspaceAdminAllowed(ctx, h.db, input.PathID, userID)
		if err != nil {
			return nil, huma.Error500InternalServerError(errValidateWorkspaceAccess)
		}
		projection, err := h.setup.Project(ctx, setupprojection.Input{
			WorkspaceID: input.PathID, UserID: userID, CanEdit: canEdit, CanManageWorkspace: canManageWorkspace,
		})
		if errors.Is(err, sql.ErrNoRows) {
			return nil, huma.Error404NotFound("workspace not found")
		}
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to project workspace setup")
		}
		response := WorkspaceSetupResponse{
			Visible: projection.Visible, Activated: projection.Activated,
			CompletedSteps: projection.CompletedSteps, TotalSteps: projection.TotalSteps,
			NextStep: projection.NextStep, NextAction: projection.NextAction, ActionHref: projection.ActionHref,
			Steps: make([]WorkspaceSetupStepResponse, 0, len(projection.Steps)),
		}
		for _, step := range projection.Steps {
			response.Steps = append(response.Steps, WorkspaceSetupStepResponse{ID: step.ID, Completed: step.Completed})
		}
		return &GetWorkspaceSetupOutput{Body: response}, nil
	})
}

func (h *WorkspaceHandler) StartWorkspaceComposition(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID:   "start-workspace-composition",
		Method:        http.MethodPost,
		Path:          "/workspaces/{id}/setup/composition",
		Summary:       "Record the first meaningful Workspace composition",
		Description:   "Atomically records meaningful text, attached media, or an intentional content-mode choice once per Workspace.",
		Tags:          []string{tagWorkspaces},
		DefaultStatus: http.StatusOK,
		Middlewares:   huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:        []int{403, 404},
	}, func(ctx context.Context, input *StartWorkspaceCompositionInput) (*StartWorkspaceCompositionOutput, error) {
		userID := middleware.GetUserID(ctx)
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, userID, workspaceaccess.LevelEdit); err != nil {
			return nil, err
		}
		claim := &models.WorkspaceFirstComposition{
			WorkspaceID: input.PathID,
			Signal:      input.Body.Signal,
			OriginKey:   input.Body.OriginKey,
			CreatedAt:   time.Now().UTC(),
		}
		result, err := h.db.NewInsert().Model(claim).On("CONFLICT (workspace_id) DO NOTHING").Exec(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to record Workspace composition")
		}
		rows, err := result.RowsAffected()
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to inspect Workspace composition")
		}
		newlyCreated := rows == 1
		if newlyCreated {
			h.captureFirstCompositionStarted(ctx, userID, input.PathID, claim)
		}
		claimed := newlyCreated
		if !claimed {
			var stored models.WorkspaceFirstComposition
			if err := h.db.NewSelect().Model(&stored).Where("workspace_id = ?", input.PathID).Scan(ctx); err != nil {
				return nil, huma.Error500InternalServerError("failed to reconcile Workspace composition")
			}
			claimed = stored.OriginKey == input.Body.OriginKey
		}
		return &StartWorkspaceCompositionOutput{Body: StartWorkspaceCompositionResponse{Claimed: claimed}}, nil
	})
}

// captureFirstCompositionStarted records the server-owned observation of an
// already-committed first-composition claim. Telemetry is best effort: a
// recorder failure never fails the product operation.
func (h *WorkspaceHandler) captureFirstCompositionStarted(ctx context.Context, userID, workspaceID string, claim *models.WorkspaceFirstComposition) {
	if h.telemetry == nil {
		return
	}
	if err := h.telemetry.Capture(ctx, telemetry.Event{
		Name:        telemetry.EventFirstCompositionStarted,
		DistinctID:  userID,
		WorkspaceID: workspaceID,
		UUID:        "composition:" + workspaceID,
		Timestamp:   claim.CreatedAt,
		Properties:  map[string]any{"signal": claim.Signal},
	}); err != nil {
		log.Printf("Failed to enqueue first composition telemetry: %v", err)
	}
}

func (h *WorkspaceHandler) GetWorkspaceDeletionPreview(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-workspace-deletion-preview",
		Method:      http.MethodGet,
		Path:        "/workspaces/{id}/deletion-preview",
		Summary:     "Preview permanent Workspace deletion",
		Description: "Explains permanent data loss, retained records, recovery, and current lifecycle blockers. Only the Organization Owner can inspect this preview.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404, 500},
	}, func(ctx context.Context, input *GetWorkspaceDeletionPreviewInput) (*GetWorkspaceDeletionPreviewOutput, error) {
		preview, err := h.deletion.Preview(ctx, input.PathID, workspaceDeletionActor(ctx))
		if err != nil {
			return nil, workspaceDeletionHTTPError(err)
		}
		blockers := make([]WorkspaceDeletionBlocker, len(preview.Blockers))
		for index, blocker := range preview.Blockers {
			blockers[index] = WorkspaceDeletionBlocker{Code: blocker.Code, Message: blocker.Message}
		}
		return &GetWorkspaceDeletionPreviewOutput{Body: WorkspaceDeletionPreview{
			WorkspaceID: preview.WorkspaceID, WorkspaceName: preview.WorkspaceName, Removed: preview.Removed,
			Retained: preview.Retained, RecoveryPossible: preview.RecoveryPossible, Blockers: blockers,
		}}, nil
	})
}

func (h *WorkspaceHandler) DeleteWorkspace(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "delete-workspace",
		Method:      http.MethodDelete,
		Path:        "/workspaces/{id}",
		Summary:     "Permanently delete a Workspace and its content",
		Description: "Permanently deletes the Workspace and its content only after Organization Owner authorization, exact canonical-name confirmation, recent authentication, and lifecycle-blocker checks. Billing and required audit records remain.",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 401, 403, 404, 409, 500},
	}, func(ctx context.Context, input *DeleteWorkspaceInput) (*DeleteWorkspaceOutput, error) {
		err := h.deletion.Delete(ctx, input.PathID, workspaceDeletionActor(ctx), workspacedeletion.Confirmation{
			CanonicalName: input.Body.ConfirmName, CurrentPassword: input.Body.CurrentPassword, ReauthGrant: input.Body.ReauthGrant,
		})
		if err != nil {
			return nil, workspaceDeletionHTTPError(err)
		}
		return &DeleteWorkspaceOutput{Body: struct {
			Deleted bool `json:"deleted"`
		}{Deleted: true}}, nil
	})
}

func (h *WorkspaceHandler) GetOrganizationDeletionPreview(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-organization-deletion-preview",
		Method:      http.MethodGet,
		Path:        "/organizations/{id}/deletion-preview",
		Summary:     "Preview permanent Organization deletion",
		Description: "Lists every owned Workspace, the local Paddle state, pending external work, access effects, retained evidence, irreversible loss, and every current blocker. Only the current Organization Owner can inspect it.",
		Tags:        []string{"Organizations"},
		Errors:      []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusInternalServerError},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(ctx context.Context, input *OrganizationDeletionPreviewInput) (*OrganizationDeletionPreviewOutput, error) {
		if h.organizationDeletion == nil {
			return nil, huma.Error500InternalServerError("Organization deletion is not configured")
		}
		preview, err := h.organizationDeletion.Preview(ctx, input.PathID, organizationDeletionActor(ctx))
		if err != nil {
			return nil, organizationDeletionError(err)
		}
		body := OrganizationDeletionPreview{OrganizationID: preview.OrganizationID, OrganizationName: preview.OrganizationName, BillingState: preview.BillingState, AccessEffects: preview.AccessEffects, Retained: preview.Retained, IrreversibleLoss: preview.IrreversibleLoss, RecoveryPossible: preview.RecoveryPossible, Blockers: make([]WorkspaceDeletionBlocker, 0, len(preview.Blockers))}
		body.Workspaces = make([]OrganizationDeletionWorkspace, 0, len(preview.Workspaces))
		for _, workspace := range preview.Workspaces {
			body.Workspaces = append(body.Workspaces, OrganizationDeletionWorkspace{WorkspaceID: workspace.ID, WorkspaceName: workspace.Name})
		}
		body.PendingWork = OrganizationDeletionPendingWork{PendingProviderWrites: preview.PendingWork.ProviderWrites, PendingJobs: preview.PendingWork.Jobs, PendingCleanupJobs: preview.PendingWork.CleanupJobs}
		for _, blocker := range preview.Blockers {
			body.Blockers = append(body.Blockers, WorkspaceDeletionBlocker{Code: blocker.Code, Message: blocker.Message})
		}
		return &OrganizationDeletionPreviewOutput{Body: body}, nil
	})
}

func (h *WorkspaceHandler) DeleteOrganization(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "delete-organization",
		Method:      http.MethodDelete,
		Path:        "/organizations/{id}",
		Summary:     "Permanently delete an Organization and all of its Workspaces",
		Description: "Atomically deletes the complete Organization boundary after current-Owner authorization, exact canonical-name confirmation, recent authentication, and a final blocker check. Required content-free billing and audit evidence remains.",
		Tags:        []string{"Organizations"},
		Errors:      []int{http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusInternalServerError},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(ctx context.Context, input *OrganizationDeletionInput) (*OrganizationDeletionOutput, error) {
		if h.organizationDeletion == nil {
			return nil, huma.Error500InternalServerError("Organization deletion is not configured")
		}
		err := h.organizationDeletion.Delete(ctx, input.PathID, organizationDeletionActor(ctx), organizationdeletion.Confirmation{CanonicalName: input.Body.ConfirmName, CurrentPassword: input.Body.CurrentPassword, ReauthGrant: input.Body.ReauthGrant})
		if err != nil {
			return nil, organizationDeletionError(err)
		}
		output := &OrganizationDeletionOutput{}
		output.Body.Deleted = true
		return output, nil
	})
}

func (h *WorkspaceHandler) CancelOrganizationCheckoutAttempts(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "cancel-organization-checkout-attempts",
		Method:      http.MethodDelete,
		Path:        "/organizations/{id}/billing-checkout-attempts/pending",
		Summary:     "Cancel pending local Paddle checkout attempts",
		Description: "Cancels checkout attempts that have not produced a Paddle subscription so an Organization Owner can resolve a deletion blocker without waiting.",
		Tags:        []string{"Organizations"},
		Errors:      []int{http.StatusForbidden, http.StatusNotFound, http.StatusInternalServerError},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(ctx context.Context, input *CancelOrganizationCheckoutAttemptsInput) (*CancelOrganizationCheckoutAttemptsOutput, error) {
		if h.organizationDeletion == nil {
			return nil, huma.Error500InternalServerError("Organization deletion is not configured")
		}
		canceled, err := h.organizationDeletion.CancelPendingCheckouts(ctx, input.PathID, organizationDeletionActor(ctx))
		if err != nil {
			return nil, organizationDeletionError(err)
		}
		output := &CancelOrganizationCheckoutAttemptsOutput{}
		output.Body.Canceled = canceled
		return output, nil
	})
}

func organizationDeletionActor(ctx context.Context) organizationdeletion.Actor {
	return organizationdeletion.Actor{UserID: middleware.GetUserID(ctx), SessionID: middleware.GetSessionID(ctx), TokenID: middleware.GetTokenID(ctx), WorkspaceBindingID: middleware.GetWorkspaceID(ctx)}
}

func organizationDeletionError(err error) error {
	var useCaseErr *organizationdeletion.UseCaseError
	if !errors.As(err, &useCaseErr) {
		return huma.Error500InternalServerError("failed to process Organization deletion")
	}
	switch useCaseErr.Kind {
	case organizationdeletion.ErrorInvalid:
		return huma.Error400BadRequest(useCaseErr.Message)
	case organizationdeletion.ErrorAuth:
		return huma.Error401Unauthorized(useCaseErr.Message)
	case organizationdeletion.ErrorForbidden:
		return huma.Error403Forbidden(useCaseErr.Message)
	case organizationdeletion.ErrorNotFound:
		return huma.Error404NotFound(useCaseErr.Message)
	case organizationdeletion.ErrorConflict:
		return huma.Error409Conflict(useCaseErr.Message)
	default:
		return huma.Error500InternalServerError("failed to process Organization deletion")
	}
}

func workspaceDeletionActor(ctx context.Context) workspacedeletion.Actor {
	return workspacedeletion.Actor{UserID: middleware.GetUserID(ctx), SessionID: middleware.GetSessionID(ctx), TokenID: middleware.GetTokenID(ctx), WorkspaceBindingID: middleware.GetWorkspaceID(ctx)}
}

func workspaceDeletionHTTPError(err error) error {
	var useCaseErr *workspacedeletion.UseCaseError
	if !errors.As(err, &useCaseErr) {
		return huma.Error500InternalServerError("failed to process Workspace deletion")
	}
	switch useCaseErr.Kind {
	case workspacedeletion.ErrorInvalid:
		return huma.Error400BadRequest(useCaseErr.Message)
	case workspacedeletion.ErrorAuth:
		return huma.Error401Unauthorized(useCaseErr.Message)
	case workspacedeletion.ErrorForbidden:
		return huma.Error403Forbidden(useCaseErr.Message)
	case workspacedeletion.ErrorNotFound:
		return huma.Error404NotFound(useCaseErr.Message)
	case workspacedeletion.ErrorConflict:
		return huma.Error409Conflict(useCaseErr.Message)
	default:
		return huma.Error500InternalServerError("failed to process Workspace deletion")
	}
}

func workspaceInvitationResponse(invitation models.WorkspaceInvitation, acceptURL, status string) WorkspaceInvitationResponse {
	return WorkspaceInvitationResponse{
		ID:                     invitation.ID,
		WorkspaceID:            invitation.WorkspaceID,
		Email:                  invitation.Email,
		Role:                   invitation.Role,
		InvitedByUserID:        invitation.InvitedByUserID,
		AcceptedByUserID:       optionalString(invitation.AcceptedByUserID),
		AcceptURL:              acceptURL,
		ExpiresAt:              invitation.ExpiresAt.UTC().Format(time.RFC3339),
		AcceptedAt:             optionalTime(invitation.AcceptedAt),
		RevokedAt:              optionalTime(invitation.RevokedAt),
		LastSentAt:             formatRequiredTime(invitation.LastSentAt, invitation.CreatedAt),
		EmailDeliveryStatus:    invitation.EmailDeliveryStatus,
		EmailDeliveryUpdatedAt: optionalTime(invitation.EmailDeliveryUpdatedAt),
		Status:                 status,
		CreatedAt:              invitation.CreatedAt.UTC().Format(time.RFC3339),
	}
}

func workspaceTeamInvitationResponses(invitations []workspaceteam.Invitation) []WorkspaceInvitationResponse {
	out := make([]WorkspaceInvitationResponse, 0, len(invitations))
	for _, invitation := range invitations {
		out = append(out, workspaceInvitationResponse(invitation.WorkspaceInvitation, "", invitation.Status))
	}
	return out
}

func workspaceMemberResponses(members []workspaceteam.Member) []WorkspaceMemberResponse {
	out := make([]WorkspaceMemberResponse, 0, len(members))
	for _, member := range members {
		out = append(out, workspaceMemberResponse(member))
	}
	return out
}

func workspaceMemberResponse(member workspaceteam.Member) WorkspaceMemberResponse {
	return WorkspaceMemberResponse{
		UserID: member.UserID, Email: member.Email, DisplayName: member.DisplayName, AvatarURL: member.AvatarURL,
		Role: member.Role, Status: member.Status,
		CreatedAt: formatRequiredTime(member.CreatedAt), UpdatedAt: formatRequiredTime(member.UpdatedAt, member.CreatedAt),
		DeactivatedAt: optionalTime(member.DeactivatedAt),
	}
}

func formatRequiredTime(values ...time.Time) string {
	for _, value := range values {
		if !value.IsZero() {
			return value.UTC().Format(time.RFC3339)
		}
	}
	return ""
}

func optionalString(value string) *string {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return &value
}

func workspaceTeamHTTPError(err error, fallback string) error {
	message := strings.TrimSpace(err.Error())
	if message == "" {
		message = fallback
	}
	switch workspaceteam.ErrorKindOf(err) {
	case workspaceteam.ErrorInvalid:
		return huma.Error400BadRequest(message)
	case workspaceteam.ErrorPayment:
		return huma.NewError(http.StatusPaymentRequired, message)
	case workspaceteam.ErrorForbidden:
		return huma.Error403Forbidden(message)
	case workspaceteam.ErrorNotFound:
		return huma.Error404NotFound(message)
	case workspaceteam.ErrorConflict:
		return huma.Error409Conflict(message)
	case workspaceteam.ErrorRateLimited:
		return huma.Error429TooManyRequests(message)
	default:
		return huma.Error500InternalServerError(fallback)
	}
}

func invitationAcceptanceHTTPError(err error) error {
	if errors.Is(err, workspaceteam.ErrInvitationLinkRequired) {
		return huma.Error409Conflict("Open the link in your invitation email to join.")
	}
	switch workspaceteam.ErrorKindOf(err) {
	case workspaceteam.ErrorNotFound, workspaceteam.ErrorForbidden, workspaceteam.ErrorConflict, workspaceteam.ErrorInvalid:
		return huma.Error409Conflict("This invitation cannot be accepted. Ask a Workspace administrator for a new invitation.")
	default:
		return huma.Error500InternalServerError("failed to accept workspace invitation")
	}
}

func (h *WorkspaceHandler) acceptWorkspaceInvitationURL(token string) string {
	if h.frontendURL == "" {
		return "/invite?token=" + token
	}
	return h.frontendURL + "/invite?token=" + token
}

type GetWorkspaceSettingsInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
}

type GetWorkspaceSettingsOutput struct {
	Body struct {
		Name                string `json:"name"`
		AvatarURL           string `json:"avatar_url"`
		Color               string `json:"color"`
		Timezone            string `json:"timezone"`
		WeekStart           int    `json:"week_start"`
		MediaCleanupDays    int    `json:"media_cleanup_days" enum:"14" default:"14" deprecated:"true" doc:"Deprecated compatibility value. Always 14; temporary-media cleanup cannot be configured."`
		RandomDelayMinutes  int    `json:"random_delay_minutes"`
		SlotStartHour       int    `json:"slot_start_hour"`
		SlotEndHour         int    `json:"slot_end_hour"`
		SlotIntervalMinutes int    `json:"slot_interval_minutes"`
		RequireClientReview bool   `json:"require_client_review" doc:"Whether every post needs an assigned client's approval of its current version before it can be scheduled or published"`
		ApproverReviewOnly  bool   `json:"approver_review_only" doc:"Whether members with the approver role are limited to posts sent to them for review plus scheduled and published posts"`
		AllowReviewLinks    bool   `json:"allow_review_links" doc:"Whether an approval through a review link counts when every post needs client review. Links are always available when it does not."`
	}
}

type UpdateWorkspaceSettingsInput struct {
	PathID string `path:"id" doc:"Workspace ID"`
	Body   struct {
		Name                *string `json:"name,omitempty" minLength:"1" maxLength:"100" doc:"Workspace name"`
		AvatarURL           *string `json:"avatar_url,omitempty"`
		Color               *string `json:"color,omitempty" pattern:"^#[0-9A-Fa-f]{6}$" doc:"Workspace accent color as a six-digit hex value"`
		Timezone            *string `json:"timezone,omitempty"`
		WeekStart           *int    `json:"week_start,omitempty"`
		MediaCleanupDays    *int    `json:"media_cleanup_days,omitempty" deprecated:"true" doc:"Deprecated and ignored. Temporary media always becomes eligible after 14 unused days."`
		RandomDelayMinutes  *int    `json:"random_delay_minutes,omitempty"`
		SlotStartHour       *int    `json:"slot_start_hour,omitempty"`
		SlotEndHour         *int    `json:"slot_end_hour,omitempty"`
		SlotIntervalMinutes *int    `json:"slot_interval_minutes,omitempty"`
		RequireClientReview *bool   `json:"require_client_review,omitempty" doc:"Require an assigned client's approval for every post. Enabling needs client reviews on this deployment; disabling needs a signed-in browser session."`
		ApproverReviewOnly  *bool   `json:"approver_review_only,omitempty" doc:"Limit members with the approver role to posts sent to them for review plus scheduled and published posts. They can no longer read other drafts or the media library, or connect accounts."`
		AllowReviewLinks    *bool   `json:"allow_review_links,omitempty" doc:"Let an approval through a review link count when every post needs client review. Enabling needs a signed-in browser session."`
	}
}

type UpdateWorkspaceSettingsOutput struct {
	Body struct {
		Name                string `json:"name"`
		AvatarURL           string `json:"avatar_url"`
		Color               string `json:"color"`
		Timezone            string `json:"timezone"`
		WeekStart           int    `json:"week_start"`
		MediaCleanupDays    int    `json:"media_cleanup_days" enum:"14" default:"14" deprecated:"true" doc:"Deprecated compatibility value. Always 14; temporary-media cleanup cannot be configured."`
		RandomDelayMinutes  int    `json:"random_delay_minutes"`
		SlotStartHour       int    `json:"slot_start_hour"`
		SlotEndHour         int    `json:"slot_end_hour"`
		SlotIntervalMinutes int    `json:"slot_interval_minutes"`
		RequireClientReview bool   `json:"require_client_review" doc:"Whether every post needs an assigned client's approval of its current version before it can be scheduled or published"`
		ApproverReviewOnly  bool   `json:"approver_review_only" doc:"Whether members with the approver role are limited to posts sent to them for review plus scheduled and published posts"`
		AllowReviewLinks    bool   `json:"allow_review_links" doc:"Whether an approval through a review link counts when every post needs client review. Links are always available when it does not."`
	}
}

func (h *WorkspaceHandler) GetWorkspaceSettings(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-workspace-settings",
		Method:      http.MethodGet,
		Path:        "/workspaces/{id}/settings",
		Summary:     "Get workspace settings",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404},
	}, func(ctx context.Context, input *GetWorkspaceSettingsInput) (*GetWorkspaceSettingsOutput, error) {
		userID := middleware.GetUserID(ctx)
		settings, allowed, err := (appReadModel{db: h.db}).workspaceSettings(ctx, input.PathID, userID)
		if err != nil {
			switch {
			case errors.Is(err, errValidateSettingsReadAccess):
				return nil, huma.Error500InternalServerError(errValidateWorkspaceAccess)
			case errors.Is(err, sql.ErrNoRows):
				return nil, huma.Error404NotFound("workspace not found")
			default:
				return nil, huma.Error500InternalServerError("failed to fetch workspace")
			}
		}
		if !allowed {
			return nil, huma.Error403Forbidden(errWorkspaceAccessDenied)
		}

		return &GetWorkspaceSettingsOutput{Body: struct {
			Name                string `json:"name"`
			AvatarURL           string `json:"avatar_url"`
			Color               string `json:"color"`
			Timezone            string `json:"timezone"`
			WeekStart           int    `json:"week_start"`
			MediaCleanupDays    int    `json:"media_cleanup_days" enum:"14" default:"14" deprecated:"true" doc:"Deprecated compatibility value. Always 14; temporary-media cleanup cannot be configured."`
			RandomDelayMinutes  int    `json:"random_delay_minutes"`
			SlotStartHour       int    `json:"slot_start_hour"`
			SlotEndHour         int    `json:"slot_end_hour"`
			SlotIntervalMinutes int    `json:"slot_interval_minutes"`
			RequireClientReview bool   `json:"require_client_review" doc:"Whether every post needs an assigned client's approval of its current version before it can be scheduled or published"`
			ApproverReviewOnly  bool   `json:"approver_review_only" doc:"Whether members with the approver role are limited to posts sent to them for review plus scheduled and published posts"`
			AllowReviewLinks    bool   `json:"allow_review_links" doc:"Whether an approval through a review link counts when every post needs client review. Links are always available when it does not."`
		}{
			Name:                settings.Name,
			AvatarURL:           settings.AvatarURL,
			Color:               settings.Color,
			Timezone:            settings.Timezone,
			WeekStart:           settings.WeekStart,
			MediaCleanupDays:    settings.MediaCleanupDays,
			RandomDelayMinutes:  settings.RandomDelayMinutes,
			SlotStartHour:       settings.SlotStartHour,
			SlotEndHour:         settings.SlotEndHour,
			SlotIntervalMinutes: settings.SlotIntervalMinutes,
			RequireClientReview: settings.RequireClientReview,
			ApproverReviewOnly:  settings.ApproverReviewOnly,
			AllowReviewLinks:    settings.AllowReviewLinks,
		}}, nil
	})
}

//nolint:gocyclo
func (h *WorkspaceHandler) UpdateWorkspaceSettings(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "update-workspace-settings",
		Method:      http.MethodPatch,
		Path:        "/workspaces/{id}/settings",
		Summary:     "Update workspace settings",
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404, 409},
	}, func(ctx context.Context, input *UpdateWorkspaceSettingsInput) (*UpdateWorkspaceSettingsOutput, error) {
		userID := middleware.GetUserID(ctx)
		if err := requireWorkspaceLevel(ctx, h.db, input.PathID, userID, workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}

		var workspace models.Workspace
		err := h.db.NewSelect().Model(&workspace).Where("id = ?", input.PathID).Scan(ctx)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, huma.Error404NotFound("workspace not found")
			}
			return nil, huma.Error500InternalServerError("failed to fetch workspace")
		}

		if input.Body.Timezone != nil {
			timezone, valid := normalizedWorkspaceTimezone(*input.Body.Timezone)
			if !valid {
				return nil, huma.Error400BadRequest("The timezone is not valid. Pick one from the list, for example Europe/Rome.")
			}
			workspace.Timezone = timezone
		}
		if input.Body.Name != nil {
			name := strings.TrimSpace(*input.Body.Name)
			if name == "" {
				return nil, huma.Error400BadRequest("Enter a name for the workspace.")
			}
			workspace.Name = name
		}
		if input.Body.AvatarURL != nil {
			avatarURL := strings.TrimSpace(*input.Body.AvatarURL)
			if len(avatarURL) > 1000 {
				return nil, huma.Error400BadRequest("The avatar URL is longer than 1000 characters. Use a shorter URL.")
			}
			workspace.AvatarURL = avatarURL
		}
		if input.Body.Color != nil {
			color, valid := normalizedWorkspaceColorInput(*input.Body.Color)
			if !valid {
				return nil, huma.Error400BadRequest("The workspace color must be a six-digit hex value such as #3366FF.")
			}
			workspace.Color = color
		}
		if input.Body.WeekStart != nil {
			if *input.Body.WeekStart < 0 || *input.Body.WeekStart > 1 {
				return nil, huma.Error400BadRequest("week_start must be 0 (Sunday) or 1 (Monday)")
			}
			workspace.WeekStart = *input.Body.WeekStart
		}
		if input.Body.RandomDelayMinutes != nil {
			if *input.Body.RandomDelayMinutes < 0 || *input.Body.RandomDelayMinutes > 60 {
				return nil, huma.Error400BadRequest("random_delay_minutes must be between 0 and 60")
			}
			workspace.RandomDelayMinutes = *input.Body.RandomDelayMinutes
		}
		if input.Body.SlotStartHour != nil {
			if *input.Body.SlotStartHour < 0 || *input.Body.SlotStartHour > 23 {
				return nil, huma.Error400BadRequest("slot_start_hour must be between 0 and 23")
			}
			workspace.SlotStartHour = *input.Body.SlotStartHour
		}
		if input.Body.SlotEndHour != nil {
			if *input.Body.SlotEndHour < 0 || *input.Body.SlotEndHour > 23 {
				return nil, huma.Error400BadRequest("slot_end_hour must be between 0 and 23")
			}
			workspace.SlotEndHour = *input.Body.SlotEndHour
		}
		if (input.Body.SlotStartHour != nil || input.Body.SlotEndHour != nil) && workspace.SlotStartHour > workspace.SlotEndHour {
			return nil, huma.Error400BadRequest("The last posting hour must be the same as or later than the first posting hour.")
		}
		if input.Body.SlotIntervalMinutes != nil {
			if *input.Body.SlotIntervalMinutes < 1 || *input.Body.SlotIntervalMinutes > 180 {
				return nil, huma.Error400BadRequest("slot_interval_minutes must be between 1 and 180")
			}
			workspace.SlotIntervalMinutes = *input.Body.SlotIntervalMinutes
		}

		if input.Body.RequireClientReview != nil && *input.Body.RequireClientReview != workspace.RequireClientReview {
			if err := requireClientReviewChangeAllowed(ctx, *input.Body.RequireClientReview); err != nil {
				return nil, err
			}
			workspace.RequireClientReview = *input.Body.RequireClientReview
		}

		if input.Body.ApproverReviewOnly != nil && *input.Body.ApproverReviewOnly != workspace.ApproverReviewOnly {
			// Releasing approvers opens every draft to them, so a leaked
			// automation credential must not be able to do it.
			if !*input.Body.ApproverReviewOnly && strings.TrimSpace(middleware.GetSessionID(ctx)) == "" {
				return nil, huma.Error403Forbidden("a signed-in browser session is required to stop limiting approvers to review")
			}
			workspace.ApproverReviewOnly = *input.Body.ApproverReviewOnly
		}

		if input.Body.AllowReviewLinks != nil && *input.Body.AllowReviewLinks != workspace.AllowReviewLinks {
			// A link can be approved by whoever holds it, so an automation
			// credential must not be able to open that way past the requirement.
			if *input.Body.AllowReviewLinks && strings.TrimSpace(middleware.GetSessionID(ctx)) == "" {
				return nil, huma.Error403Forbidden("a signed-in browser session is required to accept approvals through a link")
			}
			workspace.AllowReviewLinks = *input.Body.AllowReviewLinks
		}

		_, err = h.db.NewUpdate().Model(&workspace).
			Column("name", "avatar_url", "color", "timezone", "week_start", "random_delay_minutes", "slot_start_hour", "slot_end_hour", "slot_interval_minutes", "require_client_review", "approver_review_only", "allow_review_links").
			Where("id = ?", input.PathID).
			Exec(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to update workspace")
		}

		return &UpdateWorkspaceSettingsOutput{Body: struct {
			Name                string `json:"name"`
			AvatarURL           string `json:"avatar_url"`
			Color               string `json:"color"`
			Timezone            string `json:"timezone"`
			WeekStart           int    `json:"week_start"`
			MediaCleanupDays    int    `json:"media_cleanup_days" enum:"14" default:"14" deprecated:"true" doc:"Deprecated compatibility value. Always 14; temporary-media cleanup cannot be configured."`
			RandomDelayMinutes  int    `json:"random_delay_minutes"`
			SlotStartHour       int    `json:"slot_start_hour"`
			SlotEndHour         int    `json:"slot_end_hour"`
			SlotIntervalMinutes int    `json:"slot_interval_minutes"`
			RequireClientReview bool   `json:"require_client_review" doc:"Whether every post needs an assigned client's approval of its current version before it can be scheduled or published"`
			ApproverReviewOnly  bool   `json:"approver_review_only" doc:"Whether members with the approver role are limited to posts sent to them for review plus scheduled and published posts"`
			AllowReviewLinks    bool   `json:"allow_review_links" doc:"Whether an approval through a review link counts when every post needs client review. Links are always available when it does not."`
		}{
			Name:                workspace.Name,
			AvatarURL:           workspace.AvatarURL,
			Color:               normalizedWorkspaceColor(workspace.Color),
			Timezone:            workspace.Timezone,
			WeekStart:           workspace.WeekStart,
			MediaCleanupDays:    medialifecycle.TemporaryIdleDays,
			RandomDelayMinutes:  workspace.RandomDelayMinutes,
			SlotStartHour:       workspace.SlotStartHour,
			SlotEndHour:         workspace.SlotEndHour,
			SlotIntervalMinutes: workspace.SlotIntervalMinutes,
			RequireClientReview: workspace.RequireClientReview,
			ApproverReviewOnly:  workspace.ApproverReviewOnly,
			AllowReviewLinks:    workspace.AllowReviewLinks,
		}}, nil
	})
}

// requireClientReviewChangeAllowed keeps the safeguard enforceable: it can only be
// enabled where clients can receive reviews, and an API token cannot disable the
// control that restrains automations.
func requireClientReviewChangeAllowed(ctx context.Context, enable bool) error {
	if enable && !config.ClientReviewsEnabled() {
		return huma.Error409Conflict("client reviews are not enabled on this deployment")
	}
	if !enable && strings.TrimSpace(middleware.GetSessionID(ctx)) == "" {
		return huma.Error403Forbidden("a signed-in browser session is required to stop requiring client review")
	}
	return nil
}

func normalizedWorkspaceTimezone(value string) (string, bool) {
	timezone := strings.TrimSpace(value)
	if timezone == "" || timezone == "Local" {
		return "", false
	}
	if _, err := time.LoadLocation(timezone); err != nil {
		return "", false
	}
	return timezone, true
}

const defaultWorkspaceColor = "#f97316"

func normalizedWorkspaceColor(value string) string {
	color, valid := normalizedWorkspaceColorInput(value)
	if !valid {
		return defaultWorkspaceColor
	}
	return color
}

func normalizedWorkspaceColorInput(value string) (string, bool) {
	color := strings.ToLower(strings.TrimSpace(value))
	if len(color) != 7 || color[0] != '#' {
		return "", false
	}
	for _, digit := range color[1:] {
		if (digit < '0' || digit > '9') && (digit < 'a' || digit > 'f') {
			return "", false
		}
	}
	return color, true
}

// lockWorkspaceRow serializes Workspace-scoped admission (media quota, batch
// schedule placement) on the Workspace row. FOR NO KEY UPDATE does not write
// the row and does not block inserts of rows that reference the Workspace.
// A missing Workspace is not an error here; the admission checks that follow
// report it.
func lockWorkspaceRow(ctx context.Context, db bun.IDB, workspaceID string) error {
	var lockedID string
	err := db.NewSelect().Model((*models.Workspace)(nil)).Column("id").
		Where("id = ?", workspaceID).For("NO KEY UPDATE").Scan(ctx, &lockedID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	return err
}
