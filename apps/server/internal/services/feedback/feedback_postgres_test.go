package feedback

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// TestAllowSubmissionPostgres guards the ON CONFLICT DO UPDATE rate-limit
// upsert against bun's table-alias handling. Postgres rejects an unqualified
// column reference in ON CONFLICT DO UPDATE when the target table is aliased
// (bun aliases models automatically), which surfaced as a 503 on feedback
// submission in production. The window is a full day so the test cannot race
// a window boundary while asserting the limit.
func TestAllowSubmissionPostgres(t *testing.T) {
	ctx := context.Background()
	db := testdb.New(t)
	_, err := db.ExecContext(ctx, `INSERT INTO users (id, email) VALUES ('user-1', 'user-1@example.test')`)
	require.NoError(t, err)

	service := NewService(db, Config{}, nil)
	const limit = 5
	const window = 24 * time.Hour
	for attempt := 0; attempt < limit; attempt++ {
		allowed, err := service.AllowSubmission(ctx, "user-1", limit, window)
		require.NoError(t, err)
		require.True(t, allowed, "attempt %d should be allowed", attempt+1)
	}
	allowed, err := service.AllowSubmission(ctx, "user-1", limit, window)
	require.NoError(t, err)
	require.False(t, allowed, "limit must be enforced through the Postgres upsert")

	var count int
	require.NoError(t, db.NewSelect().
		Table("feedback_rate_limit_windows").
		ColumnExpr("COUNT(*)").
		Where("user_id = ?", "user-1").
		Scan(ctx, &count))
	require.Equal(t, 1, count, "rate limit must live in a single window row")
}

func TestDiscordReportSaysWhoSentIt(t *testing.T) {
	db := testdb.New(t)
	for _, statement := range []string{
		`INSERT INTO users (id, email, username, display_name) VALUES ('ana', 'ana_m@example.test', 'ana', '**Ana** @everyone'), ('rui', 'rui@example.test', 'rui', '')`,
		`INSERT INTO workspaces (id, name) VALUES ('studio', 'Clay [Studio]'), ('other', 'Private plans')`,
		`INSERT INTO workspace_members (workspace_id, user_id, role, status) VALUES ('studio', 'ana', 'admin', 'active')`,
	} {
		_, err := db.ExecContext(t.Context(), statement)
		require.NoError(t, err)
	}
	var body []byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	service := NewService(db, Config{Hosted: true, Enabled: true, Recipient: "Team"},
		&DiscordDestination{webhookURL: server.URL, client: server.Client()})
	require.True(t, service.PublicConfig().IncludesSender)

	deliver := func(userID, workspaceID string) map[string]string {
		id, err := service.Enqueue(t.Context(), Report{Category: "question", Message: "Can I edit a scheduled post?", UserID: userID, WorkspaceID: workspaceID})
		require.NoError(t, err)
		var job models.Job
		require.NoError(t, db.NewSelect().Model(&job).Where("id = ?", id).Scan(t.Context()))
		require.NotContains(t, job.Payload, "example.test")
		require.NoError(t, service.HandleDeliveryJob(t.Context(), job.Payload))
		var sent struct {
			AllowedMentions map[string][]string `json:"allowed_mentions"`
			Embeds          []struct {
				Title       string                         `json:"title"`
				Description string                         `json:"description"`
				Fields      []struct{ Name, Value string } `json:"fields"`
			} `json:"embeds"`
		}
		require.NoError(t, json.Unmarshal(body, &sent))
		require.Equal(t, map[string][]string{"parse": {}}, sent.AllowedMentions)
		require.Len(t, sent.Embeds, 1)
		require.Equal(t, "Cloud message for Rodrigo · Question", sent.Embeds[0].Title)
		require.Equal(t, "Can I edit a scheduled post?", sent.Embeds[0].Description)
		fields := map[string]string{}
		for _, field := range sent.Embeds[0].Fields {
			fields[field.Name] = field.Value
		}
		return fields
	}

	fields := deliver("ana", "studio")
	require.Equal(t, `\*\*Ana\*\* @`+"\u200b"+`everyone`, fields["From"])
	require.Equal(t, "`ana_m@example.test`", fields["Email"])
	require.Equal(t, `Clay \[Studio\]`, fields["Workspace"])

	// A username stands in for a missing name, and a workspace the sender does
	// not belong to is never named.
	fields = deliver("rui", "other")
	require.Equal(t, "rui", fields["From"])
	require.NotContains(t, fields, "Workspace")
}
