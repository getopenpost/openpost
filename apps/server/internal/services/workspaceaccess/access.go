package workspaceaccess

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"sync/atomic"
	"time"

	"github.com/openpost/backend/internal/textutil"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/uptrace/bun"
)

// Level is the required Workspace access level for an application action.
type Level string

const (
	LevelRead       Level = "read"
	LevelEdit       Level = "edit"
	LevelAdminister Level = "administer"
	// LevelConnect covers starting and completing an account connection. It sits
	// below LevelEdit on purpose: connecting an account changes who may publish
	// as that account, but it does not change any content.
	LevelConnect Level = "connect"
	// LevelApprove covers deciding a parked approval. It is separate from
	// LevelAdminister so a role can be trusted with a decision without being
	// trusted with the workspace.
	LevelApprove Level = "approve"
	// LevelReview is the scoped read a review-only approver keeps. Every role
	// that reads the workspace satisfies it, so asking for it instead of
	// LevelRead never widens access. An endpoint that asks for it accepts a
	// duty: when Decision.ReviewOnly is set it must confine what it returns to
	// publicationauth's review scope, or to the caller's own records.
	LevelReview Level = "review"
)

// ActorFacts are the transport-independent facts known after authentication.
type ActorFacts struct {
	UserID                 string
	SessionID              string
	TokenID                string
	ClientID               string
	CredentialWorkspaceID  string
	ExternalInstallationID string
}

// CreationPrincipal keeps browser retries valid across session renewal while
// isolating API credentials even when they belong to the same user.
func (a ActorFacts) CreationPrincipal() string {
	if a.TokenID != "" {
		return "token:" + a.TokenID
	}
	if a.ExternalInstallationID != "" {
		return "installation:" + a.ExternalInstallationID + ":" + a.UserID
	}
	if a.UserID == "" {
		return ""
	}
	return "user:" + a.UserID
}

// StoredAuthority is exact authorization evidence persisted by a workflow
// while an authenticated actor is present. Recovery and token-consumption
// paths use it instead of fabricating a current actor.
type StoredAuthority struct {
	UserID             string
	WorkspaceID        string
	OrganizationID     string
	IdentityProviderID string
	AssuredAt          time.Time
}

// Decision separates a safe authorization denial from an operational failure.
type Decision struct {
	Allowed bool
	Level   Level
	Role    string
	Reason  string
	// ReviewOnly reports that the member is an approver in a workspace that
	// confines approvers to review. It is set whenever membership resolves,
	// whether or not the requested level was allowed.
	ReviewOnly bool
	// PlanMissing reports that the only thing in the way is a Hosted plan.
	PlanMissing    bool
	SSORequired    bool
	OrganizationID string
	ProviderID     string
	ProviderName   string
}

// Authorizer evaluates Workspace access using credential scope, Organization
// identity policy, active Workspace membership, and the role level required by
// the action. The DB may be a transaction so mutation callers can authorize
// against locked rows before writing.
type Authorizer struct {
	db bun.IDB
}

func NewAuthorizer(db bun.IDB) Authorizer {
	return Authorizer{db: db}
}

var plansRequired atomic.Bool

// RequirePlans turns the Hosted plan rule on for this process. Self-hosted
// servers have no plans and never call it.
func RequirePlans(required bool) {
	plansRequired.Store(required)
}

// PlanMissing reports whether a Hosted workspace has no plan yet, or no plan
// anymore. Such a workspace can be read, administered and deleted, but nobody
// creates content or connects accounts in it.
func PlanMissing(ctx context.Context, db bun.IDB, workspaceID string) (bool, error) {
	if !plansRequired.Load() {
		return false, nil
	}
	covered, err := entitlements.WorkspaceHasPlan(ctx, db, workspaceID)
	return !covered, err
}

