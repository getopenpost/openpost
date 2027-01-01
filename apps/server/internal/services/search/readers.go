package search

import (
	"cmp"
	"context"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/textsearch"
	"github.com/uptrace/bun"
)

const postTimeSQL = "COALESCE(publication.actual_run_at, publication.scheduled_at, publication.created_at)"

type postRow struct {
	ID         string    `bun:"id"`
	Title      string    `bun:"title"`
	SourceText string    `bun:"source_text"`
	Status     string    `bun:"status"`
	At         time.Time `bun:"at"`
}

func (s *Service) posts(ctx context.Context, access Access, query Query) ([]candidate, error) {
	var rows []postRow
	read := func(match string, args ...any) error {
		q := s.db.NewSelect().TableExpr("publications AS publication").
			ColumnExpr("publication.id, publication.title, publication.source_text, publication.status, "+postTimeSQL+" AS at").
			Where("publication.workspace_id = ?", query.WorkspaceID).
			Where("?", externalapps.SeesPost(access.Actor, "publication.id")).
			Where(match, args...)
		if access.ReviewerID != "" {
			q = publicationauth.ScopeToReviewer(q, "publication.id", access.ReviewerID)
		}
		if query.Platform != "" {
			q = q.Where("EXISTS (SELECT 1 FROM renditions AS rendition WHERE rendition.publication_id = publication.id AND rendition.platform = ? AND ?)", query.Platform, externalapps.SeesAccount(access.Actor, "rendition.social_account_id"))
		}
		var page []postRow
		if err := between(q, postTimeSQL, query).Scan(ctx, &page); err != nil {
			return err
		}
		for _, row := range page {
			if !slices.ContainsFunc(rows, func(seen postRow) bool { return seen.ID == row.ID }) {
				rows = append(rows, row)
			}
		}
		return nil
	}
	if err := read(textsearch.Matches(textsearch.PostText), query.Text); err != nil {
		return nil, err
	}
	// Later parts and versions are looked up only when the main text leaves room.
	// For a word in thousands of posts they would add time and no better answer.
	if len(rows) <= CandidateLimit {
		if err := read(textsearch.PostParts("publication.id"), query.Text, query.Text, externalapps.SeesAccount(access.Actor, "rendition.social_account_id")); err != nil {
			return nil, err
		}
	}
	return s.describePosts(ctx, access, rows)
}

type partRow struct {
	PublicationID string `bun:"publication_id"`
	Position      int    `bun:"position"`
	Title         string `bun:"title"`
	Body          string `bun:"body"`
	Description   string `bun:"description"`
	Comment       string `bun:"comment"`
	Platform      string `bun:"platform"`
	AccountID     string `bun:"social_account_id"`
	RenditionID   string `bun:"rendition_id"`
	MediaID       string `bun:"media_id"`
	MediaType     string `bun:"media_type"`
}

