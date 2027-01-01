package people

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// now is a Tuesday noon in Lisbon.
var now = time.Date(2026, 10, 20, 11, 0, 0, 0, time.UTC)

func daysAgo(days int) time.Time { return now.AddDate(0, 0, -days) }

type inbox struct {
	*Service
	db   *bun.DB
	next int
}

func insert(t *testing.T, db *bun.DB, rows ...any) {
	t.Helper()
	for _, row := range rows {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
}

// newInbox has two Bluesky accounts and two Mastodon servers in workspace w,
// one Bluesky account in workspace other, and one member per role.
func newInbox(t *testing.T) *inbox {
	t.Helper()
	db := testdb.New(t)
	insert(t, db, &models.User{ID: "admin", Email: "admin@example.test", PasswordHash: "hash", DisplayName: "Ana"},
		&models.Organization{ID: "o", Name: "Org", CreatedByID: "admin"},
		&models.Workspace{ID: "w", Name: "Workspace", OrganizationID: "o", Timezone: "Europe/Lisbon"},
		&models.Workspace{ID: "other", Name: "Other", OrganizationID: "o"})
	for _, role := range []string{models.WorkspaceRoleAdmin, models.WorkspaceRoleEditor, models.WorkspaceRoleApprover, models.WorkspaceRoleViewer} {
		if role != "admin" {
			insert(t, db, &models.User{ID: role, Email: role + "@example.test", PasswordHash: "hash"})
		}
		insert(t, db, &models.WorkspaceMember{WorkspaceID: "w", UserID: role, Role: role, Status: models.WorkspaceMemberStatusActive})
	}
	insert(t, db, &models.User{ID: "neighbour", Email: "neighbour@example.test", PasswordHash: "hash"},
		&models.WorkspaceMember{WorkspaceID: "other", UserID: "neighbour", Role: "admin", Status: models.WorkspaceMemberStatusActive})
	account := func(id, workspace, platform, handle, server string) {
		insert(t, db, &models.SocialAccount{ID: id, WorkspaceID: workspace, Platform: platform, AccountID: "id-" + id, AccountUsername: handle, Slug: id, InstanceURL: server, AccessTokenEnc: []byte("token"), IsActive: true})
	}
	account("shop", "w", "bluesky", "shop", "")
	account("studio", "w", "bluesky", "@Studio", "")
	for _, closed := range []string{"facebook", "instagram", "threads", "linkedin", "tiktok", "x", "youtube"} {
		account(closed, "w", closed, "shop", "")
	}
	account("social", "w", "mastodon", "shop", "https://social.example")
	account("art", "w", "mastodon", "shop", "https://art.example")
	account("theirs", "other", "bluesky", "theirs", "")
	service := New(db, nil)
	service.now = func() time.Time { return now }
	return &inbox{Service: service, db: db}
}

// comment stores one item by an author and returns its id.
func (i *inbox) comment(t *testing.T, account, author string, at time.Time, change func(*models.EngagementItem)) string {
	t.Helper()
	i.next++
	var owner models.SocialAccount
	require.NoError(t, i.db.NewSelect().Model(&owner).Where("id = ?", account).Scan(t.Context()))
	item := models.EngagementItem{
		ID: fmt.Sprintf("item-%02d", i.next), WorkspaceID: owner.WorkspaceID, SocialAccountID: account, Platform: owner.Platform, RemoteID: fmt.Sprintf("remote-%02d", i.next),
		Kind: "comment", AuthorRemoteID: author, AuthorName: author, AuthorHandle: author, Body: fmt.Sprintf("words %02d", i.next),
		CanReply: true, SubjectJSON: "{}", AttachmentsJSON: "[]", RemoteCreatedAt: at, LastSeenAt: now, CreatedAt: now, UpdatedAt: now,
	}
	if change != nil {
		change(&item)
	}
	insert(t, i.db, &item)
	return item.ID
}

func (i *inbox) conversation(t *testing.T, account, counterpart string, unread int, messages ...models.DirectMessage) {
	t.Helper()
	const id = "dm"
	insert(t, i.db, &models.Conversation{ID: id, WorkspaceID: "w", SocialAccountID: account, Platform: "bluesky", RemoteConversationID: id, CounterpartRemoteID: counterpart, CounterpartName: counterpart, UnreadCount: unread})
	for index := range messages {
		message := messages[index]
		_, err := i.db.NewUpdate().Table("conversations").Set("last_message_at = ?", message.RemoteCreatedAt).Where("id = ?", id).Exec(t.Context())
		require.NoError(t, err)
		message.ID, message.WorkspaceID, message.ConversationID = fmt.Sprintf("%s-%d", id, index), "w", id
		message.RemoteMessageID, message.AttachmentsJSON = message.ID, "[]"
		insert(t, i.db, &message)
	}
}

func received(at time.Time) models.DirectMessage {
	return models.DirectMessage{Direction: "inbound", Body: "hello", SendStatus: "received", RemoteCreatedAt: at}
}

func sent(at time.Time, status string) models.DirectMessage {
	return models.DirectMessage{Direction: "outbound", Body: "our words", SendStatus: status, RemoteCreatedAt: at}
}

func as(user string) workspaceaccess.ActorFacts { return workspaceaccess.ActorFacts{UserID: user} }

func (i *inbox) who(t *testing.T, itemID string) *Person {
	t.Helper()
	person, err := i.Of(t.Context(), as("viewer"), "w", itemID, "")
	require.NoError(t, err)
	return person
}

func TestPersonCountsWhatIsStillThere(t *testing.T) {
	t.Parallel()
	in := newInbox(t)
	same := func(item *models.EngagementItem) { item.NativeRemoteID = "one-comment" }
	in.comment(t, "shop", "marta", daysAgo(60), func(item *models.EngagementItem) { item.RepliedAt = daysAgo(58) })
	in.comment(t, "shop", "marta", daysAgo(40), same)
	in.comment(t, "studio", "marta", daysAgo(40), same)
	in.comment(t, "studio", "marta", daysAgo(30), func(item *models.EngagementItem) { item.Kind = "mention" })
	in.comment(t, "shop", "marta", daysAgo(90), func(item *models.EngagementItem) { item.Hidden = true })
	in.comment(t, "shop", "marta", daysAgo(80), func(item *models.EngagementItem) { item.DeletedAt = now })
	in.comment(t, "theirs", "marta", daysAgo(200), nil)
	in.conversation(t, "shop", "marta", 1, received(daysAgo(20)), sent(daysAgo(19), "sent"), sent(daysAgo(2), "failed"), received(daysAgo(10)))
	latest := in.comment(t, "shop", "marta", daysAgo(1), func(item *models.EngagementItem) { item.AuthorHandle, item.AuthorName = "marta.new", "Marta New" })

	person := in.who(t, latest)
	require.Equal(t, 3, person.Comments, "one comment seen by two accounts counts once, and hidden and deleted ones do not count")
	require.Equal(t, 1, person.Mentions)
	require.Equal(t, 2, person.Messages)
	require.Equal(t, "Marta New", person.Name, "the name and handle follow the latest activity")
	require.Equal(t, "marta.new", person.Handle)
	require.True(t, person.FirstAt.Equal(daysAgo(60)))
	require.True(t, person.LastAt.Equal(daysAgo(1)))
	require.True(t, person.LastAnsweredAt.Equal(daysAgo(19)), "a message that failed is not an answer")
	require.False(t, person.FirstTime)

	fromMessages, err := in.Of(t.Context(), as("viewer"), "w", "", "dm")
	require.NoError(t, err)
	require.Equal(t, person, fromMessages)
}

func TestMessagesAreNotCountedWhileOlderOnesMayExist(t *testing.T) {
	t.Parallel()
	in := newInbox(t)
	in.readsHistory = func(context.Context, models.SocialAccount) bool { return true }
	in.conversation(t, "shop", "marta", 1, received(daysAgo(3)))
	person, err := in.Of(t.Context(), as("viewer"), "w", "", "dm")
	require.NoError(t, err)
	require.Zero(t, person.Messages)
	require.Nil(t, person.FirstAt)

	_, err = in.db.NewRaw("INSERT INTO message_history_checkpoints (conversation_id, complete) VALUES ('dm', true)").Exec(t.Context())
	require.NoError(t, err)
	person, err = in.Of(t.Context(), as("viewer"), "w", "", "dm")
	require.NoError(t, err)
	require.Equal(t, 1, person.Messages)
	require.True(t, person.FirstAt.Equal(daysAgo(3)))
}

func TestFirstTimeNeedsAnAccountThatWasAlreadyListening(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		seed  func(*testing.T, *inbox)
		first bool
	}{
		"nobody wrote before on a new connection": {func(*testing.T, *inbox) {}, false},
		"the account has listened for a month":    {func(t *testing.T, in *inbox) { in.comment(t, "shop", "someone", daysAgo(31), nil) }, true},
		"only another account has listened":       {func(t *testing.T, in *inbox) { in.comment(t, "studio", "someone", daysAgo(31), nil) }, false},
		"three comments in one visit": {func(t *testing.T, in *inbox) {
			in.comment(t, "shop", "someone", daysAgo(31), nil)
			in.comment(t, "shop", "new", daysAgo(1).Add(-3*time.Hour), nil)
			in.comment(t, "shop", "new", daysAgo(1).Add(-2*time.Hour), nil)
		}, true},
		"an earlier comment was hidden": {func(t *testing.T, in *inbox) {
			in.comment(t, "shop", "someone", daysAgo(31), nil)
			in.comment(t, "shop", "new", daysAgo(9), func(item *models.EngagementItem) { item.Hidden = true })
		}, false},
		"an earlier comment on our other account": {func(t *testing.T, in *inbox) {
			in.comment(t, "shop", "someone", daysAgo(31), nil)
			in.comment(t, "studio", "new", daysAgo(9), nil)
		}, false},
		"we wrote to them before": {func(t *testing.T, in *inbox) {
			in.comment(t, "shop", "someone", daysAgo(31), nil)
			in.conversation(t, "shop", "new", 0, sent(daysAgo(5), "sent"))
		}, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			in := newInbox(t)
			test.seed(t, in)
			require.Equal(t, test.first, in.who(t, in.comment(t, "shop", "new", daysAgo(1), nil)).FirstTime)
		})
	}
}

