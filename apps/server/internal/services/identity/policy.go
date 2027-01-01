package identity

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

const legacyOrganizationSSOTokensAllow = "allow"

type Policy struct {
	OrganizationID          string   `json:"organization_id"`
	Mode                    string   `json:"mode"`
	ProviderIDs             []string `json:"provider_ids"`
	AssuranceMaxAgeSeconds  int      `json:"assurance_max_age_seconds"`
	PasswordLoginAllowed    bool     `json:"password_login_allowed"`
	APITokenMode            string   `json:"api_token_mode" enum:"scoped,deny"`
	MaxTokenLifetimeSeconds int      `json:"max_token_lifetime_seconds"`
	RequireTokenReauth      bool     `json:"require_token_reauth"`
}

type WorkspaceAccessDecision struct {
	Allowed        bool
	SSORequired    bool
	OrganizationID string
	ProviderID     string
	ProviderName   string
	Reason         string
}

type OrganizationAccessDecision struct {
	Allowed     bool
	SSORequired bool
	ProviderID  string
	Reason      string
}

type TokenPolicyDecision struct {
	Allowed        bool
	OrganizationID string
	ProviderID     string
	AssuredAt      time.Time
	ExpiresAt      time.Time
}

func DefaultPolicy(organizationID string) Policy {
	return Policy{
		OrganizationID:          organizationID,
		Mode:                    models.OrganizationSSOModeDisabled,
		ProviderIDs:             []string{},
		AssuranceMaxAgeSeconds:  int(defaultAssuranceAge.Seconds()),
		PasswordLoginAllowed:    true,
		APITokenMode:            models.OrganizationSSOTokensScoped,
		MaxTokenLifetimeSeconds: int((30 * 24 * time.Hour).Seconds()),
		RequireTokenReauth:      true,
	}
}

func ParseProviderIDs(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return []string{}, nil
	}
	var values []string
	if err := json.Unmarshal([]byte(raw), &values); err != nil {
		return nil, err
	}
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" && !slices.Contains(result, value) {
			result = append(result, value)
		}
	}
	return result, nil
}

func policyFromModel(row models.OrganizationSSOPolicy) (Policy, error) {
	providers, err := ParseProviderIDs(row.ProviderIDs)
	if err != nil {
		return Policy{}, err
	}
	return Policy{
		OrganizationID:          row.OrganizationID,
		Mode:                    row.Mode,
		ProviderIDs:             providers,
		AssuranceMaxAgeSeconds:  row.AssuranceMaxAgeSeconds,
		PasswordLoginAllowed:    row.PasswordLoginAllowed,
		APITokenMode:            normalizeStoredAPITokenMode(row.APITokenMode),
		MaxTokenLifetimeSeconds: row.MaxTokenLifetimeSeconds,
		RequireTokenReauth:      row.RequireTokenReauth,
	}, nil
}

// Treat the retired organization-wide mode as workspace-scoped while a rolling
// upgrade can still read a row written before migration 084 completed.
func normalizeStoredAPITokenMode(mode string) string {
	switch mode {
	case legacyOrganizationSSOTokensAllow, models.OrganizationSSOTokensScoped:
		return models.OrganizationSSOTokensScoped
	case models.OrganizationSSOTokensDeny:
		return models.OrganizationSSOTokensDeny
	default:
		return models.OrganizationSSOTokensDeny
	}
}

func PolicyForOrganization(ctx context.Context, db bun.IDB, organizationID string) (Policy, error) {
	return policyForOrganization(ctx, db, organizationID)
}

func policyForOrganization(ctx context.Context, db bun.IDB, organizationID string) (Policy, error) {
	organizationID = strings.TrimSpace(organizationID)
	fallback := DefaultPolicy(organizationID)
	if organizationID == "" {
		return fallback, nil
	}
	var row models.OrganizationSSOPolicy
	if err := db.NewSelect().
		Model(&row).
		Where("organization_id = ?", organizationID).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fallback, nil
		}
		return Policy{}, err
	}
	return policyFromModel(row)
}

