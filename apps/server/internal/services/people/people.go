// Package people answers who someone on a network is to this workspace, from
// what they wrote to it and what it answered.
//
// A person is one identity on one network. Nothing here matches people by name
// or across networks, scores them or describes them: every value is a count or
// a date of something stored, or a note someone in the workspace wrote.
package people

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

var (
	ErrForbidden = errors.New("workspace access denied")
	ErrNotFound  = errors.New("person not found")
	ErrInvalid   = errors.New("invalid request")
	ErrConflict  = errors.New("someone else changed this note, so yours was not saved")
)

// firstVisit is how long the first contact lasts, and firstBaseline how much
// older than it the account's stored activity must be. A new connection has
// seen nobody before, so there everyone would look new.
const (
	firstVisit    = 24 * time.Hour
	firstBaseline = 14 * 24 * time.Hour
)

// Person holds what was collected. Deleted and hidden items are not counted.
type Person struct {
	ID             string     `json:"id" doc:"Identifies one identity on one network in this workspace"`
	Platform       string     `json:"platform"`
	Name           string     `json:"name" doc:"The name on their latest activity"`
	Handle         string     `json:"handle,omitempty"`
	AvatarURL      string     `json:"avatar_url,omitempty"`
	Comments       int        `json:"comments"`
	Mentions       int        `json:"mentions"`
	Reviews        int        `json:"reviews"`
	Messages       int        `json:"messages,omitempty" doc:"Direct messages they sent. Omitted while older ones may still be on the network."`
	FirstAt        *time.Time `json:"first_at,omitempty" doc:"The oldest activity counted here"`
	LastAt         *time.Time `json:"last_at,omitempty"`
	LastAnsweredAt *time.Time `json:"last_answered_at,omitempty" doc:"The last answer from this workspace. Omitted when none is known."`
	FirstTime      bool       `json:"first_time,omitempty" doc:"They wrote for the first time, on an account that was already collecting two weeks earlier"`
	Note           *Note      `json:"note,omitempty"`
}

type Service struct {
	db  *bun.DB
	now func() time.Time
	// readsHistory reports whether an account's conversations may have older
	// messages on the network.
	readsHistory func(context.Context, models.SocialAccount) bool
}

func New(db *bun.DB, readsHistory func(context.Context, models.SocialAccount) bool) *Service {
	if readsHistory == nil {
		readsHistory = func(context.Context, models.SocialAccount) bool { return false }
	}
	return &Service{db: db, now: time.Now, readsHistory: readsHistory}
}

// identity is one person. scope is the server address on networks whose ids
// are only unique within one server.
type identity struct {
	Platform string `json:"p" bun:"platform"`
	Scope    string `json:"s,omitempty" bun:"scope"`
	RemoteID string `json:"r" bun:"remote_id"`
}

func (i identity) key() string {
	encoded, _ := json.Marshal(i)
	return base64.RawURLEncoding.EncodeToString(encoded)
}

func parseKey(key string) (identity, error) {
	var parsed identity
	decoded, err := base64.RawURLEncoding.DecodeString(key)
	if err != nil || json.Unmarshal(decoded, &parsed) != nil || !known(parsed.Platform) || parsed.RemoteID == "" {
		return identity{}, ErrNotFound
	}
	return parsed, nil
}

// openNetworks are the only ones whose people are remembered. The terms of
// Meta (3.a.v), LinkedIn (member data in a CRM, 48 hours) and TikTok (records
// on any individual) forbid it without that person's consent, and YouTube
// comments leave after 22 days. Read a network's terms before adding it here.
var openNetworks = []string{"bluesky", "mastodon", "pixelfed", "peertube", "lemmy", "piefed"}

func known(provider string) bool { return slices.Contains(openNetworks, provider) }

func authorize(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspaceID string, level workspaceaccess.Level) error {
	decision, err := workspaceaccess.NewAuthorizer(db).Authorize(ctx, workspaceID, actor, level)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return ErrForbidden
	}
	return nil
}

// roster is what the workspace's own accounts say about identities.
type roster struct {
	accounts []models.SocialAccount
	byID     map[string]models.SocialAccount
}

