package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/accountaccess"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/credentialguard"
	"github.com/openpost/backend/internal/services/passwordmail"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/uptrace/bun"
)

const passwordResetTTL = time.Hour

type AccountPolicy struct {
	OwnerUserID    string
	Required       bool
	TermsURL       string
	PrivacyURL     string
	TermsVersion   string
	PrivacyVersion string
	SupportEmail   string
}

func (p AccountPolicy) normalized() AccountPolicy {
	p.TermsURL = strings.TrimSpace(p.TermsURL)
	p.PrivacyURL = strings.TrimSpace(p.PrivacyURL)
	p.TermsVersion = strings.TrimSpace(p.TermsVersion)
	p.PrivacyVersion = strings.TrimSpace(p.PrivacyVersion)
	p.SupportEmail = strings.TrimSpace(p.SupportEmail)
	return p
}

type AuthConfigurationOutput struct {
	Body struct {
		WaitlistEnabled           bool   `json:"waitlist_enabled"`
		RegistrationEnabled       bool   `json:"registration_enabled"`
		PasswordResetEnabled      bool   `json:"password_reset_enabled"`
		EmailVerificationRequired bool   `json:"email_verification_required"`
		PublicProfilesEnabled     bool   `json:"public_profiles_enabled"`
		LegalAcceptanceRequired   bool   `json:"legal_acceptance_required"`
		PurchaseChoiceRequired    bool   `json:"purchase_choice_required"`
		WorkAccountSignIn         bool   `json:"work_account_sign_in" doc:"Whether an organization identity provider with a verified domain exists, so sign-in can find a work account by email"`
		TermsURL                  string `json:"terms_url,omitempty"`
		PrivacyURL                string `json:"privacy_url,omitempty"`
		TermsVersion              string `json:"terms_version,omitempty"`
		PrivacyVersion            string `json:"privacy_version,omitempty"`
		SupportEmail              string `json:"support_email,omitempty"`
	}
}

type RequestPasswordResetInput struct {
	Body struct {
		Email string `json:"email" format:"email" doc:"Account email address"`
	}
}

type MessageOutput struct {
	Body struct {
		Message string `json:"message"`
	}
}

type ResetPasswordInput struct {
	Body struct {
		Token       string `json:"token" minLength:"32" doc:"Single-use password reset token"`
		NewPassword string `json:"new_password" minLength:"12" maxLength:"1024" doc:"New password"`
	}
}

type ResetPasswordOutput struct {
	SetCookie string `header:"Set-Cookie"`
	Body      struct {
		Message       string              `json:"message"`
		Ended         accountaccess.Ended `json:"ended" doc:"What could act for the account until now and no longer can"`
		LinkedSignIns []string            `json:"linked_sign_ins" doc:"Names of the linked sign-in services that still open the account"`
	}
}

type ChangePasswordInput struct {
	Body struct {
		CurrentPassword string `json:"current_password" doc:"Current password"`
		ReauthGrant     string `json:"reauth_grant,omitempty" doc:"One-time action-bound reauthentication grant"`
		NewPassword     string `json:"new_password" minLength:"12" maxLength:"1024" doc:"New password"`
		EndApps         bool   `json:"end_apps,omitempty" doc:"Also end every API token and connected app. They keep working otherwise."`
	}
}

type ChangePasswordOutput struct {
	Body struct {
		Message         string              `json:"message"`
		RevokedSessions int64               `json:"revoked_sessions"`
		Ended           accountaccess.Ended `json:"ended" doc:"What could act for the account until now and no longer can"`
		APITokens       int                 `json:"api_tokens" doc:"API tokens that still work"`
		ConnectedApps   int                 `json:"connected_apps" doc:"Connected apps that still work"`
	}
}

type AcceptAccountPolicyInput struct {
	Body struct {
		AcceptedLegal bool `json:"accepted_legal" doc:"Whether the user accepts the current Terms and acknowledges the Privacy Policy"`
	}
}

