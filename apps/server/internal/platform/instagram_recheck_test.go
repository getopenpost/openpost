package platform_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publishrecheck"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// Older releases stored some Instagram posts as refused although they were
// live. These tests run the stored jobs of the recheck against a database with
// such records and a fake Graph server.

// recheckGraph knows containers by id and lists the account's posts.
type recheckGraph struct {
	containers map[string]storyAnswer
	media      []string
	mediaReply *storyAnswer
	reads      []string
	writes     []string
}

func (g *recheckGraph) RoundTrip(r *http.Request) (*http.Response, error) {
	answer := storyAnswer{http.StatusBadRequest, `{"error":{"code":100,"error_subcode":33,"message":"Object does not exist"}}`}
	name := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	if r.Method != http.MethodGet {
		g.writes = append(g.writes, r.Method+" "+r.URL.Path)
	} else {
		g.reads = append(g.reads, name)
		if stored, ok := g.containers[name]; ok {
			answer = stored
		}
		if name == "media" {
			answer = storyAnswer{http.StatusOK, `{"data":[` + strings.Join(g.media, ",") + `]}`}
			if g.mediaReply != nil {
				answer = *g.mediaReply
			}
		}
	}
	return &http.Response{StatusCode: answer.status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(answer.body)), Request: r}, nil
}

type recheckTokens struct{}

func (recheckTokens) GetValidAccessToken(context.Context, string) (string, error) {
	return "token", nil
}

type recheckRun struct {
	t       *testing.T
	db      *bun.DB
	graph   *recheckGraph
	service *publishrecheck.Service
}

func newRecheckRun(t *testing.T) *recheckRun {
	t.Helper()
	run := &recheckRun{t: t, db: testdb.New(t), graph: &recheckGraph{containers: map[string]storyAnswer{}}}
	platform.ReplaceHTTPClientForTest(t, &http.Client{Transport: run.graph})
	run.service = publishrecheck.NewService(run.db, recheckTokens{}, notifications.NewService(run.db))
	platformtest.Add(&run.service.Adapters, "instagram", platform.NewInstagramAdapter("", "", ""))
	run.insert(
		&models.User{ID: "user-1", Email: "user-1@example.test"},
		&models.Organization{ID: "organization-1", Name: "Organization", CreatedByID: "user-1"},
		&models.Workspace{ID: "workspace-1", OrganizationID: "organization-1", Name: "Workspace"},
		&models.SocialAccount{ID: "account-1", WorkspaceID: "workspace-1", Slug: "instagram", Platform: "instagram", AccountID: "ig-1", AccessTokenEnc: []byte("token"), IsActive: true},
	)
	return run
}

func (run *recheckRun) insert(rows ...any) {
	run.t.Helper()
	for _, row := range rows {
		_, err := run.db.NewInsert().Model(row).Exec(run.t.Context())
		require.NoError(run.t, err)
	}
}

