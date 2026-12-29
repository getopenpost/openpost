package platform

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestNewHTTPErrorDropsUnsafeProviderDiagnostics(t *testing.T) {
	t.Parallel()
	err := NewHTTPError(
		http.StatusBadRequest,
		nil,
		[]byte(`{"error":{"code":1,"message":"access_token=private-token","fbtrace_id":"not a safe trace id"}}`),
	)
	var providerErr *HTTPError
	require.ErrorAs(t, err, &providerErr)
	require.Empty(t, providerErr.TraceID)
	require.Empty(t, ProviderErrorDiagnostic(err))
}

func TestNewHTTPErrorRejectsUnsafeCodes(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		payload     string
		wantCode    string
		wantSubcode string
	}{
		{
			name:        "free-text code is dropped",
			payload:     `{"code":"contains private post text with spaces"}`,
			wantCode:    "",
			wantSubcode: "",
		},
		{
			name:        "numeric code survives but free-text subcode is dropped",
			payload:     `{"error":{"code":24,"error_subcode":"contains private post text"}}`,
			wantCode:    "24",
			wantSubcode: "",
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := NewHTTPError(http.StatusBadRequest, nil, []byte(test.payload))
			var providerErr *HTTPError
			require.ErrorAs(t, err, &providerErr)
			require.Equal(t, test.wantCode, providerErr.Code)
			require.Equal(t, test.wantSubcode, providerErr.Subcode)
		})
	}
}

func TestProviderCooldownDoesNotOverflow(t *testing.T) {
	for _, tc := range []struct {
		name    string
		headers http.Header
		want    time.Duration
	}{
		{"delta seconds", http.Header{"Retry-After": {"9223372037"}}, time.Duration(1<<63 - 1)},
		{"invalid sign", http.Header{"Retry-After": {"+30"}}, 0},
		{"Meta minutes", http.Header{"X-Business-Use-Case-Usage": {`{"id":[{"estimated_time_to_regain_access":9223372036854775807}]}`}}, time.Hour},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var failure *HTTPError
			require.ErrorAs(t, NewHTTPError(429, tc.headers, nil), &failure)
			require.Equal(t, tc.want, failure.RetryAfter)
		})
	}
}