func (s *Service) describePosts(ctx context.Context, access Access, rows []postRow) ([]candidate, error) {
	if len(rows) == 0 {
		return nil, nil
	}
	ids := make([]string, len(rows))
	for index, row := range rows {
		ids[index] = row.ID
	}
	parts, err := s.postParts(ctx, `SELECT publication_id, position, title, body, description FROM publication_segments WHERE publication_id IN (?) ORDER BY publication_id, position`, bun.List(ids))
	if err != nil {
		return nil, err
	}
	versions, err := s.postParts(ctx, `SELECT rendition.publication_id, segment.position, segment.title, segment.body, segment.description, segment.comment, rendition.platform, rendition.social_account_id
		FROM renditions AS rendition JOIN (
			SELECT rendition_id, position, title, body, description, `+textsearch.FirstComment+` AS comment FROM rendition_segments WHERE `+textsearch.OwnVersion+`
		) AS segment ON segment.rendition_id = rendition.id
		WHERE rendition.publication_id IN (?) AND ? ORDER BY rendition.position, segment.position`, bun.List(ids), externalapps.SeesAccount(access.Actor, "rendition.social_account_id"))
	if err != nil {
		return nil, err
	}
	networks, err := s.postParts(ctx, `SELECT publication_id, id AS rendition_id, platform, social_account_id FROM renditions WHERE publication_id IN (?) AND ? ORDER BY position, id`, bun.List(ids), externalapps.SeesAccount(access.Actor, "social_account_id"))
	if err != nil {
		return nil, err
	}
	pictures, err := s.postParts(ctx, `SELECT DISTINCT ON (segment.publication_id) segment.publication_id, media.id AS media_id, media.dominant_type AS media_type
		FROM publication_segments AS segment JOIN publication_segment_media AS attached ON attached.segment_id = segment.id JOIN media_attachments AS media ON media.id = attached.media_id
		WHERE segment.publication_id IN (?) AND media.dominant_type IN ('image', 'video') ORDER BY segment.publication_id, segment.position, attached.display_order`, bun.List(ids))
	if err != nil {
		return nil, err
	}
	posts := make([]candidate, 0, len(rows))
	for _, row := range rows {
		post := describePost(row, parts[row.ID])
		for _, part := range versions[row.ID] {
			post.fields = append(post.fields, field{text: join(part.Title, part.Body, part.Description, part.Comment), place: PlaceVersion, version: part.Platform, weight: 0.95})
		}
		for _, part := range networks[row.ID] {
			post.renditions[part.RenditionID] = row.ID
			if !slices.Contains(post.Platforms, part.Platform) {
				post.Platforms = append(post.Platforms, part.Platform)
			}
		}
		for _, picture := range pictures[row.ID] {
			post.MediaID, post.MediaType = picture.MediaID, picture.MediaType
		}
		posts = append(posts, post)
	}
	return posts, nil
}

// describePost reads the words a post shares across its networks.
func describePost(row postRow, parts []partRow) candidate {
	post := candidate{Finding: Finding{Kind: KindPost, ID: row.ID, Status: row.Status, OccurredAt: row.At, renditions: map[string]string{}}}
	main := row.SourceText
	for index, part := range parts {
		if index == 0 {
			main = part.Body
			post.fields = append(post.fields, field{text: part.Description, place: PlaceText, weight: 0.9})
			continue
		}
		post.fields = append(post.fields, field{text: join(part.Title, part.Body, part.Description), place: PlaceThread, part: index + 1, weight: 0.97})
	}
	post.fields = append([]field{{text: main, place: PlaceText}}, post.fields...)
	if strings.TrimSpace(row.SourceText) != strings.TrimSpace(main) {
		post.fields = append(post.fields, field{text: row.SourceText, place: PlaceText, weight: 0.97})
	}
	if !strings.HasPrefix(strings.TrimSpace(main), strings.TrimRight(strings.TrimSpace(row.Title), "…. ")) {
		post.fields = append(post.fields, field{text: row.Title, place: PlaceTitle})
	}
	post.Title = cmp.Or(firstLine(main), firstLine(row.Title))
	return post
}

func (s *Service) postParts(ctx context.Context, query string, args ...any) (map[string][]partRow, error) {
	var rows []partRow
	if err := s.db.NewRaw(query, args...).Scan(ctx, &rows); err != nil {
		return nil, err
	}
	byPost := map[string][]partRow{}
	for _, row := range rows {
		byPost[row.PublicationID] = append(byPost[row.PublicationID], row)
	}
	return byPost, nil
}

type messageRow struct {
	ID             string    `bun:"id"`
	Type           string    `bun:"type"`
	Platform       string    `bun:"platform"`
	AccountID      string    `bun:"social_account_id"`
	ConversationID string    `bun:"conversation_id"`
	Name           string    `bun:"name"`
	Handle         string    `bun:"handle"`
	AvatarURL      string    `bun:"avatar_url"`
	Body           string    `bun:"body"`
	Own            bool      `bun:"own"`
	At             time.Time `bun:"at"`
}

const inboxTime = "COALESCE(item.remote_created_at, item.created_at)"

