package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/mcpoauth"
)

// oauthCapabilities is the single source of truth for what the authorization
// server supports. Discovery metadata advertises it and dynamic client
// registration validates against it, so the two cannot drift.
type oauthCapabilities struct {
	ResponseTypes            []string
	GrantTypes               []string
	TokenEndpointAuthMethods []string
	CodeChallengeMethods     []string
	// Scopes are the scopes a registered client can hold and be authorized for.
	// Includes mcp:read and mcp:full, which the MCP protected-resource metadata
	// also advertises.
	Scopes []string
}

const (
	authMethodNone              = "none"
	authMethodClientSecretPost  = "client_secret_post"
	authMethodClientSecretBasic = "client_secret_basic"
	grantAuthorizationCode      = "authorization_code"
	grantRefreshToken           = "refresh_token"
	responseTypeCode            = "code"
)

func supportedOAuthCapabilities() oauthCapabilities {
	return oauthCapabilities{
		ResponseTypes:            []string{responseTypeCode},
		GrantTypes:               []string{grantAuthorizationCode, grantRefreshToken},
		TokenEndpointAuthMethods: []string{authMethodNone, authMethodClientSecretPost, authMethodClientSecretBasic},
		CodeChallengeMethods:     []string{mcpoauth.CodeChallengeMethodS256},
		Scopes:                   externalapps.SupportedScopes(),
	}
}

// defaultRegistrationScopes is the ceiling for a client that omits scope. MCP
// clients such as Claude register without scope and ask for it at authorization,
// where the user still consents to what they get. Clients that need granular
// scopes name them at registration.
func defaultRegistrationScopes() []string {
	return []string{externalapps.ScopeMCPRead, externalapps.ScopeMCPFull}
}