func (h *AuthHandler) Configuration(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-auth-configuration",
		Middlewares: huma.Middlewares{h.signupAccess},
		Method:      http.MethodGet,
		Path:        "/auth/config",
		Summary:     "Get public authentication configuration",
		Tags:        []string{tagAuth},
	}, func(ctx context.Context, _ *struct{}) (*AuthConfigurationOutput, error) {
		out := &AuthConfigurationOutput{}
		if h.identity != nil {
			available, err := h.identity.HasDiscoverableProvider(ctx)
			if err != nil {
				// Offer discovery rather than hide a sign-in path people may need.
				log.Printf("auth configuration: work account discovery check failed: %v", err)
				available = true
			}
			out.Body.WorkAccountSignIn = available
		}
		out.Body.WaitlistEnabled = h.waitlisted(ctx)
		registrationOpen := !h.registrationsDisabled
		if !registrationOpen && !out.Body.WaitlistEnabled {
			// The first account can always register, so a fresh instance
			// offers sign-up even when registration closes after it.
			hasUsers, err := h.db.NewSelect().Model((*models.User)(nil)).Exists(ctx)
			if err != nil {
				return nil, huma.Error500InternalServerError("failed to load authentication configuration")
			}
			registrationOpen = !hasUsers
		}
		out.Body.RegistrationEnabled = registrationOpen && !out.Body.WaitlistEnabled
		out.Body.PasswordResetEnabled = h.passwordResetSender != nil
		out.Body.EmailVerificationRequired = h.emailVerificationRequired
		out.Body.PublicProfilesEnabled = h.publicProfilesEnabled
		out.Body.LegalAcceptanceRequired = h.accountPolicy.Required
		out.Body.PurchaseChoiceRequired = h.purchaseChoiceRequired
		out.Body.TermsURL = h.accountPolicy.TermsURL
		out.Body.PrivacyURL = h.accountPolicy.PrivacyURL
		out.Body.TermsVersion = h.accountPolicy.TermsVersion
		out.Body.PrivacyVersion = h.accountPolicy.PrivacyVersion
		out.Body.SupportEmail = h.accountPolicy.SupportEmail
		return out, nil
	})
}

func (h *AuthHandler) AcceptAccountPolicy(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "accept-account-policy",
		Method:      http.MethodPost,
		Path:        "/auth/legal-acceptance",
		Summary:     "Accept the current account policy",
		Tags:        []string{tagAuth},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.authenticator)},
		Errors:      []int{400, 401, 403},
	}, func(ctx context.Context, input *AcceptAccountPolicyInput) (*MeOutput, error) {
		if !h.accountPolicy.Required {
			return nil, huma.Error400BadRequest("account policy acceptance is not required for this instance")
		}
		if !input.Body.AcceptedLegal {
			return nil, huma.Error400BadRequest("accept the Terms of Service and acknowledge the Privacy Policy to continue")
		}
		now := time.Now().UTC()
		userID := middleware.GetUserID(ctx)
		if err := h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			if _, err := tx.NewUpdate().Model((*models.User)(nil)).
				Set("terms_version = ?", h.accountPolicy.TermsVersion).
				Set("privacy_version = ?", h.accountPolicy.PrivacyVersion).
				Set("legal_accepted_at = ?", now).
				Where("id = ?", userID).
				Exec(ctx); err != nil {
				return err
			}
			return h.founderChat.ResumeSignup(ctx, tx, userID)
		}); err != nil {
			return nil, huma.Error500InternalServerError("failed to save account policy acceptance")
		}
		user, err := h.getUserByID(ctx, userID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load account")
		}
		return &MeOutput{Body: h.profileForUser(ctx, user)}, nil
	})
}

func (h *AuthHandler) RequestPasswordReset(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "request-password-reset",
		Method:      http.MethodPost,
		Path:        "/auth/password-reset/request",
		Summary:     "Request a password reset link",
		Tags:        []string{tagAuth},
		Errors:      []int{429, 503},
	}, func(ctx context.Context, input *RequestPasswordResetInput) (*MessageOutput, error) {
		email := strings.TrimSpace(strings.ToLower(input.Body.Email))
		if !h.allowAuthAttempt(middleware.NetworkCaller(ctx), "password-reset", 10, time.Hour) ||
			!h.allowAuthAttempt(ratelimit.Email(email), "password-reset", 3, time.Hour) {
			return nil, huma.Error429TooManyRequests("too many password reset requests")
		}
		if h.passwordResetSender == nil || h.publicURL == "" {
			return nil, huma.Error503ServiceUnavailable("password reset is not configured for this instance")
		}

		out := &MessageOutput{}
		out.Body.Message = "If an account exists for that email, a password reset link has been sent."
		var user models.User
		if err := h.db.NewSelect().Model(&user).Where("email = ?", email).Scan(ctx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return out, nil
			}
			return nil, huma.Error500InternalServerError("failed to request password reset")
		}
		if h.identity != nil {
			allowed, policyErr := h.identity.PasswordCredentialAllowed(ctx, user.ID)
			if policyErr != nil {
				return nil, huma.Error500InternalServerError("failed to request password reset")
			}
			if !allowed {
				return out, nil
			}
		}

		rawToken, tokenHash, err := generatePasswordResetToken()
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to request password reset")
		}
		now := time.Now().UTC()
		reset := &models.PasswordResetToken{
			ID:        uuid.NewString(),
			UserID:    user.ID,
			TokenHash: tokenHash,
			ExpiresAt: now.Add(passwordResetTTL),
			CreatedAt: now,
		}
		if err := h.storePasswordReset(ctx, &user, reset); errors.Is(err, credentialguard.ErrAccessEnded) {
			// The address stopped belonging to this account meanwhile.
			return out, nil
		} else if err != nil {
			return nil, huma.Error500InternalServerError("failed to request password reset")
		}

		resetURL := h.publicURL + "/reset-password#token=" + url.QueryEscape(rawToken)
		if err := h.passwordResetSender.SendPasswordReset(ctx, passwordmail.ResetMessage{
			Recipient:      user.Email,
			ResetURL:       resetURL,
			ExpiresAt:      reset.ExpiresAt,
			IdempotencyKey: "password-reset-" + reset.ID,
		}); err != nil {
			_, _ = h.db.NewDelete().Model((*models.PasswordResetToken)(nil)).Where("id = ?", reset.ID).Exec(ctx)
			log.Printf("password reset delivery failed for user %s: %v", user.ID, err)
			// Preserve the same response for known and unknown addresses. Delivery
			// failures are operationally visible without creating an enumeration oracle.
			return out, nil
		}
		return out, nil
	})
}