// PlanMissingByWorkspace reports which of the requested Hosted workspaces lack
// a covering plan, in a single query.
func PlanMissingByWorkspace(ctx context.Context, db bun.IDB, workspaceIDs []string) (map[string]bool, error) {
	missing := make(map[string]bool, len(workspaceIDs))
	if !plansRequired.Load() || len(workspaceIDs) == 0 {
		return missing, nil
	}
	covered, err := entitlements.WorkspacesWithPlan(ctx, db, workspaceIDs)
	if err != nil {
		return nil, err
	}
	for _, id := range workspaceIDs {
		missing[id] = !covered[id]
	}
	return missing, nil
}

func levelNeedsPlan(level Level) bool {
	return level == LevelEdit || level == LevelConnect
}

// CredentialAllowsWorkspace applies only the authenticated credential's
// optional Workspace boundary. It is used before membership exists, such as
// invitation acceptance; ordinary application actions use Authorize.
func CredentialAllowsWorkspace(actor ActorFacts, workspaceID string) bool {
	actor = normalizeActor(actor)
	workspaceID = strings.TrimSpace(workspaceID)
	return workspaceID != "" && (actor.CredentialWorkspaceID == "" || actor.CredentialWorkspaceID == workspaceID)
}

// AuthorizePreMembership verifies the credential boundary and Organization
// identity policy for a flow that may create membership. Invitation acceptance
// is the only ordinary caller; content actions must use Authorize.
func (a Authorizer) AuthorizePreMembership(ctx context.Context, workspaceID string, actor ActorFacts) (Decision, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	actor = normalizeActor(actor)
	decision := Decision{Level: LevelRead}
	if actor.UserID == "" || !CredentialAllowsWorkspace(actor, workspaceID) {
		decision.Reason = "credential is bound to another workspace"
		return decision, nil
	}
	identityDecision, err := identity.EvaluateWorkspaceAccess(ctx, a.db, workspaceID, actor.UserID, actor.SessionID, actor.TokenID)
	if err != nil {
		return Decision{}, err
	}
	applyIdentityDecision(&decision, identityDecision)
	if !identityDecision.Allowed {
		decision.Reason = textutil.FirstNonEmpty(identityDecision.Reason, "credential does not satisfy organization policy")
		return decision, nil
	}
	decision.Allowed = true
	return decision, nil
}

func (a Authorizer) externalInstallationGranted(ctx context.Context, workspaceID string, actor ActorFacts) (bool, error) {
	count, err := a.db.NewSelect().TableExpr("external_app_workspace_grants AS workspace_grant").
		Join("JOIN external_app_installations AS installation ON installation.id = workspace_grant.installation_id").
		Where("workspace_grant.installation_id = ? AND workspace_grant.workspace_id = ?", actor.ExternalInstallationID, workspaceID).
		Where("installation.sponsor_user_id = ?", actor.UserID).
		Where("installation.revoked_at IS NULL AND workspace_grant.revoked_at IS NULL").Count(ctx)
	return count == 1, err
}

func (a Authorizer) requirePlan(ctx context.Context, workspaceID string, decision Decision) (Decision, error) {
	missing, err := PlanMissing(ctx, a.db, workspaceID)
	if err != nil {
		return Decision{}, err
	}
	decision.PlanMissing, decision.Allowed = missing, !missing
	if missing {
		decision.Reason = "this workspace needs a plan"
	}
	return decision, nil
}

