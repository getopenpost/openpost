package imageprepare

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/inflight"
)

const (
	workerArgument       = "--openpost-image-prepare-worker"
	maxWorkerHeaderBytes = 64 * 1024
	defaultWaitTimeout   = 10 * time.Second

	// MaxWorkers is how many pictures are worked on at the same time. Their
	// memory is bounded separately, by what the server has (memory.go).
	MaxWorkers int64 = 4

	opInspect     = "inspect"
	opFit         = "fit"
	opPNG         = "png"
	opApplyMask   = "apply_mask"
	opOptimizePNG = "optimize_png"
)

// ErrUnavailable means the worker process could not start, exited abnormally,
// or produced an unreadable response. Callers should treat it as temporary and
// retryable, never as a corrupt picture.
var ErrUnavailable = errors.New("image processing is temporarily unavailable")

// IsTemporary reports whether err reflects transient service pressure,
// cancellation, timeout, or worker process failure rather than a bad picture.
func IsTemporary(err error) bool {
	return errors.Is(err, ErrUnavailable) || errors.Is(err, inflight.ErrBusy) ||
		errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)
}

// Caller identifies the user, workspace, or background maintenance scope that
// owns an image worker request. Every worker operation requires one so callers
// cannot omit fair-use accounting or invent shared string keys.
type Caller struct {
	key        string
	background bool
}

// UserCaller accounts image work to an authenticated user.
func UserCaller(userID string) Caller {
	if id := strings.TrimSpace(userID); id != "" {
		return Caller{key: "user:" + id}
	}
	return Caller{}
}

// WorkspaceCaller accounts image work to a workspace when no user is present.
func WorkspaceCaller(workspaceID string) Caller {
	if id := strings.TrimSpace(workspaceID); id != "" {
		return Caller{key: "workspace:" + id}
	}
	return Caller{}
}

// CallerFor prefers the user identity and falls back to the workspace.
func CallerFor(userID, workspaceID string) Caller {
	if c := UserCaller(userID); c.key != "" {
		return c
	}
	return WorkspaceCaller(workspaceID)
}

// BackgroundCaller accounts ownerless maintenance work (such as site icon
// sweeps) to one shared background caller capped at one concurrent worker.
func BackgroundCaller() Caller { return Caller{key: "background", background: true} }

var defaultRunner = newWorkerRunner(serverBudget, MaxWorkers, 2, 16)

// WorkerStats reports lifetime and active concurrency metrics for image workers.
type WorkerStats struct {
	Requests       int64
	ActiveChildren int64
	PeakChildren   int64
}

// Stats returns the current worker pool counters.
func Stats() WorkerStats { return defaultRunner.stats() }

type workerRequest struct {
	Op        string          `json:"op"`
	InputLen  int             `json:"input_len"`
	SecondLen int             `json:"second_len,omitempty"`
	Inspect   *InspectOptions `json:"inspect,omitempty"`
	Fit       *Limits         `json:"fit,omitempty"`
	PNG       *PNGOptions     `json:"png,omitempty"`
}

type workerResponse struct {
	ErrorCode  string            `json:"error_code,omitempty"`
	MIME       string            `json:"mime,omitempty"`
	RawWidth   int               `json:"raw_width,omitempty"`
	RawHeight  int               `json:"raw_height,omitempty"`
	Width      int               `json:"width,omitempty"`
	Height     int               `json:"height,omitempty"`
	PayloadLen int               `json:"payload_len,omitempty"`
	Thumbnails []workerThumbnail `json:"thumbnails,omitempty"`
}

type workerThumbnail struct {
	Size   string `json:"size"`
	MIME   string `json:"mime"`
	Length int    `json:"length"`
}

type workerRunner struct {
	// Lock order is always bgPool (when background) -> callerPool -> memoryPool.
	bgPool        *inflight.Pool
	callerPool    *inflight.Pool
	memoryPool    *inflight.Pool
	budget        memoryBudget
	waitTimeout   time.Duration
	decodeTimeout time.Duration
	spawnCmd      func(context.Context) (*exec.Cmd, error)

	requests       atomic.Int64
	activeChildren atomic.Int64
	peakChildren   atomic.Int64
}

