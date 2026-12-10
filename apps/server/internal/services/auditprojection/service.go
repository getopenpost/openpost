// Package auditprojection merges permission-safe facts from domain-owned audit
// evidence. It is a read model only; business state never depends on it.
package auditprojection

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

type Source string

const (
	SourceBilling                  Source = "billing"
	SourceIdentity                 Source = "identity"
	SourceImpersonation            Source = "impersonation"
	SourceMCP                      Source = "mcp"
	SourceOrganizationLifecycle    Source = "organization_lifecycle"
	SourceOrganizationOwnership    Source = "organization_ownership"
	SourcePublicationAuthorization Source = "publication_authorization"
	SourcePublicationLifecycle     Source = "publication_lifecycle"
	SourceProviderWrite            Source = "provider_write"
	SourceWorkspaceAccess          Source = "workspace_access"
	SourceWorkspaceLifecycle       Source = "workspace_lifecycle"
)

type Result string

const (
	ResultFailed    Result = "failed"
	ResultPending   Result = "pending"
	ResultSucceeded Result = "succeeded"
)

type ResourceType string

const (
	ResourceBilling                       ResourceType = "billing"
	ResourceDomain                        ResourceType = "domain"
	ResourceIdentity                      ResourceType = "identity"
	ResourceIdentityConfiguration         ResourceType = "identity_configuration"
	ResourceImpersonation                 ResourceType = "impersonation"
	ResourceMCPToolCall                   ResourceType = "mcp_tool_call"
	ResourceOrganization                  ResourceType = "organization"
	ResourceOrganizationMember            ResourceType = "organization_member"
	ResourceOrganizationOwnershipTransfer ResourceType = "organization_ownership_transfer"
	ResourcePolicy                        ResourceType = "policy"
	ResourceProvider                      ResourceType = "provider"
	ResourceProviderWrite                 ResourceType = "provider_write"
	ResourcePublication                   ResourceType = "publication"
	ResourcePublicationAuthorization      ResourceType = "publication_authorization"
	ResourceReauthentication              ResourceType = "reauthentication"
	ResourceSession                       ResourceType = "session"
	ResourceWorkspaceInvitation           ResourceType = "workspace_invitation"
	ResourceWorkspaceMember               ResourceType = "workspace_member"
	ResourceWorkspace                     ResourceType = "workspace"
)

var identityResourcePrefixes = map[ResourceType]string{
	ResourceProvider:           "provider",
	ResourcePolicy:             "policy",
	ResourceDomain:             "domain",
	ResourceSession:            "session",
	ResourceIdentity:           "identity",
	ResourceReauthentication:   "reauth",
	ResourceOrganizationMember: "organization",
}

var sourceResourceTypes = map[Source]map[ResourceType]struct{}{
	SourceBilling:                  {ResourceBilling: {}},
	SourceIdentity:                 {ResourceProvider: {}, ResourcePolicy: {}, ResourceDomain: {}, ResourceSession: {}, ResourceIdentity: {}, ResourceReauthentication: {}, ResourceIdentityConfiguration: {}, ResourceOrganizationMember: {}},
	SourceImpersonation:            {ResourceImpersonation: {}},
	SourceMCP:                      {ResourceMCPToolCall: {}},
	SourceOrganizationLifecycle:    {ResourceOrganization: {}},
	SourceOrganizationOwnership:    {ResourceOrganizationOwnershipTransfer: {}},
	SourcePublicationAuthorization: {ResourcePublicationAuthorization: {}},
	SourcePublicationLifecycle:     {ResourcePublication: {}},
	SourceProviderWrite:            {ResourceProviderWrite: {}},
	SourceWorkspaceAccess:          {ResourceWorkspaceMember: {}, ResourceWorkspaceInvitation: {}},
	SourceWorkspaceLifecycle:       {ResourceWorkspace: {}},
}

type AuditChangedField struct {
	Field    string `json:"field"`
	Previous string `json:"previous,omitempty"`
	Current  string `json:"current,omitempty"`
}

type AuditResource struct {
	Type           ResourceType `json:"type"`
	ID             string       `json:"id,omitempty"`
	OrganizationID string       `json:"organization_id,omitempty"`
	WorkspaceID    string       `json:"workspace_id,omitempty"`
}

type AuditEvent struct {
	ID                   string              `json:"id"`
	Source               Source              `json:"source"`
	ActorUserID          string              `json:"actor_user_id,omitempty"`
	EffectiveActorUserID string              `json:"effective_actor_user_id,omitempty"`
	Action               string              `json:"action"`
	Resource             AuditResource       `json:"resource"`
	Result               Result              `json:"result"`
	ChangedFields        []AuditChangedField `json:"changed_fields"`
	OccurredAt           time.Time           `json:"occurred_at"`
}

type Cursor struct {
	OccurredAt time.Time
	Source     Source
	ID         string
}

type Query struct {
	OrganizationID string
	WorkspaceID    string
	ActorUserID    string
	Action         string
	ResourceType   ResourceType
	Result         Result
	From           time.Time
	Before         time.Time
	Limit          int
	Cursor         *Cursor
}

type Page struct {
	Items      []AuditEvent
	NextCursor *Cursor
}

type Service struct{ db *bun.DB }

func NewService(db *bun.DB) *Service { return &Service{db: db} }