// storePasswordReset replaces the person's unused reset link, as long as the
// address it goes to is still theirs.
func (h *AuthHandler) storePasswordReset(ctx context.Context, user *models.User, reset *models.PasswordResetToken) error {
	return h.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		held, err := credentialguard.HoldUser(txCtx, tx, user.ID)
		if err != nil {
			return err
		}
		if held.Email != user.Email {
			return credentialguard.ErrAccessEnded
		}
		if _, err := tx.NewDelete().Model((*models.PasswordResetToken)(nil)).
			Where("user_id = ? AND used_at IS NULL", user.ID).Exec(txCtx); err != nil {
			return err
		}
		_, err = tx.NewInsert().Model(reset).Exec(txCtx)
		return err
	})
}

func (h *AuthHandler) ResetPassword(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "reset-password",
		Method:      http.MethodPost,
		Path:        "/auth/password-reset/confirm",
		Summary:     "Reset a password with a single-use token",
		Tags:        []string{tagAuth},
		Errors:      []int{400, 429},
	}, func(ctx context.Context, input *ResetPasswordInput) (*ResetPasswordOutput, error) {
		if !h.allowAuthAttempt(middleware.NetworkCaller(ctx), "password-reset-confirm", 10, time.Hour) {
			return nil, huma.Error429TooManyRequests("too many password reset attempts")
		}
		if err := auth.ValidateNewPassword(input.Body.NewPassword); err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		newHash, err := h.auth.HashPassword(input.Body.NewPassword)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to reset password")
		}
		tokenHash := hashPasswordResetToken(input.Body.Token)
		now := time.Now().UTC()
		if err := h.validatePasswordResetPolicy(ctx, tokenHash, now); err != nil {
			return nil, err
		}
		out := &ResetPasswordOutput{}
		out.Body.Ended, out.Body.LinkedSignIns, err = h.applyPasswordReset(ctx, tokenHash, newHash, now)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, huma.Error400BadRequest("password reset link is invalid or expired")
			}
			return nil, huma.Error500InternalServerError("failed to reset password")
		}

		out.SetCookie = expiredSessionCookie(middleware.IsSecureRequest(ctx)).String()
		out.Body.Message = "Password reset. Sign in with your new password."
		return out, nil
	})
}

func (h *AuthHandler) validatePasswordResetPolicy(ctx context.Context, tokenHash string, now time.Time) error {
	if h.identity == nil {
		return nil
	}
	var pending models.PasswordResetToken
	if err := h.db.NewSelect().Model(&pending).
		Where("token_hash = ? AND used_at IS NULL AND expires_at > ?", tokenHash, now).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return huma.Error400BadRequest("password reset link is invalid or expired")
		}
		return huma.Error500InternalServerError("failed to reset password")
	}
	allowed, err := h.identity.PasswordCredentialAllowed(ctx, pending.UserID)
	if err != nil {
		return huma.Error500InternalServerError("failed to reset password")
	}
	if !allowed {
		return huma.Error400BadRequest("password reset is disabled by organization policy")
	}
	return nil
}

