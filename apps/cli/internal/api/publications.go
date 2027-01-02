package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

type PublicationMediaInput struct {
	ThumbnailTimestampMS int64          `json:"thumbnail_timestamp_ms,omitempty"`
	Settings             map[string]any `json:"settings,omitempty"`
	MediaID              string         `json:"media_id"`
	Role                 string         `json:"role,omitempty"`
	AltText              string         `json:"alt_text,omitempty"`
}

type RenditionInput struct {
	TargetKey        string                  `json:"target_key,omitempty"`
	OutputProfile    string                  `json:"output_profile,omitempty"`
	FormatLocked     *bool                   `json:"format_locked,omitempty"`
	ScheduleOverride *time.Time              `json:"schedule_override,omitempty"`
	Segments         []RenditionSegmentInput `json:"segments,omitempty"`
	SocialAccountID  string                  `json:"social_account_id"`
	Profile          string                  `json:"profile,omitempty"`
	Body             string                  `json:"body,omitempty"`
	Title            string                  `json:"title,omitempty"`
	Description      string                  `json:"description,omitempty"`
	Settings         map[string]interface{}  `json:"settings,omitempty"`
	Media            []PublicationMediaInput `json:"media,omitempty"`
}

type RenditionSegmentInput struct {
	PublicationSegmentID string                    `json:"publication_segment_id,omitempty"`
	Body                 string                    `json:"body,omitempty"`
	Title                string                    `json:"title,omitempty"`
	Description          string                    `json:"description,omitempty"`
	URL                  string                    `json:"url,omitempty"`
	BodyOverride         *string                   `json:"body_override,omitempty"`
	TitleOverride        *string                   `json:"title_override,omitempty"`
	DescriptionOverride  *string                   `json:"description_override,omitempty"`
	URLOverride          *string                   `json:"url_override,omitempty"`
	MediaInherited       *bool                     `json:"media_inherited,omitempty"`
	Settings             map[string]any            `json:"settings,omitempty"`
	SourceOverrides      []RenditionSourceOverride `json:"source_overrides,omitempty"`
	Media                []PublicationMediaInput   `json:"media,omitempty"`
}

type CreatePublicationInput struct {
	WorkspaceID        string                    `json:"workspace_id"`
	Title              string                    `json:"title"`
	Intent             string                    `json:"intent,omitempty"`
	CreationPreset     string                    `json:"creation_preset,omitempty"`
	ContentProfile     string                    `json:"content_profile"`
	SourceText         string                    `json:"source_text"`
	SourceURL          string                    `json:"source_url,omitempty"`
	Goal               string                    `json:"goal,omitempty"`
	Audience           string                    `json:"audience,omitempty"`
	ScheduledAt        *time.Time                `json:"scheduled_at,omitempty"`
	RandomDelayMinutes *int                      `json:"random_delay_minutes,omitempty"`
	Metadata           map[string]interface{}    `json:"metadata,omitempty"`
	SocialAccountIDs   []string                  `json:"social_account_ids,omitempty"`
	Media              []PublicationMediaInput   `json:"media,omitempty"`
	Segments           []PublicationSegmentInput `json:"segments,omitempty"`
	Renditions         []RenditionInput          `json:"renditions,omitempty"`
}

type UpdatePublicationInput struct {
	Segments           []PublicationSegmentInput `json:"segments,omitempty"`
	ExpectedRevision   int                       `json:"expected_revision"`
	Force              bool                      `json:"force,omitempty"`
	Title              *string                   `json:"title,omitempty"`
	ContentProfile     *string                   `json:"content_profile,omitempty"`
	SourceText         *string                   `json:"source_text,omitempty"`
	SourceURL          *string                   `json:"source_url,omitempty"`
	Goal               *string                   `json:"goal,omitempty"`
	Audience           *string                   `json:"audience,omitempty"`
	ScheduledAt        *time.Time                `json:"scheduled_at,omitempty"`
	ClearSchedule      bool                      `json:"clear_schedule,omitempty"`
	RandomDelayMinutes *int                      `json:"random_delay_minutes,omitempty"`
	Metadata           map[string]interface{}    `json:"metadata,omitempty"`
	Renditions         []RenditionInput          `json:"renditions,omitempty"`
}

