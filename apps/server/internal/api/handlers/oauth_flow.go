package handlers

import (
	"context"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	account_saver "github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/oauthstate"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textutil"
)

func (h *OAuthHandler) ensureCanStartAccountConnection(ctx context.Context, workspaceID, userID string) error {
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelConnect); err != nil {
		return err
	}
	if err := h.accountSaver.CheckSocialAccountQuota(ctx, middleware.GetUserID(ctx), workspaceID); err != nil {
		return accountSaveProblem(err)
	}
	return nil
}

func (h *OAuthHandler) connectionIntent(ctx context.Context, raw string) (providerreadiness.ExecutionIntent, error) {
	switch providerreadiness.ExecutionIntent(strings.TrimSpace(raw)) {
	case "", providerreadiness.ExecutionIntentProduction:
		return providerreadiness.ExecutionIntentProduction, nil
	case providerreadiness.ExecutionIntentCertificationTest:
		if err := requireUnscopedInstanceAdmin(ctx, h.db); err != nil {
			return "", err
		}
		return providerreadiness.ExecutionIntentCertificationTest, nil
	default:
		return "", huma.Error400BadRequest("invalid provider readiness execution intent")
	}
}

func (h *OAuthHandler) persistedConnectionIntent(
	ctx context.Context,
	raw, userID string,
) (providerreadiness.ExecutionIntent, error) {
	intent := providerreadiness.ExecutionIntent(strings.TrimSpace(raw))
	switch intent {
	case providerreadiness.ExecutionIntentProduction:
		return intent, nil
	case providerreadiness.ExecutionIntentCertificationTest:
		if strings.TrimSpace(userID) == "" {
			return "", huma.Error403Forbidden("provider certification initiator is unavailable")
		}
		var isAdmin bool
		if err := h.db.NewSelect().
			Model((*models.User)(nil)).
			Column("is_admin").
			Where("id = ?", userID).
			Scan(ctx, &isAdmin); err != nil {
			return "", huma.Error403Forbidden("provider certification initiator is unavailable")
		}
		if !isAdmin {
			return "", huma.Error403Forbidden("provider certification requires a current instance administrator")
		}
		return intent, nil
	default:
		return "", huma.Error409Conflict("invalid or expired provider readiness execution intent")
	}
}

func (h *OAuthHandler) requireProviderConnectionCompletion(
	ctx context.Context,
	provider, instanceURL, rawIntent, userID string,
) error {
	intent, err := h.persistedConnectionIntent(ctx, rawIntent, userID)
	if err != nil {
		return err
	}
	return h.requireProviderConnection(ctx, provider, instanceURL, intent)
}

func (h *OAuthHandler) requireProviderConnection(
	ctx context.Context,
	provider, instanceURL string,
	intent providerreadiness.ExecutionIntent,
) error {
	if h.readiness == nil {
		return huma.Error409Conflict((&providerreadiness.NotReadyError{
			Decision: providerreadiness.UnavailableDecision(providerreadiness.OperationConnect),
		}).Error())
	}
	decision := h.readiness.DecideConnection(ctx, provider, instanceURL, intent)
	if decision.Connectable {
		return nil
	}
	slog.WarnContext(ctx, "provider connection blocked by readiness",
		"provider", provider,
		"instance", providerreadiness.CanonicalInstanceURL(provider, instanceURL),
		"intent", string(intent),
		"state", string(decision.State),
		"configuration", string(decision.Facts.Configuration),
		"blockers", readinessBlockerCodes(decision.Blockers),
	)
	if needsServerSetup(decision.State) {
		return providerSetupProblem()
	}
	return huma.Error409Conflict((&providerreadiness.NotReadyError{Decision: decision}).Error())
}

// needsServerSetup reports whether only the people who run this server can
// make the provider connectable.
func needsServerSetup(state providerreadiness.EffectiveState) bool {
	switch state {
	case providerreadiness.EffectiveStateNeedsConfiguration,
		providerreadiness.EffectiveStateDisabled,
		providerreadiness.EffectiveStateApprovalRequired,
		providerreadiness.EffectiveStateTrialOnly:
		return true
	default:
		return false
	}
}

