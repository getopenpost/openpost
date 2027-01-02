package middleware

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/automationcatalog"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textutil"
)

type contextKey string

const (
	UserIDKey          contextKey = "user_id"
	EmailKey           contextKey = "email"
	WorkspaceIDKey     contextKey = "workspace_id"
	SessionIDKey       contextKey = "session_id"
	TokenIDKey         contextKey = "token_id"
	ClientIDKey        contextKey = "client_id"
	ClientNameKey      contextKey = "client_name"
	ScopeKey           contextKey = "scope"
	audienceKey        contextKey = "audience"
	InstallationIDKey  contextKey = "external_app_installation_id"
	DelegatedScopesKey contextKey = "external_app_delegated_scopes"
	errorKey           contextKey = "error"

	// bearerPrefix is the canonical HTTP Authorization scheme this
	// middleware accepts. Centralised as a const to satisfy
	// golangci-lint's goconst rule across all three middleware
	// implementations (AuthMiddleware, JWTMiddleware, BearerMiddleware).
	bearerPrefix      = "Bearer"
	sessionCookieName = "openpost_session"

	// BearerSecurityScheme and SessionCookieSecurityScheme are the OpenAPI
	// security scheme names declared on the contract and enforced here.
	BearerSecurityScheme        = "bearerAuth"
	SessionCookieSecurityScheme = "sessionCookie"

	// invalidTokenChallenge marks a 401 as a rejected session or token. Action
	// checks such as recent reauthentication also answer 401, so browser clients
	// clear local session state only for responses that carry this challenge.
	// RFC 9110 requires a challenge on every 401 response.
	invalidTokenChallenge = `Bearer error="invalid_token"`
)

// SessionOnlySecurity declares that an operation accepts only a signed-in user
// session (browser cookie, mobile bearer session JWT, or trusted proxy session)
// and refuses API tokens of every scope.
var SessionOnlySecurity = []map[string][]string{{SessionCookieSecurityScheme: {}}}

// OptionalSessionOnlySecurity declares that an operation accepts either no
// credential or a signed-in user session, ignoring API tokens.
var OptionalSessionOnlySecurity = []map[string][]string{{}, {SessionCookieSecurityScheme: {}}}

// OptionalSecurity declares that an operation answers anonymously without a
// credential and accepts sessions and API tokens.
var OptionalSecurity = []map[string][]string{{}, {BearerSecurityScheme: {}}, {SessionCookieSecurityScheme: {}}}

var errAuthenticationUnavailable = errors.New("authentication unavailable")

type Principal struct {
	UserID          string
	Email           string
	Scope           string
	WorkspaceID     string
	Audience        string
	ClientID        string
	ClientName      string
	TokenPrefix     string
	SessionID       string
	TokenID         string
	InstallationID  string
	DelegatedScopes string
}

type Authenticator interface {
	AuthenticateBearer(ctx context.Context, token string) (*Principal, error)
}

// IsSession reports whether the principal represents a signed-in user session
// (web cookie, mobile bearer session JWT, or trusted proxy JWT) rather than an
// API token, delegated application, or workspace-bound credential.
func (p *Principal) IsSession() bool {
	if p == nil || strings.TrimSpace(p.UserID) == "" {
		return false
	}
	return strings.TrimSpace(p.Scope) == "" &&
		strings.TrimSpace(p.TokenID) == "" &&
		strings.TrimSpace(p.ClientID) == "" &&
		strings.TrimSpace(p.TokenPrefix) == "" &&
		strings.TrimSpace(p.InstallationID) == "" &&
		strings.TrimSpace(p.Audience) == "" &&
		strings.TrimSpace(p.DelegatedScopes) == "" &&
		strings.TrimSpace(p.WorkspaceID) == ""
}

// IsSessionContext reports whether the authenticated context came from a
// signed-in user session rather than an API token or workspace-bound credential.
func IsSessionContext(ctx context.Context) bool {
	actor := Actor(ctx)
	return actor.UserID != "" &&
		actor.Scope == "" &&
		actor.TokenID == "" &&
		actor.ClientID == "" &&
		actor.ExternalInstallationID == "" &&
		actor.Audience == "" &&
		actor.DelegatedScopes == "" &&
		actor.CredentialWorkspaceID == ""
}