func TestNobodyIsAPersonWhenItCannotBeKnown(t *testing.T) {
	t.Parallel()
	in := newInbox(t)
	require.Nil(t, in.who(t, in.comment(t, "shop", "", daysAgo(1), nil)), "an anonymous author")
	for _, closed := range []string{"facebook", "instagram", "threads", "linkedin", "tiktok", "x", "youtube"} {
		in.comment(t, closed, "viewer", daysAgo(2), nil)
		require.Nil(t, in.who(t, in.comment(t, closed, "viewer", daysAgo(1), nil)), "%s does not allow records about a person", closed)
	}
	regulars, err := in.Regulars(t.Context(), as("viewer"), "w", 0)
	require.NoError(t, err)
	require.Empty(t, regulars, "nobody on a closed network is a regular")
	require.Nil(t, in.who(t, in.comment(t, "shop", "id-studio", daysAgo(1), nil)), "our other account, by id")
	require.Nil(t, in.who(t, in.comment(t, "shop", "page-scoped", daysAgo(1), func(item *models.EngagementItem) { item.AuthorHandle = "studio" })), "our other account, by handle")
	require.Nil(t, in.who(t, in.comment(t, "shop", "someone", daysAgo(1), func(item *models.EngagementItem) { item.IsOurs = true })))

	first := in.comment(t, "social", "7", daysAgo(3), nil)
	in.comment(t, "art", "7", daysAgo(2), nil)
	require.Equal(t, 1, in.who(t, first).Comments, "ids on two servers name two people")
}

