package handlers

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/services/websitestart"
	"github.com/stretchr/testify/require"
)

type disconnectedStream struct {
	*httptest.ResponseRecorder
	writes int
	failAt int
}

func (w *disconnectedStream) Write(p []byte) (int, error) {
	w.writes++
	if w.writes >= w.failAt {
		return 0, io.ErrClosedPipe
	}
	return w.ResponseRecorder.Write(p)
}

func TestWebsiteStreamWriteFailureCancelsReader(t *testing.T) {
	t.Parallel()
	var readErr error
	server := websiteStartServer(t, websiteReaderFunc(func(ctx context.Context, _ websitestart.Input, emit func(websitestart.Event)) error {
		emit(websitestart.Event{Type: websitestart.EventPage})
		readErr = ctx.Err()
		return readErr
	}))
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/website-start/read",
		strings.NewReader(`{"workspace_id":"ws-1","url":"harbourlog.example"}`))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer web-token")
	response := &disconnectedStream{ResponseRecorder: httptest.NewRecorder(), failAt: 2}
	server.ServeHTTP(response, request)
	require.Equal(t, http.StatusOK, response.Code)
	require.ErrorIs(t, readErr, context.Canceled)
	require.Equal(t, 2, response.writes)
}

func TestEditorAssistantSkipsGenerationOnDisconnectedStream(t *testing.T) {
	t.Parallel()
	chat := &recordedChat{}
	fixture := newEditorAssistantFixture(t, chat)
	body := fixture.body([]map[string]any{{"role": "user", "content": "Hello"}})
	response := &disconnectedStream{ResponseRecorder: httptest.NewRecorder(), failAt: 1}
	fixture.server.ServeHTTP(response, editorAssistantHTTPRequest(t, "", body))
	require.Equal(t, http.StatusOK, response.Code)
	require.Zero(t, len(chat.seen))
	require.Equal(t, 1, response.writes)
}