// RFC 7591 section 2: unrecognized metadata is ignored, so this struct lists
// only the fields OpenPost acts on and is decoded without DisallowUnknownFields.
type dynamicClientRegistrationRequest struct {
	ClientName              string   `json:"client_name"`
	RedirectURIs            []string `json:"redirect_uris"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
	Scope                   string   `json:"scope"`
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
}

func (h *MCPOAuthHandler) registerExternalApplication(c echo.Context) error {
	if h.externalApps == nil || !h.externalApps.DynamicRegistrationEnabled() {
		return h.oauthError(c, http.StatusForbidden, "access_denied", "Dynamic client registration is disabled")
	}
	if h.limiter == nil || !h.limiter.Allow("oauth-register:"+registrationClientIP(c), dynamicClientRegistrationsPerHour, time.Hour) {
		return h.oauthError(c, http.StatusTooManyRequests, "temporarily_unavailable", "Dynamic client registration is rate limited")
	}
	invalid := func(format string, args ...any) error {
		return h.oauthError(c, http.StatusBadRequest, "invalid_client_metadata", fmt.Sprintf(format, args...))
	}
	request, err := decodeRegistrationRequest(http.MaxBytesReader(c.Response().Writer, c.Request().Body, 64*1024))
	if err != nil {
		return invalid("%s", err)
	}
	metadata, err := validateRegistrationMetadata(request)
	if err != nil {
		return invalid("%s", err)
	}
	registered, err := h.externalApps.RegisterDynamicApplication(c.Request().Context(), externalapps.RegisterApplicationInput{
		Name: request.ClientName, ClientType: metadata.clientType, RedirectURIs: request.RedirectURIs, AllowedScopes: metadata.scopes,
	})
	if err != nil {
		switch {
		case errors.Is(err, externalapps.ErrInvalidScope):
			return invalid("Unsupported scope")
		case errors.Is(err, externalapps.ErrInvalidRequest):
			return invalid("client_name must be 1 to 120 characters and redirect_uris must list 1 to 10 HTTPS redirect URLs without fragments or credentials")
		default:
			return invalid("Invalid client metadata")
		}
	}
	return c.JSON(http.StatusCreated, map[string]any{
		"client_id": registered.Application.ClientID, "client_secret": registered.ClientSecret,
		"client_id_issued_at": registered.Application.CreatedAt.Unix(),
		"client_name":         registered.Application.Name, "redirect_uris": request.RedirectURIs,
		"token_endpoint_auth_method": metadata.authMethod,
		"grant_types":                metadata.grantTypes, "response_types": metadata.responseTypes,
		"scope": registered.Application.AllowedScopes,
	})
}

// registrationMetadata is client metadata that passed validation, with
// defaults applied.
type registrationMetadata struct {
	clientType, authMethod            string
	grantTypes, responseTypes, scopes []string
}

// decodeRegistrationRequest reads one JSON object. Unknown members are ignored
// (RFC 7591 section 2); a member with the wrong type is named in the error.
func decodeRegistrationRequest(body io.Reader) (dynamicClientRegistrationRequest, error) {
	var request dynamicClientRegistrationRequest
	decoder := json.NewDecoder(body)
	if err := decoder.Decode(&request); err != nil {
		var typeErr *json.UnmarshalTypeError
		if errors.As(err, &typeErr) && typeErr.Field != "" {
			return request, fmt.Errorf("client metadata field %s has the wrong type", typeErr.Field)
		}
		return request, errors.New("client metadata must be a JSON object")
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return request, errors.New("client metadata must be a single JSON object")
	}
	return request, nil
}

// validateRegistrationMetadata checks the request against what discovery
// advertises and names the first value it rejects.
func validateRegistrationMetadata(request dynamicClientRegistrationRequest) (registrationMetadata, error) {
	capabilities := supportedOAuthCapabilities()
	metadata := registrationMetadata{clientType: externalapps.ClientTypePublic, authMethod: request.TokenEndpointAuthMethod}
	if metadata.authMethod == "" {
		metadata.authMethod = authMethodNone
	}
	if !slices.Contains(capabilities.TokenEndpointAuthMethods, metadata.authMethod) {
		return metadata, fmt.Errorf("unsupported token_endpoint_auth_method %q; supported: %s", metadata.authMethod, strings.Join(capabilities.TokenEndpointAuthMethods, " "))
	}
	if metadata.authMethod != authMethodNone {
		metadata.clientType = externalapps.ClientTypeConfidential
	}
	var err error
	requestedGrants, err := registeredValues("grant_types", request.GrantTypes, capabilities.GrantTypes)
	if err != nil {
		return metadata, err
	}
	if !slices.Contains(requestedGrants, grantAuthorizationCode) {
		return metadata, fmt.Errorf("grant_types must include %s", grantAuthorizationCode)
	}
	// Every registered client can use every supported grant, so the response
	// states the grants the server honors rather than echoing a narrower
	// request (RFC 7591 section 3.2.1 lets the server replace values).
	metadata.grantTypes = slices.Clone(capabilities.GrantTypes)
	if metadata.responseTypes, err = registeredValues("response_types", request.ResponseTypes, capabilities.ResponseTypes); err != nil {
		return metadata, err
	}
	metadata.scopes = strings.Fields(request.Scope)
	if len(metadata.scopes) == 0 {
		metadata.scopes = defaultRegistrationScopes()
	}
	if unsupported := unsupportedValues(metadata.scopes, capabilities.Scopes); len(unsupported) > 0 {
		return metadata, fmt.Errorf("unsupported scope %s; supported: %s", strings.Join(unsupported, " "), strings.Join(capabilities.Scopes, " "))
	}
	if mixesMCPScopes(metadata.scopes) {
		return metadata, fmt.Errorf("scope cannot combine %s or %s with granular scopes; register them separately", externalapps.ScopeMCPRead, externalapps.ScopeMCPFull)
	}
	return metadata, nil
}

// registeredValues returns the requested values after checking each is
// supported, or all supported values when the client sent none.
func registeredValues(field string, requested, supported []string) ([]string, error) {
	if len(requested) == 0 {
		return slices.Clone(supported), nil
	}
	if unsupported := unsupportedValues(requested, supported); len(unsupported) > 0 {
		return nil, fmt.Errorf("unsupported %s %s; supported: %s", field, strings.Join(unsupported, " "), strings.Join(supported, " "))
	}
	return requested, nil
}

func mixesMCPScopes(scopes []string) bool {
	mcp := 0
	for _, scope := range scopes {
		if scope == externalapps.ScopeMCPRead || scope == externalapps.ScopeMCPFull {
			mcp++
		}
	}
	return mcp != 0 && mcp != len(scopes)
}

func unsupportedValues(requested, supported []string) []string {
	var unsupported []string
	for _, value := range requested {
		if !slices.Contains(supported, value) && !slices.Contains(unsupported, value) {
			unsupported = append(unsupported, value)
		}
	}
	return unsupported
}

// registrationClientIP keys the registration limit on the client the
// trusted-proxy policy resolved, and on the peer address without that policy.
func registrationClientIP(c echo.Context) string {
	if c.Echo() != nil && c.Echo().IPExtractor != nil {
		if ip := strings.TrimSpace(c.RealIP()); ip != "" {
			return ip
		}
	}
	return registrationPeerIP(c.Request())
}

func registrationPeerIP(request *http.Request) string {
	if request == nil {
		return "unknown"
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(request.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	if host = strings.TrimSpace(request.RemoteAddr); host != "" {
		return host
	}
	return "unknown"
}