// WorkspaceMembership is an active member's role with everything the access
// decision needs about the workspace and its organization's SSO policy.
type WorkspaceMembership struct {
	Role               string
	ApproverReviewOnly bool
	workspace          models.Workspace
	policy             Policy
}

const workspaceMembershipQuery = `
SELECT member.role,
       COALESCE(workspace.id, ''),
       COALESCE(workspace.organization_id, ''),
       COALESCE(workspace.approver_review_only, false),
       policy.mode,
       policy.provider_ids::text,
       policy.assurance_max_age_seconds,
       policy.password_login_allowed,
       policy.api_token_mode,
       policy.max_token_lifetime_seconds,
       policy.require_token_reauth
FROM workspace_members AS member
LEFT JOIN workspaces AS workspace ON workspace.id = member.workspace_id
LEFT JOIN organization_sso_policies AS policy ON policy.organization_id = btrim(workspace.organization_id)
WHERE member.workspace_id = $1 AND member.user_id = $2 AND member.status = $3`

// LoadWorkspaceMembership reads one active membership in a single statement,
// because nearly every request asks. It returns sql.ErrNoRows when the user is
// not an active member.
func LoadWorkspaceMembership(ctx context.Context, db bun.IDB, workspaceID, userID string) (WorkspaceMembership, error) {
	var (
		membership        WorkspaceMembership
		mode, providerIDs sql.NullString
		tokenMode         sql.NullString
		maxAge, lifetime  sql.NullInt64
		password, reauth  sql.NullBool
	)
	if err := database.ScanPrepared(ctx, db, workspaceMembershipQuery,
		[]any{workspaceID, userID, models.WorkspaceMemberStatusActive},
		&membership.Role, &membership.workspace.ID, &membership.workspace.OrganizationID, &membership.ApproverReviewOnly,
		&mode, &providerIDs, &maxAge, &password, &tokenMode, &lifetime, &reauth,
	); err != nil {
		return WorkspaceMembership{}, err
	}
	organizationID := strings.TrimSpace(membership.workspace.OrganizationID)
	if !mode.Valid {
		membership.policy = DefaultPolicy(organizationID)
		return membership, nil
	}
	var err error
	membership.policy, err = policyFromModel(models.OrganizationSSOPolicy{
		OrganizationID: organizationID, Mode: mode.String, ProviderIDs: providerIDs.String,
		AssuranceMaxAgeSeconds: int(maxAge.Int64), PasswordLoginAllowed: password.Bool,
		APITokenMode: tokenMode.String, MaxTokenLifetimeSeconds: int(lifetime.Int64), RequireTokenReauth: reauth.Bool,
	})
	return membership, err
}

