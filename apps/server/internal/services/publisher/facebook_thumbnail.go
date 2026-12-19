package publisher

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/uptrace/bun"
)

type videoThumbnailSetter interface {
	SetVideoThumbnail(ctx context.Context, token, videoID, mime string, source io.Reader) error
}

type facebookThumbnailJob struct {
	WorkspaceID   string `json:"workspace_id"`
	PublicationID string `json:"publication_id"`
	RenditionID   string `json:"rendition_id"`
	VideoID       string `json:"video_id"`
	BatchID       string `json:"authorization_batch_id"`
	Action        string `json:"action"`
	Intent        string `json:"readiness_intent"`
}

// Queue only the confirmed video ID. The worker resolves the cover from the
// authorized rendition, never from an arbitrary media ID in the job payload.
func enqueueFacebookThumbnail(ctx context.Context, tx bun.IDB, plan *deliveryPlan, videoID string) error {
	r := plan.rendition
	if r.Platform != "facebook" || videoID == "" || settingStringPublisher(plan.baseSettings, "thumbnail_media_id") == "" {
		return nil
	}
	if r.Profile != models.ContentProfileShortVideo && r.Profile != models.ContentProfileLongVideo {
		return nil
	}
	if _, ok := plan.provider.(videoThumbnailSetter); !ok || plan.authorization == nil {
		return nil
	}
	payload, err := json.Marshal(facebookThumbnailJob{
		WorkspaceID: plan.publication.WorkspaceID, PublicationID: plan.publication.ID, RenditionID: r.ID, VideoID: videoID,
		BatchID: plan.authorization.BatchID, Action: plan.authorization.Action, Intent: plan.authorization.ExecutionIntent,
	})
	if err != nil {
		return err
	}
	_, _, err = jobregistry.Enqueue(ctx, tx, jobregistry.Spec{
		Type: jobregistry.TypeFacebookThumbnail, Payload: string(payload),
		Identity: jobregistry.Identity{ScopeID: r.ID, DedupeKey: videoID}, Coalesce: true,
	})
	return err
}

func (s *Service) HandleFacebookThumbnailJob(ctx context.Context, payload string) error {
	var job facebookThumbnailJob
	if err := json.Unmarshal([]byte(payload), &job); err != nil {
		return err
	}
	target, err := s.facebookThumbnailTarget(ctx, job)
	if err != nil || target == nil {
		return err
	}
	setter, ok := target.provider.(videoThumbnailSetter)
	if !ok {
		return errors.New("video covers unavailable on this Facebook account")
	}
	coverID := settingStringPublisher(target.baseSettings, "thumbnail_media_id")
	if coverID == "" {
		return nil
	}
	return s.withFreshToken(ctx, target, func(token string, _ bool) error {
		media, reader, err := s.openSettingMedia(ctx, target.publication.WorkspaceID, "thumbnail", coverID, true)
		if err != nil {
			return err
		}
		defer reader.Close()
		if err := publicationauth.RequireReview(ctx, s.db, target.publication.ID); err != nil {
			return err
		}
		if err := providerwrite.RequireCurrentJobExecution(ctx, s.db, ""); err != nil {
			return err
		}
		return setter.SetVideoThumbnail(ctx, token, job.VideoID, media.MimeType, reader)
	})
}

func (job facebookThumbnailJob) video(db bun.IDB, r *models.Rendition) *bun.SelectQuery {
	return db.NewSelect().Model(r).
		Where("id = ? AND publication_id = ?", job.RenditionID, job.PublicationID).
		Where("platform = ? AND status = ? AND external_id = ?", "facebook", models.RenditionStatusPublished, job.VideoID)
}

func (s *Service) facebookThumbnailTarget(ctx context.Context, job facebookThumbnailJob) (*deliveryTarget, error) {
	var post models.Publication
	if err := s.db.NewSelect().Model(&post).Where("id = ? AND workspace_id = ?", job.PublicationID, job.WorkspaceID).Scan(ctx); errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	var r models.Rendition
	if err := job.video(s.db, &r).Scan(ctx); errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	receipts, err := publicationauth.ValidateBatch(ctx, s.db, publicationauth.ValidateInput{
		BatchID: job.BatchID, PublicationID: post.ID, RenditionID: r.ID, Action: job.Action, ExecutionIntent: job.Intent,
	})
	if err != nil {
		return nil, err
	}
	intent, err := strictPublisherReadinessIntent(job.Intent)
	if err != nil {
		return nil, err
	}
	if err = s.revalidateCertificationActor(ctx, receipts, intent); err != nil {
		return nil, err
	}
	return s.resolveDeliveryTarget(ctx, &post, &r, &receipts[0], intent)
}

// Record the warning in the same lease-fenced transaction as the final job
// failure. The parent delivery remains published.
func (s *Service) MarkFacebookThumbnailFailure(ctx context.Context, tx bun.IDB, payload string) error {
	var job facebookThumbnailJob
	if json.Unmarshal([]byte(payload), &job) != nil {
		return nil
	}
	exists, err := job.video(tx, nil).Exists(ctx)
	if err != nil || !exists {
		return err
	}
	_, err = lifecycle.NewService(tx).Record(ctx, lifecycle.EventInput{
		WorkspaceID: job.WorkspaceID, PublicationID: job.PublicationID, RenditionID: job.RenditionID,
		Type: lifecycle.EventVideoCoverFailed, Status: lifecycle.StatusFailed, Message: "Facebook video cover upload failed",
		Metadata: map[string]any{"platform": "facebook"},
	})
	return err
}
