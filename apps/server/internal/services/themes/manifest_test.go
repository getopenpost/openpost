package themes

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestStoredManifestRejectsUnknownAndFutureSchemas(t *testing.T) {
	builtInManifest, _ := builtIn("dither-orange")
	raw, err := json.Marshal(builtInManifest)
	require.NoError(t, err)
	unknown := []byte(strings.Replace(string(raw), `"schemaVersion":1,`, `"schemaVersion":1,"unexpected":true,`, 1))
	_, err = decodeManifest(unknown, validateStoredManifest)
	require.ErrorIs(t, err, ErrInvalidManifest)

	for _, schemaVersion := range []int{2, 99} {
		manifest, _ := builtIn("dither-orange")
		manifest.SchemaVersion = schemaVersion
		_, err = NormalizeManifest(manifest)
		require.ErrorIs(t, err, ErrInvalidManifest)
		require.ErrorContains(t, err, "schemaVersion")
	}
}

func TestDitherRecipeRejectsIndistinguishableCustomTexture(t *testing.T) {
	family, _ := builtIn("dither-orange")
	manifest := *family.Schemes.Light
	manifest.Colors.ActionFocal = "#7309cb"
	manifest.Colors.ActionFocalHover = "#6b08b5"
	manifest.Colors.ActionFocalActive = "#6007a5"
	manifest.Colors.ActionFocalInk = "#6bdd0a"
	manifest.Components.Button = "solid"
	_, err := NormalizeSchemeManifest(SchemeLight, manifest)
	require.NoError(t, err, "the palette is safe without the dither texture")
	manifest.Components.Button = "dither"
	_, err = NormalizeSchemeManifest(SchemeLight, manifest)
	require.ErrorContains(t, err, "dither texture")
}
