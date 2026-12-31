package posttext

import (
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/stretchr/testify/require"
)

func selected(body, text string, target MentionTarget) *Mentions {
	start := strings.Index(body, text)
	return &Mentions{Version: 1, Spans: []MentionSpan{{Start: start, End: start + len(text), Text: text, Target: target}}}
}

func launchCrew() MentionTarget {
	return MentionTarget{Provider: "discord", Kind: "role", ID: "112233445566778899"}
}

func TestNewMentionSelectionsCannotStartOrEndWithWhitespace(t *testing.T) {
	t.Parallel()
	for _, text := range []string{" @alice ", " @alice", "@alice ", "\u0085@alice", "@alice\u00a0"} {
		t.Run(strconv.Quote(text), func(t *testing.T) {
			t.Parallel()
			added := selected("Hey "+text+"!", text, alice())
			require.ErrorIs(t, RequireTrimmed(added), ErrInvalid)
			require.NoError(t, RequireTrimmed(added, nil, selected(text, text, alice())), "a post keeps the selection it already has")

			require.ErrorIs(t, RequireTrimmed(added, selected("@alice", "@alice", alice())), ErrInvalid, "widening a stored selection is a new one")
			someoneElse := alice()
			someoneElse.ID = "did:plc:bob1234567890"
			require.ErrorIs(t, RequireTrimmed(added, selected(text, text, someoneElse)), ErrInvalid, "a stored label does not cover another person")
		})
	}
	// Whitespace inside a label belongs to it, as in Discord role names.
	require.NoError(t, RequireTrimmed(selected("Hey @Launch crew!", "@Launch crew", launchCrew())))
	require.NoError(t, RequireTrimmed(nil))

	saved := MentionTarget{Provider: "workspace", Kind: "profile", ID: "saved", Profiles: []MentionProfile{{
		Provider: "bluesky", Text: "@alice ", Target: &NativeMentionTarget{Provider: "bluesky", Kind: "person", ID: alice().ID},
	}}}
	require.NoError(t, Validate("@Alice", selected("@Alice", "@Alice", saved)))
	require.ErrorIs(t, RequireTrimmed(selected("@Alice", "@Alice", saved)), ErrInvalid, "a saved mention cannot turn into such a label either")
}

func TestStoredMentionWithOuterWhitespaceStillSaves(t *testing.T) {
	t.Parallel()
	const body = "Hey @Launch crew !"
	stored := selected(body, "@Launch crew ", launchCrew())
	settings := map[string]any{SettingsKey: stored}
	for name, echoed := range map[string]map[string]any{
		"client without mention support": {},
		"client that sends them back":    {SettingsKey: stored},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			kept, err := PreserveSettings(body, body, settings, echoed)
			require.NoError(t, err)
			mentions, err := Read(kept)
			require.NoError(t, err)
			require.Equal(t, stored, mentions)
			require.NoError(t, RequireTrimmed(mentions, stored))
		})
	}
	moved, err := PreserveSettings(body, "Hello! "+body, settings, map[string]any{})
	require.NoError(t, err)
	mentions, err := Read(moved)
	require.NoError(t, err)
	require.Equal(t, selected("Hello! "+body, "@Launch crew ", launchCrew()), mentions)
	require.NoError(t, RequireTrimmed(mentions, stored))
}

func TestStoredMentionWithOuterWhitespaceStillDelivers(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, provider      string
		target              MentionTarget
		authored, delivered string
		stored, sent        string
	}{
		// The label keeps its space, because the provider's tag replaces it.
		{"inside the text", "discord", launchCrew(), "Hey @Launch crew !", "Hey @Launch crew !", "@Launch crew ", "@Launch crew "},
		{"before a poll", "discord", launchCrew(), "Hey @Launch crew !", "Hey @Launch crew !\n\nPoll: Ready?", "@Launch crew ", "@Launch crew "},
		// Text loses its own outer whitespace on the way out, and so does the label.
		{"at the end", "discord", launchCrew(), "Hey @Launch crew ", "Hey @Launch crew", "@Launch crew ", "@Launch crew"},
		{"at the end before a poll", "discord", launchCrew(), "Hey @Launch crew ", "Hey @Launch crew\n\nPoll: Ready?", "@Launch crew ", "@Launch crew"},
		{"at the start", "bluesky", alice(), " @alice hi", "@alice hi", " @alice", "@alice"},
		{"all of the text", "bluesky", alice(), "\u00a0@alice \n", "@alice", "\u00a0@alice ", "@alice"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			stored := selected(tc.authored, tc.stored, tc.target)
			projection, err := ForDelivery(tc.authored, tc.delivered, tc.provider, "", &Projection{Mentions: *stored})
			require.NoError(t, err)
			require.Equal(t, *selected(tc.delivered, tc.sent, tc.target), projection.Mentions)
			_, err = ReadProjection(tc.delivered, tc.provider, "", map[string]any{NativeSettingsKey: projection})
			require.NoError(t, err)

			joined, projection, err := Join([]Value{{Body: "First"}, {Body: tc.authored, Mentions: stored}, {Body: "Last"}})
			require.NoError(t, err)
			require.Equal(t, "First\n\n"+strings.TrimSpace(tc.authored)+"\n\nLast", joined)
			require.Equal(t, *selected(joined, tc.sent, tc.target), projection.Mentions)
		})
	}
}

