package zernio

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/mediastore"
)

// CredentialGuard rechecks the workspace binding after a potentially slow
// upload and invalidates only the key rejected by the API.
type CredentialGuard interface {
	CheckCurrent(context.Context) error
	Rejected(context.Context)
}

type publisher struct {
	client                    *Client
	key, network, destination string
	guard                     CredentialGuard
}

func (c *Client) Publisher(key, network, destinationID string, guard CredentialGuard) platform.Publisher {
	return &publisher{client: c, key: key, network: network, destination: destinationID, guard: guard}
}

func (p *publisher) checkAuthorization(ctx context.Context, err error) {
	if p.guard != nil && errors.Is(err, ErrUnauthorized) {
		p.guard.Rejected(ctx)
	}
}

func (p *publisher) Publish(ctx context.Context, _, _ string, req *platform.PublishRequest) (platform.PublishResult, error) {
	return p.PublishWithMedia(ctx, "", "", req, nil)
}

var errUnsupported = errors.New("this post uses a format or setting unavailable through Zernio")

// Keep the durable serialized request and its privacy controls in sync.
func settingsMatch(req *platform.PublishRequest) bool {
	if req.SettingsJSON == "" {
		return true
	}
	var parsed map[string]any
	if json.Unmarshal([]byte(req.SettingsJSON), &parsed) != nil {
		return false
	}
	return len(parsed) == 0 && len(req.Settings) == 0 || reflect.DeepEqual(parsed, req.Settings)
}

// A null reset is absent, just as in capabilities.ZernioSettingsIssues.
func hasMediaSettings(settings map[string]any) bool {
	for _, value := range settings {
		if value != nil {
			return true
		}
	}
	return false
}

func supportedFile(file platform.UploadMediaRequest) bool {
	return file.Reader != nil && file.Size > 0 && file.ThumbnailReader == nil && file.CaptionReader == nil && !hasMediaSettings(file.Settings)
}

// count is the number of posts sent in the same request.
func validate(network string, req *platform.PublishRequest, media []platform.UploadMediaRequest, count int) error {
	if len(req.Media) > len(media) || len(req.PlatformMediaIDs) != 0 || req.ReplyToID != "" ||
		len(req.MediaSettings) > len(media) || len(req.MediaAltTexts) > len(media) {
		return errUnsupported
	}
	for _, ms := range req.MediaSettings {
		if hasMediaSettings(ms) {
			return errUnsupported
		}
	}
	if !settingsMatch(req) {
		return errUnsupported
	}
	items := make([]capabilities.MediaItem, 0, len(media))
	for i, file := range media {
		if !supportedFile(file) {
			return errUnsupported
		}
		item := capabilities.MediaItem{MimeType: file.MimeType, Size: file.Size, Width: file.Width, Height: file.Height, DurationMS: file.DurationMS, AnalysisStatus: "ready"}
		if i < len(req.MediaAltTexts) {
			item.AltText = req.MediaAltTexts[i]
		}
		items = append(items, item)
	}
	r := models.Rendition{Platform: network, Profile: req.Profile, OutputProfile: req.OutputProfile}
	for _, issue := range capabilities.ValidateZernioSegment(r, count, req.Content, req.Title, req.Description, items, req.Settings) {
		if issue.Severity == "error" {
			return errUnsupported
		}
	}
	return nil
}

func uploadFilename(mimeType string) string {
	switch mimeType {
	case "application/pdf":
		return "document.pdf"
	case "application/msword":
		return "document.doc"
	case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
		return "document.docx"
	case "application/vnd.ms-powerpoint":
		return "document.ppt"
	case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
		return "document.pptx"
	default:
		return strings.Replace(mimeType, "/", ".", 1)
	}
}

func zernioMediaKind(mimeType string) string {
	switch {
	case mimeType == "image/gif":
		return "gif"
	case strings.HasPrefix(mimeType, "image/"):
		return "image"
	case strings.HasPrefix(mimeType, "video/"):
		return "video"
	default:
		return "document"
	}
}

