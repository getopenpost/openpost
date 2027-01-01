package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

type ImageEditorTemplateResponse struct {
	ID             string                     `json:"id"`
	WorkspaceID    string                     `json:"workspace_id,omitempty"`
	Name           string                     `json:"name"`
	Category       string                     `json:"category"`
	PresetKey      string                     `json:"preset_key"`
	BuiltIn        bool                       `json:"built_in"`
	PreviewMediaID string                     `json:"preview_media_id,omitempty"`
	Document       ImageEditorDocumentPayload `json:"document"`
	CreatedAt      string                     `json:"created_at,omitempty"`
	UpdatedAt      string                     `json:"updated_at,omitempty"`
}

type ListImageEditorTemplatesInput struct {
	Cursor      string `query:"cursor" maxLength:"1024"`
	WorkspaceID string `query:"workspace_id" required:"true"`
}

type ListImageEditorTemplatesOutput struct {
	NextCursor string `header:"X-Next-Cursor" doc:"Pass as cursor to read the next 50 workspace templates"`
	Body       struct {
		Templates []ImageEditorTemplateResponse `json:"templates"`
		CanEdit   bool                          `json:"can_edit"`
	}
}

type ListPublicImageEditorTemplatesOutput struct {
	Body struct {
		Templates []ImageEditorTemplateResponse `json:"templates"`
	}
}

type CreateImageEditorTemplateInput struct {
	Body struct {
		WorkspaceID    string                     `json:"workspace_id"`
		Name           string                     `json:"name" minLength:"1" maxLength:"120"`
		Category       string                     `json:"category" maxLength:"80"`
		PreviewMediaID string                     `json:"preview_media_id,omitempty"`
		Document       ImageEditorDocumentPayload `json:"document"`
	}
}

type CreateImageEditorTemplateOutput struct {
	Body ImageEditorTemplateResponse
}

type UpdateImageEditorTemplateInput struct {
	PathID string `path:"id"`
	Body   struct {
		Name           string                     `json:"name" minLength:"1" maxLength:"120"`
		Category       string                     `json:"category" maxLength:"80"`
		PreviewMediaID string                     `json:"preview_media_id,omitempty"`
		Document       ImageEditorDocumentPayload `json:"document"`
	}
}

type UpdateImageEditorTemplateOutput struct {
	Body ImageEditorTemplateResponse
}

type DeleteImageEditorTemplateInput struct {
	PathID string `path:"id"`
}

type DeleteImageEditorTemplateOutput struct {
	Body struct {
		Deleted bool `json:"deleted"`
	}
}

type InstantiateImageEditorTemplateInput struct {
	PathID string `path:"id"`
	Body   struct {
		WorkspaceID string `json:"workspace_id"`
		Title       string `json:"title" maxLength:"160"`
	}
}

type InstantiateImageEditorTemplateOutput struct {
	Body ImageEditorDocumentResponse
}

type ImageEditorBrandColor struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Value string `json:"value"`
}

type ImageEditorBrandTextStyle struct {
	ID            string  `json:"id"`
	Name          string  `json:"name"`
	FontFamily    string  `json:"font_family"`
	FontAssetID   string  `json:"font_asset_id,omitempty"`
	FontWeight    int     `json:"font_weight"`
	FontStyle     string  `json:"font_style"`
	FontSize      float64 `json:"font_size"`
	Color         string  `json:"color"`
	LineHeight    float64 `json:"line_height"`
	LetterSpacing float64 `json:"letter_spacing"`
}

// ImageEditorBrandLogo is a workspace image kept in the brand kit for placing on designs.
type ImageEditorBrandLogo struct {
	ID      string `json:"id"`
	MediaID string `json:"media_id"`
	Name    string `json:"name" maxLength:"120"`
}

type ImageEditorBrandFont struct {
	ID                    string `json:"id,omitempty"`
	MediaID               string `json:"media_id"`
	Family                string `json:"family"`
	CSSFamily             string `json:"css_family,omitempty"`
	Weight                int    `json:"weight" minimum:"100" maximum:"900"`
	Style                 string `json:"style" enum:"normal,italic"`
	LicenseAcknowledged   bool   `json:"license_acknowledged,omitempty"`
	LicenseAcknowledgedBy string `json:"license_acknowledged_by,omitempty"`
	LicenseAcknowledgedAt string `json:"license_acknowledged_at,omitempty"`
}

type ImageEditorBrandKitResponse struct {
	EffectPresets []ImageEditorEffectPresetResponse `json:"effect_presets"`
	ID            string                            `json:"id,omitempty"`
	WorkspaceID   string                            `json:"workspace_id"`
	Name          string                            `json:"name"`
	Revision      int                               `json:"revision"`
	Exists        bool                              `json:"exists"`
	CanEdit       bool                              `json:"can_edit"`
	Colors        []ImageEditorBrandColor           `json:"colors"`
	TextStyles    []ImageEditorBrandTextStyle       `json:"text_styles"`
	Backgrounds   []string                          `json:"backgrounds"`
	Fonts         []ImageEditorBrandFont            `json:"fonts"`
	Logos         []ImageEditorBrandLogo            `json:"logos"`
	UpdatedAt     string                            `json:"updated_at,omitempty"`
}

type GetImageEditorBrandKitInput struct {
	WorkspaceID string `query:"workspace_id" required:"true"`
}

type GetImageEditorBrandKitOutput struct {
	Body ImageEditorBrandKitResponse
}

type UpdateImageEditorBrandKitInput struct {
	Body struct {
		WorkspaceID string                      `json:"workspace_id"`
		Name        string                      `json:"name" maxLength:"120"`
		Colors      []ImageEditorBrandColor     `json:"colors"`
		TextStyles  []ImageEditorBrandTextStyle `json:"text_styles"`
		Backgrounds []string                    `json:"backgrounds"`
		Fonts       []ImageEditorBrandFont      `json:"fonts"`
		Logos       []ImageEditorBrandLogo      `json:"logos,omitempty" maxItems:"12"`
	}
}

type UpdateImageEditorBrandKitOutput struct {
	Body ImageEditorBrandKitResponse
}

type MediaTagResponse struct {
	ID          string `json:"id"`
	WorkspaceID string `json:"workspace_id"`
	Name        string `json:"name"`
	ItemCount   int    `json:"item_count"`
	CreatedAt   string `json:"created_at"`
}

type ListMediaTagsInput struct {
	WorkspaceID string `query:"workspace_id" required:"true"`
}

type ListMediaTagsOutput struct {
	Body struct {
		Tags    []MediaTagResponse `json:"tags"`
		CanEdit bool               `json:"can_edit"`
	}
}

type CreateMediaTagInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id"`
		Name        string `json:"name" minLength:"1" maxLength:"64"`
	}
}

type CreateMediaTagOutput struct {
	Body MediaTagResponse
}

type UpdateMediaTagInput struct {
	PathID string `path:"id"`
	Body   struct {
		Name string `json:"name" minLength:"1" maxLength:"64"`
	}
}

type UpdateMediaTagOutput struct {
	Body MediaTagResponse
}

type DeleteMediaTagInput struct {
	PathID string `path:"id"`
}

type DeleteMediaTagOutput struct {
	Body struct {
		Deleted bool `json:"deleted"`
	}
}

type ReplaceMediaTagItemsInput struct {
	PathID string `path:"id"`
	Body   struct {
		MediaIDs []string `json:"media_ids" maxItems:"500"`
		Mode     string   `json:"mode,omitempty" enum:"replace,add,remove" default:"replace"`
	}
}

type ReplaceMediaTagItemsOutput struct {
	Body struct {
		Count int `json:"count"`
	}
}

