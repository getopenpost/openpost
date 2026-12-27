package config

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFounderChatSettings(t *testing.T) {
	cfg := Config{Edition: EditionCloud}
	require.NoError(t, cfg.validateFounderChat())
	cfg.FounderDiscordBotToken = "secret"
	require.Error(t, cfg.validateFounderChat())
	cfg.FounderDiscordChannelID = "123"
	cfg.FounderDiscordUserID = "456"
	require.NoError(t, cfg.validateFounderChat())
	cfg.Edition = EditionSelfHost
	require.Error(t, cfg.validateFounderChat())
}
