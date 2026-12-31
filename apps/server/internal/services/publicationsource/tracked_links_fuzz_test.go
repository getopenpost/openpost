package publicationsource

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/openpost/backend/internal/posttext"
	"github.com/stretchr/testify/require"
)

func TestTrackedLinksMatchComposerScanAndRejectEmbeddedURLs(t *testing.T) {
	t.Parallel()
	link := TrackedLink{
		AccountID: "x-1",
		LinkID:    "l1",
		URL:       "https://a.test",
		ShortURL:  "https://go.test/1",
		Start:     0,
		End:       14,
	}

	// Embedded URLs inside another URL's path or query must be rejected by both
	// RemapTrackedLinks and projectTrackedLinks.
	for _, tc := range []struct {
		name  string
		after string
	}{
		{name: "inside another URL path", after: "https://b.test/https://a.test"},
		{name: "inside query value", after: "https://b.test?u=https://a.test"},
		{name: "inside uppercase outer URL", after: "HTTPS://b.test/https://a.test"},
	} {
		t.Run("reject/"+tc.name, func(t *testing.T) {
			t.Parallel()
			settings := map[string]any{TrackedLinksKey: []TrackedLink{link}}
			err := RemapTrackedLinks("https://a.test", tc.after, settings, func(string) bool { return false })
			require.NoError(t, err)
			require.NotContains(t, settings, TrackedLinksKey, "URL embedded inside another URL must be dropped")

			embedded := link
			embedded.Start = strings.Index(tc.after, link.URL)
			embedded.End = embedded.Start + len(link.URL)
			_, err = projectTrackedLinks(posttext.Value{Body: tc.after}, []TrackedLink{embedded})
			require.ErrorIs(t, err, ErrTrackedLinkText)
		})
	}

	// Real posts where non-URL text, punctuation, emoji, or CJK immediately
	// precede a URL match the web/mobile composer regex (/https?:\/\/[^\s<>"']+/giu).
	for _, body := range []string{
		"Link:https://a.test",
		"👉https://a.test",
		"→https://a.test",
		"—https://a.test",
		"•https://a.test",
		"詳細はhttps://a.test",
		"。https://a.test",
		"：https://a.test",
		"،https://a.test",
		"(https://a.test).",
		"[https://a.test]",
		`"https://a.test"`,
		"\ufeffhttps://a.test",
		" https://a.test",
		"xhttps://a.test",
	} {
		t.Run("accept/"+body, func(t *testing.T) {
			t.Parallel()
			start := strings.Index(body, link.URL)
			require.GreaterOrEqual(t, start, 0)

			// Direct projection succeeds.
			valid := link
			valid.Start, valid.End = start, start+len(link.URL)
			out, err := projectTrackedLinks(posttext.Value{Body: body}, []TrackedLink{valid})
			require.NoError(t, err, body)
			require.Equal(t, body[:start]+link.ShortURL+body[start+len(link.URL):], out.Body)

			// Remapping across a prefix edit preserves tracking.
			settings := map[string]any{TrackedLinksKey: []TrackedLink{valid}}
			after := "New: " + body
			require.NoError(t, RemapTrackedLinks(body, after, settings, func(string) bool { return false }))
			moved, ok := settings[TrackedLinksKey].([]TrackedLink)
			require.True(t, ok, "expected tracked link to survive remap from %q to %q", body, after)
			require.Len(t, moved, 1)
			require.Equal(t, len("New: ")+start, moved[0].Start)
			require.Equal(t, len("New: ")+start+len(link.URL), moved[0].End)
		})
	}

	// Prefix-only edits from a bare URL to prefixed forms (Link:URL, 👉URL, 詳細はURL) preserve tracking.
	for _, after := range []string{"Link:https://a.test", "👉https://a.test", "詳細はhttps://a.test", "xhttps://a.test"} {
		t.Run("remap-from-bare/"+after, func(t *testing.T) {
			t.Parallel()
			settings := map[string]any{TrackedLinksKey: []TrackedLink{link}}
			require.NoError(t, RemapTrackedLinks("https://a.test", after, settings, func(string) bool { return false }))
			moved, ok := settings[TrackedLinksKey].([]TrackedLink)
			require.True(t, ok, "expected bare URL remap to %q to survive", after)
			require.Len(t, moved, 1)
			wantStart := strings.Index(after, link.URL)
			require.Equal(t, wantStart, moved[0].Start)
			require.Equal(t, wantStart+len(link.URL), moved[0].End)
		})
	}

	// A dangling scheme ("https:// ") before a real URL does not swallow the following URL.
	t.Run("accept/dangling scheme before URL", func(t *testing.T) {
		t.Parallel()
		body := "https:// https://a.test"
		start := strings.LastIndex(body, link.URL)
		valid := link
		valid.Start, valid.End = start, start+len(link.URL)
		out, err := projectTrackedLinks(posttext.Value{Body: body}, []TrackedLink{valid})
		require.NoError(t, err)
		require.Equal(t, "https:// "+link.ShortURL, out.Body)
	})
}