func TestForDeliveryOmitsEmptyLegacyRangesAfterTrimming(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name      string
		authored  string
		delivered string
		ranges    []ByteRange
		want      []ByteRange
	}{
		{
			name:      "whitespace-only authored trimmed to empty",
			authored:  "   ",
			delivered: "",
			ranges:    []ByteRange{{Start: 0, End: 3}},
			want:      nil,
		},
		{
			name:      "whitespace-only authored with appended poll",
			authored:  "\u0085  ",
			delivered: "Poll: Next?",
			ranges:    []ByteRange{{Start: 0, End: len("\u0085  ")}},
			want:      nil,
		},
		{
			name:      "legacy range solely in leading whitespace",
			authored:  "  hello",
			delivered: "hello",
			ranges:    []ByteRange{{Start: 0, End: 1}, {Start: 2, End: 7}},
			want:      []ByteRange{{Start: 0, End: 5}},
		},
		{
			name:      "trailing whitespace clamped before appended poll",
			authored:  "hello   ",
			delivered: "hello\n\nPoll: @bob",
			ranges:    []ByteRange{{Start: 0, End: 8}},
			want:      []ByteRange{{Start: 0, End: 5}},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			input := &Projection{
				Mentions:     Mentions{Version: 1, Spans: []MentionSpan{}},
				LegacyRanges: tc.ranges,
			}
			got, err := ForDelivery(tc.authored, tc.delivered, "bluesky", "", input)
			require.NoError(t, err)
			require.Equal(t, tc.want, got.LegacyRanges)
			roundTripped, err := ReadProjection(tc.delivered, "bluesky", "", map[string]any{NativeSettingsKey: got})
			require.NoError(t, err)
			require.Equal(t, tc.want, roundTripped.LegacyRanges)
		})
	}
}

func TestValidateProfilesRejectsNullByteAndAvoidsKeyCollisions(t *testing.T) {
	t.Parallel()
	target := MentionTarget{
		Provider: "workspace",
		Kind:     "profile",
		ID:       "saved-1",
		Profiles: []MentionProfile{
			{Provider: "mastodon\x00https://one.example", Text: "@alice"},
		},
	}
	require.ErrorIs(t, ValidateProfiles(target), ErrInvalid)

	collision := MentionTarget{
		Provider: "workspace",
		Kind:     "profile",
		ID:       "saved-2",
		Profiles: []MentionProfile{
			{Provider: "mastodon\x00https://one.example", Text: "@alice"},
			{Provider: "mastodon", Authority: "https://one.example", Text: "@alice@one.example"},
		},
	}
	require.ErrorIs(t, ValidateProfiles(collision), ErrInvalid)
}

