package ratelimit

import (
	"net/netip"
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
			if replicas[i%2].Allow(Per("login", 10, time.Minute), Email("private@example.com")) {
				allowed.Add(1)
			}
		}(i)
	}
	wg.Wait()
	require.EqualValues(t, 10, allowed.Load())
	require.ErrorIs(t, replicas[0].Take(t.Context(), Per("login", 10, time.Minute), Email("private@example.com")), ErrLimited)
	var stored string
	require.NoError(t, db.NewRaw("SELECT key_hash FROM auth_rate_limits").Scan(t.Context(), &stored))
	require.NotContains(t, stored, "private")
	_, err := db.Exec("UPDATE auth_rate_limits SET expires_at = 0")
	require.NoError(t, err)
	require.True(t, replicas[0].Allow(Per("login", 10, time.Minute), Email("private@example.com")))
	_, err = db.Exec("DROP TABLE auth_rate_limits")
	require.NoError(t, err)
	require.False(t, replicas[0].Allow(Per("other", 10, time.Minute), User("user-1")))
	err = replicas[0].Take(t.Context(), Per("other", 10, time.Minute), User("user-1"))
	require.Error(t, err)
	require.NotErrorIs(t, err, ErrLimited, "a count that could not be stored is not a used-up allowance")
}

func TestACallerWithoutAnIdentityIsRefused(t *testing.T) {
	for name, caller := range map[string]Caller{
		"zero":           {},
		"network":        Network(netip.Addr{}),
		"user":           User("  "),
		"workspace":      Workspace(""),
		"workspace user": WorkspaceUser("ws-1", ""),
		"token":          Token(""),
		"provider user":  ProviderUser("telegram", "-100", " "),
		"email":          Email(""),
		"grant":          Grant(""),
	} {
		t.Run(name, func(t *testing.T) {
			require.False(t, New().Allow(Per("any", 5, time.Minute), caller))
			require.ErrorIs(t, New().Take(t.Context(), Per("any", 5, time.Minute), caller), ErrNoCaller)
			require.False(t, New().Spend(caller, Budget{Name: "any", Total: 5, PerCaller: 1, Window: time.Minute}))
		})
	}
	var missing *Limiter
	require.False(t, missing.Allow(Per("any", 5, time.Minute), User("user-1")))
}

func TestNetworksCountTogetherOnlyWhenTheyAreOneCustomer(t *testing.T) {
	for _, tc := range []struct {
		name, first, second string
		together            bool
	}{
		{"two IPv4 addresses", "203.0.113.7", "203.0.113.8", false},
		{"mapped IPv4", "203.0.113.7", "::ffff:203.0.113.7", true},
		{"one IPv6 /64", "2001:db8:1:2::1", "2001:db8:1:2:ffff::9", true},
		{"two IPv6 /64s", "2001:db8:1:2::1", "2001:db8:1:3::1", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			limiter, rule := New(), Per("any", 1, time.Minute)
			require.True(t, limiter.Allow(rule, Network(netip.MustParseAddr(tc.first))))
			require.Equal(t, !tc.together, limiter.Allow(rule, Network(netip.MustParseAddr(tc.second))))
		})
	}
}

func TestOneCallerCannotUseUpASharedBudget(t *testing.T) {
	limiter := New()
	budget := Budget{Name: "provider", Total: 5, PerCaller: 3, Window: time.Minute}
	spent := func(caller Caller) (count int) {
		for range 10 {
			if limiter.Spend(caller, budget) {
				count++
			}
		}
		return count
	}
	require.Equal(t, 3, spent(User("first")))
	require.Equal(t, 2, spent(User("second")), "the rest of the budget is still there")
	require.Zero(t, spent(User("third")))
	require.False(t, New().Spend(User("first"), Budget{Name: "greedy", Total: 5, PerCaller: 5, Window: time.Minute}))
}

func TestSpendingFromTwoBudgetsNeedsRoomInBoth(t *testing.T) {
	limiter := New()
	hour := Budget{Name: "key-hour", Total: 4, PerCaller: 3, Window: time.Hour}
	month := Budget{Name: "key-month", Total: 10, PerCaller: 2, Window: 24 * time.Hour}
	for _, allowed := range []bool{true, true, false, false} {
		require.Equal(t, allowed, limiter.Spend(User("first"), hour, month))
	}
	require.True(t, limiter.Spend(User("second"), hour, month), "a refused request takes nothing from the others")
	require.True(t, limiter.Spend(User("second"), hour, month))
	require.False(t, limiter.Spend(User("third"), hour, month), "the hour is used up")
	require.False(t, limiter.Spend(User("fourth")))
}
