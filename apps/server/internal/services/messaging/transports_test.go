package messaging

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/providerinbox"
	"github.com/stretchr/testify/require"
)

// Expose outstanding cancellation subscriptions without inspecting Go's
// internal context tree. This parent outlives individual account streams.
type transportParent struct {
	context.Context
	children atomic.Int32
}

func (*transportParent) Value(any) any { return nil }
func (p *transportParent) AfterFunc(f func()) func() bool {
	p.children.Add(1)
	stop := context.AfterFunc(p.Context, f)
	return func() bool {
		p.children.Add(-1)
		return stop()
	}
}

type streamTestProvider struct {
	testProvider
	platform.MessageStreamAdapter
}

type disconnectGate struct {
	checks       atomic.Int32
	disconnected chan struct{}
}

func (g *disconnectGate) IsEffectiveEnabled(context.Context, string, string) (bool, error) {
	switch g.checks.Add(1) {
	case 1:
		return true, nil
	case 2:
		close(g.disconnected)
	}
	return false, nil
}

func TestTransportReleasesFinishedAccountBeforeShutdown(t *testing.T) {
	t.Parallel()
	s, db, account, _ := messagingFixture(t)
	_, err := db.ExecContext(t.Context(), "UPDATE social_accounts SET platform = 'mastodon', instance_url = 'https://social.example' WHERE id = ?", account.ID)
	require.NoError(t, err)
	gate := &disconnectGate{disconnected: make(chan struct{})}
	s.SetFeatureGate(gate)
	platformtest.Add(&s.Adapters, "mastodon:https://social.example", streamTestProvider{})
	ctx, cancel := context.WithCancel(t.Context())
	parent := &transportParent{Context: ctx}
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.RunTransports(parent, providerinbox.NewService(db, nil))
	}()
	defer func() {
		cancel()
		<-done
	}()
	select {
	case <-gate.disconnected:
	case <-time.After(3 * time.Second):
		t.Fatal("account stream never rechecked opt-in")
	}
	require.Eventually(t, func() bool { return parent.children.Load() == 0 }, time.Second, time.Millisecond)
}