func providerSetupProblem() error {
	return newProblem(http.StatusConflict, problemProviderSetupRequired,
		"This network is not set up on this server. The people who run the server can turn it on.")
}

// missingProviderProblem separates a known network without credentials here
// from a platform OpenPost does not have.
func (h *OAuthHandler) missingProviderProblem(ctx context.Context, provider, mode string, cause error) error {
	if h.readiness != nil {
		decision := h.readiness.DecideConnection(ctx, provider, mode, providerreadiness.ExecutionIntentProduction)
		if needsServerSetup(decision.State) {
			return providerSetupProblem()
		}
	}
	return huma.Error400BadRequest(cause.Error())
}

func (h *OAuthHandler) GetAuthURL(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-auth-url",
		Method:      http.MethodGet,
		Path:        "/accounts/{platform}/auth-url",
		Summary:     "Get OAuth authorization URL for a platform",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 402, 403, 409},
	}, func(ctx context.Context, input *GetAuthURLInput) (*GetAuthURLOutput, error) {
		if input.Platform == "bluesky" {
			return nil, huma.Error400BadRequest("bluesky uses app passwords, not OAuth redirect")
		}
		if input.Platform == "devnull" {
			return nil, huma.Error400BadRequest("dev/null uses SSH keys, not OAuth redirect")
		}
		if input.WorkspaceID == "" {
			return nil, huma.Error400BadRequest(errWorkspaceIDRequired)
		}

		userID := middleware.GetUserID(ctx)
		intent, err := h.connectionIntent(ctx, input.Intent)
		if err != nil {
			return nil, err
		}
		if err := h.ensureCanStartAccountConnection(ctx, input.WorkspaceID, userID); err != nil {
			return nil, err
		}

		adapter, serverNameForState, err := h.authURLProvider(ctx, input)
		if err != nil {
			return nil, err
		}
		if err := h.requireProviderConnection(ctx, input.Platform, serverNameForState, intent); err != nil {
			return nil, err
		}
		return h.generateProviderAuthURL(ctx, input, userID, adapter, serverNameForState, intent)
	})
}

func (h *OAuthHandler) authURLProvider(
	ctx context.Context,
	input *GetAuthURLInput,
) (platform.Adapter, string, error) {
	if input.ConnectionMode != "" && input.ConnectionMode != platform.ConnectionModeOAuth && input.Platform != "instagram" {
		return nil, "", huma.Error400BadRequest("connection_mode is only supported for Instagram")
	}
	if input.Platform == "instagram" {
		return h.instagramAuthURLProvider(ctx, input)
	}
	if isCompatOAuthProvider(input.Platform) {
		if input.ServerName == "" && input.InstanceURL == "" {
			return nil, "", huma.Error400BadRequest(fmt.Sprintf("server_name or instance_url required for %s", input.Platform))
		}
		adapter, instanceURL, err := h.getCompatProvider(ctx, input.Platform, input.ServerName, input.InstanceURL)
		if err != nil {
			return nil, "", huma.Error400BadRequest(err.Error())
		}
		return adapter, instanceURL, nil
	}
	adapter, err := h.getProvider(input.Platform, input.ServerName)
	if err != nil {
		return nil, "", h.missingProviderProblem(ctx, input.Platform, "", err)
	}
	if input.Platform == "discord" {
		return adapter, platform.ConnectionModeBot, nil
	}
	return adapter, "", nil
}

func (h *OAuthHandler) instagramAuthURLProvider(ctx context.Context, input *GetAuthURLInput) (platform.Adapter, string, error) {
	if input.ConnectionMode != "" && input.ConnectionMode != platform.ConnectionModeOAuth && input.ConnectionMode != platform.ConnectionModeInstagramLogin {
		return nil, "", huma.Error400BadRequest("unsupported Instagram connection mode")
	}
	mode := input.ConnectionMode
	if mode == "" {
		mode = platform.ConnectionModeOAuth
	}
	adapter, err := h.getProvider(input.Platform, mode)
	if err != nil {
		return nil, "", h.missingProviderProblem(ctx, input.Platform, mode, err)
	}
	return adapter, mode, nil
}

