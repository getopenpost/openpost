package imagegeneration

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"slices"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
)

const (
	maxInputBytes  = 32 << 20
	maxInputPixels = 16_000_000
	maxMaskBase64  = 5592408
	// A lossless PNG can be larger than its compressed source.
	maxPNGBytes = 50 << 20
)

func validate(ctx context.Context, caller imageprepare.Caller, r ImageGenerationRequest) error {
	if err := validateRequestContext(r); err != nil {
		return err
	}
	if err := validateImageOptions(r); err != nil {
		return err
	}
	if r.Operation == "generate" {
		if r.SourceMediaID != "" || r.MaskPNG != "" || r.TargetLayerID != "" {
			return ErrInvalid
		}
		return nil
	}
	if r.SourceMediaID == "" || len(r.SourceMediaID) > 200 || len(r.TargetFingerprint) != 64 || r.Size != "auto" {
		return ErrInvalid
	}
	if r.Operation == "edit" {
		if r.TargetLayerID == "" || len(r.TargetLayerID) > 200 || r.MaskPNG != "" {
			return ErrInvalid
		}
		return nil
	}
	_, err := decodeMask(ctx, caller, r.MaskPNG)
	return err
}

func validateRequestContext(r ImageGenerationRequest) error {
	if len(r.WorkspaceID) == 0 || len(r.WorkspaceID) > 200 || len(r.ProjectID) == 0 || len(r.ProjectID) > 200 || len(r.PageID) == 0 || len(r.PageID) > 200 || len(r.Prompt) == 0 || len(r.Prompt) > 8000 {
		return ErrInvalid
	}
	return nil
}

func validateImageOptions(r ImageGenerationRequest) error {
	if !slices.Contains([]string{"generate", "edit", "fill"}, r.Operation) || ai.ImageEndpoint(r.Model, r.Operation != "generate") == "" {
		return ErrInvalid
	}
	if !slices.Contains([]string{"auto", "low", "medium", "high", "xhigh", "max"}, r.Quality) || !slices.Contains([]string{"auto", "opaque", "transparent"}, r.Background) || !slices.Contains([]string{"auto", "square_hd", "portrait_4_3", "portrait_16_9", "landscape_4_3", "landscape_16_9"}, r.Size) {
		return ErrInvalid
	}
	return nil
}

func decodeMaskBytes(encoded string) ([]byte, error) {
	if len(encoded) == 0 || len(encoded) > maxMaskBase64 {
		return nil, ErrInvalid
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || !bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")) {
		return nil, ErrInvalid
	}
	return data, nil
}

type decodedMask struct {
	data          []byte
	width, height int
}

func decodeMask(ctx context.Context, caller imageprepare.Caller, encoded string) (decodedMask, error) {
	data, err := decodeMaskBytes(encoded)
	if err != nil {
		return decodedMask{}, err
	}
	width, height, err := imageprepare.ValidateAlphaMask(ctx, caller, data, maxInputPixels)
	if err != nil {
		if imageprepare.IsTemporary(err) {
			return decodedMask{}, err
		}
		return decodedMask{}, ErrInvalid
	}
	return decodedMask{data: data, width: width, height: height}, nil
}

func normalizeSourcePNG(ctx context.Context, caller imageprepare.Caller, data []byte) (imageprepare.NormalizedPNG, error) {
	if len(data) == 0 || len(data) > maxInputBytes {
		return imageprepare.NormalizedPNG{}, ErrInvalid
	}
	result, err := imageprepare.ToPNG(ctx, caller, data, imageprepare.PNGOptions{
		AllowedFormats: []string{"png", "jpeg", "webp"},
		MaxPixels:      maxInputPixels,
	})
	if err != nil {
		if imageprepare.IsTemporary(err) {
			return imageprepare.NormalizedPNG{}, err
		}
		return imageprepare.NormalizedPNG{}, ErrInvalid
	}
	return result, nil
}

func (s *Service) providerInput(ctx context.Context, userID string, request ImageGenerationRequest) (ai.ImageRequest, error) {
	caller := imageprepare.CallerFor(userID, request.WorkspaceID)
	input := ai.ImageRequest{Endpoint: ai.ImageEndpoint(request.Model, request.Operation != "generate"), Prompt: request.Prompt, Quality: request.Quality, Size: request.Size, Background: request.Background}
	if request.Operation == "generate" {
		return input, nil
	}
	if err := s.checkSource(ctx, s.db, request); err != nil {
		return input, err
	}
	var media models.MediaAttachment
	if err := s.db.NewSelect().Model(&media).Where("id = ? AND workspace_id = ?", request.SourceMediaID, request.WorkspaceID).Scan(ctx); err != nil {
		return input, err
	}
	size := min(media.Size, int64(maxInputBytes))
	ctx, release, err := inflight.WithUploadBuffer(ctx, userID, size+maxPNGBytes+int64(len(request.MaskPNG)))
	if err != nil {
		return input, err
	}
	defer release()
	reader, err := mediastore.OpenMedia(ctx, s.storage, media)
	if err != nil {
		return input, err
	}
	defer reader.Close()
	data, err := inflight.ReadUpload(ctx, reader, size)
	if err != nil {
		return input, err
	}
	source, err := normalizeSourcePNG(ctx, caller, data)
	if err != nil {
		return input, err
	}
	input.Source = source.PNG
	if request.Operation == "fill" {
		mask, err := decodeMask(ctx, caller, request.MaskPNG)
		if err != nil {
			return input, err
		}
		if mask.width != source.Width || mask.height != source.Height {
			return input, ErrInvalid
		}
		input.Mask = mask.data
	}
	return input, nil
}

// The provider mask guides inference. Clipping the output separately is what
// guarantees that a fill never changes pixels outside the author's selection.
func outputPNG(ctx context.Context, caller imageprepare.Caller, data []byte, request ImageGenerationRequest) ([]byte, error) {
	if len(data) == 0 || len(data) > maxInputBytes {
		return nil, ErrInvalid
	}
	if request.Operation != "fill" {
		normalized, err := normalizeSourcePNG(ctx, caller, data)
		if err != nil {
			return nil, err
		}
		return normalized.PNG, nil
	}
	maskBytes, err := decodeMaskBytes(request.MaskPNG)
	if err != nil {
		return nil, err
	}
	clipped, err := imageprepare.ApplyAlphaMask(ctx, caller, data, maskBytes, maxInputPixels)
	if err != nil {
		if imageprepare.IsTemporary(err) {
			return nil, err
		}
		return nil, ErrInvalid
	}
	return clipped, nil
}

func recipeJSON(request ImageGenerationRequest, receipt string) string {
	// Keep recipe provenance without embedding an entire mask in the Media UI.
	request.MaskPNG = ""
	encoded, _ := json.Marshal(struct {
		ImageGenerationRequest ImageGenerationRequest `json:"request"`
		ProviderRequestID      string                 `json:"provider_request_id"`
	}{request, receipt})
	return string(encoded)
}
