package analytics

import (
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestPostingTimesCompareEachPostWithItsOwnAccountInWorkspaceTime(t *testing.T) {
	t.Parallel()
	lisbon, err := time.LoadLocation("Europe/Lisbon")
	require.NoError(t, err)
	content := []ContentOverview{}
	add := func(publication, account, metric string, at time.Time, value int64) {
		content = append(content, ContentOverview{
			PublicationID: publication, RenditionID: publication + account, AccountID: account, PublishedAt: at,
			Visibility: &ContentVisibility{Value: value, Metric: metric, Basis: "content_views"},
		})
	}
	// Mondays in June. 22:30 UTC is still Monday, 23:30 in Lisbon summer time.
	monday := time.Date(2026, 6, 1, 22, 30, 0, 0, time.UTC)
	// The big account usually gets 1000 and the small one 10.
	for week := range 3 {
		at := monday.AddDate(0, 0, 7*week)
		add(fmt.Sprintf("monday-%d", week), "big", "views", at, 1000)
		add(fmt.Sprintf("monday-%d", week), "small", "views", at, 30)
	}
	// 23:30 UTC on Tuesday is already Wednesday, 00:30.
	for week := range 4 {
		add(fmt.Sprintf("wednesday-%d", week), "big", "views", monday.AddDate(0, 0, 7*week+1).Add(time.Hour), 1000)
	}
	for day := range 4 {
		add(fmt.Sprintf("friday-%d", day), "small", "views", time.Date(2026, 6, 5+7*(day%2), 8+day/2, 0, 0, 0, time.UTC), 10)
	}

	result := buildPostingTimes(content, content, "visibility", lisbon)
	require.Equal(t, 11, result.Posts)
	require.Equal(t, []PostingTime{
		// Twice usual: the middle of 1× on the big account and 3× on the small one.
		{Weekday: 1, Hour: 23, Posts: 3, Typical: 1030, OfUsual: 2},
		{Weekday: 3, Hour: 0, Posts: 4, Typical: 1000, OfUsual: 1},
		{Weekday: 5, Hour: 9, Posts: 2, Typical: 10, OfUsual: 1},
		{Weekday: 5, Hour: 10, Posts: 2, Typical: 10, OfUsual: 1},
	}, result.Times)
	require.Equal(t, PostingDay{Weekday: 1, Posts: 3, OfUsual: 2}, result.Days[0])
	require.Len(t, result.Days, 3)

	require.Equal(t, 0, buildPostingTimes(content, content, "engagement", lisbon).Posts, "unmeasured engagement is not zero")
}

func TestPostingTimesSayWhatIsMissing(t *testing.T) {
	t.Parallel()
	content := make([]ContentOverview, 0, 10)
	for index := range 9 {
		content = append(content, ContentOverview{
			PublicationID: fmt.Sprint(index), RenditionID: fmt.Sprint(index), AccountID: "account",
			PublishedAt: time.Date(2026, 6, 1+index, 9, 0, 0, 0, time.UTC),
			Visibility:  &ContentVisibility{Value: 10, Metric: "views", Basis: "content_views"},
		})
	}
	// An account with a single result has no usual result to compare with.
	content = append(content, ContentOverview{
		PublicationID: "lone", RenditionID: "lone", AccountID: "new", PublishedAt: time.Date(2026, 6, 20, 9, 0, 0, 0, time.UTC),
		Visibility: &ContentVisibility{Value: 900, Metric: "views", Basis: "content_views"},
	})
	result := buildPostingTimes(content, content, "visibility", time.UTC)
	require.Equal(t, PostingTimes{Posts: 9, Required: 10, Times: []PostingTime{}, Days: []PostingDay{}}, result)
}
