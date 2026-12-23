package capabilities

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestUnsupportedSettingsAreNamedInPlainWords(t *testing.T) {
	for _, tc := range []struct {
		provider, key, name string
	}{
		{ProviderX, "first_comment", "First comment"},
		{ProviderBluesky, "poll_options", "Poll"},
		{ProviderX, "retired_option", "Retired option"},
	} {
		capability, ok := Find(tc.provider, models.ContentProfileShortText)
		require.True(t, ok)
		issues := validateUnsupportedSettings(capability, map[string]any{tc.key: "value"})
		require.Len(t, issues, 1)
		require.Equal(t, "unsupported_setting", issues[0].Code)
		require.Equal(t, tc.key, issues[0].Field, "clients still get the key")
		require.Contains(t, issues[0].Message, tc.name)
		require.NotContains(t, issues[0].Message, tc.key)
	}
}
