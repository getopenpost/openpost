package imageprepare

import (
	"crypto/sha256"
	"slices"
)

const ThumbnailSizeSM = 150
const ThumbnailSizeMD = 400

type Thumbnail struct {
	Size string
	MIME string
	Data []byte
}

// Prepared is produced only by the bounded worker. Its private receipt binds
// admitted pixels and thumbnails to the exact bytes saved by the upload owner.
type Prepared struct {
	Content    []byte
	MIME       string
	Width      int
	Height     int
	Thumbnails []Thumbnail
	receipt    [32]byte
}

func (p *Prepared) Matches(content []byte, mime string) bool {
	return p != nil && p.MIME == mime && p.receipt == sha256.Sum256(content) && fitDimensionsSafe(p.Width, p.Height)
}

func completePreparation(content []byte, mime string) (*Prepared, error) {
	cfg, format, err := DecodeHeader(content)
	if err != nil || !slices.Contains([]string{"png", "jpeg", "webp"}, format) {
		return nil, ErrCannotFit
	}
	if !fitDimensionsSafe(cfg.Width, cfg.Height) {
		return nil, ErrCannotFit
	}
	decoded, err := decodeWorkerImage(content, format, false, 0)
	if err != nil {
		return nil, ErrCannotFit
	}
	width, height := decoded.Bounds().Dx(), decoded.Bounds().Dy()
	if !fitDimensionsSafe(width, height) {
		return nil, ErrCannotFit
	}
	thumbs, err := encodeThumbnails(decoded, imageHasTransparency(decoded))
	if err != nil {
		return nil, err
	}
	return &Prepared{
		Content:    content,
		MIME:       mime,
		Width:      width,
		Height:     height,
		Thumbnails: thumbs,
	}, nil
}