func FuzzPosttextRemap(f *testing.F) {
	f.Add("🚀 Hi ", "@alice", " and ", "@bob", "!", "A 🚀 Hi @alice and @bob!", true)
	f.Add("👨‍👩‍👧‍👦 ", "@alice", "\u0085", "@bob", "\ufeff", "👨‍👩‍👧‍👦 @alice\u0085@bob\ufeff!", true)
	f.Add("مرحبا ", "@alice", " ", "@bob", " هنا", "مرحبا @bob @alice هنا", true)
	f.Add("", "@a", "", "@b", "", "@a@b", true)
	f.Add("Hi ", "@alice", " and @alice", "", "", "Hi @alice", false)
	f.Add("   ", "@alice", "   ", "", "", "", false)
	f.Add("Olá ", "@alice", "", "", "", "Olá @alice!", false)
	f.Add("Hi ", "@Launch crew", " ", "@everyone", "", "New: Hi @Launch crew @everyone", true)
	f.Add("Hey ", "@Launch crew ", "", "\u00a0@bob", "!", "New: Hey @Launch crew \u00a0@bob!", true)
	f.Add("a", "@x", "b", "@y", "c", string([]byte{0xff, 0xfe}), true)

	bob := MentionTarget{Provider: "bluesky", Kind: "person", ID: "did:plc:bob1234567890", Handle: "bob.bsky.social"}

	f.Fuzz(func(t *testing.T, prefix, m1, mid, m2, suffix, after string, includeSecond bool) {
		if !utf8.ValidString(prefix) || !utf8.ValidString(m1) || !utf8.ValidString(mid) || !utf8.ValidString(m2) || !utf8.ValidString(suffix) {
			return
		}
		if strings.TrimSpace(m1) == "" || utf8.RuneCountInString(m1) > 512 {
			return
		}
		var b strings.Builder
		b.WriteString(prefix)
		s1 := b.Len()
		b.WriteString(m1)
		e1 := b.Len()
		spans := []MentionSpan{{Start: s1, End: e1, Text: m1, Target: alice()}}
		if includeSecond && strings.TrimSpace(m2) != "" && utf8.RuneCountInString(m2) <= 512 {
			b.WriteString(mid)
			s2 := b.Len()
			b.WriteString(m2)
			e2 := b.Len()
			spans = append(spans, MentionSpan{Start: s2, End: e2, Text: m2, Target: bob})
		}
		b.WriteString(suffix)
		before := b.String()

		mentions := &Mentions{Version: 1, Spans: spans}
		if err := Validate(before, mentions); err != nil {
			t.Fatalf("constructed mentions must validate: %v", err)
		}
		snapshot := slices.Clone(mentions.Spans)

		remapped, err := Remap(before, after, mentions)
		if !reflect.DeepEqual(mentions.Spans, snapshot) {
			t.Fatalf("Remap mutated input spans")
		}
		if err == nil {
			if err := Validate(after, remapped); err != nil {
				t.Fatalf("Remap returned invalid spans for %q -> %q: %v", before, after, err)
			}
			if after == "" {
				if len(remapped.Spans) != 0 {
					t.Fatalf("empty after must clear spans, got %d", len(remapped.Spans))
				}
			} else {
				if len(remapped.Spans) != len(snapshot) {
					t.Fatalf("span count changed without error: before=%d after=%d", len(snapshot), len(remapped.Spans))
				}
				if before == after && !reflect.DeepEqual(remapped.Spans, snapshot) {
					t.Fatalf("identical text must preserve exact spans")
				}
				for _, span := range remapped.Spans {
					if after[span.Start:span.End] != span.Text {
						t.Fatalf("remapped span text mismatch")
					}
				}
			}
		}

		// PreserveSettings must reject reserved native projection keys and never panic.
		if _, err := PreserveSettings(before, after, map[string]any{SettingsKey: mentions}, map[string]any{NativeSettingsKey: map[string]any{}}); err == nil {
			t.Fatalf("PreserveSettings must reject %s", NativeSettingsKey)
		}
		_, _ = PreserveSettings(before, after, map[string]any{SettingsKey: mentions}, map[string]any{})
	})
}

