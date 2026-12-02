package platform

import (
	"net/http"
	"testing"
)

// ReplaceHTTPClientForTest lets tests in the external platform_test package
// route provider requests through a fake transport. The previous client is
// restored when the test ends. Callers must not run in parallel, because the
// client is shared by every adapter.
func ReplaceHTTPClientForTest(t testing.TB, client *http.Client) {
	t.Helper()
	original := httpClient
	httpClient = client
	t.Cleanup(func() { httpClient = original })
}
