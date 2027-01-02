package engagement

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// namelessProvider lists comments the way LinkedIn does: with only the id of
// who wrote them.
type namelessProvider struct {
	moderationProvider
	comments []platform.Comment
	people   map[string]platform.PersonProfile
	err      error
	asked    [][]string
}

func (p *namelessProvider) ListComments(context.Context, string, string, string) ([]platform.Comment, error) {
	return p.comments, nil
}

func (p *namelessProvider) ReadPeople(_ context.Context, _ string, ids []string) (map[string]platform.PersonProfile, error) {
	p.asked = append(p.asked, slices.Sorted(slices.Values(ids)))
	return p.people, p.err
}

const (
	ana  = "urn:li:person:ana"
	rui  = "urn:li:person:rui"
	page = "urn:li:organization:1337"
)

func linkedInComment(id, author string) platform.Comment {
	return platform.Comment{ID: id, AuthorID: author, Text: "What time do you open?", CreatedAt: "2026-12-01T10:00:00Z", CanReply: true}
}

func linkedInInbox(t *testing.T, provider *namelessProvider) *Service {
	t.Helper()
	s := admissionTestService(t)
	s.tokenSource = moderationTokens{}
	s.notifications = notifications.NewService(s.db)
	s.notifications.AskForNames = s.AskForNames
	platformtest.Add(&s.Adapters, "linkedin", provider)
	now := time.Now().UTC().Truncate(time.Second)
	s.now = func() time.Time { return now }
	for _, statement := range []string{
		"DELETE FROM engagement_items",
		"UPDATE social_accounts SET platform = 'linkedin'",
		"UPDATE renditions SET platform = 'linkedin', external_id = 'urn:li:share:1'",
	} {
		_, err := s.db.ExecContext(t.Context(), statement)
		require.NoError(t, err)
	}
	require.NoError(t, s.syncEngagement(t.Context(), "r"))
	return s
}

func (s *Service) after(d time.Duration) {
	now := s.now().Add(d)
	s.now = func() time.Time { return now }
}

// shownNames reads the Inbox, as opening it does.
func shownNames(t *testing.T, s *Service) map[string]string {
	t.Helper()
	page, err := s.ListEngagement(t.Context(), Actor{UserID: "u"}, Query{WorkspaceID: "w", Limit: 50})
	require.NoError(t, err)
	names := map[string]string{}
	for _, item := range page.Items {
		names[item.RemoteID] = item.AuthorName
	}
	return names
}

func runNameJobs(t *testing.T, s *Service) int {
	t.Helper()
	var jobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&jobs).Where("type = ? AND status = 'pending'", jobregistry.TypeEngagementNames).Scan(t.Context()))
	for _, job := range jobs {
		require.NoError(t, s.HandleJob(t.Context(), job.Type, job.Payload))
		_, err := s.db.NewUpdate().Model((*models.Job)(nil)).Set("status = 'completed'").Where("id = ?", job.ID).Exec(t.Context())
		require.NoError(t, err)
	}
	return len(jobs)
}

func inboxAnnouncements(t *testing.T, db *bun.DB) int {
	t.Helper()
	count, err := db.NewSelect().Table("inbox_changes").Count(t.Context())
	require.NoError(t, err)
	return int(count)
}

