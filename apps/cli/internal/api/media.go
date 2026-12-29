package api

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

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
	RetentionClass     string   `json:"retention_class,omitempty"`
	LastUsedAt         string   `json:"last_used_at,omitempty"`
	TrashedAt          string   `json:"trashed_at,omitempty"`
	PurgeAfter         string   `json:"purge_after,omitempty"`
	TrashReason        string   `json:"trash_reason,omitempty"`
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

type ListMediaInput struct {
	WorkspaceID string
	Limit       int
	Offset      int
	Filter      string
	Sort        string
	Search      string
	Type        string
	Source      string
	AssetKind   string
	Lifecycle   string
	Aspect      string
	TagID       string
	TagIDs      string
	Untagged    bool
	MinWidth    int
	MinHeight   int
	MaxWidth    int
	MaxHeight   int
	DateFrom    string
	DateTo      string
}

func (c *Client) ListMedia(ctx context.Context, workspaceID string, limit int) ([]MediaListItem, error) {
	page, err := c.ListMediaPage(ctx, ListMediaInput{WorkspaceID: workspaceID, Limit: limit})
	if err != nil {
		return nil, err
	}
	return page.Items, nil
}

func (c *Client) ListMediaPage(ctx context.Context, in ListMediaInput) (*Page[MediaListItem], error) {
	v := listQuery(in.Limit, in.Offset, map[string]string{
		"workspace_id": in.WorkspaceID,
		"filter":       in.Filter,
		"sort":         in.Sort,
		"search":       in.Search,
		"type":         in.Type,
		"source":       in.Source,
		"asset_kind":   in.AssetKind,
		"lifecycle":    in.Lifecycle,
		"aspect":       in.Aspect,
		"tag_id":       in.TagID,
		"tag_ids":      in.TagIDs,
		"date_from":    in.DateFrom,
		"date_to":      in.DateTo,
	})
	if in.Untagged {
		v.Set("untagged", "true")
	}
	for key, n := range map[string]int{
		"min_width": in.MinWidth, "max_width": in.MaxWidth,
		"min_height": in.MinHeight, "max_height": in.MaxHeight,
	} {
		if n != 0 {
			v.Set(key, strconv.Itoa(n))
		}
	}
	var out struct {
		Media []MediaListItem `json:"media"`
		Total int             `json:"total"`
	}
	if err := c.GetJSON(ctx, "/api/v1/media?"+v.Encode(), &out); err != nil {
		return nil, err
	}
	page := &Page[MediaListItem]{Items: out.Media, Total: &out.Total, Limit: in.Limit, Offset: &in.Offset}
	if next := in.Offset + len(out.Media); len(out.Media) > 0 && next < out.Total {
		page.HasMore = true
		page.NextOffset = next
	}
	return page, nil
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
		"workspace_id":     workspaceID,
		"filename":         filepath.Base(filePath),
		"mime_type":        mimeType,
		"size":             info.Size(),
		"alt_text":         altText,
		"accept_multipart": true,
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
	if session.Upload.Mode == "multipart" {
		if err := c.uploadMultipart(ctx, workspaceID, session.Upload, f, info.Size()); err != nil {
			return nil, err
		}
	} else if err := c.putFile(ctx, session.Upload, f, info.Size()); err != nil {
		return nil, err
	}
	return c.completeUpload(ctx, session.CompleteURL, workspaceID)
}

// The server answers 202 while a background job verifies a large upload.
var (
	completePendingTimeout  = 20 * time.Minute
	completePendingMaxDelay = time.Minute
)

const completePendingDefaultDelay = 2 * time.Second

// completeUpload finishes a direct upload, calling complete again after
// Retry-After while the server is still verifying it.
func (c *Client) completeUpload(ctx context.Context, completeURL, workspaceID string) (*Media, error) {
	deadline := time.Now().Add(completePendingTimeout)
	body := map[string]any{"workspace_id": workspaceID, "accept_pending": true}
	for {
		var media Media
		meta, err := c.send(ctx, http.MethodPost, completeURL, body, &media)
		if err != nil {
			return nil, err
		}
		if meta.StatusCode != http.StatusAccepted {
			return &media, nil
		}
		if !time.Now().Before(deadline) {
			return nil, errors.New("the upload is still being verified; try again in a few minutes")
		}
		timer := time.NewTimer(completePendingDelay(meta.Header.Get("Retry-After")))
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
		}
	}
}

