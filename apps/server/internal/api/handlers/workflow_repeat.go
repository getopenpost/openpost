package handlers

import (
	"context"
	"database/sql"
	"errors"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

var errWorkflowSourceChanged = errors.New("the original post changed. Open the post and choose Repeat this post again")

// Omitting Source preserves the receipt hash of existing create_draft runs.
type workflowDraftInput struct {
	CreatePublicationBody
	Source *workflowPostSource `json:"source,omitempty"`
}

type workflowPostSource struct {
	ID       string
	Revision int
}

// Read the revision, segments and destinations from one snapshot. A later
// edit must never silently become the template for an active workflow.
func (commands publicationApplication) copyWorkflowPost(ctx context.Context, source workflowPostSource, draft *CreatePublicationBody) error {
	return commands.handler.db.RunInTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true}, func(ctx context.Context, tx bun.Tx) error {
		var row models.Publication
		err := tx.NewSelect().Model(&row).Where("workspace_id = ? AND id = ?", draft.WorkspaceID, source.ID).Scan(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			return errors.New("the original post is no longer available in this workspace")
		}
		if err != nil {
			return err
		}
		if row.Revision != source.Revision {
			return errWorkflowSourceChanged
		}
		posts, err := commands.handler.loadPublicationResponsesWithDB(ctx, tx, []models.Publication{row})
		if err != nil {
			return err
		}
		copyWorkflowContent(draft, posts[0])
		return nil
	})
}

// Only authored content travels to the new draft. In particular, keep the
// reviewed destinations instead of applying today's Social Set or schedule.
func copyWorkflowContent(draft *CreatePublicationBody, post PublicationResponse) {
	draft.Title, draft.CreationPreset, draft.ContentProfile = post.Title, post.CreationPreset, post.ContentProfile
	draft.SourceText, draft.SourceURL = post.SourceText, post.SourceURL
	draft.Goal, draft.Audience = post.Goal, post.Audience
	draft.RepostOverride = &post.RepostOverride
	draft.Media = workflowMedia(post.Media)
	for _, s := range post.Segments {
		draft.Segments = append(draft.Segments, PublicationSegmentInput{
			ID: s.ID, Body: s.Body, Title: s.Title, Description: s.Description, URL: s.URL,
			Settings: s.Settings, Media: workflowMedia(s.Media),
		})
	}
	for _, r := range post.Renditions {
		variant := RenditionInput{
			SocialAccountID: r.SocialAccountID, TargetKey: r.TargetKey, Profile: r.Profile,
			OutputProfile: r.OutputProfile, FormatLocked: &r.FormatLocked,
			Body: r.Body, Title: r.Title, Description: r.Description, Settings: r.Settings, Media: workflowMedia(r.Media),
		}
		for _, s := range r.Segments {
			variant.Segments = append(variant.Segments, RenditionSegmentInput{
				PublicationSegmentID: s.PublicationSegmentID, SourceOverrides: s.SourceOverrides,
				BodyOverride: s.BodyOverride, TitleOverride: s.TitleOverride, DescriptionOverride: s.DescriptionOverride, URLOverride: s.URLOverride,
				MediaInherited: &s.MediaInherited, Media: workflowMedia(s.Media), Settings: s.Settings,
			})
		}
		draft.Renditions = append(draft.Renditions, variant)
	}
}

func workflowMedia(media []MediaSummary) []PublicationMediaInput {
	items := make([]PublicationMediaInput, 0, len(media))
	for _, item := range media {
		items = append(items, PublicationMediaInput{MediaID: item.ID, Role: item.Role, AltText: item.AltText, ThumbnailTimestampMS: item.ThumbnailTimestampMS, Settings: item.Settings})
	}
	return items
}
