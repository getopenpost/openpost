package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/legalpolicy"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/secondfactor"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/emailverification"
	"github.com/openpost/backend/internal/services/feedback"
	"github.com/openpost/backend/internal/services/passwordmail"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type recordingVerificationSender struct {
	verificationMessages []passwordmail.VerificationMessage
	err                  error
}

func (s *recordingVerificationSender) SendEmailVerification(
	_ context.Context,
	message passwordmail.VerificationMessage,
) error {
	s.verificationMessages = append(s.verificationMessages, message)
	return s.err
}

func TestEmailRegistrationRequiresCodeBeforeIssuingSession(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	authService := auth.NewService("email-verification-handler-secret")
	chat := feedback.NewService(db, feedback.Config{Hosted: true}, nil)
	chat.ConfigureChat("test", "10", "20")
	verification := emailverification.NewService(db, emailverification.Config{
		OnVerifiedSignup:     chat.EnqueueSignup,
		Secret:               "email-verification-handler-secret",
		PromoteFirstVerified: true,
	})
	sender := &recordingVerificationSender{}
	handler := NewAuthHandler(db, authService, nil, nil, nil, false)
	handler.SetSessionService(sessions.NewService(db))
	handler.SetEmailVerification(verification, sender, true)
	checkChat := func(want int) {
		t.Helper()
		var count int
		require.NoError(t, db.NewRaw(`SELECT count(*) FROM founder_conversations`).Scan(t.Context(), &count))
		require.Equal(t, want, count)
	}

	recorder := &telemetry.MemoryRecorder{}
	handler.SetTelemetry(recorder)

	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler.Register(api)
	handler.Login(api)
	handler.ConfirmEmailVerification(api)
	handler.ResendEmailVerification(api)

	register := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/register", map[string]any{
		"email": "new-user@example.com", "username": "new-user", "password": "password-1234",
	}, "")
	require.Equal(t, http.StatusOK, register.Code, register.Body.String())
	var pending AuthOutput
	require.NoError(t, json.Unmarshal(register.Body.Bytes(), &pending.Body))
	require.True(t, pending.Body.RequiresEmailVerification)
	require.NotEmpty(t, pending.Body.EmailVerificationID)
	require.Equal(t, "sent", pending.Body.EmailDeliveryStatus)
	require.Empty(t, pending.Body.Token)
	require.Len(t, sender.verificationMessages, 1)

	login := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"email": "new-user@example.com", "password": "password-1234",
	}, "")
	require.Equal(t, http.StatusOK, login.Code, login.Body.String())
	var loginPending AuthOutput
	require.NoError(t, json.Unmarshal(login.Body.Bytes(), &loginPending.Body))
	require.Equal(t, pending.Body.EmailVerificationID, loginPending.Body.EmailVerificationID)
	require.Len(t, sender.verificationMessages, 1, "login must not send duplicate codes")

	wrongCode := "000000"
	if sender.verificationMessages[0].Code == wrongCode {
		wrongCode = "000001"
	}
	wrong := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/email-verification/confirm", map[string]any{
		"challenge_id": pending.Body.EmailVerificationID, "code": wrongCode,
	}, "")
	require.Equal(t, http.StatusBadRequest, wrong.Code, wrong.Body.String())
	checkChat(0)

	confirm := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/email-verification/confirm", map[string]any{
		"challenge_id": pending.Body.EmailVerificationID,
		"code":         sender.verificationMessages[0].Code,
	}, "")
	require.Equal(t, http.StatusOK, confirm.Code, confirm.Body.String())
	var authenticated AuthOutput
	require.NoError(t, json.Unmarshal(confirm.Body.Bytes(), &authenticated.Body))
	require.NotEmpty(t, authenticated.Body.Token)
	require.True(t, authenticated.Body.User.EmailVerified)
	checkChat(1)
	require.True(t, authenticated.Body.User.IsAdmin)

	replay := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/email-verification/confirm", map[string]any{
		"challenge_id": pending.Body.EmailVerificationID,
		"code":         sender.verificationMessages[0].Code,
	}, "")
	require.Equal(t, http.StatusBadRequest, replay.Code, replay.Body.String())
	steps := make([]string, 0, len(recorder.Events))
	for _, event := range recorder.Events {
		require.Equal(t, authenticated.Body.User.ID, event.DistinctID)
		steps = append(steps, event.Name)
	}
	require.Equal(t, []string{telemetry.EventSignupCompleted, telemetry.EventEmailVerified}, steps)
}

func TestFounderSignupWaitsForPolicyAndDoesNotRepeatOnRenewal(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	_, err := db.ExecContext(ctx, `INSERT INTO users (id,email,username,email_verified_at)
		VALUES ('sso','new@example.test','new',now()), ('existing','old@example.test','old',now())`)
	require.NoError(t, err)
	chat := feedback.NewService(db, feedback.Config{Hosted: true}, nil)
	chat.ConfigureChat("test", "10", "20")
	require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error { return chat.EnqueueSignup(ctx, tx, "sso") }))
	countJobs := func(want int) {
		t.Helper()
		var count int
		require.NoError(t, db.NewRaw("SELECT count(*) FROM jobs WHERE type=?", jobregistry.TypeFounderMessage).Scan(ctx, &count))
		require.Equal(t, want, count)
	}
	countJobs(0)
	authService := auth.NewService("signup-policy-test")
	handler := NewAuthHandler(db, authService, middleware.NewJWTAuthenticator(authService), nil, nil, false)
	handler.SetAccountPolicy(AccountPolicy{Required: true, TermsVersion: legalpolicy.TermsVersion, PrivacyVersion: legalpolicy.PrivacyVersion})
	handler.SetFounderChat(chat)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	handler.AcceptAccountPolicy(humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0")))
	for _, id := range []string{"existing", "sso", "sso"} {
		token, err := authService.GenerateToken(secondfactor.ByTrustedProxy(&models.User{ID: id}), id+"@example.test")
		require.NoError(t, err)
		response := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/legal-acceptance", map[string]bool{"accepted_legal": true}, token)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		if id == "existing" {
			countJobs(0)
		} else {
			countJobs(1)
		}
	}
}
