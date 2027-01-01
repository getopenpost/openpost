package inflight

import (
	"context"
	"io"
	"sync/atomic"
	"time"
)

var downloads = New(Limits{Total: 8, PerCaller: 2})

// AcquireDownload bounds remote files being imported or cached.
func AcquireDownload(ctx context.Context, caller string) (func(), error) {
	return downloads.Acquire(ctx, caller, 1)
}

// Uploads share one byte budget across HTTP handlers and background jobs.
// A transform can hold a source and its encoded replacement at the same time.
var uploads = New(Limits{Total: 256 << 20, PerCaller: 100 << 20, WaitingPerCaller: 16})

type bufferKey struct{}
type buffer struct {
	size      int64
	remaining atomic.Int64
	released  atomic.Bool
}

// WithUploadBuffer reserves capacity before reading or producing an upload.
// Release it after the last consumer, including validation and deduplication.
func WithUploadBuffer(ctx context.Context, caller string, size int64) (context.Context, func(), error) {
	// Let short validations finish, but never hold a request indefinitely.
	wait, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	release, err := uploads.Acquire(wait, caller, size)
	if err == context.DeadlineExceeded && ctx.Err() == nil {
		return ctx, nil, ErrBusy
	}
	if err != nil {
		return ctx, nil, err
	}
	b := &buffer{size: size}
	b.remaining.Store(size)
	return context.WithValue(ctx, bufferKey{}, b), func() { b.released.Store(true); release() }, nil
}

// CheckUploadBuffer rejects unreserved, oversized and expired buffers.
func CheckUploadBuffer(ctx context.Context, size int64) error {
	b, _ := ctx.Value(bufferKey{}).(*buffer)
	if b == nil || b.released.Load() || size <= 0 || size > b.size {
		return ErrTooLarge
	}
	return ctx.Err()
}

// ReadUpload makes one allocation of exactly the reserved size. Probe for
// overflow separately so the reader cannot grow the buffer.
func ReadUpload(ctx context.Context, r io.Reader, size int64) ([]byte, error) {
	if err := CheckUploadBuffer(ctx, size); err != nil {
		return nil, err
	}
	b := ctx.Value(bufferKey{}).(*buffer)
	if b.remaining.Add(-size) < 0 {
		b.remaining.Add(size)
		return nil, ErrTooLarge
	}
	data := make([]byte, size)
	for n, empty := 0, 0; n < len(data); {
		count, err := r.Read(data[n:])
		if count == 0 && err == nil {
			empty++
			if empty >= 100 {
				return nil, io.ErrNoProgress
			}
			continue
		}
		empty = 0
		n += count
		if err == io.EOF {
			return data[:n], nil
		}
		if err != nil {
			return nil, err
		}
	}
	var probe [1]byte
	if n, err := io.ReadFull(r, probe[:]); n != 0 {
		return nil, ErrTooLarge
	} else if err != io.EOF {
		return nil, err
	}
	return data, nil
}