func loadRoster(ctx context.Context, db bun.IDB, workspaceID string) (roster, error) {
	result := roster{byID: map[string]models.SocialAccount{}}
	err := db.NewSelect().Model(&result.accounts).
		ExcludeColumn("access_token_encrypted", "refresh_token_encrypted").
		Where("workspace_id = ?", workspaceID).Scan(ctx)
	for _, account := range result.accounts {
		result.byID[account.ID] = account
	}
	return result, err
}

func scopeOf(account models.SocialAccount) string {
	if platform.IsInstanceScopedProvider(account.Platform) {
		return account.InstanceURL
	}
	return ""
}

func (r roster) identity(accountID, provider, remoteID string) identity {
	return identity{Platform: provider, Scope: scopeOf(r.byID[accountID]), RemoteID: remoteID}
}

// scoped lists the accounts whose people are only known within their server.
func (r roster) scoped() []string {
	ids := []string{}
	for _, account := range r.accounts {
		if scopeOf(account) != "" {
			ids = append(ids, account.ID)
		}
	}
	return ids
}

// ours is true for the workspace's own accounts, which also comment on each
// other's posts. Some networks give an account another id as an author, so its
// handle counts too.
func (r roster) ours(who identity, handle string) bool {
	handle = bareHandle(handle)
	return slices.ContainsFunc(r.accounts, func(account models.SocialAccount) bool {
		return account.Platform == who.Platform && scopeOf(account) == who.Scope &&
			(account.AccountID == who.RemoteID || (handle != "" && bareHandle(account.AccountUsername) == handle))
	})
}

func bareHandle(value string) string {
	return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(value), "@"))
}

// Of returns the person behind one item or one conversation. It is nil when
// nothing can be said about who that is: an anonymous review, an account of the
// workspace, or a network where people cannot be told apart over time.
func (s *Service) Of(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, itemID, conversationID string) (*Person, error) {
	if err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	if (itemID == "") == (conversationID == "") {
		return nil, ErrInvalid
	}
	var source struct {
		SocialAccountID string `bun:"social_account_id"`
		Platform        string `bun:"platform"`
		RemoteID        string `bun:"remote_id"`
		IsOurs          bool   `bun:"is_ours"`
	}
	query := s.db.NewSelect().Table("engagement_items").
		ColumnExpr("social_account_id, platform, author_remote_id AS remote_id, is_ours").
		Where("id = ? AND workspace_id = ?", itemID, workspaceID)
	if conversationID != "" {
		query = s.db.NewSelect().Table("conversations").
			ColumnExpr("social_account_id, platform, counterpart_remote_id AS remote_id, false AS is_ours").
			Where("id = ? AND workspace_id = ?", conversationID, workspaceID)
	}
	if err := query.Scan(ctx, &source); err != nil {
		return nil, notFound(err)
	}
	if source.IsOurs || source.RemoteID == "" || !known(source.Platform) {
		return nil, nil
	}
	accounts, err := loadRoster(ctx, s.db, workspaceID)
	if err != nil {
		return nil, err
	}
	people, err := s.describe(ctx, workspaceID, accounts, []identity{accounts.identity(source.SocialAccountID, source.Platform, source.RemoteID)})
	if err != nil || len(people) == 0 {
		return nil, err
	}
	return &people[0], nil
}

type record struct {
	identity
	Position          int       `bun:"position"`
	Name              string    `bun:"name"`
	Handle            string    `bun:"handle"`
	AvatarURL         string    `bun:"avatar_url"`
	Comments          int       `bun:"comments"`
	Mentions          int       `bun:"mentions"`
	Reviews           int       `bun:"reviews"`
	PublicFirst       time.Time `bun:"public_first,nullzero"`
	PublicLast        time.Time `bun:"public_last,nullzero"`
	PublicAnswered    time.Time `bun:"public_answered,nullzero"`
	EverFirst         time.Time `bun:"ever_first,nullzero"`
	EverLast          time.Time `bun:"ever_last,nullzero"`
	FirstAccountID    string    `bun:"first_account_id"`
	Messages          int       `bun:"messages"`
	MessageFirst      time.Time `bun:"message_first,nullzero"`
	MessageLast       time.Time `bun:"message_last,nullzero"`
	MessageAnswered   time.Time `bun:"message_answered,nullzero"`
	MessageAccountIDs []string  `bun:"message_account_ids,array"`
	NoteBody          string    `bun:"note_body"`
	NoteRevision      int       `bun:"note_revision"`
	NoteBy            string    `bun:"note_by"`
	NoteAt            time.Time `bun:"note_at,nullzero"`
}

