package mediatools

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/openpost/backend/internal/bounded"
)

const (
	defaultConcurrency             = 2
	defaultMemoryLimitBytes uint64 = 1 << 30
	defaultMaxStderrBytes          = 8 * 1024
)

type slotHeldKey struct{}

type runner struct {
	slots            chan struct{}
	memoryLimitBytes uint64
}

var (
	defaultRunner = runner{
		slots:            make(chan struct{}, defaultConcurrency),
		memoryLimitBytes: defaultMemoryLimitBytes,
	}
	// gifRunner keeps GIF transcoding on one dedicated slot so probes and
	// posters never wait behind a slow GIF conversion.
	gifRunner = runner{
		slots:            make(chan struct{}, 1),
		memoryLimitBytes: defaultMemoryLimitBytes,
	}
)

// WithSlot acquires one slot from the default media pool before calling fn, so
// multi-step callers can start their timeout budget after acquiring a slot and
// reuse it across nested Probe/ExtractFrame calls without deadlocking.
func WithSlot(ctx context.Context, fn func(context.Context) error) error {
	release, err := defaultRunner.acquireSlot(ctx)
	if err != nil {
		return err
	}
	defer release()
	return fn(context.WithValue(ctx, slotHeldKey{}, &defaultRunner))
}

func (r *runner) acquireSlot(ctx context.Context) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	select {
	case r.slots <- struct{}{}:
		return func() { <-r.slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (r *runner) runCapture(ctx context.Context, op, binary string, args []string, limits Limits) ([]byte, error) {
	var data []byte
	err := r.runStream(ctx, op, binary, args, limits, func(src io.Reader) error {
		var readErr error
		data, readErr = bounded.Prefix(src, limits.MaxOutputBytes+1)
		return readErr
	})
	return data, err
}

func (r *runner) runStream(ctx context.Context, op, binary string, args []string, limits Limits, consume func(io.Reader) error) error {
	if ctx.Value(slotHeldKey{}) != r {
		release, err := r.acquireSlot(ctx)
		if err != nil {
			return err
		}
		defer release()
	}

	runCtx, cancel := context.WithTimeout(ctx, limits.Timeout)
	defer cancel()

	stderr := &boundedStderrWriter{limit: defaultMaxStderrBytes}
	cmd := exec.CommandContext(runCtx, binary, args...)
	cmd.Env = minimalChildEnv()
	cmd.SysProcAttr = childProcessAttributes()
	cmd.Cancel = func() error { return killProcessGroup(cmd.Process) }
	cmd.WaitDelay = time.Second
	cmd.Stderr = stderr

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("%s: %w", op, err)
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("%s: %w", op, err)
	}
	if cmd.Process != nil {
		if err := applyMemoryLimit(cmd.Process.Pid, r.memoryLimitBytes); err != nil {
			_ = killProcessGroup(cmd.Process)
			_ = cmd.Wait()
			return fmt.Errorf("%s: apply memory limit: %w", op, err)
		}
	}

	reader := &boundedStreamReader{src: stdout, limit: limits.MaxOutputBytes, onLimit: cancel}
	consumeErr := consume(reader)
	if consumeErr != nil || reader.overflow {
		cancel()
	}
	waitErr := cmd.Wait()
	if reader.overflow {
		return ErrOutputTooLarge
	}
	if consumeErr != nil {
		return consumeErr
	}
	if waitErr != nil {
		return formatRunError(runCtx, op, waitErr, stderr.String())
	}
	return nil
}

func formatRunError(runCtx context.Context, op string, waitErr error, stderrDetail string) error {
	if ctxErr := runCtx.Err(); ctxErr != nil {
		return fmt.Errorf("%s: %w", op, ctxErr)
	}
	if stderrDetail != "" {
		return fmt.Errorf("%s: %w (%s)", op, waitErr, stderrDetail)
	}
	return fmt.Errorf("%s: %w", op, waitErr)
}

func minimalChildEnv() []string {
	keys := []string{"PATH", "TMPDIR", "TEMP", "TMP", "HOME", "SystemRoot", "WINDIR"}
	env := make([]string, 0, len(keys))
	for _, key := range keys {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	return env
}

// boundedStderrWriter retains at most limit bytes of stderr while discarding
// the rest so verbose diagnostics never block or grow memory without bound.
type boundedStderrWriter struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (w *boundedStderrWriter) Write(p []byte) (int, error) {
	rem := w.limit - w.buf.Len()
	if rem <= 0 {
		w.truncated = true
		return len(p), nil
	}
	if len(p) > rem {
		_, _ = w.buf.Write(p[:rem])
		w.truncated = true
		return len(p), nil
	}
	return w.buf.Write(p)
}

func (w *boundedStderrWriter) String() string {
	text := strings.TrimSpace(w.buf.String())
	if w.truncated && text != "" {
		return text + " (truncated)"
	}
	return text
}

type boundedStreamReader struct {
	src      io.Reader
	limit    int64
	read     int64
	overflow bool
	onLimit  func()
}

func (r *boundedStreamReader) Read(p []byte) (int, error) {
	if r.overflow {
		return 0, ErrOutputTooLarge
	}
	if rem := r.limit - r.read; int64(len(p)) > rem+1 {
		p = p[:rem+1]
	}
	n, err := r.src.Read(p)
	r.read += int64(n)
	if r.read > r.limit {
		r.overflow = true
		if r.onLimit != nil {
			r.onLimit()
		}
		return 0, ErrOutputTooLarge
	}
	return n, err
}
