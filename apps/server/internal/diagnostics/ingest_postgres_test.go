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
	cfg := IngestConfig{Enabled: true, DeploymentSecret: testDeploymentSecret, DiscordWebhookURL: "https://discord.example/hooks/1/token", DB: db, HTTPClient: &http.Client{Transport: new(alertRecorder)}}
	r := validReport()
	r.Operation = "db_migrate"
	r.ErrorCode = CodeStartupFailed
	r.OccurrenceCount = 1
	require.NoError(t, acceptOwn(t.Context(), NewIngester(cfg), r))
	r.OccurrenceCount = 100
	require.NoError(t, acceptOwn(t.Context(), NewIngester(cfg), r))
	require.NoError(t, acceptOwn(t.Context(), NewIngester(cfg), r))
	next := r
	next.FirstSeen = r.FirstSeen.Add(12 * time.Minute)
	next.LastSeen = next.FirstSeen
	next.OccurrenceCount = 3
	require.NoError(t, acceptOwn(t.Context(), NewIngester(cfg), next))
	r.OccurrenceCount = 105
	require.NoError(t, acceptOwn(t.Context(), NewIngester(cfg), r))
	next.InstallationID = strings.Repeat("a", 32)
	next.Version = "1.2.4"
	require.NoError(t, acceptOwn(t.Context(), NewIngester(cfg), next))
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
	receiver := NewIngester(IngestConfig{Enabled: true, DeploymentSecret: testDeploymentSecret, HTTPClient: &http.Client{Transport: new(alertRecorder)}, DiscordWebhookURL: "https://discord.example/hooks/1/token", DB: db, PerMinute: 6, Now: func() time.Time { return time.Unix(1782883000, 0) }})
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
			if acceptOwn(t.Context(), receiver, sample) != nil {
				t.Error("valid sample rejected")
			}
		})
	}
	group.Wait()
	require.ErrorIs(t, acceptOwn(t.Context(), receiver, r), ErrIngestQuota)
	var impact, total int
	var stored string
	require.NoError(t, db.NewRaw(`SELECT impact,occurrences,row_to_json(i)::text FROM owner_issues i`).Scan(t.Context(), &impact, &total, &stored))
	require.Equal(t, 1, impact)
	require.Equal(t, 200, total)
	require.NotContains(t, stored, "never_store")
	require.NotContains(t, stored, r.Version)
}

func TestExpectedProviderFailuresOnlyEscalateAcrossInstallations(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	receiver := NewIngester(IngestConfig{Enabled: true, DeploymentSecret: testDeploymentSecret, DB: db, DiscordWebhookURL: "https://discord.example/hooks/1/token", HTTPClient: &http.Client{Transport: new(alertRecorder)}})
	r := validReport()
	r.Surface, r.ErrorCode, r.Operation, r.HTTPStatus = SurfaceWorker, CodeProviderOutage, "engagement_account_sync", 0
	r.ErrorKind = "deadline_exceeded"
	for index, installation := range []string{"a", "a", "b", "c"} {
		r.InstallationID = strings.Repeat(installation, 32)
		require.NoError(t, acceptOwn(ctx, receiver, r))
		var state string
		require.NoError(t, db.NewRaw("SELECT state FROM owner_issues").Scan(ctx, &state))
		if index < 3 {
			require.Equal(t, "resolved", state)
		} else {
			require.Equal(t, "open", state)
		}
	}
	_, err := db.ExecContext(ctx, `UPDATE owner_issues SET state='resolved',state_override=true;
        INSERT INTO owner_issue_notes(issue_id,body,priority,state) SELECT id,'Checked',priority,state FROM owner_issues`)
	require.NoError(t, err)
	for index, installation := range []string{"a", "b", "c"} {
		r.FirstSeen = time.Now().UTC()
		r.LastSeen = r.FirstSeen
		r.InstallationID = strings.Repeat(installation, 32)
		require.NoError(t, acceptOwn(ctx, receiver, r))
		var opened bool
		require.NoError(t, db.NewRaw("SELECT state='open' FROM owner_issues").Scan(ctx, &opened))
		require.Equal(t, index == 2, opened)
	}
}

func TestReceiverSuppressesResolvedAlertsWithoutHidingOtherFailures(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	alerts := new(alertRecorder)
	cfg := IngestConfig{Enabled: true, DeploymentSecret: testDeploymentSecret, DB: db, DiscordWebhookURL: "https://discord.example/hooks/1/token", HTTPClient: &http.Client{Transport: alerts}}
	r := validReport()
	r.Operation = "/api/v1/webhooks/telegram"
	r.HTTPMethod = "POST"
	r.HTTPStatus = 503
	require.NoError(t, acceptOwn(ctx, NewIngester(cfg), r))
	var detail string
	require.NoError(t, db.NewRaw("SELECT summary FROM owner_issues").Scan(ctx, &detail))
	require.Contains(t, detail, "503")
	_, err := db.ExecContext(ctx, "UPDATE owner_issues SET state='resolved',state_override=true,dedupe_key=split_part(dedupe_key,'/',1); UPDATE owner_issue_samples SET resolved=true")
	require.NoError(t, err)
	another := NewIngester(cfg)
	r.InstallationID = strings.Repeat("a", 32)
	different := r
	different.HTTPStatus = 500
	require.NoError(t, acceptOwn(ctx, another, different))
	require.NoError(t, acceptOwn(ctx, another, r))
	another.mu.Lock()
	quiet := len(another.alerts) == 1
	for key := range another.alerts {
		quiet = quiet && key.DedupeKey == dedupeKeyFor(different)
	}
	another.mu.Unlock()
	require.True(t, quiet)
	var opened int
	require.NoError(t, db.NewRaw("SELECT occurrences FROM owner_issues WHERE state='resolved' AND dedupe_key LIKE '%/503'").Scan(ctx, &opened))
	require.Equal(t, 2, opened)
	require.NoError(t, db.NewRaw("SELECT count(*) FROM owner_issues WHERE state='open'").Scan(ctx, &opened))
	require.Equal(t, 1, opened)
	require.Eventually(t, func() bool { return len(alerts.requests()) == 2 }, 2*time.Second, 10*time.Millisecond)
}
