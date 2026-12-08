package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/openpost/cli/internal/transport"
)

type Media struct {
	ParentMediaID    string `json:"parent_media_id,omitempty"`
	Source           string `json:"source,omitempty"`
	ProcessingStatus string `json:"processing_status,omitempty"`
	ID               string `json:"id"`
	MimeType         string `json:"mime_type"`
	URL              string `json:"url"`
	Size             int64  `json:"size"`
	Deduped          bool   `json:"deduped"`
	AltText          string `json:"alt_text"`
	OriginalFilename string `json:"original_filename"`
}

type MediaListItem struct {
	ID                 string   `json:"id"`
	WorkspaceID        string   `json:"workspace_id"`
	MimeType           string   `json:"mime_type"`
	Size               int64    `json:"size"`
	OriginalFilename   string   `json:"original_filename"`
	Width              int      `json:"width"`
	Height             int      `json:"height"`
	AltText            string   `json:"alt_text"`
	IsFavorite         bool     `json:"is_favorite"`
	CreatedAt          string   `json:"created_at"`
	URL                string   `json:"url"`
	ThumbnailURL       string   `json:"thumbnail_url"`
	UsageCount         int      `json:"usage_count"`
	CanDelete          bool     `json:"can_delete"`
	ProcessingStatus   string   `json:"processing_status"`
	DurationMS         int64    `json:"duration_ms"`
	FrameRate          float64  `json:"frame_rate"`
	AnalysisStatus     string   `json:"analysis_status"`
	AnalysisError      string   `json:"analysis_error,omitempty"`
	PosterThumbnailURL string   `json:"poster_thumbnail_url,omitempty"`
	PublicURLCheckedAt string   `json:"public_url_checked_at,omitempty"`
	PublicURLStatus    int      `json:"public_url_status"`
	PublicURLError     string   `json:"public_url_error,omitempty"`
	Source             string   `json:"source"`
	AssetKind          string   `json:"asset_kind"`
	ParentMediaID      string   `json:"parent_media_id,omitempty"`
	DesignDocumentID   string   `json:"design_document_id,omitempty"`
	DesignPageID       string   `json:"design_page_id,omitempty"`
	Collections        []string `json:"collections"`
	Tags               []string `json:"tags"`
}

type MediaStorage struct {
	UsedBytes             int64 `json:"used_bytes"`
	AssetCount            int   `json:"asset_count"`
	InternalBytes         int64 `json:"internal_bytes"`
	LimitBytes            int64 `json:"limit_bytes"`
	DirectUploadSupported bool  `json:"direct_upload_supported"`
}

type MediaUsageItem struct {
	Kind          string `json:"kind"`
	ID            string `json:"id"`
	Label         string `json:"label"`
	PublicationID string `json:"publication_id,omitempty"`
	Content       string `json:"content,omitempty"`
	Status        string `json:"status,omitempty"`
	ScheduledAt   string `json:"scheduled_at,omitempty"`
}

type MediaUsage struct {
	Usage []MediaUsageItem `json:"usage"`
	Count int              `json:"count"`
}

func (c *Client) ListMedia(ctx context.Context, workspaceID string, limit int) ([]MediaListItem, error) {
	v := url.Values{}
	v.Set("workspace_id", workspaceID)
	if limit > 0 {
		v.Set("limit", strconv.Itoa(limit))
	}
	var out struct {
		Media []MediaListItem `json:"media"`
		Total int             `json:"total"`
	}
	if err := c.GetJSON(ctx, "/api/v1/media?"+v.Encode(), &out); err != nil {
		return nil, err
	}
	return out.Media, nil
}

// UploadMedia uploads a local file through a streaming media upload session.
func (c *Client) UploadMedia(ctx context.Context, workspaceID, filePath, altText string) (*Media, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return nil, fmt.Errorf("open file: %w", err)
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return nil, fmt.Errorf("stat file: %w", err)
	}
	mimeType := mime.TypeByExtension(filepath.Ext(filePath))
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	var session mediaUploadSession
	if err := c.PostJSON(ctx, "/api/v1/media/upload-session", map[string]any{
		"workspace_id": workspaceID,
		"filename":     filepath.Base(filePath),
		"mime_type":    mimeType,
		"size":         info.Size(),
		"alt_text":     altText,
	}, &session); err != nil {
		return nil, err
	}
	if session.Deduped {
		return &Media{
			ID: session.MediaID, MimeType: mimeType,
			URL: "/media/" + session.MediaID, Size: info.Size(),
			Deduped: true, AltText: altText, OriginalFilename: filepath.Base(filePath),
		}, nil
	}
	if err := c.putFile(ctx, session.Upload, f, info.Size()); err != nil {
		return nil, err
	}
	return doJSON[Media](ctx, c, http.MethodPost, session.CompleteURL, map[string]string{"workspace_id": workspaceID})
}