// itemOf and conversationOf match one person's rows through their indexes.
const (
	itemOf = `e.workspace_id = ?0 AND e.platform = p.platform AND e.author_remote_id = p.remote_id AND NOT e.is_ours AND e.author_remote_id <> ''
		AND (p.scope = '' OR e.social_account_id IN (SELECT id FROM social_accounts WHERE workspace_id = ?0 AND instance_url = p.scope))`
	conversationOf = `c.workspace_id = ?0 AND c.platform = p.platform AND c.counterpart_remote_id = p.remote_id AND c.counterpart_remote_id <> ''
		AND (p.scope = '' OR c.social_account_id IN (SELECT id FROM social_accounts WHERE workspace_id = ?0 AND instance_url = p.scope))`
	wrote = `COALESCE(e.remote_created_at, e.created_at)`
	said  = `COALESCE(m.remote_created_at, m.created_at)`
)

// describeQuery reads each person with a few index lookups. One comment that two
// accounts collected is one comment.
const describeQuery = `SELECT p.position, p.platform, p.scope, p.remote_id,
	COALESCE(latest.name, '') AS name, COALESCE(latest.handle, '') AS handle, COALESCE(latest.avatar_url, '') AS avatar_url,
	public.*, direct.*,
	COALESCE(first_item.social_account_id, first_conversation.social_account_id, '') AS first_account_id,
	COALESCE(n.body, '') AS note_body, COALESCE(n.revision, 0) AS note_revision, n.updated_at AS note_at,
	COALESCE(NULLIF(u.display_name, ''), '') AS note_by
FROM unnest(?1::text[], ?2::text[], ?3::text[]) WITH ORDINALITY AS p(platform, scope, remote_id, position)
CROSS JOIN LATERAL (
	SELECT count(DISTINCT native) FILTER (WHERE shown AND kind = 'comment') AS comments,
		count(DISTINCT native) FILTER (WHERE shown AND kind = 'mention') AS mentions,
		count(DISTINCT native) FILTER (WHERE shown AND kind = 'review') AS reviews,
		min(at) FILTER (WHERE shown) AS public_first, max(at) FILTER (WHERE shown) AS public_last,
		max(replied_at) AS public_answered, min(at) AS ever_first, max(at) AS ever_last
	FROM (SELECT e.kind, COALESCE(NULLIF(e.native_remote_id, ''), e.remote_id) AS native, ` + wrote + ` AS at,
			e.deleted_at IS NULL AND NOT e.hidden AS shown, e.replied_at
		FROM engagement_items AS e WHERE ` + itemOf + `) AS item
) AS public
CROSS JOIN LATERAL (
	SELECT count(*) FILTER (WHERE m.direction = 'inbound' AND m.deleted_at IS NULL) AS messages,
		min(` + said + `) FILTER (WHERE m.direction = 'inbound' AND m.deleted_at IS NULL) AS message_first,
		max(` + said + `) FILTER (WHERE m.direction = 'inbound' AND m.deleted_at IS NULL) AS message_last,
		max(` + said + `) FILTER (WHERE m.direction = 'outbound' AND m.send_status = 'sent') AS message_answered,
		COALESCE(array_agg(DISTINCT c.social_account_id) FILTER (WHERE h.complete IS NOT TRUE), '{}') AS message_account_ids
	FROM conversations AS c
	LEFT JOIN message_history_checkpoints AS h ON h.conversation_id = c.id
	LEFT JOIN direct_messages AS m ON m.conversation_id = c.id
	WHERE ` + conversationOf + `
) AS direct
LEFT JOIN LATERAL (
	SELECT * FROM (
		(SELECT e.author_name AS name, e.author_handle AS handle, e.author_avatar_url AS avatar_url, ` + wrote + ` AS at
			FROM engagement_items AS e WHERE ` + itemOf + ` ORDER BY ` + wrote + ` DESC LIMIT 1)
		UNION ALL
		(SELECT c.counterpart_name, c.counterpart_handle, c.counterpart_avatar_url, COALESCE(c.last_message_at, c.created_at)
			FROM conversations AS c WHERE ` + conversationOf + ` ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 1)
	) AS seen ORDER BY (name <> '' OR handle <> '') DESC, at DESC LIMIT 1
) AS latest ON true
LEFT JOIN LATERAL (
	SELECT e.social_account_id FROM engagement_items AS e WHERE ` + itemOf + ` ORDER BY ` + wrote + ` LIMIT 1
) AS first_item ON true
LEFT JOIN LATERAL (
	SELECT c.social_account_id FROM conversations AS c WHERE ` + conversationOf + ` ORDER BY c.created_at LIMIT 1
) AS first_conversation ON true
LEFT JOIN person_notes AS n ON n.workspace_id = ?0 AND n.platform = p.platform AND n.network_scope = p.scope AND n.remote_id = p.remote_id
LEFT JOIN users AS u ON u.id = n.updated_by_user_id
ORDER BY p.position`