func (s *Service) List(ctx context.Context, input Query) (Page, error) {
	if strings.TrimSpace(input.OrganizationID) == "" {
		return Page{}, errors.New("organization audit scope is required")
	}
	return s.list(ctx, input)
}

// ListInstance projects the same safe audit vocabulary across the whole
// instance. Authorization belongs at the HTTP boundary; this read model never
// grants access by itself.
func (s *Service) ListInstance(ctx context.Context, input Query) (Page, error) {
	return s.list(ctx, input)
}

func (s *Service) list(ctx context.Context, input Query) (Page, error) {
	limit := input.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	if input.Result != "" && input.Result != ResultSucceeded && input.Result != ResultFailed && input.Result != ResultPending {
		return Page{Items: []AuditEvent{}}, nil
	}

	union := s.unionBranches(input, limit+1)
	if union == nil {
		return Page{Items: []AuditEvent{}}, nil
	}

	// Each branch reads at most limit+1 rows through its own (time, id)
	// index; one statement merges them in the cursor order.
	var rows []auditRow
	err := s.db.NewSelect().TableExpr("(?) AS u", union).
		ColumnExpr("u.*").
		ColumnExpr("COALESCE(NULLIF(u.organization_id, ''), NULLIF(?, ''), w.organization_id, '') AS resolved_organization_id", input.OrganizationID).
		Join("LEFT JOIN workspaces AS w ON w.id = u.workspace_id AND u.workspace_id <> ''").
		OrderExpr(`u.occurred_at DESC, u.source COLLATE "C" DESC, u.id COLLATE "C" DESC`).
		Limit(int64(limit+1)).
		Scan(ctx, &rows)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return Page{}, err
	}

	return projectPage(rows, input, limit), nil
}

// unionBranches combines the source branches that can match input into one
// UNION ALL query, each reading at most limit rows. It returns nil when no
// source can match.
func (s *Service) unionBranches(input Query, limit int) *bun.SelectQuery {
	branches := []struct {
		source Source
		build  func(Query, int) *bun.SelectQuery
	}{
		{SourceIdentity, s.identityBranch},
		{SourceOrganizationLifecycle, s.organizationLifecycleBranch},
		{SourceOrganizationOwnership, s.organizationOwnershipBranch},
		{SourceWorkspaceAccess, s.workspaceAccessBranch},
		{SourceWorkspaceLifecycle, s.workspaceLifecycleBranch},
		{SourceImpersonation, func(input Query, limit int) *bun.SelectQuery { return s.impersonationBranch(input, limit, false) }},
		{SourceImpersonation, func(input Query, limit int) *bun.SelectQuery { return s.impersonationBranch(input, limit, true) }},
		{SourceBilling, s.billingBranch},
		{SourceMCP, s.mcpBranch},
		{SourcePublicationLifecycle, s.publicationLifecycleBranch},
		{SourcePublicationAuthorization, s.publicationAuthorizationBranch},
		{SourceProviderWrite, s.providerWriteBranch},
	}
	var union *bun.SelectQuery
	for _, branch := range branches {
		if !sourceSupportsResource(branch.source, input.ResourceType) || (input.WorkspaceID != "" && branch.source == SourceImpersonation) {
			continue
		}
		query := branch.build(input, limit)
		if query == nil {
			continue
		}
		if union == nil {
			union = query
		} else {
			union = union.UnionAll(query)
		}
	}
	return union
}

// projectPage keeps the rows that pass the projected filters. rows holds up
// to limit+1 rows; an extra row means another page follows.
func projectPage(rows []auditRow, input Query, limit int) Page {
	page := Page{Items: make([]AuditEvent, 0, min(len(rows), limit))}
	considered := rows
	if len(rows) > limit {
		considered = rows[:limit]
		// The cursor follows the last row read, not the last row kept, so
		// a row dropped by the projected filters cannot hide the rest.
		last := considered[len(considered)-1]
		page.NextCursor = &Cursor{OccurredAt: last.OccurredAt.UTC(), Source: last.Source, ID: last.ID}
	}
	for _, row := range considered {
		event := row.project()
		if event.Resource.OrganizationID == "" {
			event.Resource.OrganizationID = row.ResolvedOrganizationID
		}
		if matchesProjectedEvent(event, input) {
			page.Items = append(page.Items, event)
		}
	}
	return page
}

// auditRow is the column set every source projects into the merged query.
// Columns a source does not have are empty.
type auditRow struct {
	OccurredAt             time.Time `bun:"occurred_at"`
	Source                 Source    `bun:"source"`
	ID                     string    `bun:"id"`
	ActorUserID            string    `bun:"actor_user_id"`
	EffectiveActorUserID   string    `bun:"effective_actor_user_id"`
	Action                 string    `bun:"action"`
	WorkspaceID            string    `bun:"workspace_id"`
	OrganizationID         string    `bun:"organization_id"`
	Status                 string    `bun:"status"`
	SubjectUserID          string    `bun:"subject_user_id"`
	Reference              string    `bun:"reference"`
	Detail                 string    `bun:"detail"`
	PreviousRole           string    `bun:"previous_role"`
	Role                   string    `bun:"role"`
	PreviousStatus         string    `bun:"previous_status"`
	Name                   string    `bun:"name"`
	Count                  int       `bun:"count"`
	BillingState           string    `bun:"billing_state"`
	NomineeUserID          string    `bun:"nominee_user_id"`
	ResolvedOrganizationID string    `bun:"resolved_organization_id"`
}

