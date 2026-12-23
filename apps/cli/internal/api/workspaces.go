package api

import (
	"context"
	"net/http"
	"time"
)

// Workspace is the full API projection used for CLI JSON output.
type Workspace struct {
	ID                   string    `json:"id"`
	OrganizationID       string    `json:"organization_id"`
	OrganizationName     string    `json:"organization_name"`
	OrganizationRole     string    `json:"organization_role"`
	Name                 string    `json:"name"`
	AvatarURL            string    `json:"avatar_url"`
	Color                string    `json:"color"`
	CreatedAt            time.Time `json:"created_at"`
	Role                 string    `json:"role"`
	CanEdit              bool      `json:"can_edit"`
	CanConnect           bool      `json:"can_connect"`
	CanApprove           bool      `json:"can_approve"`
	ReviewOnlyAccess     bool      `json:"review_only_access"`
	ClientReviewsEnabled bool      `json:"client_reviews_enabled,omitempty"`
	PlanRequired         bool      `json:"plan_required,omitempty"`
	SSORequired          bool      `json:"sso_required"`
	SSOAuthenticated     bool      `json:"sso_authenticated"`
	SSOIdentityLinked    bool      `json:"sso_identity_linked"`
	SSOProviderID        string    `json:"sso_provider_id,omitempty"`
	SSOProviderName      string    `json:"sso_provider_name,omitempty"`
}

func (c *Client) ListWorkspaces(ctx context.Context) ([]Workspace, error) {
	return getList[Workspace](ctx, c, "/api/v1/workspaces", nil)
}

type CreateWorkspaceInput struct {
	Name string `json:"name"`
}

func (c *Client) CreateWorkspace(ctx context.Context, in CreateWorkspaceInput) (*Workspace, error) {
	return doJSON[Workspace](ctx, c, http.MethodPost, "/api/v1/workspaces", in)
}

type WorkspaceSettings struct {
	Timezone            string `json:"timezone"`
	WeekStart           int    `json:"week_start"`
	RandomDelayMinutes  int    `json:"random_delay_minutes"`
	SlotStartHour       int    `json:"slot_start_hour"`
	SlotEndHour         int    `json:"slot_end_hour"`
	SlotIntervalMinutes int    `json:"slot_interval_minutes"`
}

func (c *Client) GetWorkspaceSettings(ctx context.Context, workspaceID string) (*WorkspaceSettings, error) {
	return doJSON[WorkspaceSettings](ctx, c, http.MethodGet, "/api/v1/workspaces/"+workspaceID+"/settings", nil)
}
