package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/textutil"
)

const (
	defaultLinkedInVersionLagMonths    = 1
	linkedInOrganizationLogoProjection = "(localizedName,vanityName,logoV2(original,original~:playableStreams))"
)

func linkedInAPIVersion() string {
	if version := os.Getenv("LINKEDIN_API_VERSION"); version != "" {
		return version
	}

	// LinkedIn monthly versions are sometimes not active at the start of a month.
	// Default to previous month to avoid NONEXISTENT_VERSION failures.
	return time.Now().UTC().AddDate(0, -defaultLinkedInVersionLagMonths, 0).Format("200601")
}

type LinkedInAdapter struct {
	authMode              string
	clientID              string
	clientSecret          string
	redirectURI           string
	disableThreadReplies  bool
	enableOrganizations   bool
	enableMemberReads     bool
	enableMemberAnalytics bool
}

func NewLinkedInAdapter(clientID, clientSecret, redirectURI string, disableThreadReplies bool, enableOrganizations ...bool) *LinkedInAdapter {
	organizationsEnabled := len(enableOrganizations) > 0 && enableOrganizations[0]
	return &LinkedInAdapter{
		clientID:             clientID,
		clientSecret:         clientSecret,
		redirectURI:          redirectURI,
		disableThreadReplies: disableThreadReplies,
		enableOrganizations:  organizationsEnabled,
	}
}

func (l *LinkedInAdapter) AuthorizationGrantDescriptor() AuthorizationGrantDescriptor {
	return AuthorizationGrantDescriptor{
		ProjectID:     l.clientID,
		ExecutionMode: "oauth2",
		Evidence:      map[string]string{"protocol": "oauth2", "exchange": "authorization_code"},
	}
}

func (l *LinkedInAdapter) GenerateAuthURL(state string) (string, map[string]string) {
	scope := "openid profile"
	if l.authMode == "community_management" {
		scope = "r_basicprofile"
	}
	scope += " w_member_social"
	if !l.disableThreadReplies {
		scope += " w_member_social_feed"
	}
	if l.enableMemberReads {
		scope += " r_member_social"
	}
	if l.enableOrganizations {
		scope += " rw_organization_admin w_organization_social r_organization_social"
	}
	if l.enableMemberAnalytics {
		scope += " r_member_profileAnalytics r_member_postAnalytics"
	}

	params := map[string]string{
		"response_type":       oauthResponseType,
		oauthParamClientID:    l.clientID,
		oauthParamRedirectURI: l.redirectURI,
		"scope":               scope,
		"state":               state,
	}
	return "https://www.linkedin.com/oauth/v2/authorization?" + encodeLinkedInAuthQuery(params), nil
}

func (l *LinkedInAdapter) ExchangeCode(ctx context.Context, code string, _ map[string]string) (*TokenResult, error) {
	values := map[string]string{
		grantType:              oauthGrantAuthCode,
		oauthParamCode:         code,
		oauthParamRedirectURI:  l.redirectURI,
		oauthParamClientID:     l.clientID,
		oauthParamClientSecret: l.clientSecret,
	}

	respBody, err := DoFormURLEncoded(ctx, "POST", "https://www.linkedin.com/oauth/v2/accessToken", values, nil)
	if err != nil {
		return nil, fmt.Errorf("linkedin token exchange: %w", err)
	}

	var tokenResp struct {
		AccessToken           string `json:"access_token"`
		ExpiresIn             int    `json:"expires_in"`
		RefreshToken          string `json:"refresh_token"`
		RefreshTokenExpiresIn int    `json:"refresh_token_expires_in"`
		Scope                 string `json:"scope"`
	}
	if err := json.Unmarshal(respBody, &tokenResp); err != nil {
		return nil, fmt.Errorf("decoding linkedin token: %w", err)
	}

	return &TokenResult{
		AccessToken:      tokenResp.AccessToken,
		RefreshToken:     tokenResp.RefreshToken,
		ExpiresIn:        tokenResp.ExpiresIn,
		RefreshExpiresIn: tokenResp.RefreshTokenExpiresIn,
		TokenType:        tokenTypeBearer,
		Extra:            map[string]string{"scope": tokenResp.Scope},
	}, nil
}

func (l *LinkedInAdapter) RefreshCapability() RefreshCapability {
	return RefreshCapability{
		Supported:        true,
		CredentialSource: RefreshCredentialRefreshToken,
	}
}

func (l *LinkedInAdapter) RefreshToken(ctx context.Context, input RefreshTokenInput) (*TokenResult, error) {
	if input.RefreshToken == "" {
		return nil, fmt.Errorf("linkedin refresh requires a refresh token")
	}

	values := map[string]string{
		grantType:                             oauthGrantRefresh,
		string(RefreshCredentialRefreshToken): input.RefreshToken,
		oauthParamClientID:                    l.clientID,
		oauthParamClientSecret:                l.clientSecret,
	}

	respBody, err := DoFormURLEncoded(ctx, "POST", "https://www.linkedin.com/oauth/v2/accessToken", values, nil)
	if err != nil {
		return nil, fmt.Errorf("linkedin token refresh: %w", err)
	}

	var tokenResp struct {
		AccessToken           string `json:"access_token"`
		ExpiresIn             int    `json:"expires_in"`
		RefreshToken          string `json:"refresh_token"`
		RefreshTokenExpiresIn int    `json:"refresh_token_expires_in"`
		Scope                 string `json:"scope"`
	}
	if err := json.Unmarshal(respBody, &tokenResp); err != nil {
		return nil, fmt.Errorf("decoding linkedin refresh: %w", err)
	}

	return &TokenResult{
		AccessToken:      tokenResp.AccessToken,
		RefreshToken:     tokenResp.RefreshToken,
		ExpiresIn:        tokenResp.ExpiresIn,
		RefreshExpiresIn: tokenResp.RefreshTokenExpiresIn,
		TokenType:        tokenTypeBearer,
		Extra:            map[string]string{"scope": tokenResp.Scope},
	}, nil
}

func (l *LinkedInAdapter) GetProfile(ctx context.Context, accessToken string) (*UserProfile, error) {
	if l.authMode == "community_management" {
		return l.communityManagementProfile(ctx, accessToken)
	}
	respBody, err := DoJSON(ctx, "GET", "https://api.linkedin.com/v2/userinfo", nil, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return nil, err
	}

	var profile struct {
		Sub       string `json:"sub"`
		Name      string `json:"name"`
		GivenName string `json:"given_name"`
		Picture   string `json:"picture"`
	}
	if err := json.Unmarshal(respBody, &profile); err != nil {
		return nil, fmt.Errorf("decoding linkedin profile: %w", err)
	}

	return &UserProfile{
		ID:              profile.Sub,
		Username:        profile.GivenName,
		DisplayName:     profile.Name,
		AvatarURL:       profile.Picture,
		CapabilityState: map[string]string{"linkedin_account_type": "person"},
	}, nil
}

