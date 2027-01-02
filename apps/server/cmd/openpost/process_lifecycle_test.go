package main

import (
	"context"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	apiroutes "github.com/openpost/backend/internal/api"
	telegramservice "github.com/openpost/backend/internal/services/telegram"
	"github.com/stretchr/testify/require"
)

type recordingWebProcess struct {
	readiness *apiroutes.Readiness
	mu        sync.Mutex
	draining  bool
	wait      bool
}

func (p *recordingWebProcess) Shutdown(ctx context.Context) error {
	p.mu.Lock()
	p.draining = !p.readiness.IsReady()
	p.mu.Unlock()
	if p.wait {
		<-ctx.Done()
		return ctx.Err()
	}
	return nil
}

type recordingWorkerProcess struct {
	readiness *apiroutes.Readiness
	mu        sync.Mutex
	draining  bool
	quiesced  bool
	wait      bool
}

func (p *recordingWorkerProcess) Quiesce() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.draining = !p.readiness.IsReady()
	p.quiesced = true
}

func (p *recordingWorkerProcess) Wait(ctx context.Context) error {
	if p.wait {
		<-ctx.Done()
		return ctx.Err()
	}
	return nil
}

func TestDrainUsesOneBoundedDeadlineForWebAndWorker(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		readiness := apiroutes.NewReadiness()
		web := &recordingWebProcess{readiness: readiness, wait: true}
		worker := &recordingWorkerProcess{readiness: readiness, wait: true}
		shutdownCtx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		defer cancel()
		startedAt := time.Now()

		errors := drainRuntime(shutdownCtx, readiness, web, worker)

		require.ErrorIs(t, errors[0], context.DeadlineExceeded)
		require.Equal(t, 30*time.Second, time.Since(startedAt), "both roles share one deadline")
		synctest.Wait()
		require.True(t, web.draining, "web shuts down after readiness is withdrawn")
		require.True(t, worker.draining, "worker quiesces after readiness is withdrawn")
		require.True(t, worker.quiesced)
	})
}

func TestTelegramRegistrationRecoversWithoutRestart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls int
		start := time.Now()
		retryTelegramWebhook(t.Context(), "https://example.test", func(ctx context.Context, url string) error {
			calls++
			if calls == 1 {
				return telegramservice.ErrProviderUnavailable
			}
			return nil
		})
		require.Equal(t, 2, calls)
		require.Equal(t, 3*time.Minute, time.Since(start))
	})
}