// LoadWorkspaceMemberships loads active workspace memberships, workspace
// metadata, and organization SSO policies for all requested workspaces in a
// single query.
func LoadWorkspaceMemberships(ctx context.Context, db bun.IDB, workspaceIDs []string, userID string) (map[string]WorkspaceMembership, error) {
	result := make(map[string]WorkspaceMembership, len(workspaceIDs))
	if len(workspaceIDs) == 0 {
		return result, nil
	}
	var rows []struct {
		WorkspaceID            string         `bun:"workspace_id"`
		Role                   string         `bun:"role"`
		ResolvedWorkspaceID    string         `bun:"resolved_workspace_id"`
		OrganizationID         string         `bun:"organization_id"`
		ApproverReviewOnly     bool           `bun:"approver_review_only"`
		Mode                   sql.NullString `bun:"mode"`
		ProviderIDs            sql.NullString `bun:"provider_ids"`
		AssuranceMaxAgeSeconds sql.NullInt64  `bun:"assurance_max_age_seconds"`
		PasswordLoginAllowed   sql.NullBool   `bun:"password_login_allowed"`
		APITokenMode           sql.NullString `bun:"api_token_mode"`
		MaxTokenLifetime       sql.NullInt64  `bun:"max_token_lifetime_seconds"`
		RequireTokenReauth     sql.NullBool   `bun:"require_token_reauth"`
	}
	err := db.NewSelect().
		TableExpr("workspace_members AS member").
		ColumnExpr("member.workspace_id, member.role").
		ColumnExpr("COALESCE(workspace.id, '') AS resolved_workspace_id").
		ColumnExpr("COALESCE(workspace.organization_id, '') AS organization_id").
		ColumnExpr("COALESCE(workspace.approver_review_only, false) AS approver_review_only").
		ColumnExpr("policy.mode, policy.provider_ids::text AS provider_ids, policy.assurance_max_age_seconds, policy.password_login_allowed, policy.api_token_mode, policy.max_token_lifetime_seconds, policy.require_token_reauth").
		Join("LEFT JOIN workspaces AS workspace ON workspace.id = member.workspace_id").
		Join("LEFT JOIN organization_sso_policies AS policy ON policy.organization_id = btrim(workspace.organization_id)").
		Where("member.workspace_id IN (?) AND member.user_id = ? AND member.status = ?", bun.List(workspaceIDs), userID, models.WorkspaceMemberStatusActive).
		Scan(ctx, &rows)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		membership := WorkspaceMembership{
			Role:               row.Role,
			ApproverReviewOnly: row.ApproverReviewOnly,
			workspace: models.Workspace{
				ID:             row.ResolvedWorkspaceID,
				OrganizationID: row.OrganizationID,
			},
		}
		organizationID := strings.TrimSpace(row.OrganizationID)
		if !row.Mode.Valid {
			membership.policy = DefaultPolicy(organizationID)
		} else {
			var policyErr error
			membership.policy, policyErr = policyFromModel(models.OrganizationSSOPolicy{
				OrganizationID:          organizationID,
				Mode:                    row.Mode.String,
				ProviderIDs:             row.ProviderIDs.String,
				AssuranceMaxAgeSeconds:  int(row.AssuranceMaxAgeSeconds.Int64),
				PasswordLoginAllowed:    row.PasswordLoginAllowed.Bool,
				APITokenMode:            row.APITokenMode.String,
				MaxTokenLifetimeSeconds: int(row.MaxTokenLifetime.Int64),
				RequireTokenReauth:      row.RequireTokenReauth.Bool,
			})
			if policyErr != nil {
				return nil, policyErr
			}
		}
		result[row.WorkspaceID] = membership
	}
	return result, nil
}

// EvaluateAccess applies the organization's SSO policy to this member's
// credential.
func (m WorkspaceMembership) EvaluateAccess(ctx context.Context, db bun.IDB, userID, sessionID, tokenID string) (WorkspaceAccessDecision, error) {
	if m.workspace.ID == "" {
		return WorkspaceAccessDecision{Allowed: true}, nil
	}
	return evaluateWorkspacePolicy(ctx, db, m.workspace, userID, sessionID, tokenID, m.policy)
}

// EvaluateStoredAccess checks the assurance under which work was accepted
// against today's organization policy. Login expiry applies to new requests.
func (m WorkspaceMembership) EvaluateStoredAccess(ctx context.Context, db bun.IDB, organizationID, providerID string, viaToken bool) (WorkspaceAccessDecision, error) {
	d := WorkspaceAccessDecision{OrganizationID: m.workspace.OrganizationID, ProviderID: providerID}
	if m.workspace.ID == "" || organizationID != "" && organizationID != d.OrganizationID {
		d.Reason = "stored organization scope no longer matches workspace"
		return d, nil
	}
	if m.policy.Mode != models.OrganizationSSOModeRequired {
		d.Allowed = true
		return d, nil
	}
	d.SSORequired = true
	if viaToken && m.policy.APITokenMode == models.OrganizationSSOTokensDeny || !slices.Contains(m.policy.ProviderIDs, providerID) {
		return d, nil
	}
	provider, err := firstAcceptedProvider(ctx, db, []string{providerID})
	if err == nil && provider != nil {
		d.Allowed = true
		d.ProviderName = provider.Name
	}
	return d, err
}

