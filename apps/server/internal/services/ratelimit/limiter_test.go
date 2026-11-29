package ratelimit

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestSharedLimitAcrossReplicas(t *testing.T) {
	db := testdb.New(t)
	replicas := []*Limiter{NewShared(db), NewShared(db)}
	var allowed atomic.Int64
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if replicas[i%2].Allow("login:email:private@example.com", 10, time.Minute) {
				allowed.Add(1)
			}
		}(i)
	}
	wg.Wait()
	require.EqualValues(t, 10, allowed.Load())
	var stored string
	require.NoError(t, db.NewRaw("SELECT key_hash FROM auth_rate_limits").Scan(t.Context(), &stored))
	require.NotContains(t, stored, "private")
	_, err := db.Exec("UPDATE auth_rate_limits SET expires_at = 0")
	require.NoError(t, err)
	require.True(t, replicas[0].Allow("login:email:private@example.com", 10, time.Minute))
	_, err = db.Exec("DROP TABLE auth_rate_limits")
	require.NoError(t, err)
	require.False(t, replicas[0].Allow("other", 10, time.Minute))
}