func newWorkerRunner(budget memoryBudget, workers, perCaller int64, waitingPerCaller int) *workerRunner {
	return &workerRunner{
		bgPool:        inflight.New(inflight.Limits{Total: 1, PerCaller: 1, WaitingPerCaller: 4}),
		callerPool:    inflight.New(inflight.Limits{Total: workers, PerCaller: perCaller, WaitingPerCaller: waitingPerCaller}),
		memoryPool:    budget.newPool(waitingPerCaller),
		budget:        budget,
		waitTimeout:   defaultWaitTimeout,
		decodeTimeout: defaultDecodeTimeout,
		spawnCmd: func(ctx context.Context) (*exec.Cmd, error) {
			executable, err := workerExecutable()
			if err != nil {
				return nil, err
			}
			return exec.CommandContext(ctx, executable, workerArgument), nil
		},
	}
}

func (r *workerRunner) stats() WorkerStats {
	return WorkerStats{
		Requests:       r.requests.Load(),
		ActiveChildren: r.activeChildren.Load(),
		PeakChildren:   r.peakChildren.Load(),
	}
}

func (r *workerRunner) recordChildStart() {
	active := r.activeChildren.Add(1)
	for {
		peak := r.peakChildren.Load()
		if active <= peak || r.peakChildren.CompareAndSwap(peak, active) {
			break
		}
	}
}

// Prepare runs bounded image fitting in a child of the current executable. The
// decode deadline terminates decoding, resizing and encoding, including code
// that cannot observe a Go context. No provider credentials cross the pipe.
func Prepare(ctx context.Context, caller Caller, input []byte, limits Limits) (*Prepared, error) {
	return defaultRunner.prepare(ctx, caller, input, limits)
}

func (r *workerRunner) optimizePNG(ctx context.Context, caller Caller, input []byte) ([]byte, error) {
	_, payload, _, err := r.call(ctx, caller, workerRequest{Op: opOptimizePNG, InputLen: len(input)}, input, nil, ErrDecode)
	if err != nil {
		return nil, err
	}
	if len(payload) == 0 {
		return input, nil
	}
	return payload, nil
}

func (r *workerRunner) prepare(ctx context.Context, caller Caller, input []byte, limits Limits) (*Prepared, error) {
	if len(input) == 0 || len(input) > maxWorkerInput {
		return nil, ErrCannotFit
	}
	resp, payload, thumbs, err := r.call(ctx, caller, workerRequest{Op: opFit, InputLen: len(input), Fit: &limits}, input, nil, ErrCannotFit)
	if err != nil {
		return nil, err
	}
	if resp.MIME == "" || len(payload) == 0 || len(payload) > maxFitOutput || !fitDimensionsSafe(resp.Width, resp.Height) || len(thumbs) != 2 {
		return nil, ErrUnavailable
	}
	return &Prepared{
		Content: payload, MIME: resp.MIME, Width: resp.Width, Height: resp.Height,
		Thumbnails: thumbs, receipt: sha256.Sum256(payload),
	}, nil
}

// acquire waits for a worker slot and the memory one request needs, in MiB.
func (r *workerRunner) acquire(ctx context.Context, caller Caller, memory int64) (func(), error) {
	if caller.key == "" {
		return nil, inflight.ErrNoCaller
	}
	if memory > r.budget.alone {
		return nil, ErrNeedsMoreMemory
	}
	memory = min(memory, r.budget.pool)
	waitCtx, waitCancel := context.WithTimeout(ctx, r.waitTimeout)
	defer waitCancel()

	type step struct {
		pool  *inflight.Pool
		units int64
	}
	steps := make([]step, 0, 3)
	if caller.background && r.bgPool != nil {
		steps = append(steps, step{r.bgPool, 1})
	}
	steps = append(steps, step{r.callerPool, 1}, step{r.memoryPool, memory})

	releases := make([]func(), 0, len(steps))
	releaseAll := func() {
		for i := len(releases) - 1; i >= 0; i-- {
			releases[i]()
		}
	}
	for _, s := range steps {
		rel, err := s.pool.Acquire(waitCtx, caller.key, s.units)
		if err != nil {
			releaseAll()
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if errors.Is(err, context.DeadlineExceeded) {
				return nil, inflight.ErrBusy
			}
			return nil, err
		}
		releases = append(releases, rel)
	}
	return releaseAll, nil
}

