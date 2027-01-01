// Package appbranding owns application identity independently of theme documents
// and the Workspace's content-creation brand kit.
package appbranding

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

var (
	ErrDenied   = errors.New("app branding access denied")
	ErrInvalid  = errors.New("invalid app branding")
	ErrConflict = errors.New("app branding changed; reload before saving")
)

type Actor = workspaceaccess.ActorFacts

//nolint:revive // OpenAPI schemas share a global registry; the prefix prevents collisions.
type AppBrandingImage struct {
	ID  string `json:"id"`
	URL string `json:"url,omitempty"`
}

//nolint:revive // OpenAPI schemas share a global registry; the prefix prevents collisions.
type AppBrandingProfile struct {
	DisplayName string `json:"display_name" maxLength:"60"`
	Logo        *Image `json:"logo,omitempty"`
}

//nolint:revive // OpenAPI schemas share a global registry; the prefix prevents collisions.
type AppBrandingImageInput struct {
	ID            string `json:"id,omitempty" doc:"Keep the current logo"`
	ContentBase64 string `json:"content_base64,omitempty" maxLength:"1400000" doc:"Square PNG, JPEG or WebP, at most 1 MiB; normalized to PNG"`
}

//nolint:revive // OpenAPI schemas share a global registry; the prefix prevents collisions.
type AppBrandingProfileInput struct {
	DisplayName string      `json:"display_name" minLength:"1" maxLength:"60"`
	Logo        *ImageInput `json:"logo,omitempty" doc:"Omit to remove the logo"`
}

//nolint:revive // OpenAPI schemas share a global registry; the prefix prevents collisions.
type AppBrandingSettings struct {
	WorkspaceID    string  `json:"workspace_id"`
	OrganizationID string  `json:"organization_id"`
	Enabled        bool    `json:"enabled" doc:"Whether the organization's name and logo replace OpenPost in the app"`
	Organization   Profile `json:"organization" doc:"The organization's branding; its name defaults to the organization name"`
	Revision       int     `json:"revision"`
	Effective      Profile `json:"effective" doc:"What the app shows in this workspace"`
	CanManage      bool    `json:"can_manage" doc:"Whether the caller can change the organization's branding"`
}

//nolint:revive // OpenAPI schemas share a global registry; the prefix prevents collisions.
type AppBrandingUpdate struct {
	ExpectedRevision int          `json:"expected_revision" minimum:"0"`
	Enabled          bool         `json:"enabled" doc:"Show the organization's name and logo instead of OpenPost"`
	Profile          ProfileInput `json:"profile"`
}

type profileRow struct {
	bun.BaseModel  `bun:"table:app_branding_profiles"`
	ScopeID        string    `bun:"scope_id,pk"`
	OrganizationID string    `bun:"organization_id"`
	Revision       int       `bun:"revision"`
	ProfileJSON    string    `bun:"profile_json,default:'{}'"`
	Enabled        bool      `bun:"enabled"`
	UpdatedBy      string    `bun:"updated_by"`
	UpdatedAt      time.Time `bun:"updated_at"`
}

type Service struct {
	db      *bun.DB
	storage mediastore.BlobStorage
}

func New(db *bun.DB, storage mediastore.BlobStorage) *Service {
	return &Service{db: db, storage: storage}
}
func Default() Profile { return Profile{DisplayName: "OpenPost"} }

