package search

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

var today = time.Date(2027, 1, 10, 12, 0, 0, 0, time.UTC)

type fixture struct {
	db      *bun.DB
	service *Service
	access  Access
	t       *testing.T
}

func newFixture(t *testing.T) *fixture {
	f := &fixture{db: testdb.New(t), access: Access{Edit: true}, t: t}
	f.service = New(f.db)
	f.service.now = func() time.Time { return today }
	f.exec(`INSERT INTO users (id, email, username, created_at) VALUES ('user', 'user@example.com', 'user', now())`)
	f.exec(`INSERT INTO organizations (id, name, created_by) VALUES ('org', 'Org', 'user')`)
	for _, workspace := range []string{"ws", "other"} {
		f.exec(`INSERT INTO workspaces (id, organization_id, name) VALUES (?, 'org', ?)`, workspace, workspace)
		for _, platform := range []string{"x", "linkedin"} {
			f.exec(`INSERT INTO social_accounts (id, workspace_id, slug, platform, account_id, account_username, access_token_encrypted, is_active) VALUES (?, ?, ?, ?, ?, ?, '', true)`,
				workspace+"-"+platform, workspace, workspace+platform, platform, workspace+platform, "Tejo Clay")
		}
	}
	return f
}

func (f *fixture) exec(query string, args ...any) {
	f.t.Helper()
	_, err := f.db.NewRaw(query, args...).Exec(f.t.Context())
	require.NoError(f.t, err)
}

// application installs an application that was given one account of "ws".
func (f *fixture) application(accountID string) workspaceaccess.ActorFacts {
	f.t.Helper()
	f.exec(`INSERT INTO external_applications (id, client_id, name, client_type, allowed_scopes) VALUES ('app', 'app', 'App', 'public', 'mcp:read')`)
	f.exec(`INSERT INTO external_app_installations (id, application_id, sponsor_user_id, scopes, token_family_id) VALUES ('installed', 'app', 'user', 'mcp:read', 'family')`)
	f.exec(`INSERT INTO external_app_workspace_grants (installation_id, workspace_id) VALUES ('installed', 'ws')`)
	f.exec(`INSERT INTO external_app_account_grants (installation_id, workspace_id, social_account_id) VALUES ('installed', 'ws', ?)`, accountID)
	return workspaceaccess.ActorFacts{UserID: "user", ExternalInstallationID: "installed"}
}

// post saves a published post whose text parts are its thread.
func (f *fixture) post(workspace, id string, daysAgo int, parts ...string) {
	f.t.Helper()
	at := today.AddDate(0, 0, -daysAgo)
	f.exec(`INSERT INTO publications (id, workspace_id, created_by, title, source_text, source_content, status, actual_run_at, created_at) VALUES (?, ?, 'user', ?, ?, '', 'published', ?, ?)`,
		id, workspace, firstLine(parts[0]), parts[0], at, at)
	f.exec(`INSERT INTO renditions (id, publication_id, social_account_id, target_key, platform, profile) VALUES (?, ?, ?, 'main', 'x', 'short_text')`, id+"-x", id, workspace+"-x")
	for index, part := range parts {
		f.exec(`INSERT INTO publication_segments (id, publication_id, position, body) VALUES (?, ?, ?, ?)`, fmt.Sprintf("%s-%d", id, index), id, index, part)
	}
}

func (f *fixture) search(query Query) Findings {
	f.t.Helper()
	if query.WorkspaceID == "" {
		query.WorkspaceID = "ws"
	}
	answer, err := f.service.Search(f.t.Context(), f.access, query)
	require.NoError(f.t, err)
	return answer
}

func (f *fixture) ids(query Query) []string {
	f.t.Helper()
	ids := []string{}
	for _, group := range f.search(query).Groups {
		for _, result := range group.Results {
			ids = append(ids, result.ID)
		}
	}
	return ids
}

func quote(result Finding) string {
	var out strings.Builder
	for _, span := range result.Excerpt {
		if span.Match {
			out.WriteString("[" + span.Text + "]")
		} else {
			out.WriteString(span.Text)
		}
	}
	return out.String()
}

