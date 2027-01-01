// Package crossposts copies what people post on one network themselves to
// their other accounts.
package crossposts

import "github.com/openpost/backend/internal/weblink"

// Rule copies new posts of one account to others.
type Rule struct {
	ID                    string   `json:"id"`
	WorkspaceID           string   `json:"workspace_id"`
	OriginAccountID       string   `json:"origin_account_id" doc:"Account whose new posts are copied"`
	DestinationAccountIDs []string `json:"destination_account_ids" nullable:"false" doc:"Accounts that receive the copies"`
	Enabled               bool     `json:"enabled"`
	AskFirst              bool     `json:"ask_first" doc:"Prepare a draft and ask instead of publishing the copy"`
	DelayMinutes          int      `json:"delay_minutes" enum:"0,10,60" doc:"Shortest time between the original and its copies"`
	OnlyTag               string   `json:"only_tag,omitempty" doc:"Copy only posts with this hashtag. The copy leaves the tag out"`
	SkipPhrase            string   `json:"skip_phrase,omitempty" doc:"Private phrase that keeps a post from being copied. #nocopy always does"`
	EnabledAt             string   `json:"enabled_at,omitempty" doc:"Older posts are never copied"`
	State                 string   `json:"state" enum:"off,watching,paused,reconnect,unavailable" doc:"Whether new posts are noticed now"`
	StateMessage          string   `json:"state_message,omitempty" doc:"Why new posts are not noticed and what helps"`
	LastCheckedAt         string   `json:"last_checked_at,omitempty"`
	Revision              int      `json:"revision"`
	CreatedAt             string   `json:"created_at"`
	UpdatedAt             string   `json:"updated_at"`
}

// RuleInput is everything a person chooses.
type RuleInput struct {
	OriginAccountID       string   `json:"origin_account_id"`
	DestinationAccountIDs []string `json:"destination_account_ids" nullable:"false"`
	Enabled               bool     `json:"enabled"`
	AskFirst              bool     `json:"ask_first"`
	DelayMinutes          int      `json:"delay_minutes" enum:"0,10,60"`
	OnlyTag               string   `json:"only_tag,omitempty" maxLength:"100"`
	SkipPhrase            string   `json:"skip_phrase,omitempty" maxLength:"100"`
}

// Origin says whether and how quickly OpenPost notices new posts of an account.
type Origin struct {
	AccountID   string `json:"account_id"`
	Available   bool   `json:"available"`
	Unavailable string `json:"unavailable,omitempty" doc:"Why new posts of this account cannot be copied"`
	Typical     string `json:"typical,omitempty" enum:"minutes,hours" doc:"How soon a new post is usually noticed"`
	Metered     bool   `json:"metered" doc:"The network charges for each post it reports, which counts toward the workspace's monthly X usage"`
}

// Settings is what the page needs to show and change rules.
type Settings struct {
	Rules   []Rule   `json:"rules" nullable:"false"`
	Origins []Origin `json:"origins" nullable:"false"`
}

// Item is one post that was noticed, and what became of it.
type Item struct {
	ID              string            `json:"id"`
	RuleID          string            `json:"rule_id"`
	OriginAccountID string            `json:"origin_account_id"`
	Text            string            `json:"text" doc:"Beginning of the original text"`
	SourceURL       weblink.Link      `json:"source_url,omitempty"`
	PostedAt        string            `json:"posted_at"`
	Parts           int               `json:"parts" doc:"Posts in the author's thread"`
	State           string            `json:"state" enum:"waiting,ask,scheduled,copied,partly,skipped,failed" doc:"waiting: the author may still be writing. ask: a draft waits for a decision. partly: some accounts did not get it"`
	Reason          string            `json:"reason,omitempty" doc:"Why it was skipped or failed, in words"`
	Destinations    []ItemDestination `json:"destinations" nullable:"false"`
}

// ItemDestination is the outcome for one account.
type ItemDestination struct {
	AccountID     string       `json:"account_id"`
	PublicationID string       `json:"publication_id,omitempty" doc:"Post that carries this copy"`
	State         string       `json:"state" enum:"waiting,ask,scheduled,copied,skipped,failed"`
	Reason        string       `json:"reason,omitempty"`
	URL           weblink.Link `json:"url,omitempty" doc:"The published copy"`
}

// ItemPage is a page of noticed posts, newest first.
type ItemPage struct {
	Items      []Item `json:"items" nullable:"false"`
	NextCursor string `json:"next_cursor,omitempty"`
}