func (l *LinkedInAdapter) communityManagementProfile(ctx context.Context, accessToken string) (*UserProfile, error) {
	projection := "(id,localizedFirstName,localizedLastName,vanityName,profilePicture(displayImage~:playableStreams))"
	body, err := DoRequest(ctx, http.MethodGet, "https://api.linkedin.com/v2/me?projection="+url.QueryEscape(projection), nil, map[string]string{
		headerAuthorization:         bearerPrefix + accessToken,
		"X-Restli-Protocol-Version": "2.0.0",
	})
	if err != nil {
		return nil, err
	}
	var profile struct {
		ID             string `json:"id"`
		FirstName      string `json:"localizedFirstName"`
		LastName       string `json:"localizedLastName"`
		VanityName     string `json:"vanityName"`
		ProfilePicture struct {
			DisplayImage linkedInPlayableStreams `json:"displayImage~"`
		} `json:"profilePicture"`
	}
	if err := json.Unmarshal(body, &profile); err != nil {
		return nil, fmt.Errorf("decoding linkedin member profile: %w", err)
	}
	if strings.TrimSpace(profile.ID) == "" {
		return nil, fmt.Errorf("linkedin member profile has no identity")
	}
	return &UserProfile{
		ID:              profile.ID,
		Username:        textutil.FirstNonEmpty(profile.VanityName, profile.FirstName),
		DisplayName:     strings.TrimSpace(profile.FirstName + " " + profile.LastName),
		AvatarURL:       (linkedInOrganizationLogo{OriginalStreams: profile.ProfilePicture.DisplayImage}).avatarURL(),
		CapabilityState: map[string]string{"linkedin_account_type": "person"},
	}, nil
}

func (l *LinkedInAdapter) RefreshAccountMetadata(ctx context.Context, accessToken string, input AccountMetadataRequest) (*UserProfile, error) {
	accountID := strings.TrimSpace(input.AccountID)
	kind, remoteID, ok := strings.Cut(strings.TrimPrefix(accountID, "urn:li:"), ":")
	if !ok || remoteID == "" {
		return nil, fmt.Errorf("linkedin account identity is malformed")
	}
	switch kind {
	case "person":
		profile, err := l.GetProfile(ctx, accessToken)
		if err != nil {
			return nil, err
		}
		if profile.ID != remoteID {
			return nil, fmt.Errorf("linkedin member identity changed")
		}
		profile.ID = accountID
		return profile, nil
	case "organization":
		return l.organizationMetadata(ctx, accessToken, accountID, remoteID)
	default:
		return nil, fmt.Errorf("%w for linkedin account type %q", ErrAccountMetadataRefreshUnsupported, kind)
	}
}

func (l *LinkedInAdapter) organizationMetadata(ctx context.Context, accessToken, accountID, organizationID string) (*UserProfile, error) {
	result, err := l.fetchOrganizations(ctx, accessToken, []string{organizationID})
	if err != nil {
		return nil, err
	}
	organization, ok := result.Results[organizationID]
	if !ok || (result.Statuses[organizationID] != 0 && result.Statuses[organizationID] != http.StatusOK) {
		return nil, fmt.Errorf("linkedin organization is no longer available")
	}
	return &UserProfile{
		ID: accountID, Username: textutil.FirstNonEmpty(organization.VanityName, organization.LocalizedName),
		DisplayName: organization.LocalizedName, AvatarURL: organization.LogoV2.avatarURL(),
	}, nil
}

func (l *LinkedInAdapter) ListAccountSelections(ctx context.Context, token *TokenResult) ([]AccountSelectionOption, error) {
	if token == nil || strings.TrimSpace(token.AccessToken) == "" {
		return nil, fmt.Errorf("linkedin access token is required")
	}
	profile, err := l.GetProfile(ctx, token.AccessToken)
	if err != nil {
		return nil, err
	}
	personal := AccountSelectionOption{
		ID:          "person:" + profile.ID,
		Username:    profile.Username,
		DisplayName: profile.DisplayName,
		AvatarURL:   profile.AvatarURL,
		Kind:        "Personal profile",
	}
	if !l.enableOrganizations {
		return []AccountSelectionOption{personal}, nil
	}
	organizations, err := l.administeredOrganizations(ctx, token.AccessToken)
	if err != nil {
		if l.authMode == "community_management" {
			return nil, err
		}
		// Organization discovery depends on restricted LinkedIn products.
		// Personal publishing remains usable when discovery is unavailable.
		var providerErr *HTTPError
		var diagnostics []any
		if errors.As(err, &providerErr) {
			diagnostics = append(diagnostics, "status", providerErr.StatusCode, "code", providerErr.Code)
		}
		slog.WarnContext(ctx, "LinkedIn organization discovery failed; offering personal profile only", diagnostics...)
		return []AccountSelectionOption{personal}, nil
	}
	options := make([]AccountSelectionOption, 0, 1+len(organizations))
	options = append(options, personal)
	return append(options, organizations...), nil
}

func (l *LinkedInAdapter) SelectAccount(ctx context.Context, token *TokenResult, selectionID string) (*SelectedAccount, error) {
	selectionID = strings.TrimSpace(selectionID)
	options, err := l.ListAccountSelections(ctx, token)
	if err != nil {
		return nil, err
	}
	for _, option := range options {
		if option.ID != selectionID {
			continue
		}
		kind, remoteID, ok := strings.Cut(selectionID, ":")
		if !ok || remoteID == "" {
			return nil, fmt.Errorf("linkedin account selection is malformed")
		}
		authorURN := "urn:li:" + kind + ":" + remoteID
		return &SelectedAccount{
			AccountID:        authorURN,
			AccountUsername:  textutil.FirstNonEmpty(option.Username, option.DisplayName),
			AccountAvatarURL: option.AvatarURL,
			Token:            token,
			CapabilityState: map[string]string{
				"linkedin_account_type": kind,
				"linkedin_author_urn":   authorURN,
			},
		}, nil
	}
	return nil, fmt.Errorf("the selected LinkedIn account is no longer available")
}