func (h *OAuthHandler) generateProviderAuthURL(
	ctx context.Context,
	input *GetAuthURLInput,
	userID string,
	adapter platform.Adapter,
	serverNameForState string,
	intent providerreadiness.ExecutionIntent,
) (*GetAuthURLOutput, error) {
	if input.Platform == "x" {
		return h.generateXAuthURL(ctx, input, userID, adapter, intent)
	}
	state, err := h.oauthStates.Create(ctx, oauthstate.Payload{
		UserID: userID, WorkspaceID: input.WorkspaceID, Platform: input.Platform,
		ServerName: textutil.FirstNonEmpty(serverNameForState, input.ServerName), ExecutionIntent: string(intent),
	})
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to create oauth state")
	}
	authURL, _ := adapter.GenerateAuthURL(state)
	if authURL == "" {
		return nil, huma.Error400BadRequest(fmt.Sprintf("%s does not support OAuth redirect", input.Platform))
	}
	return authURLOutput(authURL)
}

type xSignInAdapter interface {
	OAuth2Enabled() bool
	OAuth2AuthorizationURL(state, codeVerifier string) string
	GenerateAuthURLWithIntent(userID, workspaceID, executionIntent string) (string, error)
}

func (h *OAuthHandler) generateXAuthURL(
	ctx context.Context,
	input *GetAuthURLInput,
	userID string,
	adapter platform.Adapter,
	intent providerreadiness.ExecutionIntent,
) (*GetAuthURLOutput, error) {
	xAdapter, ok := adapter.(xSignInAdapter)
	if !ok {
		return nil, huma.Error500InternalServerError("x adapter type mismatch")
	}
	if xAdapter.OAuth2Enabled() {
		return h.generateXOAuth2AuthURL(ctx, input, userID, xAdapter, intent)
	}
	authURL, err := xAdapter.GenerateAuthURLWithIntent(userID, input.WorkspaceID, string(intent))
	if err != nil {
		log.Printf("[X OAuth] auth url generation failed: %v", err)
		if errors.Is(err, platform.ErrAppRefused) {
			return nil, newProblem(http.StatusConflict, problemProviderAppRefused,
				"X refused this server's app. The people who run the server need to check its keys and callback address.")
		}
		return nil, huma.Error400BadRequest("X did not start the sign-in. Try again in a moment.")
	}
	return authURLOutput(authURL)
}

// generateXOAuth2AuthURL starts OAuth 2.0 PKCE. The verifier is stored
// encrypted in the single-use OAuth state.
func (h *OAuthHandler) generateXOAuth2AuthURL(
	ctx context.Context,
	input *GetAuthURLInput,
	userID string,
	xAdapter xSignInAdapter,
	intent providerreadiness.ExecutionIntent,
) (*GetAuthURLOutput, error) {
	verifier, err := platform.NewXOAuth2CodeVerifier()
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to create oauth state")
	}
	encryptedVerifier, err := h.crypto.Encrypt(verifier)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to create oauth state")
	}
	state, err := h.oauthStates.Create(ctx, oauthstate.Payload{
		UserID: userID, WorkspaceID: input.WorkspaceID, Platform: input.Platform,
		ExecutionIntent: string(intent), CodeVerifierEncrypted: encryptedVerifier,
	})
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to create oauth state")
	}
	return authURLOutput(xAdapter.OAuth2AuthorizationURL(state, verifier))
}

func authURLOutput(address string) (*GetAuthURLOutput, error) {
	target, err := browserTarget(address)
	if err != nil {
		return nil, err
	}
	resp := &GetAuthURLOutput{}
	resp.Body.URL = target
	return resp, nil
}

