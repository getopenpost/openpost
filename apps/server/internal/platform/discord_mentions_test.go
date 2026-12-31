package platform

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"testing"

	"github.com/openpost/backend/internal/posttext"
	"github.com/stretchr/testify/require"
)

// View Channel (1024) | Send Messages (2048).
const discordTestSendPermissions = "3072"

// View Channel | Send Messages | Mention Everyone (131072).
const discordTestMentionEveryonePermissions = "134144"

func discordMentionTestTransport(t *testing.T, everyonePermissions string, onMessage func(map[string]any)) roundTripFunc {
	t.Helper()
	return func(req *http.Request) (*http.Response, error) {
		switch req.URL.Path {
		case "/api/v10/guilds/100":
			return jsonResponse(req, `{"id":"100","roles":[`+
				`{"id":"100","permissions":"`+everyonePermissions+`"},`+
				`{"id":"555","name":"Launch crew","permissions":"0","mentionable":true},`+
				`{"id":"556","name":"Launch bot","permissions":"0","mentionable":true,"managed":true},`+
				`{"id":"557","name":"Moderators","permissions":"0","mentionable":false}]}`), nil
		case "/api/v10/users/@me":
			return jsonResponse(req, `{"id":"bot-1"}`), nil
		case "/api/v10/guilds/100/members/bot-1":
			return jsonResponse(req, `{"user":{"id":"bot-1"}}`), nil
		case "/api/v10/guilds/100/channels":
			return jsonResponse(req, `[{"id":"channel-1","guild_id":"100","name":"announcements","type":5}]`), nil
		case "/api/v10/oauth2/applications/@me":
			return jsonResponse(req, `{"id":"app","flags":0}`), nil
		case "/api/v10/channels/channel-1/messages":
			if onMessage == nil {
				t.Fatal("message must not be sent")
			}
			data, _ := io.ReadAll(req.Body)
			var payload map[string]any
			require.NoError(t, json.Unmarshal(data, &payload))
			onMessage(payload)
			return jsonResponse(req, `{"id":"msg-1","channel_id":"channel-1"}`), nil
		default:
			t.Fatalf("unexpected request %s", req.URL.String())
			return nil, errors.New("unexpected request")
		}
	}
}

func discordSelectedMentions(spans ...posttext.MentionSpan) map[string]any {
	return map[string]any{
		"channel_id":               "channel-1",
		posttext.NativeSettingsKey: posttext.Projection{Mentions: posttext.Mentions{Version: 1, Spans: spans}},
	}
}

func TestDiscordBroadcastCandidatesCarryTheirGuild(t *testing.T) {
	candidates := discordEveryoneCandidates("123", "", true)
	require.Len(t, candidates, 2)
	for _, candidate := range candidates {
		require.Equal(t, "123", candidate.Target.Authority)
	}
}

func TestDiscordBotRejectsBroadcastFromAnotherGuildBeforeWrite(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()
	httpClient = &http.Client{Transport: discordMentionTestTransport(t, discordTestMentionEveryonePermissions, nil)}
	adapter := NewDiscordBotAdapter("app", "secret", "bot-token", "https://openpost.test/callback")
	const body = "@here"
	span := posttext.MentionSpan{Start: 0, End: len(body), Text: body, Target: posttext.MentionTarget{
		Provider: "discord", Kind: "everyone", ID: "here", Authority: "200",
	}}
	req := &PublishRequest{Content: body, Settings: discordSelectedMentions(span)}
	writeStarted := false
	req.SetWriteFence(func(PublishResult) error { writeStarted = true; return nil }, nil)

	var providerErr *HTTPError
	require.ErrorAs(t, adapter.ValidateMentionTargets(t.Context(), discordGuildCredentialPrefix+"100", req), &providerErr)
	require.Equal(t, "discord_mentions_invalid", providerErr.Code)
	_, err := adapter.Publish(t.Context(), "ignored", "100", req)
	require.ErrorAs(t, err, &providerErr)
	require.Equal(t, "discord_mentions_invalid", providerErr.Code)
	require.False(t, writeStarted)
}