type PublicationSegmentInput struct {
	Title       string                  `json:"title,omitempty"`
	Description string                  `json:"description,omitempty"`
	URL         string                  `json:"url,omitempty"`
	Settings    map[string]any          `json:"settings,omitempty"`
	ID          string                  `json:"id,omitempty"`
	Body        string                  `json:"body,omitempty"`
	Media       []PublicationMediaInput `json:"media,omitempty"`
}

type PublicationCreationSource string

const (
	PublicationCreationSourceWeb      PublicationCreationSource = "web"
	PublicationCreationSourceAPI      PublicationCreationSource = "api"
	PublicationCreationSourceSDK      PublicationCreationSource = "sdk"
	PublicationCreationSourceMCP      PublicationCreationSource = "mcp"
	PublicationCreationSourceCLI      PublicationCreationSource = "cli"
	PublicationCreationSourceAutopost PublicationCreationSource = "autopost"
	PublicationCreationSourceUnknown  PublicationCreationSource = "unknown"
)

// Publication mirrors the served PublicationResponse shape. The human
// table renderers select the columns they need; --json re-emits the full
// projection. Optional fields use omitempty so existing parsers keep
// working; required slices stay non-omitted so a served null re-emits as
// null rather than disappearing.
type Publication struct {
	ID                   string                    `json:"id"`
	WorkspaceID          string                    `json:"workspace_id"`
	CreatedBy            string                    `json:"created_by"`
	CreationSource       PublicationCreationSource `json:"creation_source"`
	CreationPreset       string                    `json:"creation_preset"`
	Title                string                    `json:"title"`
	Intent               string                    `json:"intent"`
	ContentProfile       string                    `json:"content_profile"`
	SourceText           string                    `json:"source_text"`
	SourceURL            string                    `json:"source_url,omitempty"`
	Goal                 string                    `json:"goal,omitempty"`
	Audience             string                    `json:"audience,omitempty"`
	Metadata             map[string]interface{}    `json:"metadata,omitempty"`
	Status               string                    `json:"status"`
	Revision             int                       `json:"revision"`
	RandomDelayMinutes   int                       `json:"random_delay_minutes"`
	RandomDelayInherited bool                      `json:"random_delay_inherited"`
	SocialSetID          string                    `json:"social_set_id,omitempty"`
	ReviewState          string                    `json:"review_state,omitempty"`
	ReviewID             string                    `json:"review_id,omitempty"`
	ReviewEpoch          int64                     `json:"review_epoch,omitempty"`
	RepostOverride       *RepostOverride           `json:"repost_override,omitempty"`
	FailureDismissedAt   string                    `json:"failure_dismissed_at,omitempty"`
	// CorrectsPublicationID names the failed post this one corrects.
	CorrectsPublicationID string `json:"corrects_publication_id,omitempty"`
	// CopiedFrom names the author's own post on another network this one repeats.
	CopiedFrom     *CopiedFrom          `json:"copied_from,omitempty"`
	HeadlineMetric *HeadlineMetric      `json:"headline_metric,omitempty"`
	ScheduledAt    string               `json:"scheduled_at,omitempty"`
	ActualRunAt    string               `json:"actual_run_at,omitempty"`
	CreatedAt      string               `json:"created_at"`
	UpdatedAt      string               `json:"updated_at"`
	Segments       []PublicationSegment `json:"segments"`
	Renditions     []Rendition          `json:"renditions"`
	Media          []MediaSummary       `json:"media"`
}

// CopiedFrom is the original of a post OpenPost copied from another network.
type CopiedFrom struct {
	Platform  string `json:"platform"`
	AccountID string `json:"account_id"`
	URL       string `json:"url,omitempty"`
}

// HeadlineMetric is the best result a network has reported for a published post.
type HeadlineMetric struct {
	Kind  string `json:"kind"`
	Value int64  `json:"value"`
}

