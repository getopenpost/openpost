package platform

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestYouTubeAnalyticsRejectsMultiVideoTotals(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("requested a combined YouTube report")
		return nil, nil
	})}
	adapter := NewYouTubeAdapter("", "", "")
	for _, ids := range [][]string{{"one", "two"}, {"one,two"}} {
		_, err := adapter.FetchContentAnalyticsMeasurements(t.Context(), "token", ContentAnalyticsRequest{ExternalIDs: ids})
		var unavailable *AnalyticsError
		require.ErrorAs(t, err, &unavailable)
		require.Equal(t, AnalyticsStatusUnsupported, unavailable.Status)
	}
}
