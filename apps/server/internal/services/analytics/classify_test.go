package analytics

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/openpost/backend/internal/platform"
)

func TestFailedProviderRequestsKeepTheirHTTPStatus(t *testing.T) {
	cause := fmt.Errorf("linkedin member post analytics: %w", &platform.HTTPError{StatusCode: http.StatusBadRequest})
	status, code, _ := classifyAnalyticsError(cause)
	if status != platform.AnalyticsStatusFailed || code != "http_400" {
		t.Fatalf("status=%q code=%q, want failed with http_400", status, code)
	}
	named := fmt.Errorf("x: %w", &platform.HTTPError{StatusCode: http.StatusBadRequest, Code: "ILLEGAL_ARGUMENT"})
	if _, code, _ := classifyAnalyticsError(named); code != "ILLEGAL_ARGUMENT" {
		t.Fatalf("code=%q, want the provider's code", code)
	}
}
