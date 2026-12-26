package platform

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// countingSource is a stored file that says how much of it was read.
type countingSource struct {
	content string
	read    int
}

func (s *countingSource) open(offset int64) (io.ReadCloser, error) {
	return io.NopCloser(io.TeeReader(strings.NewReader(s.content[offset:]), s)), nil
}

func (s *countingSource) Write(p []byte) (int, error) {
	s.read += len(p)
	return len(p), nil
}

func (s *countingSource) request(mime string) UploadMediaRequest {
	return UploadMediaRequest{
		MimeType: mime, Size: int64(len(s.content)), OpenReaderAt: s.open,
		BeforeWrite: func(context.Context) error { return nil },
	}
}

func stubProvider(t *testing.T, respond func(*http.Request) (*http.Response, error)) {
	t.Helper()
	old := httpClient
	t.Cleanup(func() { httpClient = old })
	httpClient = &http.Client{Transport: roundTripFunc(respond)}
}

func TestLinkedInVideoIsReadOnePartAtATime(t *testing.T) {
	video := &countingSource{content: "firstlast"}
	var sent []string
	stubProvider(t, func(r *http.Request) (*http.Response, error) {
		switch r.Method + " " + r.URL.String() {
		case "POST https://api.linkedin.com/rest/videos?action=initializeUpload":
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.Contains(t, string(body), `"fileSizeBytes":9`)
			return jsonResponse(r, `{"value":{"video":"urn:li:video:1","uploadToken":"","uploadInstructions":[
				{"uploadUrl":"https://uploads.linkedin.example/1","firstByte":0,"lastByte":4},
				{"uploadUrl":"https://uploads.linkedin.example/2","firstByte":5,"lastByte":8}]}}`), nil
		case "PUT https://uploads.linkedin.example/1", "PUT https://uploads.linkedin.example/2":
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			sent = append(sent, string(body))
			require.Equal(t, len(strings.Join(sent, "")), video.read, "a part must not wait for the rest of the file")
			response := jsonResponse(r, "")
			response.Header.Set("ETag", "part")
			return response, nil
		case "POST https://api.linkedin.com/rest/videos?action=finalizeUpload":
			return jsonResponse(r, "{}"), nil
		default:
			return jsonResponse(r, `{"status":"AVAILABLE"}`), nil
		}
	})
	id, err := NewLinkedInAdapter("", "", "", false).UploadMediaResumable(t.Context(), "token", "abc", video.request("video/mp4"), ResumableMediaUploadState{}, func(ResumableMediaUploadState) error { return nil })
	require.NoError(t, err)
	require.Equal(t, "urn:li:video:1", id)
	require.Equal(t, []string{"first", "last"}, sent)
}

func TestStoredFileIsSentWhileItIsRead(t *testing.T) {
	document := &countingSource{content: "a whole document"}
	var sent string
	stubProvider(t, func(r *http.Request) (*http.Response, error) {
		switch r.Method + " " + r.URL.String() {
		case "POST https://api.linkedin.com/rest/documents?action=initializeUpload":
			return jsonResponse(r, `{"value":{"document":"urn:li:document:1","uploadUrl":"https://uploads.linkedin.example/document"}}`), nil
		case "PUT https://uploads.linkedin.example/document":
			require.Zero(t, document.read, "the request starts before the file is read")
			require.EqualValues(t, len(document.content), r.ContentLength)
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			sent = string(body)
			again, err := r.GetBody()
			require.NoError(t, err)
			replay, err := io.ReadAll(again)
			require.NoError(t, err)
			require.Equal(t, sent, string(replay), "a dropped connection can start over")
			return jsonResponse(r, ""), nil
		default:
			return jsonResponse(r, `{"status":"AVAILABLE"}`), nil
		}
	})
	_, err := NewLinkedInAdapter("", "", "", false).UploadMediaResumable(t.Context(), "token", "abc", document.request("application/pdf"), ResumableMediaUploadState{}, func(ResumableMediaUploadState) error { return nil })
	require.NoError(t, err)
	require.Equal(t, document.content, sent)
}
