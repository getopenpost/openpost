package platform

import (
	"strings"
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/providerlimits"
	"github.com/stretchr/testify/require"
)

func TestValidateBlueskyTextBoundaries(t *testing.T) {
	t.Parallel()
	// Each family emoji is one grapheme and 25 UTF-8 bytes.
	byteLimit := strings.Repeat("👨‍👩‍👧‍👦", 120)
	for _, tc := range []struct {
		name, text string
		accepted   bool
	}{
		{"empty", "", true},
		{"ASCII", "Hello, world!", true},
		{"Japanese", "日本語の投稿", true},
		{"combining mark", "café", true},
		{"flag", "🇵🇹", true},
		{"mixed graphemes", "a 🇵🇹 👍🏽 ZWJ 👨‍👩‍👧‍👦 mix", true},
		{"below grapheme limit", strings.Repeat("a", 299), true},
		{"at grapheme limit", strings.Repeat("a", 300), true},
		{"above grapheme limit", strings.Repeat("a", 301), false},
		{"skin tones fit despite code point count", strings.Repeat("👍🏽", 300), true},
		{"skin tones above grapheme limit", strings.Repeat("👍🏽", 301), false},
		{"at byte limit", byteLimit, true},
		{"above byte limit within grapheme limit", byteLimit + "a", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := validateBlueskyText(tc.text)
			if tc.accepted {
				require.NoError(t, err)
			} else {
				require.Error(t, err)
			}
		})
	}
}

// TestXTextLimitsMatchCanonicalLimits fails when the X adapter's limits
// disagree with the canonical server limits (getopenpost/openpost#417). The
// 280 standard limit is declared once in providerlimits; ProviderTextLimit
// stays the limit owner for account-unaware validation and the catalog
// carries the premium limit.
func TestXTextLimitsMatchCanonicalLimits(t *testing.T) {
	t.Parallel()
	require.Equal(t, 280, providerlimits.XStandardTextLimit, "canonical X standard limit")
	require.Equal(t, 25_000, providerlimits.XPremiumTextLimit, "canonical X premium limit")

	standard, ok := capabilities.ProviderTextLimit(capabilities.ProviderX)
	require.True(t, ok, "X has a canonical text limit")
	require.Equal(t, XStandardTextLimit, standard,
		"adapter standard limit must match the limit owner")

	foundX := false
	for _, capability := range capabilities.All() {
		if capability.Provider != capabilities.ProviderX {
			continue
		}
		foundX = true
		require.Equal(t, XPremiumTextLimit, capability.TextLimit,
			"X catalog entry %s", capability.Profile)
	}
	require.True(t, foundX, "catalog has X entries")
}