// applyPasswordReset stores the new password and ends everything else that
// opened the account. It also names the linked sign-ins that still do.
func (h *AuthHandler) applyPasswordReset(
	ctx context.Context,
	tokenHash,
	newHash string,
	now time.Time,
) (accountaccess.Ended, []string, error) {
	var ended accountaccess.Ended
	linked := []string{}
	err := h.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var reset models.PasswordResetToken
		if err := tx.NewSelect().Model(&reset).Where("token_hash = ?", tokenHash).Scan(txCtx); err != nil {
			return err
		}
		if _, err := credentialguard.LockUserMutation(txCtx, tx, reset.UserID); err != nil {
			return err
		}
		result, err := tx.NewUpdate().Model((*models.PasswordResetToken)(nil)).
			Set("used_at = ?", now).
			Where("id = ? AND used_at IS NULL AND expires_at > ?", reset.ID, now).Exec(txCtx)
		if err != nil {
			return err
		}
		rows, err := result.RowsAffected()
		if err != nil || rows != 1 {
			return sql.ErrNoRows
		}
		if ended, err = accountaccess.SetPassword(txCtx, tx, reset.UserID, newHash, accountaccess.Keep{}, now); err != nil {
			return err
		}
		return tx.NewSelect().Model((*models.UserIdentity)(nil)).
			ColumnExpr("DISTINCT provider.name").
			Join("JOIN identity_providers AS provider ON provider.id = user_identity.provider_id").
			Where("user_identity.user_id = ? AND provider.is_active", reset.UserID).
			OrderExpr("provider.name").Scan(txCtx, &linked)
	})
	return ended, linked, err
}

func (h *AuthHandler) ChangePassword(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "change-password",
		Method:      http.MethodPost,
		Path:        "/auth/password",
		Summary:     "Change the current account password",
		Tags:        []string{tagAuth},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.authenticator)},
		Errors:      []int{400, 401, 403, 429},
	}, func(ctx context.Context, input *ChangePasswordInput) (*ChangePasswordOutput, error) {
		userID := middleware.GetUserID(ctx)
		if !h.allowAuthAttempt(ratelimit.User(userID), "password-change", 5, time.Hour) {
			return nil, huma.Error429TooManyRequests("too many password change attempts")
		}
		if err := auth.ValidateNewPassword(input.Body.NewPassword); err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		user, err := h.getUserByID(ctx, userID)
		if err != nil {
			return nil, huma.Error401Unauthorized("account not found")
		}
		if h.identity != nil {
			allowed, policyErr := h.identity.PasswordCredentialAllowed(ctx, user.ID)
			if policyErr != nil {
				return nil, huma.Error500InternalServerError("failed to evaluate password policy")
			}
			if !allowed {
				return nil, huma.Error403Forbidden("local passwords are disabled by organization policy")
			}
		}
		if err := h.authorizeSensitiveAction(
			ctx,
			user,
			reauthActionPassword,
			input.Body.CurrentPassword,
			input.Body.ReauthGrant,
		); err != nil {
			return nil, err
		}
		if user.PasswordHash != "" && h.auth.CheckPassword(input.Body.NewPassword, user.PasswordHash) {
			return nil, huma.Error400BadRequest("new password must be different from the current password")
		}
		newHash, err := h.auth.HashPassword(input.Body.NewPassword)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to change password")
		}
		out, err := h.storeNewPassword(ctx, user, newHash, input.Body.EndApps)
		if errors.Is(err, credentialguard.ErrAccessEnded) {
			return nil, errSignedOut()
		}
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to change password")
		}
		out.Body.Message = "Password changed. Other browser sessions were signed out."
		out.Body.RevokedSessions = int64(out.Body.Ended.Sessions)
		return out, nil
	})
}

// storeNewPassword changes the password while the session and the password the
// person confirmed with are still the current ones.
func (h *AuthHandler) storeNewPassword(ctx context.Context, user *models.User, newHash string, endApps bool) (*ChangePasswordOutput, error) {
	out := &ChangePasswordOutput{}
	sessionID := middleware.GetSessionID(ctx)
	err := h.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		locked, err := credentialguard.LockUserMutation(txCtx, tx, user.ID)
		if err != nil {
			return err
		}
		if err := credentialguard.HoldLogin(txCtx, tx, user.ID, sessionID); err != nil {
			return err
		}
		if locked.PasswordHash != user.PasswordHash {
			return credentialguard.ErrAccessEnded
		}
		keep := accountaccess.Keep{SessionID: sessionID, Apps: !endApps}
		if out.Body.Ended, err = accountaccess.SetPassword(txCtx, tx, user.ID, newHash, keep, time.Now().UTC()); err != nil {
			return err
		}
		out.Body.APITokens, out.Body.ConnectedApps, err = accountaccess.InUse(txCtx, tx, user.ID)
		return err
	})
	return out, err
}

// errSignedOut answers a request whose sign-in ended while it ran.
func errSignedOut() error {
	return huma.Error401Unauthorized("You were signed out while this was running. Sign in again.")
}

func generatePasswordResetToken() (string, string, error) {
	bytes := make([]byte, 32)
	if _, err := rand.Read(bytes); err != nil {
		return "", "", err
	}
	raw := base64.RawURLEncoding.EncodeToString(bytes)
	return raw, hashPasswordResetToken(raw), nil
}

func hashPasswordResetToken(raw string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(raw)))
	return hex.EncodeToString(sum[:])
}
