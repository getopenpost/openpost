package handlers

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/stretchr/testify/require"
)

func TestPublicationHistoryMediaFailure(t *testing.T) {
	now := time.Now().UTC()
	event := models.PublicationLifecycleEvent{
		Type: lifecycle.EventFailed, Status: lifecycle.StatusFailed, CreatedAt: now,
		MetadataJSON: `{"error_kind":"provider_processing","error_code":"meta:media_download_failed:1:2207052",
			"media_failure":{"operation":"create_container","item":7,"trace_id":"fb-7","raw":"secret"}}`,
	}
	rendition := models.Rendition{
		ID: "variant", Status: models.RenditionStatusFailed, ErrorKind: "provider_processing",
		ErrorCode: "meta:media_download_failed:1:2207052", ErrorAction: "retry",
		ErrorMessage: "Threads could not download carousel item 7.",
	}
	delivery := models.ProviderDelivery{
		ID: "delivery", CurrentAttemptCreatedAt: now.Add(-time.Minute), SafeErrorClass: "provider_rejected",
		SafeErrorCode: "meta:media_download_failed:1:2207052:subcode:2207052",
	}
	history := func(t *testing.T, r models.Rendition, d models.ProviderDelivery) PublicationLifecycleEventResponse {
		t.Helper()
		response := sanitizedLifecycleEvent(event, publicationHistoryMetadata(event.MetadataJSON),
			publicationHistoryAuthorization{}, r, models.SocialAccount{}, d)
		require.NotNil(t, response.Error)
		return response
	}
	t.Run("current", func(t *testing.T) {
		response := history(t, rendition, delivery)
		require.False(t, response.Superseded)
		require.Equal(t, rendition.ErrorMessage, response.Error.Message)
		require.Equal(t, "retry", response.Error.Action)
	})
	t.Run("successful retry", func(t *testing.T) {
		response := history(t, models.Rendition{ID: "variant", Status: models.RenditionStatusPublished},
			models.ProviderDelivery{ID: "delivery", CurrentAttemptCreatedAt: now.Add(time.Minute)})
		require.True(t, response.Superseded)
		require.Empty(t, response.Error.Message)
		require.Empty(t, response.Error.Action)
		data, err := json.Marshal(response.Error)
		require.NoError(t, err)
		require.JSONEq(t, `{"kind":"provider_processing","code":"meta:media_download_failed:1:2207052",
			"retryable":false,"media_failure":{"operation":"create_container","item":7,"trace_id":"fb-7"}}`, string(data))
	})
	t.Run("retry failed with same code", func(t *testing.T) {
		latest := delivery
		latest.CurrentAttemptCreatedAt = now.Add(time.Minute)
		latest.MediaFailure = &models.ProviderMediaFailure{Operation: "container_status", Item: 8, TraceID: "fb-8"}
		response := history(t, rendition, latest)
		require.True(t, response.Superseded)
		require.Empty(t, response.Error.Message)
		require.Empty(t, response.Error.Action)
		data, err := json.Marshal(response.Error)
		require.NoError(t, err)
		require.Contains(t, string(data), "fb-7")
		require.NotContains(t, string(data), "fb-8")
	})
	t.Run("changed rendition failure", func(t *testing.T) {
		latest := rendition
		latest.ErrorCode = "another_error"
		response := history(t, latest, models.ProviderDelivery{})
		require.Empty(t, response.Error.Message)
		require.Empty(t, response.Error.Action)
	})
}

func TestPublicationHistoryVideoCoverFailure(t *testing.T) {
	event := models.PublicationLifecycleEvent{Type: lifecycle.EventVideoCoverFailed, Status: lifecycle.StatusFailed}
	r := models.Rendition{ID: "reel", Platform: "facebook", Status: models.RenditionStatusPublished}
	response := sanitizedLifecycleEvent(event, nil, publicationHistoryAuthorization{}, r, models.SocialAccount{}, models.ProviderDelivery{})
	require.Equal(t, models.RenditionStatusPublished, response.Destination.Status)
	require.NotNil(t, response.Error)
	require.NotEmpty(t, response.Error.Message)
	require.False(t, response.Error.Retryable)
}