func (a Authorizer) Authorize(ctx context.Context, workspaceID string, actor ActorFacts, level Level) (Decision, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	actor = normalizeActor(actor)
	level = normalizeLevel(level)
	decision := Decision{Level: level}
	if workspaceID == "" || actor.UserID == "" {
		decision.Reason = "workspace access denied"
		return decision, nil
	}
	if actor.CredentialWorkspaceID != "" && actor.CredentialWorkspaceID != workspaceID {
		decision.Reason = "credential is bound to another workspace"
		return decision, nil
	}
	needsPlan := levelNeedsPlan(level)
	if actor.ExternalInstallationID != "" {
		granted, err := a.externalInstallationGranted(ctx, workspaceID, actor)
		if err != nil {
			return Decision{}, err
		}
		if !granted {
			decision.Reason = "external application is not granted this workspace"
			return decision, nil
		}
		level = LevelAdminister
		decision.Level = level
	}

	member, err := identity.LoadWorkspaceMembership(ctx, a.db, workspaceID, actor.UserID)
	if errors.Is(err, sql.ErrNoRows) {
		decision.Reason = "active workspace membership required"
		return decision, nil
	}
	if err != nil {
		return Decision{}, err
	}
	decision.Role = member.Role
	decision.ReviewOnly = member.Role == models.WorkspaceRoleApprover && member.ApproverReviewOnly
	if !memberHoldsLevel(member.Role, level, decision.ReviewOnly) {
		decision.Reason = "workspace role does not allow this action"
		return decision, nil
	}

	identityDecision, err := member.EvaluateAccess(ctx, a.db, actor.UserID, actor.SessionID, actor.TokenID)
	if err != nil {
		return Decision{}, err
	}
	applyIdentityDecision(&decision, identityDecision)
	if !identityDecision.Allowed {
		decision.Reason = textutil.FirstNonEmpty(identityDecision.Reason, "credential does not satisfy organization policy")
		return decision, nil
	}
	if needsPlan {
		return a.requirePlan(ctx, workspaceID, decision)
	}
	decision.Allowed = true
	return decision, nil
}

// AuthorizeMany evaluates Workspace access across multiple workspaces in a
// bounded number of queries, returning identical Decisions to calling Authorize
// per workspace.
func (a Authorizer) AuthorizeMany(ctx context.Context, workspaceIDs []string, actor ActorFacts, level Level) (map[string]Decision, error) {
	actor = normalizeActor(actor)
	level = normalizeLevel(level)

	uniqueIDs := uniqueTrimmedWorkspaceIDs(workspaceIDs)
	decisions := make(map[string]Decision, len(uniqueIDs))
	if len(uniqueIDs) == 0 {
		return decisions, nil
	}
	if len(uniqueIDs) == 1 {
		decision, err := a.Authorize(ctx, uniqueIDs[0], actor, level)
		if err != nil {
			return nil, err
		}
		decisions[uniqueIDs[0]] = decision
		return decisions, nil
	}
	if actor.UserID == "" {
		for _, id := range uniqueIDs {
			decisions[id] = Decision{Level: level, Reason: "workspace access denied"}
		}
		return decisions, nil
	}

	eligible := filterCredentialScopeWorkspaces(uniqueIDs, actor, level, decisions)
	if len(eligible) == 0 {
		return decisions, nil
	}

	needsPlan := levelNeedsPlan(level)
	effectiveLevel := level
	if actor.ExternalInstallationID != "" {
		var err error
		eligible, err = a.filterExternalInstallationGrants(ctx, eligible, actor, level, decisions)
		if err != nil || len(eligible) == 0 {
			return decisions, err
		}
		effectiveLevel = LevelAdminister
	}

	planCheckIDs, err := a.evaluateMembershipDecisions(ctx, eligible, actor, effectiveLevel, needsPlan, decisions)
	if err != nil || len(planCheckIDs) == 0 {
		return decisions, err
	}
	return decisions, a.applyPlanDecisions(ctx, planCheckIDs, decisions)
}

func uniqueTrimmedWorkspaceIDs(workspaceIDs []string) []string {
	uniqueIDs := make([]string, 0, len(workspaceIDs))
	seen := make(map[string]struct{}, len(workspaceIDs))
	for _, rawID := range workspaceIDs {
		id := strings.TrimSpace(rawID)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}
	return uniqueIDs
}

func filterCredentialScopeWorkspaces(ids []string, actor ActorFacts, level Level, decisions map[string]Decision) []string {
	if actor.CredentialWorkspaceID == "" {
		return ids
	}
	eligible := make([]string, 0, 1)
	for _, id := range ids {
		if actor.CredentialWorkspaceID != id {
			decisions[id] = Decision{Level: level, Reason: "credential is bound to another workspace"}
			continue
		}
		eligible = append(eligible, id)
	}
	return eligible
}