// describe reads the people behind identities, in the same order. It leaves out
// the workspace's own accounts and identities it holds nothing about.
func (s *Service) describe(ctx context.Context, workspaceID string, accounts roster, identities []identity) ([]Person, error) {
	people := []Person{}
	if len(identities) == 0 {
		return people, nil
	}
	platforms, scopes, remoteIDs := columns(identities)
	var records []record
	if err := s.db.NewRaw(describeQuery, workspaceID, pgdialect.Array(platforms), pgdialect.Array(scopes), pgdialect.Array(remoteIDs)).Scan(ctx, &records); err != nil {
		return nil, err
	}
	for _, found := range records {
		if found.FirstAccountID == "" || accounts.ours(found.identity, found.Handle) {
			continue
		}
		person := found.person(s.unfinished(ctx, accounts, found.MessageAccountIDs))
		var err error
		if person.FirstTime, err = s.firstTime(ctx, workspaceID, found); err != nil {
			return nil, err
		}
		people = append(people, person)
	}
	return people, nil
}

func columns(identities []identity) (platforms, scopes, remoteIDs []string) {
	for _, who := range identities {
		platforms, scopes, remoteIDs = append(platforms, who.Platform), append(scopes, who.Scope), append(remoteIDs, who.RemoteID)
	}
	return platforms, scopes, remoteIDs
}

// unfinished is true while a conversation may have older messages that were
// never read, so its count and its first day are not known.
func (s *Service) unfinished(ctx context.Context, accounts roster, accountIDs []string) bool {
	return slices.ContainsFunc(accountIDs, func(id string) bool { return s.readsHistory(ctx, accounts.byID[id]) })
}

func (r record) person(unfinished bool) Person {
	person := Person{
		ID: r.key(), Platform: r.Platform, Name: r.Name, Handle: r.Handle, AvatarURL: r.AvatarURL,
		Comments: r.Comments, Mentions: r.Mentions, Reviews: r.Reviews,
		LastAt: latest(r.PublicLast, r.MessageLast), LastAnsweredAt: latest(r.PublicAnswered, r.MessageAnswered),
	}
	first := []time.Time{r.PublicFirst}
	if !unfinished {
		person.Messages = r.Messages
		first = append(first, r.MessageFirst)
	}
	for _, at := range first {
		if !at.IsZero() && (person.FirstAt == nil || at.Before(*person.FirstAt)) {
			person.FirstAt = &at
		}
	}
	if r.NoteBody != "" {
		person.Note = &Note{Text: r.NoteBody, Revision: r.NoteRevision, UpdatedBy: r.NoteBy, UpdatedAt: r.NoteAt}
	}
	return person
}

func latest(times ...time.Time) *time.Time {
	newest := slices.MaxFunc(times, time.Time.Compare)
	if newest.IsZero() {
		return nil
	}
	return &newest
}

// firstTime is true when everything they ever wrote, removed or not, is one
// visit in public, and the account was collecting well before it. A direct
// conversation can have a past nobody collected, so it never says "first".
func (s *Service) firstTime(ctx context.Context, workspaceID string, found record) (bool, error) {
	if found.EverFirst.IsZero() || found.PublicFirst.IsZero() || found.EverLast.Sub(found.EverFirst) >= firstVisit ||
		!found.MessageFirst.IsZero() || !found.MessageAnswered.IsZero() {
		return false, nil
	}
	return s.db.NewSelect().Table("engagement_items").
		Where("workspace_id = ? AND social_account_id = ?", workspaceID, found.FirstAccountID).
		Where("COALESCE(remote_created_at, created_at) < ?", found.EverFirst.Add(-firstBaseline)).Exists(ctx)
}