// isXOAuth1Callback reports an OAuth 1.0a callback, which carries the request
// token instead of OAuth state.
func isXOAuth1Callback(input *OAuthCallbackInput) bool {
	return input.Platform == "x" && (input.OAuthToken != "" || input.Denied != "")
}

func (h *OAuthHandler) Callback(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "oauth-callback",
		Method:      http.MethodGet,
		Path:        "/accounts/{platform}/callback",
		Summary:     "Handle OAuth callback from provider",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.OptionalAuthMiddleware(api, h.auth)},
		Errors:      []int{400},
		Hidden:      true,
	}, func(ctx context.Context, input *OAuthCallbackInput) (*huma.StreamResponse, error) {
		if resp, err := h.oauthCallbackDenialResponse(ctx, input); err != nil || resp != nil {
			return resp, err
		}
		session, resp, err := h.resolveOAuthCallbackSession(ctx, input)
		if err != nil || resp != nil {
			return resp, err
		}
		if resp, err := h.resolveOAuthCallbackAdapter(ctx, input, session); err != nil || resp != nil {
			return resp, err
		}
		return h.finishOAuthCallback(ctx, input, session)
	})
}

func (h *OAuthHandler) finishOAuthCallback(ctx context.Context, input *OAuthCallbackInput, session *oauthCallbackSession) (*huma.StreamResponse, error) {
	if err := h.requireProviderConnectionCompletion(
		ctx, input.Platform, session.instanceRef, session.executionIntent, session.userID,
	); err != nil {
		return h.redirectWithOAuthFailure(ctx, input.Platform, "connection_unavailable", err, session.workspaceID)
	}

	tokenResp, err := session.adapter.ExchangeCode(ctx, input.Code, session.extra)
	if err != nil {
		return h.redirectWithOAuthFailure(ctx, input.Platform, "token_exchange_failed", err, session.workspaceID)
	}

	if err := h.requireProviderConnectionCompletion(
		ctx, input.Platform, session.instanceRef, session.executionIntent, session.userID,
	); err != nil {
		return h.redirectWithOAuthFailure(ctx, input.Platform, "connection_unavailable", err, session.workspaceID)
	}

	if selector, ok := session.adapter.(platform.AccountSelectionAdapter); ok && (input.Platform != "instagram" || session.instanceRef != platform.ConnectionModeInstagramLogin) {
		profile, profileErr := session.adapter.GetProfile(ctx, tokenResp.AccessToken)
		if profileErr != nil {
			logAccountConnectionError(input.Platform, "selection_profile_fetch_failed", profileErr)
		} else if profile != nil && profile.ID != "" {
			if tokenResp.Extra == nil {
				tokenResp.Extra = map[string]string{}
			}
			tokenResp.Extra[platform.GrantSubjectKey] = profile.ID
		}
		return h.saveAccountSelectionAndRedirect(
			ctx, session.userID, input.Platform, session.workspaceID, session.instanceRef,
			session.executionIntent, tokenResp, selector,
		)
	}

	identity, profile, err := platform.VerifyProfile(ctx, input.Platform, session.adapter, tokenResp)
	if errors.Is(err, platform.ErrIdentityMismatch) {
		return h.redirectWithOAuthFailure(ctx, input.Platform, "identity_mismatch", err, session.workspaceID)
	}
	if err != nil {
		return h.redirectWithOAuthFailure(ctx, input.Platform, "profile_fetch_failed", err, session.workspaceID)
	}

	return h.saveAccountAndRedirect(
		ctx, session.userID, input.Platform, session.workspaceID, session.instanceRef, session.executionIntent,
		identity, profile, tokenResp, session.adapter,
	)
}