func (h *ImageEditorHandler) registerTemplates(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-public-image-editor-templates",
		Method:      http.MethodGet,
		Path:        "/image-editor/public-templates",
		Summary:     "List built-in OpenPost Image Editor templates available without a workspace",
		Tags:        []string{tagImageEditor},
	}, h.listPublicTemplates)

	huma.Register(api, huma.Operation{
		OperationID: "list-image-editor-templates",
		Method:      http.MethodGet,
		Path:        "/image-editor/templates",
		Summary:     "List built-in and workspace OpenPost Image Editor templates",
		Tags:        []string{tagImageEditor},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403},
	}, h.listTemplates)

	huma.Register(api, huma.Operation{
		OperationID:   "create-image-editor-template",
		Method:        http.MethodPost,
		Path:          "/image-editor/templates",
		Summary:       "Save an OpenPost Image Editor design as a workspace template",
		Tags:          []string{tagImageEditor},
		DefaultStatus: http.StatusCreated,
		Middlewares:   huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:        []int{400, 403},
	}, h.createTemplate)

	huma.Register(api, huma.Operation{
		OperationID: "update-image-editor-template",
		Method:      http.MethodPatch,
		Path:        "/image-editor/templates/{id}",
		Summary:     "Replace a workspace OpenPost Image Editor template snapshot",
		Tags:        []string{tagImageEditor},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404},
	}, h.updateTemplate)

	huma.Register(api, huma.Operation{
		OperationID: "delete-image-editor-template",
		Method:      http.MethodDelete,
		Path:        "/image-editor/templates/{id}",
		Summary:     "Delete a workspace OpenPost Image Editor template",
		Tags:        []string{tagImageEditor},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404},
	}, h.deleteTemplate)

	huma.Register(api, huma.Operation{
		OperationID: "instantiate-image-editor-template",
		Method:      http.MethodPost,
		Path:        "/image-editor/templates/{id}/instantiate",
		Summary:     "Create an OpenPost Image Editor design from a template",
		Tags:        []string{tagImageEditor},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404},
	}, h.instantiateTemplate)
}

func (h *ImageEditorHandler) registerBrandKit(api huma.API) {
	h.registerEffectPresets(api)
	huma.Register(api, huma.Operation{
		OperationID: "get-image-editor-brand-kit",
		Method:      http.MethodGet,
		Path:        "/image-editor/brand-kit",
		Summary:     "Get the workspace OpenPost Image Editor brand kit",
		Tags:        []string{tagImageEditor},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403},
	}, h.getBrandKit)

	huma.Register(api, huma.Operation{
		OperationID: "update-image-editor-brand-kit",
		Method:      http.MethodPut,
		Path:        "/image-editor/brand-kit",
		Summary:     "Create or update the workspace OpenPost Image Editor brand kit",
		Tags:        []string{tagImageEditor},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403},
	}, h.updateBrandKit)
}

func (h *ImageEditorHandler) registerMediaOrganization(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-media-tags",
		Method:      http.MethodGet,
		Path:        "/media/tags",
		Summary:     "List media tags",
		Tags:        []string{tagMedia},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, h.listTags)
	huma.Register(api, huma.Operation{
		OperationID: "create-media-tag",
		Method:      http.MethodPost,
		Path:        "/media/tags",
		Summary:     "Create a media tag",
		Tags:        []string{tagMedia},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, h.createTag)
	huma.Register(api, huma.Operation{
		OperationID: "delete-media-tag",
		Method:      http.MethodDelete,
		Path:        "/media/tags/{id}",
		Summary:     "Delete a media tag without deleting media",
		Tags:        []string{tagMedia},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, h.deleteTag)
	huma.Register(api, huma.Operation{
		OperationID: "update-media-tag",
		Method:      http.MethodPatch,
		Path:        "/media/tags/{id}",
		Summary:     "Rename a media tag",
		Tags:        []string{tagMedia},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, h.updateTag)
	huma.Register(api, huma.Operation{
		OperationID: "replace-media-tag-items",
		Method:      http.MethodPut,
		Path:        "/media/tags/{id}/items",
		Summary:     "Replace a media tag's assignments",
		Tags:        []string{tagMedia},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, h.replaceTagItems)
}
func (h *ImageEditorHandler) listPublicTemplates(_ context.Context, _ *struct{}) (*ListPublicImageEditorTemplatesOutput, error) {
	out := &ListPublicImageEditorTemplatesOutput{}
	out.Body.Templates = builtinImageEditorTemplates()
	return out, nil
}

func (h *ImageEditorHandler) listTemplates(ctx context.Context, input *ListImageEditorTemplatesInput) (*ListImageEditorTemplatesOutput, error) {
	if err := h.ensureEnabled(); err != nil {
		return nil, err
	}
	canEdit, err := h.requireAccess(ctx, input.WorkspaceID, false)
	if err != nil {
		return nil, err
	}
	out := &ListImageEditorTemplatesOutput{}
	out.Body.CanEdit = canEdit
	cursor, err := decodeEditorRevisionCursor(input.Cursor)
	if err != nil {
		return nil, huma.Error400BadRequest("Invalid template cursor")
	}
	out.Body.Templates = []ImageEditorTemplateResponse{}
	var templates []models.DesignTemplate
	query := h.db.NewSelect().Model(&templates).
		Column("id", "workspace_id", "name", "category", "preset_key", "preview_media_id", "snapshot_json", "created_at", "updated_at").
		Where("workspace_id = ?", input.WorkspaceID).
		OrderExpr("updated_at DESC, id DESC").Limit(editorRevisionDefaultLimit + 1)
	if cursor.ID == "" {
		out.Body.Templates = builtinImageEditorTemplates()
	} else {
		query = query.Where("(updated_at, id) < (?, ?)", cursor.CreatedAt, cursor.ID)
	}
	if err := query.Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to list OpenPost Image Editor templates")
	}
	if len(templates) > editorRevisionDefaultLimit {
		templates = templates[:editorRevisionDefaultLimit]
		last := templates[len(templates)-1]
		out.NextCursor = encodeEditorRevisionCursor(last.UpdatedAt, last.ID)
	}
	for _, template := range templates {
		var payload ImageEditorDocumentPayload
		if err := json.Unmarshal([]byte(template.SnapshotJSON), &payload); err != nil {
			continue
		}
		out.Body.Templates = append(out.Body.Templates, templateResponse(template, payload))
	}
	return out, nil
}

func (h *ImageEditorHandler) createTemplate(ctx context.Context, input *CreateImageEditorTemplateInput) (*CreateImageEditorTemplateOutput, error) {
	if err := validateImageEditorPayload(input.Body.Document); err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	if _, err := h.requireAccess(ctx, input.Body.WorkspaceID, true); err != nil {
		return nil, err
	}
	template := models.DesignTemplate{WorkspaceID: input.Body.WorkspaceID}
	if err := h.saveTemplate(ctx, &template, input.Body.Document, input.Body.Name, input.Body.Category, input.Body.PreviewMediaID); err != nil {
		return nil, err
	}
	return &CreateImageEditorTemplateOutput{Body: templateResponse(template, input.Body.Document)}, nil
}

func (h *ImageEditorHandler) loadEditableTemplate(ctx context.Context, id string) (*models.DesignTemplate, error) {
	var template models.DesignTemplate
	err := h.db.NewSelect().Model(&template).Where("id = ?", id).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, huma.Error404NotFound("OpenPost Image Editor template not found")
	}
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load OpenPost Image Editor template")
	}
	if _, err := h.requireAccess(ctx, template.WorkspaceID, true); err != nil {
		return nil, err
	}
	return &template, nil
}