//nolint:gocyclo // LinkedIn's bounded ACL pagination, deduplication, and lookup form one discovery flow.
func (l *LinkedInAdapter) administeredOrganizations(ctx context.Context, accessToken string) ([]AccountSelectionOption, error) {
	const maxPages = 20
	headers := linkedinHeaders(accessToken, linkedInAPIVersion())
	urns := make([]string, 0)
	seen := map[string]struct{}{}
	start := 0
	for page := 0; page < maxPages; page++ {
		endpoint := fmt.Sprintf("https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=20&start=%d", start)
		body, err := DoRequest(ctx, http.MethodGet, endpoint, nil, headers)
		if err != nil {
			return nil, err
		}
		var response struct {
			Elements []struct {
				Organization       string `json:"organization"`
				OrganizationTarget string `json:"organizationTarget"`
			} `json:"elements"`
			Paging struct {
				Links []struct {
					Rel string `json:"rel"`
				} `json:"links"`
			} `json:"paging"`
		}
		if err := json.Unmarshal(body, &response); err != nil {
			return nil, fmt.Errorf("decoding linkedin organization access: %w", err)
		}
		for _, item := range response.Elements {
			urn := textutil.FirstNonEmpty(item.OrganizationTarget, item.Organization)
			if urn == "" {
				continue
			}
			if _, ok := seen[urn]; ok {
				continue
			}
			seen[urn] = struct{}{}
			urns = append(urns, urn)
		}
		hasNext := false
		for _, link := range response.Paging.Links {
			hasNext = hasNext || link.Rel == "next"
		}
		if !hasNext || len(response.Elements) == 0 {
			break
		}
		start += len(response.Elements)
	}
	if len(urns) == 0 {
		return nil, nil
	}
	ids := make([]string, 0, len(urns))
	for _, urn := range urns {
		ids = append(ids, urn[strings.LastIndex(urn, ":")+1:])
	}
	result, err := l.fetchOrganizations(ctx, accessToken, ids)
	if err != nil {
		return nil, err
	}
	options := make([]AccountSelectionOption, 0, len(ids))
	for _, id := range ids {
		org, ok := result.Results[id]
		if !ok || (result.Statuses[id] != 0 && result.Statuses[id] != http.StatusOK) {
			continue
		}
		options = append(options, AccountSelectionOption{
			ID:          "organization:" + id,
			Username:    org.VanityName,
			DisplayName: textutil.FirstNonEmpty(org.LocalizedName, org.VanityName, id),
			AvatarURL:   org.LogoV2.avatarURL(),
			Kind:        "Organization Page",
		})
	}
	return options, nil
}

type linkedInOrganizations struct {
	Results  map[string]linkedInOrganization `json:"results"`
	Statuses map[string]int                  `json:"statuses"`
}

type linkedInOrganization struct {
	LocalizedName string                   `json:"localizedName"`
	VanityName    string                   `json:"vanityName"`
	LogoV2        linkedInOrganizationLogo `json:"logoV2"`
}

func (l *LinkedInAdapter) fetchOrganizations(ctx context.Context, accessToken string, ids []string) (*linkedInOrganizations, error) {
	if l.authMode != "community_management" {
		result, err := fetchLinkedInOrganizations(ctx, accessToken, ids)
		if err != nil {
			return nil, err
		}
		resolveLinkedInOrganizationLogos(ctx, accessToken, result)
		return result, nil
	}
	// Community Management Development Tier does not grant BATCH_GET access.
	result := &linkedInOrganizations{Results: make(map[string]linkedInOrganization), Statuses: make(map[string]int)}
	for _, id := range ids {
		if id == "" || strings.Trim(id, "0123456789") != "" {
			return nil, fmt.Errorf("invalid linkedin organization identity")
		}
		endpoint := "https://api.linkedin.com/rest/organizations/" + id
		body, err := DoRequest(ctx, http.MethodGet, endpoint+"?projection="+url.QueryEscape(linkedInOrganizationLogoProjection), nil, linkedinHeaders(accessToken, linkedInAPIVersion()))
		var providerErr *HTTPError
		if errors.As(err, &providerErr) && providerErr.StatusCode == http.StatusBadRequest && providerErr.Code == "ILLEGAL_ARGUMENT" {
			body, err = DoRequest(ctx, http.MethodGet, endpoint, nil, linkedinHeaders(accessToken, linkedInAPIVersion()))
		}
		if err != nil {
			return nil, err
		}
		var organization linkedInOrganization
		if err := json.Unmarshal(body, &organization); err != nil {
			return nil, fmt.Errorf("decoding linkedin organization: %w", err)
		}
		result.Results[id] = organization
		result.Statuses[id] = http.StatusOK
	}
	resolveLinkedInOrganizationLogos(ctx, accessToken, result)
	return result, nil
}

func resolveLinkedInOrganizationLogos(ctx context.Context, accessToken string, organizations *linkedInOrganizations) {
	for id, organization := range organizations.Results {
		if organization.LogoV2.avatarURL() != "" {
			continue
		}
		organization.LogoV2.resolvedURL = linkedInLogoDownloadURL(ctx, accessToken, textutil.FirstNonEmpty(organization.LogoV2.Cropped, organization.LogoV2.Original))
		organizations.Results[id] = organization
	}
}

func linkedInLogoDownloadURL(ctx context.Context, accessToken, assetURN string) string {
	assetID := strings.TrimPrefix(assetURN, "urn:li:digitalmediaAsset:")
	if assetID == assetURN {
		assetID = strings.TrimPrefix(assetURN, "urn:li:image:")
	}
	if assetID == assetURN || assetID == "" || strings.Trim(assetID, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != "" {
		return ""
	}
	// Organization Lookup directs logoV2 to the Images API. LinkedIn's Comments
	// API documents using the same asset identifier in an image URN.
	endpoint := "https://api.linkedin.com/rest/images/" + url.QueryEscape("urn:li:image:"+assetID)
	body, err := DoRequest(ctx, http.MethodGet, endpoint, nil, linkedinHeaders(accessToken, linkedInAPIVersion()))
	if err != nil {
		return ""
	}
	var image struct {
		DownloadURL string `json:"downloadUrl"`
	}
	if json.Unmarshal(body, &image) != nil || !IsSafeContentURL(image.DownloadURL) {
		return ""
	}
	return strings.TrimSpace(image.DownloadURL)
}

func fetchLinkedInOrganizations(ctx context.Context, accessToken string, ids []string) (*linkedInOrganizations, error) {
	escapedIDs := make([]string, len(ids))
	for i, id := range ids {
		escapedIDs[i] = url.QueryEscape(id)
	}
	endpoint := "https://api.linkedin.com/rest/organizations?ids=List(" + strings.Join(escapedIDs, ",") + ")"
	headers := linkedinHeaders(accessToken, linkedInAPIVersion())
	body, err := DoRequest(ctx, http.MethodGet, endpoint+"&projection="+url.QueryEscape(linkedInOrganizationLogoProjection), nil, headers)
	var providerErr *HTTPError
	if errors.As(err, &providerErr) && providerErr.StatusCode == http.StatusBadRequest && providerErr.Code == "ILLEGAL_ARGUMENT" {
		// Some LinkedIn apps can read organizations but cannot use projections.
		// The optional logo expansion must not prevent connecting or refreshing a Page.
		body, err = DoRequest(ctx, http.MethodGet, endpoint, nil, headers)
	}
	if err != nil {
		return nil, err
	}
	var result linkedInOrganizations
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("decoding linkedin organizations: %w", err)
	}
	return &result, nil
}

type linkedInOrganizationLogo struct {
	Original        string                  `json:"original"`
	Cropped         string                  `json:"cropped"`
	OriginalStreams linkedInPlayableStreams `json:"original~"`
	resolvedURL     string
}

type linkedInPlayableStreams struct {
	Elements []struct {
		Identifiers []struct {
			Identifier string `json:"identifier"`
		} `json:"identifiers"`
	} `json:"elements"`
}

func (logo linkedInOrganizationLogo) avatarURL() string {
	for _, element := range logo.OriginalStreams.Elements {
		for _, identifier := range element.Identifiers {
			candidate := strings.TrimSpace(identifier.Identifier)
			if IsSafeContentURL(candidate) {
				return candidate
			}
		}
	}
	if candidate := strings.TrimSpace(logo.Original); IsSafeContentURL(candidate) {
		return candidate
	}
	return logo.resolvedURL
}