func (s *Service) messages(ctx context.Context, access Access, query Query) ([]candidate, error) {
	byAuthor, authorArgs := textsearch.Person(textsearch.CommentText, query.Text, "author_name", "author_handle")
	byPerson, personArgs := textsearch.Person(textsearch.ConversationText, query.Text, "counterpart_name", "counterpart_handle")
	comments := s.db.NewSelect().TableExpr("engagement_items AS item").
		ColumnExpr("item.id, item.kind AS type, item.platform, item.social_account_id, '' AS conversation_id, item.author_name AS name, item.author_handle AS handle, item.author_avatar_url AS avatar_url, item.body, item.is_ours AS own, "+inboxTime+" AS at").
		Where("item.workspace_id = ? AND item.deleted_at IS NULL", query.WorkspaceID).
		Where("(item.platform <> 'youtube' OR item.last_seen_at > ?)", s.now().Add(-dataretention.YouTubeCacheAge)).
		Where(byAuthor, authorArgs...)
	direct := s.db.NewSelect().TableExpr("(SELECT * FROM direct_messages WHERE workspace_id = ? AND deleted_at IS NULL AND "+textsearch.Matches(textsearch.MessageText)+") AS item", query.WorkspaceID, query.Text).
		Join("JOIN conversations AS conversation ON conversation.id = item.conversation_id AND conversation.workspace_id = ?", query.WorkspaceID).
		ColumnExpr("item.id, 'direct' AS type, conversation.platform, conversation.social_account_id, conversation.id AS conversation_id, conversation.counterpart_name AS name, conversation.counterpart_handle AS handle, conversation.counterpart_avatar_url AS avatar_url, item.body, item.direction = 'outbound' AS own, " + inboxTime + " AS at")
	people := s.db.NewSelect().TableExpr("conversations AS item").
		ColumnExpr("item.id, 'direct' AS type, item.platform, item.social_account_id, item.id AS conversation_id, item.counterpart_name AS name, item.counterpart_handle AS handle, item.counterpart_avatar_url AS avatar_url, item.last_message_preview AS body, false AS own, COALESCE(item.last_message_at, item.created_at) AS at").
		Where("item.workspace_id = ?", query.WorkspaceID).
		Where(byPerson, personArgs...)

	found := []candidate{}
	answered := map[string]bool{}
	for _, source := range []struct {
		query    *bun.SelectQuery
		time     string
		platform string
		account  string
	}{
		{comments, inboxTime, "item.platform", "item.social_account_id"},
		{direct, inboxTime, "conversation.platform", "conversation.social_account_id"},
		{people, "COALESCE(item.last_message_at, item.created_at)", "item.platform", "item.social_account_id"},
	} {
		q := source.query
		if query.Platform != "" {
			q = q.Where(source.platform+" = ?", query.Platform)
		}
		q = q.Where("?", externalapps.SeesAccount(access.Actor, source.account))
		var rows []messageRow
		if err := between(q, source.time, query).Scan(ctx, &rows); err != nil {
			return nil, err
		}
		for _, row := range rows {
			// A conversation found by its messages needs no second entry for its person.
			if row.ID == row.ConversationID && answered[row.ConversationID] {
				continue
			}
			answered[row.ConversationID] = row.ConversationID != ""
			found = append(found, row.candidate())
		}
	}
	slices.SortStableFunc(found, func(a, b candidate) int { return b.OccurredAt.Compare(a.OccurredAt) })
	return found[:min(len(found), CandidateLimit+1)], nil
}

func (row messageRow) candidate() candidate {
	fields := []field{{text: row.Body, place: PlaceText}}
	if !row.Own {
		fields = append(fields, field{text: join(row.Name, row.Handle), place: PlacePerson, quiet: true})
	}
	return candidate{
		Finding: Finding{
			Kind: KindMessage, ID: row.ID, Title: cmp.Or(row.Name, row.Handle), OccurredAt: row.At, Platforms: []string{row.Platform}, AvatarURL: row.AvatarURL,
			Message: &FindingMessage{Type: row.Type, Handle: row.Handle, Own: row.Own, ConversationID: row.ConversationID, AccountID: row.AccountID},
		},
		fields: fields,
	}
}