func (h *ImageEditorHandler) updateTemplate(ctx context.Context, input *UpdateImageEditorTemplateInput) (*UpdateImageEditorTemplateOutput, error) {
	if strings.HasPrefix(input.PathID, "builtin-") {
		return nil, huma.Error403Forbidden("built-in templates cannot be replaced")
	}
	template, err := h.loadEditableTemplate(ctx, input.PathID)
	if err != nil {
		return nil, err
	}
	if err := validateImageEditorPayload(input.Body.Document); err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	if err := h.saveTemplate(ctx, template, input.Body.Document, input.Body.Name, input.Body.Category, input.Body.PreviewMediaID); err != nil {
		return nil, err
	}
	return &UpdateImageEditorTemplateOutput{Body: templateResponse(*template, input.Body.Document)}, nil
}

func (h *ImageEditorHandler) saveTemplate(ctx context.Context, template *models.DesignTemplate, document ImageEditorDocumentPayload, name, category, previewID string) error {
	if err := h.validateMediaReferences(ctx, template.WorkspaceID, document.Pages); err != nil {
		return err
	}
	if err := h.validateOptionalWorkspaceMedia(ctx, template.WorkspaceID, previewID); err != nil {
		return err
	}
	snapshot, err := json.Marshal(document)
	if err != nil {
		return huma.Error400BadRequest("invalid OpenPost Image Editor template")
	}
	template.Name = strings.TrimSpace(name)
	if template.Name == "" {
		return huma.Error400BadRequest("template name is required")
	}
	template.Category = strings.TrimSpace(category)
	template.PresetKey = document.PresetKey
	template.SchemaVersion = imageEditorSchemaVersion
	template.SnapshotJSON = string(snapshot)
	template.PreviewMediaID = strings.TrimSpace(previewID)
	template.UpdatedAt = time.Now().UTC()
	creating := template.ID == ""
	ids := imageEditorMediaIDs(document.Pages)
	err = h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if creating {
			template.ID = uuid.NewString()
			template.CreatedByID = middleware.GetUserID(ctx)
			template.CreatedAt = template.UpdatedAt
			if _, err := tx.NewInsert().Model(template).Exec(ctx); err != nil {
				return err
			}
		} else {
			if _, err := tx.NewUpdate().Model(template).
				Column("name", "category", "preset_key", "schema_version", "snapshot_json", "preview_media_id", "updated_at").
				WherePK().Exec(ctx); err != nil {
				return err
			}
			if _, err := tx.NewDelete().Model((*models.DesignTemplateMediaReference)(nil)).
				Where("design_template_id = ?", template.ID).Exec(ctx); err != nil {
				return err
			}
		}
		if len(ids) == 0 {
			return nil
		}
		refs := make([]models.DesignTemplateMediaReference, len(ids))
		for i, id := range ids {
			refs[i] = models.DesignTemplateMediaReference{DesignTemplateID: template.ID, MediaID: id, CreatedAt: template.UpdatedAt}
		}
		_, err := tx.NewInsert().Model(&refs).Exec(ctx)
		return err
	})
	if err != nil {
		if creating {
			return huma.Error500InternalServerError("failed to create OpenPost Image Editor template")
		}
		return huma.Error500InternalServerError("failed to replace OpenPost Image Editor template")
	}
	return nil
}

func (h *ImageEditorHandler) validateOptionalWorkspaceMedia(ctx context.Context, workspaceID, mediaID string) error {
	mediaID = strings.TrimSpace(mediaID)
	if mediaID == "" {
		return nil
	}
	count, err := h.db.NewSelect().Model((*models.MediaAttachment)(nil)).
		Where("id = ? AND workspace_id = ?", mediaID, workspaceID).
		Count(ctx)
	if err != nil {
		return huma.Error500InternalServerError("failed to validate OpenPost Image Editor template preview")
	}
	if count != 1 {
		return huma.Error400BadRequest("OpenPost Image Editor template preview must belong to the workspace")
	}
	return nil
}

func (h *ImageEditorHandler) deleteTemplate(ctx context.Context, input *DeleteImageEditorTemplateInput) (*DeleteImageEditorTemplateOutput, error) {
	if strings.HasPrefix(input.PathID, "builtin-") {
		return nil, huma.Error403Forbidden("built-in templates cannot be deleted")
	}
	template, err := h.loadEditableTemplate(ctx, input.PathID)
	if err != nil {
		return nil, err
	}
	if _, err := h.db.NewDelete().Model(template).WherePK().Exec(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to delete OpenPost Image Editor template")
	}
	out := &DeleteImageEditorTemplateOutput{}
	out.Body.Deleted = true
	return out, nil
}

func (h *ImageEditorHandler) instantiateTemplate(ctx context.Context, input *InstantiateImageEditorTemplateInput) (*InstantiateImageEditorTemplateOutput, error) {
	if _, err := h.requireAccess(ctx, input.Body.WorkspaceID, true); err != nil {
		return nil, err
	}
	var payload ImageEditorDocumentPayload
	var found bool
	for _, template := range builtinImageEditorTemplates() {
		if template.ID == input.PathID {
			payload = template.Document
			found = true
			break
		}
	}
	if !found {
		var template models.DesignTemplate
		err := h.db.NewSelect().Model(&template).
			Where("id = ? AND workspace_id = ?", input.PathID, input.Body.WorkspaceID).
			Scan(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, huma.Error404NotFound("OpenPost Image Editor template not found")
		}
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load OpenPost Image Editor template")
		}
		if err := json.Unmarshal([]byte(template.SnapshotJSON), &payload); err != nil {
			return nil, huma.Error400BadRequest("OpenPost Image Editor template is corrupt")
		}
	}
	payload = cloneImageEditorPayload(payload)
	if title := strings.TrimSpace(input.Body.Title); title != "" {
		payload.Title = title
	}
	response, err := h.createDocumentFromPayload(ctx, input.Body.WorkspaceID, payload)
	if err != nil {
		return nil, err
	}
	return &InstantiateImageEditorTemplateOutput{Body: *response}, nil
}

func (h *ImageEditorHandler) createDocumentFromPayload(ctx context.Context, workspaceID string, payload ImageEditorDocumentPayload) (*ImageEditorDocumentResponse, error) {
	if err := validateImageEditorPayload(payload); err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	if err := h.validateMediaReferences(ctx, workspaceID, payload.Pages); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	document := &models.DesignDocument{
		ID:               uuid.NewString(),
		WorkspaceID:      workspaceID,
		CreatedByID:      middleware.GetUserID(ctx),
		Title:            payload.Title,
		SchemaVersion:    payload.SchemaVersion,
		Revision:         1,
		PresetKey:        payload.PresetKey,
		WidthPX:          payload.WidthPX,
		HeightPX:         payload.HeightPX,
		BrandKitID:       payload.BrandKitID,
		BrandKitRevision: payload.BrandKitRevision,
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	if err := h.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if _, err := tx.NewInsert().Model(document).Exec(txCtx); err != nil {
			return err
		}
		if err := insertImageEditorPages(txCtx, tx, document.ID, payload.Pages, now); err != nil {
			return err
		}
		return replaceImageEditorMediaReferences(txCtx, tx, document, payload.Pages)
	}); err != nil {
		return nil, huma.Error500InternalServerError("failed to create OpenPost Image Editor design")
	}
	return h.documentResponse(ctx, document.ID)
}