// auditColumns maps a source's columns onto auditRow. Empty entries select ”.
type auditColumns struct {
	occurred, id, actor, effectiveActor, action, workspace, organization, status, subject, reference,
	detail, previousRole, role, previousStatus, name, count, billingState, nominee string
}

func (columns auditColumns) apply(query *bun.SelectQuery, source Source) *bun.SelectQuery {
	text := func(expr, alias string) {
		if expr == "" {
			query = query.ColumnExpr("''::text AS " + alias)
			return
		}
		query = query.ColumnExpr("COALESCE((" + expr + ")::text, '') AS " + alias)
	}
	query = query.ColumnExpr(columns.occurred+" AS occurred_at").ColumnExpr("?::text AS source", string(source))
	text(columns.id, "id")
	text(columns.actor, "actor_user_id")
	text(columns.effectiveActor, "effective_actor_user_id")
	text(columns.action, "action")
	text(columns.workspace, "workspace_id")
	text(columns.organization, "organization_id")
	text(columns.status, "status")
	text(columns.subject, "subject_user_id")
	text(columns.reference, "reference")
	text(columns.detail, "detail")
	text(columns.previousRole, "previous_role")
	text(columns.role, "role")
	text(columns.previousStatus, "previous_status")
	text(columns.name, "name")
	if columns.count == "" {
		query = query.ColumnExpr("0::bigint AS count")
	} else {
		query = query.ColumnExpr(columns.count + "::bigint AS count")
	}
	text(columns.billingState, "billing_state")
	text(columns.nominee, "nominee_user_id")
	return query
}

// project reuses each source's projection on the row it selected.
func (row auditRow) project() AuditEvent {
	switch row.Source {
	case SourceIdentity:
		return projectIdentity(models.IdentityAuditEvent{ID: row.ID, OrganizationID: row.OrganizationID, ProviderID: row.Reference, ActorUserID: row.ActorUserID, SubjectUserID: row.SubjectUserID, Action: row.Action, Detail: row.Detail, CreatedAt: row.OccurredAt})
	case SourceOrganizationLifecycle:
		return projectOrganizationLifecycle(models.OrganizationLifecycleAuditEvent{ID: row.ID, OrganizationID: row.OrganizationID, OrganizationName: row.Name, WorkspaceCount: row.Count, BillingState: row.BillingState, ActorUserID: row.ActorUserID, Action: row.Action, CreatedAt: row.OccurredAt})
	case SourceOrganizationOwnership:
		return projectOrganizationOwnership(models.OrganizationOwnershipAuditEvent{ID: row.ID, OrganizationID: row.OrganizationID, TransferID: row.Reference, ActorUserID: row.ActorUserID, NomineeUserID: row.NomineeUserID, Action: row.Action, Result: row.Status, CreatedAt: row.OccurredAt})
	case SourceWorkspaceAccess:
		return projectWorkspaceAccess(models.WorkspaceAccessAuditEvent{ID: row.ID, WorkspaceID: row.WorkspaceID, ActorUserID: row.ActorUserID, SubjectUserID: row.SubjectUserID, InvitationID: row.Reference, Action: row.Action, PreviousRole: row.PreviousRole, Role: row.Role, PreviousStatus: row.PreviousStatus, Status: row.Status, CreatedAt: row.OccurredAt})
	case SourceWorkspaceLifecycle:
		return projectWorkspaceLifecycle(models.WorkspaceLifecycleAuditEvent{ID: row.ID, OrganizationID: row.OrganizationID, WorkspaceID: row.WorkspaceID, WorkspaceName: row.Name, ActorUserID: row.ActorUserID, Action: row.Action, CreatedAt: row.OccurredAt})
	case SourceImpersonation:
		return newEvent(row.ID, SourceImpersonation, row.ActorUserID, row.EffectiveActorUserID, row.Action, ResourceImpersonation, row.Reference, "", ResultSucceeded, nil, row.OccurredAt)
	case SourceBilling:
		return projectBilling(models.BillingCheckoutAttempt{CheckoutAttemptID: row.ID, UserID: row.ActorUserID, Status: row.Status, WorkspaceID: row.WorkspaceID, OrganizationID: row.OrganizationID, UpdatedAt: row.OccurredAt})
	case SourceMCP:
		return projectMCP(models.MCPToolCall{ID: row.ID, UserID: row.ActorUserID, ToolName: row.Action, WorkspaceID: row.WorkspaceID, Status: row.Status, CreatedAt: row.OccurredAt})
	case SourcePublicationLifecycle:
		return projectPublicationLifecycle(models.PublicationLifecycleEvent{ID: row.ID, Type: row.Action, PublicationID: row.Reference, WorkspaceID: row.WorkspaceID, Status: row.Status, CreatedAt: row.OccurredAt})
	case SourcePublicationAuthorization:
		return projectPublicationAuthorization(models.PublicationAuthorization{ID: row.ID, ActorUserID: row.ActorUserID, Action: row.Action, WorkspaceID: row.WorkspaceID, ConfirmedAt: row.OccurredAt})
	default:
		return projectProviderWrite(models.ProviderWriteAttempt{ID: row.ID, Operation: row.Action, WorkspaceID: row.WorkspaceID, Status: row.Status, CreatedAt: row.OccurredAt})
	}
}