func (s *Service) notes(ctx context.Context, _ Access, query Query) ([]candidate, error) {
	var rows []struct {
		ID            string    `bun:"id"`
		Text          string    `bun:"text"`
		DraftText     string    `bun:"draft_text"`
		SourceExcerpt string    `bun:"source_excerpt"`
		SourceAuthor  string    `bun:"source_author"`
		SourceURL     string    `bun:"source_url"`
		MediaID       string    `bun:"media_id"`
		MediaType     string    `bun:"media_type"`
		UpdatedAt     time.Time `bun:"updated_at"`
	}
	q := s.db.NewSelect().TableExpr("scratchpad_items AS note").
		ColumnExpr("note.id, note.text, note.draft_text, note.source_excerpt, note.source_author, note.source_url, note.updated_at").
		ColumnExpr("COALESCE(picture.id, '') AS media_id, COALESCE(picture.dominant_type, '') AS media_type").
		Join("LEFT JOIN LATERAL (SELECT media.id, media.dominant_type FROM scratchpad_media AS attached JOIN media_attachments AS media ON media.id = attached.media_id WHERE attached.item_id = note.id AND media.dominant_type IN ('image', 'video') ORDER BY attached.position LIMIT 1) AS picture ON true").
		Where("note.workspace_id = ?", query.WorkspaceID).
		Where(textsearch.Matches(textsearch.NoteText), query.Text)
	if err := between(q, "note.updated_at", query).Scan(ctx, &rows); err != nil {
		return nil, err
	}
	notes := make([]candidate, 0, len(rows))
	for _, row := range rows {
		notes = append(notes, candidate{
			Finding: Finding{
				Kind: KindNote, ID: row.ID, OccurredAt: row.UpdatedAt, MediaID: row.MediaID, MediaType: row.MediaType,
				Title: cmp.Or(firstLine(row.Text), firstLine(row.DraftText), firstLine(row.SourceExcerpt), row.SourceAuthor, row.SourceURL),
			},
			fields: []field{
				{text: row.Text, place: PlaceText},
				{text: row.DraftText, place: PlaceDraft, weight: 0.97},
				{text: row.SourceExcerpt, place: PlaceSource, weight: 0.95},
				{text: row.SourceAuthor, place: PlaceSource, weight: 0.95},
				{text: row.SourceURL, place: PlaceAddress, weight: 0.8},
			},
		})
	}
	return notes, nil
}

func (s *Service) links(ctx context.Context, _ Access, query Query) ([]candidate, error) {
	var rows []struct {
		ID          string    `bun:"id"`
		Title       string    `bun:"title"`
		Campaign    string    `bun:"campaign"`
		Address     string    `bun:"address"`
		Destination string    `bun:"destination"`
		Tags        []string  `bun:"tags,type:jsonb"`
		Status      string    `bun:"status"`
		Clicks      int64     `bun:"clicks"`
		CreatedAt   time.Time `bun:"created_at"`
	}
	q := s.db.NewSelect().TableExpr("tracked_links AS link").
		ColumnExpr("link.id, link.title, link.campaign, link.domain || '/' || link.slug AS address, link.destination, link.tags, link.status, link.created_at").
		Where("link.workspace_id = ?", query.WorkspaceID).
		Where(textsearch.Matches(textsearch.LinkText), query.Text)
	if err := between(q, "link.created_at", query).Scan(ctx, &rows); err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, nil
	}
	ids := make([]string, len(rows))
	for index := range rows {
		ids[index] = rows[index].ID
	}
	var totals []struct {
		LinkID string `bun:"link_id"`
		Clicks int64  `bun:"clicks"`
	}
	if err := s.db.NewSelect().Table("tracked_link_totals").Column("link_id", "clicks").Where("link_id IN (?)", bun.List(ids)).Scan(ctx, &totals); err != nil {
		return nil, err
	}
	clicks := map[string]int64{}
	for _, total := range totals {
		clicks[total.LinkID] = total.Clicks
	}
	links := make([]candidate, 0, len(rows))
	for _, row := range rows {
		links = append(links, candidate{
			Finding: Finding{
				Kind: KindLink, ID: row.ID, Title: cmp.Or(row.Title, row.Address), Status: row.Status, OccurredAt: row.CreatedAt,
				Link: &FindingLink{ShortURL: "https://" + row.Address, Destination: row.Destination, Clicks: clicks[row.ID]},
			},
			fields: []field{
				{text: row.Title, place: PlaceTitle},
				{text: row.Address, place: PlaceAddress},
				{text: row.Destination, place: PlaceAddress, weight: 0.9},
				{text: row.Campaign, place: PlaceTag, weight: 0.95},
				{text: strings.Join(row.Tags, ", "), place: PlaceTag, weight: 0.95},
			},
		})
	}
	return links, nil
}

