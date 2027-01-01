package publicationcards

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"testing"

	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/textcards"
	"github.com/stretchr/testify/require"
)

func TestMain(m *testing.M) {
	if handled, err := imageprepare.RunWorker(os.Args[1:], os.Stdin, os.Stdout); handled {
		if err != nil {
			os.Exit(1)
		}
		return
	}
	os.Exit(m.Run())
}

func TestAvatarDecodesInWorkerAndMatchesTextCardPixels(t *testing.T) {
	storage := mediastore.NewLocalStorage(t.TempDir(), "/avatars")
	img := image.NewNRGBA(image.Rect(0, 0, 512, 256))
	for y := range 256 {
		for x := range 512 {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), B: 140, A: 220})
		}
	}
	var encoded bytes.Buffer
	require.NoError(t, png.Encode(&encoded, img))
	_, err := storage.Save(t.Context(), "profile-test.png", bytes.NewReader(encoded.Bytes()))
	require.NoError(t, err)
	_, err = storage.Save(t.Context(), "corrupt-test.png", bytes.NewReader([]byte("\x89PNG\r\n\x1a\nbad")))
	require.NoError(t, err)

	svc := New(nil, storage, nil)
	photo, outcome := svc.avatar(t.Context(), "ws-avatar", "/avatars/profile-test.png")
	require.Equal(t, avatarOK, outcome)
	require.NotNil(t, photo)
	require.Equal(t, image.Rect(0, 0, 78, 78), photo.Bounds())

	// Pixel parity: text card rendered with the worker-decoded avatar must match
	// rendering directly from the in-process decoded image.
	directAvatar, _, err := image.Decode(bytes.NewReader(encoded.Bytes()))
	require.NoError(t, err)
	identity := textcards.Identity{Name: "Ada", Handle: "ada"}
	want, err := textcards.Render(t.Context(), "Shipped a quiet release.", "", textcards.Style{}, identity, directAvatar, 0)
	require.NoError(t, err)
	got, err := textcards.Render(t.Context(), "Shipped a quiet release.", "", textcards.Style{}, identity, photo, 0)
	require.NoError(t, err)
	require.Len(t, got, len(want))
	for i := range want {
		wantImg, err := jpeg.Decode(bytes.NewReader(want[i].JPEG))
		require.NoError(t, err)
		gotImg, err := jpeg.Decode(bytes.NewReader(got[i].JPEG))
		require.NoError(t, err)
		require.Equal(t, wantImg, gotImg, "text card %d pixels must match direct decoding", i)
	}

	bad, badOutcome := svc.avatar(t.Context(), "ws-avatar", "/avatars/corrupt-test.png")
	require.Equal(t, avatarFailed, badOutcome)
	require.Nil(t, bad)
}
