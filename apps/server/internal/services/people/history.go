package people

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"time"

	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun/dialect/pgdialect"
)

const historyPage = 40

// Moment is one thing they wrote, or one direct message to them.
type Moment struct {
	ID             string    `json:"id"`
	Kind           string    `json:"kind" enum:"comment,mention,review,message"`
	At             time.Time `json:"at"`
	Text           string    `json:"text"`
	Own            bool      `json:"own,omitempty" doc:"A direct message from this workspace"`
	Hidden         bool      `json:"hidden,omitempty" doc:"Hidden on the network"`
	Attachments    int       `json:"attachments,omitempty"`
	Stars          int       `json:"stars,omitempty"`
	ConversationID string    `json:"conversation_id,omitempty" doc:"The direct conversation it belongs to"`
	PostID         string    `json:"post_id,omitempty"`
	PostTitle      string    `json:"post_title,omitempty"`
	Answer         *Answer   `json:"answer,omitempty"`
}

// Answer is the last public answer to an item.
type Answer struct {
	Text string     `json:"text,omitempty" doc:"Omitted when it was written on the network and never collected"`
	At   *time.Time `json:"at,omitempty"`
}

type History struct {
	Items      []Moment `json:"items" nullable:"false" doc:"Newest first"`
	NextCursor string   `json:"next_cursor,omitempty"`
}

type historyCursor struct {
	At time.Time `json:"at"`
	ID string    `json:"id"`
}

func (c historyCursor) encode() string {
	encoded, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(encoded)
}

func parseHistoryCursor(value string) (historyCursor, error) {
	// Nothing is newer than this, so an empty cursor starts at the top.
	cursor := historyCursor{At: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)}
	if value == "" {
		return cursor, nil
	}
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil || json.Unmarshal(decoded, &cursor) != nil || cursor.At.IsZero() || cursor.ID == "" {
		return cursor, ErrInvalid
	}
	return cursor, nil
}

const historyQuery = `WITH p AS (SELECT ?1::text AS platform, ?2::text AS scope, ?3::text AS remote_id)
SELECT * FROM (
	(SELECT e.id, e.kind, ` + wrote + ` AS at, e.body AS text, false AS own, e.hidden, jsonb_array_length(e.attachments_json::jsonb) AS attachments,
		'' AS conversation_id, COALESCE(NULLIF(e.native_remote_id, ''), e.remote_id) AS native, e.subject_json::text AS subject_json,
		e.replied_at, e.reply_text, e.social_account_id, e.remote_id, COALESCE(e.rendition_id, '') AS rendition_id
	FROM p, engagement_items AS e WHERE ` + itemOf + ` AND e.deleted_at IS NULL AND (` + wrote + `, e.id) < (?4, ?5)
	ORDER BY ` + wrote + ` DESC, e.id DESC LIMIT ?6)
	UNION ALL
	(SELECT m.id, 'message', ` + said + `, m.body, m.direction = 'outbound', false, jsonb_array_length(m.attachments_json::jsonb),
		c.id, m.id, '{}', NULL, '', '', '', ''
	FROM p, conversations AS c JOIN direct_messages AS m ON m.conversation_id = c.id
	WHERE ` + conversationOf + ` AND m.deleted_at IS NULL AND (m.direction = 'inbound' OR m.send_status = 'sent') AND (` + said + `, m.id) < (?4, ?5)
	ORDER BY ` + said + ` DESC, m.id DESC LIMIT ?6)
) AS moment ORDER BY at DESC, id DESC LIMIT ?6`

type momentRow struct {
	ID              string    `bun:"id"`
	Kind            string    `bun:"kind"`
	At              time.Time `bun:"at"`
	Text            string    `bun:"text"`
	Own             bool      `bun:"own"`
	Hidden          bool      `bun:"hidden"`
	Attachments     int       `bun:"attachments"`
	ConversationID  string    `bun:"conversation_id"`
	Native          string    `bun:"native"`
	SubjectJSON     string    `bun:"subject_json"`
	RepliedAt       time.Time `bun:"replied_at,nullzero"`
	ReplyText       string    `bun:"reply_text"`
	SocialAccountID string    `bun:"social_account_id"`
	RemoteID        string    `bun:"remote_id"`
	RenditionID     string    `bun:"rendition_id"`
}