type mediaUploadSession struct {
	MediaID     string                   `json:"media_id"`
	Deduped     bool                     `json:"deduped"`
	CompleteURL string                   `json:"complete_url"`
	Upload      mediaUploadSessionTarget `json:"upload"`
}

type mediaUploadSessionTarget struct {
	Method  string            `json:"method"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

func (c *Client) putFile(ctx context.Context, target mediaUploadSessionTarget, file *os.File, size int64) error {
	if target.URL == "" {
		return fmt.Errorf("media upload session did not include an upload URL")
	}
	u, err := url.Parse(target.URL)
	if err != nil {
		return fmt.Errorf("invalid media upload URL: %w", err)
	}
	baseURL, err := url.Parse(c.BaseURL)
	if err != nil {
		return fmt.Errorf("invalid API URL: %w", err)
	}
	if !u.IsAbs() {
		u = baseURL.ResolveReference(u)
	}
	if err := transport.ValidateURL(u); err != nil {
		return err
	}
	method := target.Method
	if method == "" {
		method = http.MethodPut
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), file)
	if err != nil {
		return fmt.Errorf("create media upload request: %w", err)
	}
	req.ContentLength = size
	for key, value := range target.Headers {
		req.Header.Set(key, value)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", c.UserAgent)
	if c.Token != "" && strings.EqualFold(u.Scheme, baseURL.Scheme) && strings.EqualFold(u.Host, baseURL.Host) {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	// Large uploads can outlast the general API timeout. The request context
	// still cancels the transfer when the caller stops it.
	client := *c.HTTP
	client.Timeout = 0
	client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("media upload failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= http.StatusMultipleChoices {
		body, readErr := io.ReadAll(resp.Body)
		if readErr != nil {
			return fmt.Errorf("media upload failed: HTTP %d (read response: %w)", resp.StatusCode, readErr)
		}
		apiErr := &Error{StatusCode: resp.StatusCode}
		_ = json.Unmarshal(body, apiErr)
		if apiErr.Message == "" && apiErr.Detail == "" {
			apiErr.Message = strings.TrimSpace(string(body))
		}
		return apiErr
	}
	_, err = io.Copy(io.Discard, resp.Body)
	if err != nil {
		return fmt.Errorf("read media upload response: %w", err)
	}
	return nil
}

func (c *Client) DeleteMedia(ctx context.Context, mediaID string) error {
	return c.DeleteJSON(ctx, "/api/v1/media/"+url.PathEscape(mediaID), nil)
}

func (c *Client) UpdateMedia(ctx context.Context, mediaID, altText string) error {
	return c.PatchJSON(ctx, "/api/v1/media/"+url.PathEscape(mediaID), map[string]string{"alt_text": altText}, nil)
}

func (c *Client) GetMediaStorage(ctx context.Context, workspaceID string) (*MediaStorage, error) {
	v := url.Values{}
	v.Set("workspace_id", workspaceID)
	return doJSON[MediaStorage](ctx, c, http.MethodGet, "/api/v1/media/storage?"+v.Encode(), nil)
}

func (c *Client) GetMediaUsage(ctx context.Context, mediaID string) (*MediaUsage, error) {
	return doJSON[MediaUsage](ctx, c, http.MethodGet, "/api/v1/media/"+url.PathEscape(mediaID)+"/usage", nil)
}

type PrepareMediaImageInput struct {
	AccountID     string         `json:"account_id"`
	OutputProfile string         `json:"output_profile"`
	Settings      map[string]any `json:"settings,omitempty"`
	AltText       *string        `json:"alt_text,omitempty"`
}
type PreparedMediaImage struct {
	Media  MediaUploadResult `json:"media"`
	Status string            `json:"status"`
}

func (c *Client) PrepareMediaImage(ctx context.Context, id string, input PrepareMediaImageInput) (*PreparedMediaImage, error) {
	var result PreparedMediaImage
	err := c.PostJSON(ctx, "/api/v1/media/"+url.PathEscape(id)+"/prepare-image", input, &result)
	return &result, err
}

type MediaUploadResult struct {
	ID                 string `json:"id"`
	MimeType           string `json:"mime_type"`
	URL                string `json:"url"`
	Size               int64  `json:"size"`
	Deduped            bool   `json:"deduped"`
	AltText            string `json:"alt_text"`
	OriginalFilename   string `json:"original_filename"`
	Source             string `json:"source"`
	AssetKind          string `json:"asset_kind"`
	RetentionClass     string `json:"retention_class"`
	ParentMediaID      string `json:"parent_media_id,omitempty"`
	DesignDocumentID   string `json:"design_document_id,omitempty"`
	DesignPageID       string `json:"design_page_id,omitempty"`
	ProcessingStatus   string `json:"processing_status"`
	ProcessingProgress int    `json:"processing_progress"`
	AnalysisStatus     string `json:"analysis_status"`
	AnalysisError      string `json:"analysis_error,omitempty"`
	PosterThumbnailURL string `json:"poster_thumbnail_url,omitempty"`
}