func TestHistoryPlacesAnswersWithWhatTheyAnswer(t *testing.T) {
	t.Parallel()
	in := newInbox(t)
	oldest := in.comment(t, "shop", "marta", daysAgo(9), func(item *models.EngagementItem) {
		item.RepliedAt, item.ReplyText = daysAgo(8), "It ships Monday."
	})
	hidden := in.comment(t, "shop", "marta", daysAgo(7), func(item *models.EngagementItem) { item.Hidden = true })
	in.comment(t, "shop", "marta", daysAgo(6), func(item *models.EngagementItem) { item.DeletedAt = now })
	threaded := in.comment(t, "shop", "marta", daysAgo(5), func(item *models.EngagementItem) { item.RepliedAt = daysAgo(4) })
	in.comment(t, "shop", "id-shop", daysAgo(4), func(item *models.EngagementItem) {
		item.IsOurs, item.ParentRemoteID, item.Body = true, "remote-04", "Thank you!"
	})
	in.comment(t, "theirs", "marta", daysAgo(1), nil)
	in.conversation(t, "shop", "marta", 0, received(daysAgo(3)), sent(daysAgo(2), "sent"), sent(daysAgo(1), "failed"))

	person := in.who(t, oldest)
	history, err := in.History(t.Context(), as("viewer"), "w", person.ID, "")
	require.NoError(t, err)
	ids := make([]string, 0, len(history.Items))
	for _, moment := range history.Items {
		ids = append(ids, moment.ID)
	}
	require.Equal(t, []string{"dm-1", "dm-0", threaded, hidden, oldest}, ids)
	require.True(t, history.Items[0].Own)
	require.Equal(t, "dm", history.Items[0].ConversationID)
	require.Equal(t, "Thank you!", history.Items[2].Answer.Text)
	require.True(t, history.Items[3].Hidden)
	require.Nil(t, history.Items[3].Answer)
	require.Equal(t, "It ships Monday.", history.Items[4].Answer.Text)
	require.True(t, history.Items[4].Answer.At.Equal(daysAgo(8)))
	require.Empty(t, history.NextCursor)
}