func (s *Service) organizationOwnershipBranch(input Query, limit int) *bun.SelectQuery {
	if input.WorkspaceID != "" {
		return nil
	}
	query := auditColumns{occurred: "created_at", id: "id", actor: "actor_user_id", action: "action", organization: "organization_id", status: "result", reference: "transfer_id", nominee: "nominee_user_id"}.
		apply(s.db.NewSelect().Model((*models.OrganizationOwnershipAuditEvent)(nil)), SourceOrganizationOwnership)
	query = orderBranch(query, "created_at", "id", limit)
	if input.OrganizationID != "" {
		query = query.Where("organization_id = ?", input.OrganizationID)
	}
	query = applyCommonSQLFilters(query, SourceOrganizationOwnership, input)
	if input.Result != "" {
		query = query.Where("result = ?", input.Result)
	}
	return query
}

func (s *Service) organizationLifecycleBranch(input Query, limit int) *bun.SelectQuery {
	if input.WorkspaceID != "" {
		return nil
	}
	query := auditColumns{occurred: "created_at", id: "id", actor: "actor_user_id", action: "action", organization: "organization_id", name: "organization_name", count: "workspace_count", billingState: "billing_state"}.
		apply(s.db.NewSelect().Model((*models.OrganizationLifecycleAuditEvent)(nil)), SourceOrganizationLifecycle)
	query = orderBranch(query, "created_at", "id", limit)
	if input.OrganizationID != "" {
		query = query.Where("organization_id = ?", input.OrganizationID)
	}
	return applyCommonSQLFilters(query, SourceOrganizationLifecycle, input)
}

func (s *Service) workspaceLifecycleBranch(input Query, limit int) *bun.SelectQuery {
	query := auditColumns{occurred: "created_at", id: "id", actor: "actor_user_id", action: "action", organization: "organization_id", workspace: "workspace_id", name: "workspace_name"}.
		apply(s.db.NewSelect().Model((*models.WorkspaceLifecycleAuditEvent)(nil)), SourceWorkspaceLifecycle)
	query = orderBranch(query, "created_at", "id", limit)
	if input.OrganizationID != "" {
		query = query.Where("organization_id = ?", input.OrganizationID)
	}
	query = applyWorkspaceFilter(query, "workspace_id", input)
	return applyCommonSQLFilters(query, SourceWorkspaceLifecycle, input)
}

func (s *Service) identityBranch(input Query, limit int) *bun.SelectQuery {
	if input.WorkspaceID != "" {
		return nil
	}
	// Events recorded without an Organization inherit their provider's.
	organization := "COALESCE(NULLIF(identity_audit_event.organization_id, ''), (SELECT provider.organization_id FROM identity_providers AS provider WHERE provider.id = identity_audit_event.provider_id))"
	query := auditColumns{occurred: "created_at", id: "id", actor: "actor_user_id", action: "action", organization: organization, subject: "subject_user_id", reference: "provider_id", detail: "detail"}.
		apply(s.db.NewSelect().Model((*models.IdentityAuditEvent)(nil)), SourceIdentity)
	query = orderBranch(query, "created_at", "id", limit)
	if input.OrganizationID != "" {
		query = query.Where("(organization_id = ? OR (COALESCE(organization_id, '') = '' AND provider_id IN (SELECT id FROM identity_providers WHERE organization_id = ?)))", input.OrganizationID, input.OrganizationID)
	}
	query = applyCommonSQLFilters(query, SourceIdentity, input)
	return applyIdentityResourceFilter(query, input.ResourceType)
}

func (s *Service) workspaceAccessBranch(input Query, limit int) *bun.SelectQuery {
	const alias = "workspace_access_audit_event"
	query := auditColumns{occurred: alias + ".created_at", id: alias + ".id", actor: alias + ".actor_user_id", action: alias + ".action", workspace: alias + ".workspace_id", status: alias + ".status", subject: alias + ".subject_user_id", reference: alias + ".invitation_id", previousRole: alias + ".previous_role", role: alias + ".role", previousStatus: alias + ".previous_status"}.
		apply(s.db.NewSelect().Model((*models.WorkspaceAccessAuditEvent)(nil)), SourceWorkspaceAccess).
		Join("JOIN workspaces AS workspace ON workspace.id = " + alias + ".workspace_id")
	query = orderBranch(query, alias+".created_at", alias+".id", limit)
	if input.OrganizationID != "" {
		query = query.Where("workspace.organization_id = ?", input.OrganizationID)
	}
	query = applyWorkspaceFilter(query, alias+".workspace_id", input)
	query = applyCommonSQLFiltersWithID(query, alias+".created_at", alias+".id", alias+".actor_user_id", alias+".action", SourceWorkspaceAccess, input)
	switch input.ResourceType {
	case ResourceWorkspaceInvitation:
		query = query.Where(alias+".action LIKE ?", "invitation.%")
	case ResourceWorkspaceMember:
		query = query.Where(alias+".action LIKE ?", "member.%")
	}
	return query
}