// OperationRequiresSession reports whether an operation's declared OpenAPI
// security accepts only a signed-in session (not bearerAuth API tokens).
func OperationRequiresSession(operation *huma.Operation) bool {
	if operation == nil || len(operation.Security) == 0 {
		return false
	}
	hasSession := false
	for _, requirement := range operation.Security {
		if len(requirement) == 0 {
			return false
		}
		if _, allowsBearer := requirement[BearerSecurityScheme]; allowsBearer {
			return false
		}
		if _, allowsSession := requirement[SessionCookieSecurityScheme]; allowsSession {
			hasSession = true
		}
	}
	return hasSession
}

func operationRejectsAPITokens(operation *huma.Operation) bool {
	if operation == nil || len(operation.Security) == 0 {
		return false
	}
	hasSession := false
	for _, requirement := range operation.Security {
		if _, allowsBearer := requirement[BearerSecurityScheme]; allowsBearer {
			return false
		}
		if _, allowsSession := requirement[SessionCookieSecurityScheme]; allowsSession {
			hasSession = true
		}
	}
	return hasSession
}

func sessionRequiredMessage(method string) string {
	if method == http.MethodGet || method == http.MethodHead {
		return "Sign in to OpenPost to open this. API tokens cannot."
	}
	return "Sign in to OpenPost to change this. API tokens cannot."
}

const RESTOperationUploadMediaSessionContent = "upload-media-session-content"

// tokenSelfOperations are the identity operations any user API token may call:
// reading who the token belongs to, signing out and revoking itself (enforced
// to the caller's own token ID by the handlers).
var tokenSelfOperations = operationSet("get-me", "logout", "revoke-api-token")

// PrincipalCanAccessREST applies the same scope and audience contract used by
// Huma and legacy Echo authentication. A legacy route with no operation ID is
// available only to browser sessions and cli:full credentials.
func PrincipalCanAccessREST(principal *Principal, operationID ...string) bool {
	if principal == nil {
		return false
	}
	if principal.Scope == apitokens.ScopeExternalApp {
		return strings.TrimSpace(principal.Audience) != "" && externalAppOperationAllowed(principal, operationID)
	}
	if strings.TrimSpace(principal.Audience) != "" {
		return false
	}
	switch strings.TrimSpace(principal.Scope) {
	case "", apitokens.ScopeCLI:
		return true
	case apitokens.ScopeAPIRead:
		return operationAllowed(operationID, tokenSelfOperations) ||
			catalogOperationAllowed(operationID, automationcatalog.AccessRead) ||
			operationAllowed(operationID, legacyRESTReadOperations)
	case apitokens.ScopeAPIWrite:
		return operationAllowed(operationID, tokenSelfOperations) ||
			catalogOperationAllowed(operationID, automationcatalog.AccessRead, automationcatalog.AccessWrite) ||
			operationAllowed(operationID, legacyRESTReadOperations) ||
			operationAllowed(operationID, legacyRESTWriteOperations)
	default:
		return false
	}
}

func externalAppOperationAllowed(principal *Principal, operationIDs []string) bool {
	if strings.TrimSpace(principal.InstallationID) == "" || len(operationIDs) != 1 {
		return false
	}
	return delegatedOperationAllowed(principal.DelegatedScopes, operationIDs[0])
}

// delegatedOperations maps every REST operation an application installation may
// call to the scope it needs.
var delegatedOperations = map[string]string{
	"list-workspaces":                      "workspace:read",
	"list-accounts":                        "accounts:read",
	"lookup-account-mentions":              "accounts:read",
	"list-media":                           "media:read",
	"list-publications":                    "publications:read",
	"get-publication":                      "publications:read",
	"list-publication-events":              "publications:read",
	"validate-publication":                 "publications:read",
	"preview-text-card":                    "publications:read",
	"create-publication":                   "drafts:write",
	"update-publication":                   "drafts:write",
	"upsert-publication-renditions":        "drafts:write",
	"create-media-upload-session":          "media:write",
	RESTOperationUploadMediaSessionContent: "media:write",
	"complete-media-upload-session":        "media:write",
	"sign-media-upload-session-parts":      "media:write",
	"abort-media-upload-session":           "media:write",
	"prepare-media-image":                  "media:write",
	"optimize-media-image":                 "media:write",
	"schedule-publication":                 "publications:schedule",
	"publish-publication-now":              "publications:publish",
	"cancel-publication":                   "publications:cancel",
	"create-external-webhook":              "events:subscribe",
	"list-external-webhooks":               "events:subscribe",
	"list-external-webhook-deliveries":     "events:subscribe",
	"delete-external-webhook":              "events:subscribe",
}