func (l *LinkedInAdapter) UploadMedia(ctx context.Context, accessToken, accountID, mimeType string, reader io.Reader) (string, error) {
	return l.UploadMediaResumable(ctx, accessToken, accountID, UploadMediaRequest{MimeType: mimeType, Reader: reader}, ResumableMediaUploadState{}, func(ResumableMediaUploadState) error { return nil })
}

func (l *LinkedInAdapter) UploadMediaResumable(ctx context.Context, accessToken, accountID string, req UploadMediaRequest, state ResumableMediaUploadState, checkpoint MediaUploadCheckpoint) (string, error) {
	kind := "image"
	switch {
	case isVideoMime(req.MimeType):
		kind = "video"
	case isLinkedInDocumentMime(req.MimeType):
		kind = "document"
	}
	urn := state.ProviderMediaID
	if urn == "" {
		if checkpoint == nil {
			return "", errors.New("linkedin media checkpoint is required")
		}
		stored, cleanup, err := storedMedia(req)
		if err != nil {
			return "", err
		}
		defer cleanup()
		urn, err = l.uploadMedia(ctx, accessToken, accountID, kind, stored)
		if err != nil {
			return "", err
		}
		if kind == "image" {
			return urn, nil
		}
		if err := checkpointProcessingMedia(checkpoint, urn, stored.Size); err != nil {
			return "", fmt.Errorf("checkpointing linkedin %s: %w", kind, err)
		}
	}
	if kind != "image" {
		if err := linkedInMediaStatus(ctx, accessToken, kind, urn); err != nil {
			return "", checkpointMediaPoll(state, checkpoint, err)
		}
	}
	return urn, nil
}

func (l *LinkedInAdapter) uploadMedia(ctx context.Context, accessToken, accountID, kind string, req UploadMediaRequest) (string, error) {
	apiVersion := linkedInAPIVersion()
	init := map[string]any{"owner": linkedInAuthorURN(accountID)}
	if kind == "video" {
		init["fileSizeBytes"] = req.Size
		init["uploadCaptions"] = false
		init["uploadThumbnail"] = false
	}
	if err := checkUploadWrite(ctx, req); err != nil {
		return "", err
	}
	endpoint := "https://api.linkedin.com/rest/" + kind + "s?action=initializeUpload"
	body, err := DoJSON(ctx, http.MethodPost, endpoint, map[string]any{"initializeUploadRequest": init}, linkedinHeaders(accessToken, apiVersion))
	if err != nil {
		return "", &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: fmt.Errorf("linkedin %s register: %w", kind, err)}
	}
	switch kind {
	case "video":
		return l.completeVideoUpload(ctx, accessToken, apiVersion, body, req)
	case "document":
		return l.completeDocumentUpload(ctx, accessToken, body, req)
	default:
		return l.completeImageUpload(ctx, accessToken, body, req)
	}
}

func (l *LinkedInAdapter) completeImageUpload(ctx context.Context, accessToken string, registerResp []byte, req UploadMediaRequest) (string, error) {
	var registerResult struct {
		Value struct {
			Image              string `json:"image"`
			DigitalmediaAsset  string `json:"digitalmediaAsset"`
			UploadURL          string `json:"uploadUrl"`
			UploadInstructions struct {
				UploadURL       string `json:"uploadUrl"`
				UploadMechanism struct {
					MediaUploadHTTPRequest struct {
						Headers map[string]string `json:"headers"`
					} `json:"com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"`
				} `json:"uploadMechanism"`
			} `json:"uploadInstructions"`
		} `json:"value"`
	}
	if err := json.Unmarshal(registerResp, &registerResult); err != nil {
		return "", fmt.Errorf("decoding linkedin register: %w", err)
	}

	uploadURL := registerResult.Value.UploadURL
	if uploadURL == "" {
		uploadURL = registerResult.Value.UploadInstructions.UploadURL
	}
	if uploadURL == "" {
		return "", errors.New("linkedin response did not include an upload URL")
	}
	target, err := parseLinkedInUploadTarget(uploadURL)
	if err != nil {
		return "", err
	}

	headers := map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
		headerContentType:   contentTypeOctet,
	}
	extraHeaders := registerResult.Value.UploadInstructions.UploadMechanism.MediaUploadHTTPRequest.Headers
	if auth, ok := extraHeaders[headerAuthorization]; ok {
		headers[headerAuthorization] = auth
	}

	if err := checkUploadWrite(ctx, req); err != nil {
		return "", err
	}
	file, err := newMediaBody(req)
	if err != nil {
		return "", err
	}
	defer file.Close()
	if _, err := doUploadTargetRequest(ctx, http.MethodPut, target, file, headers); err != nil {
		return "", unacceptedMediaError(fmt.Errorf("linkedin media PUT upload: %w", err))
	}

	assetURN := registerResult.Value.Image
	if assetURN == "" {
		assetURN = registerResult.Value.DigitalmediaAsset
	}

	if assetURN == "" {
		return "", fmt.Errorf("no asset URN in linkedin response")
	}

	return assetURN, nil
}

func (l *LinkedInAdapter) completeVideoUpload(ctx context.Context, accessToken, apiVersion string, registerResp []byte, req UploadMediaRequest) (string, error) {
	var registerResult struct {
		Value struct {
			Video              string `json:"video"`
			UploadToken        string `json:"uploadToken"`
			UploadInstructions []struct {
				UploadURL string `json:"uploadUrl"`
				FirstByte int64  `json:"firstByte"`
				LastByte  int64  `json:"lastByte"`
			} `json:"uploadInstructions"`
		} `json:"value"`
	}
	if err := json.Unmarshal(registerResp, &registerResult); err != nil {
		return "", fmt.Errorf("decoding linkedin video register: %w", err)
	}
	if registerResult.Value.Video == "" {
		return "", fmt.Errorf("no video URN in linkedin response")
	}
	if len(registerResult.Value.UploadInstructions) == 0 {
		return "", errors.New("linkedin response did not include video upload instructions")
	}

	uploadedPartIDs := make([]string, 0, len(registerResult.Value.UploadInstructions))
	for _, instruction := range registerResult.Value.UploadInstructions {
		partID, err := uploadLinkedInVideoPart(ctx, accessToken, instruction.UploadURL, instruction.FirstByte, instruction.LastByte, req)
		if err != nil {
			return "", err
		}
		uploadedPartIDs = append(uploadedPartIDs, partID)
	}

	payload := map[string]interface{}{
		"finalizeUploadRequest": map[string]interface{}{
			jsonFieldVideo:    registerResult.Value.Video,
			"uploadToken":     registerResult.Value.UploadToken,
			"uploadedPartIds": uploadedPartIDs,
		},
	}
	if err := checkUploadWrite(ctx, req); err != nil {
		return "", err
	}
	if _, err := DoJSONWithHeaders(ctx, "POST", "https://api.linkedin.com/rest/videos?action=finalizeUpload", payload, linkedinHeaders(accessToken, apiVersion)); err != nil {
		return "", unacceptedMediaError(fmt.Errorf("linkedin video finalize: %w", err))
	}

	return registerResult.Value.Video, nil
}