func (s *Service) impersonationBranch(input Query, limit int, consumed bool) *bun.SelectQuery {
	if input.Result != "" && input.Result != ResultSucceeded ||
		input.Action != "" && input.Action != "impersonation.grant_created" && input.Action != "impersonation.session_created" {
		return nil
	}
	const alias = "user_impersonation_grant"
	suffix, action, occurredColumn := ":created", "impersonation.grant_created", alias+".created_at"
	if consumed {
		suffix, action, occurredColumn = ":consumed", "impersonation.session_created", alias+".used_at"
	}
	if input.Action != "" && input.Action != action {
		return nil
	}
	idColumn := alias + ".id || '" + suffix + "'"
	query := auditColumns{occurred: occurredColumn, id: idColumn, actor: alias + ".admin_user_id", effectiveActor: alias + ".target_user_id", action: "'" + action + "'", reference: alias + ".id"}.
		apply(s.db.NewSelect().Model((*models.UserImpersonationGrant)(nil)), SourceImpersonation)
	if input.OrganizationID != "" {
		query = query.Join("JOIN user_impersonation_grant_organizations AS scope ON scope.grant_id = "+alias+".id").
			Where("scope.organization_id = ?", input.OrganizationID)
	}
	if consumed {
		query = query.Where(alias + ".used_at IS NOT NULL")
	}
	query = orderBranch(query, occurredColumn, idColumn, limit)
	if input.ActorUserID != "" {
		query = query.Where(alias+".admin_user_id = ?", input.ActorUserID)
	}
	query = applyTimeRange(query, occurredColumn, input)
	return applySourceCursor(query, occurredColumn, idColumn, SourceImpersonation, input.Cursor)
}

func (s *Service) billingBranch(input Query, limit int) *bun.SelectQuery {
	if input.Action != "" && !strings.HasPrefix(input.Action, "billing.checkout.") {
		return nil
	}
	query := auditColumns{occurred: "updated_at", id: "checkout_attempt_id", actor: "user_id", workspace: "workspace_id", organization: "organization_id", status: "status"}.
		apply(s.db.NewSelect().Model((*models.BillingCheckoutAttempt)(nil)), SourceBilling)
	query = orderBranch(query, "updated_at", "checkout_attempt_id", limit)
	if input.OrganizationID != "" {
		query = query.Where("organization_id = ?", input.OrganizationID)
	}
	query = applyWorkspaceFilter(query, "workspace_id", input)
	query = applyTimeRange(query, "updated_at", input)
	query = applySourceCursor(query, "updated_at", "checkout_attempt_id", SourceBilling, input.Cursor)
	if input.Action != "" {
		query = query.Where("status = ?", strings.TrimPrefix(input.Action, "billing.checkout."))
	}
	query = applyStatusResultFilter(query, "status", input.Result)
	if input.ActorUserID != "" {
		query = query.Where("user_id = ?", input.ActorUserID)
	}
	return query
}

func (s *Service) mcpBranch(input Query, limit int) *bun.SelectQuery {
	if input.Action != "" && !strings.HasPrefix(input.Action, "mcp.") {
		return nil
	}
	const alias = "mcp_tool_call"
	query := auditColumns{occurred: alias + ".created_at", id: alias + ".id", actor: alias + ".user_id", action: alias + ".tool_name", workspace: alias + ".workspace_id", status: alias + ".status"}.
		apply(s.db.NewSelect().Model((*models.MCPToolCall)(nil)), SourceMCP).
		Join("JOIN workspaces AS workspace ON workspace.id = " + alias + ".workspace_id")
	query = orderBranch(query, alias+".created_at", alias+".id", limit)
	if input.OrganizationID != "" {
		query = query.Where("workspace.organization_id = ?", input.OrganizationID)
	}
	query = applyWorkspaceFilter(query, alias+".workspace_id", input)
	query = applyTimeRange(query, alias+".created_at", input)
	query = applySourceCursor(query, alias+".created_at", alias+".id", SourceMCP, input.Cursor)
	if input.Action != "" {
		query = query.Where(alias+".tool_name = ?", strings.TrimPrefix(input.Action, "mcp."))
	}
	query = applyStatusResultFilter(query, alias+".status", input.Result)
	if input.ActorUserID != "" {
		query = query.Where(alias+".user_id = ?", input.ActorUserID)
	}
	return query
}

func (s *Service) publicationLifecycleBranch(input Query, limit int) *bun.SelectQuery {
	if input.ActorUserID != "" {
		return nil
	}
	const alias = "publication_lifecycle_event"
	query := s.workspaceEvidenceBranch((*models.PublicationLifecycleEvent)(nil), alias, SourcePublicationLifecycle, input, limit,
		auditColumns{action: alias + ".type", reference: alias + ".publication_id", status: alias + ".status"})
	if input.Action != "" {
		query = query.Where(alias+".type = ?", input.Action)
	}
	return applyStatusResultFilter(query, alias+".status", input.Result)
}