// DelegatedOperations returns the REST operations an installation may call and
// the scope each one needs.
func DelegatedOperations() map[string]string { return maps.Clone(delegatedOperations) }

func delegatedOperationAllowed(scopeSet, operationID string) bool {
	scopes := make(map[string]struct{})
	for _, scope := range strings.Fields(scopeSet) {
		scopes[scope] = struct{}{}
	}
	requiredScope, ok := delegatedOperations[strings.TrimSpace(operationID)]
	if !ok {
		return false
	}
	_, ok = scopes[requiredScope]
	return ok
}

func catalogOperationAllowed(operationIDs []string, allowed ...automationcatalog.Access) bool {
	if len(operationIDs) != 1 {
		return false
	}
	operation, ok := automationcatalog.Lookup(strings.TrimSpace(operationIDs[0]))
	if !ok {
		return false
	}
	for _, access := range allowed {
		if operation.Access == access {
			return true
		}
	}
	return false
}

func operationAllowed(operationIDs []string, allowed map[string]struct{}) bool {
	if len(operationIDs) != 1 {
		return false
	}
	_, ok := allowed[strings.TrimSpace(operationIDs[0])]
	return ok
}

// Legacy Echo routes remain denied to scoped REST tokens unless they are
// named here and register the same operation ID with BearerMiddleware. The
// instance-hosted upload content step is the one intentional exception because
// it is part of the Huma create -> content -> complete upload-session contract.
var legacyRESTReadOperations = operationSet()

var legacyRESTWriteOperations = operationSet(
	RESTOperationUploadMediaSessionContent,
)

// RESTScopeOperationCatalog returns stable snapshots of the curated REST
// operation allowlists. Keeping enumeration beside the authorization lookup
// lets contract tests compare every entry with the registered Huma surface.
func RESTScopeOperationCatalog() (read []string, write []string) {
	for _, operation := range automationcatalog.All() {
		switch operation.Access {
		case automationcatalog.AccessRead:
			read = append(read, operation.OperationID)
		case automationcatalog.AccessWrite:
			write = append(write, operation.OperationID)
		}
	}
	return read, write
}

// LegacyRESTScopeOperationCatalog returns the explicitly curated Echo-route
// operations. These IDs are kept separate from the registered Huma catalog so
// an unnamed legacy route cannot inherit api:read or api:write accidentally.
func LegacyRESTScopeOperationCatalog() (read []string, write []string) {
	read = operationIDs(legacyRESTReadOperations)
	write = operationIDs(legacyRESTWriteOperations)
	return read, write
}

func operationIDs(operations map[string]struct{}) []string {
	ids := make([]string, 0, len(operations))
	for operationID := range operations {
		ids = append(ids, operationID)
	}
	sort.Strings(ids)
	return ids
}

func operationSet(operationIDs ...string) map[string]struct{} {
	set := make(map[string]struct{}, len(operationIDs))
	for _, operationID := range operationIDs {
		set[operationID] = struct{}{}
	}
	return set
}

type SessionValidator interface {
	ValidateSession(ctx context.Context, userID, sessionID string) (*models.UserSession, error)
}

type JWTAuthenticator struct {
	service  *auth.Service
	sessions SessionValidator
}

func NewJWTAuthenticator(service *auth.Service) *JWTAuthenticator {
	return &JWTAuthenticator{service: service}
}

func NewJWTAuthenticatorWithSessions(service *auth.Service, sessionValidator SessionValidator) *JWTAuthenticator {
	return &JWTAuthenticator{service: service, sessions: sessionValidator}
}

