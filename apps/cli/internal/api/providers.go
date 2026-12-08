package api

import (
	"context"
	"net/http"
	"net/url"
)

type ProviderInfo struct {
	Platform     string                    `json:"platform"`
	DisplayName  string                    `json:"display_name"`
	AuthMode     string                    `json:"auth_mode"`
	Name         string                    `json:"name,omitempty"`
	InstanceURL  string                    `json:"instance_url,omitempty"`
	Configured   bool                      `json:"configured"`
	Status       string                    `json:"status,omitempty"`
	Description  string                    `json:"description,omitempty"`
	Capabilities []string                  `json:"capabilities,omitempty"`
	Readiness    ProviderReadinessDecision `json:"readiness"`
}

type ProviderReadinessFacts struct {
	Configuration     string `json:"configuration"`
	LocalTest         string `json:"local_test"`
	LiveCertification string `json:"live_certification"`
	Approval          string `json:"approval"`
	Authorization     string `json:"authorization"`
	Control           string `json:"control"`
	Policy            string `json:"policy"`
}

type ProviderReadinessBlocker struct {
	Code   string `json:"code"`
	Detail string `json:"detail,omitempty"`
}

type ProviderReadinessDecision struct {
	State          string                     `json:"state"`
	ContractDigest string                     `json:"contract_digest,omitempty"`
	Executable     bool                       `json:"executable"`
	Connectable    bool                       `json:"connectable"`
	Publishable    bool                       `json:"publishable"`
	Advertisable   bool                       `json:"advertisable"`
	Facts          ProviderReadinessFacts     `json:"facts"`
	Blockers       []ProviderReadinessBlocker `json:"blockers,omitempty"`
}

type ProviderReadinessProfile struct {
	SocialAccountID string                    `json:"social_account_id"`
	OutputProfile   string                    `json:"output_profile"`
	Immediate       ProviderReadinessDecision `json:"immediate"`
	Scheduled       ProviderReadinessDecision `json:"scheduled"`
}

type ProviderReadiness struct {
	Provider           string                     `json:"provider"`
	State              string                     `json:"state"`
	Connectable        bool                       `json:"connectable"`
	Advertisable       bool                       `json:"advertisable"`
	Facts              ProviderReadinessFacts     `json:"facts"`
	Profiles           []ProviderReadinessProfile `json:"profiles,omitempty"`
	ConfiguredAppState string                     `json:"configured_app_state"`
	ConnectedAccounts  int                        `json:"connected_accounts"`
	BlockingIssues     []string                   `json:"blocking_issues,omitempty"`
}

type CapabilityProfile struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

type CapabilityMediaConstraint struct {
	MinCount               int      `json:"min_count"`
	MaxCount               int      `json:"max_count"`
	AllowedMIMEs           []string `json:"allowed_mimes"`
	AspectRatios           []string `json:"aspect_ratios,omitempty"`
	MaxDurationSeconds     int      `json:"max_duration_seconds,omitempty"`
	MaxSizeBytes           int64    `json:"max_size_bytes,omitempty"`
	RequiresPublicURL      bool     `json:"requires_public_url"`
	RequiresHTTPSFetchable bool     `json:"requires_https_fetchable"`
}

type Capability struct {
	Provider             string                    `json:"provider"`
	Profile              string                    `json:"profile"`
	OutputProfile        string                    `json:"output_profile"`
	Intents              []string                  `json:"intents"`
	MediaShapes          []string                  `json:"media_shapes"`
	Label                string                    `json:"label"`
	ValidationCategories []string                  `json:"validation_categories,omitempty"`
	TextLimit            int                       `json:"text_limit,omitempty"`
	TitleRequired        bool                      `json:"title_required,omitempty"`
	DescriptionRequired  bool                      `json:"description_required,omitempty"`
	NativeScheduling     bool                      `json:"native_scheduling"`
	OpenPostQueued       bool                      `json:"openpost_queued"`
	RequiresAppReview    bool                      `json:"requires_app_review"`
	RequiresPublicMedia  bool                      `json:"requires_public_media"`
	Media                CapabilityMediaConstraint `json:"media"`
	Settings             []map[string]any          `json:"settings,omitempty"`
	Caveats              []string                  `json:"caveats,omitempty"`
	Metadata             map[string]string         `json:"metadata,omitempty"`
	CapabilityRevision   string                    `json:"capability_revision"`
	ExpiresAt            string                    `json:"expires_at,omitempty"`
	UnavailableReason    string                    `json:"unavailable_reason,omitempty"`
}

type CapabilityCatalog struct {
	Profiles     []CapabilityProfile `json:"profiles"`
	Capabilities []Capability        `json:"capabilities"`
}

func (c *Client) ListAccountProviders(ctx context.Context) ([]ProviderInfo, error) {
	return doJSONSlice[ProviderInfo](ctx, c, http.MethodGet, "/api/v1/accounts/providers", nil)
}

func (c *Client) GetProviderReadiness(ctx context.Context, workspaceID string) ([]ProviderReadiness, error) {
	v := url.Values{}
	v.Set("workspace_id", workspaceID)
	var out struct {
		Providers []ProviderReadiness `json:"providers"`
	}
	if err := c.GetJSON(ctx, "/api/v1/provider-readiness?"+v.Encode(), &out); err != nil {
		return nil, err
	}
	return out.Providers, nil
}

func (c *Client) ListCapabilities(ctx context.Context) (*CapabilityCatalog, error) {
	return doJSON[CapabilityCatalog](ctx, c, http.MethodGet, "/api/v1/capabilities", nil)
}
