package publicationdiscovery

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/stretchr/testify/require"
)

func TestDiscoveryUsesOnlyAvailableEvidence(t *testing.T) {
	for _, tc := range []struct {
		name          string
		customGateway bool
		searches      int
	}{{"compatible gateway", true, 0}, {"OpenRouter", false, 1}} {
		t.Run(tc.name, func(t *testing.T) {
			var searches atomic.Int32
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
					return
				}
				if body["tools"] != nil {
					searches.Add(1)
				}
				result := `{"opportunities":[{"title":"Build diary","why_it_fits":"Share how you work","why_now":"Fits your launch plan","hook":"What went into this release?"}]}`
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"role": "assistant", "content": result}}}})
			}))
			defer gateway.Close()
			generator, err := ai.NewOpenRouter(ai.OpenRouterConfig{APIKey: "test", BaseURL: gateway.URL + "/v1", CompatibleEndpoint: tc.customGateway})
			require.NoError(t, err)
			loader, err := sourcecontext.New(sourcecontext.Config{})
			require.NoError(t, err)
			service, err := New(generator, Config{Model: "test", SourceLoader: loader})
			require.NoError(t, err)
			result, err := service.Discover(t.Context(), Input{Voice: VoiceContext{Name: "Editor"}, Platforms: []string{"linkedin"}, Focus: "Our launch"})
			require.NoError(t, err)
			require.EqualValues(t, tc.searches, searches.Load())
			require.Len(t, result.Opportunities, 1)
			require.Equal(t, "Build diary", result.Opportunities[0].Title)
			require.Empty(t, result.Opportunities[0].Sources)
			require.Empty(t, result.Opportunities[0].SignalDate)
		})
	}
}
