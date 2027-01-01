package analytics

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/weblink"
	"github.com/stretchr/testify/require"
)

func legacyOverviewPopulationRevision(content []ContentOverview) string {
	encoded, _ := json.Marshal(content)
	digest := sha256.Sum256(encoded)
	return hex.EncodeToString(digest[:])
}

func sampleOverviewContent(n int) []ContentOverview {
	now := time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC)
	items := make([]ContentOverview, n)
	for i := range items {
		items[i] = ContentOverview{
			PublicationID:      fmt.Sprintf("pub-%d", i),
			RenditionID:        fmt.Sprintf("ren-%d", i),
			Title:              fmt.Sprintf("Launch <%d> & shipping 🚀", i),
			Excerpt:            fmt.Sprintf("Item %d summary with \"quotes\" and unicode café", i),
			ContentProfile:     "short_text",
			Platform:           "x",
			AccountID:          "acct-1",
			Username:           "founder",
			ExternalURL:        weblink.Clean(fmt.Sprintf("https://example.com/posts/%d?a=1&b=2", i)),
			PublishedAt:        now.Add(-time.Duration(i) * time.Hour),
			Status:             "published",
			MetricAvailability: "available",
			Metrics: platform.AnalyticsValues{
				platform.MetricViews: int64(1000 + i*17),
				platform.MetricLikes: int64(50 + i),
			},
			Engagement: int64(50 + i),
		}
	}
	return items
}

func TestOverviewPopulationRevisionMatchesMarshalSHA256(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name    string
		content []ContentOverview
	}{
		{name: "nil", content: nil},
		{name: "empty", content: []ContentOverview{}},
		{name: "single", content: sampleOverviewContent(1)},
		{name: "many", content: sampleOverviewContent(25)},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			require.Equal(t, legacyOverviewPopulationRevision(tc.content), overviewPopulationRevision(tc.content))
		})
	}
}

func BenchmarkOverviewPopulationRevision(b *testing.B) {
	items := sampleOverviewContent(500)
	b.Run("streaming", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			_ = overviewPopulationRevision(items)
		}
	})
	b.Run("legacy_marshal", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			_ = legacyOverviewPopulationRevision(items)
		}
	})
}
