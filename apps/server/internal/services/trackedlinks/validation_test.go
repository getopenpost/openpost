package trackedlinks

import (
	"bytes"
	"encoding/base64"
	"image/color"
	"image/png"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestDestinationRejectsUnsafeURLs(t *testing.T) {
	t.Parallel()
	for _, raw := range []string{"http://studio.example.com", "https://studio.example.com:8443/a?b=%20#c", "https://münchen.de/", "https://8.8.8.8/"} {
		_, err := destinationHost(raw)
		require.NoError(t, err, raw)
	}
	for _, raw := range []string{
		"", "studio.example.com", "//studio.example.com", "javascript:alert(1)", "https://user:pw@studio.example.com",
		"http://localhost", "http://app.localhost/", "http://router.local", "http://intranet", "http://127.0.0.1", "http://[::1]/", "http://10.1.2.3",
		"http://169.254.169.254/latest", "http://2130706433/", "http://127.1/", "http://0x7f.0x1/", "https://studio.example.com\\@evil.example/", "https://studio.example.com/a\nb",
		"https://studio.example.com/" + strings.Repeat("a", 5000),
	} {
		_, err := destinationHost(raw)
		require.ErrorIs(t, err, ErrInvalid, raw)
	}
}

func TestRoutingRejectsAmbiguousChoices(t *testing.T) {
	t.Parallel()
	a, b := "https://studio.example.com/a", "https://studio.example.com/b"
	split := []models.TrackedLinkTarget{{URL: a, Weight: 1}, {URL: b, Weight: 1}}
	for name, input := range map[string]TrackedLinkInput{
		"next without time":      {Destination: a, NextDestination: b},
		"time without next":      {Destination: a, SwitchAt: "2027-01-01T00:00:00Z"},
		"past change":            {Destination: a, NextDestination: b, SwitchAt: "2026-01-01T00:00:00Z"},
		"time without zone":      {Destination: a, NextDestination: b, SwitchAt: "2027-01-01T00:00:00"},
		"single target":          {Destination: a, Targets: split[:1]},
		"zero weight":            {Destination: a, Targets: []models.TrackedLinkTarget{{URL: a}, {URL: b, Weight: 1}}},
		"duplicate target":       {Destination: a, Targets: []models.TrackedLinkTarget{split[0], split[0]}},
		"private target":         {Destination: a, Targets: []models.TrackedLinkTarget{split[0], {URL: "http://10.0.0.1", Weight: 1}}},
		"split with a scheduled": {Destination: a, NextDestination: b, SwitchAt: "2027-01-01T00:00:00Z", Targets: split},
	} {
		route, err := parseRouting(input)
		if err == nil {
			_, err = route.validate(testNow)
		}
		require.ErrorIs(t, err, ErrInvalid, name)
	}
}

func TestQRKeepsQuietZone(t *testing.T) {
	t.Parallel()
	encoded, err := QRDataURL("https://opn.example.net/abcDEF234", "png")
	require.NoError(t, err)
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(encoded, "data:image/png;base64,"))
	require.NoError(t, err)
	picture, err := png.Decode(bytes.NewReader(raw))
	require.NoError(t, err)
	require.Equal(t, color.GrayModel.Convert(color.White), color.GrayModel.Convert(picture.At(4*20-1, 4*20-1)))
	require.Equal(t, color.GrayModel.Convert(color.Black), color.GrayModel.Convert(picture.At(4*20, 4*20)), "the finder pattern starts after four quiet modules")

	encoded, err = QRDataURL("https://opn.example.net/abcDEF234", "svg")
	require.NoError(t, err)
	raw, err = base64.StdEncoding.DecodeString(strings.TrimPrefix(encoded, "data:image/svg+xml;base64,"))
	require.NoError(t, err)
	require.Contains(t, string(raw), "M4 4h1v1h-1z")
}