func uploadLinkedInVideoPart(ctx context.Context, accessToken, rawUploadURL string, firstByte, lastByte int64, req UploadMediaRequest) (string, error) {
	if rawUploadURL == "" {
		return "", fmt.Errorf("linkedin video upload instruction missing upload URL")
	}
	target, err := parseLinkedInUploadTarget(rawUploadURL)
	if err != nil {
		return "", err
	}
	if firstByte < 0 || lastByte < firstByte || lastByte >= req.Size {
		return "", fmt.Errorf("linkedin video upload instruction has invalid byte range %d-%d for file size %d", firstByte, lastByte, req.Size)
	}
	if err := checkUploadWrite(ctx, req); err != nil {
		return "", err
	}
	part, err := newMediaPart(req, firstByte, lastByte-firstByte+1)
	if err != nil {
		return "", err
	}
	_, headers, err := sendUploadTargetRequest(ctx, http.MethodPut, target, part, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
		headerContentType:   contentTypeOctet,
	})
	_ = part.Close()
	if err != nil {
		return "", unacceptedMediaError(fmt.Errorf("linkedin video PUT upload: %w", err))
	}
	partID := headers.Get("ETag")
	if partID == "" {
		return "", fmt.Errorf("linkedin video PUT upload missing ETag")
	}
	return strings.Trim(partID, `"`), nil
}

func (l *LinkedInAdapter) completeDocumentUpload(ctx context.Context, accessToken string, registerResp []byte, req UploadMediaRequest) (string, error) {
	var registerResult struct {
		Value struct {
			Document  string `json:"document"`
			UploadURL string `json:"uploadUrl"`
		} `json:"value"`
	}
	if err := json.Unmarshal(registerResp, &registerResult); err != nil {
		return "", fmt.Errorf("decoding linkedin document register: %w", err)
	}
	if registerResult.Value.Document == "" {
		return "", fmt.Errorf("no document URN in linkedin response")
	}
	if registerResult.Value.UploadURL == "" {
		return "", errors.New("linkedin response did not include a document upload URL")
	}
	target, err := parseLinkedInUploadTarget(registerResult.Value.UploadURL)
	if err != nil {
		return "", err
	}

	if err := checkUploadWrite(ctx, req); err != nil {
		return "", err
	}
	file, err := newMediaBody(req)
	if err != nil {
		return "", err
	}
	defer file.Close()
	if _, err := doUploadTargetRequest(ctx, http.MethodPut, target, file, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
		headerContentType:   contentTypeOctet,
	}); err != nil {
		return "", unacceptedMediaError(fmt.Errorf("linkedin document PUT upload: %w", err))
	}

	return registerResult.Value.Document, nil
}

func (l *LinkedInAdapter) Publish(ctx context.Context, accessToken, accountID string, req *PublishRequest) (PublishResult, error) {
	authorURN := linkedInAuthorURN(accountID)
	if req.ReplyToID != "" {
		payload, err := linkedInCommentPayload(authorURN, req.ReplyToID, req.Content)
		if err != nil {
			return PublishResult{}, err
		}
		return executePublishWrite(req, "create_post", func() (string, error) {
			return l.sendComment(ctx, accessToken, req.ReplyToID, payload)
		})
	}
	payload, err := linkedInPostPayload(ctx, authorURN, req)
	if err != nil {
		return PublishResult{}, err
	}
	return executePublishWrite(req, "create_post", func() (string, error) {
		return l.createPost(ctx, accessToken, payload)
	})
}

func (l *LinkedInAdapter) Repost(ctx context.Context, accessToken, targetAccountID string, req RepostRequest) (RepostResult, error) {
	parent := strings.TrimSpace(req.ExternalID)
	if parent == "" {
		return RepostResult{}, fmt.Errorf("linkedin repost requires a source post id")
	}
	payload := map[string]interface{}{
		"author":     linkedInAuthorURN(targetAccountID),
		"commentary": "",
		"visibility": "PUBLIC",
		"distribution": map[string]interface{}{
			"feedDistribution":               "MAIN_FEED",
			"targetEntities":                 []interface{}{},
			"thirdPartyDistributionChannels": []interface{}{},
		},
		"lifecycleState": "PUBLISHED",
		"reshareContext": map[string]string{"parent": parent},
	}
	headers, err := DoJSONWithHeaders(ctx, http.MethodPost, "https://api.linkedin.com/rest/posts", payload, linkedinHeaders(accessToken, linkedInAPIVersion()))
	if err != nil {
		return RepostResult{}, fmt.Errorf("reposting on linkedin: %w", err)
	}
	return RepostResult{ExternalID: headers.Get("x-restli-id"), ExternalURL: req.ExternalURL}, nil
}

func (l *LinkedInAdapter) Unrepost(ctx context.Context, accessToken, _ string, req UnrepostRequest) error {
	urn := strings.TrimSpace(req.RepostExternalID)
	if urn == "" {
		return fmt.Errorf("linkedin unrepost requires a repost id")
	}
	_, err := DoRequest(ctx, http.MethodDelete, "https://api.linkedin.com/rest/posts/"+url.QueryEscape(urn), nil,
		linkedinHeaders(accessToken, linkedInAPIVersion()))
	if err == nil {
		return nil
	}
	var httpErr *HTTPError
	if errors.As(err, &httpErr) && (httpErr.StatusCode == http.StatusNotFound || httpErr.StatusCode == http.StatusGone) {
		return nil
	}
	return fmt.Errorf("unreposting on linkedin: %w", err)
}

