package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/secondfactor"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/emailverification"
	"github.com/openpost/backend/internal/services/mfa"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/testdb"
	"github.com/pquerna/otp/totp"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const secondFactorTestSecret = "JBSWY3DPEHPK3PXP"

func storedSessions(t *testing.T, db *bun.DB, userID string) int64 {
	t.Helper()
	count, err := db.NewSelect().Model((*models.UserSession)(nil)).Where("user_id = ?", userID).Count(t.Context())
	require.NoError(t, err)
	return count
}

// A mailed code proves the address. It never stands in for the second factor.
func TestConfirmingAnEmailCodeStillAsksForTheSecondFactor(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	authService := auth.NewService("second-factor-secret")
	encryptor := crypto.NewTokenEncryptor("second-factor-secret")
	mfaService, err := mfa.NewService("OpenPost", mfa.RelyingPartyConfig{
		Name: "OpenPost", ID: "localhost", Origins: []string{"http://localhost"},
	})
	require.NoError(t, err)
	sender := &recordingVerificationSender{}
	handler := NewAuthHandler(db, authService, nil, encryptor, mfaService, false)
	handler.SetSessionService(sessions.NewService(db))
	handler.SetEmailVerification(emailverification.NewService(db, emailverification.Config{Secret: "second-factor-secret"}), sender, true)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler.Login(api)
	handler.ConfirmEmailVerification(api)
	handler.VerifyTOTPLogin(api)

	passwordHash, err := authService.HashPassword("password-1234")
	require.NoError(t, err)
	totpSecret, err := encryptor.Encrypt(secondFactorTestSecret)
	require.NoError(t, err)
	for _, user := range []*models.User{
		{ID: "plain"}, {ID: "with-totp", TOTPSecretEnc: totpSecret}, {ID: "with-passkey"},
	} {
		user.Email, user.Username, user.PasswordHash, user.CreatedAt = user.ID+"@example.com", user.ID, passwordHash, time.Now().UTC()
		_, err := db.NewInsert().Model(user).Exec(t.Context())
		require.NoError(t, err)
	}
	_, err = db.NewInsert().Model(&models.UserPasskey{
		ID: "passkey", UserID: "with-passkey", Name: "Key", CredentialID: []byte("credential"), CreatedAt: time.Now().UTC(),
	}).Exec(t.Context())
	require.NoError(t, err)

	confirm := func(userID string) (AuthOutput, http.Header) {
		t.Helper()
		login := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/login", map[string]any{
			"email": userID + "@example.com", "password": "password-1234",
		}, "")
		require.Equal(t, http.StatusOK, login.Code, login.Body.String())
		var pending, confirmed AuthOutput
		require.NoError(t, json.Unmarshal(login.Body.Bytes(), &pending.Body))
		require.True(t, pending.Body.RequiresEmailVerification)
		response := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/email-verification/confirm", map[string]any{
			"challenge_id": pending.Body.EmailVerificationID,
			"code":         sender.verificationMessages[len(sender.verificationMessages)-1].Code,
		}, "")
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &confirmed.Body))
		return confirmed, response.Header()
	}

	for userID, method := range map[string]string{"with-totp": secondfactor.TOTP, "with-passkey": secondfactor.Passkey} {
		confirmed, header := confirm(userID)
		require.Zero(t, storedSessions(t, db, userID), "%s got a session without the second factor", userID)
		require.Empty(t, confirmed.Body.Token)
		require.Empty(t, header.Get("Set-Cookie"))
		require.True(t, confirmed.Body.RequiresMFA)
		require.Equal(t, []string{method}, confirmed.Body.MFAMethods)

		// Verified by another request in the meantime: the same question.
		stale := &models.User{ID: userID, Email: userID + "@example.com", PasswordHash: passwordHash}
		out, err := handler.beginEmailVerification(t.Context(), stale, false)
		require.NoError(t, err)
		require.Zero(t, storedSessions(t, db, userID), "%s got a session without the second factor", userID)
		require.True(t, out.Body.RequiresMFA)

		if method != secondfactor.TOTP {
			continue
		}
		code, err := totp.GenerateCode(secondFactorTestSecret, time.Now())
		require.NoError(t, err)
		finished := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/login/totp", map[string]any{
			"mfa_token": confirmed.Body.MFAToken, "code": code,
		}, "")
		require.Equal(t, http.StatusOK, finished.Code, finished.Body.String())
		require.EqualValues(t, 1, storedSessions(t, db, userID))
	}

	confirmed, _ := confirm("plain")
	require.False(t, confirmed.Body.RequiresMFA)
	require.NotEmpty(t, confirmed.Body.Token)
	require.EqualValues(t, 1, storedSessions(t, db, "plain"))
}