func completePendingDelay(header string) time.Duration {
	delay := completePendingDefaultDelay
	if seconds, err := strconv.Atoi(strings.TrimSpace(header)); err == nil && seconds > 0 {
		if int64(seconds) > int64(completePendingMaxDelay/time.Second) {
			return completePendingMaxDelay
		}
		delay = time.Duration(seconds) * time.Second
	}
	return min(delay, completePendingMaxDelay)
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
	// Mode is "single" or "multipart"; empty means "single" (older servers).
	Mode      string                `json:"mode"`
	Multipart *mediaMultipartTarget `json:"multipart"`
}

type mediaMultipartTarget struct {
	PartSize           int64  `json:"part_size"`
	PartCount          int    `json:"part_count"`
	PartsURL           string `json:"parts_url"`
	AbortURL           string `json:"abort_url"`
	MaxPartsPerRequest int    `json:"max_parts_per_request"`
}

func (c *Client) putFile(ctx context.Context, target mediaUploadSessionTarget, file *os.File, size int64) error {
	if target.URL == "" {
		return fmt.Errorf("media upload session did not include an upload URL")
	}
	return c.putBody(ctx, target.Method, target.URL, target.Headers, file, size)
}

// putBody sends exactly size bytes from body. Relative URLs and URLs on the
// API origin carry the bearer token; presigned storage URLs never do.
func (c *Client) putBody(ctx context.Context, method, rawURL string, headers map[string]string, body io.Reader, size int64) error {
	u, err := url.Parse(rawURL)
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
	if method == "" {
		method = http.MethodPut
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), body)
	if err != nil {
		return fmt.Errorf("create media upload request: %w", err)
	}
	req.ContentLength = size
	for key, value := range headers {
		if strings.EqualFold(key, "Host") || strings.EqualFold(key, "Content-Length") {
			continue
		}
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
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		respBody, readErr := transport.ReadResponse(resp)
		if readErr != nil {
			return fmt.Errorf("media upload failed: HTTP %d (read response: %w)", resp.StatusCode, readErr)
		}
		return responseError(resp.StatusCode, respBody)
	}
	_, err = io.Copy(io.Discard, resp.Body)
	if err != nil {
		return fmt.Errorf("read media upload response: %w", err)
	}
	return nil
}

const (
	multipartConcurrency = 4
	multipartRetries     = 3
)

// multipartBackoff is the first retry delay; it doubles per retry.
var multipartBackoff = 500 * time.Millisecond

type signedPart struct {
	PartNumber int               `json:"part_number"`
	Method     string            `json:"method"`
	URL        string            `json:"url"`
	Headers    map[string]string `json:"headers"`
}

// partSigner signs part URLs lazily in batches and caches them.
type partSigner struct {
	c           *Client
	workspaceID string
	mp          *mediaMultipartTarget
	mu          sync.Mutex
	cache       map[int]signedPart
}

func (s *partSigner) get(ctx context.Context, n int, refresh bool) (signedPart, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !refresh {
		if p, ok := s.cache[n]; ok {
			return p, nil
		}
	}
	numbers := []int{n}
	if !refresh {
		for i := n + 1; i < n+s.mp.MaxPartsPerRequest && i <= s.mp.PartCount; i++ {
			if _, ok := s.cache[i]; !ok {
				numbers = append(numbers, i)
			}
		}
	}
	var out struct {
		Parts []signedPart `json:"parts"`
	}
	if err := s.c.PostJSON(ctx, s.mp.PartsURL, map[string]any{
		"workspace_id": s.workspaceID,
		"part_numbers": numbers,
	}, &out); err != nil {
		return signedPart{}, err
	}
	for _, p := range out.Parts {
		s.cache[p.PartNumber] = p
	}
	p, ok := s.cache[n]
	if !ok {
		return signedPart{}, fmt.Errorf("media upload part %d was not signed", n)
	}
	return p, nil
}