//nolint:gocyclo
func linkedInPostPayload(ctx context.Context, authorURN string, req *PublishRequest) (map[string]interface{}, error) {
	visibility := textutil.FirstNonEmpty(settingString(req.Settings, "visibility"), "PUBLIC")
	if visibility != "PUBLIC" && visibility != "CONNECTIONS" {
		return nil, fmt.Errorf("linkedin visibility %q is not supported", visibility)
	}
	commentary, err := encodeLinkedInCommentary(req.Content, req.Settings)
	if err != nil {
		return nil, err
	}
	payload := map[string]interface{}{
		"author":     authorURN,
		"commentary": commentary,
		"visibility": visibility,
		"distribution": map[string]interface{}{
			"feedDistribution":               "MAIN_FEED",
			"targetEntities":                 []interface{}{},
			"thirdPartyDistributionChannels": []interface{}{},
		},
		"lifecycleState":            "PUBLISHED",
		"isReshareDisabledByAuthor": settingBool(req.Settings, "reshare_disabled"),
	}

	if pollOptions := separatedSettingValues(req.Settings, "poll_options"); len(pollOptions) > 0 {
		if len(req.PlatformMediaIDs) > 0 {
			return nil, fmt.Errorf("linkedin polls cannot be combined with media")
		}
		options := make([]map[string]string, 0, len(pollOptions))
		for _, option := range pollOptions {
			options = append(options, map[string]string{"text": option})
		}
		duration := providerlimits.NormalizeLinkedInPollDuration(settingString(req.Settings, "poll_duration"))
		payload["content"] = map[string]interface{}{
			"poll": map[string]interface{}{
				"question": textutil.FirstNonEmpty(strings.TrimSpace(settingString(req.Settings, "poll_question")), strings.TrimSpace(req.Content)),
				"options":  options,
				"settings": map[string]string{"duration": duration},
			},
		}
	} else if len(req.PlatformMediaIDs) > 1 {
		if len(req.PlatformMediaIDs) > 20 {
			return nil, fmt.Errorf("linkedin multi-image posts support up to 20 images")
		}
		images := make([]map[string]interface{}, 0, len(req.PlatformMediaIDs))
		for index, mediaID := range req.PlatformMediaIDs {
			image := map[string]interface{}{"id": mediaID}
			if altText := mediaAltTextAt(req, index); altText != "" {
				image["altText"] = altText
			}
			images = append(images, image)
		}
		payload["content"] = map[string]interface{}{
			"multiImage": map[string]interface{}{"images": images},
		}
	} else if len(req.PlatformMediaIDs) > 0 {
		mediaItem := map[string]interface{}{
			"id": req.PlatformMediaIDs[0],
		}
		if title := linkedInMediaTitle(req); title != "" {
			mediaItem["title"] = title
		}
		if !isLinkedInVideoURN(req.PlatformMediaIDs[0]) && len(req.MediaAltTexts) > 0 && req.MediaAltTexts[0] != "" {
			mediaItem["altText"] = req.MediaAltTexts[0]
		}
		payload["content"] = map[string]interface{}{
			"media": mediaItem,
		}
	} else if articleURL := EffectiveLinkURL(req.Settings, req.Content); articleURL != "" {
		title, description := linkedInArticleFields(ctx, req, articleURL)
		if title != "" {
			payload["content"] = map[string]interface{}{
				"article": map[string]interface{}{
					"source":      articleURL,
					"title":       title,
					"description": description,
				},
			}
		}
	}

	return payload, nil
}

func (l *LinkedInAdapter) createPost(ctx context.Context, accessToken string, payload map[string]interface{}) (string, error) {
	_, respHeaders, err := sendLinkedInWrite(ctx, accessToken, "https://api.linkedin.com/rest/posts", payload)
	if err != nil {
		return "", fmt.Errorf("posting to linkedin: %w", err)
	}

	postID := respHeaders.Get("x-restli-id")
	if postID == "" {
		// No native id: the write stays accepted so reconciliation owns it.
		// Only a present-but-malformed id is a hard error.
		return "", nil
	}
	if err := validateLinkedInPostID(postID); err != nil {
		return "", err
	}

	return postID, nil
}

// sendLinkedInWrite creates a post or comment and names a duplicate refusal.
func sendLinkedInWrite(ctx context.Context, accessToken, endpoint string, payload map[string]interface{}) ([]byte, http.Header, error) {
	body, headers, err := jsonRequestBody(payload, linkedinHeaders(accessToken, linkedInAPIVersion()))
	if err != nil {
		return nil, nil, err
	}
	respBody, respHeaders, err := sendProviderRequest(ctx, httpClient, http.MethodPost, endpoint, body, headers)
	if err != nil {
		var providerErr *HTTPError
		if errors.As(err, &providerErr) && providerErr.StatusCode == http.StatusUnprocessableEntity && isLinkedInDuplicateContentResponse(respBody) {
			providerErr.Code = "linkedin:duplicate_content"
		}
		return nil, nil, err
	}
	return respBody, respHeaders, nil
}

// isLinkedInDuplicateContentResponse detects LinkedIn's HTTP 422 duplicate
// rejection (which names a share/ugcPost URN in the message without a code
// field) without retaining raw response text or blindly adopting the URN.
func isLinkedInDuplicateContentResponse(body []byte) bool {
	if len(body) == 0 || len(body) > 256*1024 {
		return false
	}
	var payload struct {
		Message string `json:"message"`
	}
	if json.Unmarshal(body, &payload) != nil {
		return false
	}
	lower := strings.ToLower(payload.Message)
	return strings.Contains(lower, "duplicate") && strings.Contains(lower, "urn:li:")
}

var linkedInPostIDPattern = regexp.MustCompile(`^(urn:li:(share|ugcPost):[A-Za-z0-9_-]+|[0-9]+)$`)

// validateLinkedInPostID rejects a provider post id OpenPost could never
// reconcile with. LinkedIn returns share or ugcPost URNs (numeric today,
// alphanumeric tolerated) or a bare numeric id depending on version. A
// missing id stays accepted; a malformed one cannot be looked up, retried,
// or unposted, so it fails instead.
func validateLinkedInPostID(postID string) error {
	if !linkedInPostIDPattern.MatchString(strings.TrimSpace(postID)) {
		return fmt.Errorf("linkedin post response contained an invalid post id")
	}
	return nil
}