func (r *workerRunner) call(ctx context.Context, caller Caller, req workerRequest, input, second []byte, fallbackErr error) (workerResponse, []byte, []Thumbnail, error) {
	if len(input) == 0 || len(input) > maxWorkerInput || len(second) > maxWorkerInput {
		return workerResponse{}, nil, nil, fallbackErr
	}
	if HasTIFFSignature(input) || HasTIFFSignature(second) {
		return workerResponse{}, nil, nil, ErrTIFF
	}
	memory := req.reservation(input, second)
	release, err := r.acquire(ctx, caller, memory)
	if err != nil {
		return workerResponse{}, nil, nil, err
	}
	defer release()
	r.requests.Add(1)

	var headerBuf bytes.Buffer
	if err := writeWorkerHeader(&headerBuf, req); err != nil {
		return workerResponse{}, nil, nil, ErrUnavailable
	}
	// Start the decode deadline only after pool slots are acquired.
	decodeCtx, decodeCancel := context.WithTimeout(ctx, r.decodeTimeout)
	defer decodeCancel()

	resp, payload, thumbs, err := r.execWorker(ctx, decodeCtx, memory, io.MultiReader(&headerBuf, bytes.NewReader(input), bytes.NewReader(second)))
	if err != nil {
		return workerResponse{}, nil, nil, err
	}
	if resp.ErrorCode != "" {
		return workerResponse{}, nil, nil, errorFromCode(resp.ErrorCode, fallbackErr)
	}
	return resp, payload, thumbs, nil
}

func (r *workerRunner) execWorker(ctx, decodeCtx context.Context, memory int64, stdin io.Reader) (workerResponse, []byte, []Thumbnail, error) {
	cmd, err := r.spawnCmd(decodeCtx)
	if err != nil {
		return workerResponse{}, nil, nil, workerContextOrUnavailable(ctx, decodeCtx)
	}
	// Near its reservation the worker collects its garbage more eagerly.
	cmd.Env = []string{"GOGC=50", "GOMEMLIMIT=" + strconv.FormatInt(memory, 10) + "MiB", "GOMAXPROCS=" + strconv.Itoa(min(4, max(2, runtime.GOMAXPROCS(0))))}
	cmd.Stdin = stdin
	cmd.Stderr = nil
	cmd.WaitDelay = time.Second

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return workerResponse{}, nil, nil, ErrUnavailable
	}
	if err := cmd.Start(); err != nil {
		return workerResponse{}, nil, nil, workerContextOrUnavailable(ctx, decodeCtx)
	}
	r.recordChildStart()

	resp, payload, thumbs, readErr := readWorkerResponseFrame(stdout)
	if readErr != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	waitErr := cmd.Wait()
	r.activeChildren.Add(-1)

	if err := workerContextOrUnavailable(ctx, decodeCtx); err != ErrUnavailable {
		return workerResponse{}, nil, nil, err
	}
	if readErr != nil || waitErr != nil {
		return workerResponse{}, nil, nil, ErrUnavailable
	}
	return resp, payload, thumbs, nil
}

func workerContextOrUnavailable(ctx, decodeCtx context.Context) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if decodeCtx.Err() != nil {
		return decodeCtx.Err()
	}
	return ErrUnavailable
}

func readWorkerResponseFrame(r io.Reader) (workerResponse, []byte, []Thumbnail, error) {
	var resp workerResponse
	if err := readWorkerHeader(r, &resp); err != nil || resp.PayloadLen < 0 || resp.PayloadLen > maxWorkerOutput {
		return workerResponse{}, nil, nil, ErrUnavailable
	}
	if len(resp.Thumbnails) != 0 && len(resp.Thumbnails) != 2 {
		return workerResponse{}, nil, nil, ErrUnavailable
	}
	var payload []byte
	if resp.PayloadLen > 0 {
		var err error
		if payload, err = readExactBounded(r, resp.PayloadLen); err != nil {
			return workerResponse{}, nil, nil, ErrUnavailable
		}
	}
	thumbs, err := readWorkerThumbnails(r, resp.Thumbnails)
	if err != nil {
		return workerResponse{}, nil, nil, ErrUnavailable
	}
	return resp, payload, thumbs, nil
}

func readWorkerThumbnails(r io.Reader, metas []workerThumbnail) ([]Thumbnail, error) {
	expectedSizes := [2]string{"sm", "md"}
	var thumbs []Thumbnail
	for i, meta := range metas {
		if meta.Size != expectedSizes[i] || meta.Length <= 0 || meta.Length > maxThumbnailBytes || (meta.MIME != "image/png" && meta.MIME != "image/jpeg") {
			return nil, ErrUnavailable
		}
		data, err := readExactBounded(r, meta.Length)
		if err != nil {
			return nil, ErrUnavailable
		}
		thumbs = append(thumbs, Thumbnail{Size: expectedSizes[i], MIME: meta.MIME, Data: data})
	}
	return thumbs, nil
}