func (p *publisher) upload(ctx context.Context, key string, file platform.UploadMediaRequest) (string, error) {
	if file.BeforeWrite != nil {
		if err := file.BeforeWrite(ctx); err != nil {
			return "", err
		}
	}
	payload := map[string]any{
		"filename":    uploadFilename(file.MimeType),
		"contentType": file.MimeType, "size": file.Size,
	}
	var upload struct{ ID, UploadURL string }
	if _, err := p.client.call(ctx, p.key, http.MethodPost, "/media/uploads", "upload-"+key, payload, &upload); err != nil {
		return "", err
	}
	if strings.Contains(upload.ID, p.key) || strings.Contains(upload.UploadURL, p.key) || !identifier.MatchString(upload.ID) || !p.client.publicURL(ctx, upload.UploadURL) {
		return "", errResponse
	}
	if err := p.putMedia(ctx, upload.UploadURL, file); err != nil {
		return "", err
	}
	var completed struct{ ID, Status, URL string }
	if _, err := p.client.call(ctx, p.key, http.MethodPost, "/media/uploads/"+upload.ID+"/complete", "", nil, &completed); err != nil {
		return "", err
	}
	if strings.Contains(completed.URL, p.key) || completed.ID != upload.ID || completed.Status != "completed" || !p.client.publicURL(ctx, completed.URL) {
		return "", errResponse
	}
	return completed.URL, nil
}

func (p *publisher) putMedia(ctx context.Context, target string, file platform.UploadMediaRequest) error {
	// The caller owns the stream. Never attach the API key to the storage PUT.
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, target, io.LimitReader(file.Reader, file.Size+1))
	if err != nil {
		return errResponse
	}
	req.ContentLength = file.Size
	req.Header.Set("Content-Type", file.MimeType)
	resp, err := p.client.http.Do(req)
	if errors.Is(err, mediastore.ErrObjectChanged) {
		return fmt.Errorf("%w: %w", errRequest, mediastore.ErrObjectChanged)
	}
	if err != nil {
		return errRequest
	}
	resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return errors.New("upload to Zernio storage failed")
	}
	return nil
}

func (p *publisher) PublishWithMedia(ctx context.Context, _, _ string, req *platform.PublishRequest, media []platform.UploadMediaRequest) (platform.PublishResult, error) {
	if req != nil && req.ResumeProviderReference != "" {
		return p.ReconcilePublish(ctx, "", "", req.ResumeProviderReference)
	}
	result, err := p.publish(ctx, req, media)
	p.checkAuthorization(ctx, err)
	return result, err
}

func (p *publisher) publish(ctx context.Context, req *platform.PublishRequest, media []platform.UploadMediaRequest) (platform.PublishResult, error) {
	if req == nil || !identifier.MatchString(p.destination) {
		return platform.PublishResult{}, errUnsupported
	}
	if req.ResumeProviderState != "" || req.ResumeExternalID != "" || !identifier.MatchString(req.IdempotencyKey) {
		return platform.PublishResult{}, errors.New("invalid Zernio publish operation")
	}
	if err := validate(p.network, req, media, 1); err != nil {
		return platform.PublishResult{}, err
	}
	body, err := p.postBody(ctx, req, media)
	if err != nil {
		return platform.PublishResult{}, err
	}
	if len(media) > 0 {
		uploadKey := func(i int) string {
			if len(media) == 1 {
				return req.IdempotencyKey
			}
			return fmt.Sprintf("%s-%d", req.IdempotencyKey, i)
		}
		if body["mediaItems"], err = p.uploadAll(ctx, uploadKey, req.MediaAltTexts, media); err != nil {
			return platform.PublishResult{}, err
		}
	}
	return p.submit(ctx, req, body)
}

// uploadAll uploads files in order. Each upload has its own idempotency key.
func (p *publisher) uploadAll(ctx context.Context, key func(int) string, altTexts []string, media []platform.UploadMediaRequest) ([]map[string]string, error) {
	items := make([]map[string]string, 0, len(media))
	for i, file := range media {
		mediaURL, err := p.upload(ctx, key(i), file)
		if err != nil {
			return nil, err
		}
		item := map[string]string{"type": zernioMediaKind(file.MimeType), "url": mediaURL}
		if i < len(altTexts) && altTexts[i] != "" {
			item["altText"] = altTexts[i]
		}
		items = append(items, item)
	}
	return items, nil
}

