package platform

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
)

// Choose the transfer method before entering the write fence. A failed
// upload might have published, so it must never fall back to a URL.
type facebookMedia struct {
	video  bool
	upload *UploadMediaRequest
	url    string
}

func facebookPublishMedia(req *PublishRequest, uploads []UploadMediaRequest) ([]facebookMedia, error) {
	if req == nil {
		return nil, errors.New("missing Facebook publish request")
	}
	if req.ReplyToID != "" {
		return nil, nil
	}
	count := len(uploads)
	if count == 0 {
		count = len(req.PlatformMediaIDs)
	}
	if facebookIsStory(req) && count != 1 {
		return nil, errors.New("facebook stories require exactly one media item per rendition")
	}
	if len(uploads) == 0 {
		return facebookHostedMedia(req)
	}
	if len(req.Media) != 0 && len(req.Media) != count {
		return nil, errors.New("facebook media count does not match the uploads")
	}
	media := make([]facebookMedia, count)
	for i := range uploads {
		file := &uploads[i]
		if file.Reader == nil || file.Size <= 0 {
			return nil, errors.New("facebook uploads require a readable file with a known size")
		}
		video := isVideoMime(file.MimeType)
		if !strings.HasPrefix(file.MimeType, "image/") && (!video || count != 1) {
			return nil, errors.New("facebook requires photos or a single video")
		}
		media[i] = facebookMedia{upload: file, video: video}
	}
	return media, nil
}

func facebookHostedMedia(req *PublishRequest) ([]facebookMedia, error) {
	if len(req.Media) != len(req.PlatformMediaIDs) {
		return nil, errors.New("facebook media publishing requires media metadata and a source for each file")
	}
	media := make([]facebookMedia, len(req.Media))
	for i, raw := range req.PlatformMediaIDs {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
			return nil, errors.New("facebook hosted media requires a public HTTPS URL")
		}
		media[i] = facebookMedia{url: raw, video: isVideoMime(req.Media[i].MimeType)}
	}
	return media, nil
}

// Page photos and videos accept a multipart source. Buffer only the form
// envelope so even large videos stream with an exact Content-Length.
// https://developers.facebook.com/docs/graph-api/reference/page/videos/
func (m facebookMedia) post(ctx context.Context, endpoint, urlField string, fields map[string]string) ([]byte, error) {
	if m.upload == nil {
		fields[urlField] = m.url
		return DoFormURLEncoded(ctx, http.MethodPost, endpoint, fields, nil)
	}
	var envelope bytes.Buffer
	writer := multipart.NewWriter(&envelope)
	for k, v := range fields {
		if err := writer.WriteField(k, v); err != nil {
			return nil, err
		}
	}
	filename := filepath.Base(m.upload.Filename)
	if filename == "." || strings.ContainsAny(filename, "\r\n") {
		filename = "media"
	}
	if _, err := writer.CreateFormFile("source", filename); err != nil {
		return nil, err
	}
	split := envelope.Len()
	if err := writer.Close(); err != nil {
		return nil, err
	}
	data := envelope.Bytes()
	body := io.MultiReader(bytes.NewReader(data[:split]), io.LimitReader(m.upload.Reader, m.upload.Size), bytes.NewReader(data[split:]))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, body)
	if err != nil {
		return nil, fmt.Errorf("creating Facebook upload: %w", err)
	}
	req.ContentLength = int64(len(data)) + m.upload.Size
	req.Header.Set(headerContentType, writer.FormDataContentType())
	return doFacebookUpload(req)
}
