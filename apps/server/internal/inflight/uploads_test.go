package inflight

import (
	"io"
	"strings"
	"testing"
	"testing/iotest"

	"github.com/stretchr/testify/require"
)

func TestUploadBufferRequiresLiveReservation(t *testing.T) {
	source := strings.NewReader("abcd")
	_, err := ReadUpload(t.Context(), source, 4)
	require.ErrorIs(t, err, ErrTooLarge)
	ctx, release, err := WithUploadBuffer(t.Context(), "caller", 3)
	require.NoError(t, err)
	defer release()
	_, err = ReadUpload(ctx, source, 4)
	require.ErrorIs(t, err, ErrTooLarge)
	require.Equal(t, 4, source.Len())
	_, err = ReadUpload(ctx, source, 3)
	require.ErrorIs(t, err, ErrTooLarge)
	_, err = ReadUpload(ctx, strings.NewReader("abc"), 3)
	require.ErrorIs(t, err, ErrTooLarge)
	release()
	ctx, release, err = WithUploadBuffer(t.Context(), "caller", 3)
	require.NoError(t, err)
	defer release()
	data, err := ReadUpload(ctx, strings.NewReader("abc"), 3)
	require.NoError(t, err)
	require.Equal(t, "abc", string(data))
	release()
	require.ErrorIs(t, CheckUploadBuffer(ctx, 3), ErrTooLarge)
}

func TestReadUploadPreservesStreamFailure(t *testing.T) {
	ctx, release, err := WithUploadBuffer(t.Context(), "caller", 4)
	require.NoError(t, err)
	defer release()
	reader := io.MultiReader(strings.NewReader("ab"), iotest.ErrReader(io.ErrUnexpectedEOF))
	data, err := ReadUpload(ctx, reader, 4)
	require.ErrorIs(t, err, io.ErrUnexpectedEOF)
	require.Nil(t, data)
}