// load reads the organization's branding. Without a saved name it uses the
// organization name, so turning branding on never shows a blank.
func load(ctx context.Context, db bun.IDB, organizationID string) (profileRow, Profile, error) {
	row := profileRow{ScopeID: "organization:" + organizationID, OrganizationID: organizationID}
	var profile Profile
	err := db.NewSelect().Model(&row).Where("organization_id = ?", organizationID).Scan(ctx)
	switch {
	case errors.Is(err, sql.ErrNoRows):
	case err != nil:
		return row, Profile{}, err
	default:
		if err = json.Unmarshal([]byte(row.ProfileJSON), &profile); err != nil {
			return row, Profile{}, err
		}
	}
	if profile.DisplayName == "" {
		var organization models.Organization
		if err = db.NewSelect().Model(&organization).Column("name").Where("id = ?", organizationID).Scan(ctx); err != nil {
			return row, Profile{}, err
		}
		profile.DisplayName = defaultName(organization.Name)
	}
	return row, profile, nil
}
func defaultName(name string) string {
	name, err := normalizedName(name)
	if err != nil {
		return Default().DisplayName
	}
	return name
}
func authorize(ctx context.Context, db bun.IDB, actor Actor, workspaceID string, level workspaceaccess.Level) (string, error) {
	decision, err := workspaceaccess.NewAuthorizer(db).Authorize(ctx, workspaceID, actor, level)
	if err != nil {
		return "", err
	}
	if !decision.Allowed {
		return "", ErrDenied
	}
	return decision.OrganizationID, nil
}
func organizationAdmin(ctx context.Context, db bun.IDB, actor Actor, organizationID string) (bool, error) {
	if actor.UserID == "" || actor.CredentialWorkspaceID != "" || actor.ClientID != "" {
		return false, nil
	}
	var member models.OrganizationMember
	err := db.NewSelect().Model(&member).Where("organization_id = ? AND user_id = ?", organizationID, actor.UserID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if member.Role != models.OrganizationRoleOwner && member.Role != models.OrganizationRoleAdmin {
		return false, nil
	}
	decision, err := identity.EvaluateOrganizationAccess(ctx, db, organizationID, actor.UserID, actor.SessionID, actor.TokenID)
	return decision.Allowed, err
}

func (s *Service) Settings(ctx context.Context, actor Actor, workspaceID string) (Settings, error) {
	// A review-only approver still works inside the workspace, so it keeps its look.
	organizationID, err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelReview)
	if err != nil {
		return Settings{}, err
	}
	row, profile, err := load(ctx, s.db, organizationID)
	if err != nil {
		return Settings{}, err
	}
	admin, err := organizationAdmin(ctx, s.db, actor, organizationID)
	if err != nil {
		return Settings{}, err
	}
	result := Settings{WorkspaceID: workspaceID, OrganizationID: organizationID, Enabled: row.Enabled, Organization: profile, Revision: row.Revision, Effective: Default(), CanManage: admin}
	if row.Enabled || admin {
		result.Organization = withURL(profile, workspaceID)
	} else {
		// A switched-off logo stays private to the people who manage it.
		result.Organization.Logo = nil
	}
	if row.Enabled {
		result.Effective = result.Organization
	}
	return result, nil
}

func (s *Service) Save(ctx context.Context, actor Actor, workspaceID string, input Update) (Settings, error) {
	organizationID, err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead)
	if err != nil {
		return Settings{}, err
	}
	if input.Profile.Logo != nil && input.Profile.Logo.ContentBase64 != "" {
		var release func()
		ctx, release, err = inflight.WithUploadBuffer(ctx, actor.UserID, 2*MaxImageBytes)
		if err != nil {
			return Settings{}, err
		}
		defer release()
	}
	created := []string{}
	err = organizationguard.WithOrganization(ctx, s.db, organizationID, func(txCtx context.Context, db bun.IDB) error {
		if _, err := authorize(txCtx, db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
			return err
		}
		admin, err := organizationAdmin(txCtx, db, actor, organizationID)
		if err != nil {
			return err
		}
		if !admin {
			return ErrDenied
		}
		row, old, err := load(txCtx, db, organizationID)
		if err != nil {
			return err
		}
		if row.Revision != input.ExpectedRevision {
			return ErrConflict
		}
		next, err := s.prepare(txCtx, organizationID, imageprepare.CallerFor(actor.UserID, workspaceID), input.Profile, old, &created)
		if err != nil {
			return err
		}
		if err := persist(txCtx, db, actor.UserID, row, next, input.Enabled); err != nil {
			return err
		}
		if removed := removedKeys(organizationID, old, next); len(removed) > 0 {
			_, err = jobregistry.EnqueueStorageDeletes(txCtx, db, removed)
		}
		return err
	})
	if err != nil {
		s.cleanupUncommitted(ctx, created)
		return Settings{}, err
	}
	return s.Settings(ctx, actor, workspaceID)
}

func persist(ctx context.Context, db bun.IDB, actorID string, row profileRow, next Profile, enabled bool) error {
	raw, err := json.Marshal(next)
	if err != nil {
		return err
	}
	row.ProfileJSON = string(raw)
	row.Enabled = enabled
	row.Revision++
	row.UpdatedBy = actorID
	row.UpdatedAt = time.Now().UTC()
	_, err = db.NewInsert().Model(&row).On("CONFLICT (scope_id) DO UPDATE").Set("profile_json = EXCLUDED.profile_json").Set("enabled = EXCLUDED.enabled").Set("revision = EXCLUDED.revision").Set("updated_by = EXCLUDED.updated_by").Set("updated_at = EXCLUDED.updated_at").Exec(ctx)
	return err
}

func normalizedName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 60 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return "", fmt.Errorf("%w: use a display name of 1 to 60 characters without control characters", ErrInvalid)
	}
	return name, nil
}

// Short internal names keep the service concise; named API schemas are globally unique.
type Profile = AppBrandingProfile
type Image = AppBrandingImage
type ProfileInput = AppBrandingProfileInput
type ImageInput = AppBrandingImageInput
type Settings = AppBrandingSettings
type Update = AppBrandingUpdate
