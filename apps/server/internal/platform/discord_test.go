package platform

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestDiscordPublishWithMediaStreamsMultipart(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodPost || req.URL.Host != "discord.com" || req.URL.Query().Get("wait") != "true" {
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
		}
		reader, err := req.MultipartReader()
		if err != nil {
			t.Fatalf("reading multipart request: %v", err)
		}
		var payload map[string]any
		files := map[string]string{}
		for {
			part, err := reader.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil {
				t.Fatalf("reading multipart part: %v", err)
			}
			data, _ := io.ReadAll(part)
			if part.FormName() == "payload_json" {
				if err := json.Unmarshal(data, &payload); err != nil {
					t.Fatalf("decoding payload_json: %v", err)
				}
			} else {
				files[part.FileName()] = string(data)
			}
		}
		if payload["content"] != "Launch update" {
			t.Fatalf("unexpected payload %#v", payload)
		}
		allowed := payload["allowed_mentions"].(map[string]any)
		if len(allowed["parse"].([]any)) != 0 {
			t.Fatalf("expected mentions to be disabled: %#v", allowed)
		}
		attachments := payload["attachments"].([]any)
		first := attachments[0].(map[string]any)
		if first["description"] != "Dashboard screenshot" {
			t.Fatalf("expected attachment description: %#v", first)
		}
		if files["dashboard.png"] != "png-data" || files["notes.txt"] != "notes-data" {
			t.Fatalf("unexpected files %#v", files)
		}
		return jsonResponse(req, `{"id":"message-123"}`), nil
	})}

	adapter := NewDiscordAdapter()
	messageID, err := adapter.PublishWithMedia(
		context.Background(),
		"https://discord.com/api/webhooks/123/token",
		"",
		&PublishRequest{
			Content:       " Launch update ",
			MediaAltTexts: []string{"Dashboard screenshot", ""},
		},
		[]UploadMediaRequest{
			{Filename: "../dashboard.png", Reader: strings.NewReader("png-data")},
			{Filename: "notes.txt", Reader: strings.NewReader("notes-data")},
		},
	)
	if err != nil {
		t.Fatalf("PublishWithMedia returned error: %v", err)
	}
	if messageID.ExternalID != "message-123" {
		t.Fatalf("unexpected message ID %q", messageID)
	}
}

func TestDiscordWebhookVerificationDoesNotFollowRedirects(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{
			StatusCode: http.StatusFound,
			Header:     http.Header{"Location": {"https://example.com/collect"}},
			Body:       io.NopCloser(strings.NewReader("")),
			Request:    req,
		}, nil
	})}

	_, err := NewDiscordAdapter().GetProfile(t.Context(), "https://discord.com/api/webhooks/123/secret")
	if err == nil {
		t.Fatal("expected redirect response to fail verification")
	}
	if calls != 1 {
		t.Fatalf("expected one Discord request, got %d", calls)
	}
}

func TestDiscordBotAuthURLUsesInstallAndGuildSelectionScopes(t *testing.T) {
	adapter := NewDiscordBotAdapter("app-123", "secret", "bot-secret", "https://openpost.test/api/v1/accounts/discord/callback")
	raw, _ := adapter.GenerateAuthURL("state-token")
	parsed, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Host != "discord.com" || parsed.Path != "/oauth2/authorize" {
		t.Fatalf("unexpected authorization URL %s", raw)
	}
	query := parsed.Query()
	if query.Get("state") != "state-token" || query.Get("scope") != "identify guilds bot" {
		t.Fatalf("unexpected OAuth query %v", query)
	}
	// Discord requires View Channel, Send Messages, Embed Links, Attach Files, and Read Message History.
	if query.Get("permissions") != "117760" {
		t.Fatalf("unexpected bot permissions %q", query.Get("permissions"))
	}
}

