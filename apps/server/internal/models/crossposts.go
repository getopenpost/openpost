package models

import (
	"time"

	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

// CrosspostRule copies new posts of one account to others.
type CrosspostRule struct {
	bun.BaseModel `bun:"table:crosspost_rules"`

	ID              string    `bun:",pk"`
	WorkspaceID     string    `bun:"workspace_id,notnull"`
	OriginAccountID string    `bun:"origin_account_id,notnull"`
	Enabled         bool      `bun:"enabled,notnull"`
	AskFirst        bool      `bun:"ask_first,notnull"`
	DelayMinutes    int       `bun:"delay_minutes,notnull"`
	OnlyTag         string    `bun:"only_tag,notnull"`
	SkipPhrase      string    `bun:"skip_phrase,notnull"`
	EnabledAt       time.Time `bun:"enabled_at,nullzero"`
	Authority       string    `bun:"authority,nullzero"`
	Revision        int       `bun:"revision,notnull"`
	CreatedAt       time.Time `bun:"created_at,notnull"`
	UpdatedAt       time.Time `bun:"updated_at,notnull"`
}

type CrosspostRuleDestination struct {
	bun.BaseModel `bun:"table:crosspost_rule_destinations"`

	RuleID          string `bun:"rule_id,pk"`
	SocialAccountID string `bun:"social_account_id,pk"`
	Position        int    `bun:"position,notnull"`
}

const (
	CrosspostSourceWatching  = "watching"
	CrosspostSourcePaused    = "paused"
	CrosspostSourceReconnect = "reconnect"
)

// CrosspostSource is one watched account. It exists while a rule of the
// account is on.
type CrosspostSource struct {
	bun.BaseModel `bun:"table:crosspost_sources"`

	SocialAccountID   string    `bun:"social_account_id,pk"`
	WorkspaceID       string    `bun:"workspace_id,notnull"`
	Position          string    `bun:"position,notnull"`
	Since             time.Time `bun:"since,notnull"`
	NextCheckAt       time.Time `bun:"next_check_at,notnull"`
	NotBefore         time.Time `bun:"not_before,nullzero"`
	LastCheckedAt     time.Time `bun:"last_checked_at,nullzero"`
	LastPostAt        time.Time `bun:"last_post_at,nullzero"`
	State             string    `bun:"state,notnull"`
	StateMessage      string    `bun:"state_message,notnull"`
	Failures          int       `bun:"failures,notnull"`
	RefusedConnection string    `bun:"refused_connection,notnull"`
	CreatedAt         time.Time `bun:"created_at,notnull"`
}

const (
	// CrosspostItemChecking hides a post that OpenPost may have published itself.
	CrosspostItemChecking = "checking"
	CrosspostItemWaiting  = "waiting"
	// CrosspostItemCopying has its drafts, which are checked and published next.
	CrosspostItemCopying = "copying"
	// CrosspostItemDone leaves the outcome to the item's destinations.
	CrosspostItemDone    = "done"
	CrosspostItemSkipped = "skipped"
)

// CrosspostItem is one noticed post for one rule.
type CrosspostItem struct {
	bun.BaseModel `bun:"table:crosspost_items"`

	ID              string       `bun:",pk"`
	WorkspaceID     string       `bun:"workspace_id,notnull"`
	RuleID          string       `bun:"rule_id,notnull"`
	OriginAccountID string       `bun:"origin_account_id,notnull"`
	OriginalID      string       `bun:"original_id,notnull"`
	Excerpt         string       `bun:"excerpt,notnull"`
	TextHash        string       `bun:"text_hash,notnull"`
	SourceURL       weblink.Link `bun:"source_url,notnull"`
	PostedAt        time.Time    `bun:"posted_at,notnull"`
	LastPartAt      time.Time    `bun:"last_part_at,notnull"`
	Parts           int          `bun:"parts,notnull"`
	State           string       `bun:"state,notnull"`
	Reason          string       `bun:"reason,notnull"`
	RuleRevision    int          `bun:"rule_revision,notnull"`
	DueAt           time.Time    `bun:"due_at,notnull"`
	LeasedUntil     time.Time    `bun:"leased_until,nullzero"`
	Attempts        int          `bun:"attempts,notnull"`
	CreatedAt       time.Time    `bun:"created_at,notnull"`
}

// CrosspostItemDestination says why an account did not get a post, or why its
// copy waits for a decision.
type CrosspostItemDestination struct {
	bun.BaseModel `bun:"table:crosspost_item_destinations"`

	ItemID          string `bun:"item_id,pk"`
	SocialAccountID string `bun:"social_account_id,pk"`
	Position        int    `bun:"position,notnull"`
	Reason          string `bun:"reason,notnull"`
	HasPost         bool   `bun:"has_post,notnull"`
}

// CrosspostCopy is the one copy of an original that an account may ever get.
// The identities name both accounts on their network, whatever connection
// leads there.
type CrosspostCopy struct {
	bun.BaseModel `bun:"table:crosspost_copies"`

	OriginAccountID      string    `bun:"origin_account_id,pk"`
	OriginalID           string    `bun:"original_id,pk"`
	DestinationAccountID string    `bun:"destination_account_id,pk"`
	WorkspaceID          string    `bun:"workspace_id,notnull"`
	OriginIdentity       string    `bun:"origin_identity,notnull"`
	DestinationIdentity  string    `bun:"destination_identity,notnull"`
	ItemID               string    `bun:"item_id,nullzero"`
	PublicationID        string    `bun:"publication_id,nullzero"`
	PublicationRevision  int       `bun:"publication_revision,notnull"`
	Automatic            bool      `bun:"automatic,notnull"`
	CreatedAt            time.Time `bun:"created_at,notnull"`
}