func TestRemapTrackedLinksBacksOffToUTF8RuneBoundaries(t *testing.T) {
	t.Parallel()
	// "😀" (F0 9F 98 80) and "😁" (F0 9F 98 81) share 3 leading bytes;
	// "é" (C3 A9) and "©" (C2 A9) share their trailing byte.
	before := "😀 https://a.test/é"
	link := TrackedLink{
		AccountID: "x-1",
		LinkID:    "l1",
		URL:       "https://a.test/é",
		ShortURL:  "https://go.test/1",
		Start:     len("😀 "),
		End:       len(before),
	}
	// Editing the emoji prefix shifts safely on UTF-8 rune boundaries.
	settings := map[string]any{TrackedLinksKey: []TrackedLink{link}}
	require.NoError(t, RemapTrackedLinks(before, "😁 https://a.test/é", settings, func(string) bool { return false }))
	moved := settings[TrackedLinksKey].([]TrackedLink)
	require.Len(t, moved, 1)
	require.Equal(t, len("😁 "), moved[0].Start)

	// Editing the multi-byte trailing rune inside the URL drops the assignment.
	settings = map[string]any{TrackedLinksKey: []TrackedLink{link}}
	require.NoError(t, RemapTrackedLinks(before, "😀 https://a.test/©", settings, func(string) bool { return false }))
	require.NotContains(t, settings, TrackedLinksKey)
}

func FuzzTrackedLinksRemap(f *testing.F) {
	f.Add("Olá ", "https://a.test/new", " @guest", "Brand new: https://a.test/new @guest")
	f.Add("", "https://a.test", "", "Link:https://a.test")
	f.Add("", "https://a.test", "", "👉https://a.test")
	f.Add("", "https://a.test", "", "詳細はhttps://a.test")
	f.Add("", "https://a.test", "", "https://b.test/https://a.test")
	f.Add("(", "https://a.test/p?q=1", ").", "🚀 (https://a.test/p?q=1).")
	f.Add("😀 ", "https://a.test/é", " ", "😁 https://a.test/© ")
	f.Add("مرحبا ", "https://مثال.com/ص", "؟ و", "مرحبا https://مثال.com/ص؟ و")
	f.Add("\u0085", "https://a.com/x", "。", "\ufeffhttps://a.com/x。")
	f.Add("👨‍👩‍👧‍👦 ", "https://w.org/wiki/X_(y)", "!?", "👨‍👩‍👧‍👦 https://w.org/wiki/X_(y)!")
	f.Add("See ", "https://a.test", "", string([]byte{0xff, 0xfe, 'h', 't', 't', 'p', 's'}))

	f.Fuzz(func(t *testing.T, prefix, rawURL, suffix, after string) {
		if !utf8.ValidString(prefix) || !utf8.ValidString(rawURL) || !utf8.ValidString(suffix) {
			return
		}
		if !completeURL(rawURL, rawURL) {
			return
		}
		before := prefix + rawURL + suffix
		start := len(prefix)
		end := start + len(rawURL)
		if !completeURLAt(before, start, rawURL) {
			return
		}

		link := TrackedLink{
			AccountID: "acc-1",
			LinkID:    "link-1",
			URL:       rawURL,
			ShortURL:  "https://go.test/s1",
			Start:     start,
			End:       end,
		}
		settings := map[string]any{TrackedLinksKey: []TrackedLink{link}}
		if err := RemapTrackedLinks(before, after, settings, func(string) bool { return false }); err != nil {
			t.Fatalf("RemapTrackedLinks returned unexpected error: %v", err)
		}
		remapped, err := ReadTrackedLinks(settings)
		if err != nil {
			t.Fatalf("ReadTrackedLinks rejected remapped settings: %v", err)
		}
		for _, moved := range remapped {
			if moved.Start < 0 || moved.End > len(after) || moved.Start >= moved.End {
				t.Fatalf("out-of-bounds remapped link: %+v for len %d", moved, len(after))
			}
			if !utf8.RuneStart(after[moved.Start]) || (moved.End < len(after) && !utf8.RuneStart(after[moved.End])) {
				t.Fatalf("remapped link does not sit on UTF-8 rune boundaries: %+v", moved)
			}
			if after[moved.Start:moved.End] != moved.URL {
				t.Fatalf("remapped link text mismatch: got %q want %q", after[moved.Start:moved.End], moved.URL)
			}
			if !completeURLAt(after, moved.Start, moved.URL) {
				t.Fatalf("remapped link does not match left-to-right URL scan in %q", after)
			}
		}

		// Projecting remapped links onto `after` must succeed and preserve non-overlapping mentions.
		if len(remapped) > 0 && utf8.ValidString(after) {
			projected, err := projectTrackedLinks(posttext.Value{Body: after}, remapped)
			if err != nil {
				t.Fatalf("projectTrackedLinks failed on remapped links: %v", err)
			}
			m := remapped[0]
			want := after[:m.Start] + m.ShortURL + after[m.End:]
			if projected.Body != want {
				t.Fatalf("projected body mismatch: got %q want %q", projected.Body, want)
			}
			// Verify mention right after the URL shifts cleanly when there is space.
			withMention := after + " @alice"
			mentionStart := len(after) + 1
			val := posttext.Value{
				Body: withMention,
				Mentions: &posttext.Mentions{
					Version: 1,
					Spans: []posttext.MentionSpan{{
						Start:  mentionStart,
						End:    mentionStart + len("@alice"),
						Text:   "@alice",
						Target: posttext.MentionTarget{Provider: "bluesky", Kind: "person", ID: "did:plc:alice123456"},
					}},
				},
			}
			out, err := projectTrackedLinks(val, remapped)
			if err != nil {
				t.Fatalf("projectTrackedLinks with mention failed: %v", err)
			}
			span := out.Mentions.Spans[0]
			if out.Body[span.Start:span.End] != "@alice" {
				t.Fatalf("mention shifted to wrong slice %q", out.Body[span.Start:span.End])
			}
		}
	})
}
