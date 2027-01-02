package zernio

import (
	"testing"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestAuthoredReadsRequireMoreThanAnalytics(t *testing.T) {
	for _, network := range []string{"instagram", "facebook", "threads"} {
		t.Run(network, func(t *testing.T) {
			state := AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: read}}
			features := mockAccountForUser(t, network, "dest", "42", state, nil)
			require.True(t, features.ExternalAnalyticsSupport().Supported)
			var reader platform.AuthoredPostReader = features
			require.False(t, reader.AuthoredPostSupport().Supported)
			input := platform.AuthoredPostRequest{AccountID: "42"}
			_, err := reader.ListAuthoredPosts(t.Context(), "", input)
			var unavailable *platform.NativePostError
			require.ErrorAs(t, err, &unavailable)
			require.Equal(t, platform.NativePostUnsupported, unavailable.Status)
			_, err = reader.ReadAuthoredThread(t.Context(), "", input, "100")
			require.ErrorAs(t, err, &unavailable)
			require.Equal(t, platform.NativePostUnsupported, unavailable.Status)
		})
	}
}