func EvaluateWorkspaceAccess(
	ctx context.Context,
	db bun.IDB,
	workspaceID,
	userID,
	sessionID,
	tokenID string,
) (WorkspaceAccessDecision, error) {
	var workspace models.Workspace
	if err := db.NewSelect().
		Model(&workspace).
		Column("id", "organization_id").
		Where("id = ?", strings.TrimSpace(workspaceID)).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			// With no workspace record there is no organization SSO policy
			// to enforce.
			return WorkspaceAccessDecision{Allowed: true}, nil
		}
		return WorkspaceAccessDecision{}, err
	}
	policy, err := policyForOrganization(ctx, db, workspace.OrganizationID)
	if err != nil {
		return WorkspaceAccessDecision{}, err
	}
	return evaluateWorkspacePolicy(ctx, db, workspace, userID, sessionID, tokenID, policy)
}

func evaluateWorkspacePolicy(
	ctx context.Context,
	db bun.IDB,
	workspace models.Workspace,
	userID,
	sessionID,
	tokenID string,
	policy Policy,
) (WorkspaceAccessDecision, error) {
	decision := WorkspaceAccessDecision{
		Allowed:        true,
		OrganizationID: workspace.OrganizationID,
	}
	if policy.Mode != models.OrganizationSSOModeRequired {
		return decision, nil
	}
	decision.SSORequired = true
	decision.Allowed = false

	breakGlass, err := breakGlassSessionAllowed(ctx, db, userID, sessionID)
	if err != nil {
		return WorkspaceAccessDecision{}, err
	}
	if breakGlass {
		decision.Allowed = true
		return decision, nil
	}

	provider, err := firstAcceptedProvider(ctx, db, policy.ProviderIDs)
	if err != nil {
		return WorkspaceAccessDecision{}, err
	}
	if provider != nil {
		decision.ProviderID = provider.ID
		decision.ProviderName = provider.Name
	}
	return evaluateWorkspaceCredentialAccess(
		ctx, db, workspace, userID, sessionID, tokenID, policy, decision,
	)
}

func evaluateWorkspaceCredentialAccess(
	ctx context.Context,
	db bun.IDB,
	workspace models.Workspace,
	userID,
	sessionID,
	tokenID string,
	policy Policy,
	decision WorkspaceAccessDecision,
) (WorkspaceAccessDecision, error) {
	if sessionID != "" {
		assurance, err := validSessionAssurance(ctx, db, sessionID, userID, policy.ProviderIDs)
		if err != nil {
			return WorkspaceAccessDecision{}, err
		}
		if assurance != nil {
			decision.Allowed = true
			decision.ProviderID = assurance.ProviderID
			return decision, nil
		}
		decision.Reason = "Sign in with your organization's identity provider to access this workspace."
		return decision, nil
	}
	if tokenID != "" {
		provider, err := workspaceTokenProvider(ctx, db, tokenID, userID, workspace, policy)
		if err != nil {
			return WorkspaceAccessDecision{}, err
		}
		if provider == nil {
			decision.Reason = "This token does not satisfy the organization's SSO policy."
		} else {
			decision.Allowed = true
			decision.ProviderID, decision.ProviderName = provider.ID, provider.Name
		}
		return decision, nil
	}
	decision.Reason = "An OIDC-authenticated web session or organization-bound token is required."
	return decision, nil
}

func breakGlassSessionAllowed(
	ctx context.Context,
	db bun.IDB,
	userID,
	sessionID string,
) (bool, error) {
	var user models.User
	if err := db.NewSelect().Model(&user).Column("id", "is_break_glass").
		Where("id = ?", userID).Scan(ctx); err != nil {
		return false, err
	}
	return user.IsBreakGlass && sessionID != "", nil
}

