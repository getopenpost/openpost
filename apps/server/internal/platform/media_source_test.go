package platform

import (
	"context"
	"io"
	"net/http"
	"os"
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
				{"uploadUrl":"https://www.linkedin.com/dms-uploads/1","firstByte":0,"lastByte":4},
				{"uploadUrl":"https://www.linkedin.com/dms-uploads/2","firstByte":5,"lastByte":8}]}}`), nil
		case "PUT https://www.linkedin.com/dms-uploads/1", "PUT https://www.linkedin.com/dms-uploads/2":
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
			return jsonResponse(r, `{"value":{"document":"urn:li:document:1","uploadUrl":"https://www.linkedin.com/dms-uploads/document"}}`), nil
		case "PUT https://www.linkedin.com/dms-uploads/document":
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

func TestMediaSpoolCapsInputAndRemovesFiles(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	for _, size := range []int64{0, 3} {
		r := strings.NewReader("123456789")
		_, err := spoolMedia(r, size, 5)
		require.Error(t, err)
		want := 6
		if size != 0 {
			want = 4
		}
		require.Equal(t, want, 9-r.Len())
	}
	req, cleanup, err := storedMedia(UploadMediaRequest{Reader: strings.NewReader("abcdef")})
	require.NoError(t, err)
	defer cleanup()
	require.EqualValues(t, 6, req.Size)
	for offset, want := range map[int64]string{2: "cdef", 0: "abcdef"} {
		reader, err := req.OpenReaderAt(offset)
		require.NoError(t, err)
		data, err := io.ReadAll(reader)
		require.NoError(t, reader.Close())
		require.NoError(t, err)
		require.Equal(t, want, string(data))
	}
	cleanup()
	files, err := os.ReadDir(dir)
	require.NoError(t, err)
	require.Empty(t, files)
}

func TestMediaEnvelopeReplaysMultipleFiles(t *testing.T) {
	first, err := spoolMedia(strings.NewReader("one"), 0, 10)
	require.NoError(t, err)
	defer first.close()
	second, err := spoolMedia(strings.NewReader("two"), 0, 10)
	require.NoError(t, err)
	defer second.close()
	body := mediaEnvelope([]byte("[,]"), mediaInsertion{1, first}, mediaInsertion{2, second})
	require.EqualValues(t, len("[one,two]"), body.size)
	repeat, err := body.reopen()
	require.NoError(t, err)
	for _, r := range []io.ReadCloser{body, repeat} {
		data, err := io.ReadAll(r)
		require.NoError(t, r.Close())
		require.NoError(t, err)
		require.Equal(t, "[one,two]", string(data))
	}
}
