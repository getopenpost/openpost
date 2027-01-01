package appbranding

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	_ "image/jpeg" // Accept JPEG uploads before normalizing them to PNG.
	"image/png"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
	_ "golang.org/x/image/webp" // Accept WebP uploads before normalizing them to PNG.
)

const MaxImageBytes = 1024 * 1024

func objectKey(organizationID, id string) string {
	return path.Join("app-branding", organizationID, id+".png")
}
func withURL(p Profile, workspaceID string) Profile {
	// Copy the image so callers never share one URL-bearing value.
	if p.Logo != nil {
		logo := *p.Logo
		logo.URL = "/api/v1/app-branding/" + url.PathEscape(workspaceID) + "/images/" + url.PathEscape(logo.ID)
		p.Logo = &logo
	}
	return p
}
func hasImage(p Profile, id string) bool {
	if _, err := uuid.Parse(id); err != nil {
		return false
	}
	return p.Logo != nil && p.Logo.ID == id
}
func removedKeys(organizationID string, old, next Profile) []string {
	if old.Logo != nil && !hasImage(next, old.Logo.ID) {
		return []string{objectKey(organizationID, old.Logo.ID)}
	}
	return nil
}
func (s *Service) prepare(ctx context.Context, organizationID string, input ProfileInput, old Profile, created *[]string) (Profile, error) {
	name, err := normalizedName(input.DisplayName)
	if err != nil {
		return Profile{}, err
	}
	result := Profile{DisplayName: name}
	if input.Logo != nil {
		if result.Logo, err = s.prepareLogo(ctx, organizationID, input.Logo, old, created); err != nil {
			return Profile{}, err
		}
	}
	return result, nil
}
func (s *Service) prepareLogo(ctx context.Context, organizationID string, input *ImageInput, old Profile, created *[]string) (*Image, error) {
	if input.ID != "" && input.ContentBase64 != "" {
		return nil, fmt.Errorf("%w: keep the current logo or upload a new one", ErrInvalid)
	}
	if input.ID != "" {
		if !hasImage(old, input.ID) {
			return nil, ErrDenied
		}
		return &Image{ID: input.ID}, nil
	}
	if s.storage == nil {
		return nil, fmt.Errorf("branding image storage unavailable")
	}
	if len(input.ContentBase64) > 1400000 {
		return nil, fmt.Errorf("%w: image exceeds 1 MiB", ErrInvalid)
	}
	data, err := inflight.ReadUpload(ctx, base64.NewDecoder(base64.StdEncoding, strings.NewReader(input.ContentBase64)), MaxImageBytes)
	if err != nil || len(data) == 0 || len(data) > MaxImageBytes {
		return nil, fmt.Errorf("%w: upload a PNG, JPEG or WebP up to 1 MiB", ErrInvalid)
	}
	if err = validateImage(data); err != nil {
		return nil, err
	}
	normalized, err := normalizeImage(data)
	if err != nil {
		return nil, err
	}
	id := uuid.NewString()
	key := objectKey(organizationID, id)
	// Include failed/partial saves in cleanup as well.
	*created = append(*created, key)
	if _, err = s.storage.Save(ctx, key, bytes.NewReader(normalized)); err != nil {
		return nil, err
	}
	return &Image{ID: id}, nil
}

func validateImage(data []byte) error {
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return fmt.Errorf("%w: image cannot be decoded", ErrInvalid)
	}
	switch format {
	case "png", "jpeg", "webp":
	default:
		return fmt.Errorf("%w: upload a PNG, JPEG or WebP", ErrInvalid)
	}
	if config.Width < 1 || config.Height < 1 || config.Width > 2048 || config.Height > 2048 || config.Width != config.Height {
		return fmt.Errorf("%w: use a square logo up to 2048 pixels per side", ErrInvalid)
	}
	return nil
}

func normalizeImage(data []byte) ([]byte, error) {
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("%w: image cannot be decoded", ErrInvalid)
	}
	var normalized bytes.Buffer
	if err = png.Encode(&normalized, decoded); err != nil {
		return nil, err
	}
	if normalized.Len() > MaxImageBytes {
		return nil, fmt.Errorf("%w: normalized image exceeds 1 MiB", ErrInvalid)
	}
	return normalized.Bytes(), nil
}

func (s *Service) cleanupUncommitted(ctx context.Context, keys []string) {
	if len(keys) == 0 {
		return
	}
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	failed := []string{}
	for _, key := range keys {
		if err := mediastore.DeleteForCleanup(cleanupCtx, s.storage, key); err != nil {
			failed = append(failed, key)
		}
	}
	if len(failed) > 0 {
		_, _ = jobregistry.EnqueueStorageDeletes(cleanupCtx, s.db, failed)
	}
}

func (s *Service) OpenImage(ctx context.Context, actor Actor, workspaceID, id string) ([]byte, error) {
	organizationID, err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelReview)
	if err != nil {
		return nil, err
	}
	row, profile, err := load(ctx, s.db, organizationID)
	if err != nil {
		return nil, err
	}
	if !hasImage(profile, id) {
		return nil, ErrDenied
	}
	if !row.Enabled {
		// A switched-off logo is visible only to the people who manage it.
		admin, err := organizationAdmin(ctx, s.db, actor, organizationID)
		if err != nil {
			return nil, err
		}
		if !admin {
			return nil, ErrDenied
		}
	}
	if s.storage == nil {
		return nil, fmt.Errorf("branding image storage unavailable")
	}
	reader, err := s.storage.Open(ctx, objectKey(organizationID, id))
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	data, err := bounded.Prefix(reader, MaxImageBytes+1)
	if err != nil {
		return nil, err
	}
	if len(data) > MaxImageBytes {
		return nil, fmt.Errorf("branding image exceeds stored limit")
	}
	return data, nil
}

// StoredObjectKeys supplies organization deletion with the exact committed blobs.
func StoredObjectKeys(ctx context.Context, db interface{ NewSelect() *bun.SelectQuery }, organizationID string) ([]string, error) {
	var rows []profileRow
	if err := db.NewSelect().Model(&rows).Where("organization_id = ?", organizationID).Scan(ctx); err != nil {
		return nil, err
	}
	keys := []string{}
	for _, row := range rows {
		var p Profile
		if err := json.Unmarshal([]byte(row.ProfileJSON), &p); err != nil {
			return nil, err
		}
		if p.Logo != nil && hasImage(p, p.Logo.ID) {
			keys = append(keys, objectKey(organizationID, p.Logo.ID))
		}
	}
	return keys, nil
}