func (h *OAuthHandler) oauthCallbackDenialResponse(ctx context.Context, input *OAuthCallbackInput) (*huma.StreamResponse, error) {
	if input.Platform == "x" && input.Denied != "" {
		input.OAuthToken = input.Denied
		workspaceID := h.callbackErrorWorkspace(ctx, input)
		return h.redirectWithOAuthCancelled(ctx, input.Platform, workspaceID)
	}
	if input.Error != "" {
		workspaceID := h.callbackErrorWorkspace(ctx, input)
		if strings.EqualFold(input.Error, "access_denied") || strings.EqualFold(input.Error, "cancelled") {
			return h.redirectWithOAuthCancelled(ctx, input.Platform, workspaceID)
		}
		return h.redirectWithOAuthFailure(ctx, input.Platform, "authorization_failed", nil, workspaceID)
	}

	if input.Code == "" && input.OAuthToken == "" {
		return h.redirectWithOAuthFailure(ctx, input.Platform, "missing_code", nil)
	}
	return nil, nil
}

type oauthCallbackSession struct {
	workspaceID     string
	userID          string
	executionIntent string
	instanceRef     string
	adapter         platform.Adapter
	extra           map[string]string
}

// oauthCallbackFailure is a callback rejection reported through the feedback
// redirect.
type oauthCallbackFailure struct {
	reason      string
	cause       error
	workspaceID string
}

func (h *OAuthHandler) resolveOAuthCallbackSession(ctx context.Context, input *OAuthCallbackInput) (*oauthCallbackSession, *huma.StreamResponse, error) {
	var (
		session *oauthCallbackSession
		failure *oauthCallbackFailure
	)
	if isXOAuth1Callback(input) {
		session, failure = h.xOAuth1CallbackSession(input)
	} else {
		session, failure = h.stateCallbackSession(ctx, input)
	}
	if failure != nil {
		resp, err := h.redirectWithOAuthFailure(ctx, input.Platform, failure.reason, failure.cause, failure.workspaceID)
		return nil, resp, err
	}
	workspaceID, userID, executionIntent, instanceRef := session.workspaceID, session.userID, session.executionIntent, session.instanceRef

	if middleware.GetUserID(ctx) == "" || middleware.GetUserID(ctx) != userID {
		resp, err := h.redirectWithOAuthFailure(ctx, input.Platform, "session_mismatch", nil, workspaceID)
		return nil, resp, err
	}
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelConnect); err != nil {
		resp, err := h.redirectWithOAuthFailure(ctx, input.Platform, "workspace_access_denied", err, workspaceID)
		return nil, resp, err
	}
	if err := h.requireProviderConnectionCompletion(
		ctx, input.Platform, instanceRef, executionIntent, userID,
	); err != nil {
		resp, err := h.redirectWithOAuthFailure(ctx, input.Platform, "connection_unavailable", err, workspaceID)
		return nil, resp, err
	}

	return session, nil, nil
}

// xOAuth1CallbackSession resolves an X OAuth 1.0a callback from its request
// token.
func (h *OAuthHandler) xOAuth1CallbackSession(input *OAuthCallbackInput) (*oauthCallbackSession, *oauthCallbackFailure) {
	adapter, err := h.getProvider(input.Platform, input.ServerName)
	if err != nil {
		return nil, &oauthCallbackFailure{reason: "provider_unavailable", cause: err}
	}
	xAdapter, ok := adapter.(*platform.XAdapter)
	if !ok {
		return nil, &oauthCallbackFailure{reason: "provider_unavailable"}
	}
	requestMeta, ok := xAdapter.GetRequestMetaForRequestToken(input.OAuthToken)
	if !ok {
		return nil, &oauthCallbackFailure{reason: "invalid_state"}
	}
	return &oauthCallbackSession{
		workspaceID: requestMeta.WorkspaceID, userID: requestMeta.UserID, executionIntent: requestMeta.ExecutionIntent,
		adapter: adapter, extra: map[string]string{"oauth_token": input.OAuthToken, "oauth_verifier": input.Verifier},
	}, nil
}