func TestInboxNamesPeopleAfterShowingTheirComments(t *testing.T) {
	t.Parallel()
	provider := &namelessProvider{
		comments: []platform.Comment{linkedInComment("1", ana), linkedInComment("2", ana), linkedInComment("3", page), linkedInComment("4", rui)},
		people: map[string]platform.PersonProfile{
			ana:  {Name: "Ana Ribeiro", Handle: "ana-ribeiro", AvatarURL: "https://media.licdn.example/ana.jpg"},
			page: {Name: "Kiln Studio", Handle: "kiln-studio", AvatarURL: "https://media.licdn.example/kiln.png"},
		},
	}
	s := linkedInInbox(t, provider)
	require.Empty(t, provider.asked, "collecting comments asks for nobody")

	require.Equal(t, map[string]string{"1": "", "2": "", "3": "", "4": ""}, shownNames(t, s))
	require.Empty(t, provider.asked, "a page read never waits for the network")
	shownNames(t, s)
	announced := inboxAnnouncements(t, s.db)
	require.Equal(t, 1, runNameJobs(t, s), "two reads before the answer are one request")
	require.Equal(t, [][]string{{page, ana, rui}}, provider.asked)
	require.Equal(t, announced+3, inboxAnnouncements(t, s.db), "open pages hear about the three comments that got a name")

	named := map[string]string{"1": "Ana Ribeiro", "2": "Ana Ribeiro", "3": "Kiln Studio", "4": ""}
	require.Equal(t, named, shownNames(t, s))
	var first models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&first).Where("remote_id = '1'").Scan(t.Context()))
	require.Equal(t, "ana-ribeiro", first.AuthorHandle)
	require.Equal(t, "https://media.licdn.example/ana.jpg", first.AuthorAvatarURL)
	require.Zero(t, runNameJobs(t, s), "someone LinkedIn does not show is not asked for again that day")

	// Reading the comments again brings no names, and takes none away.
	s.after(2 * time.Hour)
	provider.comments = append(provider.comments, linkedInComment("5", ana))
	require.NoError(t, s.syncEngagement(t.Context(), "r"))
	named["5"] = ""
	require.Equal(t, named, shownNames(t, s))
	require.Equal(t, 1, runNameJobs(t, s))
	named["5"] = "Ana Ribeiro"
	require.Equal(t, named, shownNames(t, s))
	require.Len(t, provider.asked, 1, "a name another comment shows is not asked for again")
}

func TestInboxKeepsCommentsWhenNamesAreRefused(t *testing.T) {
	t.Parallel()
	provider := &namelessProvider{comments: []platform.Comment{linkedInComment("1", ana)}, err: &platform.HTTPError{StatusCode: 403}}
	s := linkedInInbox(t, provider)
	require.Equal(t, map[string]string{"1": ""}, shownNames(t, s))
	require.Equal(t, 1, runNameJobs(t, s))
	require.Equal(t, map[string]string{"1": ""}, shownNames(t, s))
	require.Zero(t, runNameJobs(t, s))

	s.after(namesRetry + time.Minute)
	provider.err, provider.people = nil, map[string]platform.PersonProfile{ana: {Name: "Ana Ribeiro"}}
	shownNames(t, s)
	require.Equal(t, 1, runNameJobs(t, s))
	require.Equal(t, map[string]string{"1": "Ana Ribeiro"}, shownNames(t, s))
}

func TestInboxForgetsLinkedInNamesWithinADay(t *testing.T) {
	t.Parallel()
	provider := &namelessProvider{
		comments: []platform.Comment{linkedInComment("1", ana)},
		people:   map[string]platform.PersonProfile{ana: {Name: "Ana Ribeiro", Handle: "ana-ribeiro", AvatarURL: "https://media.licdn.example/ana.jpg"}},
	}
	s := linkedInInbox(t, provider)
	shownNames(t, s)
	runNameJobs(t, s)
	bell := func() *models.NotificationSubject {
		page, err := s.notifications.List(t.Context(), "u", "w", "", "", 10)
		require.NoError(t, err)
		require.Len(t, page.Items, 1)
		require.NotContains(t, page.Items[0].PayloadJSON, "Ana")
		return page.Items[0].Subject
	}
	require.Equal(t, "Ana Ribeiro", bell().Person)

	// Collecting the comment again is no new answer about its author.
	s.after(12 * time.Hour)
	require.NoError(t, s.syncEngagement(t.Context(), "r"))
	require.Equal(t, map[string]string{"1": "Ana Ribeiro"}, shownNames(t, s))

	s.after(11*time.Hour + time.Minute)
	require.NoError(t, dataretention.PurgeLinkedInNames(t.Context(), s.db, s.now(), ""))
	var item models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&item).Scan(t.Context()))
	require.Empty(t, item.AuthorName+item.AuthorHandle+item.AuthorAvatarURL)
	require.Equal(t, "What time do you open?", item.Body)
	require.Empty(t, bell().Person)
	require.Equal(t, 1, runNameJobs(t, s), "the bell asks for the people it shows")
	require.Equal(t, "Ana Ribeiro", bell().Person)
}

func TestNamesAreNotAskedForWithoutCollection(t *testing.T) {
	t.Parallel()
	provider := &namelessProvider{comments: []platform.Comment{linkedInComment("1", ana)}, err: errors.New("unexpected")}
	s := linkedInInbox(t, provider)
	s.featureGate = nil
	shownNames(t, s)
	require.Zero(t, runNameJobs(t, s))
}