func FuzzPosttextJoinAndDestination(f *testing.F) {
	f.Add("  🚀 Hi ", "@alice", "  ", " @bob ", "\u3000", "@Acme", "\u00a0", "bluesky", "", "\n\nPoll: 1. Yes")
	f.Add("\u0085", "@alice", "\u0085", "   ", "\ufeff", "@alice", "\ufeff", "mastodon", "https://social.example/", "")
	f.Add("مرحبا ", "@alice", "", " 👨‍👩‍👧‍👦 ", "", "@alice", "", "x", "", " ")
	f.Add("   ", "@alice", "   ", "  legacy  ", "", "@alice", "", "bluesky", "", "")
	f.Add(" ", " @alice ", " ", " legacy ", "", "\u00a0@alice\u3000", "", "x", "", "\n\nPoll")
	f.Add("", "@alice", "", "   ", "", "@alice", "", "mastodon\x00https://a.test", "https://a.test", "")

	nativeBsky := NativeMentionTarget{
		Provider: "bluesky",
		Kind:     "person",
		ID:       "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
		Handle:   "alice.bsky.social",
	}
	nativeMasto := NativeMentionTarget{
		Provider:  "mastodon",
		Kind:      "person",
		ID:        "42",
		Authority: "https://social.example",
		Handle:    "alice@social.example",
	}
	savedTarget := MentionTarget{
		Provider: "workspace",
		Kind:     "profile",
		ID:       "saved-alice",
		Profiles: []MentionProfile{
			{Provider: "bluesky", Text: "@alice.bsky.social", Target: &nativeBsky},
			{Provider: "mastodon", Authority: "https://social.example", Text: "@alice@social.example", Target: &nativeMasto},
			{Provider: "mastodon", Text: "@alice_fallback"},
			{Provider: "x", Text: "@alice_x"},
		},
	}

	f.Fuzz(func(t *testing.T, p1, m1, s1, legacyBody, p3, m3, s3, provider, authority, pollSuffix string) {
		if !utf8.ValidString(p1) || !utf8.ValidString(m1) || !utf8.ValidString(s1) ||
			!utf8.ValidString(legacyBody) || !utf8.ValidString(p3) || !utf8.ValidString(m3) ||
			!utf8.ValidString(s3) || !utf8.ValidString(pollSuffix) {
			return
		}
		// Fuzz ValidateProfiles directly with arbitrary provider/authority strings.
		_ = ValidateProfiles(MentionTarget{
			Provider: "workspace",
			Kind:     "profile",
			ID:       "fuzz",
			Profiles: []MentionProfile{
				{Provider: provider, Authority: authority, Text: "@a"},
				{Provider: "mastodon", Authority: "https://social.example", Text: "@b"},
			},
		})

		if strings.TrimSpace(m1) == "" || utf8.RuneCountInString(m1) > 512 {
			return
		}
		if strings.TrimSpace(m3) == "" || utf8.RuneCountInString(m3) > 512 {
			return
		}

		body1 := p1 + m1 + s1
		body3 := p3 + m3 + s3
		v1 := Value{
			Body: body1,
			Mentions: &Mentions{
				Version: 1,
				Spans:   []MentionSpan{{Start: len(p1), End: len(p1) + len(m1), Text: m1, Target: savedTarget}},
			},
		}
		v2 := Value{Body: legacyBody}
		v3 := Value{
			Body: body3,
			Mentions: &Mentions{
				Version: 1,
				Spans:   []MentionSpan{{Start: len(p3), End: len(p3) + len(m3), Text: m3, Target: savedTarget}},
			},
		}

		origStart1 := v1.Mentions.Spans[0].Start
		origStart3 := v3.Mentions.Spans[0].Start
		joined, proj, err := Join([]Value{v1, v2, v3})
		if err != nil {
			t.Fatalf("Join failed on valid inputs: %v", err)
		}
		if v1.Mentions.Spans[0].Start != origStart1 || v3.Mentions.Spans[0].Start != origStart3 {
			t.Fatalf("Join mutated input spans")
		}
		if proj == nil {
			t.Fatalf("managed join must return non-nil projection")
		}

		for _, dest := range []struct{ prov, auth string }{
			{"bluesky", ""},
			{"mastodon", "https://SOCIAL.example/"},
			{"mastodon", "https://other.example"},
			{"x", ""},
			{"youtube", ""},
		} {
			projected, outProj, err := ForDestination(joined, dest.prov, dest.auth, proj)
			if err != nil {
				t.Fatalf("ForDestination(%s, %s) failed: %v", dest.prov, dest.auth, err)
			}
			for _, span := range outProj.Spans {
				if projected[span.Start:span.End] != span.Text {
					t.Fatalf("projected span mismatch for %s", dest.prov)
				}
			}
			delivered := strings.TrimSpace(projected) + pollSuffix
			if !utf8.ValidString(delivered) {
				continue
			}
			finalProj, err := ForDelivery(projected, delivered, dest.prov, dest.auth, outProj)
			if err != nil {
				t.Fatalf("ForDelivery(%s) failed: %v", dest.prov, err)
			}
			if _, err := ReadProjection(delivered, dest.prov, dest.auth, map[string]any{NativeSettingsKey: finalProj}); err != nil {
				t.Fatalf("ReadProjection rejected ForDelivery output for %s: %v", dest.prov, err)
			}
		}
	})
}