// failedPost stores a one-image post the way an older release left it after
// Meta answered media_publish with its rate limit.
func (run *recheckRun) failedPost(name, caption string, sentAt time.Time) {
	run.t.Helper()
	run.insert(
		&models.Publication{ID: name, WorkspaceID: "workspace-1", CreatedByID: "user-1", Title: name, Status: models.PublicationStatusFailed, ScheduledAt: sentAt},
		&models.PublicationSegment{ID: name + "-source", PublicationID: name, Body: caption},
		&models.Rendition{
			ID: name + "-rendition", PublicationID: name, SocialAccountID: "account-1", TargetKey: "instagram:account-1", Platform: "instagram",
			Profile: models.ContentProfileShortText, Status: models.RenditionStatusFailed, ErrorMessage: "Instagram refused this post.",
			ErrorKind: "media_rejected", ErrorCode: "meta:media_rejected:2207051", ErrorHTTPStatus: 400, ErrorAction: "edit",
		},
		&models.RenditionSegment{
			ID: name + "-output", RenditionID: name + "-rendition", PublicationSegmentID: name + "-source", Body: caption, MediaInherited: true,
			Status: models.RenditionStatusFailed, ErrorMessage: "Instagram refused this post.", ErrorCode: "meta:media_rejected:2207051",
		},
		&models.MediaAttachment{ID: name + "-image", WorkspaceID: "workspace-1", FilePath: name + ".jpg", FileHash: name, MimeType: "image/jpeg"},
		&models.RenditionSegmentMedia{RenditionSegmentID: name + "-output", MediaID: name + "-image"},
		&models.PublicationAuthorization{
			ID: name + "-authorization", BatchID: name, WorkspaceID: "workspace-1", PublicationID: name, RenditionID: name + "-rendition",
			Action: "publish", ActorOrigin: "worker", ActorUserID: "user-1", PublicationRevision: 1, SocialAccountID: "account-1",
			TargetKey: "instagram:account-1", ScheduledAt: sentAt, ContentHash: "sha256:content", MediaHash: "sha256:media",
			SettingsHash: "sha256:settings", PolicyMode: "scheduled", ConfirmedAt: sentAt,
		},
		&models.ProviderWriteAttempt{
			ID: name + "-attempt", AuthorizationID: name + "-authorization", OperationID: name + "-operation", AttemptNumber: 1, WorkspaceID: "workspace-1", PublicationID: name,
			RenditionID: name + "-rendition", SocialAccountID: "account-1", TargetKey: "instagram:account-1", Provider: "instagram", Operation: "publish",
			PayloadFingerprint: "sha256:" + name, Status: providerwrite.StatusDefiniteFailure, SubmissionState: string(platform.PublishSubmissionRejected),
			ProviderReference: fmt.Sprintf("ig1:p:%s-container:%d", name, sentAt.Unix()), RetrySafety: string(platform.PublishRetrySafe),
			SafeErrorClass: "definite_rejection", SafeErrorCode: "meta:media_rejected:2207051", ErrorHTTPStatus: 400,
			SendingStartedAt: sentAt, CompletedAt: sentAt, CreatedAt: sentAt, UpdatedAt: sentAt,
		},
		&models.ProviderDelivery{
			ID: name + "-delivery", WorkspaceID: "workspace-1", PublicationID: name, RenditionID: name + "-rendition", SocialAccountID: "account-1",
			TargetKey: "instagram:account-1", Provider: "instagram", State: providerwrite.DeliveryRejected, CurrentAttemptID: name + "-attempt",
			CurrentAttemptNumber: 1, CurrentAttemptCreatedAt: sentAt, RetrySafety: string(platform.PublishRetrySafe),
			SafeErrorCode: "meta:media_rejected:2207051", ErrorHTTPStatus: 400,
		},
	)
	run.graph.containers[name+"-container"] = containerStatus("FINISHED")
}

func (run *recheckRun) live(id, caption string, at time.Time) {
	run.graph.media = append(run.graph.media, fmt.Sprintf(`{"id":%q,"media_type":"IMAGE","caption":%q,"timestamp":%q,"permalink":"https://www.instagram.com/p/%s/"}`,
		id, caption, at.UTC().Format("2006-01-02T15:04:05-0700"), id))
}

// runJobs executes the stored chain the way a worker does, whatever its run
// times, and returns the first error a job reports.
func (run *recheckRun) runJobs() error {
	run.t.Helper()
	for range 20 {
		var job models.Job
		found := run.db.NewSelect().Model(&job).Where("type = ? AND status = ?", jobregistry.TypeInstagramRecheck, jobregistry.StatusPending).
			Order("run_at").Limit(1).Scan(run.t.Context())
		if found != nil {
			return nil
		}
		lockedAt := time.Now().UTC().Truncate(time.Microsecond)
		run.setJob(job.ID, jobregistry.StatusProcessing, lockedAt)
		ctx := providerwrite.WithJobExecution(run.t.Context(), job.ID, job.Attempts, lockedAt)
		if err := run.service.HandleJob(ctx, job.Payload); err != nil {
			run.setJob(job.ID, jobregistry.StatusPending, time.Time{})
			return err
		}
		run.setJob(job.ID, jobregistry.StatusCompleted, time.Time{})
	}
	run.t.Fatal("the chain does not end")
	return nil
}

