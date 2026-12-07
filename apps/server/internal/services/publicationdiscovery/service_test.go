package publicationdiscovery

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/stretchr/testify/require"
)

func TestDiscoveryUsesOnlyAvailableEvidence(t *testing.T) {
	for _, tc := range []struct {
		name          string
		customGateway bool
	}{{"compatible gateway", true}, {"OpenRouter", false}} {
		t.Run(tc.name, func(t *testing.T) {
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
					return
				}
				if gotTools := body["tools"] != nil; gotTools == tc.customGateway {
					t.Errorf("web search tool present = %t, compatible gateway = %t", gotTools, tc.customGateway)
				}
				result := `{"opportunities":[{"title":"Build diary","why_it_fits":"Share how you work","why_now":"Fits your launch plan","hook":"What went into this release?","angles":[{"label":"Planning","thesis":"Scope","approach":"Discuss scope"},{"label":"Building","thesis":"Design","approach":"Discuss design"},{"label":"Testing","thesis":"Quality","approach":"Discuss tests"}],"platform_treatments":[{"platform":"linkedin","objective":"Teach","format":"Post","rationale":"Context","media":"None"}]}]}`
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
			if !tc.customGateway {
				require.ErrorIs(t, err, ErrInvalidOutput, "web research still requires dated primary sources")
				return
			}
			require.NoError(t, err)
			require.Equal(t, "Build diary", result.Opportunities[0].Title)
			require.Empty(t, result.Opportunities[0].Sources)
			require.Empty(t, result.Opportunities[0].SignalDate)
		})
	}
}