// stateCallbackSession resolves an OAuth 2.0 callback from its one-time state.
func (h *OAuthHandler) stateCallbackSession(ctx context.Context, input *OAuthCallbackInput) (*oauthCallbackSession, *oauthCallbackFailure) {
	statePayload, err := h.oauthStates.Consume(ctx, input.State)
	if err != nil || statePayload.Platform != input.Platform {
		return nil, &oauthCallbackFailure{reason: "invalid_state"}
	}
	session := &oauthCallbackSession{
		workspaceID: statePayload.WorkspaceID, userID: statePayload.UserID, executionIntent: statePayload.ExecutionIntent,
		extra: map[string]string{},
	}
	if input.Platform == "x" {
		verifier, err := h.crypto.Decrypt(statePayload.CodeVerifierEncrypted)
		if err != nil || verifier == "" {
			return nil, &oauthCallbackFailure{reason: "invalid_state", workspaceID: session.workspaceID}
		}
		session.extra["code_verifier"] = verifier
	}
	switch input.Platform {
	case mastodonProvider, pixelfedProvider, "instagram":
		input.ServerName = statePayload.ServerName
		session.instanceRef = statePayload.ServerName
	case "discord":
		session.instanceRef = platform.ConnectionModeBot
	}
	return session, nil
}

func (h *OAuthHandler) resolveOAuthCallbackAdapter(ctx context.Context, input *OAuthCallbackInput, session *oauthCallbackSession) (*huma.StreamResponse, error) {
	if session.adapter == nil {
		var err error
		if isCompatOAuthProvider(input.Platform) {
			session.adapter, _, err = h.getCompatProvider(ctx, input.Platform, input.ServerName, "")
			if err != nil {
				resp, err := h.redirectWithOAuthFailure(ctx, input.Platform, "provider_unavailable", err, session.workspaceID)
				return resp, err
			}
			session.instanceRef = mastodonInstanceURL(session.adapter)
		} else {
			session.adapter, err = h.getProvider(input.Platform, input.ServerName)
			if err != nil {
				resp, err := h.redirectWithOAuthFailure(ctx, input.Platform, "provider_unavailable", err, session.workspaceID)
				return resp, err
			}
		}
	}
	return nil, nil
}

func (h *OAuthHandler) callbackErrorWorkspace(ctx context.Context, input *OAuthCallbackInput) string {
	if isXOAuth1Callback(input) {
		adapter, err := h.getProvider(input.Platform, input.ServerName)
		if err != nil {
			return ""
		}
		xAdapter, ok := adapter.(*platform.XAdapter)
		if !ok {
			return ""
		}
		meta, ok := xAdapter.GetRequestMetaForRequestToken(input.OAuthToken)
		if ok {
			return meta.WorkspaceID
		}
		return ""
	}
	payload, err := h.oauthStates.Consume(ctx, input.State)
	if err != nil || payload.Platform != input.Platform {
		return ""
	}
	return payload.WorkspaceID
}

func (h *OAuthHandler) saveAccountAndRedirect(
	ctx context.Context,
	userID, platformName, workspaceID, instanceURL, executionIntent string,
	identity platform.Identity,
	profile *platform.UserProfile,
	tokenResp *platform.TokenResult,
	adapter platform.Adapter,
) (*huma.StreamResponse, error) {
	if err := h.requireProviderConnectionCompletion(
		ctx, platformName, instanceURL, executionIntent, userID,
	); err != nil {
		return h.redirectWithOAuthFailure(ctx, platformName, "connection_unavailable", err, workspaceID)
	}

	account, err := h.accountSaver.SaveAccountFromInput(ctx, account_saver.SaveAccountInput{
		Actor:            workspaceActor(ctx, userID),
		UserID:           userID,
		WorkspaceID:      workspaceID,
		Identity:         identity,
		AccountUsername:  profile.Username,
		AccountAvatarURL: profile.AvatarURL,
		Token:            tokenResp,
		CapabilityState:  h.fediverseCapabilityState(ctx, platformName, instanceURL, profile),
		Grant:            authorizationGrantInput(adapter),
	})
	if err != nil {
		return h.redirectWithOAuthFailure(ctx, platformName, "account_save_failed", err, workspaceID)
	}
	firstConnection := account.ClaimedFirst
	h.captureDestinationConnected(ctx, userID, workspaceID, platformName, 1, firstConnection)

	log.Printf("[Callback] Account saved successfully: ID=%s", account.ID)
	if firstConnection {
		return redirectResponse(h.composerConnectionURL(workspaceID, []string{account.ID})), nil
	}
	return redirectResponse(h.accountManagementSetupRedirectURL(workspaceID, []string{account.ID})), nil
}