func (run *recheckRun) setJob(id, status string, lockedAt time.Time) {
	run.t.Helper()
	_, err := run.db.NewUpdate().Model((*models.Job)(nil)).Set("status = ?, locked_at = ?", status, bun.NullTime{Time: lockedAt}).
		Where("id = ?", id).Exec(run.t.Context())
	require.NoError(run.t, err)
}

func (run *recheckRun) recheck() {
	run.t.Helper()
	require.NoError(run.t, run.service.Schedule(run.t.Context()))
	require.NoError(run.t, run.runJobs())
}

// stored reads everything the recheck may change about a post, as text.
func (run *recheckRun) stored(name string) string {
	run.t.Helper()
	var text string
	require.NoError(run.t, run.db.NewRaw(`SELECT concat_ws(E'\n',
		(SELECT to_jsonb(p)::text FROM publications p WHERE p.id = ?0),
		(SELECT to_jsonb(r)::text FROM renditions r WHERE r.publication_id = ?0),
		(SELECT to_jsonb(s)::text FROM rendition_segments s WHERE s.id = ?0 || '-output'),
		(SELECT to_jsonb(a)::text FROM provider_write_attempts a WHERE a.publication_id = ?0),
		(SELECT to_jsonb(d)::text FROM provider_deliveries d WHERE d.publication_id = ?0),
		(SELECT string_agg(to_jsonb(n)::text, ',') FROM user_notifications n WHERE n.dedup_key LIKE 'publication:' || ?0 || ':%'),
		(SELECT count(*)::text FROM publication_lifecycle_events e WHERE e.publication_id = ?0))`, name).Scan(run.t.Context(), &text))
	return text
}

func (run *recheckRun) rendition(name string) models.Rendition {
	run.t.Helper()
	var rendition models.Rendition
	require.NoError(run.t, run.db.NewSelect().Model(&rendition).Where("id = ?", name+"-rendition").Scan(run.t.Context()))
	return rendition
}

func (run *recheckRun) requireUntouched(name, before string) {
	run.t.Helper()
	require.NotEmpty(run.t, run.graph.reads, "the post must have been looked up")
	require.Equal(run.t, before, run.stored(name))
	require.Empty(run.t, run.graph.writes)
}

func sentRecently() time.Time { return time.Now().UTC().Add(-72 * time.Hour).Truncate(time.Second) }

