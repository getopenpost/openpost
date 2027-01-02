//go:build linux

package imageprepare

import (
	"context"
	"os"
	"os/exec"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func handleLinuxFaultyTestWorker(mode string) bool {
	switch mode {
	case "rlimit-oom":
		applyWorkerRLimits()
		allocateBeyondRLimitData(int(workerRLimitDataBytes/(128<<20)) + 8)
		// Report success if the limit failed to stop the runaway allocation,
		// so the test fails whenever limits are off.
		_ = writeWorkerResponse(os.Stdout, workerResponse{RawWidth: 8, RawHeight: 8, Width: 8, Height: 8}, nil, nil)
		os.Exit(0)
		return true
	case "rlimit-oom-nolimit":
		// Without applyWorkerRLimits, a modest allocation completes and writes
		// a valid response frame, proving the test harness distinguishes OOM
		// termination from ordinary exit.
		allocateBeyondRLimitData(2)
		_ = writeWorkerResponse(os.Stdout, workerResponse{RawWidth: 8, RawHeight: 8, Width: 8, Height: 8}, nil, nil)
		os.Exit(0)
		return true
	}
	return false
}

// allocateBeyondRLimitData never writes to what it allocates: the limit counts
// the address space a process may write to, and filling gigabytes would make
// the test depend on how busy the machine is.
func allocateBeyondRLimitData(chunkCount int) {
	chunks := make([][]byte, 0, chunkCount)
	for range chunkCount {
		chunks = append(chunks, make([]byte, 128<<20))
	}
	runtime.KeepAlive(chunks)
}

func TestLinuxWorkerRLimitCapsRunawayMemory(t *testing.T) {
	sample := testPNGBytes(t, 8, 8, false)
	executable, err := os.Executable()
	require.NoError(t, err)

	// Counter-check: when limits are not applied, the worker writes a success
	// response and inspect succeeds, proving the limit assertion cannot pass
	// merely from an empty stdout or early exit.
	t.Run("without-limit-succeeds", func(t *testing.T) {
		runner := newWorkerRunner(budgetWithin(0), 2, 1, 2)
		runner.decodeTimeout = 10 * time.Second
		runner.spawnCmd = func(ctx context.Context) (*exec.Cmd, error) {
			return exec.CommandContext(ctx, executable, faultyWorkerFlag, "rlimit-oom-nolimit"), nil
		}
		res, err := runner.inspect(t.Context(), UserCaller("oom-guard"), sample, InspectOptions{DeclaredMIME: "image/png"})
		require.NoError(t, err)
		require.Equal(t, 8, res.Width)
	})

	t.Run("with-rlimit-data-stops-runaway-allocation", func(t *testing.T) {
		runner := newWorkerRunner(budgetWithin(0), 2, 1, 2)
		runner.decodeTimeout = 10 * time.Second
		runner.spawnCmd = func(ctx context.Context) (*exec.Cmd, error) {
			return exec.CommandContext(ctx, executable, faultyWorkerFlag, "rlimit-oom"), nil
		}
		_, err := runner.inspect(t.Context(), UserCaller("oom-test"), sample, InspectOptions{DeclaredMIME: "image/png"})
		require.ErrorIs(t, err, ErrUnavailable)
		require.NotErrorIs(t, err, ErrDecode)
		require.Zero(t, runner.stats().ActiveChildren)
	})
}

func TestInspect64MegapixelHardFormatsSucceedUnderLimits(t *testing.T) {
	// The budget of a large server, whatever this machine has.
	large := newWorkerRunner(budgetWithin(0), MaxWorkers, 2, 8)
	t.Run("64mp-8bit-png", func(t *testing.T) {
		content := makeStreamPNG(t, 8000, 8000)
		runtime.GC()
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)

		res, err := large.inspect(t.Context(), UserCaller("max-png"), content, InspectOptions{
			DeclaredMIME: "image/png",
			AutoOrient:   true,
			Thumbnails:   true,
		})
		runtime.ReadMemStats(&after)
		require.NoError(t, err)
		require.Equal(t, 8000, res.Width)
		require.Equal(t, 8000, res.Height)
		require.Len(t, res.Thumbnails, 2)
		require.Less(t, after.TotalAlloc-before.TotalAlloc, uint64(16<<20))
	})

	t.Run("64mp-progressive-444-jpeg", func(t *testing.T) {
		// Verify small fixture first so a syntax mistake cannot disguise itself.
		smallProg := makeProgressive444JPEG(t, 16, 16)
		require.True(t, isProgressiveJPEG(smallProg))
		smallRes, err := large.inspect(t.Context(), UserCaller("prog-small"), smallProg, InspectOptions{DeclaredMIME: "image/jpeg"})
		require.NoError(t, err)
		require.Equal(t, 16, smallRes.Width)

		data := makeProgressive444JPEG(t, 8000, 8000)
		res, err := large.inspect(t.Context(), UserCaller("max-prog-jpeg"), data, InspectOptions{
			DeclaredMIME: "image/jpeg",
			AutoOrient:   true,
			Thumbnails:   true,
		})
		require.NoError(t, err)
		require.Equal(t, 8000, res.Width)
		require.Equal(t, 8000, res.Height)
		require.Len(t, res.Thumbnails, 2)
	})

	t.Run("64mp-16bit-interlaced-png", func(t *testing.T) {
		data := makeInterlaced16BitPNG(t, 8000, 8000)
		res, err := large.inspect(t.Context(), UserCaller("max-png16"), data, InspectOptions{
			DeclaredMIME: "image/png",
			AutoOrient:   true,
			Thumbnails:   true,
		})
		require.NoError(t, err)
		require.Equal(t, 8000, res.Width)
		require.Equal(t, 8000, res.Height)
		require.Len(t, res.Thumbnails, 2)
	})

	t.Run("64mp-avif", func(t *testing.T) {
		data := makeGridAVIF(t, 8, 8)
		res, err := large.inspect(t.Context(), UserCaller("max-avif"), data, InspectOptions{
			DeclaredMIME: "image/avif",
			AutoOrient:   true,
			Thumbnails:   true,
		})
		require.NoError(t, err)
		require.Equal(t, 8000, res.Width)
		require.Equal(t, 8000, res.Height)
		require.Len(t, res.Thumbnails, 2)
	})

	t.Run("concurrent-48mp-avif-serialize-under-budget", func(t *testing.T) {
		data := makeGridAVIF(t, 8, 6)
		runner := newWorkerRunner(budgetWithin(0), MaxWorkers, 2, 8)
		runner.waitTimeout = 60 * time.Second
		var wg sync.WaitGroup
		errs := make(chan error, 2)
		for i := range 2 {
			caller := UserCaller("avif-48mp-" + string(rune('a'+i)))
			wg.Go(func() {
				res, err := runner.inspect(t.Context(), caller, data, InspectOptions{
					DeclaredMIME: "image/avif",
					AutoOrient:   true,
					Thumbnails:   true,
				})
				if err != nil {
					errs <- err
					return
				}
				if res.Width != 8000 || res.Height != 6000 {
					errs <- ErrDimensions
				}
			})
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			require.NoError(t, err)
		}
		require.EqualValues(t, 1, runner.stats().PeakChildren,
			"48MP AVIFs must run one at a time so total memory stays under the 2 GiB budget")
	})
}
