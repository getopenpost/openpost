package publicationpoll_test

import (
	"maps"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/openpost/backend/internal/services/publicationpoll"
	"github.com/stretchr/testify/require"
)

func TestResolveNativeErrorAtomicityDoesNotHalfMutateBodyOrValues(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name          string
		provider      string
		outputProfile string
		content       publicationpoll.Content
	}{
		{
			name:          "x rejects unsupported poll_multiple without mutating body or values",
			provider:      "x",
			outputProfile: "x.post",
			content: publicationpoll.Content{
				Question:        "Best language?",
				Options:         []publicationpoll.Option{{ID: "go", Text: "Go"}, {ID: "ts", Text: "TS"}},
				DurationSeconds: 3600,
				Multiple:        true,
			},
		},
		{
			name:          "x rejects non-minute duration without leaving poll_options or question in body",
			provider:      "x",
			outputProfile: "x.post",
			content: publicationpoll.Content{
				Question:        "Pick one",
				Options:         []publicationpoll.Option{{ID: "a", Text: "A"}, {ID: "b", Text: "B"}},
				DurationSeconds: 45,
			},
		},
		{
			name:          "linkedin rejects non-catalog duration without leaving poll_options or poll_question",
			provider:      "linkedin",
			outputProfile: "linkedin.post",
			content: publicationpoll.Content{
				Question:        "Priority?",
				Options:         []publicationpoll.Option{{ID: "a", Text: "Speed"}, {ID: "b", Text: "Polish"}},
				DurationSeconds: 7200,
			},
		},
		{
			name:          "linkedin rejects unsupported poll_hide_totals without half-mutating settings",
			provider:      "linkedin",
			outputProfile: "linkedin.post",
			content: publicationpoll.Content{
				Question:        "Priority?",
				Options:         []publicationpoll.Option{{ID: "a", Text: "Speed"}, {ID: "b", Text: "Polish"}},
				DurationSeconds: 86400,
				HideTotals:      true,
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			source := map[string]any{
				publicationpoll.SettingsKey: publicationpoll.Draft{
					Content: tc.content,
					Destinations: map[string]publicationpoll.Destination{
						"acc-1": {Mode: publicationpoll.ModeNative},
					},
				},
			}
			inputSettings := map[string]any{
				"visibility":   "PUBLIC",
				"poll_options": "stale",
			}
			inputSettingsCopy := maps.Clone(inputSettings)

			body, values, err := publicationpoll.Resolve(source, "acc-1", tc.provider, tc.outputProfile, "Intro body", inputSettings)
			require.Error(t, err)
			require.Equal(t, "Intro body", body, "failed native poll resolution must not append question to body")
			require.Equal(t, map[string]any{"visibility": "PUBLIC"}, values, "failed native poll resolution must not leave partial poll_* keys")
			require.Equal(t, inputSettingsCopy, inputSettings, "caller settings map must never be mutated")
		})
	}
}

func TestResolveJoinedErrorAtomicityDoesNotHalfAppendBody(t *testing.T) {
	t.Parallel()
	goodText := map[string]any{
		publicationpoll.SettingsKey: publicationpoll.Draft{
			Content: publicationpoll.Content{
				Question:        "First?",
				Options:         []publicationpoll.Option{{ID: "a", Text: "Yes"}, {ID: "b", Text: "No"}},
				DurationSeconds: 86400,
			},
			Destinations: map[string]publicationpoll.Destination{"acc-1": {Mode: publicationpoll.ModeText}},
		},
	}
	badNative := map[string]any{
		publicationpoll.SettingsKey: publicationpoll.Draft{
			Content: publicationpoll.Content{
				Question:        "Second?",
				Options:         []publicationpoll.Option{{ID: "a", Text: "Yes"}, {ID: "b", Text: "No"}},
				DurationSeconds: 86400,
			},
			Destinations: map[string]publicationpoll.Destination{"acc-1": {Mode: publicationpoll.ModeNative}},
		},
	}
	inputSettings := map[string]any{"visibility": "PUBLIC"}
	body, settings, err := publicationpoll.ResolveJoined([]map[string]any{goodText, badNative}, "acc-1", "linkedin", "linkedin.post", "Base", inputSettings)
	require.Error(t, err)
	require.Equal(t, "Base", body, "failed ResolveJoined must not leave first segment poll appended")
	require.Equal(t, inputSettings, settings)
}