func redirectResponse(location string) *huma.StreamResponse {
	return &huma.StreamResponse{
		Body: func(ctx huma.Context) {
			ctx.SetHeader("Location", location)
			ctx.SetStatus(http.StatusTemporaryRedirect)
		},
	}
}

func (h *OAuthHandler) composerConnectionURL(workspaceID string, accountIDs []string) string {
	query := url.Values{}
	query.Set("workspace_id", workspaceID)
	query.Set("account_ids", strings.Join(accountIDs, ","))
	return h.frontendURL + "/?" + query.Encode()
}

func (h *OAuthHandler) accountManagementSetupRedirectURL(workspaceID string, accountIDs []string) string {
	query := url.Values{}
	query.Set("tab", "accounts")
	if workspaceID != "" {
		query.Set("workspace_id", workspaceID)
	}
	if len(accountIDs) > 0 {
		query.Set("setup_accounts", strings.Join(accountIDs, ","))
	}
	return h.frontendURL + "/settings?" + query.Encode()
}

func (h *OAuthHandler) normalizedAccountConnectionResponse(workspaceID string, accounts []*models.SocialAccount, openFreshComposer bool) AccountConnectionResponse {
	accountIDs := make([]string, 0, len(accounts))
	for _, a := range accounts {
		accountIDs = append(accountIDs, a.ID)
	}
	firstID := ""
	if len(accounts) > 0 {
		firstID = accounts[0].ID
	}
	return AccountConnectionResponse{
		WorkspaceID:       workspaceID,
		AccountID:         firstID,
		AccountIDs:        accountIDs,
		OpenFreshComposer: openFreshComposer,
	}
}

// accountLimitProblem refuses one account more than the plan has.
func accountLimitProblem() error {
	return newProblem(http.StatusPaymentRequired, problemSocialAccountLimit,
		"This workspace has used every social account in its plan. Disconnect one, or choose a larger plan.")
}

// accountSaveProblem says why a verified account was not connected. Whatever is
// not a rule of ours is a failure of ours, and is reported as one.
func accountSaveProblem(err error) error {
	var limit account_saver.SocialAccountLimitError
	switch {
	case errors.As(err, &limit) && limit == entitlements.ReasonNoSubscription:
		return planRequiredProblem()
	case errors.As(err, &limit):
		return accountLimitProblem()
	case errors.Is(err, account_saver.ErrWorkspaceAccess):
		return newProblem(http.StatusForbidden, problemWorkspaceRoleRequired, workspaceLevelDenials[workspaceaccess.LevelConnect])
	case errors.Is(err, account_saver.ErrAccountOnAnotherServer):
		return huma.Error409Conflict("This account is already connected through another server. Disconnect it in OpenPost, then connect it again.")
	default:
		return huma.Error500InternalServerError("OpenPost could not save this connection. Try again.", err)
	}
}

func (h *OAuthHandler) ExchangeCode(api huma.API) {
	for _, provider := range []string{mastodonProvider, pixelfedProvider} {
		h.registerCompatExchangeCode(api, provider)
	}
}

func (h *OAuthHandler) registerCompatExchangeCode(api huma.API, provider string) {
	displayName := compatProviderDisplayName(provider)
	huma.Register(api, huma.Operation{
		OperationID: "exchange-" + provider + "-code",
		Method:      http.MethodPost,
		Path:        "/accounts/" + provider + "/exchange",
		Summary:     "Exchange " + displayName + " OOB authorization code",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 402, 403, 424, 429, 502},
	}, func(ctx context.Context, input *ExchangeCodeInput) (*ExchangeCodeOutput, error) {
		return h.exchangeCompatCode(ctx, provider, input)
	})
}