func TestHistoryPagesMeetWithoutRepeating(t *testing.T) {
	t.Parallel()
	in := newInbox(t)
	last := ""
	for index := range historyPage + 3 {
		// Two at a time, so a page ends between two of the same moment.
		last = in.comment(t, "shop", "marta", daysAgo(index/2), nil)
	}
	person, seen := in.who(t, last), map[string]bool{}
	first, err := in.History(t.Context(), as("viewer"), "w", person.ID, "")
	require.NoError(t, err)
	require.Len(t, first.Items, historyPage)
	second, err := in.History(t.Context(), as("viewer"), "w", person.ID, first.NextCursor)
	require.NoError(t, err)
	require.Len(t, second.Items, 3)
	for _, moment := range append(first.Items, second.Items...) {
		require.False(t, seen[moment.ID])
		seen[moment.ID] = true
	}
	require.Empty(t, second.NextCursor)
	_, err = in.History(t.Context(), as("viewer"), "w", person.ID, "nonsense")
	require.ErrorIs(t, err, ErrInvalid)
}

func TestRegularsCountDaysNotWords(t *testing.T) {
	t.Parallel()
	in := newInbox(t)
	for range 6 {
		in.comment(t, "shop", "one-evening", daysAgo(2), nil)
	}
	for _, days := range []int{3, 10, 20} {
		in.comment(t, "shop", "marta", daysAgo(days), func(item *models.EngagementItem) { item.RepliedAt = now })
		in.comment(t, "shop", "id-studio", daysAgo(days), nil)
		in.comment(t, "instagram", "viewer", daysAgo(days), nil)
		in.comment(t, "theirs", "stranger", daysAgo(days), nil)
	}
	in.comment(t, "shop", "marta", daysAgo(200), func(item *models.EngagementItem) { item.ReadAt = now })
	waiting := in.comment(t, "shop", "rui", daysAgo(5), nil)
	in.comment(t, "shop", "rui", daysAgo(4), nil)
	in.conversation(t, "studio", "leonor", 1, received(daysAgo(6)), received(daysAgo(1)))
	in.comment(t, "shop", "gone", daysAgo(5), func(item *models.EngagementItem) { item.DeletedAt = now })
	in.comment(t, "shop", "gone", daysAgo(4), nil)
	// 23:30 and 00:30 in Lisbon are two days there, and one day in UTC.
	in.comment(t, "shop", "night", time.Date(2026, 10, 14, 22, 30, 0, 0, time.UTC), func(item *models.EngagementItem) { item.CanReply = false })
	in.comment(t, "shop", "night", time.Date(2026, 10, 14, 23, 30, 0, 0, time.UTC), func(item *models.EngagementItem) { item.CanReply = false })

	regulars, err := in.Regulars(t.Context(), as("viewer"), "w", 30)
	require.NoError(t, err)
	type line struct {
		name    string
		days    int
		waiting *Waiting
	}
	lines := make([]line, 0, len(regulars))
	for _, regular := range regulars {
		lines = append(lines, line{regular.Name, regular.Days, regular.Waiting})
	}
	require.Equal(t, []line{
		{"marta", 3, nil}, {"leonor", 2, &Waiting{ConversationID: "dm"}}, {"rui", 2, &Waiting{ItemID: waiting}}, {"night", 2, nil},
	}, lines)
	require.True(t, regulars[0].FirstAt.Equal(daysAgo(200)), "since when is about all of it, not the period")
	require.Equal(t, 4, regulars[0].Comments)

	ever, err := in.Regulars(t.Context(), as("viewer"), "w", 0)
	require.NoError(t, err)
	require.Equal(t, 4, ever[0].Days)
}