func TestDiscordBotExchangesAuthorizationCodeWithoutBotToken(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodPost || req.URL.Path != "/api/v10/oauth2/token" {
			t.Fatalf("unexpected exchange request %s %s", req.Method, req.URL.String())
		}
		if req.Header.Get("Authorization") != "Basic YXBwLTEyMzpjbGllbnQtc2VjcmV0" {
			t.Fatalf("unexpected client authorization %q", req.Header.Get("Authorization"))
		}
		body, _ := io.ReadAll(req.Body)
		values, err := url.ParseQuery(string(body))
		if err != nil || values.Get("code") != "provider-code" || values.Get("grant_type") != "authorization_code" {
			t.Fatalf("unexpected exchange body %q", body)
		}
		return jsonResponse(req, `{"access_token":"user-oauth-token","refresh_token":"user-refresh","expires_in":604800,"token_type":"Bearer","scope":"identify guilds","guild":{"id":"100","name":"Owned"}}`), nil
	})}

	result, err := NewDiscordBotAdapter("app-123", "client-secret", "global-bot-token", "https://openpost.test/callback").ExchangeCode(t.Context(), "provider-code", nil)
	if err != nil {
		t.Fatal(err)
	}
	if result.AccessToken != "user-oauth-token" || result.Extra["connection_type"] != "bot" || result.Extra["authorized_guild_id"] != "100" {
		t.Fatalf("unexpected token result %#v", result)
	}
	encoded, _ := json.Marshal(result)
	if strings.Contains(string(encoded), "global-bot-token") {
		t.Fatalf("global bot token leaked into OAuth result: %s", encoded)
	}
}

func TestDiscordBotRejectsTokenResponseWithoutAuthorizedGuild(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return jsonResponse(req, `{"access_token":"user-oauth-token","expires_in":604800,"token_type":"Bearer","scope":"identify guilds"}`), nil
	})}
	_, err := NewDiscordBotAdapter("app-123", "client-secret", "global-bot-token", "https://openpost.test/callback").ExchangeCode(t.Context(), "provider-code", nil)
	require.Error(t, err)
}

func TestDiscordBotAcceptsRealOAuthResponseWithoutBotInScope(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return jsonResponse(req, `{"access_token":"user-oauth-token","refresh_token":"user-refresh","expires_in":604800,"token_type":"Bearer","scope":"identify guilds","guild":{"id":"100","name":"Owned"}}`), nil
	})}

	result, err := NewDiscordBotAdapter("app-123", "client-secret", "global-bot-token", "https://openpost.test/callback").ExchangeCode(t.Context(), "provider-code", nil)
	require.NoError(t, err, "Discord omits 'bot' from the token response scope string")
	require.Equal(t, "100", result.Extra["authorized_guild_id"])
}