func (a *JWTAuthenticator) AuthenticateBearer(ctx context.Context, token string) (*Principal, error) {
	claims, err := a.service.ValidateToken(token)
	if err != nil {
		return nil, err
	}
	if claims.SessionID != "" && a.sessions != nil {
		if _, err := a.sessions.ValidateSession(ctx, claims.UserID, claims.SessionID); err != nil {
			if isInvalidSessionError(err) {
				return nil, err
			}
			return nil, authenticationUnavailableError(err)
		}
	}
	return &Principal{UserID: claims.UserID, Email: claims.Email, SessionID: claims.SessionID}, nil
}

type CompositeService struct {
	jwt       Authenticator
	apiTokens *apitokens.Service
}

func NewCompositeServiceWithSessions(
	jwtService *auth.Service,
	apiTokenService *apitokens.Service,
	sessionValidator SessionValidator,
) *CompositeService {
	return &CompositeService{
		jwt:       NewJWTAuthenticatorWithSessions(jwtService, sessionValidator),
		apiTokens: apiTokenService,
	}
}

func (s *CompositeService) AuthenticateBearer(ctx context.Context, token string) (*Principal, error) {
	principal, err := s.jwt.AuthenticateBearer(ctx, token)
	if err == nil {
		return principal, nil
	}
	if s.apiTokens == nil || !strings.HasPrefix(strings.TrimSpace(token), apitokens.TokenPrefix+"_") {
		return nil, err
	}

	apiPrincipal, apiErr := s.apiTokens.ValidateToken(ctx, token)
	if apiErr != nil {
		if isInvalidAPITokenError(apiErr) {
			return nil, apiErr
		}
		return nil, authenticationUnavailableError(apiErr)
	}
	return &Principal{
		UserID:          apiPrincipal.UserID,
		Email:           apiPrincipal.Email,
		Scope:           apiPrincipal.Scope,
		WorkspaceID:     apiPrincipal.WorkspaceID,
		Audience:        apiPrincipal.Audience,
		ClientID:        textutil.FirstNonEmpty(apiPrincipal.ClientID, apiPrincipal.TokenID),
		TokenID:         apiPrincipal.TokenID,
		ClientName:      apiPrincipal.TokenName,
		TokenPrefix:     apiPrincipal.TokenPrefix,
		InstallationID:  apiPrincipal.InstallationID,
		DelegatedScopes: apiPrincipal.DelegatedScopes,
	}, nil
}

// writeUnauthorized reports a rejected credential with the challenge that marks
// session invalidity, so clients do not treat an action-level 401 as a sign-out.
func writeUnauthorized(api huma.API, ctx huma.Context, message string) {
	ctx.SetHeader("WWW-Authenticate", invalidTokenChallenge)
	_ = huma.WriteErr(api, ctx, http.StatusUnauthorized, message)
}

func echoUnauthorized(c echo.Context, message string) error {
	c.Response().Header().Set("WWW-Authenticate", invalidTokenChallenge)
	return c.JSON(http.StatusUnauthorized, map[string]string{string(errorKey): message})
}

func AuthMiddleware(api huma.API, authenticator Authenticator) func(ctx huma.Context, next func(huma.Context)) {
	return func(ctx huma.Context, next func(huma.Context)) {
		authHeader := ctx.Header("Authorization")
		token, cookieAuth := requestAuthToken(authHeader, ctx.Header("Cookie"))
		if token == "" {
			writeUnauthorized(api, ctx, "missing authorization header")
			return
		}
		if cookieAuth && !cookieRequestAllowed(ctx.Method(), ctx.Header("Origin"), ctx.Host(), requestScheme(ctx)) {
			_ = huma.WriteErr(api, ctx, http.StatusForbidden, "cross-site session request rejected")
			return
		}
		principal, err := authenticator.AuthenticateBearer(ctx.Context(), token)
		if err != nil {
			if ctx.Context().Err() != nil {
				return
			}
			if isAuthenticationUnavailable(err) {
				_ = huma.WriteErr(api, ctx, http.StatusServiceUnavailable, "authentication is temporarily unavailable")
				return
			}
			writeUnauthorized(api, ctx, "invalid or expired token")
			return
		}
		if SessionOriginRejected(principal, ctx.Header("Origin"), ctx.Host(), requestScheme(ctx)) {
			_ = huma.WriteErr(api, ctx, http.StatusForbidden, "cross-site session request rejected")
			return
		}
		if OperationRequiresSession(ctx.Operation()) && !principal.IsSession() {
			_ = huma.WriteErr(api, ctx, http.StatusForbidden, sessionRequiredMessage(ctx.Method()))
			return
		}
		if !PrincipalCanAccessREST(principal, contextOperationID(ctx)) {
			_ = huma.WriteErr(api, ctx, http.StatusForbidden, "token is not authorized for this API resource")
			return
		}

		next(withHumaPrincipal(ctx, principal))
	}
}

