package models

import (
	"time"

	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

// AccountExternalCommentSetting records whether external-post comment intake is
// enabled for one social account. Generation increments on toggle so stale sync
// workers can fence themselves out.
type AccountExternalCommentSetting struct {
	bun.BaseModel `bun:"table:account_external_comment_settings"`

	SocialAccountID string    `bun:"social_account_id,pk" json:"social_account_id"`
	WorkspaceID     string    `bun:"workspace_id,notnull" json:"workspace_id"`
	Enabled         bool      `bun:",notnull,default:false" json:"enabled"`
	EnabledAt       time.Time `bun:"enabled_at,nullzero" json:"enabled_at,omitempty,omitzero"`
	Generation      int64     `bun:",notnull,default:1" json:"generation"`
	DecidedByUserID string    `bun:"decided_by_user_id,notnull,default:''" json:"decided_by_user_id"`
	UpdatedAt       time.Time `bun:",nullzero,notnull,default:current_timestamp" json:"updated_at"`
}

// ExternalPostEngagementSyncState tracks comment polling progress and cached
// post metadata for one external (non-OpenPost) post. MetadataFetchedAt is kept
// separate from comment polling timestamps so YouTube retention can expire
// cached post metadata independently.
type ExternalPostEngagementSyncState struct {
	bun.BaseModel `bun:"table:external_post_engagement_sync_states"`

	ID                string       `bun:",pk" json:"id"`
	WorkspaceID       string       `bun:"workspace_id,notnull" json:"workspace_id"`
	SocialAccountID   string       `bun:"social_account_id,notnull" json:"social_account_id"`
	Platform          string       `bun:",notnull" json:"platform"`
	ExternalPostID    string       `bun:"external_post_id,notnull" json:"external_post_id"`
	PostExcerpt       string       `bun:"post_excerpt,notnull,default:''" json:"post_excerpt"`
	PostURL           weblink.Link `bun:"post_url,notnull,default:''" json:"post_url"`
	PostPublishedAt   time.Time    `bun:"post_published_at,nullzero" json:"post_published_at,omitempty,omitzero"`
	MetadataFetchedAt time.Time    `bun:"metadata_fetched_at,nullzero" json:"metadata_fetched_at,omitempty,omitzero"`
	LastCommentCount  int          `bun:"last_comment_count,notnull,default:0" json:"last_comment_count"`
	Status            string       `bun:",notnull,default:'pending'" json:"status"`
	Cursor            string       `bun:",notnull,default:''" json:"-"`
	ErrorCode         string       `bun:"error_code,notnull,default:''" json:"error_code"`
	ErrorMessage      string       `bun:"error_message,notnull,default:''" json:"error_message"`
	LastAttemptedAt   time.Time    `bun:"last_attempted_at,nullzero" json:"last_attempted_at,omitempty,omitzero"`
	LastSuccessAt     time.Time    `bun:"last_success_at,nullzero" json:"last_success_at,omitempty,omitzero"`
	NextSyncAt        time.Time    `bun:"next_sync_at,nullzero" json:"next_sync_at,omitempty,omitzero"`
	EmptyStreak       int          `bun:"empty_streak,notnull,default:0" json:"empty_streak"`
	CreatedAt         time.Time    `bun:",nullzero,notnull,default:current_timestamp" json:"created_at"`
	UpdatedAt         time.Time    `bun:",nullzero,notnull,default:current_timestamp" json:"updated_at"`
}

// EngagementItemBackfill marks an engagement_items row that arrived via initial
// external-comment backfill so rolling deployments stay compatible without
// adding columns to engagement_items.
type EngagementItemBackfill struct {
	bun.BaseModel `bun:"table:engagement_item_backfills"`

	EngagementItemID string    `bun:"engagement_item_id,pk" json:"engagement_item_id"`
	WorkspaceID      string    `bun:"workspace_id,notnull" json:"workspace_id"`
	CreatedAt        time.Time `bun:",nullzero,notnull,default:current_timestamp" json:"created_at"`
}

// ZernioCommentReadBudget meters hourly comment-read calls per budget key
// (key fingerprint, instance scope, or connection ID) against Zernio's hourly
// team budget.
type ZernioCommentReadBudget struct {
	bun.BaseModel `bun:"table:zernio_comment_read_budgets"`

	BudgetKey    string    `bun:"budget_key,pk" json:"budget_key"`
	WindowStart  time.Time `bun:"window_start,pk" json:"window_start"`
	RequestsUsed int       `bun:"requests_used,notnull,default:0" json:"requests_used"`
	UpdatedAt    time.Time `bun:",nullzero,notnull,default:current_timestamp" json:"updated_at"`
}

// ZernioWebhookReceipt durably stores an encrypted Hosted Zernio webhook
// delivery for asynchronous processing with lease-based retries.
type ZernioWebhookReceipt struct {
	bun.BaseModel `bun:"table:zernio_webhook_receipts"`

	ID                     string    `bun:",pk" json:"id"`
	EventID                string    `bun:"event_id,unique,notnull" json:"event_id"`
	EventType              string    `bun:"event_type,notnull" json:"event_type"`
	PublishingConnectionID string    `bun:"publishing_connection_id,notnull" json:"publishing_connection_id"`
	SocialAccountID        string    `bun:"social_account_id,notnull" json:"social_account_id"`
	PayloadEncrypted       []byte    `bun:"payload_encrypted,notnull" json:"-"`
	CreatedAt              time.Time `bun:",nullzero,notnull,default:current_timestamp" json:"created_at"`
	ProcessedAt            time.Time `bun:"processed_at,nullzero" json:"processed_at,omitempty,omitzero"`
	Attempts               int       `bun:",notnull,default:0" json:"attempts"`
	NextAttemptAt          time.Time `bun:"next_attempt_at,nullzero,notnull,default:current_timestamp" json:"next_attempt_at"`
	LeaseOwner             string    `bun:"lease_owner,notnull,default:''" json:"-"`
	LeaseUntil             time.Time `bun:"lease_until,nullzero" json:"-"`
}
