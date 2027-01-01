package mediageneration

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

const (
	// maxInputBytes keeps OpenPost from streaming very large files out.
	maxInputBytes  = 512 << 20
	uploadReusable = 12 * time.Hour
)

func checkInputs(ctx context.Context, db bun.IDB, request MediaGenerationRequest) error {
	for _, ids := range request.Inputs {
		for _, id := range ids {
			if _, err := inputMedia(ctx, db, request.WorkspaceID, id); err != nil {
				return err
			}
		}
	}
	return nil
}

func inputMedia(ctx context.Context, db bun.IDB, workspaceID, id string) (models.MediaAttachment, error) {
	var media models.MediaAttachment
	err := db.NewSelect().Model(&media).Where("id = ? AND workspace_id = ?", id, workspaceID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return media, &InputError{"An input file is no longer in Media. Choose it again."}
	}
	if err != nil {
		return media, err
	}
	kind, _, _ := strings.Cut(media.MimeType, "/")
	switch {
	case !media.TrashedAt.IsZero(), !slices.Contains([]string{"library", "project_asset", "brand_asset"}, media.AssetKind):
		return media, &InputError{"An input file is no longer in Media. Choose it again."}
	case !slices.Contains([]string{"image", "video", "audio"}, kind):
		return media, &InputError{fmt.Sprintf("%s is not an image, video or audio file.", media.OriginalFilename)}
	case media.Size > maxInputBytes:
		return media, &InputError{fmt.Sprintf("%s is too large to use as an input.", media.OriginalFilename)}
	}
	return media, nil
}

// providerRequest replaces Media IDs with links the provider can read.
func (s *Service) providerRequest(ctx context.Context, at access, request MediaGenerationRequest) (ai.MediaRequest, error) {
	prepared := ai.MediaRequest{Model: request.Model, Mode: request.Mode, Prompt: request.Prompt, Options: request.Options}
	if len(request.Inputs) == 0 {
		return prepared, nil
	}
	mode, err := at.catalog.mode(ctx, request.Model, request.Mode)
	if err != nil {
		return prepared, err
	}
	prepared.Inputs = make(map[string]any, len(request.Inputs))
	for name, ids := range request.Inputs {
		links := make([]string, 0, len(ids))
		for _, id := range ids {
			link, err := s.inputLink(ctx, at, request.WorkspaceID, id)
			if err != nil {
				return prepared, err
			}
			links = append(links, link)
		}
		list := slices.ContainsFunc(mode.Inputs, func(input ai.GenerationInput) bool { return input.Name == name && input.List })
		if list || len(links) > 1 {
			prepared.Inputs[name] = links
		} else {
			prepared.Inputs[name] = links[0]
		}
	}
	return prepared, nil
}

func (s *Service) inputLink(ctx context.Context, at access, workspaceID, id string) (string, error) {
	media, err := inputMedia(ctx, s.db, workspaceID, id)
	if err != nil {
		return "", err
	}
	var sent upload
	err = s.db.NewSelect().Model(&sent).Where("workspace_id = ? AND media_id = ? AND provider = ? AND expires_at > ?", workspaceID, id, at.ID, time.Now().UTC()).Scan(ctx)
	if err == nil {
		return sent.URL, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	file, err := s.storage.Open(ctx, filepath.Base(media.FilePath))
	if err != nil {
		return "", ai.ErrMediaUnavailable
	}
	defer file.Close()
	link, err := at.UploadMedia(ctx, at.key, media.MimeType, media.Size, file)
	if err != nil {
		return "", err
	}
	sent = upload{WorkspaceID: workspaceID, MediaID: id, Provider: at.ID, URL: link, ExpiresAt: time.Now().UTC().Add(uploadReusable)}
	_, err = s.db.NewInsert().Model(&sent).On("CONFLICT (workspace_id, media_id, provider) DO UPDATE").
		Set("url = EXCLUDED.url").Set("expires_at = EXCLUDED.expires_at").Exec(ctx)
	return link, err
}