// PublicationSegment is one authored content segment of a Publication
// (thread part). It mirrors PublicationSegmentResponse.
type PublicationSegment struct {
	ID          string                 `json:"id"`
	Position    int                    `json:"position"`
	Body        string                 `json:"body"`
	Title       string                 `json:"title"`
	Description string                 `json:"description"`
	Settings    map[string]interface{} `json:"settings"`
	URL         string                 `json:"url,omitempty"`
	Media       []MediaSummary         `json:"media"`
}

// RepostOverride mirrors the served Override shape: the workspace rule
// mode plus this post's custom rule, if any.
type RepostOverride struct {
	Mode             string         `json:"mode"`
	Rule             map[string]any `json:"rule,omitempty"`
	TargetAccountIDs []string       `json:"target_account_ids,omitempty"`
}

// MediaSummary mirrors the served MediaSummary shape: generated text
// cards, analysis results and delivery URLs are part of the projection,
// not just the media ID.
type MediaSummary struct {
	ID                   string         `json:"id"`
	MimeType             string         `json:"mime_type"`
	Size                 int64          `json:"size"`
	OriginalFilename     string         `json:"original_filename"`
	Width                int            `json:"width"`
	Height               int            `json:"height"`
	DurationMS           int64          `json:"duration_ms"`
	FrameRate            float64        `json:"frame_rate"`
	AspectRatio          string         `json:"aspect_ratio"`
	DominantType         string         `json:"dominant_type"`
	AnalysisStatus       string         `json:"analysis_status"`
	PublicURLReady       bool           `json:"public_url_ready"`
	PublicURLStatus      int            `json:"public_url_status"`
	URL                  string         `json:"url"`
	AltText              string         `json:"alt_text,omitempty"`
	Role                 string         `json:"role,omitempty"`
	Settings             map[string]any `json:"settings,omitempty"`
	DisplayOrder         int            `json:"display_order,omitempty"`
	ThumbnailTimestampMS int64          `json:"thumbnail_timestamp_ms,omitempty"`
	PosterThumbnailURL   string         `json:"poster_thumbnail_url,omitempty"`
	AnalysisError        string         `json:"analysis_error,omitempty"`
	PublicURLCheckedAt   string         `json:"public_url_checked_at,omitempty"`
	PublicURLError       string         `json:"public_url_error,omitempty"`
}

type ProviderMediaFailure struct {
	Operation string `json:"operation"`
	Item      int    `json:"item,omitempty"`
	TraceID   string `json:"trace_id,omitempty"`
}

type ProviderDelivery struct {
	TargetKey               string                `json:"target_key"`
	State                   string                `json:"state"`
	CurrentAttemptID        string                `json:"current_attempt_id"`
	CurrentAttemptNumber    int                   `json:"current_attempt_number"`
	CurrentAttemptCreatedAt string                `json:"current_attempt_created_at"`
	RecoveryAction          string                `json:"recovery_action"`
	ErrorKind               string                `json:"error_kind,omitempty"`
	ErrorCode               string                `json:"error_code,omitempty"`
	ErrorHTTPStatus         int                   `json:"error_http_status,omitempty"`
	MediaFailure            *ProviderMediaFailure `json:"media_failure,omitempty"`
	ExternalID              string                `json:"external_id,omitempty"`
	ExternalURL             string                `json:"external_url,omitempty"`
	LastReconciledAt        string                `json:"last_reconciled_at,omitempty"`
	NextReconciliationAt    string                `json:"next_reconciliation_at,omitempty"`
	TerminalReason          string                `json:"terminal_reason,omitempty"`
}

// RenditionSourceOverride is one caller-authored per-source decision
// inside a joined rendition segment. It mirrors RenditionSourceOverride.
type RenditionSourceOverride struct {
	Mentions             *Mentions               `json:"mentions,omitempty"`
	PublicationSegmentID string                  `json:"publication_segment_id"`
	BodyOverride         *string                 `json:"body_override,omitempty"`
	MediaInherited       bool                    `json:"media_inherited"`
	Media                []PublicationMediaInput `json:"media,omitempty"`
}

