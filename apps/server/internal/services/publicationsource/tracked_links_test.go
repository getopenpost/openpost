package publicationsource

import (
	"encoding/json"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/stretchr/testify/require"
)

func trackedSource(t *testing.T, id, body string, settings map[string]any) models.PublicationSegment {
	t.Helper()
	data, err := json.Marshal(settings)
	require.NoError(t, err)
	return models.PublicationSegment{ID: id, Body: body, SettingsJSON: string(data)}
}

func TestDeliveryTextUsesTrackedURLForItsAccountOnly(t *testing.T) {
	t.Parallel()
	// "Olá " is five bytes, the address 18, so the mention starts at byte 24.
	body := "Olá https://a.test/new @guest (https://a.test/new)."
	source := trackedSource(t, "one", body, map[string]any{
		"tracked_links": []TrackedLink{{AccountID: "x-1", LinkID: "link", URL: "https://a.test/new", ShortURL: "https://go.test/ab", Start: 5, End: 23}, {AccountID: "x-2", LinkID: "other", URL: "https://a.test/new", ShortURL: "https://go.test/longer-path", Start: 5, End: 23}},
		"mentions":      posttext.Mentions{Version: 1, Spans: []posttext.MentionSpan{{Start: 24, End: 30, Text: "@guest", Target: posttext.MentionTarget{Provider: "bluesky", Kind: "person", ID: "did:plc:guest"}}}},
	})
	canonical := []models.PublicationSegment{source}
	deliver := func(accountID string) (string, int) {
		text, projection, err := DeliveryText(canonical, "one", "", nil, nil, false, body, "bluesky", "", accountID)
		require.NoError(t, err)
		require.Len(t, projection.Spans, 1)
		span := projection.Spans[0]
		require.Equal(t, "@guest", text[span.Start:span.End])
		return text, span.Start
	}
	text, start := deliver("x-1")
	require.Equal(t, "Olá https://go.test/ab @guest (https://a.test/new).", text)
	require.Equal(t, 24, start)
	text, start = deliver("x-2")
	require.Equal(t, "Olá https://go.test/longer-path @guest (https://a.test/new).", text)
	require.Equal(t, 33, start)
	text, _ = deliver("untracked")
	require.Equal(t, body, text)
}

func TestDeliveryTextProjectsTrackedLinksThroughJoinedOverrides(t *testing.T) {
	t.Parallel()
	canonical := []models.PublicationSegment{
		trackedSource(t, "one", "Shared https://a.test", map[string]any{"tracked_links": []TrackedLink{{AccountID: "x-1", LinkID: "l1", URL: "https://a.test", ShortURL: "https://go.test/1", Start: 5, End: 19}}}),
		trackedSource(t, "two", " See https://b.test ", map[string]any{"tracked_links": []TrackedLink{{AccountID: "x-1", LinkID: "l2", URL: "https://b.test", ShortURL: "https://go.test/2", Start: 5, End: 19}}}),
	}
	own := "Mine https://a.test"
	overrides, err := json.Marshal([]RenditionSourceOverride{{PublicationSegmentID: "one", BodyOverride: &own}})
	require.NoError(t, err)
	text, _, err := DeliveryText(canonical, "one", string(overrides), nil, nil, true, "Mine https://a.test\n\nSee https://b.test\n\nPoll: Which?", "x", "", "x-1")
	require.NoError(t, err)
	require.Equal(t, "Mine https://go.test/1\n\nSee https://go.test/2\n\nPoll: Which?", text)

	// Whole-output text cannot silently drop the second source's tracking.
	_, _, err = DeliveryText(canonical, "one", "", &own, nil, true, own, "x", "", "x-1")
	require.ErrorIs(t, err, ErrTrackedLinkText)
}

func TestTrackedLinksRejectAnythingButOneWholeURL(t *testing.T) {
	t.Parallel()
	link := TrackedLink{AccountID: "x-1", LinkID: "l", URL: "https://a.test", ShortURL: "https://go.test/1", Start: 0, End: 14}
	read := func(links ...TrackedLink) error {
		_, err := ReadTrackedLinks(map[string]any{"tracked_links": links})
		return err
	}
	require.NoError(t, read(link))
	word := link
	word.URL, word.End = "refund", 6
	require.ErrorIs(t, read(word), ErrTrackedLinks)
	short := link
	short.End = 13
	require.ErrorIs(t, read(short), ErrTrackedLinks)
	require.ErrorIs(t, read(link, link), ErrTrackedLinks)

	for name, body := range map[string]string{"longer address": "https://a.test.example", "moved": " https://a.test", "removed": ""} {
		t.Run(name, func(t *testing.T) {
			source := trackedSource(t, "one", body, map[string]any{"tracked_links": []TrackedLink{link}})
			_, _, err := DeliveryText([]models.PublicationSegment{source}, "one", "", nil, nil, false, body, "x", "", "x-1")
			require.ErrorIs(t, err, ErrTrackedLinkText)
		})
	}
}

func TestCompleteURLLeavesArabicAndCJKSentencePunctuationOut(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ text, address string }{
		{"https://مثال.com/ص؟ و", "https://مثال.com/ص"},
		{"https://b.com، x", "https://b.com"},
		{"https://c.com؛", "https://c.com"},
		{"https://d.com۔", "https://d.com"},
		{"https://a.com/x。 https://b.com", "https://a.com/x"},
		{"https://b.com/y、 z", "https://b.com/y"},
		{"https://c.com！", "https://c.com"},
		{"https://d.com？", "https://d.com"},
		{"https://e.com，", "https://e.com"},
		{"https://a.com/ص؟x=1، z", "https://a.com/ص؟x=1"},
		{"https://b.com/a。b", "https://b.com/a。b"},
		{"https://a.com/p?q=1). end", "https://a.com/p?q=1"},
		{"https://w.org/wiki/X_(y)!?", "https://w.org/wiki/X_(y)"},
	} {
		require.True(t, completeURL(tc.text, tc.address), tc.text)
	}
	require.False(t, completeURL("https://a.com/ص؟x=1", "https://a.com/ص"))
}

func TestRemapTrackedLinksFollowsSharedTextOnly(t *testing.T) {
	t.Parallel()
	links := []TrackedLink{
		{AccountID: "own", LinkID: "l", URL: "https://a.test", ShortURL: "https://go.test/1", Start: 4, End: 18},
		{AccountID: "shared", LinkID: "l", URL: "https://a.test", ShortURL: "https://go.test/1", Start: 4, End: 18},
	}
	own := func(id string) bool { return id == "own" }
	settings := map[string]any{"tracked_links": links}
	require.NoError(t, RemapTrackedLinks("New https://a.test", "Brand new: https://a.test", settings, own))
	moved := settings["tracked_links"].([]TrackedLink)
	require.Equal(t, []int{4, 11}, []int{moved[0].Start, moved[1].Start})
	settings = map[string]any{"tracked_links": links}
	require.NoError(t, RemapTrackedLinks("New https://a.test", "New https://a.test/x", settings, own))
	require.Equal(t, links[:1], settings["tracked_links"])
}
