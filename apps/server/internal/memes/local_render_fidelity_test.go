package memes

import (
	"context"
	"image/color"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestStyleBuiltinTextDefaultCapitalization(t *testing.T) {
	t.Parallel()

	require.Equal(t, "Hello world", styleBuiltinText("hello world", "default"))
	require.Equal(t, "Hello WORLD", styleBuiltinText("Hello WORLD", "default"), "mixed case should not be forced")
}

func TestMockBuiltinTextDeterministicAndBiased(t *testing.T) {
	t.Parallel()

	first := mockBuiltinText("these are words")
	second := mockBuiltinText("these are words")
	require.Equal(t, first, second, "mock must be deterministic with seed 0")
	require.NotEqual(t, "ThEsE aRe WoRdS", first, "mock should not be simple alternating - should be biased random")
	// Verify that mock touches letters and preserves spaces
	require.Contains(t, first, " ")
	require.NotEqual(t, "these are words", first)
}

func TestBuiltinMaxGIFFramesIsTwenty(t *testing.T) {
	t.Parallel()

	cases := []int{21, 40, 100, 60, 25}
	for _, total := range cases {
		frames := selectedBuiltinGIFFrames(total)
		require.Len(t, frames, 20, "selected frames for total %d", total)
		require.Equal(t, 0, frames[0], "total %d first frame", total)
		require.Equal(t, total-1, frames[len(frames)-1], "total %d last frame", total)
		for i := 1; i < len(frames); i++ {
			require.Greater(t, frames[i], frames[i-1], "frames must be strictly increasing for total %d", total)
		}
	}
	frames2 := selectedBuiltinGIFFrames(10)
	require.Len(t, frames2, 10)
	framesExact := selectedBuiltinGIFFrames(20)
	require.Len(t, framesExact, 20)
}

func TestParseBuiltinColorAndStrokeHex(t *testing.T) {
	t.Parallel()

	require.Equal(t, color.NRGBA{R: 0, G: 0, B: 0, A: 255}, parseBuiltinColor("black"))
	require.Equal(t, color.NRGBA{R: 0x1a, G: 0x2b, B: 0x3c, A: 255}, parseBuiltinColor("#1A2b3c"))
	require.Equal(t, color.NRGBA{R: 0x1a, G: 0x2b, B: 0x3c, A: 0x80}, parseBuiltinColor("#1a2b3c80"))
	require.Equal(t, color.NRGBA{R: 255, G: 255, B: 255, A: 255}, parseBuiltinColor("#zzzzzz"))
	require.Equal(t, color.NRGBA{R: 255, G: 255, B: 255, A: 255}, parseBuiltinColor("#12345g78"))

	w, stroke := builtinStrokeForField("#ffffff40", 36)
	require.Equal(t, 1, w)
	require.Equal(t, color.NRGBA{R: 0, G: 0, B: 0, A: 0x40}, stroke)
}

func TestBuiltinCachedBaseTemplateIsNeverMutatedAcrossRenders(t *testing.T) {
	t.Parallel()

	provider, err := NewBuiltinProvider()
	require.NoError(t, err)

	first, err := provider.Render(context.Background(), RenderRequest{
		TemplateID: "drake",
		Text:       []string{"First caption", "Second caption"},
		Extension:  "png",
	})
	require.NoError(t, err)

	blank, err := provider.Render(context.Background(), RenderRequest{
		TemplateID: "drake",
		Text:       []string{"", ""},
		Extension:  "png",
	})
	require.NoError(t, err)

	again, err := provider.Render(context.Background(), RenderRequest{
		TemplateID: "drake",
		Text:       []string{"First caption", "Second caption"},
		Extension:  "png",
	})
	require.NoError(t, err)

	require.Equal(t, first.Data, again.Data, "repeated renders of the same caption must be identical")
	require.NotEqual(t, first.Data, blank.Data, "cached base template must not retain captions from earlier renders")
}
