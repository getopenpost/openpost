package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/services/ownermail"
	"github.com/stretchr/testify/require"
)

func TestOwnerEmailSelectionAndUnsubscribe(t *testing.T) {
	s := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	h := &OwnerHandler{db: s.db, ownerID: "user-1", edition: "cloud", auth: browserSessionTestAuthenticator(), emailEnabled: true}
	s.echo = echo.New()
	api := humaecho.NewV4WithGroup(s.echo, s.echo.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h.registerEmail(api)
	h.registerCustomers(api)
	ctx := t.Context()
	const root = "/api/v1/admin/owner"
	b := ownermail.Batch{OperationID: uuid.NewString(), Subject: "How is it going?", Message: "Here if you need anything.", Recipients: []ownermail.Recipient{{UserID: "user-2", Email: "newest@example.com"}, {UserID: "user-3", Email: "second@example.com"}}}
	submit := func(code int) {
		t.Helper()
		r := s.post(t, root+"/email", b, "web-token")
		require.Equal(t, code, r.Code, r.Body.String())
	}
	count := func(want int) {
		t.Helper()
		var n int
		require.NoError(t, s.db.NewRaw(`SELECT count(*) FROM jobs j JOIN owner_emails e ON j.id=e.id WHERE j.type=? AND j.payload::jsonb=jsonb_build_object('id',e.id)`, jobregistry.TypeOwnerEmail).Scan(ctx, &n))
		require.Equal(t, want, n)
	}
	h.ownerID = "user-2"
	submit(403)
	h.ownerID = "user-1"
	h.emailEnabled = false
	submit(503)
	h.emailEnabled = true
	_, err := s.db.ExecContext(ctx, "UPDATE users SET email_verified_at=now() WHERE id='user-2'")
	require.NoError(t, err)
	submit(409)
	count(0)
	_, err = s.db.ExecContext(ctx, "UPDATE users SET email_verified_at=now() WHERE id='user-3'")
	require.NoError(t, err)
	b.Recipients[1].Email = "wrong@example.com"
	submit(409)
	count(0)
	b.Recipients[1].Email = "second@example.com"
	submit(200)
	submit(200)
	count(2)
	b.Message = "Different email"
	submit(409)
	var token string
	require.NoError(t, s.db.NewRaw("SELECT unsubscribe_token FROM owner_emails WHERE user_id='user-2'").Scan(ctx, &token))
	path := "/api/v1/owner-email/unsubscribe/" + token
	form := s.get(t, path, "")
	require.Equal(t, http.StatusOK, form.Code, form.Body.String())
	require.Contains(t, form.Body.String(), "<form")
	person := func() string { return s.get(t, root+"/customers/user-2", "web-token").Body.String() }
	require.Contains(t, person(), `"email_availability":"available"`)
	for range 2 {
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, strings.NewReader("List-Unsubscribe=One-Click"))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		s.echo.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	}
	require.Contains(t, person(), `"email_availability":"unsubscribed"`)
	b.OperationID = uuid.NewString()
	submit(409)
	count(2)
}