func compatConnectCall(provider string) outsideCall {
	again := "Start again and approve everything it asks for."
	return outsideCall{service: "your " + compatProviderDisplayName(provider) + " server", doing: "connect this account", signIn: again, refused: again}
}

// compatExchangeError tells a code the server refused from a server that did
// not help. People paste the code by hand, and it works once.
func compatExchangeError(ctx context.Context, provider string, err error) error {
	var answer *platform.HTTPError
	if errors.As(err, &answer) {
		switch answer.StatusCode {
		case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden, http.StatusUnprocessableEntity:
			return huma.Error400BadRequest("Your " + compatProviderDisplayName(provider) +
				" server did not accept this code. A code works once and soon expires, so get a new one and paste all of it.")
		}
	}
	return compatConnectCall(provider).failed(ctx, err)
}

func (h *OAuthHandler) exchangeCompatCode(ctx context.Context, provider string, input *ExchangeCodeInput) (*ExchangeCodeOutput, error) {
	userID := middleware.GetUserID(ctx)
	intent, err := h.connectionIntent(ctx, input.Body.Intent)
	if err != nil {
		return nil, err
	}
	if err := h.ensureCanStartAccountConnection(ctx, input.Body.WorkspaceID, userID); err != nil {
		return nil, err
	}
	serverName := strings.TrimRight(strings.TrimSpace(input.Body.ServerName), "/")
	requestedInstance := textutil.FirstNonEmpty(strings.TrimRight(strings.TrimSpace(input.Body.InstanceURL), "/"), serverName)
	if strings.TrimSpace(input.Body.InstanceURL) == "" {
		if adapter, lookupErr := h.getProvider(provider, requestedInstance); lookupErr == nil {
			requestedInstance = textutil.FirstNonEmpty(mastodonInstanceURL(adapter), requestedInstance)
		}
	}
	if err := h.requireProviderConnection(ctx, provider, requestedInstance, intent); err != nil {
		return nil, err
	}

	adapter, _, err := h.getCompatProvider(ctx, provider, serverName, input.Body.InstanceURL)
	if err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	instanceURL := mastodonInstanceURL(adapter)
	if err := h.requireProviderConnectionCompletion(
		ctx, provider, instanceURL, string(intent), userID,
	); err != nil {
		return nil, err
	}

	tokenResp, err := adapter.ExchangeCode(ctx, input.Body.Code, nil)
	if err != nil {
		logAccountConnectionError(provider, "token_exchange_failed", err)
		return nil, compatExchangeError(ctx, provider, err)
	}
	if err := h.requireProviderConnectionCompletion(
		ctx, provider, instanceURL, string(intent), userID,
	); err != nil {
		return nil, err
	}

	identity, profile, err := platform.VerifyProfile(ctx, provider, adapter, tokenResp)
	if err != nil {
		logAccountConnectionError(provider, "compat_profile_fetch_failed", err)
		return nil, compatConnectCall(provider).failed(ctx, err)
	}

	if err := h.requireProviderConnectionCompletion(
		ctx, provider, instanceURL, string(intent), userID,
	); err != nil {
		return nil, err
	}

	account, err := h.accountSaver.SaveAccountFromInput(ctx, account_saver.SaveAccountInput{
		Actor:            workspaceActor(ctx, userID),
		UserID:           userID,
		WorkspaceID:      input.Body.WorkspaceID,
		Identity:         identity,
		AccountUsername:  profile.Username,
		AccountAvatarURL: profile.AvatarURL,
		Token:            tokenResp,
		CapabilityState:  h.fediverseCapabilityState(ctx, provider, instanceURL, profile),
		Grant:            authorizationGrantInput(adapter),
	})
	if err != nil {
		log.Printf("[ExchangeCode] Failed to save account: %v", err)
		return nil, accountSaveProblem(err)
	}

	log.Printf("[ExchangeCode] Account saved successfully")
	resp := h.accountsConnected(ctx, input.Body.WorkspaceID, []*models.SocialAccount{account})
	return &ExchangeCodeOutput{Body: resp}, nil
}
