package handlers

import (
	"context"
	"testing"

	"github.com/openpost/backend/internal/imageorient/imageorienttest"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

// A camera photo stores landscape pixels and an EXIF tag that rotates it
// upright. Providers' CDNs apply the tag, so recorded dimensions must too, or
// Bluesky crops a portrait photo into a landscape frame (issue #560).
func TestUploadRecordsDisplayedDimensionsOfRotatedCameraJPEG(t *testing.T) {
	t.Parallel()
	storage := mediastore.NewLocalStorage(t.TempDir(), "/media")
	srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
	var uploaded models.MediaAttachment
	_, err := srv.handler.processUploadBytes(testUploadContext(t), mediaUploadBytesInput{
		WorkspaceID: "ws-1", Filename: "portrait.jpg", Content: imageorienttest.JPEG(t, 60, 40, 6),
		Source: "upload", OnCreated: func(m models.MediaAttachment) { uploaded = m },
	})
	require.NoError(t, err)
	require.Equal(t, 40, uploaded.Width)
	require.Equal(t, 60, uploaded.Height)
}

func testUploadContext(t *testing.T) context.Context {
	t.Helper()
	ctx, release, err := reserveUploadBuffer(t.Context(), t.Name(), 1<<20)
	require.NoError(t, err)
	t.Cleanup(release)
	return ctx
}

func TestUploadBytesRejectsMissingReservation(t *testing.T) {
	input := mediaUploadBytesInput{Filename: "dot.png", Content: importPNG(t)}
	handler := &MediaHandler{}
	_, err := handler.processUploadBytes(t.Context(), input)
	require.ErrorIs(t, err, inflight.ErrTooLarge)
}