func EvaluateOrganizationAccess(
	ctx context.Context,
	db bun.IDB,
	organizationID,
	userID,
	sessionID,
	tokenID string,
) (OrganizationAccessDecision, error) {
	decision := OrganizationAccessDecision{Allowed: true}
	// Workspace binding is an authorization boundary as well as SSO
	// assurance. Enforce it before the organization policy so a bound token
	// cannot administer its parent organization when SSO is optional.
	if strings.TrimSpace(tokenID) != "" {
		allowed, err := organizationTokenScopeAllows(ctx, db, tokenID, userID, organizationID)
		if err != nil {
			return OrganizationAccessDecision{}, err
		}
		if !allowed {
			decision.Allowed = false
			decision.Reason = "Workspace-bound tokens cannot access organization-level resources."
			return decision, nil
		}
	}
	policy, err := PolicyForOrganization(ctx, db, organizationID)
	if err != nil {
		return OrganizationAccessDecision{}, err
	}
	if policy.Mode != models.OrganizationSSOModeRequired {
		return decision, nil
	}
	decision.Allowed = false
	decision.SSORequired = true

	var user models.User
	if err := db.NewSelect().Model(&user).Column("id", "is_break_glass").
		Where("id = ?", userID).Scan(ctx); err != nil {
		return OrganizationAccessDecision{}, err
	}
	if user.IsBreakGlass && sessionID != "" {
		decision.Allowed = true
		return decision, nil
	}
	if sessionID != "" {
		assurance, err := validSessionAssurance(ctx, db, sessionID, userID, policy.ProviderIDs)
		if err != nil {
			return OrganizationAccessDecision{}, err
		}
		if assurance != nil {
			decision.Allowed = true
			decision.ProviderID = assurance.ProviderID
			return decision, nil
		}
	}
	if tokenID != "" {
		allowed, providerID, err := validOrganizationBoundToken(
			ctx, db, tokenID, userID, organizationID, policy,
		)
		if err != nil {
			return OrganizationAccessDecision{}, err
		}
		decision.Allowed = allowed
		decision.ProviderID = providerID
		if allowed {
			return decision, nil
		}
	}
	decision.Reason = "This credential does not satisfy the organization's SSO policy."
	return decision, nil
}

func organizationTokenScopeAllows(
	ctx context.Context,
	db bun.IDB,
	tokenID, userID, organizationID string,
) (bool, error) {
	var token models.APIToken
	if err := db.NewSelect().
		Model(&token).
		Column("workspace_id", "organization_id").
		Where("id = ? AND user_id = ?", strings.TrimSpace(tokenID), strings.TrimSpace(userID)).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	tokenOrganizationID := strings.TrimSpace(token.OrganizationID)
	return strings.TrimSpace(token.WorkspaceID) == "" &&
		(tokenOrganizationID == "" || tokenOrganizationID == strings.TrimSpace(organizationID)), nil
}

func validSessionAssurance(
	ctx context.Context,
	db bun.IDB,
	sessionID,
	userID string,
	providerIDs []string,
) (*models.SessionIdentityAssurance, error) {
	if len(providerIDs) == 0 {
		return nil, nil
	}
	var assurance models.SessionIdentityAssurance
	err := db.NewSelect().
		Model(&assurance).
		Join("JOIN identity_providers AS ip ON ip.id = session_identity_assurance.provider_id").
		Where("session_identity_assurance.session_id = ?", sessionID).
		Where("session_identity_assurance.user_id = ?", userID).
		Where("session_identity_assurance.provider_id IN (?)", bun.List(providerIDs)).
		Where("session_identity_assurance.expires_at > ?", time.Now().UTC()).
		Where("ip.is_active = ?", true).
		Order("session_identity_assurance.auth_time DESC").
		Limit(1).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &assurance, nil
}

func workspaceTokenProvider(
	ctx context.Context,
	db bun.IDB,
	tokenID,
	userID string,
	workspace models.Workspace,
	policy Policy,
) (*models.IdentityProvider, error) {
	var token models.APIToken
	if err := db.NewSelect().
		Model(&token).
		Where("id = ? AND user_id = ?", tokenID, userID).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	if token.InstallationID != "" {
		if policy.APITokenMode == models.OrganizationSSOTokensDeny {
			return nil, nil
		}
		var grant models.ExternalAppWorkspaceGrant
		if err := db.NewSelect().Model(&grant).
			Where("installation_id = ? AND workspace_id = ? AND organization_id = ? AND revoked_at IS NULL", token.InstallationID, workspace.ID, workspace.OrganizationID).
			Scan(ctx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, nil
			}
			return nil, err
		}
		if !grant.CredentialExpiresAt.IsZero() && !grant.CredentialExpiresAt.After(time.Now().UTC()) {
			return nil, nil
		}
		token.IdentityProviderID = grant.IdentityProviderID
		token.AssuredAt = grant.AssuredAt
		return organizationTokenProvider(ctx, db, token, policy)
	}
	if token.OrganizationID != workspace.OrganizationID ||
		token.WorkspaceID == "" || token.WorkspaceID != workspace.ID ||
		policy.APITokenMode == models.OrganizationSSOTokensDeny {
		return nil, nil
	}
	return organizationTokenProvider(ctx, db, token, policy)
}

