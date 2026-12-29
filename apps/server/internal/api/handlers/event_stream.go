package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/labstack/echo/v4"
)

// streamEvents serializes progress and heartbeats. A failed write or flush may
// precede request cancellation, so stop the producer on either signal.
func streamEvents[T any](response huma.Context, interval time.Duration, started, heartbeat T, produce func(context.Context, func(T)) *T) {
	ctx, cancel := context.WithCancel(response.Context())
	var worker sync.WaitGroup
	defer worker.Wait()
	defer cancel()

	writer := response.BodyWriter()
	encoder := json.NewEncoder(writer)
	rw, _ := writer.(http.ResponseWriter)
	if echoResponse, ok := rw.(*echo.Response); ok {
		// Echo's Flush discards errors from the underlying writer.
		rw = echoResponse.Unwrap()
	}
	controller := http.NewResponseController(rw)
	var lock sync.Mutex
	write := func(event T) {
		if ctx.Err() != nil {
			return
		}
		if err := encoder.Encode(event); err != nil {
			cancel()
			return
		}
		if err := controller.Flush(); err != nil && !errors.Is(err, http.ErrNotSupported) {
			cancel()
		}
	}
	write(started)
	if ctx.Err() != nil {
		return
	}
	emit := func(event T) {
		lock.Lock()
		defer lock.Unlock()
		write(event)
	}
	worker.Go(func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				emit(heartbeat)
			}
		}
	})
	last := produce(ctx, emit)
	// Stop heartbeats under the same lock so the terminal event stays last.
	lock.Lock()
	defer lock.Unlock()
	if last != nil {
		write(*last)
	}
	cancel()
}