func TestInstagramRecheckCorrectsAPostThatIsLive(t *testing.T) {
	run := newRecheckRun(t)
	sentAt := sentRecently()
	run.failedPost("launch", "Launch update", sentAt)
	run.failedPost("quiet", "Never went out", sentAt.Add(time.Hour))
	run.live("live-1", "Launch update", sentAt.Add(3*time.Second))
	failure, err := notifications.NewPublicationResultOutcome(notifications.PublicationResultFacts{
		RecipientUserID: "user-1", WorkspaceID: "workspace-1", PublicationID: "launch", DeliveryID: "job-1",
		FailedDestinations: []string{"instagram"},
	})
	require.NoError(t, err)
	require.NoError(t, notifications.NewService(run.db).Record(t.Context(), failure))
	quiet := run.stored("quiet")

	run.recheck()

	rendition := run.rendition("launch")
	require.Equal(t, models.RenditionStatusPublished, rendition.Status)
	require.Equal(t, "live-1", rendition.ExternalID)
	require.EqualValues(t, "https://www.instagram.com/p/live-1/", rendition.ExternalURL)
	require.Empty(t, rendition.ErrorMessage+rendition.ErrorKind+rendition.ErrorCode+rendition.ErrorAction)
	require.True(t, rendition.UpdatedAt.Equal(sentAt), "published when it was sent, not now: %s", rendition.UpdatedAt)
	var output models.RenditionSegment
	require.NoError(t, run.db.NewSelect().Model(&output).Where("id = 'launch-output'").Scan(t.Context()))
	require.Equal(t, models.RenditionStatusPublished, output.Status)
	require.Equal(t, "live-1", output.ExternalID)
	var attempt models.ProviderWriteAttempt
	require.NoError(t, run.db.NewSelect().Model(&attempt).Where("id = 'launch-attempt'").Scan(t.Context()))
	require.Equal(t, providerwrite.StatusAccepted, attempt.Status)
	require.Equal(t, "live-1", attempt.ExternalID)
	require.Empty(t, attempt.SafeErrorCode)
	var delivery models.ProviderDelivery
	require.NoError(t, run.db.NewSelect().Model(&delivery).Where("id = 'launch-delivery'").Scan(t.Context()))
	require.Equal(t, providerwrite.DeliveryLive, delivery.State)
	require.Equal(t, "live-1", delivery.ExternalID)
	rendition.Status = models.RenditionStatusFailed
	_, err = lifecycle.RetryableDelivery(t.Context(), run.db, rendition)
	require.Error(t, err, "the delivery of a live post allows no second send")
	var publication models.Publication
	require.NoError(t, run.db.NewSelect().Model(&publication).Where("id = 'launch'").Scan(t.Context()))
	require.Equal(t, models.PublicationStatusPublished, publication.Status)
	var event models.PublicationLifecycleEvent
	require.NoError(t, run.db.NewSelect().Model(&event).Where("publication_id = 'launch'").Scan(t.Context()))
	require.Equal(t, lifecycle.EventPublished, event.Type)
	require.True(t, event.CreatedAt.Equal(sentAt))
	var notice models.UserNotification
	require.NoError(t, run.db.NewSelect().Model(&notice).Where("user_id = 'user-1'").Scan(t.Context()))
	require.Equal(t, "Post published", notice.Title)
	require.False(t, notice.ReadAt.IsZero())

	run.requireUntouched("quiet", quiet)

	// A restart, or another worker, finds its receipt and looks nothing up.
	after, reads := run.stored("launch"), len(run.graph.reads)
	run.recheck()
	require.Len(t, run.graph.reads, reads)
	require.Equal(t, after, run.stored("launch"))
	run.requireUntouched("quiet", quiet)
}

func TestInstagramRecheckAcceptsAPublishedContainerWithoutALink(t *testing.T) {
	run := newRecheckRun(t)
	run.failedPost("launch", "Launch update", sentRecently())
	run.graph.containers["launch-container"] = containerStatus("PUBLISHED")

	run.recheck()

	rendition := run.rendition("launch")
	require.Equal(t, models.RenditionStatusPublished, rendition.Status)
	require.Empty(t, rendition.ExternalID)
	require.Empty(t, run.graph.writes)
}