func (s *Service) publicationAuthorizationBranch(input Query, limit int) *bun.SelectQuery {
	if input.Result != "" && input.Result != ResultSucceeded ||
		input.Action != "" && !strings.HasPrefix(input.Action, "publication.authorization.") {
		return nil
	}
	const alias = "publication_authorization"
	query := auditColumns{occurred: alias + ".confirmed_at", id: alias + ".id", actor: alias + ".actor_user_id", action: alias + ".action", workspace: alias + ".workspace_id"}.
		apply(s.db.NewSelect().Model((*models.PublicationAuthorization)(nil)), SourcePublicationAuthorization).
		Join("JOIN workspaces AS workspace ON workspace.id = " + alias + ".workspace_id")
	query = orderBranch(query, alias+".confirmed_at", alias+".id", limit)
	if input.OrganizationID != "" {
		query = query.Where("workspace.organization_id = ?", input.OrganizationID)
	}
	query = applyWorkspaceFilter(query, alias+".workspace_id", input)
	query = applyTimeRange(query, alias+".confirmed_at", input)
	query = applySourceCursor(query, alias+".confirmed_at", alias+".id", SourcePublicationAuthorization, input.Cursor)
	if input.Action != "" {
		query = query.Where(alias+".action = ?", strings.TrimPrefix(input.Action, "publication.authorization."))
	}
	if input.ActorUserID != "" {
		query = query.Where(alias+".actor_user_id = ?", input.ActorUserID)
	}
	return query
}

func (s *Service) providerWriteBranch(input Query, limit int) *bun.SelectQuery {
	if input.ActorUserID != "" || input.Action != "" && !strings.HasPrefix(input.Action, "provider_write.") {
		return nil
	}
	const alias = "provider_write_attempt"
	query := s.workspaceEvidenceBranch((*models.ProviderWriteAttempt)(nil), alias, SourceProviderWrite, input, limit,
		auditColumns{action: alias + ".operation", status: alias + ".status"})
	if input.Action != "" {
		query = query.Where(alias+".operation = ?", strings.TrimPrefix(input.Action, "provider_write."))
	}
	return applyStatusResultFilter(query, alias+".status", input.Result)
}

func (s *Service) workspaceEvidenceBranch(model any, alias string, source Source, input Query, limit int, columns auditColumns) *bun.SelectQuery {
	columns.occurred, columns.id, columns.workspace = alias+".created_at", alias+".id", alias+".workspace_id"
	query := columns.apply(s.db.NewSelect().Model(model), source).
		Join("JOIN workspaces AS workspace ON workspace.id = " + alias + ".workspace_id")
	query = orderBranch(query, alias+".created_at", alias+".id", limit)
	if input.OrganizationID != "" {
		query = query.Where("workspace.organization_id = ?", input.OrganizationID)
	}
	query = applyWorkspaceFilter(query, alias+".workspace_id", input)
	query = applyTimeRange(query, alias+".created_at", input)
	return applySourceCursor(query, alias+".created_at", alias+".id", source, input.Cursor)
}

// orderBranch orders a source newest first in the byte order the cursor uses.
func orderBranch(query *bun.SelectQuery, occurredColumn, idColumn string, limit int) *bun.SelectQuery {
	return query.OrderExpr(occurredColumn + ` DESC, (` + idColumn + `) COLLATE "C" DESC`).Limit(int64(limit))
}

func applyCommonSQLFilters(query *bun.SelectQuery, source Source, input Query) *bun.SelectQuery {
	return applyCommonSQLFiltersWithID(query, "created_at", "id", "actor_user_id", "action", source, input)
}

func applyCommonSQLFiltersWithID(query *bun.SelectQuery, createdColumn, idColumn, actorColumn, actionColumn string, source Source, input Query) *bun.SelectQuery {
	if input.Action != "" {
		query = query.Where(actionColumn+" = ?", input.Action)
	}
	if input.ActorUserID != "" {
		query = query.Where(actorColumn+" = ?", input.ActorUserID)
	}
	query = applyTimeRange(query, createdColumn, input)
	return applySourceCursor(query, createdColumn, idColumn, source, input.Cursor)
}

func applyWorkspaceFilter(query *bun.SelectQuery, column string, input Query) *bun.SelectQuery {
	if input.WorkspaceID != "" {
		return query.Where(column+" = ?", input.WorkspaceID)
	}
	return query
}

func applyTimeRange(query *bun.SelectQuery, createdColumn string, input Query) *bun.SelectQuery {
	if !input.From.IsZero() {
		query = query.Where(createdColumn+" >= ?", input.From.UTC())
	}
	if !input.Before.IsZero() {
		query = query.Where(createdColumn+" < ?", input.Before.UTC())
	}
	return query
}

func applyStatusResultFilter(query *bun.SelectQuery, column string, result Result) *bun.SelectQuery {
	failed := []string{"failed", "error", "rejected", "canceled", "cancelled"}
	pending := []string{"pending", "created", "processing", "running", "queued", "in_progress"}
	switch result {
	case ResultFailed:
		return query.Where(column+" IN (?)", bun.List(failed))
	case ResultPending:
		return query.Where(column+" IN (?)", bun.List(pending))
	case ResultSucceeded:
		return query.Where(column+" NOT IN (?)", bun.List(append(failed, pending...)))
	default:
		return query
	}
}

func applyIdentityResourceFilter(query *bun.SelectQuery, resourceType ResourceType) *bun.SelectQuery {
	if prefix, ok := identityResourcePrefixes[resourceType]; ok {
		return query.Where("action LIKE ?", prefix+".%")
	}
	if resourceType == ResourceIdentityConfiguration {
		for _, prefix := range identityResourcePrefixes {
			query = query.Where("action NOT LIKE ?", prefix+".%")
		}
	}
	return query
}