func TestDiscordBotPublishesSelectedMentionsAsTagsThatPing(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	body := "Hey @Launch crew, @everyone: v2 is live. Examples: @here and <@&555>"
	role := posttext.MentionSpan{Start: 4, End: 16, Text: "@Launch crew", Target: posttext.MentionTarget{Provider: "discord", Kind: "role", ID: "555"}}
	everyone := posttext.MentionSpan{Start: 18, End: 27, Text: "@everyone", Target: posttext.MentionTarget{Provider: "discord", Kind: "everyone", ID: "everyone"}}
	var sent map[string]any
	httpClient = &http.Client{Transport: discordMentionTestTransport(t, discordTestMentionEveryonePermissions, func(payload map[string]any) { sent = payload })}

	req := &PublishRequest{Content: body, Settings: discordSelectedMentions(role, everyone)}
	_, err := NewDiscordBotAdapter("app", "secret", "bot-token", "https://openpost.test/callback").Publish(t.Context(), "ignored", "100", req)
	require.NoError(t, err)

	require.Equal(t, "Hey <@&555>, @everyone: v2 is live. Examples: @\u200bhere and <@\u200b&555>", sent["content"])
	require.Equal(t, map[string]any{"parse": []any{"everyone"}, "roles": []any{"555"}, "replied_user": false}, sent["allowed_mentions"])
}

func TestDiscordBotSelectedEveryoneWithoutPermissionFailsBeforeWrite(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	body := "@here standup"
	here := posttext.MentionSpan{Start: 0, End: 5, Text: "@here", Target: posttext.MentionTarget{Provider: "discord", Kind: "everyone", ID: "here"}}
	httpClient = &http.Client{Transport: discordMentionTestTransport(t, discordTestSendPermissions, nil)}
	adapter := NewDiscordBotAdapter("app", "secret", "bot-token", "https://openpost.test/callback")

	req := &PublishRequest{Content: body, Settings: discordSelectedMentions(here)}
	var providerErr *HTTPError
	require.ErrorAs(t, adapter.ValidateMentionTargets(t.Context(), discordGuildCredentialPrefix+"100", req), &providerErr)
	require.Equal(t, discordMentionPermissionLostCode, providerErr.Code)

	writeStarted := false
	req.SetWriteFence(func(PublishResult) error { writeStarted = true; return nil }, nil)
	_, err := adapter.Publish(t.Context(), "ignored", "100", req)
	require.ErrorAs(t, err, &providerErr)
	require.False(t, writeStarted)
}

func TestDiscordBotMentionLookupOffersOnlyPingableTargets(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()
	adapter := NewDiscordBotAdapter("app", "secret", "bot-token", "https://openpost.test/callback")
	credential := discordGuildCredentialPrefix + "100"

	labels := func(candidates []MentionCandidate) []string {
		result := make([]string, 0, len(candidates))
		for _, candidate := range candidates {
			result = append(result, candidate.Label)
		}
		return result
	}

	httpClient = &http.Client{Transport: discordMentionTestTransport(t, discordTestSendPermissions, nil)}
	candidates, err := adapter.LookupMentions(t.Context(), credential, "@la")
	require.NoError(t, err)
	require.Equal(t, []string{"@Launch crew"}, labels(candidates), "managed and unmentionable roles are not pingable, and members need the intent")
	require.Equal(t, posttext.MentionTarget{Provider: "discord", Kind: "role", ID: "555"}, candidates[0].Target)
	candidates, err = adapter.LookupMentions(t.Context(), credential, "ev")
	require.NoError(t, err)
	require.Empty(t, candidates, "@everyone needs the Mention Everyone permission")

	baseTransport := discordMentionTestTransport(t, discordTestMentionEveryonePermissions, nil)
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.NotEqual(t, "/api/v10/guilds/100/members/search", req.URL.Path)
		require.NotEqual(t, "/api/v10/oauth2/applications/@me", req.URL.Path)
		return baseTransport.RoundTrip(req)
	})}
	candidates, err = adapter.LookupMentions(t.Context(), credential, "")
	require.NoError(t, err)
	require.Equal(t, []string{"@everyone", "@here", "@Launch crew", "@Moderators"}, labels(candidates))
	candidates, err = adapter.LookupMentions(t.Context(), credential, "l")
	require.NoError(t, err)
	require.Equal(t, []string{"@Launch crew"}, labels(candidates))

	httpClient = &http.Client{Transport: baseTransport}
	candidates, err = adapter.LookupMentions(t.Context(), credential, "ev")
	require.NoError(t, err)
	require.Equal(t, []string{"@everyone"}, labels(candidates))
	candidates, err = adapter.LookupMentions(t.Context(), credential, "mod")
	require.NoError(t, err)
	require.Equal(t, []string{"@Moderators"}, labels(candidates), "Mention Everyone also allows unmentionable roles")
}

