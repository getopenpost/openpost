package logging

import (
	"bytes"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
)

// blockingOutput holds its first write until released, like a stalled pipe.
type blockingOutput struct {
	mu      sync.Mutex
	entered chan struct{}
	release chan struct{}
	once    sync.Once
	written bytes.Buffer
}

func (o *blockingOutput) Write(contents []byte) (int, error) {
	o.once.Do(func() {
		close(o.entered)
		<-o.release
	})
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.written.Write(contents)
}

func TestWriterDoesNotWaitForStalledOutput(t *testing.T) {
	output := &blockingOutput{entered: make(chan struct{}), release: make(chan struct{})}
	writer := NewWriter(output)
	_, _ = writer.Write([]byte("first\n"))
	<-output.entered

	// These return although the output is still stuck on the first line.
	_, _ = writer.Write([]byte("second\n"))
	_, _ = writer.Write([]byte("third\n"))
	close(output.release)
	writer.Flush()

	require.Equal(t, "first\nsecond\nthird\n", output.written.String())
}

func TestWriterKeepsEveryLineWhole(t *testing.T) {
	var output bytes.Buffer
	writer := NewWriter(&output)
	var group sync.WaitGroup
	for worker := range 8 {
		group.Go(func() {
			for line := range 500 {
				_, _ = fmt.Fprintf(writer, "%d:%d\n", worker, line)
			}
		})
	}
	group.Wait()
	writer.Flush()

	next := make([]int, 8)
	lines := strings.Split(strings.TrimSuffix(output.String(), "\n"), "\n")
	require.Len(t, lines, 4000)
	for _, line := range lines {
		var worker, number int
		_, err := fmt.Sscanf(line, "%d:%d", &worker, &number)
		require.NoError(t, err)
		require.Equal(t, next[worker], number, "lines of one caller stay in order")
		next[worker]++
	}
}

func TestLegacyLinesReachTheOutputBeforeReturning(t *testing.T) {
	var output bytes.Buffer
	logger := New(NewWriter(&output), "openpost", "revision-1")
	logger.Info("http_request", "status", 200)
	_, err := logger.LegacyWriter().Write([]byte("fatal: cannot start\n"))
	require.NoError(t, err)

	// The process may exit right after a legacy line, so both are already out.
	records := decodeRecords(t, output.Bytes())
	require.Len(t, records, 2)
	require.Equal(t, "fatal: cannot start", records[1]["message"])
}