var linkedInPlaintextEscaper = strings.NewReplacer(
	`|`, `\|`,
	`{`, `\{`,
	`}`, `\}`,
	`@`, `\@`,
	`[`, `\[`,
	`]`, `\]`,
	`(`, `\(`,
	`)`, `\)`,
	`<`, `\<`,
	`>`, `\>`,
	`#`, `\#`,
	`\`, `\\`,
	`*`, `\*`,
	`_`, `\_`,
	`~`, `\~`,
)

var linkedInTextToken = regexp.MustCompile(`(?i)https?://[^\s\p{Z}\x{0085}]+|www\.[^\s\p{Z}\x{0085}]+|[#＃][\p{L}\p{M}\p{N}]+`)

// encodeLinkedInPlaintext escapes ordinary text and emits native hashtags.
// URLs and user-supplied mention/template syntax remain plaintext.
func encodeLinkedInPlaintext(content string) string {
	return encodeLinkedInPlaintextAt(content, 0, content)
}

func encodeLinkedInPlaintextAt(content string, offset int, authored string) string {
	var encoded strings.Builder
	previous := 0
	for _, match := range linkedInTextToken.FindAllStringIndex(content, -1) {
		start, end := match[0], match[1]
		encoded.WriteString(linkedInPlaintextEscaper.Replace(content[previous:start]))
		token := content[start:end]
		if linkedInHashtag(authored, start+offset, token) {
			sign, size := utf8.DecodeRuneInString(token)
			encoded.WriteString("{hashtag|")
			encoded.WriteString(linkedInPlaintextEscaper.Replace(string(sign)))
			encoded.WriteByte('|')
			encoded.WriteString(token[size:])
			encoded.WriteByte('}')
		} else {
			encoded.WriteString(linkedInPlaintextEscaper.Replace(token))
		}
		previous = end
	}
	encoded.WriteString(linkedInPlaintextEscaper.Replace(content[previous:]))
	return encoded.String()
}

func linkedInHashtag(content string, start int, token string) bool {
	sign, _ := utf8.DecodeRuneInString(token)
	if sign != '#' && sign != '＃' {
		return false
	}
	if start > 0 {
		preceding, _ := utf8.DecodeLastRuneInString(content[:start])
		if unicode.IsLetter(preceding) || unicode.IsNumber(preceding) || (unicode.IsMark(preceding) && preceding != '\ufe0f' && preceding != '\u20e3') || strings.ContainsRune("/=&＃#\\", preceding) {
			return false
		}
	}
	for _, char := range token {
		if unicode.IsLetter(char) {
			return true
		}
	}
	return false
}

func (l *LinkedInAdapter) postComment(ctx context.Context, accessToken, actorURN, activityURN, content string) (string, error) {
	payload, err := linkedInCommentPayload(actorURN, activityURN, content)
	if err != nil {
		return "", err
	}
	return l.sendComment(ctx, accessToken, activityURN, payload)
}

func linkedInCommentPayload(actorURN, activityURN, content string) (map[string]interface{}, error) {
	payload := map[string]interface{}{
		"actor":  actorURN,
		"object": activityURN,
		"message": map[string]interface{}{
			jsonFieldText: content,
		},
	}
	if strings.HasPrefix(activityURN, "urn:li:comment:(") {
		objectURN, err := linkedInCommentObjectURN(activityURN)
		if err != nil {
			return nil, err
		}
		payload["object"] = objectURN
		payload["parentComment"] = activityURN
	}
	return payload, nil
}

func (l *LinkedInAdapter) sendComment(ctx context.Context, accessToken, activityURN string, payload map[string]interface{}) (string, error) {
	respBody, _, err := sendLinkedInWrite(ctx, accessToken, "https://api.linkedin.com/rest/socialActions/"+url.QueryEscape(activityURN)+"/comments", payload)
	if err != nil {
		return "", fmt.Errorf("posting linkedin comment: %w", err)
	}

	var result struct {
		ID         string `json:"id"`
		CommentURN string `json:"commentUrn"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return "", fmt.Errorf("decoding linkedin comment: %w", err)
	}

	// Later segments reply to this comment, which LinkedIn only accepts as a
	// comment URN.
	return textutil.FirstNonEmpty(result.CommentURN, result.ID), nil
}

type linkedinGraphComment struct {
	ID           string `json:"id"`
	CommentURN   string `json:"commentUrn"`
	Actor        string `json:"actor"`
	ActorProfile struct {
		FirstName      string                   `json:"localizedFirstName"`
		LastName       string                   `json:"localizedLastName"`
		VanityName     string                   `json:"vanityName"`
		Name           string                   `json:"localizedName"`
		Logo           linkedInOrganizationLogo `json:"logoV2"`
		ProfilePicture struct {
			DisplayImage linkedInPlayableStreams `json:"displayImage~"`
		} `json:"profilePicture"`
	} `json:"actor~"`
	ParentComment string `json:"parentComment"`
	Created       struct {
		Time int64 `json:"time"`
	} `json:"created"`
	Message struct {
		Text string `json:"text"`
	} `json:"message"`
	CommentsSummary struct {
		TotalFirstLevelComments int `json:"totalFirstLevelComments"`
	} `json:"commentsSummary"`
}

func linkedInCommentFromGraph(item linkedinGraphComment, actorURN, parentID string) Comment {
	id := textutil.FirstNonEmpty(item.CommentURN, item.ID)
	isOurs := actorURN != "" && item.Actor == actorURN
	if parentID == "" {
		parentID = item.ParentComment
	}
	profile := item.ActorProfile
	avatar := (linkedInOrganizationLogo{OriginalStreams: profile.ProfilePicture.DisplayImage}).avatarURL()
	handle := ""
	if profile.VanityName != "" {
		handle = prefixHandle(profile.VanityName)
	}
	return Comment{
		ID:              id,
		ParentID:        parentID,
		AuthorID:        item.Actor,
		AuthorName:      textutil.FirstNonEmpty(strings.TrimSpace(profile.FirstName+" "+profile.LastName), profile.Name),
		AuthorHandle:    handle,
		AuthorAvatarURL: textutil.FirstNonEmpty(avatar, profile.Logo.avatarURL()),
		Text:            item.Message.Text,
		CreatedAt:       linkedInTimestamp(item.Created.Time),
		CanReply:        true,
		CanDelete:       isOurs,
		IsOurs:          isOurs,
	}
}

// linkedInCommentActorProjection decorates each comment's actor URN with the
// commenter's name and picture (person) or name and logo (organization).
const linkedInCommentActorProjection = "(paging,elements*(*,actor~(localizedFirstName,localizedLastName,vanityName,localizedName,profilePicture(displayImage~:playableStreams),logoV2(original~:playableStreams))))"

func fetchLinkedInComments(ctx context.Context, accessToken, objectURN string) ([]linkedinGraphComment, error) {
	endpoint := "https://api.linkedin.com/rest/socialActions/" + url.QueryEscape(objectURN) + "/comments"
	headers := linkedinHeaders(accessToken, linkedInAPIVersion())
	respBody, err := DoRequest(ctx, http.MethodGet, endpoint+"?projection="+url.QueryEscape(linkedInCommentActorProjection), nil, headers)
	var providerErr *HTTPError
	if errors.As(err, &providerErr) && (providerErr.StatusCode == http.StatusBadRequest || providerErr.StatusCode == http.StatusForbidden) {
		// Commenter names are optional. An app LinkedIn refuses the actor
		// decoration for must still list the comments.
		respBody, err = DoRequest(ctx, http.MethodGet, endpoint, nil, headers)
	}
	if err != nil {
		return nil, fmt.Errorf("linkedin comments: %w", err)
	}
	var result struct {
		Elements []linkedinGraphComment `json:"elements"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return nil, fmt.Errorf("decoding linkedin comments: %w", err)
	}
	return result.Elements, nil
}

func (l *LinkedInAdapter) ListComments(ctx context.Context, accessToken, accountID string, externalID string) ([]Comment, error) {
	items, err := fetchLinkedInComments(ctx, accessToken, externalID)
	if err != nil {
		return nil, err
	}

	comments := make([]Comment, 0, len(items))
	actorURN := linkedInAuthorURN(accountID)
	for _, item := range items {
		comment := linkedInCommentFromGraph(item, actorURN, "")
		comment.ConversationID = externalID
		comments = append(comments, comment)
		if item.CommentsSummary.TotalFirstLevelComments <= 0 {
			continue
		}
		// Nested replies are a separate comments edge on the comment URN,
		// not included in GET /socialActions/{shareUrn}/comments.
		replies, err := fetchLinkedInComments(ctx, accessToken, comment.ID)
		if err != nil {
			return nil, err
		}
		for _, reply := range replies {
			parentID := reply.ParentComment
			if parentID == "" {
				parentID = comment.ID
			}
			replyComment := linkedInCommentFromGraph(reply, actorURN, parentID)
			replyComment.ConversationID = externalID
			comments = append(comments, replyComment)
		}
	}
	return comments, nil
}

func (l *LinkedInAdapter) ReplyToComment(ctx context.Context, accessToken, accountID, commentID, message string) (string, error) {
	actorURN := linkedInAuthorURN(accountID)
	objectURN, err := linkedInCommentObjectURN(commentID)
	if err != nil {
		return "", err
	}
	apiVersion := linkedInAPIVersion()
	endpoint := "https://api.linkedin.com/rest/socialActions/" + url.QueryEscape(commentID) + "/comments"
	payload := map[string]interface{}{
		"actor":         actorURN,
		"object":        objectURN,
		"parentComment": commentID,
		"message": map[string]interface{}{
			jsonFieldText: strings.TrimSpace(message),
		},
	}
	respBody, err := DoJSON(ctx, http.MethodPost, endpoint, payload, linkedinHeaders(accessToken, apiVersion))
	if err != nil {
		return "", fmt.Errorf("posting linkedin comment reply: %w", err)
	}
	var result struct {
		ID         string `json:"id"`
		CommentURN string `json:"commentUrn"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return "", fmt.Errorf("decoding linkedin comment reply: %w", err)
	}
	// Replies stay addressable as comment URNs, the same order ListComments
	// and postComment use: LinkedIn only accepts a comment URN for nested
	// targets and comment management.
	return textutil.FirstNonEmpty(result.CommentURN, result.ID), nil
}

func (l *LinkedInAdapter) HideComment(context.Context, string, string, string) error {
	return fmt.Errorf("linkedin hide comment: %w", ErrUnsupportedCommentAction)
}

func (l *LinkedInAdapter) DeleteComment(ctx context.Context, accessToken, accountID, commentID string) error {
	objectURN, shortCommentID, err := linkedInCommentTarget(commentID)
	if err != nil {
		return err
	}
	endpoint := "https://api.linkedin.com/rest/socialActions/" + url.QueryEscape(objectURN) + "/comments/" + url.PathEscape(shortCommentID)
	if actorURN := linkedInAuthorURN(accountID); actorURN != "" {
		endpoint += "?actor=" + url.QueryEscape(actorURN)
	}
	if _, err := DoRequest(ctx, http.MethodDelete, endpoint, nil, linkedinHeaders(accessToken, linkedInAPIVersion())); err != nil {
		return fmt.Errorf("deleting linkedin comment: %w", err)
	}
	return nil
}

func linkedInAuthorURN(accountID string) string {
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return ""
	}
	if strings.HasPrefix(accountID, "urn:li:") {
		return accountID
	}
	return "urn:li:person:" + accountID
}

func linkedInTimestamp(milliseconds int64) string {
	if milliseconds <= 0 {
		return ""
	}
	return time.UnixMilli(milliseconds).UTC().Format(time.RFC3339)
}

func linkedInCommentObjectURN(commentURN string) (string, error) {
	objectURN, _, err := linkedInCommentTarget(commentURN)
	return objectURN, err
}

func linkedInCommentTarget(commentURN string) (string, string, error) {
	commentURN = strings.TrimSpace(commentURN)
	if commentURN == "" {
		return "", "", fmt.Errorf("linkedin comment reference is required")
	}
	if !strings.HasPrefix(commentURN, "urn:li:comment:(") || !strings.HasSuffix(commentURN, ")") {
		return "", "", fmt.Errorf("linkedin comment reference must be a comment URN")
	}
	inner := strings.TrimSuffix(strings.TrimPrefix(commentURN, "urn:li:comment:("), ")")
	index := strings.LastIndex(inner, ",")
	if index < 0 {
		return "", "", fmt.Errorf("linkedin comment reference is malformed")
	}
	objectURN := strings.TrimSpace(inner[:index])
	commentID := strings.TrimSpace(inner[index+1:])
	if objectURN == "" || commentID == "" {
		return "", "", fmt.Errorf("linkedin comment reference is malformed")
	}
	return objectURN, commentID, nil
}

func linkedInMediaStatus(ctx context.Context, accessToken, kind, urn string) error {
	if !strings.HasPrefix(urn, "urn:li:"+kind+":") {
		return &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: fmt.Errorf("invalid linkedin %s URN", kind)}
	}
	statusURL := "https://api.linkedin.com/rest/" + kind + "s/" + url.QueryEscape(urn)
	respBody, err := DoRequest(ctx, http.MethodGet, statusURL, nil, linkedinHeaders(accessToken, linkedInAPIVersion()))
	if err != nil {
		return &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: fmt.Errorf("linkedin %s status: %w", kind, err)}
	}
	var result struct {
		Status                  string `json:"status"`
		ProcessingFailureReason string `json:"processingFailureReason"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: fmt.Errorf("decoding linkedin %s status: %w", kind, err)}
	}
	switch result.Status {
	case "AVAILABLE":
		return nil
	case "PROCESSING", "WAITING_UPLOAD":
		return ErrMediaProcessingPending
	case "PROCESSING_FAILED", platformStatusFailed:
		message := "linkedin " + kind + " processing failed"
		if result.ProcessingFailureReason != "" {
			message += ": " + result.ProcessingFailureReason
		}
		return &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: errors.New(message)}
	default:
		return &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: fmt.Errorf("unknown linkedin %s status %q", kind, result.Status)}
	}
}

