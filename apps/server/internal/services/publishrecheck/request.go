package publishrecheck

import (
	"context"
	"fmt"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/outgoing"
	"github.com/openpost/backend/internal/settingx"
)

// sentRequest rebuilds the parts of the request that identify the post: its
// caption, format and media types. A caption edited since then only makes the
// lookup find nothing.
func (s *Service) sentRequest(ctx context.Context, attempt *models.ProviderWriteAttempt, account *models.SocialAccount) (*platform.PublishRequest, error) {
	var publication models.Publication
	if err := s.db.NewSelect().Model(&publication).Where("id = ?", attempt.PublicationID).Scan(ctx); err != nil {
		return nil, err
	}
	var rendition models.Rendition
	if err := s.db.NewSelect().Model(&rendition).Where("id = ?", attempt.RenditionID).Scan(ctx); err != nil {
		return nil, err
	}
	settings, err := settingx.DecodePersisted[any](rendition.SettingsJSON, "rendition settings")
	if err != nil {
		return nil, err
	}
	delete(settings, posttext.NativeSettingsKey)
	var rows []models.RenditionSegment
	if err := s.db.NewSelect().Model(&rows).Where("rendition_id = ?", rendition.ID).Scan(ctx); err != nil {
		return nil, err
	}

	// Posts from before output segments keep their media on the rendition.
	files := s.db.NewSelect().Join("JOIN media_attachments AS file ON file.id = used.media_id").
		ColumnExpr("file.id, file.mime_type").Order("used.display_order ASC")
	if len(rows) == 0 {
		files = files.TableExpr("rendition_media AS used").Where("used.rendition_id = ?", rendition.ID)
	} else {
		files = files.TableExpr("rendition_segment_media AS used").Where("used.rendition_segment_id = ?", rows[0].ID)
	}
	var media []struct {
		ID       string `bun:"id"`
		MimeType string `bun:"mime_type"`
	}
	if err := files.Scan(ctx, &media); err != nil {
		return nil, fmt.Errorf("load media of an Instagram post: %w", err)
	}

	version := outgoing.Version{PostName: publication.Title, Rendition: &rendition, Account: account, Settings: settings, Posts: len(rows)}
	post := version.Stored(models.RenditionSegment{Body: rendition.Body}, nil)
	if len(rows) == 1 {
		if post, err = s.sentPost(ctx, version, rows[0], len(media)); err != nil {
			return nil, err
		}
	}
	request := &platform.PublishRequest{
		Content: post.Body, RenditionID: rendition.ID, Profile: rendition.Profile, OutputProfile: rendition.OutputProfile,
		Title: post.Title, Description: post.Description, Settings: post.Settings,
	}
	for _, file := range media {
		request.PlatformMediaIDs = append(request.PlatformMediaIDs, file.ID)
		request.Media = append(request.Media, platform.MediaItem{ID: file.ID, MimeType: file.MimeType})
	}
	return request, nil
}

func (s *Service) sentPost(ctx context.Context, version outgoing.Version, row models.RenditionSegment, attached int) (outgoing.Post, error) {
	var canonical []models.PublicationSegment
	if err := s.db.NewSelect().Model(&canonical).Where("publication_id = ?", version.Rendition.PublicationID).
		Order("position ASC").Scan(ctx); err != nil {
		return outgoing.Post{}, err
	}
	source, err := outgoing.NewSource(canonical)
	if err != nil {
		return outgoing.Post{}, err
	}
	settings, err := settingx.DecodePersisted[any](row.SettingsJSON, "rendition segment settings")
	if err != nil {
		return outgoing.Post{}, err
	}
	return source.Post(version, row, settings, attached)
}