func TestNoteIsOneLineEditorsKeepTogether(t *testing.T) {
	t.Parallel()
	in := newInbox(t)
	item := in.comment(t, "shop", "marta", daysAgo(1), nil)
	person := in.who(t, item)
	require.Nil(t, person.Note)
	write := func(user, text string, expected int) (*Note, error) {
		return in.SetNote(t.Context(), as(user), "w", person.ID, text, expected)
	}
	for _, user := range []string{"viewer", "approver", "neighbour"} {
		_, err := write(user, "Buys for a school", 0)
		require.ErrorIs(t, err, ErrForbidden, user)
	}
	note, err := write("admin", "  Buys for\na school ", 0)
	require.NoError(t, err)
	require.Equal(t, "Buys for a school", note.Text)
	require.Equal(t, "Ana", note.UpdatedBy)
	require.Equal(t, note.Text, in.who(t, item).Note.Text)

	_, err = write("editor", "Someone else's line", 0)
	require.ErrorIs(t, err, ErrConflict, "the editor had not seen Ana's note")
	note, err = write("editor", "Buys for two schools", note.Revision)
	require.NoError(t, err)
	require.Equal(t, 2, note.Revision)
	_, err = write("admin", "", 1)
	require.ErrorIs(t, err, ErrConflict)
	_, err = write("admin", strings.Repeat("ã", NoteLimit+1), 2)
	require.ErrorIs(t, err, ErrInvalid)
	note, err = write("admin", "", 2)
	require.NoError(t, err)
	require.Nil(t, note)
	require.Nil(t, in.who(t, item).Note)
}

func TestPeopleStayInTheirWorkspace(t *testing.T) {
	t.Parallel()
	in := newInbox(t)
	theirs := in.comment(t, "theirs", "marta", daysAgo(1), nil)
	stranger := identity{Platform: "bluesky", RemoteID: "marta"}.key()

	_, err := in.Of(t.Context(), as("neighbour"), "w", theirs, "")
	require.ErrorIs(t, err, ErrForbidden)
	_, err = in.Of(t.Context(), as("admin"), "w", theirs, "")
	require.ErrorIs(t, err, ErrNotFound)
	_, err = in.SetNote(t.Context(), as("admin"), "w", stranger, "Never wrote here", 0)
	require.ErrorIs(t, err, ErrNotFound)
	history, err := in.History(t.Context(), as("admin"), "w", stranger, "")
	require.NoError(t, err)
	require.Empty(t, history.Items)
	_, err = in.History(t.Context(), as("neighbour"), "w", stranger, "")
	require.ErrorIs(t, err, ErrForbidden)
	_, err = in.Regulars(t.Context(), as("neighbour"), "w", 30)
	require.ErrorIs(t, err, ErrForbidden)

	_, err = in.SetNote(t.Context(), as("neighbour"), "other", stranger, "A neighbour's note", 0)
	require.NoError(t, err)
	require.Nil(t, in.who(t, in.comment(t, "shop", "marta", daysAgo(1), nil)).Note)
	_, err = in.db.NewDelete().Model((*models.Workspace)(nil)).Where("id = 'other'").Exec(t.Context())
	require.NoError(t, err)
	left, err := in.db.NewSelect().Table("person_notes").Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, left, "a note goes with its workspace")
}
