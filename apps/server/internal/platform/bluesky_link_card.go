package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/netguard"
)

const (
	// blueskyExternalThumbMaxBytes is app.bsky.embed.external's thumb maxSize.
	blueskyExternalThumbMaxBytes = 1_000_000
	// linkImageMaxBytes bounds the page image read before it is fitted.
	linkImageMaxBytes = 15 << 20
)

var errLinkImage = errors.New("link image is not a readable image")

// fetchLinkImageFunc and prepareBlueskyLinkThumbFunc are overridden in tests
// so they need neither the network nor the image worker.
var (
	fetchLinkImageFunc          = fetchLinkImage
	prepareBlueskyLinkThumbFunc = prepareBlueskyLinkThumb
)

// completeBlueskyLinkCard fills an external card the way the Bluesky app does
// when it unfurls a link: the page's title, description and image. Fields set
// on the variant win. A page or image that cannot be read leaves the card as it
// is, so the post still publishes.
func (b *BlueskyAdapter) completeBlueskyLinkCard(ctx context.Context, accessToken, workspaceID string, record map[string]interface{}) {
	embed, _ := record["embed"].(map[string]interface{})
	if embed == nil || embed[bskyRecordTypeField] != "app.bsky.embed.external" {
		return
	}
	external, _ := embed["external"].(map[string]interface{})
	uri, _ := external["uri"].(string)
	if external == nil || uri == "" {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	preview, err := fetchLinkPreviewFunc(ctx, uri)
	if err != nil {
		return
	}
	if title, _ := external["title"].(string); title == "" {
		external["title"] = preview.Title
	}
	if description, _ := external["description"].(string); description == "" {
		external["description"] = preview.Description
	}
	if _, hasThumb := external["thumb"]; hasThumb || preview.ImageURL == "" {
		return
	}
	if thumb, err := b.uploadLinkThumb(ctx, accessToken, workspaceID, preview.ImageURL); err == nil {
		external["thumb"] = thumb
	}
}

func (b *BlueskyAdapter) uploadLinkThumb(ctx context.Context, accessToken, workspaceID, imageURL string) (map[string]interface{}, error) {
	content, err := fetchLinkImageFunc(ctx, imageURL)
	if err != nil {
		return nil, err
	}
	thumb, mime, err := prepareBlueskyLinkThumbFunc(ctx, imageprepare.WorkspaceCaller(workspaceID), content)
	if err != nil {
		return nil, err
	}
	blobJSON, err := b.UploadMedia(ctx, accessToken, "", mime, bytes.NewReader(thumb))
	if err != nil {
		return nil, err
	}
	var blob map[string]interface{}
	if err := json.Unmarshal([]byte(blobJSON), &blob); err != nil {
		return nil, err
	}
	return blob, nil
}

// fetchLinkImage reads a page's preview image through the same SSRF guard as
// the page itself.
func fetchLinkImage(ctx context.Context, rawURL string) ([]byte, error) {
	parsed, err := parseLinkURL(ctx, rawURL)
	if err != nil {
		return nil, err
	}
	client := netguard.NewHTTPClient(10*time.Second, linkFetchPolicy())
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, netguard.SanitizeError(err)
	}
	req.Header.Set("Accept", "image/*")
	req.Header.Set("User-Agent", "OpenPostLinkPreview/1.0")
	resp, err := client.Do(req)
	if err != nil {
		return nil, netguard.SanitizeError(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || !strings.HasPrefix(resp.Header.Get("Content-Type"), "image/") {
		return nil, errLinkImage
	}
	content, err := bounded.Prefix(resp.Body, linkImageMaxBytes+1)
	if err != nil {
		return nil, err
	}
	if len(content) == 0 || len(content) > linkImageMaxBytes {
		return nil, errLinkImage
	}
	return content, nil
}

// prepareBlueskyLinkThumb decodes the untrusted image in the bounded worker and
// fits it under the thumb limit, as the Bluesky app compresses card images.
func prepareBlueskyLinkThumb(ctx context.Context, caller imageprepare.Caller, content []byte) ([]byte, string, error) {
	prepared, err := imageprepare.Prepare(ctx, caller, content, imageprepare.Limits{
		AllowedMIMEs: []string{"image/jpeg"},
		MaxSizeBytes: blueskyExternalThumbMaxBytes,
		MaxWidth:     2000,
		MaxHeight:    2000,
	})
	if err != nil {
		return nil, "", err
	}
	return prepared.Content, prepared.MIME, nil
}