// OptionalAuthMiddleware attaches a valid REST principal when one is present.
// Missing and invalid credentials continue anonymously. Availability errors
// return 503 so clients do not mistake an outage for a signed-out user.
func OptionalAuthMiddleware(api huma.API, authenticator Authenticator) func(ctx huma.Context, next func(huma.Context)) {
	return func(ctx huma.Context, next func(huma.Context)) {
		authHeader := ctx.Header("Authorization")
		token, cookieAuth := requestAuthToken(authHeader, ctx.Header("Cookie"))
		if token == "" {
			next(ctx)
			return
		}
		if cookieAuth && !cookieRequestAllowed(ctx.Method(), ctx.Header("Origin"), ctx.Host(), requestScheme(ctx)) {
			next(ctx)
			return
		}
		principal, err := authenticator.AuthenticateBearer(ctx.Context(), token)
		if err != nil {
			if ctx.Context().Err() != nil {
				return
			}
			if isAuthenticationUnavailable(err) {
				_ = huma.WriteErr(api, ctx, http.StatusServiceUnavailable, "authentication is temporarily unavailable")
				return
			}
			next(ctx)
			return
		}
		if SessionOriginRejected(principal, ctx.Header("Origin"), ctx.Host(), requestScheme(ctx)) {
			next(ctx)
			return
		}
		if operationRejectsAPITokens(ctx.Operation()) && !principal.IsSession() {
			next(ctx)
			return
		}
		if !PrincipalCanAccessREST(principal, contextOperationID(ctx)) {
			next(ctx)
			return
		}

		next(withHumaPrincipal(ctx, principal))
	}
}

type principalValue struct {
	key   contextKey
	value string
}

// Actor reads the same authenticated identity for Huma, Echo and MCP.
func Actor(ctx context.Context) workspaceaccess.ActorFacts {
	scope, _ := ctx.Value(ScopeKey).(string)
	audience, _ := ctx.Value(audienceKey).(string)
	return workspaceaccess.ActorFacts{
		UserID: GetUserID(ctx), SessionID: GetSessionID(ctx), TokenID: GetTokenID(ctx),
		ClientID: GetClientID(ctx), ClientName: GetClientName(ctx), CredentialWorkspaceID: GetWorkspaceID(ctx),
		ExternalInstallationID: GetInstallationID(ctx), DelegatedScopes: GetDelegatedScopes(ctx),
		Scope: scope, Audience: audience,
	}.Normalized()
}

func (p *Principal) values() []principalValue {
	return []principalValue{
		{UserIDKey, p.UserID}, {EmailKey, p.Email}, {WorkspaceIDKey, p.WorkspaceID},
		{SessionIDKey, p.SessionID}, {TokenIDKey, p.TokenID}, {ClientIDKey, p.ClientID},
		{ClientNameKey, p.ClientName}, {ScopeKey, p.Scope}, {audienceKey, p.Audience},
		{InstallationIDKey, p.InstallationID}, {DelegatedScopesKey, p.DelegatedScopes},
	}
}

func withHumaPrincipal(ctx huma.Context, principal *Principal) huma.Context {
	for _, field := range principal.values() {
		ctx = huma.WithValue(ctx, field.key, field.value)
	}
	return ctx
}

func WithPrincipal(ctx context.Context, principal *Principal) context.Context {
	if principal != nil {
		for _, field := range principal.values() {
			ctx = context.WithValue(ctx, field.key, field.value)
		}
	}
	return ctx
}