func (h *ImageEditorHandler) getBrandKit(ctx context.Context, input *GetImageEditorBrandKitInput) (*GetImageEditorBrandKitOutput, error) {
	canEdit, err := h.requireAccess(ctx, input.WorkspaceID, false)
	if err != nil {
		return nil, err
	}
	response, err := h.loadBrandKit(ctx, input.WorkspaceID, canEdit)
	if err != nil {
		return nil, err
	}
	return &GetImageEditorBrandKitOutput{Body: response}, nil
}

//nolint:gocyclo // Brand-kit validation and reference replacement are committed as one operation.
func (h *ImageEditorHandler) updateBrandKit(ctx context.Context, input *UpdateImageEditorBrandKitInput) (*UpdateImageEditorBrandKitOutput, error) {
	if _, err := h.requireAccess(ctx, input.Body.WorkspaceID, true); err != nil {
		return nil, err
	}
	if err := validateImageEditorBrandKit(input.Body.Colors, input.Body.TextStyles, input.Body.Backgrounds); err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	mediaIDs := make([]string, 0, len(input.Body.Fonts))
	for _, font := range input.Body.Fonts {
		if !font.LicenseAcknowledged {
			return nil, huma.Error400BadRequest("confirm that you may use each uploaded font")
		}
		if strings.TrimSpace(font.Family) == "" {
			return nil, huma.Error400BadRequest("brand fonts require a family name")
		}
		mediaIDs = append(mediaIDs, font.MediaID)
	}
	mediaByID, err := h.workspaceMediaByID(ctx, input.Body.WorkspaceID, mediaIDs)
	if err != nil {
		return nil, err
	}
	for _, font := range input.Body.Fonts {
		media := mediaByID[font.MediaID]
		if !isImageEditorBrandFontMedia(media) {
			return nil, huma.Error400BadRequest("brand fonts must be WOFF2, TTF, or OTF files")
		}
	}
	logos, err := h.validatedBrandLogos(ctx, input.Body.WorkspaceID, input.Body.Logos)
	if err != nil {
		return nil, err
	}
	logosJSON, _ := json.Marshal(logos)
	colorsJSON, _ := json.Marshal(input.Body.Colors)
	textStylesJSON, _ := json.Marshal(input.Body.TextStyles)
	backgroundsJSON, _ := json.Marshal(input.Body.Backgrounds)
	now := time.Now().UTC()
	name := strings.TrimSpace(input.Body.Name)
	if name == "" {
		name = "Workspace brand"
	}
	var kit models.BrandKit
	err = h.db.NewSelect().Model(&kit).Where("workspace_id = ?", input.Body.WorkspaceID).Scan(ctx)
	creating := errors.Is(err, sql.ErrNoRows)
	if creating {
		kit = models.BrandKit{ID: uuid.NewString(), WorkspaceID: input.Body.WorkspaceID, CreatedAt: now}
	} else if err != nil {
		return nil, huma.Error500InternalServerError("failed to load OpenPost Image Editor brand kit")
	}
	kit.Name = name
	kit.Revision++
	kit.ColorsJSON = string(colorsJSON)
	kit.TextStylesJSON = string(textStylesJSON)
	kit.BackgroundsJSON = string(backgroundsJSON)
	kit.LogosJSON = string(logosJSON)
	kit.UpdatedAt = now
	incomingFontIDs := make(map[string]struct{}, len(input.Body.Fonts))
	for _, font := range input.Body.Fonts {
		incomingFontIDs[font.MediaID] = struct{}{}
	}
	for _, style := range input.Body.TextStyles {
		if style.FontAssetID == "" {
			continue
		}
		if _, ok := incomingFontIDs[style.FontAssetID]; !ok {
			return nil, huma.Error400BadRequest("brand text styles must reference a font kept in the brand kit")
		}
	}
	if !creating {
		var existingFonts []models.BrandFont
		if err := h.db.NewSelect().Model(&existingFonts).Where("brand_kit_id = ?", kit.ID).Scan(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to validate existing brand fonts")
		}
		removed := make([]string, 0)
		for _, font := range existingFonts {
			if _, kept := incomingFontIDs[font.MediaID]; !kept {
				removed = append(removed, font.MediaID)
			}
		}
		if len(removed) > 0 {
			designUses, err := h.db.NewSelect().Model((*models.DesignMediaReference)(nil)).
				Where("usage = ? AND media_id IN (?)", "font", bun.List(removed)).
				Count(ctx)
			if err != nil {
				return nil, huma.Error500InternalServerError("failed to check brand font usage")
			}
			templateUses, err := h.db.NewSelect().Model((*models.DesignTemplateMediaReference)(nil)).
				Where("media_id IN (?)", bun.List(removed)).
				Count(ctx)
			if err != nil {
				return nil, huma.Error500InternalServerError("failed to check template font usage")
			}
			if designUses+templateUses > 0 {
				return nil, huma.NewError(http.StatusConflict, "a brand font is still used by a design or template")
			}
		}
	}
	err = h.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if creating {
			if _, err := tx.NewInsert().Model(&kit).Exec(txCtx); err != nil {
				return err
			}
		} else {
			if _, err := tx.NewUpdate().Model(&kit).
				Column("name", "revision", "colors_json", "text_styles_json", "backgrounds_json", "logos_json", "updated_at").
				WherePK().
				Exec(txCtx); err != nil {
				return err
			}
		}
		return syncBrandKitFonts(txCtx, tx, kit.ID, input.Body.WorkspaceID, middleware.GetUserID(ctx), input.Body.Fonts, now)
	})
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to update OpenPost Image Editor brand kit")
	}
	response, err := h.loadBrandKit(ctx, input.Body.WorkspaceID, true)
	if err != nil {
		return nil, err
	}
	return &UpdateImageEditorBrandKitOutput{Body: response}, nil
}

// syncBrandKitFonts stores the fonts of a kit. A font that did not change keeps
// its row, so it still says who acknowledged its license and when.
func syncBrandKitFonts(ctx context.Context, tx bun.Tx, kitID, workspaceID, actorID string, fonts []ImageEditorBrandFont, now time.Time) error {
	type face struct {
		mediaID, family, style string
		weight                 int
	}
	var stored []models.BrandFont
	if err := tx.NewSelect().Model(&stored).Where("brand_kit_id = ?", kitID).For("UPDATE").Scan(ctx); err != nil {
		return err
	}
	unchanged := make(map[face]bool, len(stored))
	for _, font := range stored {
		unchanged[face{font.MediaID, font.Family, font.Style, font.Weight}] = false
	}
	var added []models.BrandFont
	mediaIDs := make([]string, 0, len(fonts))
	for _, font := range fonts {
		key := face{font.MediaID, strings.TrimSpace(font.Family), font.Style, font.Weight}
		mediaIDs = append(mediaIDs, font.MediaID)
		if _, exists := unchanged[key]; exists {
			unchanged[key] = true
			continue
		}
		added = append(added, models.BrandFont{
			ID: uuid.NewString(), BrandKitID: kitID, MediaID: key.mediaID,
			Family: key.family, Weight: key.weight, Style: key.style,
			LicenseAcknowledgedBy: actorID, LicenseAcknowledgedAt: now, CreatedAt: now,
		})
	}
	var removed []string
	for _, font := range stored {
		if !unchanged[face{font.MediaID, font.Family, font.Style, font.Weight}] {
			removed = append(removed, font.ID)
		}
	}
	if len(removed) > 0 {
		if _, err := tx.NewDelete().Model((*models.BrandFont)(nil)).Where("id IN (?)", bun.List(removed)).Exec(ctx); err != nil {
			return err
		}
	}
	if len(added) > 0 {
		if _, err := tx.NewInsert().Model(&added).Exec(ctx); err != nil {
			return err
		}
	}
	if len(mediaIDs) == 0 {
		return nil
	}
	_, err := tx.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("asset_kind = ?", "brand_font").
		Where("workspace_id = ? AND id IN (?)", workspaceID, bun.List(mediaIDs)).
		Exec(ctx)
	return err
}

