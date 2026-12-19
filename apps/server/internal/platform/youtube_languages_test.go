package platform

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestYouTubeResumesTranslationAndCaptionWritesOnOneVideo(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	var uploads, updates, inserts, reads, checks int
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case r.URL.Path == "/upload/youtube/v3/videos":
			uploads++
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.Contains(t, string(body), `"defaultLanguage":"en"`)
			response := jsonResponse(r, "{}")
			response.Header.Set("Location", "https://www.googleapis.com/upload/youtube/v3/videos/session")
			return response, nil
		case r.URL.Path == "/upload/youtube/v3/videos/session":
			return jsonResponseWithStatus(r, http.StatusCreated, `{"id":"video-id"}`), nil
		case r.URL.Path == "/youtube/v3/videos" && r.URL.Query().Get("part") == "localizations":
			if r.Method == http.MethodGet {
				require.Equal(t, "video-id", r.URL.Query().Get("id"))
				reads++
				if reads == 1 {
					return jsonResponse(r, `{"items":[{"id":"video-id","localizations":{"de":{"title":"Hallo"},"fr":{"title":"Avant","description":"Préservé"}}}]}`), nil
				}
				return jsonResponse(r, `{"items":[{"id":"video-id","localizations":{"de":{"title":"Hallo"},"fr":{"title":"Bonjour","description":"Préservé"}}}]}`), nil
			}
			updates++
			require.Equal(t, http.MethodPut, r.Method)
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.JSONEq(t, `{"id":"video-id","localizations":{"de":{"title":"Hallo"},"fr":{"title":"Bonjour","description":"Préservé"}}}`, string(body))
			return nil, errors.New("translation response lost")
		case r.URL.Path == "/youtube/v3/captions":
			checks++
			if checks == 1 {
				return jsonResponse(r, `{"items":[]}`), nil
			}
			return jsonResponse(r, `{"items":[{"snippet":{"language":"pt-BR","name":"Português","trackKind":"standard"}},{"snippet":{"language":"es","name":"Español","trackKind":"ASR"}}]}`), nil
		case r.URL.Path == "/upload/youtube/v3/captions":
			inserts++
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.NotContains(t, string(body), "trackKind")
			if inserts == 1 {
				require.Contains(t, string(body), `"language":"pt-BR"`)
				require.Contains(t, string(body), `"name":"Português"`)
				require.Contains(t, string(body), "Olá")
				return nil, errors.New("caption response lost")
			}
			require.Contains(t, string(body), `"language":"es"`)
			require.Contains(t, string(body), "Hola")
			return jsonResponse(r, `{"id":"es-id"}`), nil
		case r.URL.Path == "/youtube/v3/videos":
			return jsonResponse(r, `{"items":[{"id":"video-id","processingDetails":{"processingStatus":"succeeded"},"status":{"uploadStatus":"processed"}}]}`), nil
		default:
			t.Fatalf("unexpected request %s %s", r.Method, r.URL)
		}
		return nil, nil
	})}
	var settings map[string]any
	require.NoError(t, json.Unmarshal([]byte(`{"category_id":"22","privacy":"private","default_language":"en","localizations":{"fr":{"title":"Bonjour"}},"caption_tracks":[{"media_id":"a","language_code":"pt_BR","name":" Português "},{"media_id":"b","language_code":"es","name":"Español"}]}`), &settings))
	file := func(text string) CaptionFile {
		return CaptionFile{MimeType: "text/vtt", Size: int64(len(text)), Open: func() (io.ReadCloser, error) { return io.NopCloser(strings.NewReader(text)), nil }}
	}
	req := UploadMediaRequest{
		Title: "Welcome", Size: 5, MimeType: "video/mp4", Settings: settings,
		OpenReaderAt: func(offset int64) (io.ReadCloser, error) {
			return io.NopCloser(strings.NewReader("video"[offset:])), nil
		},
		CaptionFiles: map[string]CaptionFile{"a": file("Olá"), "b": file("Hola")},
	}
	adapter := NewYouTubeAdapter("client", "secret", "https://app.example/callback")
	state := ResumableMediaUploadState{}
	upload := func() (string, error) {
		return adapter.UploadMediaResumable(context.Background(), "token", "channel", req, state, func(next ResumableMediaUploadState) error { state = next; return nil })
	}
	_, err := upload()
	require.ErrorContains(t, err, "translation response lost")
	require.Equal(t, "video-id", state.ProviderMediaID)
	_, err = upload()
	require.ErrorContains(t, err, "caption response lost")
	id, err := upload()
	require.NoError(t, err)
	require.Equal(t, "video-id", id)
	require.Equal(t, 1, uploads)
	require.Equal(t, 1, updates)
	require.Equal(t, 2, inserts)
	require.Equal(t, 2, checks)
	require.Equal(t, 2, reads)
}