// WithActor carries an already reauthorized continuation into request handlers.
func WithActor(ctx context.Context, actor workspaceaccess.ActorFacts) context.Context {
	return WithPrincipal(ctx, &Principal{UserID: actor.UserID, SessionID: actor.SessionID, TokenID: actor.TokenID,
		ClientID: actor.ClientID, ClientName: actor.ClientName, WorkspaceID: actor.CredentialWorkspaceID,
		InstallationID: actor.ExternalInstallationID, DelegatedScopes: actor.DelegatedScopes,
		Scope: actor.Scope, Audience: actor.Audience})
}

func contextOperationID(ctx huma.Context) string {
	if operation := ctx.Operation(); operation != nil {
		return operation.OperationID
	}
	return ""
}

func GetUserID(ctx context.Context) string {
	if v, ok := ctx.Value(UserIDKey).(string); ok {
		return v
	}
	return ""
}

func GetWorkspaceID(ctx context.Context) string {
	if v, ok := ctx.Value(WorkspaceIDKey).(string); ok {
		return v
	}
	return ""
}

func GetSessionID(ctx context.Context) string {
	if v, ok := ctx.Value(SessionIDKey).(string); ok {
		return v
	}
	return ""
}

func GetTokenID(ctx context.Context) string {
	if v, ok := ctx.Value(TokenIDKey).(string); ok {
		return v
	}
	return ""
}

func GetInstallationID(ctx context.Context) string {
	if v, ok := ctx.Value(InstallationIDKey).(string); ok {
		return v
	}
	return ""
}

func GetDelegatedScopes(ctx context.Context) string {
	if v, ok := ctx.Value(DelegatedScopesKey).(string); ok {
		return v
	}
	return ""
}

func GetClientID(ctx context.Context) string {
	if v, ok := ctx.Value(ClientIDKey).(string); ok {
		return v
	}
	return ""
}

func GetClientName(ctx context.Context) string {
	if v, ok := ctx.Value(ClientNameKey).(string); ok {
		return v
	}
	return ""
}

func JWTMiddleware(authService *auth.Service) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			authHeader := c.Request().Header.Get("Authorization")
			if authHeader == "" {
				return echoUnauthorized(c, "missing authorization header")
			}

			tokenParts := strings.Split(authHeader, " ")
			if len(tokenParts) != 2 || tokenParts[0] != bearerPrefix {
				return echoUnauthorized(c, "invalid authorization header format")
			}

			claims, err := authService.ValidateToken(tokenParts[1])
			if err != nil {
				return echoUnauthorized(c, "invalid or expired token")
			}

			c.Set(string(UserIDKey), claims.UserID)
			c.Set(string(EmailKey), claims.Email)
			if claims.SessionID != "" {
				c.Set(string(SessionIDKey), claims.SessionID)
			}

			return next(c)
		}
	}
}

// BearerMiddleware is the Echo-shaped counterpart of AuthMiddleware.
// It accepts a JWT session token OR an API/CLI token (op_cli_...) via
// the unified Authenticator, and exposes the resolved principal on the
// Echo context. Use it on legacy Echo routes (e.g. /api/v1/media/upload)
// that need to support CLI tokens but cannot be expressed as Huma ops.
func BearerMiddleware(authenticator Authenticator, operationID ...string) echo.MiddlewareFunc {
	return echoAuthMiddleware(authenticator, false, operationID...)
}

// SessionBearerMiddleware is the Echo counterpart of a session-only Huma
// operation. It accepts a browser cookie session or a mobile bearer session JWT
// and refuses API tokens of every scope before the handler runs.
func SessionBearerMiddleware(authenticator Authenticator) echo.MiddlewareFunc {
	return echoAuthMiddleware(authenticator, true)
}

