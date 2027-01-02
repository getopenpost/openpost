package publisher

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

const replyJobID = "reply-job"

// answeringAdapter counts what really goes out and answers it.
type answeringAdapter struct {
	fakePublisherAdapter
	answer func(sent int) (platform.PublishResult, error)
	sent   int
}

func (a *answeringAdapter) Publish(_ context.Context, _, _ string, req *platform.PublishRequest) (platform.PublishResult, error) {
	if err := req.BeginWrite(platform.PublishResult{}); err != nil {
		return platform.PublishResult{}, err
	}
	a.sent++
	return a.answer(a.sent)
}

// queueReply stores a follow-up under the published post the way the API does.
func (s *publisherLifecycleTestServer) queueReply(t *testing.T) {
	t.Helper()
	ctx := t.Context()
	runAt := time.Now().UTC().Truncate(time.Microsecond)
	_, err := s.db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("status = ?", models.RenditionStatusPublished).Set("external_id = 'live-post'").
		Where("id = ?", "rendition-1").Exec(ctx)
	require.NoError(t, err)
	payload := map[string]any{
		"publication_id": "publication-1", "rendition_id": "rendition-1", "action": publicationauth.ActionReply, "body": "More detail",
		"authorization_batch_id": "reply-batch", "authorization_scheduled_at": runAt.Format(time.RFC3339Nano),
	}
	raw, err := json.Marshal(payload)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Job{ID: replyJobID, Type: "publish_publication", ScopeID: "publication-1", Payload: string(raw), RunAt: runAt, Status: "pending"}).Exec(ctx)
	require.NoError(t, err)
	_, _, err = publicationauth.CreateExplicit(ctx, s.db, publicationauth.ExplicitInput{
		BatchInput: publicationauth.BatchInput{
			BatchID: "reply-batch", PublicationID: "publication-1", Action: publicationauth.ActionReply,
			Actor:      workspaceaccess.ActorFacts{Origin: publicationauth.OriginWorker, UserID: "user-1"},
			PolicyMode: publicationauth.PolicyReplyImmediate, ConfirmedAt: runAt,
		},
		RenditionID: "rendition-1", JobID: replyJobID, RunAt: runAt, Content: "More detail",
		Settings: map[string]any{"parent_id": "", "settings": map[string]any(nil)},
	})
	require.NoError(t, err)
}

func (s *publisherLifecycleTestServer) sendReply(t *testing.T) error {
	t.Helper()
	ctx, payload := s.claimJob(t, replyJobID)
	return s.service.HandlePublishPublicationJob(ctx, payload)
}

// The delivery of a destination is about its post. A reply in its place would
// make a live post look refused, and open the reply instead of the post.
func TestAReplyNeverTakesThePlaceOfItsPost(t *testing.T) {
	t.Parallel()
	for name, reply := range map[string]func() (platform.PublishResult, error){
		"sent": func() (platform.PublishResult, error) { return platform.AcceptedPublishResult("reply-1"), nil },
		"refused": func() (platform.PublishResult, error) {
			return platform.PublishResult{}, &platform.HTTPError{StatusCode: http.StatusBadRequest}
		},
		"unconfirmed": func() (platform.PublishResult, error) {
			return platform.PublishResult{}, errors.New("connection reset")
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			adapter := &answeringAdapter{answer: func(sent int) (platform.PublishResult, error) {
				if sent == 1 {
					return platform.AcceptedPublishResult("live-post"), nil
				}
				return reply()
			}}
			srv := newPublisherLifecycleTestServer(t, adapter)
			require.NoError(t, srv.publishPublication(t))
			delivery := func() models.ProviderDelivery {
				var stored models.ProviderDelivery
				require.NoError(t, srv.db.NewSelect().Model(&stored).Where("rendition_id = ?", "rendition-1").Scan(t.Context()))
				return stored
			}
			post := delivery()
			require.Equal(t, providerwrite.DeliveryLive, post.State)
			require.Equal(t, "live-post", post.ExternalID)

			srv.queueReply(t)
			_ = srv.sendReply(t)
			require.Equal(t, 2, adapter.sent)
			require.Equal(t, post, delivery())
		})
	}
}