func TestBetterMatchesComeFirst(t *testing.T) {
	f := newFixture(t)
	filler := strings.Repeat("something else entirely ", 10)
	f.post("ws", "beginning-of-a-word", 1, "Pricings compared for potters")
	f.post("ws", "deep", 1, filler+"and then our pricing")
	f.post("ws", "opening", 300, "Pricing is a promise. "+filler)
	f.post("ws", "opening-newer", 20, "Pricing is a habit. "+filler)
	f.post("ws", "exactly", 700, "Pricing")
	f.post("ws", "unrelated", 1, "Kiln opening")

	require.Equal(t, []string{"exactly", "opening-newer", "opening", "deep", "beginning-of-a-word"}, f.ids(Query{Text: "pricing"}))
	require.Equal(t, []string{"beginning-of-a-word", "deep", "opening-newer", "opening", "exactly"}, f.ids(Query{Text: "pricing", Sort: SortNewest}))

	f.post("ws", "words-apart", 1, "The cup of our dreams is blue")
	f.post("ws", "phrase", 400, "Every blue cup is different")
	require.Equal(t, []string{"phrase", "words-apart"}, f.ids(Query{Text: "blue cup"}))
}

func TestPostsMatchByThreadPartsAndByEachNetworksOwnText(t *testing.T) {
	f := newFixture(t)
	f.post("ws", "thread", 3, "Three things I learned", "First, celadon runs", "Second, wait a day")
	f.post("ws", "versions", 5, "New cups today")
	f.exec(`INSERT INTO renditions (id, publication_id, social_account_id, target_key, platform, profile, position) VALUES ('versions-li', 'versions', 'ws-linkedin', 'main', 'linkedin', 'short_text', 1)`)
	f.exec(`INSERT INTO rendition_segments (id, rendition_id, publication_segment_id, body, body_override) VALUES ('versions-li-0', 'versions-li', 'versions-0', 'The economics of a small celadon batch', 'The economics of a small celadon batch')`)

	results := f.search(Query{Text: "celadon"}).Groups[0].Results
	require.Len(t, results, 2)
	require.Equal(t, "thread", results[0].ID)
	require.Equal(t, PlaceThread, results[0].Place)
	require.Equal(t, 2, results[0].Part)
	require.Equal(t, "First, [celadon] runs", quote(results[0]))
	require.Equal(t, "Three things I learned", results[0].Title)
	require.Equal(t, PlaceVersion, results[1].Place)
	require.Equal(t, "linkedin", results[1].Version)
	require.Equal(t, []string{"x", "linkedin"}, results[1].Platforms)

	f.exec(`UPDATE rendition_segments SET settings_json = '{"first_comment":"Glaze recipe below"}' WHERE id = 'versions-li-0'`)
	results = f.search(Query{Text: "recipe"}).Groups[0].Results
	require.Len(t, results, 1)
	require.Equal(t, PlaceVersion, results[0].Place, "the first comment belongs to the version it goes under")

	// An application granted only the X account does not learn what LinkedIn got.
	f.access.Actor = f.application("ws-x")
	require.Empty(t, f.ids(Query{Text: "recipe"}))
	require.Equal(t, []string{"thread"}, f.ids(Query{Text: "celadon"}))
	found := f.search(Query{Text: "cups"}).Groups[0].Results[0]
	require.Equal(t, []string{"x"}, found.Platforms)
}