func (a Authorizer) filterExternalInstallationGrants(
	ctx context.Context,
	eligible []string,
	actor ActorFacts,
	level Level,
	decisions map[string]Decision,
) ([]string, error) {
	var grantedIDs []string
	err := a.db.NewSelect().
		TableExpr("external_app_workspace_grants AS workspace_grant").
		ColumnExpr("DISTINCT workspace_grant.workspace_id").
		Join("JOIN external_app_installations AS installation ON installation.id = workspace_grant.installation_id").
		Where("workspace_grant.installation_id = ? AND workspace_grant.workspace_id IN (?)", actor.ExternalInstallationID, bun.List(eligible)).
		Where("installation.sponsor_user_id = ?", actor.UserID).
		Where("installation.revoked_at IS NULL AND workspace_grant.revoked_at IS NULL").
		Scan(ctx, &grantedIDs)
	if err != nil {
		return nil, err
	}
	granted := make(map[string]struct{}, len(grantedIDs))
	for _, id := range grantedIDs {
		granted[id] = struct{}{}
	}
	nextEligible := make([]string, 0, len(grantedIDs))
	for _, id := range eligible {
		if _, ok := granted[id]; !ok {
			decisions[id] = Decision{Level: level, Reason: "external application is not granted this workspace"}
			continue
		}
		nextEligible = append(nextEligible, id)
	}
	return nextEligible, nil
}

func (a Authorizer) evaluateMembershipDecisions(
	ctx context.Context,
	eligible []string,
	actor ActorFacts,
	effectiveLevel Level,
	needsPlan bool,
	decisions map[string]Decision,
) ([]string, error) {
	memberships, err := identity.LoadWorkspaceMemberships(ctx, a.db, eligible, actor.UserID)
	if err != nil {
		return nil, err
	}
	var planCheckIDs []string
	for _, id := range eligible {
		decision := Decision{Level: effectiveLevel}
		member, ok := memberships[id]
		if !ok {
			decision.Reason = "active workspace membership required"
			decisions[id] = decision
			continue
		}
		decision.Role = member.Role
		decision.ReviewOnly = member.Role == models.WorkspaceRoleApprover && member.ApproverReviewOnly
		if !memberHoldsLevel(member.Role, effectiveLevel, decision.ReviewOnly) {
			decision.Reason = "workspace role does not allow this action"
			decisions[id] = decision
			continue
		}
		identityDecision, err := member.EvaluateAccess(ctx, a.db, actor.UserID, actor.SessionID, actor.TokenID)
		if err != nil {
			return nil, err
		}
		applyIdentityDecision(&decision, identityDecision)
		if !identityDecision.Allowed {
			decision.Reason = textutil.FirstNonEmpty(identityDecision.Reason, "credential does not satisfy organization policy")
			decisions[id] = decision
			continue
		}
		if needsPlan {
			decisions[id] = decision
			planCheckIDs = append(planCheckIDs, id)
			continue
		}
		decision.Allowed = true
		decisions[id] = decision
	}
	return planCheckIDs, nil
}

func (a Authorizer) applyPlanDecisions(ctx context.Context, planCheckIDs []string, decisions map[string]Decision) error {
	missingByWorkspace, err := PlanMissingByWorkspace(ctx, a.db, planCheckIDs)
	if err != nil {
		return err
	}
	for _, id := range planCheckIDs {
		decision := decisions[id]
		missing := missingByWorkspace[id]
		decision.PlanMissing = missing
		decision.Allowed = !missing
		if missing {
			decision.Reason = "this workspace needs a plan"
		}
		decisions[id] = decision
	}
	return nil
}

