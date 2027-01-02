package imageprepare

import (
	"fmt"

	"github.com/openpost/backend/internal/imageorient"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/mediacodec/ico"
	"github.com/openpost/backend/internal/memlimit"
)

const mib = 1 << 20

// ErrNeedsMoreMemory is an ErrDimensions for a picture within the published
// limits that this server is too small to open. Waiting does not help.
var ErrNeedsMoreMemory = fmt.Errorf("%w: opening this picture needs more memory than this server has", ErrDimensions)

// memoryBudget is what picture workers may use on this server, in MiB.
type memoryBudget struct {
	// pool is shared by all workers that run at the same time.
	pool int64
	// alone is the most one picture may need. Above the pool it runs by itself
	// and borrows from the server's share.
	alone int64
}

// budgetWithin divides a memory limit in bytes between the server and its
// workers: a third, up to 512 MiB, stays with the server. Without that, the
// kernel would stop a worker in the middle of a picture, every time it is tried.
func budgetWithin(limit int64) memoryBudget {
	const most, least, spare = 2048, 192, 192
	total := limit / mib
	if total <= 0 {
		return memoryBudget{pool: most, alone: most}
	}
	server := min(max(total/3, spare), 512)
	pool := min(max(total-server, least), most)
	return memoryBudget{pool: pool, alone: min(max(total-spare, pool), most)}
}

var serverBudget = budgetWithin(memlimit.Bytes())

func (b memoryBudget) newPool(waitingPerCaller int) *inflight.Pool {
	return inflight.New(inflight.Limits{Total: b.pool, PerCaller: b.pool, WaitingPerCaller: waitingPerCaller})
}

// pixelMemory is the memory a decoder takes, in bytes per pixel. The numbers
// are measured peaks; TestWorkersStayWithinTheirReservation keeps them honest.
type pixelMemory struct {
	// opening is the peak while the picture is decoded.
	opening int64
	// open is the decoded picture itself.
	open int64
}

func pixelMemoryOf(input []byte, format string) pixelMemory {
	switch {
	case format == "avif":
		return pixelMemory{opening: 30, open: 4}
	case format == "jpeg" && isProgressiveJPEG(input):
		return pixelMemory{opening: 16, open: 3}
	case format == "jpeg":
		return pixelMemory{opening: 3, open: 3}
	case format == "ico" || (format == "png" && len(input) >= 29 && input[24] == 16):
		return pixelMemory{opening: 18, open: 8}
	default:
		return pixelMemory{opening: 6, open: 4}
	}
}

// reservation estimates the memory a request needs, in MiB, from the header of
// its pictures. It decodes no pixels.
func (req workerRequest) reservation(input, second []byte) int64 {
	// Starting a worker and reading its input.
	const start = 48 * mib
	bytes := start + 3*int64(len(input)+len(second))
	if req.Op == opOptimizePNG {
		// Pixels pass through in small pieces; only compressed copies are kept.
		return (bytes + 3*int64(len(input))) / mib
	}
	bytes += req.pictureMemory(input)
	if len(second) > 0 {
		bytes += req.pictureMemory(second)
	}
	return bytes / mib
}

func (req workerRequest) pictureMemory(input []byte) int64 {
	config, format, err := DecodeHeader(input)
	switch {
	case isICOSignature(input):
		// An icon may hold a PNG of any size and depth.
		config, err = ico.DecodeConfig(input)
		format = "ico"
	case err != nil && isAVIFSignature(input):
		// The decoder may still understand what this package could not.
		return 1024 * mib
	}
	if err != nil || !dimensionsWithin(config.Width, config.Height, 0, 0, MaxPixels) {
		return 0 // The worker refuses it at its header.
	}
	pixels := int64(config.Width) * int64(config.Height)
	memory := pixelMemoryOf(input, format)
	opening, open := memory.opening*pixels, memory.open*pixels
	if format == "avif" {
		opening += 128 * mib // The decoder's own WebAssembly memory.
	}
	if format == "jpeg" && imageorient.Orientation(input) > 1 {
		// Turning a picture makes a second, four byte copy.
		opening, open = opening+4*pixels, 4*pixels
	}
	switch req.Op {
	case opFit:
		canvas := pixels
		if req.Fit != nil {
			width, height := imageorient.Apply(input, config.Width, config.Height)
			width, height = fitCanvas(width, height, *req.Fit)
			canvas = max(canvas, int64(width)*int64(height))
		}
		return max(opening, open+14*canvas)
	case opPNG, opApplyMask:
		return max(opening, open+8*pixels)
	default:
		return opening
	}
}