func validOrganizationBoundToken(
	ctx context.Context,
	db bun.IDB,
	tokenID,
	userID,
	organizationID string,
	policy Policy,
) (bool, string, error) {
	if policy.APITokenMode == models.OrganizationSSOTokensDeny {
		return false, "", nil
	}
	var token models.APIToken
	if err := db.NewSelect().Model(&token).
		Where("id = ? AND user_id = ?", tokenID, userID).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, "", nil
		}
		return false, "", err
	}
	if token.OrganizationID != organizationID {
		return false, "", nil
	}
	if policy.APITokenMode == models.OrganizationSSOTokensScoped && token.WorkspaceID == "" {
		return false, "", nil
	}
	if token.WorkspaceID != "" {
		exists, err := db.NewSelect().Model((*models.Workspace)(nil)).
			Where("id = ? AND organization_id = ?", token.WorkspaceID, organizationID).
			Exists(ctx)
		if err != nil {
			return false, "", err
		}
		if !exists {
			return false, "", nil
		}
	}
	provider, err := organizationTokenProvider(ctx, db, token, policy)
	if provider == nil || err != nil {
		return false, "", err
	}
	return true, token.IdentityProviderID, nil
}

func organizationTokenProvider(
	ctx context.Context,
	db bun.IDB,
	token models.APIToken,
	policy Policy,
) (*models.IdentityProvider, error) {
	if !slices.Contains(policy.ProviderIDs, token.IdentityProviderID) || token.AssuredAt.IsZero() {
		return nil, nil
	}
	maxAssuranceAge := time.Duration(policy.AssuranceMaxAgeSeconds) * time.Second
	if maxAssuranceAge <= 0 || token.AssuredAt.Add(maxAssuranceAge).Before(time.Now().UTC()) {
		return nil, nil
	}
	var provider models.IdentityProvider
	if err := db.NewSelect().Model(&provider).
		Where("id = ? AND is_active = ?", token.IdentityProviderID, true).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &provider, nil
}

func firstAcceptedProvider(
	ctx context.Context,
	db bun.IDB,
	providerIDs []string,
) (*models.IdentityProvider, error) {
	if len(providerIDs) == 0 {
		return nil, nil
	}
	var provider models.IdentityProvider
	err := db.NewSelect().
		Model(&provider).
		Where("id IN (?)", bun.List(providerIDs)).
		Where("is_active = ?", true).
		Order("name ASC").
		Limit(1).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &provider, nil
}