func TestDiscordBotGuildSelectionRechecksManageabilityAndInstallation(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Path {
		case "/api/v10/users/@me/guilds":
			if req.Header.Get("Authorization") != "Bearer user-token" || req.URL.Query().Get("with_counts") != "true" {
				t.Fatalf("unexpected guild authorization: %s", req.Header.Get("Authorization"))
			}
			return jsonResponse(req, `[
				{"id":"100","name":"Owned","owner":true,"permissions":"0","approximate_member_count":12},
				{"id":"200","name":"Foreign","owner":false,"permissions":"0"},
				{"id":"300","name":"Not installed","owner":true,"permissions":"0"},
				{"id":"400","name":"Managed","owner":false,"permissions":"32"}
			]`), nil
		case "/api/v10/guilds/100":
			return jsonResponse(req, `{"id":"100","name":"Owned"}`), nil
		case "/api/v10/guilds/400":
			return jsonResponse(req, `{"id":"400","name":"Managed"}`), nil
		case "/api/v10/guilds/300":
			return &http.Response{StatusCode: http.StatusNotFound, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"code":10004}`)), Request: req}, nil
		default:
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
			return nil, errors.New("unexpected request")
		}
	})}

	adapter := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback")

	// Missing authorized_guild_id is refused.
	_, err := adapter.ListAccountSelections(t.Context(), &TokenResult{AccessToken: "user-token"})
	require.Error(t, err)
	_, err = adapter.SelectAccount(t.Context(), &TokenResult{AccessToken: "user-token"}, "100")
	require.Error(t, err)

	// Unmanageable or uninstalled guilds are refused even if authorized_guild_id matches.
	unmanageable, err := adapter.ListAccountSelections(t.Context(), &TokenResult{AccessToken: "user-token", Extra: map[string]string{"authorized_guild_id": "200"}})
	require.NoError(t, err)
	require.Empty(t, unmanageable)
	_, err = adapter.SelectAccount(t.Context(), &TokenResult{AccessToken: "user-token", Extra: map[string]string{"authorized_guild_id": "200"}}, "200")
	require.Error(t, err)

	uninstalled, err := adapter.ListAccountSelections(t.Context(), &TokenResult{AccessToken: "user-token", Extra: map[string]string{"authorized_guild_id": "300"}})
	require.NoError(t, err)
	require.Empty(t, uninstalled)

	// Owned or managed installed guild matching authorized_guild_id succeeds.
	ownedToken := &TokenResult{AccessToken: "user-token", Extra: map[string]string{"authorized_guild_id": "100"}}
	options, err := adapter.ListAccountSelections(t.Context(), ownedToken)
	require.NoError(t, err)
	if len(options) != 1 || options[0].ID != "100" || options[0].Extra["members"] != "12" {
		t.Fatalf("unexpected owned guild options %#v", options)
	}
	selected, err := adapter.SelectAccount(t.Context(), ownedToken, "100")
	require.NoError(t, err)
	if selected.AccountID != "100" || selected.Token.AccessToken != "discord-guild:100" || selected.CapabilityState["connection_type"] != "bot" {
		t.Fatalf("unexpected selected guild %#v", selected)
	}

	managedToken := &TokenResult{AccessToken: "user-token", Extra: map[string]string{"authorized_guild_id": "400"}}
	managedOptions, err := adapter.ListAccountSelections(t.Context(), managedToken)
	require.NoError(t, err)
	require.Len(t, managedOptions, 1)
	require.Equal(t, "400", managedOptions[0].ID)
}

func TestDiscordBotPinsSelectionToGuildAuthorizedInOAuthTokenResponse(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Path {
		case "/api/v10/oauth2/token":
			return jsonResponse(req, `{"access_token":"user-token","refresh_token":"user-refresh","expires_in":604800,"token_type":"Bearer","scope":"identify guilds","guild":{"id":"100","name":"Owned"}}`), nil
		case "/api/v10/users/@me/guilds":
			return jsonResponse(req, `[
				{"id":"100","name":"Owned","owner":true,"permissions":"0","approximate_member_count":12},
				{"id":"400","name":"Other Managed","owner":false,"permissions":"32"}
			]`), nil
		case "/api/v10/guilds/100":
			return jsonResponse(req, `{"id":"100","name":"Owned"}`), nil
		case "/api/v10/guilds/400":
			return jsonResponse(req, `{"id":"400","name":"Other Managed"}`), nil
		default:
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
			return nil, errors.New("unexpected request")
		}
	})}

	adapter := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback")
	token, err := adapter.ExchangeCode(t.Context(), "provider-code", nil)
	require.NoError(t, err)

	options, err := adapter.ListAccountSelections(t.Context(), token)
	require.NoError(t, err)
	require.Len(t, options, 1, "only the guild returned in Discord's OAuth token response may be offered")
	require.Equal(t, "100", options[0].ID)

	_, err = adapter.SelectAccount(t.Context(), token, "400")
	require.Error(t, err, "selecting another guild not authorized in the OAuth token response must be refused")

	selected, err := adapter.SelectAccount(t.Context(), token, "100")
	require.NoError(t, err)
	require.Equal(t, "100", selected.AccountID)
}

func TestDiscordBotListsOnlyPermittedTextAndAnnouncementChannels(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.Header.Get("Authorization") != "Bot global-bot-token" {
			t.Fatalf("bot authorization missing from %s", req.URL.Path)
		}
		switch req.URL.Path {
		case "/api/v10/guilds/100":
			return jsonResponse(req, `{"id":"100","roles":[{"id":"100","permissions":"3072"},{"id":"role-1","permissions":"0"}]}`), nil
		case "/api/v10/users/@me":
			return jsonResponse(req, `{"id":"bot-1","username":"OpenPost"}`), nil
		case "/api/v10/guilds/100/members/bot-1":
			return jsonResponse(req, `{"roles":["role-1"],"user":{"id":"bot-1"}}`), nil
		case "/api/v10/guilds/100/channels":
			return jsonResponse(req, `[
				{"id":"text","guild_id":"100","name":"general","type":0,"position":2},
				{"id":"announcement","guild_id":"100","name":"announcements","type":5,"position":1},
				{"id":"voice","guild_id":"100","name":"voice","type":2,"position":3},
				{"id":"foreign","guild_id":"999","name":"foreign","type":0,"position":4},
				{"id":"denied","guild_id":"100","name":"private","type":0,"position":5,"permission_overwrites":[{"id":"100","type":0,"allow":"0","deny":"2048"}]}
			]`), nil
		default:
			t.Fatalf("unexpected request %s", req.URL.String())
			return nil, errors.New("unexpected request")
		}
	})}

	adapter := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback")
	groups, err := adapter.ListDestinationOptions(t.Context(), "discord-guild:100", DestinationOptionsInput{})
	if err != nil {
		t.Fatal(err)
	}
	got := groups["discord_channels"]
	if len(got) != 2 || got[0].Value != "announcement" || got[1].Value != "text" {
		t.Fatalf("unexpected permitted channels %#v", got)
	}
}

func TestDiscordBotAttachmentPermissionLossFailsBeforeMessageMutation(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	messageMutations := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		switch request.URL.Path {
		case "/api/v10/guilds/100":
			// View Channel and Send Messages are granted, Attach Files is not.
			return jsonResponse(request, `{"id":"100","roles":[{"id":"100","permissions":"3072"}]}`), nil
		case "/api/v10/users/@me":
			return jsonResponse(request, `{"id":"bot-1"}`), nil
		case "/api/v10/guilds/100/members/bot-1":
			return jsonResponse(request, `{"user":{"id":"bot-1"}}`), nil
		case "/api/v10/guilds/100/channels":
			return jsonResponse(request, `[{"id":"channel-1","guild_id":"100","name":"general","type":0}]`), nil
		case "/api/v10/channels/channel-1/messages":
			messageMutations++
			_, _ = io.Copy(io.Discard, request.Body)
			return jsonResponse(request, `{"id":"message-1","channel_id":"channel-1"}`), nil
		default:
			t.Fatalf("unexpected request %s", request.URL.String())
			return nil, errors.New("unexpected request")
		}
	})}

	writeStarted := false
	request := &PublishRequest{Content: "Launch update", Settings: map[string]interface{}{"channel_id": "channel-1"}}
	request.SetWriteFence(func(PublishResult) error { writeStarted = true; return nil }, nil)
	_, err := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback").PublishWithMedia(
		t.Context(), "ignored", "100", request,
		[]UploadMediaRequest{{MimeType: "image/png", Filename: "launch.png", Size: 11, Reader: strings.NewReader("image-bytes")}},
	)
	var providerError *HTTPError
	if !errors.As(err, &providerError) || providerError.Code != discordAttachmentPermissionLostCode || writeStarted || messageMutations != 0 {
		t.Fatalf("attachment permission loss must block before write: error %v, started %t, mutations %d", err, writeStarted, messageMutations)
	}
}

func TestDiscordBotPermissionLossFailsBeforeMessageMutation(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	postCalls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method == http.MethodPost {
			postCalls++
			t.Fatalf("message mutation must not run after permission loss")
		}
		switch req.URL.Path {
		case "/api/v10/guilds/100":
			return jsonResponse(req, `{"id":"100","roles":[{"id":"100","permissions":"3072"}]}`), nil
		case "/api/v10/users/@me":
			return jsonResponse(req, `{"id":"bot-1"}`), nil
		case "/api/v10/guilds/100/members/bot-1":
			return jsonResponse(req, `{"user":{"id":"bot-1"}}`), nil
		case "/api/v10/guilds/100/channels":
			return jsonResponse(req, `[{"id":"channel-1","guild_id":"100","name":"private","type":0,"permission_overwrites":[{"id":"100","type":0,"allow":"0","deny":"2048"}]}]`), nil
		default:
			t.Fatalf("unexpected request %s", req.URL.String())
			return nil, errors.New("unexpected request")
		}
	})}

	writeStarted := false
	req := &PublishRequest{Content: "Do not send", Settings: map[string]interface{}{"channel_id": "channel-1"}}
	req.SetWriteFence(func(PublishResult) error { writeStarted = true; return nil }, nil)
	_, err := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback").Publish(t.Context(), "ignored", "100", req)
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) || providerErr.StatusCode != http.StatusForbidden || providerErr.Code != discordChannelPermissionLostCode {
		t.Fatalf("expected safe permission error, got %v", err)
	}
	if writeStarted || postCalls != 0 {
		t.Fatalf("mutation boundary crossed after permission loss: write=%v posts=%d", writeStarted, postCalls)
	}
}

func TestDiscordBotRolePermissionLossRejectsExplicitIdentityBeforeWrite(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	postCalls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method == http.MethodPost {
			postCalls++
			t.Fatal("message must not be sent after role mention permission loss")
		}
		switch req.URL.Path {
		case "/api/v10/guilds/100":
			return jsonResponse(req, `{"id":"100","roles":[{"id":"100","permissions":"3072"},{"id":"role-1","name":"Launch crew","permissions":"0","mentionable":false}]}`), nil
		case "/api/v10/users/@me":
			return jsonResponse(req, `{"id":"bot-1"}`), nil
		case "/api/v10/guilds/100/members/bot-1":
			return jsonResponse(req, `{"user":{"id":"bot-1"}}`), nil
		case "/api/v10/guilds/100/channels":
			return jsonResponse(req, `[{"id":"channel-1","guild_id":"100","name":"launches","type":0}]`), nil
		default:
			t.Fatalf("unexpected request %s", req.URL.String())
			return nil, errors.New("unexpected request")
		}
	})}

	writeStarted := false
	req := &PublishRequest{Content: "Do not mention", Settings: map[string]interface{}{
		"channel_id": "channel-1", "mention_policy": "selected", "mention_role_ids": []string{"role-1"},
	}}
	req.SetWriteFence(func(PublishResult) error { writeStarted = true; return nil }, nil)
	_, err := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback").Publish(t.Context(), "ignored", "100", req)
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) || providerErr.Code != discordMentionPermissionLostCode {
		t.Fatalf("expected mention permission error, got %v", err)
	}
	if writeStarted || postCalls != 0 {
		t.Fatalf("write fence crossed after mention permission loss: write=%v posts=%d", writeStarted, postCalls)
	}
}

func TestDiscordBotUnauthorizedMessageSendNormalizesInstanceTokenCode(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Path {
		case "/api/v10/guilds/100":
			return jsonResponse(req, `{"id":"100","roles":[{"id":"100","permissions":"3072"}]}`), nil
		case "/api/v10/users/@me":
			return jsonResponse(req, `{"id":"bot-1"}`), nil
		case "/api/v10/guilds/100/members/bot-1":
			return jsonResponse(req, `{"user":{"id":"bot-1"}}`), nil
		case "/api/v10/guilds/100/channels":
			return jsonResponse(req, `[{"id":"channel-1","guild_id":"100","name":"general","type":0}]`), nil
		case "/api/v10/channels/channel-1/messages":
			return &http.Response{
				StatusCode: http.StatusUnauthorized, Header: http.Header{},
				Body: io.NopCloser(strings.NewReader(`{"message": "401: Unauthorized", "code": 0}`)), Request: req,
			}, nil
		default:
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
			return nil, errors.New("unexpected request")
		}
	})}

	req := &PublishRequest{Content: "Ship it", Settings: map[string]interface{}{"channel_id": "channel-1"}}
	_, err := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback").Publish(t.Context(), "ignored", "100", req)
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		t.Fatalf("expected provider failure, got %v", err)
	}
	if providerErr.Code != "discord:bot_token_invalid" || providerErr.StatusCode != http.StatusUnauthorized {
		t.Fatalf("instance bot token rejection was not normalized: %#v", providerErr)
	}
}

func TestDiscordBotUserOAuthUnauthorizedKeepsProviderFailure(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path != "/api/v10/users/@me" || req.Header.Get("Authorization") != "Bearer user-token" {
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
			return nil, errors.New("unexpected request")
		}
		return &http.Response{
			StatusCode: http.StatusUnauthorized, Header: http.Header{},
			Body: io.NopCloser(strings.NewReader(`{"message": "401: Unauthorized", "code": 0}`)), Request: req,
		}, nil
	})}

	// GetProfile authenticates with the user's OAuth token, so its rejection
	// must never surface as the instance bot token's configuration failure.
	_, err := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback").GetProfile(t.Context(), "user-token")
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		t.Fatalf("expected provider failure, got %v", err)
	}
	if providerErr.Code == "discord:bot_token_invalid" {
		t.Fatalf("user oauth rejection was misclassified as instance bot token failure: %#v", providerErr)
	}
}

func TestDiscordBotEveryoneMentionPolicyRequiresPermissionBeforeWrite(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	t.Run("blocks without MENTION_EVERYONE permission", func(t *testing.T) {
		postCalls := 0
		httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			if req.Method == http.MethodPost {
				postCalls++
				t.Fatal("message must not be sent without MENTION_EVERYONE permission")
			}
			switch req.URL.Path {
			case "/api/v10/guilds/100":
				return jsonResponse(req, `{"id":"100","roles":[{"id":"100","permissions":"3072"}]}`), nil
			case "/api/v10/users/@me":
				return jsonResponse(req, `{"id":"bot-1"}`), nil
			case "/api/v10/guilds/100/members/bot-1":
				return jsonResponse(req, `{"user":{"id":"bot-1"}}`), nil
			case "/api/v10/guilds/100/channels":
				return jsonResponse(req, `[{"id":"channel-1","guild_id":"100","name":"announcements","type":5}]`), nil
			default:
				t.Fatalf("unexpected request %s", req.URL.String())
				return nil, errors.New("unexpected request")
			}
		})}

		writeStarted := false
		req := &PublishRequest{Content: "@everyone launch is live", Settings: map[string]interface{}{
			"channel_id": "channel-1", "mention_policy": "everyone",
		}}
		req.SetWriteFence(func(PublishResult) error { writeStarted = true; return nil }, nil)
		_, err := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback").Publish(t.Context(), "ignored", "100", req)
		var providerErr *HTTPError
		if !errors.As(err, &providerErr) || providerErr.Code != discordMentionPermissionLostCode {
			t.Fatalf("expected mention permission error, got %v", err)
		}
		if writeStarted || postCalls != 0 {
			t.Fatalf("write fence crossed without permission: write=%v posts=%d", writeStarted, postCalls)
		}
	})

	t.Run("allows @everyone and @here when permitted", func(t *testing.T) {
		var sentPayload map[string]any
		httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			switch req.URL.Path {
			case "/api/v10/guilds/100":
				// View Channel (1024) | Send Messages (2048) | Mention Everyone (131072) = 134144
				return jsonResponse(req, `{"id":"100","roles":[{"id":"100","permissions":"134144"}]}`), nil
			case "/api/v10/users/@me":
				return jsonResponse(req, `{"id":"bot-1"}`), nil
			case "/api/v10/guilds/100/members/bot-1":
				return jsonResponse(req, `{"user":{"id":"bot-1"}}`), nil
			case "/api/v10/guilds/100/channels":
				return jsonResponse(req, `[{"id":"channel-1","guild_id":"100","name":"announcements","type":5}]`), nil
			case "/api/v10/channels/channel-1/messages":
				data, _ := io.ReadAll(req.Body)
				if err := json.Unmarshal(data, &sentPayload); err != nil {
					t.Fatalf("decoding message payload: %v", err)
				}
				return jsonResponse(req, `{"id":"msg-1","channel_id":"channel-1"}`), nil
			default:
				t.Fatalf("unexpected request %s", req.URL.String())
				return nil, errors.New("unexpected request")
			}
		})}

		req := &PublishRequest{Content: "@everyone launch is live", Settings: map[string]interface{}{
			"channel_id": "channel-1", "mention_policy": "everyone",
		}}
		result, err := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback").Publish(t.Context(), "ignored", "100", req)
		if err != nil {
			t.Fatalf("Publish returned error: %v", err)
		}
		if result.ExternalID != "msg-1" {
			t.Fatalf("unexpected message id %q", result.ExternalID)
		}
		allowed := sentPayload["allowed_mentions"].(map[string]any)
		parse := allowed["parse"].([]any)
		if len(parse) != 1 || parse[0] != "everyone" || allowed["replied_user"] != false {
			t.Fatalf("unexpected allowed_mentions %#v", allowed)
		}
		if _, hasUsers := allowed["users"]; hasUsers {
			t.Fatalf("expected no user list on everyone policy: %#v", allowed)
		}
		if _, hasRoles := allowed["roles"]; hasRoles {
			t.Fatalf("expected no role list on everyone policy: %#v", allowed)
		}
	})
}

func TestDiscordBotCapabilitiesExposeEveryonePolicyOnlyWhenPermitted(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	for _, tc := range []struct {
		name             string
		channelID        string
		rolesJSON        string
		appFlagsJSON     string
		wantPolicyAvail  bool
		wantPolicyOption []string
	}{
		{
			name:             "channel not permitted",
			channelID:        "channel-denied",
			rolesJSON:        `[{"id":"100","permissions":"134144"},{"id":"role-1","name":"Launch","permissions":"0","mentionable":true}]`,
			appFlagsJSON:     `{"id":"app-1","flags":16384}`,
			wantPolicyAvail:  false,
			wantPolicyOption: []string{"none"},
		},
		{
			name:             "member search only",
			channelID:        "channel-1",
			rolesJSON:        `[{"id":"100","permissions":"3072"}]`,
			appFlagsJSON:     `{"id":"app-1","flags":16384}`,
			wantPolicyAvail:  true,
			wantPolicyOption: []string{"none", "selected"},
		},
		{
			name:             "mentionable role only",
			channelID:        "channel-1",
			rolesJSON:        `[{"id":"100","permissions":"3072"},{"id":"role-1","name":"Launch","permissions":"0","mentionable":true}]`,
			appFlagsJSON:     `{"id":"app-1","flags":0}`,
			wantPolicyAvail:  true,
			wantPolicyOption: []string{"none", "selected"},
		},
		{
			name:             "mention everyone permission with no extra roles",
			channelID:        "channel-1",
			rolesJSON:        `[{"id":"100","permissions":"134144"}]`,
			appFlagsJSON:     `{"id":"app-1","flags":0}`,
			wantPolicyAvail:  true,
			wantPolicyOption: []string{"none", "everyone"},
		},
		{
			name:             "mention everyone and roles",
			channelID:        "channel-1",
			rolesJSON:        `[{"id":"100","permissions":"134144"},{"id":"role-1","name":"Launch","permissions":"0","mentionable":false}]`,
			appFlagsJSON:     `{"id":"app-1","flags":0}`,
			wantPolicyAvail:  true,
			wantPolicyOption: []string{"none", "selected", "everyone"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				switch req.URL.Path {
				case "/api/v10/guilds/100":
					return jsonResponse(req, `{"id":"100","roles":`+tc.rolesJSON+`}`), nil
				case "/api/v10/users/@me":
					return jsonResponse(req, `{"id":"bot-1"}`), nil
				case "/api/v10/guilds/100/members/bot-1":
					return jsonResponse(req, `{"user":{"id":"bot-1"}}`), nil
				case "/api/v10/guilds/100/channels":
					return jsonResponse(req, `[{"id":"channel-1","guild_id":"100","name":"announcements","type":5}]`), nil
				case "/api/v10/oauth2/applications/@me":
					return jsonResponse(req, tc.appFlagsJSON), nil
				default:
					t.Fatalf("unexpected request %s", req.URL.String())
					return nil, errors.New("unexpected request")
				}
			})}

			result, err := NewDiscordBotAdapter("app", "secret", "global-bot-token", "https://openpost.test/callback").
				ResolveAccountPublishingCapabilities(t.Context(), "discord-guild:100", AccountCapabilityInput{
					Settings: map[string]any{"channel_id": tc.channelID},
				})
			if err != nil {
				t.Fatalf("ResolveAccountPublishingCapabilities returned error: %v", err)
			}
			if result.AvailableFeatures["mention_policy"] != tc.wantPolicyAvail {
				t.Fatalf("mention_policy available = %v, want %v", result.AvailableFeatures["mention_policy"], tc.wantPolicyAvail)
			}
			gotOptions := result.SettingOptions["mention_policy"]
			if strings.Join(gotOptions, ",") != strings.Join(tc.wantPolicyOption, ",") {
				t.Fatalf("mention_policy options = %v, want %v", gotOptions, tc.wantPolicyOption)
			}
		})
	}
}

func TestDiscordKeepsTheMessageIDWhenItAnswersBeforeTheUploadEnds(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.NoError(t, req.Body.Close())
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"id":"42"}`)), Request: req}, nil
	})}
	result, err := NewDiscordAdapter().PublishWithMedia(t.Context(), "https://discord.com/api/webhooks/1/token", "", &PublishRequest{Content: "Hello"},
		[]UploadMediaRequest{{Filename: "chart.png", Reader: strings.NewReader("image")}})
	require.NoError(t, err)
	require.Equal(t, "42", result.ExternalID)
}