func (c *Client) uploadMultipart(ctx context.Context, workspaceID string, target mediaUploadSessionTarget, file *os.File, size int64) error {
	mp := target.Multipart
	if mp == nil || mp.PartSize <= 0 || mp.PartCount <= 0 || mp.PartsURL == "" || mp.AbortURL == "" || mp.MaxPartsPerRequest <= 0 {
		return fmt.Errorf("media upload session returned an invalid multipart target")
	}
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	signer := &partSigner{c: c, workspaceID: workspaceID, mp: mp, cache: map[int]signedPart{}}

	var (
		errMu    sync.Mutex
		firstErr error
		sent     int64
	)
	fail := func(err error) {
		errMu.Lock()
		if firstErr == nil {
			firstErr = err
			cancel()
		}
		errMu.Unlock()
	}
	jobs := make(chan int)
	var wg sync.WaitGroup
	for range multipartConcurrency {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for n := range jobs {
				offset := int64(n-1) * mp.PartSize
				length := min(mp.PartSize, size-offset)
				if err := c.uploadPart(runCtx, signer, n, file, offset, length); err != nil {
					fail(err)
					continue
				}
				if c.UploadProgress != nil {
					errMu.Lock()
					sent += length
					c.UploadProgress(sent, size)
					errMu.Unlock()
				}
			}
		}()
	}
feed:
	for n := 1; n <= mp.PartCount; n++ {
		select {
		case jobs <- n:
		case <-runCtx.Done():
			break feed
		}
	}
	close(jobs)
	wg.Wait()

	if firstErr == nil {
		firstErr = ctx.Err()
	}
	if firstErr != nil {
		abortCtx, abortCancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer abortCancel()
		_ = c.PostJSON(abortCtx, mp.AbortURL, map[string]string{"workspace_id": workspaceID}, nil)
		return firstErr
	}
	return nil
}

func (c *Client) uploadPart(ctx context.Context, signer *partSigner, n int, file *os.File, offset, length int64) error {
	refresh := false
	var lastErr error
	for attempt := 0; attempt <= multipartRetries; attempt++ {
		if attempt > 0 && !refresh {
			delay := multipartBackoff << (attempt - 1)
			select {
			case <-time.After(delay):
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		part, err := signer.get(ctx, n, refresh)
		refresh = false
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if !retryablePartError(err) {
				return err
			}
			lastErr = err
			continue
		}
		err = c.putBody(ctx, part.Method, part.URL, part.Headers, io.NewSectionReader(file, offset, length), length)
		if err == nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var apiErr *Error
		if errors.As(err, &apiErr) && apiErr.StatusCode == http.StatusForbidden {
			refresh = true
			lastErr = err
			continue
		}
		if !retryablePartError(err) {
			return err
		}
		lastErr = err
	}
	return lastErr
}

// retryablePartError reports network failures, 408, 429 and 5xx.
func retryablePartError(err error) bool {
	var apiErr *Error
	if errors.As(err, &apiErr) {
		return apiErr.StatusCode == http.StatusRequestTimeout || apiErr.StatusCode == http.StatusTooManyRequests || apiErr.StatusCode >= 500
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return true
	}
	return strings.Contains(err.Error(), "request failed") || strings.Contains(err.Error(), "media upload failed")
}

func (c *Client) DeleteMedia(ctx context.Context, mediaID string) error {
	return c.DeleteJSON(ctx, "/api/v1/media/"+url.PathEscape(mediaID), nil)
}

func (c *Client) UpdateMedia(ctx context.Context, mediaID, altText string) error {
	return c.do(ctx, http.MethodPatch, "/api/v1/media/"+url.PathEscape(mediaID), map[string]string{"alt_text": altText}, nil)
}

func (c *Client) GetMediaStorage(ctx context.Context, workspaceID string) (*MediaStorage, error) {
	return doJSON[MediaStorage](ctx, c, http.MethodGet, "/api/v1/media/storage?workspace_id="+url.QueryEscape(workspaceID), nil)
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
