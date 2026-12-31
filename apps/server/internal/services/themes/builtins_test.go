package themes

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestBuiltInTonesComposeUnderTheColour(t *testing.T) {
	own, ok := builtIn("dither-orange")
	require.True(t, ok)
	slate, ok := builtIn("dither-orange-slate")
	require.True(t, ok)
	require.Equal(t, "Dithered · Orange · Slate", slate.Name)
	for _, scheme := range []ColorScheme{SchemeLight, SchemeDark} {
		require.NotEqual(t, own.Schemes.For(scheme).Colors.Canvas, slate.Schemes.For(scheme).Colors.Canvas, scheme)
		require.Equal(t, own.Schemes.For(scheme).Colors.ActionFocal, slate.Schemes.For(scheme).Colors.ActionFocal, scheme)
		require.Equal(t, own.Schemes.For(scheme).Components, slate.Schemes.For(scheme).Components, scheme)
	}

	// A style's own tone keeps the plain id, and an untinted style has no tones.
	_, ok = builtIn("flat-orange-slate")
	require.False(t, ok)
	_, ok = builtIn("sharp-orange-warm")
	require.False(t, ok)

	service := &Service{}
	require.NoError(t, service.validateReference(t.Context(), nil, "org-1", builtInReference(slate)))
	require.ErrorIs(t, service.validateReference(t.Context(), nil, "org-1", ThemeReference{Kind: ReferenceBuiltIn, ID: "dither-orange-sepia", Version: 1}), ErrInvalidInput)
}
