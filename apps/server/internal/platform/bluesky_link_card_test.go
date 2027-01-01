package platform

import (
	"context"
	"errors"
	"io"
	"net/http"
	"testing"

	"github.com/openpost/backend/internal/imageprepare"
	"github.com/stretchr/testify/require"
)

func stubBlueskyLinkCard(t *testing.T, preview LinkPreview, previewErr error) (*BlueskyAdapter, *[]string) {
	t.Helper()
	var uploads []string
	server := newProviderTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/xrpc/com.atproto.repo.uploadBlob", r.URL.Path)
		body, _ := io.ReadAll(r.Body)
		uploads = append(uploads, r.Header.Get("Content-Type")+":"+string(body))
		_, _ = w.Write([]byte(`{"blob":{"$type":"blob","ref":{"$link":"bafythumb"},"mimeType":"image/jpeg","size":5}}`))
	}))
	t.Cleanup(server.Close)

	previousPreview, previousImage, previousPrepare := fetchLinkPreviewFunc, fetchLinkImageFunc, prepareBlueskyLinkThumbFunc
	t.Cleanup(func() {
		fetchLinkPreviewFunc, fetchLinkImageFunc, prepareBlueskyLinkThumbFunc = previousPreview, previousImage, previousPrepare
	})
	fetchLinkPreviewFunc = func(context.Context, string) (LinkPreview, error) { return preview, previewErr }
	fetchLinkImageFunc = func(_ context.Context, imageURL string) ([]byte, error) {
		require.Equal(t, "https://openpo.st/og.png", imageURL)
		return []byte("large png"), nil
	}
	prepareBlueskyLinkThumbFunc = func(_ context.Context, caller imageprepare.Caller, content []byte) ([]byte, string, error) {
		require.Equal(t, imageprepare.WorkspaceCaller("ws-1"), caller)
		require.Equal(t, "large png", string(content))
		return []byte("thumb"), "image/jpeg", nil
	}
	return NewBlueskyAdapter(server.URL), &uploads
}

func blueskyCardRecord(t *testing.T, adapter *BlueskyAdapter, settings map[string]interface{}) map[string]interface{} {
	t.Helper()
	record, err := adapter.buildPostRecord("did:plc:openpost", &PublishRequest{
		Content:  "Launch day https://openpo.st",
		Settings: settings,
	}, fixedBlueskyTime())
	require.NoError(t, err)
	return record
}

func TestCompleteBlueskyLinkCardFillsPageMetadataAndThumb(t *testing.T) {
	adapter, uploads := stubBlueskyLinkCard(t, LinkPreview{
		Title:       "OpenPost",
		Description: "The all-in-one content team",
		ImageURL:    "https://openpo.st/og.png",
	}, nil)
	record := blueskyCardRecord(t, adapter, map[string]interface{}{
		"link_url":   "https://openpo.st",
		"link_title": "Our launch",
	})

	adapter.completeBlueskyLinkCard(t.Context(), "token", "ws-1", record)

	external := record["embed"].(map[string]interface{})["external"].(map[string]interface{})
	require.Equal(t, "Our launch", external["title"], "a title set on the variant wins")
	require.Equal(t, "The all-in-one content team", external["description"])
	require.Equal(t, map[string]interface{}{
		"$type":    "blob",
		"ref":      map[string]interface{}{"$link": "bafythumb"},
		"mimeType": "image/jpeg",
		"size":     float64(5),
	}, external["thumb"])
	require.Equal(t, []string{"image/jpeg:thumb"}, *uploads)
}

func TestCompleteBlueskyLinkCardKeepsCardWhenPageIsUnreadable(t *testing.T) {
	adapter, uploads := stubBlueskyLinkCard(t, LinkPreview{}, errors.New("timeout"))
	record := blueskyCardRecord(t, adapter, map[string]interface{}{"link_url": "https://openpo.st"})

	adapter.completeBlueskyLinkCard(t.Context(), "token", "ws-1", record)

	external := record["embed"].(map[string]interface{})["external"].(map[string]interface{})
	require.Equal(t, "", external["title"])
	require.NotContains(t, external, "thumb")
	require.Empty(t, *uploads)
}