// AuthorizeStored verifies the exact persisted Workspace scope and current
// membership level. Identity assurance is the immutable evidence accepted by
// the initiating flow; this path never represents it as a live session/token.
func (a Authorizer) AuthorizeStored(ctx context.Context, authority StoredAuthority, level Level) (Decision, error) {
	authority.UserID = strings.TrimSpace(authority.UserID)
	authority.WorkspaceID = strings.TrimSpace(authority.WorkspaceID)
	authority.OrganizationID = strings.TrimSpace(authority.OrganizationID)
	decision := Decision{Level: normalizeLevel(level)}
	if authority.UserID == "" || authority.WorkspaceID == "" {
		decision.Reason = "stored workspace authority is incomplete"
		return decision, nil
	}
	var workspace models.Workspace
	if err := a.db.NewSelect().Model(&workspace).Column("id", "organization_id").Where("id = ?", authority.WorkspaceID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			decision.Reason = "stored workspace authority is unavailable"
			return decision, nil
		}
		return Decision{}, err
	}
	if authority.OrganizationID != "" && authority.OrganizationID != workspace.OrganizationID {
		decision.Reason = "stored organization scope no longer matches workspace"
		return decision, nil
	}
	var member models.WorkspaceMember
	if err := a.db.NewSelect().Model(&member).
		Where("workspace_id = ? AND user_id = ? AND status = ?", authority.WorkspaceID, authority.UserID, models.WorkspaceMemberStatusActive).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			decision.Reason = "active workspace membership required"
			return decision, nil
		}
		return Decision{}, err
	}
	decision.Role = member.Role
	reviewOnly, err := a.approverReviewOnly(ctx, authority.WorkspaceID, member.Role)
	if err != nil {
		return Decision{}, err
	}
	decision.ReviewOnly = reviewOnly
	if !memberHoldsLevel(member.Role, level, reviewOnly) {
		decision.Reason = "workspace role does not allow this action"
		return decision, nil
	}
	decision.Allowed = true
	decision.OrganizationID = workspace.OrganizationID
	decision.ProviderID = strings.TrimSpace(authority.IdentityProviderID)
	return decision, nil
}

// approverReviewOnly reports whether this member is an approver in a workspace that
// confines approvers to review. Only the approver role is ever confined, so other
// roles skip the lookup. A missing workspace row confines nobody: membership
// was already required, and a member of no workspace reaches no content.
func (a Authorizer) approverReviewOnly(ctx context.Context, workspaceID, role string) (bool, error) {
	if role != models.WorkspaceRoleApprover {
		return false, nil
	}
	return a.db.NewSelect().Model((*models.Workspace)(nil)).
		Where("id = ? AND approver_review_only = ?", workspaceID, true).
		Exists(ctx)
}

// ConfinedToReview reports whether the user holds the approver role in a
// workspace that confines approvers to review. Code that addresses members
// without a request, such as notification producers, asks it before handing a
// member something from outside the review scope. It ignores membership
// status on purpose, so a suspended approver is treated as confined too.
func ConfinedToReview(ctx context.Context, db bun.IDB, workspaceID, userID string) (bool, error) {
	return db.NewSelect().TableExpr("workspace_members AS member").
		Join("JOIN workspaces AS workspace ON workspace.id = member.workspace_id").
		Where("member.workspace_id = ? AND member.user_id = ? AND member.role = ?", workspaceID, userID, models.WorkspaceRoleApprover).
		Where("workspace.approver_review_only = ?", true).
		Exists(ctx)
}

// memberHoldsLevel reports whether a member may act at the level: the role must
// grant it, and a review-only approver must also keep it.
func memberHoldsLevel(role string, level Level, reviewOnly bool) bool {
	return roleMeetsLevel(role, level) && (!reviewOnly || reviewOnlyKeepsLevel(level))
}

// reviewOnlyKeepsLevel lists the levels a review-only approver still holds. It is
// an allowlist on purpose: a level added to this package later is denied to
// review-only approvers until someone decides otherwise here.
func reviewOnlyKeepsLevel(level Level) bool {
	switch normalizeLevel(level) {
	case LevelReview, LevelApprove:
		return true
	default:
		return false
	}
}