func applySourceCursor(query *bun.SelectQuery, createdColumn, idColumn string, source Source, cursor *Cursor) *bun.SelectQuery {
	if cursor == nil {
		return query
	}
	if source < cursor.Source {
		return query.Where(createdColumn+" <= ?", cursor.OccurredAt.UTC())
	}
	if source > cursor.Source {
		return query.Where(createdColumn+" < ?", cursor.OccurredAt.UTC())
	}
	return query.Where("("+createdColumn+", ("+idColumn+`) COLLATE "C") < (?, ?)`, cursor.OccurredAt.UTC(), cursor.ID)
}

func projectIdentity(row models.IdentityAuditEvent) AuditEvent {
	resourceType := identityResourceType(row.Action)
	resourceID := row.ProviderID
	if resourceID == "" && (resourceType == ResourceIdentity || resourceType == ResourceSession || resourceType == ResourceReauthentication || resourceType == ResourceOrganizationMember) {
		resourceID = row.SubjectUserID
	}
	changed := []AuditChangedField{}
	switch row.Action {
	case "policy.updated":
		if mode := safeEnum(row.Detail, "disabled", "optional", "required"); mode != "" {
			changed = append(changed, AuditChangedField{Field: "mode", Current: mode})
		}
	case "domain.verified":
		if domain := safeDomain(row.Detail); domain != "" {
			changed = append(changed, AuditChangedField{Field: "domain", Current: domain})
		}
	case "organization.member_role_changed":
		previous, current, _ := strings.Cut(row.Detail, ":")
		changed = compactChangedFields([]AuditChangedField{{Field: "role", Previous: safeRole(previous), Current: safeRole(current)}})
	}
	event := newEvent(row.ID, SourceIdentity, row.ActorUserID, "", row.Action, resourceType, resourceID, "", ResultSucceeded, changed, row.CreatedAt)
	event.Resource.OrganizationID = row.OrganizationID
	return event
}

func projectWorkspaceAccess(row models.WorkspaceAccessAuditEvent) AuditEvent {
	resourceType, resourceID := ResourceWorkspaceMember, row.SubjectUserID
	if strings.HasPrefix(row.Action, "invitation.") {
		resourceType, resourceID = ResourceWorkspaceInvitation, row.InvitationID
	}
	changed := compactChangedFields([]AuditChangedField{
		{Field: "role", Previous: safeRole(row.PreviousRole), Current: safeRole(row.Role)},
		{Field: "status", Previous: safeStatus(row.PreviousStatus), Current: safeStatus(row.Status)},
	})
	return newEvent(row.ID, SourceWorkspaceAccess, row.ActorUserID, "", row.Action, resourceType, resourceID, row.WorkspaceID, ResultSucceeded, changed, row.CreatedAt)
}

func projectOrganizationOwnership(row models.OrganizationOwnershipAuditEvent) AuditEvent {
	result := ResultSucceeded
	if row.Result == string(ResultFailed) {
		result = ResultFailed
	}
	event := newEvent(
		row.ID,
		SourceOrganizationOwnership,
		row.ActorUserID,
		"",
		safeAction(row.Action, "ownership_transfer.unknown"),
		ResourceOrganizationOwnershipTransfer,
		row.TransferID,
		"",
		result,
		[]AuditChangedField{{Field: "nominee_user_id", Current: row.NomineeUserID}},
		row.CreatedAt,
	)
	event.Resource.OrganizationID = row.OrganizationID
	return event
}

func projectOrganizationLifecycle(row models.OrganizationLifecycleAuditEvent) AuditEvent {
	event := newEvent(row.ID, SourceOrganizationLifecycle, row.ActorUserID, "", row.Action, ResourceOrganization, row.OrganizationID, "", ResultSucceeded, []AuditChangedField{{Field: "name", Previous: row.OrganizationName}, {Field: "workspace_count", Previous: fmt.Sprintf("%d", row.WorkspaceCount)}, {Field: "billing_state", Previous: safeEnum(row.BillingState, "none", "active", "trialing", "past_due", "paused", "canceled", "cancelled")}}, row.CreatedAt)
	event.Resource.OrganizationID = row.OrganizationID
	return event
}

func projectWorkspaceLifecycle(row models.WorkspaceLifecycleAuditEvent) AuditEvent {
	event := newEvent(row.ID, SourceWorkspaceLifecycle, row.ActorUserID, "", row.Action, ResourceWorkspace, row.WorkspaceID, row.WorkspaceID, ResultSucceeded, []AuditChangedField{{Field: "name", Previous: row.WorkspaceName}}, row.CreatedAt)
	event.Resource.OrganizationID = row.OrganizationID
	return event
}

func projectBilling(row models.BillingCheckoutAttempt) AuditEvent {
	event := newEvent(row.CheckoutAttemptID, SourceBilling, row.UserID, "", "billing.checkout."+safeActionPart(row.Status), ResourceBilling, row.CheckoutAttemptID, row.WorkspaceID, resultFromStatus(row.Status), nil, row.UpdatedAt)
	event.Resource.OrganizationID = row.OrganizationID
	return event
}

