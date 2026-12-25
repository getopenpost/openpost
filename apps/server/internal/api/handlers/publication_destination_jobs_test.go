package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// patientNetwork accepts every post at once for the "live" account and keeps
// the other accounts waiting for their own time between checks.
type patientNetwork struct {
	platform.Adapter
	checkEvery map[string]time.Duration

	mu     sync.Mutex
	sent   map[string]int
	checks map[string]int
}

func (n *patientNetwork) waiting(accountID string) platform.PublishResult {
	return platform.PublishResult{
		SubmissionState: platform.PublishSubmissionPending, ProviderState: "processing", ProviderReference: "upload-" + accountID,
		RetrySafety: platform.PublishRetryReconcileOnly, ReconcileAfter: n.checkEvery[accountID],
	}
}

func (n *patientNetwork) Publish(_ context.Context, _, accountID string, req *platform.PublishRequest) (platform.PublishResult, error) {
	n.mu.Lock()
	n.sent[accountID]++
	n.mu.Unlock()
	if n.checkEvery[accountID] > 0 {
		result := n.waiting(accountID)
		return result, req.BeginWrite(result)
	}
	if err := req.BeginWrite(platform.PublishResult{RetrySafety: platform.PublishRetryNever}); err != nil {
		return platform.PublishResult{}, err
	}
	result := platform.AcceptedPublishResult("live-" + accountID)
	return result, req.Checkpoint(result)
}

// ReconcilePublish finds a post live on its first check.
func (n *patientNetwork) ReconcilePublish(_ context.Context, _, accountID, _ string) (platform.PublishResult, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.checks[accountID]++
	return platform.AcceptedPublishResult("live-" + accountID), nil
}

func (n *patientNetwork) counts() (sent, checks map[string]int) {
	n.mu.Lock()
	defer n.mu.Unlock()
	sent, checks = map[string]int{}, map[string]int{}
	for account, count := range n.sent {
		sent[account] = count
	}
	for account, count := range n.checks {
		checks[account] = count
	}
	return sent, checks
}

// passTime moves everything the queue waits for closer by the given time.
func (s goldenServer) passTime(t *testing.T, elapsed time.Duration) {
	t.Helper()
	for _, statement := range []string{
		"UPDATE provider_write_attempts SET reconcile_after = reconcile_after - ? * interval '1 second' WHERE reconcile_after IS NOT NULL",
		"UPDATE renditions SET error_retry_at = error_retry_at - ? * interval '1 second' WHERE error_retry_at IS NOT NULL",
		"UPDATE jobs SET run_at = run_at - ? * interval '1 second' WHERE status = 'pending'",
	} {
		_, err := s.db.ExecContext(t.Context(), statement, elapsed.Seconds())
		require.NoError(t, err)
	}
}

// requireShownChecksMatchJobs compares the check time people read on a waiting
// destination with the time its job really runs.
func (s goldenServer) requireShownChecksMatchJobs(t *testing.T, postID string, accountIDs ...string) {
	t.Helper()
	require.EventuallyWithT(t, func(c *assert.CollectT) {
		shown := map[string]time.Time{}
		renditions := map[string]string{}
		for _, rendition := range s.post(t, postID).Renditions {
			renditions[rendition.SocialAccountID] = rendition.ID
			if rendition.Delivery != nil && rendition.Delivery.NextReconciliationAt != "" {
				at, err := time.Parse(time.RFC3339, rendition.Delivery.NextReconciliationAt)
				require.NoError(c, err)
				shown[rendition.SocialAccountID] = at
			}
		}
		for _, accountID := range accountIDs {
			require.Contains(c, shown, accountID)
			var runAt time.Time
			require.NoError(c, s.db.NewSelect().Model((*models.Job)(nil)).Column("run_at").
				Where("status = 'pending' AND payload ->> 'rendition_id' = ?", renditions[accountID]).Scan(t.Context(), &runAt))
			require.WithinDuration(c, runAt, shown[accountID], 2*time.Second)
		}
	}, 5*time.Second, 20*time.Millisecond)
}

func destinationStatuses(post PublicationResponse) map[string]string {
	statuses := map[string]string{}
	for _, rendition := range post.Renditions {
		statuses[rendition.SocialAccountID] = rendition.Status
	}
	return statuses
}

// A network that takes a minute must not wait for one that checks back every
// fifteen minutes (#643).
func TestEveryDestinationIsCheckedAtItsOwnTime(t *testing.T) {
	t.Parallel()
	server := newGoldenServer(t, "mastodon", "live", "minute", "quarter")
	network := &patientNetwork{
		Adapter: server.networkAdapter(), sent: map[string]int{}, checks: map[string]int{},
		checkEvery: map[string]time.Duration{"minute": time.Minute, "quarter": 15 * time.Minute},
	}
	created := server.request(http.MethodPost, "/api/v1/publications", `{"workspace_id":"workspace-1","title":"Launch","source_text":"Launch day","content_profile":"short_text","renditions":[
		{"social_account_id":"account-live","profile":"short_text","body":"Launch day"},
		{"social_account_id":"account-minute","profile":"short_text","body":"Launch day"},
		{"social_account_id":"account-quarter","profile":"short_text","body":"Launch day"}]}`)
	var post PublicationResponse
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &post))
	server.request(http.MethodPost, "/api/v1/publications/"+post.ID+"/publish-now", fmt.Sprintf(`{"expected_revision":%d}`, post.Revision))
	server.startWorker(t, network)

	settled := func(want map[string]string) func() bool {
		return func() bool {
			got := destinationStatuses(server.post(t, post.ID))
			for account, status := range want {
				if got[account] != status {
					return false
				}
			}
			sent, _ := network.counts()
			return len(sent) == 3
		}
	}
	require.Eventually(t, settled(map[string]string{"account-live": models.RenditionStatusPublished}), 5*time.Second, 20*time.Millisecond)

	server.requireShownChecksMatchJobs(t, post.ID, "account-minute", "account-quarter")

	server.passTime(t, time.Minute+time.Second)
	require.Eventually(t, settled(map[string]string{"account-minute": models.RenditionStatusPublished}), 3*time.Second, 20*time.Millisecond,
		"the one minute check must happen after one minute")
	waiting := server.post(t, post.ID)
	require.Equal(t, models.PublicationStatusPublishing, waiting.Status)
	require.Equal(t, models.RenditionStatusPublishing, destinationStatuses(waiting)["account-quarter"])
	_, checks := network.counts()
	require.Equal(t, map[string]int{"minute": 1}, checks, "the fifteen minute check is not due yet")

	server.passTime(t, 14*time.Minute)
	require.Eventually(t, func() bool { return server.post(t, post.ID).Status == models.PublicationStatusPublished }, 3*time.Second, 20*time.Millisecond)
	sent, checks := network.counts()
	require.Equal(t, map[string]int{"live": 1, "minute": 1, "quarter": 1}, sent, "nothing is sent twice")
	require.Equal(t, map[string]int{"minute": 1, "quarter": 1}, checks)
}