func applyIdentityDecision(decision *Decision, identityDecision identity.WorkspaceAccessDecision) {
	decision.SSORequired = identityDecision.SSORequired
	decision.OrganizationID = identityDecision.OrganizationID
	decision.ProviderID = identityDecision.ProviderID
	decision.ProviderName = identityDecision.ProviderName
}

func normalizeActor(actor ActorFacts) ActorFacts {
	actor.UserID = strings.TrimSpace(actor.UserID)
	actor.SessionID = strings.TrimSpace(actor.SessionID)
	actor.TokenID = strings.TrimSpace(actor.TokenID)
	actor.ClientID = strings.TrimSpace(actor.ClientID)
	actor.CredentialWorkspaceID = strings.TrimSpace(actor.CredentialWorkspaceID)
	actor.ExternalInstallationID = strings.TrimSpace(actor.ExternalInstallationID)
	return actor
}

// normalizeLevel canonicalizes a requested level. An unrecognized level falls
// back to LevelRead, so every level this package can be asked for must be
// listed here; an omission would silently downgrade the requirement rather
// than deny it.
func normalizeLevel(level Level) Level {
	switch level {
	case LevelEdit, LevelAdminister, LevelConnect, LevelApprove, LevelReview:
		return level
	default:
		return LevelRead
	}
}

// roleMeetsLevel is the single place a role is turned into a capability. Every
// role is listed explicitly in each branch so adding one is a deliberate act.
func roleMeetsLevel(role string, level Level) bool {
	switch normalizeLevel(level) {
	case LevelRead, LevelReview:
		return role == models.WorkspaceRoleAdmin ||
			role == models.WorkspaceRoleEditor ||
			role == models.WorkspaceRoleApprover ||
			role == models.WorkspaceRoleViewer
	case LevelConnect:
		return role == models.WorkspaceRoleAdmin ||
			role == models.WorkspaceRoleEditor ||
			role == models.WorkspaceRoleApprover
	case LevelApprove:
		return role == models.WorkspaceRoleAdmin ||
			role == models.WorkspaceRoleApprover
	case LevelEdit:
		return role == models.WorkspaceRoleAdmin || role == models.WorkspaceRoleEditor
	case LevelAdminister:
		return role == models.WorkspaceRoleAdmin
	default:
		return false
	}
}

// RoleMeetsLevel exposes the role-to-capability mapping for callers that have
// already authorized the actor and only need to report a finer-grained
// capability, such as a workspace summary telling the UI whether to offer the
// account-connection controls. It answers only about the role: it does not
// evaluate membership, credential scope, or identity policy, so it must never
// replace Authorize for an action that changes state.
func RoleMeetsLevel(role string, level Level) bool {
	return roleMeetsLevel(role, level)
}

// knownRoles is every role this package can resolve. RolesMeetingLevel derives
// its answer from this list, so a role added to the model without being added
// here would be invisible to that helper.
var knownRoles = []string{
	models.WorkspaceRoleAdmin,
	models.WorkspaceRoleEditor,
	models.WorkspaceRoleApprover,
	models.WorkspaceRoleViewer,
}

// RolesMeetingLevel returns the roles that satisfy a level, derived from the
// same matrix that authorizes it. Callers that need to address everyone who may
// perform an action — telling the people who can approve that a post is waiting
// — use this instead of restating the rule, because a restated rule drifts: it
// is written once, the matrix changes, and the audience silently stops
// including the people the action is actually waiting for.
//
// The answer is derived by asking roleMeetsLevel, never by repeating it, so the
// two can never disagree. It is a capability question only; it does not evaluate
// membership, credential scope, or identity policy.
func RolesMeetingLevel(level Level) []string {
	roles := make([]string, 0, len(knownRoles))
	for _, role := range knownRoles {
		if roleMeetsLevel(role, level) {
			roles = append(roles, role)
		}
	}
	return roles
}
