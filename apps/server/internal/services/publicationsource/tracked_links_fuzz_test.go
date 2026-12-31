package publicationsource

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/openpost/backend/internal/posttext"
	"github.com/stretchr/testify/require"
)

func TestTrackedLinksRejectWordAndURLInteriorBoundaries(t *testing.T) {
	t.Parallel()
	link := TrackedLink{
		AccountID: "x-1",
		LinkID:    "l1",
		URL:       "https://a.test",
		ShortURL:  "https://go.test/1",
		Start:     0,
		End:       14,
	}

	for _, tc := range []struct {
		name  string
		after string
	}{
		{name: "letter glued before URL", after: "xhttps://a.test"},
		{name: "digit glued before URL", after: "1https://a.test"},
		{name: "inside another URL path", after: "https://b.test/https://a.test"},
		{name: "inside query value", after: "https://b.test?u=https://a.test"},
		{name: "underscore glued before URL", after: "_https://a.test"},
	} {
		t.Run("remap/"+tc.name, func(t *testing.T) {
			t.Parallel()
			settings := map[string]any{TrackedLinksKey: []TrackedLink{link}}
			err := RemapTrackedLinks("https://a.test", tc.after, settings, func(string) bool { return false })
			require.NoError(t, err)
			require.NotContains(t, settings, TrackedLinksKey, "URL glued to preceding word/URL must be dropped")
		})
	}

	// Direct projection also rejects interior boundaries.
	interior := link
	interior.Start, interior.End = 1, 15
	_, err := projectTrackedLinks(posttext.Value{Body: "xhttps://a.test"}, []TrackedLink{interior})
	require.ErrorIs(t, err, ErrTrackedLinkText)

	// Opening delimiters remain allowed.
	for _, body := range []string{"(https://a.test).", "[https://a.test]", `"https://a.test"`, "\ufeffhttps://a.test", " https://a.test"} {
		start := strings.Index(body, link.URL)
		require.GreaterOrEqual(t, start, 0, body)
		valid := link
		valid.Start, valid.End = start, start+len(link.URL)
		out, err := projectTrackedLinks(posttext.Value{Body: body}, []TrackedLink{valid})
		require.NoError(t, err, body)
		require.Contains(t, out.Body, link.ShortURL)
	}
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
	f.Add("", "https://a.test", "", "xhttps://a.test")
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
		if !urlStartBoundary(before, start) || !completeURL(before[start:], rawURL) {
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
			if !urlStartBoundary(after, moved.Start) || !completeURL(after[moved.Start:], moved.URL) {
				t.Fatalf("remapped link does not respect URL boundaries in %q", after)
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