func AuthorizeTokenCreation(
	ctx context.Context,
	db *bun.DB,
	userID,
	sessionID,
	workspaceID string,
	requestedExpiry time.Time,
) (TokenPolicyDecision, error) {
	decision := TokenPolicyDecision{Allowed: true, ExpiresAt: requestedExpiry}
	if strings.TrimSpace(workspaceID) == "" {
		return decision, nil
	}
	var workspace models.Workspace
	if err := db.NewSelect().Model(&workspace).
		Column("id", "organization_id").
		Where("id = ?", workspaceID).
		Scan(ctx); err != nil {
		return TokenPolicyDecision{}, err
	}
	decision.OrganizationID = workspace.OrganizationID
	policy, err := policyForOrganization(ctx, db, workspace.OrganizationID)
	if err != nil {
		return TokenPolicyDecision{}, err
	}
	if policy.Mode != models.OrganizationSSOModeRequired {
		return decision, nil
	}
	if policy.APITokenMode == models.OrganizationSSOTokensDeny || workspaceID == "" {
		return TokenPolicyDecision{}, ErrTokenPolicyDenied
	}
	assurance, err := validSessionAssurance(ctx, db, sessionID, userID, policy.ProviderIDs)
	if err != nil {
		return TokenPolicyDecision{}, err
	}
	// A token that can enter an SSO-protected organization must always inherit
	// an accepted provider assurance. RequireTokenReauth controls the admin
	// policy surface, but it must never create an unbound bypass token.
	if assurance == nil {
		return TokenPolicyDecision{}, ErrReauthRequired
	}
	decision.ProviderID = assurance.ProviderID
	decision.AssuredAt = assurance.AuthTime
	if policy.MaxTokenLifetimeSeconds > 0 {
		maxExpiry := time.Now().UTC().Add(time.Duration(policy.MaxTokenLifetimeSeconds) * time.Second)
		if decision.ExpiresAt.IsZero() || decision.ExpiresAt.After(maxExpiry) {
			decision.ExpiresAt = maxExpiry
		}
	}
	return decision, nil
}

func (s *Service) AuthorizeTokenCreation(
	ctx context.Context,
	userID,
	sessionID,
	workspaceID string,
	requestedExpiry time.Time,
) (TokenPolicyDecision, error) {
	return AuthorizeTokenCreation(ctx, s.db, userID, sessionID, workspaceID, requestedExpiry)
}

func PasswordCredentialAllowed(ctx context.Context, db *bun.DB, userID string) (bool, error) {
	return passwordCredentialAllowed(ctx, db, userID)
}

func passwordCredentialAllowed(ctx context.Context, db bun.IDB, userID string) (bool, error) {
	var allowed bool
	err := database.ScanPrepared(ctx, db, passwordCredentialQuery, []any{userID, models.OrganizationSSOModeRequired}, &allowed)
	return allowed, err
}

// A password signs in unless every organization the user belongs to requires
// SSO without it. Emergency accounts always keep theirs.
const passwordCredentialQuery = `
SELECT account.is_break_glass
  OR NOT EXISTS (SELECT 1 FROM organization_members WHERE user_id = account.id)
  OR EXISTS (
    SELECT 1
    FROM organization_members AS member
    LEFT JOIN organization_sso_policies AS policy ON policy.organization_id = member.organization_id
    WHERE member.user_id = account.id
      AND (policy.organization_id IS NULL OR policy.mode <> $2 OR policy.password_login_allowed)
  )
FROM users AS account
WHERE account.id = $1`

func (s *Service) PasswordCredentialAllowed(ctx context.Context, userID string) (bool, error) {
	return PasswordCredentialAllowed(ctx, s.db, userID)
}

func ValidatePolicy(input Policy) error {
	if !slices.Contains([]string{
		models.OrganizationSSOModeDisabled,
		models.OrganizationSSOModeOptional,
		models.OrganizationSSOModeRequired,
	}, input.Mode) {
		return fmt.Errorf("invalid sso mode")
	}
	if !slices.Contains([]string{
		models.OrganizationSSOTokensScoped,
		models.OrganizationSSOTokensDeny,
	}, input.APITokenMode) {
		return fmt.Errorf("invalid api token mode")
	}
	if input.AssuranceMaxAgeSeconds < 300 || input.AssuranceMaxAgeSeconds > int((30*24*time.Hour).Seconds()) {
		return fmt.Errorf("assurance max age must be between 5 minutes and 30 days")
	}
	if input.MaxTokenLifetimeSeconds < 300 ||
		input.MaxTokenLifetimeSeconds > int((365*24*time.Hour).Seconds()) {
		return fmt.Errorf("token lifetime must be between 5 minutes and 365 days")
	}
	if input.Mode == models.OrganizationSSOModeRequired && len(input.ProviderIDs) == 0 {
		return fmt.Errorf("required sso needs at least one identity provider")
	}
	return nil
}

func slicesContains(values []string, value string) bool {
	return slices.Contains(values, value)
}