func FuzzPollResolve(f *testing.F) {
	f.Add("x", "x.post", "native", "Intro", "Best?", "Go", "Rust", 3600, false, false)
	f.Add("x", "x.post", "native", "Intro", "Best?", "Go", "Rust", 3600, true, false)
	f.Add("linkedin", "linkedin.post", "native", "Intro", "Priority?", "Speed", "Quality", 86400, false, true)
	f.Add("mastodon", "mastodon.post", "native", "Intro", "Choice?", "One", "Two", 3600, true, true)
	f.Add("bluesky", "bluesky.post", "text", "Intro", "Next?", "Yes, please", "No", 86400, false, false)
	f.Add("bluesky", "bluesky.post", "omit", "Intro", "Next?", "Yes", "No", 86400, false, false)
	f.Add("x", "x.post", "legacy", "Intro", "Next?", "Yes", "No", 86400, false, false)
	f.Add("linkedin", "linkedin.post", "custom", "Intro", "Q", "A\nB", "C", 0, false, false)
	f.Add("pixelfed", "pixelfed.post", "native", "Intro", "Q?", "A", "B", 86400, false, false)

	f.Fuzz(func(t *testing.T, provider, outputProfile, mode, body, question, opt1, opt2 string, duration int, multiple, hideTotals bool) {
		if !utf8.ValidString(provider) || !utf8.ValidString(outputProfile) || !utf8.ValidString(body) ||
			!utf8.ValidString(question) || !utf8.ValidString(opt1) || !utf8.ValidString(opt2) {
			return
		}
		content := publicationpoll.Content{
			Question: question,
			Options: []publicationpoll.Option{
				{ID: "o1", Text: opt1},
				{ID: "o2", Text: opt2},
			},
			DurationSeconds: duration,
			Multiple:        multiple,
			HideTotals:      hideTotals,
		}
		dest := publicationpoll.Destination{Mode: publicationpoll.Mode(mode)}
		if dest.Mode == publicationpoll.ModeCustom {
			c := content
			dest.Poll = &c
		}
		source := map[string]any{
			publicationpoll.SettingsKey: publicationpoll.Draft{
				Content:      content,
				Destinations: map[string]publicationpoll.Destination{"acc-1": dest},
			},
		}
		settings := map[string]any{
			"visibility":   "PUBLIC",
			"poll_options": "legacy-opt-1\nlegacy-opt-2",
			"poll_custom":  "stale",
		}
		settingsBefore := maps.Clone(settings)

		gotBody, gotSettings, err := publicationpoll.Resolve(source, "acc-1", provider, outputProfile, body, settings)
		// Map immutability.
		if !reflect.DeepEqual(settings, settingsBefore) {
			t.Fatalf("Resolve mutated caller settings map")
		}

		switch dest.Mode {
		case publicationpoll.ModeLegacy:
			if err != nil {
				t.Fatalf("ModeLegacy must succeed, got %v", err)
			}
			if gotBody != body || !reflect.DeepEqual(gotSettings, settingsBefore) {
				t.Fatalf("ModeLegacy must preserve body and poll_* settings verbatim")
			}
		case publicationpoll.ModeOmit:
			if err != nil {
				t.Fatalf("ModeOmit must succeed, got %v", err)
			}
			if gotBody != body {
				t.Fatalf("ModeOmit must not alter body")
			}
			for key := range gotSettings {
				if strings.HasPrefix(key, "poll_") {
					t.Fatalf("ModeOmit must strip poll_* key %q", key)
				}
			}
			if gotSettings["visibility"] != "PUBLIC" {
				t.Fatalf("ModeOmit must keep non-poll settings")
			}
		default:
			if err != nil {
				// Error atomicity: no half-mutated body or poll_* keys.
				if gotBody != body {
					t.Fatalf("Resolve mutated body on error (%v): %q -> %q", err, body, gotBody)
				}
				for key := range gotSettings {
					if strings.HasPrefix(key, "poll_") {
						t.Fatalf("Resolve left partial poll key %q on error (%v)", key, err)
					}
				}
			} else if dest.Mode == publicationpoll.ModeText {
				for key := range gotSettings {
					if strings.HasPrefix(key, "poll_") {
						t.Fatalf("ModeText must not emit poll_* key %q", key)
					}
				}
				if !strings.Contains(gotBody, strings.TrimSpace(question)) {
					t.Fatalf("ModeText must include trimmed question")
				}
			}
		}

		// ResolveJoined rejection & immutability rules.
		jBody, jSettings, jErr := publicationpoll.ResolveJoined([]map[string]any{{}, source}, "acc-1", provider, outputProfile, body, settings)
		if !reflect.DeepEqual(settings, settingsBefore) {
			t.Fatalf("ResolveJoined mutated caller settings map")
		}
		if dest.Mode == publicationpoll.ModeNative || dest.Mode == publicationpoll.ModeCustom || dest.Mode == publicationpoll.ModeLegacy || dest.Mode == "" {
			if jErr == nil {
				t.Fatalf("ResolveJoined must reject mode %q", dest.Mode)
			}
		}
		if jErr != nil && (jBody != body || !reflect.DeepEqual(jSettings, settingsBefore)) {
			t.Fatalf("ResolveJoined mutated output on error (%v)", jErr)
		}
	})
}
