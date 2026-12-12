package zernio

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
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

func validate(network string, req *platform.PublishRequest, media []platform.UploadMediaRequest) error {
	if len(media) > 1 || len(req.Media) > len(media) || len(req.PlatformMediaIDs) != 0 || req.ReplyToID != "" ||
		len(req.MediaSettings) > len(media) || (len(req.MediaSettings) == 1 && hasMediaSettings(req.MediaSettings[0])) || len(req.MediaAltTexts) > len(media) {
		return errUnsupported
	}
	if !settingsMatch(req) {
		return errUnsupported
	}
	var items []capabilities.MediaItem
	if len(media) == 1 {
		file := media[0]
		if !supportedFile(file) {
			return errUnsupported
		}
		item := capabilities.MediaItem{MimeType: file.MimeType, Size: file.Size, Width: file.Width, Height: file.Height, DurationMS: file.DurationMS, AnalysisStatus: "ready"}
		if len(req.MediaAltTexts) == 1 {
			item.AltText = req.MediaAltTexts[0]
		}
		items = append(items, item)
	}
	r := models.Rendition{Platform: network, Profile: req.Profile, OutputProfile: req.OutputProfile}
	for _, issue := range capabilities.ValidateZernioSegment(r, 1, req.Content, req.Title, req.Description, items, req.Settings) {
		if issue.Severity == "error" {
			return errUnsupported
		}
	}
	return nil
}

func (p *publisher) upload(ctx context.Context, key string, file platform.UploadMediaRequest) (string, error) {
	if file.BeforeWrite != nil {
		if err := file.BeforeWrite(ctx); err != nil {
			return "", err
		}
	}
	payload := map[string]any{
		"filename":    strings.Replace(file.MimeType, "/", ".", 1),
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
	if err := validate(p.network, req, media); err != nil {
		return platform.PublishResult{}, err
	}
	body, err := p.postBody(ctx, req, media)
	if err != nil {
		return platform.PublishResult{}, err
	}
	if len(media) == 1 {
		mediaURL, err := p.upload(ctx, req.IdempotencyKey, media[0])
		if err != nil {
			return platform.PublishResult{}, err
		}
		kind, _, _ := strings.Cut(media[0].MimeType, "/")
		item := map[string]string{"type": kind, "url": mediaURL}
		if len(req.MediaAltTexts) == 1 && req.MediaAltTexts[0] != "" {
			item["altText"] = req.MediaAltTexts[0]
		}
		body["mediaItems"] = []map[string]string{item}
	}
	return p.submit(ctx, req, body)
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
				unknown.SubmissionState = platform.PublishSubmissionRejected
			}
			return unknown, err
		}
	}
	ref := postReference(location, created.ID)
	if ref == "" || strings.Contains(ref, p.key) {
		return unknown, errResponse
	}
	result := pending(ref)
	// An accepted but failed post must be finalized by reconciliation. The
	// write service treats an initial rejection as safe to submit again.
	if outcome, _ := p.outcome(created, ref); outcome.SubmissionState == platform.PublishSubmissionAccepted {
		result = outcome
	}
	return result, req.Checkpoint(result)
}