func projectMCP(row models.MCPToolCall) AuditEvent {
	return newEvent(row.ID, SourceMCP, row.UserID, "", "mcp."+safeActionPart(row.ToolName), ResourceMCPToolCall, row.ID, row.WorkspaceID, resultFromStatus(row.Status), nil, row.CreatedAt)
}

func projectPublicationLifecycle(row models.PublicationLifecycleEvent) AuditEvent {
	return newEvent(row.ID, SourcePublicationLifecycle, "", "", safeAction(row.Type, "publication.lifecycle"), ResourcePublication, row.PublicationID, row.WorkspaceID, resultFromStatus(row.Status), nil, row.CreatedAt)
}

func projectPublicationAuthorization(row models.PublicationAuthorization) AuditEvent {
	return newEvent(row.ID, SourcePublicationAuthorization, row.ActorUserID, "", "publication.authorization."+safeActionPart(row.Action), ResourcePublicationAuthorization, row.ID, row.WorkspaceID, ResultSucceeded, nil, row.ConfirmedAt)
}

func projectProviderWrite(row models.ProviderWriteAttempt) AuditEvent {
	return newEvent(row.ID, SourceProviderWrite, "", "", "provider_write."+safeActionPart(row.Operation), ResourceProviderWrite, row.ID, row.WorkspaceID, resultFromStatus(row.Status), nil, row.CreatedAt)
}

func newEvent(id string, source Source, actor, effectiveActor, action string, resourceType ResourceType, resourceID, workspaceID string, result Result, changed []AuditChangedField, occurred time.Time) AuditEvent {
	if changed == nil {
		changed = []AuditChangedField{}
	}
	return AuditEvent{ID: id, Source: source, ActorUserID: actor, EffectiveActorUserID: effectiveActor, Action: action, Resource: AuditResource{Type: resourceType, ID: resourceID, WorkspaceID: workspaceID}, Result: result, ChangedFields: changed, OccurredAt: occurred.UTC()}
}

func matchesProjectedEvent(item AuditEvent, input Query) bool {
	return optionalStringMatches(input.WorkspaceID, item.Resource.WorkspaceID) &&
		optionalStringMatches(input.ActorUserID, item.ActorUserID) &&
		optionalStringMatches(input.Action, item.Action) &&
		(input.ResourceType == "" || item.Resource.Type == input.ResourceType) &&
		(input.Result == "" || item.Result == input.Result) &&
		(input.From.IsZero() || !item.OccurredAt.Before(input.From)) &&
		(input.Before.IsZero() || item.OccurredAt.Before(input.Before)) &&
		(input.Cursor == nil || eventOlderThanCursor(item, *input.Cursor))
}

func optionalStringMatches(filter, value string) bool { return filter == "" || value == filter }

func sourceSupportsResource(source Source, resourceType ResourceType) bool {
	if resourceType == "" {
		return true
	}
	_, ok := sourceResourceTypes[source][resourceType]
	return ok
}

func IsValidSource(source Source) bool {
	_, ok := sourceResourceTypes[source]
	return ok
}

func identityResourceType(action string) ResourceType {
	prefix := strings.SplitN(action, ".", 2)[0]
	for resourceType, candidate := range identityResourcePrefixes {
		if prefix == candidate {
			return resourceType
		}
	}
	return ResourceIdentityConfiguration
}

func resultFromStatus(status string) Result {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "failed", "error", "rejected", "canceled", "cancelled":
		return ResultFailed
	case "pending", "created", "processing", "running", "queued", "in_progress":
		return ResultPending
	default:
		return ResultSucceeded
	}
}

func safeAction(value, fallback string) string {
	parts := strings.Split(value, ".")
	for i, part := range parts {
		parts[i] = safeActionPart(part)
		if parts[i] == "unknown" {
			return fallback
		}
	}
	if len(parts) == 0 {
		return fallback
	}
	return strings.Join(parts, ".")
}

func safeActionPart(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" || len(value) > 100 {
		return "unknown"
	}
	for _, r := range value {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '_' && r != '-' {
			return "unknown"
		}
	}
	return value
}

func safeEnum(value string, allowed ...string) string {
	value = strings.TrimSpace(value)
	for _, candidate := range allowed {
		if value == candidate {
			return value
		}
	}
	return ""
}

func safeRole(value string) string {
	return safeEnum(value, "owner", "admin", "member", "editor", "approver", "viewer")
}
func safeStatus(value string) string {
	return safeEnum(value, "active", "inactive", "removed", "pending", "accepted", "revoked", "expired")
}

func safeDomain(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" || len(value) > 253 || strings.ContainsAny(value, "/:@ ") || !strings.Contains(value, ".") {
		return ""
	}
	return value
}

func compactChangedFields(fields []AuditChangedField) []AuditChangedField {
	result := make([]AuditChangedField, 0, len(fields))
	for _, field := range fields {
		if field.Previous != "" || field.Current != "" {
			result = append(result, field)
		}
	}
	return result
}

func eventOlderThanCursor(item AuditEvent, cursor Cursor) bool {
	if !item.OccurredAt.Equal(cursor.OccurredAt) {
		return item.OccurredAt.Before(cursor.OccurredAt)
	}
	if item.Source != cursor.Source {
		return item.Source < cursor.Source
	}
	return item.ID < cursor.ID
}