func echoAuthMiddleware(authenticator Authenticator, sessionOnly bool, operationID ...string) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			authHeader := c.Request().Header.Get("Authorization")
			token, cookieAuth := requestAuthToken(authHeader, c.Request().Header.Get("Cookie"))
			if token == "" {
				return echoUnauthorized(c, "missing authorization header")
			}
			if cookieAuth && !cookieRequestAllowed(c.Request().Method, c.Request().Header.Get("Origin"), c.Request().Host, c.Scheme()) {
				return c.JSON(http.StatusForbidden, map[string]string{string(errorKey): "cross-site session request rejected"})
			}

			principal, err := authenticator.AuthenticateBearer(c.Request().Context(), token)
			if err != nil {
				if c.Request().Context().Err() != nil {
					return nil
				}
				if isAuthenticationUnavailable(err) {
					return c.JSON(http.StatusServiceUnavailable, map[string]string{string(errorKey): "authentication is temporarily unavailable"})
				}
				return echoUnauthorized(c, "invalid or expired token")
			}
			if SessionOriginRejected(principal, c.Request().Header.Get("Origin"), c.Request().Host, c.Scheme()) {
				return c.JSON(http.StatusForbidden, map[string]string{string(errorKey): "cross-site session request rejected"})
			}
			if sessionOnly && !principal.IsSession() {
				return c.JSON(http.StatusForbidden, map[string]string{string(errorKey): sessionRequiredMessage(c.Request().Method)})
			}
			if !PrincipalCanAccessREST(principal, operationID...) {
				return c.JSON(http.StatusForbidden, map[string]string{string(errorKey): "token is not authorized for this API resource"})
			}

			AttachPrincipal(c, principal)

			return next(c)
		}
	}
}

// AttachPrincipal makes a resolved credential available to Echo handlers and
// to policy checks reached through the request context.
func AttachPrincipal(c echo.Context, principal *Principal) {
	if c == nil || principal == nil {
		return
	}
	for _, field := range principal.values() {
		c.Set(string(field.key), field.value)
	}
	c.SetRequest(c.Request().WithContext(WithPrincipal(c.Request().Context(), principal)))
}

func isAuthenticationUnavailable(err error) bool {
	return errors.Is(err, errAuthenticationUnavailable) ||
		errors.Is(err, context.Canceled) ||
		errors.Is(err, context.DeadlineExceeded)
}

func authenticationUnavailableError(err error) error {
	return fmt.Errorf("%w: %w", errAuthenticationUnavailable, err)
}

func isInvalidSessionError(err error) bool {
	return errors.Is(err, sessions.ErrInvalidSession) ||
		errors.Is(err, sessions.ErrExpiredSession) ||
		errors.Is(err, sessions.ErrRevokedSession)
}

func isInvalidAPITokenError(err error) bool {
	return errors.Is(err, apitokens.ErrInvalidToken) ||
		errors.Is(err, apitokens.ErrExpiredToken) ||
		errors.Is(err, apitokens.ErrRevokedToken)
}

func requestAuthToken(authHeader, cookieHeader string) (string, bool) {
	if authHeader != "" {
		parts := strings.Fields(authHeader)
		if len(parts) == 2 && parts[0] == bearerPrefix {
			return parts[1], false
		}
		return "", false
	}
	req := &http.Request{Header: http.Header{"Cookie": []string{cookieHeader}}}
	cookie, err := req.Cookie(sessionCookieName)
	if err != nil || strings.TrimSpace(cookie.Value) == "" {
		return "", false
	}
	return strings.TrimSpace(cookie.Value), true
}

func requestScheme(ctx huma.Context) string {
	if ctx.TLS() != nil || strings.EqualFold(ctx.Header("X-Forwarded-Proto"), "https") {
		return "https"
	}
	return "http"
}

func SessionOriginRejected(principal *Principal, origin, host, scheme string) bool {
	return principal != nil && (principal.SessionID != "" || principal.Scope == "") && origin != "" && !cookieRequestAllowed(http.MethodPost, origin, host, scheme)
}

func cookieRequestAllowed(method, origin, host string, schemes ...string) bool {
	if origin == "" {
		return method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions
	}
	originURL, err := url.Parse(strings.TrimSpace(origin))
	if err != nil || originURL.Host == "" || originURL.User != nil || originURL.RawQuery != "" || originURL.Fragment != "" || originURL.Path != "" {
		return false
	}
	scheme := "https"
	if len(schemes) > 0 {
		scheme = schemes[0]
	}
	return strings.EqualFold(originURL.Scheme, scheme) && strings.EqualFold(originURL.Host, strings.TrimSpace(host))
}
