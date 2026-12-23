package people

import (
	"context"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/messaging"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

const (
	regularLimit = 50
	// Someone who wrote ten times in one evening came once.
	regularDays = 2
)

// Regular is a person who came back.
type Regular struct {
	Person
	Days    int      `json:"days" doc:"Workspace-local days in the period on which they wrote"`
	Waiting *Waiting `json:"waiting,omitempty" doc:"What still has no answer, oldest first. Omitted when nothing waits."`
}

// Waiting names the item or the conversation to answer.
type Waiting struct {
	ItemID         string `json:"item_id,omitempty"`
	ConversationID string `json:"conversation_id,omitempty"`
}

const regularsQuery = `SELECT platform, scope, remote_id, count(DISTINCT (at AT TIME ZONE ?2)::date) AS days
FROM (
	SELECT engagement_item.platform, CASE WHEN engagement_item.social_account_id = ANY(?4) THEN account.instance_url ELSE '' END AS scope,
		engagement_item.author_remote_id AS remote_id, COALESCE(engagement_item.remote_created_at, engagement_item.created_at) AS at
	FROM engagement_items AS engagement_item JOIN social_accounts AS account ON account.id = engagement_item.social_account_id
	WHERE engagement_item.workspace_id = ?0 AND NOT engagement_item.is_ours AND engagement_item.author_remote_id <> '' AND engagement_item.platform = ANY(?6)
		AND engagement_item.deleted_at IS NULL AND NOT engagement_item.hidden
		AND COALESCE(engagement_item.remote_created_at, engagement_item.created_at) >= ?1 AND ` + engagement.NotSuspectedSpam + `
	UNION ALL
	SELECT c.platform, CASE WHEN c.social_account_id = ANY(?4) THEN account.instance_url ELSE '' END, c.counterpart_remote_id, ` + said + `
	FROM conversations AS c JOIN social_accounts AS account ON account.id = c.social_account_id JOIN direct_messages AS m ON m.conversation_id = c.id
	WHERE c.workspace_id = ?0 AND c.platform = ANY(?6) AND c.counterpart_remote_id <> '' AND m.direction = 'inbound' AND m.deleted_at IS NULL AND ` + said + ` >= ?1
) AS seen
GROUP BY platform, scope, remote_id
HAVING count(DISTINCT (at AT TIME ZONE ?2)::date) >= ?3
ORDER BY days DESC, max(at) DESC, platform, remote_id LIMIT ?5`

// Regulars returns who came back most in the period, by days they wrote on.
// Days without a limit read everything stored.
func (s *Service) Regulars(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, days int) ([]Regular, error) {
	if err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	var workspace models.Workspace
	if err := s.db.NewSelect().Model(&workspace).Column("timezone").Where("id = ?", workspaceID).Scan(ctx); err != nil {
		return nil, notFound(err)
	}
	zone, err := time.LoadLocation(workspace.Timezone)
	if err != nil || workspace.Timezone == "" {
		zone = time.UTC
	}
	accounts, err := loadRoster(ctx, s.db, workspaceID)
	if err != nil {
		return nil, err
	}
	since := time.Unix(0, 0)
	if days > 0 {
		now := s.now().In(zone)
		since = time.Date(now.Year(), now.Month(), now.Day()-days+1, 0, 0, 0, 0, zone)
	}
	var counted []struct {
		identity
		Days int `bun:"days"`
	}
	// The workspace's own accounts are among them, and leave below.
	if err := s.db.NewRaw(regularsQuery, workspaceID, since, zone.String(), regularDays, pgdialect.Array(accounts.scoped()), regularLimit+len(accounts.accounts), pgdialect.Array(openNetworks)).Scan(ctx, &counted); err != nil {
		return nil, fmt.Errorf("count regulars: %w", err)
	}
	identities, daysOf := make([]identity, 0, len(counted)), make(map[string]int, len(counted))
	for _, entry := range counted {
		identities = append(identities, entry.identity)
		daysOf[entry.key()] = entry.Days
	}
	people, err := s.describe(ctx, workspaceID, accounts, identities)
	if err != nil {
		return nil, err
	}
	people = people[:min(len(people), regularLimit)]
	waiting, err := s.waiting(ctx, workspaceID, accounts, identities)
	if err != nil {
		return nil, err
	}
	regulars := make([]Regular, 0, len(people))
	for _, person := range people {
		regulars = append(regulars, Regular{Person: person, Days: daysOf[person.ID], Waiting: waiting[person.ID]})
	}
	return regulars, nil
}

// waiting finds the oldest thing without an answer for each person, by the
// rules Today uses. A public question comes before a direct message of theirs.
func (s *Service) waiting(ctx context.Context, workspaceID string, accounts roster, identities []identity) (map[string]*Waiting, error) {
	found := map[string]*Waiting{}
	if len(identities) == 0 {
		return found, nil
	}
	platforms, _, remoteIDs := columns(identities)
	type row struct {
		ID              string `bun:"id"`
		SocialAccountID string `bun:"social_account_id"`
		Platform        string `bun:"platform"`
		RemoteID        string `bun:"remote_id"`
	}
	read := func(query *bun.SelectQuery, person string, point func(id string) *Waiting) error {
		var rows []row
		if err := query.Where("("+person+") IN (SELECT * FROM unnest(?::text[], ?::text[]))", pgdialect.Array(platforms), pgdialect.Array(remoteIDs)).Scan(ctx, &rows); err != nil {
			return err
		}
		for _, entry := range rows {
			key := accounts.identity(entry.SocialAccountID, entry.Platform, entry.RemoteID).key()
			if found[key] == nil {
				found[key] = point(entry.ID)
			}
		}
		return nil
	}
	items := engagement.WaitingItems(s.db.NewSelect().TableExpr("engagement_items AS engagement_item").
		ColumnExpr("engagement_item.id, engagement_item.social_account_id, engagement_item.platform, engagement_item.author_remote_id AS remote_id").
		Where("engagement_item.workspace_id = ? AND engagement_item.author_remote_id <> ''", workspaceID), s.now()).
		OrderExpr("COALESCE(engagement_item.remote_created_at, engagement_item.created_at), engagement_item.id")
	if err := read(items, "engagement_item.platform, engagement_item.author_remote_id", func(id string) *Waiting { return &Waiting{ItemID: id} }); err != nil {
		return nil, err
	}
	conversations := messaging.WaitingConversations(s.db.NewSelect().TableExpr("conversations AS conversation").
		ColumnExpr("conversation.id, conversation.social_account_id, conversation.platform, conversation.counterpart_remote_id AS remote_id").
		Where("conversation.workspace_id = ? AND conversation.counterpart_remote_id <> ''", workspaceID), s.now()).
		OrderExpr("COALESCE(conversation.last_message_at, conversation.created_at), conversation.id")
	return found, read(conversations, "conversation.platform, conversation.counterpart_remote_id", func(id string) *Waiting { return &Waiting{ConversationID: id} })
}