func TestEveryKindIsFoundAndOtherWorkspacesNeverAre(t *testing.T) {
	f := newFixture(t)
	for _, ws := range []string{"ws", "other"} {
		f.post(ws, ws+"-post", 1, "Celadon cups")
		f.exec(`INSERT INTO engagement_items (id, workspace_id, social_account_id, platform, remote_id, author_name, author_handle, body, last_seen_at, remote_created_at) VALUES (?, ?, ?, 'x', ?, 'Clara Nunes', 'clara', ?, now(), ?)`, ws+"-comment", ws, ws+"-x", ws+"r", "Is the celadon food safe?", today)
		f.exec(`INSERT INTO conversations (id, workspace_id, social_account_id, platform, remote_conversation_id, counterpart_name, last_message_at) VALUES (?, ?, ?, 'x', ?, 'Rui Fonseca', ?)`, ws+"-talk", ws, ws+"-x", ws+"c", today)
		f.exec(`INSERT INTO direct_messages (id, workspace_id, conversation_id, direction, body, remote_created_at) VALUES (?, ?, ?, 'outbound', 'The celadon one is yours', ?)`, ws+"-direct", ws, ws+"-talk", today)
		f.exec(`INSERT INTO scratchpad_items (id, workspace_id, text, source_url, source_author, source_excerpt, draft_text) VALUES (?, ?, 'Try celadon over iron', '', '', '', '')`, ws+"-note", ws)
		f.exec(`INSERT INTO tracked_link_addresses (domain, slug) VALUES ('go.example', ?)`, ws)
		f.exec(`INSERT INTO tracked_links (id, workspace_id, domain, slug, destination, created_by) VALUES (?, ?, 'go.example', ?, 'https://shop.example/celadon-cups', 'user')`, ws+"-link", ws, ws)
		f.exec(`INSERT INTO media_attachments (id, workspace_id, file_path, original_filename, alt_text, dominant_type) VALUES (?, ?, 'f', 'celadon_cup.jpg', '', 'image')`, ws+"-media", ws)
	}
	f.exec(`INSERT INTO media_attachments (id, workspace_id, file_path, original_filename, dominant_type, trashed_at) VALUES ('binned', 'ws', 'f', 'celadon.jpg', 'image', now())`)
	f.exec(`INSERT INTO media_attachments (id, workspace_id, file_path, original_filename, dominant_type) VALUES ('tagged', 'ws', 'f', 'IMG_1.jpg', 'image')`)
	f.exec(`INSERT INTO media_tags (id, workspace_id, name, normalized_name) VALUES ('tag', 'ws', 'Celadon', 'celadon')`)
	f.exec(`INSERT INTO media_tag_assignments (tag_id, media_id) VALUES ('tag', 'tagged')`)

	require.ElementsMatch(t, []string{"ws-post", "ws-comment", "ws-direct", "ws-note", "ws-link", "ws-media", "tagged"}, f.ids(Query{Text: "celadon"}))
	require.ElementsMatch(t, []string{"ws-note", "ws-link"}, f.ids(Query{Text: "celadon", Kinds: []Kind{KindNote, KindLink}}))
	require.ElementsMatch(t, []string{"ws-post", "ws-comment", "ws-direct"}, f.ids(Query{Text: "celadon", Platform: "x"}))
	require.Empty(t, f.ids(Query{Text: "celadon", Platform: "linkedin"}))
	require.ElementsMatch(t, []string{"ws-linkedin"}, f.ids(Query{Text: "linkedin"}))
	require.Equal(t, []string{"ws-post"}, f.ids(Query{Text: "celadon", Kinds: []Kind{KindPost, KindMessage}, Before: today.Add(-time.Hour)}))

	// A person is found by name, and their message is what gets quoted.
	person := f.search(Query{Text: "nunes"}).Groups[0].Results[0]
	require.Equal(t, "ws-comment", person.ID)
	require.Equal(t, PlacePerson, person.Place)
	require.Equal(t, "Is the celadon food safe?", quote(person))
	require.Equal(t, []string{"ws-talk"}, f.ids(Query{Text: "rui"}))

	// Letters inside a name count too, as they do in the Media library and the inbox.
	require.Equal(t, []string{"ws-media"}, f.ids(Query{Text: "ladon_cu"}))
	require.Equal(t, []string{"ws-comment"}, f.ids(Query{Text: "unes"}))

	// Notes belong to editors.
	f.access.Edit = false
	require.NotContains(t, f.ids(Query{Text: "celadon"}), "ws-note")
	// An application sees only its accounts, and no notes at all.
	f.access = Access{Edit: true, Actor: f.application("ws-linkedin")}
	require.Empty(t, f.ids(Query{Text: "celadon", Kinds: []Kind{KindMessage, KindNote}}))
	require.Equal(t, []string{"ws-linkedin"}, f.ids(Query{Text: "tejo"}))
}

func TestCloseWordsAnswerOnlyWhenNothingElseDoes(t *testing.T) {
	f := newFixture(t)
	f.post("ws", "prices", 1, "New prices from May")
	answer := f.search(Query{Text: "pricing"})
	require.True(t, answer.Close)
	require.Equal(t, "New [pric]es from May", quote(answer.Groups[0].Results[0]))

	f.post("ws", "pricing", 900, "On pricing handmade things")
	answer = f.search(Query{Text: "pricing"})
	require.False(t, answer.Close)
	require.Equal(t, []string{"pricing"}, f.ids(Query{Text: "pricing"}))
	require.Empty(t, f.search(Query{Text: "zzz"}).Groups)
	require.Empty(t, f.search(Query{Text: "!!!"}).Groups)
}

func TestACommonWordIsAnsweredFromTheNewest(t *testing.T) {
	f := newFixture(t)
	f.exec(`INSERT INTO publications (id, workspace_id, created_by, title, source_text, source_content, status, actual_run_at)
		SELECT 'p' || n, 'ws', 'user', '', 'Launch ' || n, '', 'published', ?::timestamptz - n * interval '1 day' FROM generate_series(1, 260) AS n`, today)
	group := f.search(Query{Text: "launch", Limit: 3}).Groups[0]
	require.True(t, group.More)
	require.Equal(t, CandidateLimit, group.Total)
	require.Len(t, group.Results, 3)
	require.Equal(t, "p1", group.Results[0].ID)
}