// RenditionSegment is one destination-specific segment. It mirrors
// RenditionSegmentResponse.
type RenditionSegment struct {
	ID                   string                    `json:"id"`
	PublicationSegmentID string                    `json:"publication_segment_id"`
	Position             int                       `json:"position"`
	Body                 string                    `json:"body"`
	BodyOverride         *string                   `json:"body_override,omitempty"`
	Title                string                    `json:"title"`
	TitleOverride        *string                   `json:"title_override,omitempty"`
	Description          string                    `json:"description"`
	DescriptionOverride  *string                   `json:"description_override,omitempty"`
	URL                  string                    `json:"url,omitempty"`
	URLOverride          *string                   `json:"url_override,omitempty"`
	MediaInherited       bool                      `json:"media_inherited"`
	Settings             map[string]interface{}    `json:"settings"`
	Status               string                    `json:"status"`
	ErrorRetryable       bool                      `json:"error_retryable"`
	ErrorMessage         string                    `json:"error_message,omitempty"`
	ErrorKind            string                    `json:"error_kind,omitempty"`
	ErrorCode            string                    `json:"error_code,omitempty"`
	ErrorHTTPStatus      int                       `json:"error_http_status,omitempty"`
	ErrorRetryAt         string                    `json:"error_retry_at,omitempty"`
	ErrorAction          string                    `json:"error_action,omitempty"`
	ExternalID           string                    `json:"external_id,omitempty"`
	ExternalURL          string                    `json:"external_url,omitempty"`
	Media                []MediaSummary            `json:"media"`
	OutputMedia          []MediaSummary            `json:"output_media,omitempty"`
	SourceOverrides      []RenditionSourceOverride `json:"source_overrides,omitempty"`
	FirstComment         *FirstComment             `json:"first_comment,omitempty"`
}

// FirstComment is what happened to the comment added under a post.
type FirstComment struct {
	Status          string `json:"status"`
	ExternalID      string `json:"external_id,omitempty"`
	ErrorMessage    string `json:"error_message,omitempty"`
	ErrorKind       string `json:"error_kind,omitempty"`
	ErrorCode       string `json:"error_code,omitempty"`
	ErrorHTTPStatus int    `json:"error_http_status,omitempty"`
}

type RenditionAccountIdentity struct {
	Platform    string `json:"platform"`
	DisplayName string `json:"display_name"`
	Username    string `json:"username,omitempty"`
	AvatarURL   string `json:"avatar_url,omitempty"`
}

type Rendition struct {
	Account             *RenditionAccountIdentity `json:"account,omitempty"`
	ID                  string                    `json:"id"`
	PublicationID       string                    `json:"publication_id"`
	SocialAccountID     string                    `json:"social_account_id"`
	TargetKey           string                    `json:"target_key"`
	Platform            string                    `json:"platform"`
	Profile             string                    `json:"profile"`
	OutputProfile       string                    `json:"output_profile"`
	FormatLocked        bool                      `json:"format_locked"`
	Body                string                    `json:"body"`
	Title               string                    `json:"title"`
	Description         string                    `json:"description"`
	Settings            map[string]interface{}    `json:"settings"`
	Status              string                    `json:"status"`
	ScheduleOverride    string                    `json:"schedule_override,omitempty"`
	Delivery            *ProviderDelivery         `json:"delivery,omitempty"`
	RefusedParts        []string                  `json:"refused_parts,omitempty"`
	Segments            []RenditionSegment        `json:"segments"`
	Media               []MediaSummary            `json:"media"`
	ExternalID          string                    `json:"external_id,omitempty"`
	ExternalURL         string                    `json:"external_url,omitempty"`
	RemoteUnavailableAt string                    `json:"remote_unavailable_at,omitempty"`
	ErrorMessage        string                    `json:"error_message,omitempty"`
	ErrorKind           string                    `json:"error_kind,omitempty"`
	ErrorCode           string                    `json:"error_code,omitempty"`
	ErrorHTTPStatus     int                       `json:"error_http_status,omitempty"`
	ErrorRetryable      bool                      `json:"error_retryable"`
	ErrorRetryAt        string                    `json:"error_retry_at,omitempty"`
	ErrorAction         string                    `json:"error_action,omitempty"`
}