func (h *ImageEditorHandler) loadBrandKit(ctx context.Context, workspaceID string, canEdit bool) (ImageEditorBrandKitResponse, error) {
	response := ImageEditorBrandKitResponse{
		WorkspaceID: workspaceID,
		Name:        "Workspace brand",
		CanEdit:     canEdit,
		Colors:      []ImageEditorBrandColor{},
		TextStyles:  []ImageEditorBrandTextStyle{},
		Backgrounds: []string{},
		Fonts:       []ImageEditorBrandFont{},
		Logos:       []ImageEditorBrandLogo{},
	}
	presets, err := h.loadEffectPresets(ctx, workspaceID)
	if err != nil {
		return response, err
	}
	response.EffectPresets = presets
	var kit models.BrandKit
	err = h.db.NewSelect().Model(&kit).Where("workspace_id = ?", workspaceID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return response, nil
	}
	if err != nil {
		return response, huma.Error500InternalServerError("failed to load OpenPost Image Editor brand kit")
	}
	response.ID = kit.ID
	response.Name = kit.Name
	response.Revision = kit.Revision
	response.Exists = true
	response.UpdatedAt = kit.UpdatedAt.UTC().Format(time.RFC3339)
	_ = json.Unmarshal([]byte(kit.ColorsJSON), &response.Colors)
	_ = json.Unmarshal([]byte(kit.TextStylesJSON), &response.TextStyles)
	_ = json.Unmarshal([]byte(kit.BackgroundsJSON), &response.Backgrounds)
	logos, err := h.availableBrandLogos(ctx, workspaceID, kit.LogosJSON)
	if err != nil {
		return response, err
	}
	response.Logos = logos
	var fonts []models.BrandFont
	if err := h.db.NewSelect().Model(&fonts).Where("brand_kit_id = ?", kit.ID).OrderExpr("family ASC, weight ASC").Scan(ctx); err != nil {
		return response, huma.Error500InternalServerError("failed to load OpenPost Image Editor brand fonts")
	}
	for _, font := range fonts {
		response.Fonts = append(response.Fonts, ImageEditorBrandFont{
			ID:                    font.ID,
			MediaID:               font.MediaID,
			Family:                font.Family,
			CSSFamily:             imageEditorBrandFontCSSFamily(font.MediaID),
			Weight:                font.Weight,
			Style:                 font.Style,
			LicenseAcknowledged:   true,
			LicenseAcknowledgedBy: font.LicenseAcknowledgedBy,
			LicenseAcknowledgedAt: font.LicenseAcknowledgedAt.UTC().Format(time.RFC3339),
		})
	}
	return response, nil
}

func (h *ImageEditorHandler) listTags(ctx context.Context, input *ListMediaTagsInput) (*ListMediaTagsOutput, error) {
	canEdit, err := h.requireAccess(ctx, input.WorkspaceID, false)
	if err != nil {
		return nil, err
	}
	var rows []struct {
		models.MediaTag
		ItemCount int `bun:"item_count"`
	}
	if err := h.db.NewSelect().
		TableExpr("media_tags AS t").
		ColumnExpr("t.*").
		ColumnExpr("(SELECT COUNT(*) FROM media_tag_assignments a WHERE a.tag_id = t.id) AS item_count").
		Where("t.workspace_id = ?", input.WorkspaceID).
		OrderExpr("LOWER(t.name) ASC").
		Scan(ctx, &rows); err != nil {
		return nil, huma.Error500InternalServerError("failed to list media tags")
	}
	out := &ListMediaTagsOutput{}
	out.Body.CanEdit = canEdit
	out.Body.Tags = make([]MediaTagResponse, 0, len(rows))
	for _, row := range rows {
		out.Body.Tags = append(out.Body.Tags, tagResponse(row.MediaTag, row.ItemCount))
	}
	return out, nil
}

func (h *ImageEditorHandler) createTag(ctx context.Context, input *CreateMediaTagInput) (*CreateMediaTagOutput, error) {
	if _, err := h.requireAccess(ctx, input.Body.WorkspaceID, true); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(input.Body.Name)
	if name == "" {
		return nil, huma.Error400BadRequest("tag name is required")
	}
	tag := &models.MediaTag{
		ID:             uuid.NewString(),
		WorkspaceID:    input.Body.WorkspaceID,
		Name:           name,
		NormalizedName: strings.ToLower(name),
		CreatedAt:      time.Now().UTC(),
	}
	if _, err := h.db.NewInsert().Model(tag).Exec(ctx); err != nil {
		return nil, huma.NewError(http.StatusConflict, "a tag with this name already exists")
	}
	return &CreateMediaTagOutput{Body: tagResponse(*tag, 0)}, nil
}

func (h *ImageEditorHandler) deleteTag(ctx context.Context, input *DeleteMediaTagInput) (*DeleteMediaTagOutput, error) {
	tag, err := h.loadTag(ctx, input.PathID)
	if err != nil {
		return nil, err
	}
	if _, err := h.requireAccess(ctx, tag.WorkspaceID, true); err != nil {
		return nil, err
	}
	if _, err := h.db.NewDelete().Model(tag).WherePK().Exec(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to delete media tag")
	}
	return &DeleteMediaTagOutput{Body: struct {
		Deleted bool `json:"deleted"`
	}{Deleted: true}}, nil
}

func (h *ImageEditorHandler) updateTag(ctx context.Context, input *UpdateMediaTagInput) (*UpdateMediaTagOutput, error) {
	tag, err := h.loadTag(ctx, input.PathID)
	if err != nil {
		return nil, err
	}
	if _, err := h.requireAccess(ctx, tag.WorkspaceID, true); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(input.Body.Name)
	if name == "" {
		return nil, huma.Error400BadRequest("tag name is required")
	}
	tag.Name = name
	tag.NormalizedName = strings.ToLower(name)
	if _, err := h.db.NewUpdate().Model(tag).Column("name", "normalized_name").WherePK().Exec(ctx); err != nil {
		return nil, huma.Error400BadRequest("a tag with that name already exists")
	}
	count, err := h.db.NewSelect().Model((*models.MediaTagAssignment)(nil)).Where("tag_id = ?", tag.ID).Count(ctx)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to count tag items")
	}
	return &UpdateMediaTagOutput{Body: tagResponse(*tag, int(count))}, nil
}