// Posts stored before selections had to be trimmed keep sending what they sent:
// the tag replaces the whole label, including the space at its end.
func TestDiscordStoredMentionWithTrailingSpaceKeepsItsReplacement(t *testing.T) {
	role := posttext.MentionTarget{Provider: "discord", Kind: "role", ID: "555"}
	for _, tc := range []struct{ name, authored, delivered, want string }{
		{"inside the text", "Hey @Launch crew !", "Hey @Launch crew !", "Hey <@&555>!"},
		{"at the end", "Hey @Launch crew ", "Hey @Launch crew", "Hey <@&555>"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			span := posttext.MentionSpan{Start: 4, End: 17, Text: "@Launch crew ", Target: role}
			projection, err := posttext.ForDelivery(tc.authored, tc.delivered, "discord", "", &posttext.Projection{Mentions: posttext.Mentions{Version: 1, Spans: []posttext.MentionSpan{span}}})
			require.NoError(t, err)
			encoded, allowance, err := encodeDiscordMentions(tc.delivered, "100", map[string]any{posttext.NativeSettingsKey: projection})
			require.NoError(t, err)
			require.Equal(t, tc.want, encoded)
			require.Equal(t, []string{"555"}, allowance.roles)
		})
	}
}

func TestDiscordLegacyMentionPolicyStillAppliesToUnselectedText(t *testing.T) {
	content := "@here and @everyone"
	settings := discordSelectedMentions(posttext.MentionSpan{Start: 0, End: 5, Text: "@here", Target: posttext.MentionTarget{Provider: "discord", Kind: "everyone", ID: "here"}})
	settings["mention_policy"] = "everyone"
	encoded, allowance, err := encodeDiscordMentions(content, "100", settings)
	require.NoError(t, err)
	require.Equal(t, content, encoded)
	require.True(t, allowance.everyone)
}

func TestDiscordBotChecksCombinedMentionLimitBeforeWrite(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()
	httpClient = &http.Client{Transport: discordMentionTestTransport(t, discordTestSendPermissions, nil)}
	settings := discordSelectedMentions(posttext.MentionSpan{Start: 0, End: 5, Text: "@crew", Target: posttext.MentionTarget{Provider: "discord", Kind: "role", ID: "555"}})
	settings["mention_policy"] = "selected"
	roles := make([]string, 100)
	for i := range roles {
		roles[i] = strconv.Itoa(1000 + i)
	}
	settings["mention_role_ids"] = roles
	req := &PublishRequest{Content: "@crew", Settings: settings}
	req.SetWriteFence(func(PublishResult) error { t.Fatal("too many mentions reached the write fence"); return nil }, nil)
	adapter := NewDiscordBotAdapter("app", "secret", "bot-token", "https://openpost.test/callback")
	_, err := adapter.Publish(t.Context(), "ignored", "100", req)
	var providerErr *HTTPError
	require.ErrorAs(t, err, &providerErr)
	require.Equal(t, "discord_mentions_limit", providerErr.Code)
}