type ListPublicationsInput struct {
	WorkspaceID    string
	Status         string
	ActivityBucket string
	ContentProfile string
	Platform       string
	Search         string
	Cursor         string
	CreatedFrom    string
	CreatedBefore  string
	CalendarOrder  bool
	CalendarFrom   string
	CalendarBefore string
	Limit          int
	Offset         int
}

type ValidationIssue struct {
	Severity        string          `json:"severity"`
	Code            string          `json:"code"`
	Message         string          `json:"message"`
	FallbackMessage string          `json:"fallback_message"`
	Parameters      json.RawMessage `json:"parameters,omitempty"`
	Provider        string          `json:"provider,omitempty"`
	Profile         string          `json:"profile,omitempty"`
	OutputProfile   string          `json:"output_profile,omitempty"`
	SocialAccountID string          `json:"social_account_id,omitempty"`
	SegmentID       string          `json:"segment_id,omitempty"`
	Scope           string          `json:"scope,omitempty"`
	ScopeID         string          `json:"scope_id,omitempty"`
	MediaID         string          `json:"media_id,omitempty"`
	Field           string          `json:"field,omitempty"`
}

type PublicationValidation struct {
	Valid  bool              `json:"valid"`
	Issues []ValidationIssue `json:"issues"`
}

type PublicationActionOutput struct {
	Message  string `json:"message"`
	JobID    string `json:"job_id,omitempty"`
	Revision int    `json:"revision,omitempty"`
}

type RenditionReplyInput struct {
	Body     string                  `json:"body"`
	ParentID string                  `json:"parent_id,omitempty"`
	Settings map[string]interface{}  `json:"settings,omitempty"`
	Media    []PublicationMediaInput `json:"media,omitempty"`
	RunAt    *time.Time              `json:"run_at,omitempty"`
}

type PublicationLifecycleEvent struct {
	ID             string         `json:"id"`
	WorkspaceID    string         `json:"workspace_id"`
	PublicationID  string         `json:"publication_id"`
	RenditionID    string         `json:"rendition_id,omitempty"`
	Type           string         `json:"type"`
	Status         string         `json:"status"`
	Message        string         `json:"message"`
	Metadata       map[string]any `json:"metadata"`
	IdempotencyKey string         `json:"idempotency_key,omitempty"`
	CreatedAt      string         `json:"created_at"`
}

func (c *Client) CreatePublication(ctx context.Context, in CreatePublicationInput) (*Publication, error) {
	return doJSON[Publication](ctx, c, http.MethodPost, "/api/v1/publications", in)
}

func (c *Client) ListPublications(ctx context.Context, in ListPublicationsInput) (*Page[Publication], error) {
	query := listQuery(in.Limit, in.Offset, map[string]string{
		"workspace_id":    in.WorkspaceID,
		"status":          in.Status,
		"activity_bucket": in.ActivityBucket,
		"content_profile": in.ContentProfile,
		"platform":        in.Platform,
		"search":          in.Search,
		"cursor":          in.Cursor,
		"created_from":    in.CreatedFrom,
		"created_before":  in.CreatedBefore,
		"calendar_from":   in.CalendarFrom,
		"calendar_before": in.CalendarBefore,
	})
	if in.CalendarOrder {
		query.Set("calendar_order", "true")
	}
	return getPage[Publication](ctx, c, "/api/v1/publications", query)
}

func (c *Client) GetPublication(ctx context.Context, id string) (*Publication, error) {
	return doJSON[Publication](ctx, c, http.MethodGet, "/api/v1/publications/"+url.PathEscape(id), nil)
}

func (c *Client) UpdatePublication(ctx context.Context, id string, in UpdatePublicationInput) (*Publication, error) {
	return doJSON[Publication](ctx, c, http.MethodPut, "/api/v1/publications/"+url.PathEscape(id), in)
}

func (c *Client) UpsertPublicationRenditions(ctx context.Context, id string, expectedRevision int, renditions []RenditionInput) (*Publication, error) {
	return doJSON[Publication](ctx, c, http.MethodPut, "/api/v1/publications/"+url.PathEscape(id)+"/renditions", map[string]any{
		"expected_revision": expectedRevision,
		"renditions":        renditions,
	})
}