// readExactBounded reads exactly n bytes without preallocating n bytes up front,
// so a faulty child that declares a huge length cannot force a huge allocation.
func readExactBounded(r io.Reader, n int) ([]byte, error) {
	data, err := bounded.AssetPrefix(r, int64(n))
	if err != nil || len(data) != n {
		return nil, ErrUnavailable
	}
	return data, nil
}

// RunWorker handles a single private stdin/stdout image request before normal
// server initialization, then returns so the child exits immediately.
func RunWorker(args []string, input io.Reader, output io.Writer) (bool, error) {
	if len(args) != 1 || args[0] != workerArgument {
		return false, nil
	}
	applyWorkerRLimits()
	var req workerRequest
	if err := readWorkerHeader(input, &req); err != nil || req.InputLen <= 0 || req.InputLen > maxWorkerInput || req.SecondLen < 0 || req.SecondLen > maxWorkerInput {
		return true, ErrDecode
	}
	data, err := readExactBounded(input, req.InputLen)
	if err != nil {
		return true, err
	}
	var second []byte
	if req.SecondLen > 0 {
		if second, err = readExactBounded(input, req.SecondLen); err != nil {
			return true, err
		}
	}
	resp, payload, thumbs := dispatchWorkerRequest(req, data, second)
	return true, writeWorkerResponse(output, resp, payload, thumbs)
}

func dispatchWorkerRequest(req workerRequest, data, second []byte) (workerResponse, []byte, []Thumbnail) {
	switch req.Op {
	case opInspect:
		var opts InspectOptions
		if req.Inspect != nil {
			opts = *req.Inspect
		}
		resp, thumbs := handleInspect(data, opts)
		return resp, nil, thumbs
	case opFit:
		var limits Limits
		if req.Fit != nil {
			limits = *req.Fit
		}
		fitted, mime, err := fit(context.Background(), data, limits)
		var prepared *Prepared
		if err == nil {
			prepared, err = completePreparation(fitted, mime)
		}
		if err != nil {
			code := errCodeCannotFit
			if errors.Is(err, ErrAnimated) {
				code = errCodeAnimated
			}
			return workerResponse{ErrorCode: code}, nil, nil
		}
		return workerResponse{MIME: prepared.MIME, Width: prepared.Width, Height: prepared.Height}, prepared.Content, prepared.Thumbnails
	case opPNG:
		var opts PNGOptions
		if req.PNG != nil {
			opts = *req.PNG
		}
		resp, payload := handlePNG(data, opts)
		return resp, payload, nil
	case opApplyMask:
		var maxPixels int64
		if req.PNG != nil {
			maxPixels = req.PNG.MaxPixels
		}
		resp, payload := handleApplyMask(data, second, maxPixels)
		return resp, payload, nil
	case opOptimizePNG:
		optimized, err := optimizePNGLocal(context.Background(), data)
		if err != nil {
			return workerResponse{ErrorCode: errCodeDecode}, nil, nil
		}
		if len(optimized) >= len(data) {
			return workerResponse{}, nil, nil
		}
		return workerResponse{}, optimized, nil
	default:
		return workerResponse{ErrorCode: errCodeDecode}, nil, nil
	}
}

func writeWorkerResponse(output io.Writer, resp workerResponse, payload []byte, thumbs []Thumbnail) error {
	resp.PayloadLen = len(payload)
	for _, thumb := range thumbs {
		resp.Thumbnails = append(resp.Thumbnails, workerThumbnail{Size: thumb.Size, MIME: thumb.MIME, Length: len(thumb.Data)})
	}
	if err := writeWorkerHeader(output, resp); err != nil {
		return err
	}
	if len(payload) > 0 {
		if _, err := output.Write(payload); err != nil {
			return err
		}
	}
	for _, thumb := range thumbs {
		if _, err := output.Write(thumb.Data); err != nil {
			return err
		}
	}
	return nil
}

func writeWorkerHeader(output io.Writer, value any) error {
	data, err := json.Marshal(value)
	if err != nil || len(data) > maxWorkerHeaderBytes {
		return ErrCannotFit
	}
	var size [4]byte
	binary.BigEndian.PutUint32(size[:], uint32(len(data)))
	if _, err = output.Write(size[:]); err != nil {
		return err
	}
	_, err = output.Write(data)
	return err
}

func readWorkerHeader(input io.Reader, value any) error {
	var size [4]byte
	if _, err := io.ReadFull(input, size[:]); err != nil {
		return err
	}
	length := binary.BigEndian.Uint32(size[:])
	if length > maxWorkerHeaderBytes {
		return ErrUnavailable
	}
	data, err := readExactBounded(input, int(length))
	if err != nil {
		return err
	}
	return json.Unmarshal(data, value)
}
