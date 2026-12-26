package logging

import (
	"io"
	"sync"
)

// maxPendingBytes bounds what waits in memory. A caller that would exceed it
// writes to the output itself, so slow output slows requests instead of growing
// the process.
const maxPendingBytes = 1 << 20

// Writer hands log lines to one goroutine that writes them out as soon as the
// previous write returns. A request then never waits for the output, and lines
// that arrive during a write leave together in the next one.
type Writer struct {
	output io.Writer
	wake   chan struct{}

	pendingMu sync.Mutex
	pending   []byte

	outputMu sync.Mutex
	spare    []byte
}

// NewWriter starts the writing goroutine, which lives as long as the process.
func NewWriter(output io.Writer) *Writer {
	writer := &Writer{output: output, wake: make(chan struct{}, 1)}
	go func() {
		for range writer.wake {
			writer.Flush()
		}
	}()
	return writer
}

func (w *Writer) Write(line []byte) (int, error) {
	w.pendingMu.Lock()
	w.pending = append(w.pending, line...)
	full := len(w.pending) >= maxPendingBytes
	w.pendingMu.Unlock()
	if full {
		w.Flush()
		return len(line), nil
	}
	select {
	case w.wake <- struct{}{}:
	default:
	}
	return len(line), nil
}

// Flush returns once every line written before the call has left. Exits call it
// so their last lines are not lost.
func (w *Writer) Flush() {
	w.outputMu.Lock()
	defer w.outputMu.Unlock()
	w.pendingMu.Lock()
	lines := w.pending
	w.pending = w.spare[:0]
	w.pendingMu.Unlock()
	if len(lines) > 0 {
		_, _ = w.output.Write(lines)
	}
	w.spare = lines
}