func TestInstagramRecheckLeavesUncertainPostsAlone(t *testing.T) {
	sentAt := sentRecently()
	for name, arrange := range map[string]func(run *recheckRun){
		"two similar posts": func(run *recheckRun) {
			run.live("live-1", "Launch update", sentAt.Add(2*time.Second))
			run.live("live-2", "Launch update", sentAt.Add(9*time.Second))
		},
		"another caption": func(run *recheckRun) { run.live("live-1", "Launch update 2", sentAt.Add(2*time.Second)) },
		"another time":    func(run *recheckRun) { run.live("live-1", "Launch update", sentAt.Add(5*time.Minute)) },
		"expired":         func(run *recheckRun) { run.graph.containers["launch-container"] = containerStatus("EXPIRED") },
		"container gone":  func(run *recheckRun) { delete(run.graph.containers, "launch-container") },
		"already known as another post": func(run *recheckRun) {
			run.live("live-1", "Launch update", sentAt.Add(2*time.Second))
			run.insert(
				&models.Publication{ID: "copy", WorkspaceID: "workspace-1", CreatedByID: "user-1", Status: models.PublicationStatusPublished},
				&models.Rendition{ID: "copy-rendition", PublicationID: "copy", SocialAccountID: "account-1", TargetKey: "instagram:account-1", Platform: "instagram", Profile: models.ContentProfileShortText, Status: models.RenditionStatusPublished, ExternalID: "live-1"},
			)
		},
	} {
		t.Run(name, func(t *testing.T) {
			run := newRecheckRun(t)
			run.failedPost("launch", "Launch update", sentAt)
			arrange(run)
			before := run.stored("launch")
			run.recheck()
			run.requireUntouched("launch", before)
		})
	}
}

// A person may have sent the post again. Both posts are live then, and the
// record of the second one stays as it is.
func TestInstagramRecheckKeepsTheCorrectionOfALivePost(t *testing.T) {
	run := newRecheckRun(t)
	sentAt := sentRecently()
	run.failedPost("launch", "Launch update", sentAt)
	run.live("live-1", "Launch update", sentAt.Add(2*time.Second))
	run.live("live-2", "Launch update", sentAt.Add(2*time.Hour))
	run.insert(
		&models.Publication{ID: "copy", WorkspaceID: "workspace-1", CreatedByID: "user-1", CorrectsPublicationID: "launch", Status: models.PublicationStatusPublished},
		&models.Rendition{ID: "copy-rendition", PublicationID: "copy", SocialAccountID: "account-1", TargetKey: "instagram:account-1", Platform: "instagram", Profile: models.ContentProfileShortText, Status: models.RenditionStatusPublished, ExternalID: "live-2"},
	)
	copied := run.stored("copy")

	run.recheck()

	require.Equal(t, "live-1", run.rendition("launch").ExternalID)
	require.Equal(t, copied, run.stored("copy"))
	require.Empty(t, run.graph.writes)
}

func TestInstagramRecheckSkipsPostsThatAreNotItsConcern(t *testing.T) {
	for name, change := range map[string]string{
		"inactive account":       `UPDATE social_accounts SET is_active = false`,
		"older than the receipt": `UPDATE provider_write_attempts SET sending_started_at = now() - interval '29 days'`,
		"other refusal":          `UPDATE provider_write_attempts SET safe_error_code = 'meta:media_rejected:2207005'`,
		"before media_publish":   `UPDATE provider_write_attempts SET provider_reference = 'ig1:f:launch-container'`,
		"sent again since": `INSERT INTO provider_write_attempts (id, operation_id, authorization_id, attempt_number, workspace_id, publication_id, rendition_id, social_account_id, target_key, provider, operation, payload_fingerprint, status, submission_state, retry_safety)
			SELECT 'second', operation_id, authorization_id, 2, workspace_id, publication_id, rendition_id, social_account_id, target_key, provider, operation, payload_fingerprint, 'accepted', 'accepted', 'never' FROM provider_write_attempts`,
		"delivery job waits": `INSERT INTO jobs (id, type, scope_id, payload, status, run_at) VALUES ('delivery', 'publish_publication', 'launch', '{"rendition_id":"launch-rendition"}', 'pending', now())`,
	} {
		t.Run(name, func(t *testing.T) {
			run := newRecheckRun(t)
			sentAt := sentRecently()
			run.failedPost("launch", "Launch update", sentAt)
			run.live("live-1", "Launch update", sentAt.Add(2*time.Second))
			// The chain exists before the change, so both the schedule and the
			// running job have to respect it.
			require.NoError(t, run.service.Schedule(t.Context()))
			_, err := run.db.ExecContext(t.Context(), change)
			require.NoError(t, err)
			require.NoError(t, run.runJobs())
			require.Empty(t, run.graph.reads)
			require.Equal(t, models.RenditionStatusFailed, run.rendition("launch").Status)
		})
	}
}

