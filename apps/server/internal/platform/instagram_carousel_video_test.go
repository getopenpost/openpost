package platform

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestInstagramCarouselVideoMediaType(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	req := &PublishRequest{
		Content: "Caption", Profile: "carousel", OutputProfile: "instagram.carousel",
		Media:            []MediaItem{{MimeType: "image/jpeg"}, {MimeType: "video/mp4"}},
		PlatformMediaIDs: []string{"https://media.example/1.jpg", "https://media.example/2.mp4"},
	}
	var types []string
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.NoError(t, r.ParseForm())
		if strings.HasSuffix(r.URL.Path, "/media") {
			types = append(types, r.PostForm.Get("media_type"))
			return jsonResponse(r, fmt.Sprintf(`{"id":"container-%d"}`, len(types))), nil
		}
		if strings.HasSuffix(r.URL.Path, "/media_publish") {
			return jsonResponse(r, `{"id":"published"}`), nil
		}
		return jsonResponse(r, `{"status_code":"FINISHED"}`), nil
	})}
	_, err := NewInstagramAdapter("", "", "").Publish(t.Context(), "token", "ig", req)
	require.NoError(t, err)
	require.Equal(t, []string{"", "VIDEO", "CAROUSEL"}, types)
}