func (c *Client) ReplyToRendition(ctx context.Context, id string, in RenditionReplyInput) (*PublicationActionOutput, error) {
	return doJSON[PublicationActionOutput](ctx, c, http.MethodPost, "/api/v1/renditions/"+url.PathEscape(id)+"/reply", in)
}

func (c *Client) ValidatePublication(ctx context.Context, id string) (*PublicationValidation, error) {
	return doJSON[PublicationValidation](ctx, c, http.MethodPost, "/api/v1/publications/"+url.PathEscape(id)+"/validate", map[string]any{})
}

func (c *Client) PublishPublicationNow(ctx context.Context, id string, expectedRevision int) (*PublicationActionOutput, error) {
	return doJSON[PublicationActionOutput](ctx, c, http.MethodPost, "/api/v1/publications/"+url.PathEscape(id)+"/publish-now", map[string]any{"expected_revision": expectedRevision})
}

func (c *Client) SchedulePublication(ctx context.Context, id string, expectedRevision int) (*PublicationActionOutput, error) {
	return doJSON[PublicationActionOutput](ctx, c, http.MethodPost, "/api/v1/publications/"+url.PathEscape(id)+"/schedule", map[string]any{"expected_revision": expectedRevision})
}

func (c *Client) CancelPublication(ctx context.Context, id string, expectedRevision int) (*PublicationActionOutput, error) {
	return doJSON[PublicationActionOutput](ctx, c, http.MethodPost, "/api/v1/publications/"+url.PathEscape(id)+"/cancel", map[string]any{"expected_revision": expectedRevision})
}

func (c *Client) DeletePublication(ctx context.Context, id string, expectedRevision int) (*PublicationActionOutput, error) {
	path := "/api/v1/publications/" + url.PathEscape(id)
	return c.deletePublicationTarget(ctx, path, expectedRevision)
}

func (c *Client) DeletePublicationRendition(ctx context.Context, id, accountID string, expectedRevision int) (*PublicationActionOutput, error) {
	path := "/api/v1/publications/" + url.PathEscape(id) + "/renditions/" + url.PathEscape(accountID)
	return c.deletePublicationTarget(ctx, path, expectedRevision)
}

func (c *Client) deletePublicationTarget(ctx context.Context, path string, expectedRevision int) (*PublicationActionOutput, error) {
	query := url.Values{}
	query.Set("confirm", "true")
	query.Set("expected_revision", strconv.Itoa(expectedRevision))
	return doJSON[PublicationActionOutput](ctx, c, http.MethodDelete, path+"?"+query.Encode(), nil)
}

func (c *Client) RetryPublicationRendition(ctx context.Context, id, accountID string) (*PublicationActionOutput, error) {
	path := "/api/v1/publications/" + url.PathEscape(id) + "/renditions/" + url.PathEscape(accountID) + "/retry"
	return doJSON[PublicationActionOutput](ctx, c, http.MethodPost, path, map[string]any{})
}

func (c *Client) ListPublicationEvents(ctx context.Context, id string, limit int) ([]PublicationLifecycleEvent, error) {
	path := "/api/v1/publications/" + url.PathEscape(id) + "/events"
	return getList[PublicationLifecycleEvent](ctx, c, path, listQuery(limit, 0, nil))
}

type BatchDeletePublicationItem struct {
	ID               string `json:"id"`
	ExpectedRevision int    `json:"expected_revision"`
}

type BatchDeletePublicationsResult struct {
	Deleted    int      `json:"deleted"`
	DeletedIDs []string `json:"deleted_ids"`
	Failed     []struct {
		ID      string `json:"id"`
		Status  int    `json:"status"`
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"failed"`
}

func (c *Client) BatchDeletePublications(ctx context.Context, workspaceID string, posts []BatchDeletePublicationItem) (*BatchDeletePublicationsResult, error) {
	return doJSON[BatchDeletePublicationsResult](ctx, c, http.MethodPost, "/api/v1/publications/batch-delete", map[string]any{"workspace_id": workspaceID, "confirm": true, "publications": posts})
}