func TestInstagramRecheckWaitsOutARateLimit(t *testing.T) {
	run := newRecheckRun(t)
	sentAt := sentRecently()
	run.failedPost("launch", "Launch update", sentAt)
	run.failedPost("later", "Second post", sentAt.Add(time.Hour))
	run.live("live-1", "Launch update", sentAt.Add(2*time.Second))
	run.graph.mediaReply = &storyAnswer{http.StatusBadRequest, `{"error":{"code":4,"message":"Application request limit reached"}}`}
	before := run.stored("launch")

	require.NoError(t, run.service.Schedule(t.Context()))
	err := run.runJobs()
	wait, pending := providerwrite.IsPending(err)
	require.True(t, pending, "the worker must put the job back without using an attempt: %v", err)
	require.GreaterOrEqual(t, wait, time.Hour)
	run.requireUntouched("launch", before)
	require.NotContains(t, run.graph.reads, "later-container", "the account's other posts wait as well")

	run.graph.mediaReply = nil
	require.NoError(t, run.runJobs())
	require.Equal(t, models.RenditionStatusPublished, run.rendition("launch").Status)
	require.Contains(t, run.graph.reads, "later-container")
}

func TestInstagramRecheckMovesOnAfterRepeatedOutages(t *testing.T) {
	run := newRecheckRun(t)
	sentAt := sentRecently()
	run.failedPost("launch", "Launch update", sentAt)
	run.failedPost("later", "Second post", sentAt.Add(time.Hour))
	run.live("live-2", "Second post", sentAt.Add(time.Hour+time.Second))
	run.graph.containers["launch-container"] = storyAnswer{http.StatusInternalServerError, unknownErrorBody}

	require.NoError(t, run.service.Schedule(t.Context()))
	err := run.runJobs()
	require.Error(t, err)
	require.False(t, errors.Is(err, providerwrite.ErrOutcomePending))

	definition, _ := jobregistry.Lookup(jobregistry.TypeInstagramRecheck)
	_, err = run.db.NewUpdate().Model((*models.Job)(nil)).Set("attempts = ?", definition.DefaultMaxAttempts-1).Where("TRUE").Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, run.runJobs())
	require.Equal(t, models.RenditionStatusFailed, run.rendition("launch").Status)
	require.Equal(t, models.RenditionStatusPublished, run.rendition("later").Status)
}

func TestInstagramRecheckSettlesAStoryOnlyWhenItsLastPartIsLive(t *testing.T) {
	for reference, want := range map[string]string{
		"ig1:t:0:-:story-container":      models.RenditionStatusFailed,
		"ig1:t:1:live-1:story-container": models.RenditionStatusPublished,
	} {
		t.Run(reference, func(t *testing.T) {
			run := newRecheckRun(t)
			run.failedPost("story", "", sentRecently())
			run.insert(
				&models.MediaAttachment{ID: "second-image", WorkspaceID: "workspace-1", FilePath: "second.jpg", FileHash: "second", MimeType: "image/jpeg"},
				&models.RenditionSegmentMedia{RenditionSegmentID: "story-output", MediaID: "second-image", DisplayOrder: 1},
			)
			_, err := run.db.NewUpdate().Model((*models.Rendition)(nil)).Set("profile = 'story'").Where("TRUE").Exec(t.Context())
			require.NoError(t, err)
			_, err = run.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("provider_reference = ?", reference).Where("TRUE").Exec(t.Context())
			require.NoError(t, err)
			run.graph.containers["story-container"] = containerStatus("PUBLISHED")
			run.recheck()
			require.Equal(t, want, run.rendition("story").Status)
			require.Empty(t, run.graph.writes)
		})
	}
}
