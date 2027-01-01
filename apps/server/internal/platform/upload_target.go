package platform

import (
	"fmt"
	"net/url"
	"strings"
)

// uploadTarget is a provider-returned upload URL verified to use HTTPS, carry
// no userinfo credentials, and point to a host permitted for that provider.
// Only the constructors in this file populate uploadTarget; upload senders
// accept uploadTarget instead of raw strings so unchecked URLs cannot reach
// credential-bearing requests.
type uploadTarget struct {
	raw string
}

func (u uploadTarget) String() string { return u.raw }

func parseUploadTarget(raw, provider string, allowHost func(host string) bool) (uploadTarget, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return uploadTarget{}, fmt.Errorf("%s returned an empty upload URL", provider)
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed == nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Hostname() == "" {
		return uploadTarget{}, fmt.Errorf("%s returned an invalid upload URL", provider)
	}
	if parsed.Port() != "" {
		return uploadTarget{}, fmt.Errorf("%s returned an upload URL with an unexpected port", provider)
	}
	host := strings.ToLower(parsed.Hostname())
	if !allowHost(host) {
		return uploadTarget{}, fmt.Errorf("%s returned an untrusted upload host", provider)
	}
	return uploadTarget{raw: parsed.String()}, nil
}

func hostMatchesDomain(host, domain string) bool {
	return host == domain || strings.HasSuffix(host, "."+domain)
}

// parseLinkedInUploadTarget verifies a LinkedIn initializeUpload target.
// Microsoft Learn documents uploadUrl examples under www.linkedin.com/dms-uploads/
// and api.linkedin.com/mediaUpload/ without publishing a closed list of upload
// subdomains, so the linkedin.com registrable domain is permitted.
// Sources:
//   - https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api
//   - https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api
//   - https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/documents-api
func parseLinkedInUploadTarget(raw string) (uploadTarget, error) {
	return parseUploadTarget(raw, "linkedin", func(host string) bool {
		return hostMatchesDomain(host, "linkedin.com")
	})
}

// parseYouTubeUploadTarget verifies a YouTube resumable upload session URI
// returned in the Location header.
// YouTube Data API v3 initiates resumable uploads at https://www.googleapis.com/upload/youtube/v3
// and returns session URIs on www.googleapis.com (or youtube.googleapis.com).
// Sources:
//   - https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
//   - apps/server/internal/platform/youtube_test.go
func parseYouTubeUploadTarget(raw string) (uploadTarget, error) {
	return parseUploadTarget(raw, "youtube", func(host string) bool {
		return host == "www.googleapis.com" || host == "youtube.googleapis.com"
	})
}

// parsePeerTubeUploadTarget resolves a PeerTube resumable upload Location
// header against the connected instance URL and requires it to match the
// connected instance's scheme, host, and port.
func parsePeerTubeUploadTarget(instanceURL, location string) (uploadTarget, error) {
	instance, err := parsePeerTubeOrigin(instanceURL)
	if err != nil {
		return uploadTarget{}, fmt.Errorf("peertube instance URL must be a valid HTTP or HTTPS origin")
	}
	parsed, err := resolvePeerTubeUploadURL(instance, location)
	if err != nil {
		return uploadTarget{}, err
	}
	if !sameUploadOrigin(instance, parsed) {
		return uploadTarget{}, fmt.Errorf("peertube server sends uploads to another address; connect the account with that address")
	}
	return uploadTarget{raw: parsed.String()}, nil
}

func parsePeerTubeOrigin(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed == nil || parsed.User != nil || parsed.Hostname() == "" {
		return nil, fmt.Errorf("invalid origin")
	}
	if !strings.EqualFold(parsed.Scheme, "https") && !strings.EqualFold(parsed.Scheme, "http") {
		return nil, fmt.Errorf("invalid origin")
	}
	return parsed, nil
}

func resolvePeerTubeUploadURL(instance *url.URL, location string) (*url.URL, error) {
	trimmed := strings.TrimSpace(location)
	if trimmed == "" {
		return nil, fmt.Errorf("peertube returned an empty upload URL")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed == nil {
		return nil, fmt.Errorf("peertube returned an invalid upload URL")
	}
	if parsed.Scheme == "" && parsed.Host == "" && !strings.HasPrefix(trimmed, "/") {
		parsed, err = url.Parse("/" + trimmed)
		if err != nil {
			return nil, fmt.Errorf("peertube returned an invalid upload URL")
		}
	}
	parsed = instance.ResolveReference(parsed)
	if parsed.User != nil || parsed.Hostname() == "" {
		return nil, fmt.Errorf("peertube returned an invalid upload URL")
	}
	if !strings.EqualFold(parsed.Scheme, "https") && !strings.EqualFold(parsed.Scheme, "http") {
		return nil, fmt.Errorf("peertube returned an invalid upload URL")
	}
	return parsed, nil
}

func sameUploadOrigin(a, b *url.URL) bool {
	return strings.EqualFold(a.Scheme, b.Scheme) &&
		strings.EqualFold(a.Hostname(), b.Hostname()) &&
		uploadTargetEffectivePort(a) == uploadTargetEffectivePort(b)
}

// parseFacebookUploadTarget verifies a Meta rupload upload_url.
// Sources:
//   - https://developers.facebook.com/docs/video-api/guides/reels-publishing/
//   - https://developers.facebook.com/docs/page-stories-api/
//   - apps/server/internal/platform/facebook_test.go
func parseFacebookUploadTarget(raw string) (uploadTarget, error) {
	return parseUploadTarget(raw, "facebook", func(host string) bool {
		return host == facebookRuploadHost
	})
}

// parsePinterestUploadTarget verifies a Pinterest v5 media registration S3 upload_url.
// Sources:
//   - https://developers.pinterest.com/docs/api/v5/media-create
//   - apps/server/internal/platform/pinterest_test.go
func parsePinterestUploadTarget(raw string) (uploadTarget, error) {
	return parseUploadTarget(raw, "pinterest", func(host string) bool {
		return host == "s3.amazonaws.com" ||
			strings.HasSuffix(host, ".s3.amazonaws.com") ||
			strings.HasSuffix(host, ".s3-accelerate.amazonaws.com")
	})
}

// parseTikTokUploadTarget verifies a TikTok Content Posting API upload_url.
// TikTok's Media Transfer Guide documents open-upload.tiktokapis.com; allowing
// the tiktokapis.com registrable domain accepts regional upload hosts while
// blocking foreign origins.
// Sources:
//   - https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide
//   - apps/server/internal/platform/tiktok_test.go
func parseTikTokUploadTarget(raw string) (uploadTarget, error) {
	return parseUploadTarget(raw, "tiktok", func(host string) bool {
		return hostMatchesDomain(host, "tiktokapis.com")
	})
}

func uploadTargetEffectivePort(u *url.URL) string {
	if port := u.Port(); port != "" {
		return port
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		return "443"
	case "http":
		return "80"
	default:
		return ""
	}
}
