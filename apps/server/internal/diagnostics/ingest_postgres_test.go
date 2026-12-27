package diagnostics

import (
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestDurableReceiverCumulativeSamples(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	cfg := IngestConfig{Enabled: true, DiscordWebhookURL: "https://discord.example/hooks/1/token", DB: db, HTTPClient: &http.Client{Transport: new(alertRecorder)}}
	r := validReport()
	r.Operation = "db_migrate"
	r.ErrorCode = CodeStartupFailed
	r.OccurrenceCount = 1
	require.NoError(t, NewIngester(cfg).Accept(t.Context(), r))
	r.OccurrenceCount = 100
	require.NoError(t, NewIngester(cfg).Accept(t.Context(), r))
	require.NoError(t, NewIngester(cfg).Accept(t.Context(), r))
	next := r
	next.FirstSeen = r.FirstSeen.Add(12 * time.Minute)
	next.LastSeen = next.FirstSeen
	next.OccurrenceCount = 3
	require.NoError(t, NewIngester(cfg).Accept(t.Context(), next))
	r.OccurrenceCount = 105
	require.NoError(t, NewIngester(cfg).Accept(t.Context(), r))
	next.InstallationID = strings.Repeat("a", 32)
	next.Version = "1.2.4"
	require.NoError(t, NewIngester(cfg).Accept(t.Context(), next))
	var total, impact, groups int
	var stored string
	require.NoError(t, db.NewRaw(`SELECT count(*),sum(occurrences),sum(impact),json_agg(i)::text FROM owner_issues i`).Scan(ctx, &groups, &total, &impact, &stored))
	require.Equal(t, 1, groups)
	require.Equal(t, 111, total)
	require.Equal(t, 2, impact)
	require.Contains(t, stored, "db_migrate")
	require.NotContains(t, stored, r.InstallationID)
	require.NotContains(t, stored, r.Frames[0].Module)
	require.NotContains(t, stored, "discord.example")
}

func TestDurableReceiverConcurrentWindowsAndQuota(t *testing.T) {
	db := testdb.New(t)
	receiver := NewIngester(IngestConfig{Enabled: true, HTTPClient: &http.Client{Transport: new(alertRecorder)}, DiscordWebhookURL: "https://discord.example/hooks/1/token", DB: db, PerMinute: 6, Now: func() time.Time { return time.Unix(1782883000, 0) }})
	r := validReport()
	r.FirstSeen = time.Unix(1782882900, 0)
	r.LastSeen = r.FirstSeen
	r.Operation = "token:never_store"
	r.Version = "eyJ.redacted.invalid"
	var group sync.WaitGroup
	for _, count := range []int{1, 100, 200, 101, 2, 200} {
		sample := r
		sample.OccurrenceCount = count
		group.Go(func() {
			if receiver.Accept(t.Context(), sample) != nil {
				t.Error("valid sample rejected")
			}
		})
	}
	group.Wait()
	require.ErrorIs(t, receiver.Accept(t.Context(), r), ErrIngestQuota)
	var impact, total int
	var stored string
	require.NoError(t, db.NewRaw(`SELECT impact,occurrences,row_to_json(i)::text FROM owner_issues i`).Scan(t.Context(), &impact, &total, &stored))
	require.Equal(t, 1, impact)
	require.Equal(t, 200, total)
	require.NotContains(t, stored, "never_store")
	require.NotContains(t, stored, r.Version)
}