func isLinkedInVideoURN(urn string) bool {
	return strings.HasPrefix(urn, "urn:li:video:")
}

func isLinkedInDocumentMime(mimeType string) bool {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "application/pdf",
		"application/msword",
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		"application/vnd.ms-powerpoint",
		"application/vnd.openxmlformats-officedocument.presentationml.presentation":
		return true
	default:
		return false
	}
}

func linkedInMediaTitle(req *PublishRequest) string {
	if title := settingString(req.Settings, "document_title"); title != "" {
		return title
	}
	if strings.TrimSpace(req.Title) != "" {
		return strings.TrimSpace(req.Title)
	}
	if len(req.Media) > 0 && strings.TrimSpace(req.Media[0].OriginalFilename) != "" {
		return strings.TrimSpace(req.Media[0].OriginalFilename)
	}
	return settingString(req.Settings, "title")
}

func linkedinHeaders(accessToken, apiVersion string) map[string]string {
	return map[string]string{
		headerAuthorization:         bearerPrefix + accessToken,
		headerContentType:           contentTypeJSON,
		"X-Restli-Protocol-Version": "2.0.0",
		"Linkedin-Version":          apiVersion,
	}
}

func encodeLinkedInAuthQuery(params map[string]string) string {
	parts := make([]string, 0, len(params))
	for k, v := range params {
		encodedValue := url.QueryEscape(v)
		if k == "scope" {
			encodedValue = strings.ReplaceAll(encodedValue, "+", "%20")
		}
		parts = append(parts, url.QueryEscape(k)+"="+encodedValue)
	}
	return strings.Join(parts, "&")
}

func DoJSONWithHeaders(ctx context.Context, method, url string, payload any, headers map[string]string) (http.Header, error) {
	body, headers, err := jsonRequestBody(payload, headers)
	if err != nil {
		return nil, err
	}
	_, respHeaders, err := sendProviderRequest(ctx, httpClient, method, url, body, headers)
	if err != nil {
		return nil, err
	}
	return respHeaders, nil
}