// PublishThread sends every post of a thread as v2 threadItems in one request.
// Zernio creates one post with one platform leg for the whole thread.
func (p *publisher) PublishThread(ctx context.Context, _, _ string, req *platform.PublishRequest, posts []platform.ThreadPost) (platform.PublishResult, error) {
	if req != nil && req.ResumeProviderReference != "" {
		return p.ReconcilePublish(ctx, "", "", req.ResumeProviderReference)
	}
	result, err := p.publishThread(ctx, req, posts)
	p.checkAuthorization(ctx, err)
	return result, err
}

func (p *publisher) publishThread(ctx context.Context, req *platform.PublishRequest, posts []platform.ThreadPost) (platform.PublishResult, error) {
	if err := p.validateThreadRequest(req, posts); err != nil {
		return platform.PublishResult{}, err
	}
	items, err := p.buildThreadItems(ctx, req.IdempotencyKey, posts)
	if err != nil {
		return platform.PublishResult{}, err
	}
	leg := map[string]any{
		"platform": remoteNetwork(p.network), "accountId": p.destination,
		"platformOptions": map[string]any{"threadItems": items},
	}
	// Zernio publishes only threadItems. The top-level content is kept for
	// display and search.
	body := map[string]any{"publishNow": true, "platforms": []map[string]any{leg}}
	if content := posts[0].Request.Content; content != "" {
		body["content"] = content
	}
	return p.submit(ctx, req, body)
}

func (p *publisher) validateThreadRequest(req *platform.PublishRequest, posts []platform.ThreadPost) error {
	if req == nil || len(posts) == 0 || req.Profile != models.ContentProfileThread || !identifier.MatchString(p.destination) {
		return errUnsupported
	}
	if req.ResumeProviderState != "" || req.ResumeExternalID != "" || !identifier.MatchString(req.IdempotencyKey) {
		return errors.New("invalid Zernio publish operation")
	}
	// Reject the whole thread before the first upload.
	for _, post := range posts {
		if post.Request == nil || post.Request.Profile != req.Profile || post.Request.OutputProfile != req.OutputProfile {
			return errUnsupported
		}
		if err := validate(p.network, post.Request, post.Media, len(posts)); err != nil {
			return err
		}
	}
	return nil
}

func (p *publisher) buildThreadItems(ctx context.Context, idempotencyKey string, posts []platform.ThreadPost) ([]map[string]any, error) {
	items := make([]map[string]any, 0, len(posts))
	for s, post := range posts {
		item := map[string]any{"content": post.Request.Content}
		if len(post.Media) > 0 {
			key := func(i int) string { return fmt.Sprintf("%s-s%d-%d", idempotencyKey, s, i) }
			media, err := p.uploadAll(ctx, key, post.Request.MediaAltTexts, post.Media)
			if err != nil {
				return nil, err
			}
			item["mediaItems"] = media
		}
		items = append(items, item)
	}
	return items, nil
}

func (p *publisher) submit(ctx context.Context, req *platform.PublishRequest, body map[string]any) (platform.PublishResult, error) {
	// A new upload can produce a different URL. Never replay a post, even
	// inside Zernio's idempotency window, without the original request body.
	unknown := platform.PublishResult{
		ProviderState: "submitting", SubmissionState: platform.PublishSubmissionUnknown,
		RetrySafety: platform.PublishRetryNever,
	}
	if p.guard != nil {
		if err := p.guard.CheckCurrent(ctx); err != nil {
			return platform.PublishResult{}, err
		}
	}
	if err := req.BeginWrite(unknown); err != nil {
		return platform.PublishResult{}, err
	}
	var created post
	location, err := p.client.call(ctx, p.key, http.MethodPost, "/posts", req.IdempotencyKey, body, &created)
	if err != nil {
		created = post{}
		if location == "" {
			if errors.Is(err, ErrUnauthorized) || errors.Is(err, ErrForbidden) {
				return platform.RefusedResult(unknown), err
			}
			return unknown, err
		}
	}
	ref := postReference(location, created.ID)
	if ref == "" || strings.Contains(ref, p.key) {
		return unknown, errResponse
	}
	result := pending(ref)
	// Zernio accepted this post. Save its reference first and let reconciliation
	// settle a failure it already reports.
	if outcome, _ := p.outcome(created, ref); outcome.SubmissionState == platform.PublishSubmissionAccepted {
		result = outcome
	}
	return result, req.Checkpoint(result)
}