func (h *ImageEditorHandler) replaceTagItems(ctx context.Context, input *ReplaceMediaTagItemsInput) (*ReplaceMediaTagItemsOutput, error) {
	tag, err := h.loadTag(ctx, input.PathID)
	if err != nil {
		return nil, err
	}
	if _, err := h.requireAccess(ctx, tag.WorkspaceID, true); err != nil {
		return nil, err
	}
	ids := uniqueImageEditorStrings(input.Body.MediaIDs)
	if _, err := h.workspaceMediaByID(ctx, tag.WorkspaceID, ids); err != nil {
		return nil, err
	}
	mode := strings.TrimSpace(input.Body.Mode)
	if mode == "" {
		mode = "replace"
	}
	if err := h.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if mode == "replace" {
			if _, err := tx.NewDelete().Model((*models.MediaTagAssignment)(nil)).Where("tag_id = ?", tag.ID).Exec(txCtx); err != nil {
				return err
			}
		}
		if mode == "remove" {
			if len(ids) == 0 {
				return nil
			}
			_, err := tx.NewDelete().
				Model((*models.MediaTagAssignment)(nil)).
				Where("tag_id = ? AND media_id IN (?)", tag.ID, bun.List(ids)).
				Exec(txCtx)
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		items := make([]models.MediaTagAssignment, 0, len(ids))
		for _, mediaID := range ids {
			items = append(items, models.MediaTagAssignment{TagID: tag.ID, MediaID: mediaID, CreatedAt: time.Now().UTC()})
		}
		query := tx.NewInsert().Model(&items)
		if mode == "add" {
			query = query.On("CONFLICT (tag_id, media_id) DO NOTHING")
		}
		_, err := query.Exec(txCtx)
		return err
	}); err != nil {
		return nil, huma.Error500InternalServerError("failed to update media tag")
	}
	if err := h.promoteTaggedMedia(ctx, tag.WorkspaceID, mode, ids); err != nil {
		return nil, err
	}
	count, err := h.db.NewSelect().
		Model((*models.MediaTagAssignment)(nil)).
		Where("tag_id = ?", tag.ID).
		Count(ctx)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to count media tag items")
	}
	return &ReplaceMediaTagItemsOutput{Body: struct {
		Count int `json:"count"`
	}{Count: int(count)}}, nil
}

func (h *ImageEditorHandler) promoteTaggedMedia(ctx context.Context, workspaceID, mode string, mediaIDs []string) error {
	if mode == "remove" || len(mediaIDs) == 0 {
		return nil
	}
	if _, err := h.db.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("retention_class = ?", "library").
		Where("workspace_id = ? AND id IN (?)", workspaceID, bun.List(mediaIDs)).
		Exec(ctx); err != nil {
		return huma.Error500InternalServerError("failed to keep tagged media in the library")
	}
	return nil
}

func (h *ImageEditorHandler) loadTag(ctx context.Context, id string) (*models.MediaTag, error) {
	var tag models.MediaTag
	err := h.db.NewSelect().Model(&tag).Where("id = ?", id).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, huma.Error404NotFound("media tag not found")
	}
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load media tag")
	}
	return &tag, nil
}

func (h *ImageEditorHandler) workspaceMediaByID(ctx context.Context, workspaceID string, ids []string) (map[string]models.MediaAttachment, error) {
	ids = uniqueImageEditorStrings(ids)
	result := make(map[string]models.MediaAttachment, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	var media []models.MediaAttachment
	if err := h.db.NewSelect().Model(&media).
		Where("workspace_id = ? AND id IN (?)", workspaceID, bun.List(ids)).
		Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to validate media")
	}
	if len(media) != len(ids) {
		return nil, huma.Error400BadRequest("every media item must belong to the workspace")
	}
	for _, item := range media {
		result[item.ID] = item
	}
	return result, nil
}

// validatedBrandLogos keeps each logo once and requires a still image from the workspace.
func (h *ImageEditorHandler) validatedBrandLogos(ctx context.Context, workspaceID string, input []ImageEditorBrandLogo) ([]ImageEditorBrandLogo, error) {
	logos := make([]ImageEditorBrandLogo, 0, len(input))
	seen := make(map[string]struct{}, len(input))
	mediaIDs := make([]string, 0, len(input))
	for _, logo := range input {
		if _, duplicate := seen[logo.MediaID]; duplicate || strings.TrimSpace(logo.MediaID) == "" {
			continue
		}
		seen[logo.MediaID] = struct{}{}
		id := strings.TrimSpace(logo.ID)
		if id == "" {
			id = uuid.NewString()
		}
		logos = append(logos, ImageEditorBrandLogo{ID: id, MediaID: logo.MediaID, Name: strings.TrimSpace(logo.Name)})
		mediaIDs = append(mediaIDs, logo.MediaID)
	}
	mediaByID, err := h.workspaceMediaByID(ctx, workspaceID, mediaIDs)
	if err != nil {
		return nil, err
	}
	for _, logo := range logos {
		if !strings.HasPrefix(strings.ToLower(mediaByID[logo.MediaID].MimeType), "image/") {
			return nil, huma.Error400BadRequest("brand logos must be images")
		}
	}
	return logos, nil
}

// availableBrandLogos drops logos whose media item no longer exists in the workspace.
func (h *ImageEditorHandler) availableBrandLogos(ctx context.Context, workspaceID, logosJSON string) ([]ImageEditorBrandLogo, error) {
	var stored []ImageEditorBrandLogo
	_ = json.Unmarshal([]byte(logosJSON), &stored)
	result := make([]ImageEditorBrandLogo, 0, len(stored))
	if len(stored) == 0 {
		return result, nil
	}
	ids := make([]string, 0, len(stored))
	for _, logo := range stored {
		ids = append(ids, logo.MediaID)
	}
	var existing []string
	if err := h.db.NewSelect().Model((*models.MediaAttachment)(nil)).Column("id").
		Where("workspace_id = ? AND id IN (?)", workspaceID, bun.List(ids)).
		Scan(ctx, &existing); err != nil {
		return result, huma.Error500InternalServerError("failed to load OpenPost Image Editor brand logos")
	}
	available := make(map[string]struct{}, len(existing))
	for _, id := range existing {
		available[id] = struct{}{}
	}
	for _, logo := range stored {
		if _, ok := available[logo.MediaID]; ok {
			result = append(result, logo)
		}
	}
	return result, nil
}

func validateImageEditorBrandKit(colors []ImageEditorBrandColor, textStyles []ImageEditorBrandTextStyle, backgrounds []string) error {
	if len(colors) > 32 || len(textStyles) > 24 || len(backgrounds) > 16 {
		return fmt.Errorf("brand kit exceeds the supported item limits")
	}
	for _, color := range colors {
		if strings.TrimSpace(color.Name) == "" || !imageEditorHexColor.MatchString(color.Value) {
			return fmt.Errorf("brand colors require a name and hexadecimal value")
		}
	}
	for _, style := range textStyles {
		if strings.TrimSpace(style.Name) == "" || strings.TrimSpace(style.FontFamily) == "" || style.FontSize <= 0 {
			return fmt.Errorf("brand text styles require a name, font family, and positive size")
		}
	}
	for _, background := range backgrounds {
		if !imageEditorHexColor.MatchString(background) {
			return fmt.Errorf("brand backgrounds must be hexadecimal colors")
		}
	}
	return nil
}

var imageEditorHexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$`)

func imageEditorBrandFontCSSFamily(id string) string {
	return "OpenPostBrand_" + strings.ReplaceAll(id, "-", "")
}

func isImageEditorBrandFontMedia(media models.MediaAttachment) bool {
	switch strings.ToLower(filepath.Ext(media.OriginalFilename)) {
	case ".woff2", ".ttf", ".otf":
		return true
	}
	switch strings.ToLower(media.MimeType) {
	case "font/woff2", "font/ttf", "font/otf", "font/sfnt",
		"application/x-font-ttf", "application/x-font-opentype", "application/font-sfnt":
		return true
	default:
		return false
	}
}

func tagResponse(tag models.MediaTag, itemCount int) MediaTagResponse {
	return MediaTagResponse{
		ID:          tag.ID,
		WorkspaceID: tag.WorkspaceID,
		Name:        tag.Name,
		ItemCount:   itemCount,
		CreatedAt:   tag.CreatedAt.UTC().Format(time.RFC3339),
	}
}

func templateResponse(template models.DesignTemplate, payload ImageEditorDocumentPayload) ImageEditorTemplateResponse {
	return ImageEditorTemplateResponse{
		ID:             template.ID,
		WorkspaceID:    template.WorkspaceID,
		Name:           template.Name,
		Category:       template.Category,
		PresetKey:      template.PresetKey,
		PreviewMediaID: template.PreviewMediaID,
		Document:       payload,
		CreatedAt:      template.CreatedAt.UTC().Format(time.RFC3339),
		UpdatedAt:      template.UpdatedAt.UTC().Format(time.RFC3339),
	}
}

func uniqueImageEditorStrings(values []string) []string {
	set := make(map[string]struct{}, len(values))
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			set[trimmed] = struct{}{}
		}
	}
	result := make([]string, 0, len(set))
	for value := range set {
		result = append(result, value)
	}
	sort.Strings(result)
	return result
}

func builtinImageEditorTemplates() []ImageEditorTemplateResponse {
	specs := []struct {
		id, name, category, preset, headline, subline, background, accent, layout string
		pageCount                                                                 int
	}{
		{"builtin-quick-announcement", "Quick announcement", "Announcement", "instagram-square", "Made it.\nShipped it.", "Your next chapter starts here.", "#192a24", "#dbf36b", "signal", 1},
		{"builtin-bold-announcement", "Bold announcement", "Announcement", "instagram-square", "NEXT\nIS NOW.", "A new idea. Ready for the world.", "#ff7043", "#242124", "bold", 1},
		{"builtin-photo-caption", "Photo caption", "Photo", "instagram-portrait", "The everyday, noticed.", "A place. A moment. A little context.", "#faf1df", "#274d46", "photo", 1},
		{"builtin-quote-card", "Quote card", "Quote", "instagram-square", "Make room\nfor the work\nthat matters.", "Your name · A thought to keep", "#26253a", "#d8c9f1", "quote", 1},
		{"builtin-quiet-quote", "Quiet quote", "Quote", "instagram-portrait", "Small steps.\nTaken often.\nThat is how\nthings change.", "Your name / Your perspective", "#f6efe2", "#aa472d", "quiet-quote", 1},
		{"builtin-how-to-carousel", "How-to carousel", "Carousel", "instagram-portrait", "From idea\nto done.", "A five-page guide to making progress.", "#f5efdf", "#c04b30", "steps", 5},
		{"builtin-carousel-opener", "Carousel opener", "Carousel", "instagram-portrait", "What I wish\nI knew\nat the start.", "Five notes for the next time you begin.", "#25243a", "#d5c9f3", "split", 5},
		{"builtin-carousel-step", "Numbered steps", "Education", "instagram-portrait", "Find your\nnext step.", "A practical process, one action at a time.", "#edf1e8", "#20544a", "numbered", 4},
		{"builtin-story-prompt", "Story prompt", "Story", "story-reel-slide", "What are\nyou making\nnext?", "One idea. Tell me about it.", "#24233b", "#d5c9f3", "prompt", 1},
		{"builtin-story-photo", "Story photo", "Photo", "story-reel-slide", "A day in the making.", "The part you do not usually see.", "#f0e6d5", "#9c4c33", "story-photo", 1},
		{"builtin-linkedin-insight", "LinkedIn insight", "Professional", "linkedin-square", "Better work\nstarts with\nbetter\nquestions.", "One lesson from the work. One idea to take with you.", "#f3eddf", "#a9c2b4", "editorial", 1},
		{"builtin-linkedin-launch", "LinkedIn launch", "Professional", "linkedin-landscape", "Meet your\nnext chapter.", "Built with care. Ready to share.", "#202e49", "#b9d9ef", "launch", 1},
		{"builtin-x-update", "X product update", "Announcement", "x-landscape", "Less friction.\nMore flow.", "A small update that makes a real difference.", "#f4f1e8", "#b14932", "update", 1},
		{"builtin-youtube-focus", "YouTube headline", "Thumbnail", "youtube-thumbnail", "START\nMAKING.", "", "#252726", "#d8ed70", "thumbnail", 1},
		{"builtin-youtube-list", "YouTube list", "Thumbnail", "youtube-thumbnail", "THINGS\nI LEARNED", "", "#23253e", "#e9b3a2", "thumbnail-list", 1},
	}
	result := make([]ImageEditorTemplateResponse, 0, len(specs))
	for _, spec := range specs {
		width, height, _, _ := resolveImageEditorDimensions(spec.preset, 0, 0)
		pages := make([]ImageEditorPagePayload, 0, spec.pageCount)
		for pageIndex := 0; pageIndex < spec.pageCount; pageIndex++ {
			pageSeed := fmt.Sprintf("%s/page/%d", spec.id, pageIndex+1)
			headline := spec.headline
			subline := spec.subline
			if pageIndex > 0 {
				carouselHeadlines := []string{"Why this matters", "Start here", "Do this next", "Keep this in mind"}
				carouselSublines := []string{
					"Give the context in one useful sentence.",
					"Show the first concrete action.",
					"Add the next action without repeating yourself.",
					"End with the key takeaway or next step.",
				}
				headline = carouselHeadlines[pageIndex-1]
				subline = carouselSublines[pageIndex-1]
			}
			pages = append(pages, builtinImageEditorTemplatePage(pageSeed, spec.layout, headline, subline, spec.background, spec.accent, width, height, pageIndex, spec.pageCount))
		}
		payload := ImageEditorDocumentPayload{
			SchemaVersion:  imageEditorSchemaVersion,
			Title:          spec.name,
			PresetKey:      spec.preset,
			WidthPX:        width,
			HeightPX:       height,
			ExportDefaults: ImageEditorExportDefaults{Format: defaultImageEditorFormat(spec.preset), Quality: 0.92},
			Pages:          pages,
		}
		result = append(result, ImageEditorTemplateResponse{
			ID:        spec.id,
			Name:      spec.name,
			Category:  spec.category,
			PresetKey: spec.preset,
			BuiltIn:   true,
			Document:  payload,
		})
	}
	return result
}

func builtinImageEditorTemplatePage(seed, layout, headline, subline, background, accent string, width, height, pageIndex, pageCount int) ImageEditorPagePayload {
	w, h := float64(width), float64(height)
	foreground := imageEditorTemplateForeground(background)
	muted := imageEditorTemplateMutedForeground(background)
	layers := []ImageEditorLayer{}
	// Coordinates are fractions of the output canvas; type scales with width.
	shape := func(key, kind string, x, y, sw, sh float64, color string) {
		layers = append(layers, builtinImageEditorShape(seed+"/"+key, key, kind, w*x, h*y, w*sw, h*sh, color, 0))
	}
	text := func(key, value string, x, y, tw, th, size float64, color string, weight int) {
		layers = append(layers, builtinImageEditorTextStyled(seed+"/"+key, value, w*x, h*y, w*tw, h*th, w*size, color, weight, "left"))
	}
	switch layout {
	case "signal":
		shape("Signal field", "rectangle", .68, 0, .32, 1, accent)
		shape("Signal disc", "ellipse", .74, .08, .18, .18, background)
		text("Headline", headline, .08, .17, .56, .5, .09, foreground, 750)
		text("Detail", subline, .08, .68, .48, .14, .033, foreground, 450)
		text("Signature", "YOUR BRAND", .08, .91, .5, .04, .023, muted, 600)
	case "bold":
		text("Headline", headline, .07, .09, .87, .62, .18, foreground, 850)
		shape("Detail field", "rectangle", 0, .76, 1, .24, accent)
		text("Detail", subline, .08, .81, .65, .13, .034, imageEditorTemplateForeground(accent), 550)
		text("Arrow", "→", .8, .78, .14, .15, .12, imageEditorTemplateForeground(accent), 500)
	case "photo", "story-photo":
		shape("Photo mat", "rectangle", .06, .045, .88, .61, accent)
		shape("Photo inset", "rectangle", .1, .075, .8, .55, background)
		text("Photo prompt", "A photo\nworth keeping.", .17, .24, .66, .25, .072, foreground, 550)
		text("Replace photo", "ADD YOUR PHOTO HERE", .17, .55, .65, .05, .022, muted, 500)
		text("Headline", headline, .08, .7, .84, .12, .059, foreground, 700)
		text("Detail", subline, .08, .85, .8, .08, .026, muted, 450)
	case "quote":
		shape("Quote panel", "rectangle", .06, .06, .88, .88, accent)
		text("Headline", headline, .13, .19, .74, .49, .096, imageEditorTemplateForeground(accent), 600)
		text("Attribution", subline, .13, .8, .74, .06, .027, imageEditorTemplateForeground(accent), 500)
	case "quiet-quote":
		text("Quotation", "“", .08, .07, .3, .18, .23, accent, 500)
		text("Headline", headline, .1, .29, .79, .4, .083, foreground, 450)
		text("Attribution", subline, .1, .78, .75, .08, .026, muted, 500)
		shape("Closing rule", "rectangle", .1, .9, .8, .002, accent)
	case "steps":
		text("Number", fmt.Sprintf("%02d", pageIndex+1), .06, .035, .87, .31, .29, accent, 750)
		text("Headline", headline, .08, .4, .82, .27, .078, foreground, 700)
		text("Detail", subline, .08, .7, .79, .12, .032, muted, 450)
		layers = append(layers, builtinImageEditorTemplateFooter(seed, w, h, muted, pageIndex, pageCount)...)
	case "numbered":
		shape("Number rail", "rectangle", 0, 0, .24, 1, accent)
		text("Number", fmt.Sprintf("%02d", pageIndex+1), .035, .065, .19, .18, .13, imageEditorTemplateForeground(accent), 700)
		text("Headline", headline, .31, .18, .61, .38, .075, foreground, 700)
		shape("Divider", "rectangle", .31, .64, .61, .003, muted)
		text("Detail", subline, .31, .7, .59, .18, .031, muted, 450)
	case "split":
		shape("Lower field", "rectangle", 0, .6, 1, .4, accent)
		text("Headline", headline, .08, .12, .84, .4, .096, foreground, 750)
		text("Detail", subline, .08, .66, .66, .17, .04, imageEditorTemplateForeground(accent), 500)
		text("Page", fmt.Sprintf("%02d / %02d", pageIndex+1, pageCount), .08, .91, .6, .04, .024, imageEditorTemplateForeground(accent), 500)
	case "prompt":
		text("Question mark", "?", .58, .05, .34, .3, .34, accent, 700)
		text("Headline", headline, .08, .34, .84, .31, .097, foreground, 700)
		shape("Answer line", "rectangle", .08, .73, .84, .003, foreground)
		text("Detail", subline, .08, .77, .8, .12, .034, muted, 450)
	case "editorial":
		shape("Editorial field", "rectangle", .71, 0, .29, 1, accent)
		text("Headline", headline, .08, .1, .58, .48, .086, foreground, 650)
		text("Detail", subline, .08, .65, .55, .2, .035, muted, 450)
		text("Signature", "NOTES FROM YOUR DESK", .08, .93, .6, .04, .02, muted, 500)
	case "launch":
		shape("Launch field", "rectangle", .7, 0, .3, 1, accent)
		text("Headline", headline, .07, .13, .6, .56, .079, foreground, 750)
		text("Detail", subline, .07, .76, .57, .16, .026, muted, 450)
		text("Arrow", "↗", .75, .3, .22, .38, .19, imageEditorTemplateForeground(accent), 500)
	case "update":
		shape("Update field", "rectangle", 0, 0, .025, 1, accent)
		text("Headline", headline, .08, .12, .84, .48, .09, foreground, 700)
		shape("Rule", "rectangle", .08, .69, .84, .004, accent)
		text("Detail", subline, .08, .77, .84, .15, .031, muted, 450)
	case "thumbnail":
		text("Headline", headline, .055, .11, .61, .77, .14, foreground, 850)
		shape("Focus disc", "ellipse", .72, .22, .23, .41, accent)
		text("Play", "→", .76, .23, .18, .37, .15, imageEditorTemplateForeground(accent), 700)
	case "thumbnail-list":
		text("Count", "3", .045, .02, .35, .94, .42, accent, 850)
		text("Headline", headline, .42, .13, .53, .67, .115, foreground, 800)
	}
	return ImageEditorPagePayload{
		ID:              uuid.NewSHA1(uuid.NameSpaceURL, []byte(seed)).String(),
		Name:            fmt.Sprintf("Page %d", pageIndex+1),
		BackgroundColor: background,
		Layers:          layers,
	}
}

func builtinImageEditorTemplateFooter(seed string, width, height float64, color string, pageIndex, pageCount int) []ImageEditorLayer {
	layers := []ImageEditorLayer{
		builtinImageEditorShape(seed+"/Footer rule", "Footer rule", "rectangle", width*.08, height*.87, width*.84, height*.002, color, 0),
		builtinImageEditorTextStyled(seed+"/Signature", "YOUR NAME / YOUR BRAND", width*.08, height*.9, width*.65, height*.05, width*.019, color, 500, "left"),
	}
	if pageCount > 1 {
		layers = append(layers, builtinImageEditorTextStyled(seed+"/Page", fmt.Sprintf("%02d / %02d", pageIndex+1, pageCount), width*.79, height*.9, width*.15, height*.05, width*.019, color, 500, "left"))
	}
	return layers
}

func builtinImageEditorShape(seed, name, kind string, x, y, width, height float64, color string, radius float64) ImageEditorLayer {
	return ImageEditorLayer{
		ID:      uuid.NewSHA1(uuid.NameSpaceURL, []byte(seed)).String(),
		Type:    "shape",
		Name:    name,
		Visible: true,
		Opacity: 1,
		Transform: ImageEditorTransform{
			X: x, Y: y, Width: width, Height: height,
		},
		Shape: &ImageEditorShapeValue{Kind: kind, Fill: color, Stroke: color, Radius: radius},
	}
}

func builtinImageEditorTextStyled(seed, text string, x, y, width, height, fontSize float64, color string, fontWeight int, align string) ImageEditorLayer {
	layer := builtinImageEditorText(seed, text, x, y, width, height, fontSize, color)
	layer.Text.FontWeight = fontWeight
	layer.Text.Align = align
	return layer
}

func builtinImageEditorText(seed, text string, x, y, width, height, fontSize float64, color string) ImageEditorLayer {
	return ImageEditorLayer{
		ID:        uuid.NewSHA1(uuid.NameSpaceURL, []byte(seed)).String(),
		Type:      "text",
		Name:      text,
		Visible:   true,
		Opacity:   1,
		Transform: ImageEditorTransform{X: x, Y: y, Width: width, Height: height},
		Text: &ImageEditorTextValue{
			Text: text, FontFamily: "Geist Variable", FontWeight: 700, FontStyle: "normal",
			FontSize: fontSize, Color: color, Align: "left", LineHeight: 1.05,
			Shadow: ImageEditorTextShadow{Color: "#00000000"},
		},
	}
}

func imageEditorTemplateForeground(background string) string {
	if strings.HasPrefix(strings.ToLower(background), "#1") || strings.HasPrefix(strings.ToLower(background), "#2") {
		return "#fafaf9"
	}
	return "#1c1917"
}

func imageEditorTemplateMutedForeground(background string) string {
	if strings.HasPrefix(strings.ToLower(background), "#1") || strings.HasPrefix(strings.ToLower(background), "#2") {
		return "#d6d3d1"
	}
	return "#57534e"
}
