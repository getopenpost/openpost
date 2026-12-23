package publisher

import (
	"context"
	"log"
	"strings"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
)

// withPictureShape checks the pictures of a post Instagram refused, so the
// stored reason names the one to crop. Stories take any shape.
func (s *Service) withPictureShape(ctx context.Context, rendition *models.Rendition, failure Failure) Failure {
	if rendition.Platform != "instagram" || rendition.Profile == "story" || strings.HasSuffix(rendition.OutputProfile, "story") ||
		!failure.MayBePictureShape() {
		return failure
	}
	var pictures []deliveryfailure.Picture
	err := s.db.NewSelect().
		TableExpr("rendition_segment_media AS m").
		ColumnExpr("ma.width, ma.height").
		Join("JOIN rendition_segments AS rs ON rs.id = m.rendition_segment_id").
		Join("JOIN media_attachments AS ma ON ma.id = m.media_id").
		Where("rs.rendition_id = ? AND ma.mime_type LIKE 'image/%'", rendition.ID).
		Order("rs.position ASC", "m.display_order ASC").
		Scan(ctx, &pictures)
	if err != nil {
		log.Printf("[Publisher] Failed to read picture shapes of rendition %s: %v", rendition.ID, err)
		return failure
	}
	return failure.WithInstagramPictures(pictures)
}