// History returns what a person wrote to the workspace on one network and what
// it answered. It reads stored state only.
func (s *Service) History(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, personID, after string) (History, error) {
	page := History{Items: []Moment{}}
	if err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return page, err
	}
	who, err := parseKey(personID)
	if err != nil {
		return page, err
	}
	cursor, err := parseHistoryCursor(after)
	if err != nil {
		return page, err
	}
	var rows []momentRow
	if err := s.db.NewRaw(historyQuery, workspaceID, who.Platform, who.Scope, who.RemoteID, cursor.At, cursor.ID, historyPage+1).Scan(ctx, &rows); err != nil {
		return page, err
	}
	if len(rows) > historyPage {
		rows = rows[:historyPage]
		last := rows[historyPage-1]
		page.NextCursor = historyCursor{At: last.At, ID: last.ID}.encode()
	}
	posts, answers, err := s.around(ctx, workspaceID, rows)
	if err != nil {
		return page, err
	}
	seen := map[string]bool{}
	for _, row := range rows {
		// Two accounts of the workspace can have collected the same words.
		if seen[row.Kind+row.Native] {
			continue
		}
		seen[row.Kind+row.Native] = true
		moment := Moment{
			ID: row.ID, Kind: row.Kind, At: row.At, Text: row.Text, Own: row.Own, Hidden: row.Hidden,
			Attachments: row.Attachments, ConversationID: row.ConversationID,
			PostID: posts[row.RenditionID].ID, PostTitle: posts[row.RenditionID].Title,
			Answer: answers[row.SocialAccountID+"\x01"+row.RemoteID],
		}
		row.readSubject(&moment)
		if row.ReplyText != "" || (moment.Answer == nil && !row.RepliedAt.IsZero()) {
			moment.Answer = &Answer{Text: row.ReplyText, At: latest(row.RepliedAt)}
		}
		page.Items = append(page.Items, moment)
	}
	return page, nil
}

// readSubject adds what a review holds: its stars and the owner's reply.
func (r momentRow) readSubject(moment *Moment) {
	var subject inboxactivity.EngagementSubject
	if r.Kind != "review" || json.Unmarshal([]byte(r.SubjectJSON), &subject) != nil || subject.Review == nil {
		return
	}
	if subject.Review.Stars != nil {
		moment.Stars = *subject.Review.Stars
	}
	if reply := subject.Review.OwnerReply; reply != nil && reply.Text != "" {
		moment.Answer = &Answer{Text: reply.Text, At: latest(reply.UpdatedAt)}
	}
}

type postLabel struct {
	RenditionID string `bun:"rendition_id"`
	ID          string `bun:"id"`
	Title       string `bun:"title"`
}

// around loads the posts these items answer, and answers stored as items.
func (s *Service) around(ctx context.Context, workspaceID string, rows []momentRow) (map[string]postLabel, map[string]*Answer, error) {
	posts, answers := map[string]postLabel{}, map[string]*Answer{}
	renditions, accounts, parents := []string{}, []string{}, []string{}
	for _, row := range rows {
		if row.Kind == "message" {
			continue
		}
		renditions, accounts, parents = append(renditions, row.RenditionID), append(accounts, row.SocialAccountID), append(parents, row.RemoteID)
	}
	if len(parents) == 0 {
		return posts, answers, nil
	}
	var labels []postLabel
	if err := s.db.NewRaw(`SELECT r.id AS rendition_id, p.id, left(COALESCE(NULLIF(btrim(p.title), ''), btrim(p.source_text)), 160) AS title
		FROM renditions AS r JOIN publications AS p ON p.id = r.publication_id AND p.workspace_id = ?0
		WHERE r.id = ANY(?1)`, workspaceID, pgdialect.Array(renditions)).Scan(ctx, &labels); err != nil {
		return nil, nil, err
	}
	for _, label := range labels {
		posts[label.RenditionID] = label
	}
	var own []struct {
		Parent string    `bun:"parent"`
		Text   string    `bun:"text"`
		At     time.Time `bun:"at"`
	}
	if err := s.db.NewRaw(`SELECT e.social_account_id || E'\x01' || e.parent_remote_id AS parent, e.body AS text, `+wrote+` AS at
		FROM unnest(?1::text[], ?2::text[]) AS asked(account_id, remote_id)
		JOIN engagement_items AS e ON e.social_account_id = asked.account_id AND e.parent_remote_id = asked.remote_id
		WHERE e.workspace_id = ?0 AND e.is_ours AND e.deleted_at IS NULL ORDER BY at`,
		workspaceID, pgdialect.Array(accounts), pgdialect.Array(parents)).Scan(ctx, &own); err != nil {
		return nil, nil, err
	}
	for _, answer := range own {
		answers[answer.Parent] = &Answer{Text: answer.Text, At: &answer.At}
	}
	return posts, answers, nil
}
