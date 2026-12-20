package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
)

type ProviderInfo struct {
	ZernioManaged             bool                                 `json:"zernio_managed,omitempty"`
	ZernioManage              bool                                 `json:"zernio_manage,omitempty"`
	ZernioServerKey           bool                                 `json:"zernio_server_key,omitempty"`
	ZernioAvailable           bool                                 `json:"zernio_available,omitempty"`
	ZernioConfigured          bool                                 `json:"zernio_configured,omitempty"`
	InstallationID            string                               `json:"installation_id,omitempty"`
	ConnectionModes           []string                             `json:"connection_modes,omitempty"`
	ConfiguredConnectionModes []string                             `json:"configured_connection_modes,omitempty"`
	ConnectionReadiness       map[string]ProviderReadinessDecision `json:"connection_readiness,omitempty"`
	Platform                  string                               `json:"platform"`
	DisplayName               string                               `json:"display_name"`
	AuthMode                  string                               `json:"auth_mode"`
	Name                      string                               `json:"name,omitempty"`
	InstanceURL               string                               `json:"instance_url,omitempty"`
	Configured                bool                                 `json:"configured"`
	Status                    string                               `json:"status,omitempty"`
	Description               string                               `json:"description,omitempty"`
	Capabilities              []string                             `json:"capabilities,omitempty"`
	Readiness                 ProviderReadinessDecision            `json:"readiness"`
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
	Discoverable   bool                       `json:"discoverable"`
	Observable     bool                       `json:"observable"`
	AnalyticsReady bool                       `json:"analytics_ready"`
	Advertisable   bool                       `json:"advertisable"`
	Facts          ProviderReadinessFacts     `json:"facts"`
	Blockers       []ProviderReadinessBlocker `json:"blockers,omitempty"`
}

type ProviderReadinessAccount struct {
	SocialAccountID string                     `json:"social_account_id"`
	Analytics       *ProviderReadinessDecision `json:"analytics,omitempty"`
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
	Accounts           []ProviderReadinessAccount `json:"accounts,omitempty"`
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
	MaxPixels              int64    `json:"max_pixels,omitempty"`
	VideoExclusive         bool     `json:"video_exclusive,omitempty"`
	MinVideoAspectRatio    string   `json:"min_video_aspect_ratio,omitempty"`
	MaxVideoAspectRatio    string   `json:"max_video_aspect_ratio,omitempty"`
	MaxImageSizeBytes      int64    `json:"max_image_size_bytes,omitempty"`
	MinWidth               int      `json:"min_width,omitempty"`
	MaxWidth               int      `json:"max_width,omitempty"`
	MinHeight              int      `json:"min_height,omitempty"`
	MaxHeight              int      `json:"max_height,omitempty"`
	MaxShortSide           int      `json:"max_short_side,omitempty"`
	AllowedVideoCodecs     []string `json:"allowed_video_codecs,omitempty"`
	AllowedAudioCodecs     []string `json:"allowed_audio_codecs,omitempty"`
	MaxFrameRate           float64  `json:"max_frame_rate,omitempty"`
	AudioPolicy            string   `json:"audio_policy,omitempty"`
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
	Content              json.RawMessage           `json:"content,omitempty"`
	Notices              []json.RawMessage         `json:"notices,omitempty"`
	Settings             []json.RawMessage         `json:"settings,omitempty"`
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

func (c *Client) ListAccountProviders(ctx context.Context, workspaceID string) ([]ProviderInfo, error) {
	return getList[ProviderInfo](ctx, c, "/api/v1/accounts/providers", listQuery(0, 0, map[string]string{"workspace_id": workspaceID}))
}

func (c *Client) GetProviderReadiness(ctx context.Context, workspaceID string) ([]ProviderReadiness, error) {
	var out struct {
		Providers []ProviderReadiness `json:"providers"`
	}
	if err := c.GetJSON(ctx, "/api/v1/provider-readiness?workspace_id="+url.QueryEscape(workspaceID), &out); err != nil {
		return nil, err
	}
	return out.Providers, nil
}

func (c *Client) ListCapabilities(ctx context.Context) (*CapabilityCatalog, error) {
	return doJSON[CapabilityCatalog](ctx, c, http.MethodGet, "/api/v1/capabilities", nil)
}