func (s *Service) media(ctx context.Context, _ Access, query Query) ([]candidate, error) {
	var rows []struct {
		ID        string    `bun:"id"`
		Filename  string    `bun:"filename"`
		AltText   string    `bun:"alt_text"`
		Tags      string    `bun:"tags"`
		Type      string    `bun:"dominant_type"`
		CreatedAt time.Time `bun:"created_at"`
	}
	matches, args := textsearch.Library("media.id", query.WorkspaceID, query.Text)
	q := s.db.NewSelect().TableExpr("media_attachments AS media").
		ColumnExpr("media.id, COALESCE(media.original_filename, '') AS filename, COALESCE(media.alt_text, '') AS alt_text, media.dominant_type, media.created_at").
		ColumnExpr("COALESCE((SELECT string_agg(tag.name, ', ' ORDER BY tag.name) FROM media_tag_assignments AS assignment JOIN media_tags AS tag ON tag.id = assignment.tag_id WHERE assignment.media_id = media.id), '') AS tags").
		Where("media.workspace_id = ?", query.WorkspaceID).
		Where(medialifecycle.InLibrary).
		Where(matches, args...)
	if err := between(q, "media.created_at", query).Scan(ctx, &rows); err != nil {
		return nil, err
	}
	media := make([]candidate, 0, len(rows))
	for _, row := range rows {
		media = append(media, candidate{
			Finding: Finding{Kind: KindMedia, ID: row.ID, Title: row.Filename, OccurredAt: row.CreatedAt, MediaID: row.ID, MediaType: row.Type},
			fields: []field{
				{text: row.AltText, place: PlaceAltText},
				{text: row.Filename, place: PlaceName},
				{text: row.Tags, place: PlaceTag, weight: 0.95},
			},
		})
	}
	return media, nil
}

// accounts reads the workspace's few accounts and matches them here, because
// people also ask for them by the network's name.
func (s *Service) accounts(ctx context.Context, access Access, query Query) ([]candidate, error) {
	var rows []struct {
		ID        string    `bun:"id"`
		Alias     string    `bun:"alias"`
		Username  string    `bun:"username"`
		Platform  string    `bun:"platform"`
		AvatarURL string    `bun:"avatar_url"`
		CreatedAt time.Time `bun:"created_at"`
	}
	q := s.db.NewSelect().TableExpr("social_accounts AS account").
		ColumnExpr("account.id, account.alias, COALESCE(account.account_username, '') AS username, account.platform, COALESCE(account.account_avatar_url, '') AS avatar_url, account.created_at").
		Where("account.workspace_id = ? AND account.is_active", query.WorkspaceID)
	if query.Platform != "" {
		q = q.Where("account.platform = ?", query.Platform)
	}
	q = q.Where("?", externalapps.SeesAccount(access.Actor, "account.id"))
	if err := q.OrderExpr("account.created_at DESC").Limit(CandidateLimit).Scan(ctx, &rows); err != nil {
		return nil, err
	}
	terms := textsearch.Parse(query.Text)
	accounts := []candidate{}
	for _, row := range rows {
		network := capabilities.ProviderDisplayName(row.Platform)
		if terms.Find(join(row.Alias, row.Username, network)).Score == 0 {
			continue
		}
		accounts = append(accounts, candidate{
			Finding: Finding{Kind: KindAccount, ID: row.ID, Title: cmp.Or(row.Alias, row.Username), OccurredAt: row.CreatedAt, Platforms: []string{row.Platform}, AvatarURL: row.AvatarURL},
			fields:  []field{{text: join(row.Alias, row.Username), place: PlaceName}, {text: network, place: PlaceName, weight: 0.8, quiet: true}},
		})
	}
	return accounts, nil
}

func join(parts ...string) string {
	kept := make([]string, 0, len(parts))
	for _, part := range parts {
		if part = strings.TrimSpace(part); part != "" && !slices.Contains(kept, part) {
			kept = append(kept, part)
		}
	}
	return strings.Join(kept, " ")
}

const titleRunes = 120

func firstLine(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	line = strings.TrimSpace(line)
	if runes := []rune(line); len(runes) > titleRunes {
		return strings.TrimSpace(string(runes[:titleRunes])) + "…"
	}
	return line
}
