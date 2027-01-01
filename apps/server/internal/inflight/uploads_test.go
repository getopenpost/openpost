package inflight

import (
	"io"
	"strings"
	"testing"
	"testing/iotest"
	"testing/synctest"
	"time"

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

func TestDownloadWaitsForSlotAndTimesOut(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		first, err := AcquireDownload(t.Context(), "person")
		require.NoError(t, err)
		defer first()
		second, err := AcquireDownload(t.Context(), "person")
		require.NoError(t, err)
		defer second()
		done := make(chan error, 1)
		go func() {
			release, err := AcquireDownload(t.Context(), "person")
			if err == nil {
				release()
			}
			done <- err
		}()
		synctest.Wait()
		select {
		case err := <-done:
			t.Fatalf("third download did not wait: %v", err)
		default:
		}
		start := time.Now()
		_, err = AcquireDownload(t.Context(), "person")
		require.ErrorIs(t, err, ErrBusy)
		require.Positive(t, time.Since(start))
		require.LessOrEqual(t, time.Since(start), 5*time.Second)
		require.ErrorIs(t, <-done, ErrBusy)
		go func() {
			release, err := AcquireDownload(t.Context(), "person")
			if err == nil {
				release()
			}
			done <- err
		}()
		synctest.Wait()
		first()
		require.NoError(t, <-done)
	})
}
