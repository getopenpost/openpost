package providerreadiness

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/providerpolicy"
)

type RuntimeApp struct {
	Config              platform.AppConfig
	Source              ConfigurationSource
	ProviderEnvironment ProviderEnvironment
}

type RuntimeConfiguration struct {
	Provider            string
	AppFingerprint      string
	InstanceFingerprint string
	ProviderEnvironment ProviderEnvironment
	Evidence            ConfigurationEvidence
}

type ConfigurationCatalog struct {
	mu   sync.RWMutex
	apps map[string]RuntimeConfiguration
}

func NewConfigurationCatalog(layers ...[]RuntimeApp) (*ConfigurationCatalog, error) {
	catalog := &ConfigurationCatalog{apps: make(map[string]RuntimeConfiguration)}
	for _, layer := range layers {
		for _, app := range layer {
			if err := catalog.Register(app); err != nil {
				return nil, err
			}
		}
	}
	return catalog, nil
}

func RuntimeApps(configs []platform.AppConfig, source ConfigurationSource, environment ProviderEnvironment) []RuntimeApp {
	result := make([]RuntimeApp, 0, len(configs))
	for _, config := range configs {
		result = append(result, RuntimeApp{Config: config, Source: source, ProviderEnvironment: environment})
	}
	return result
}

func OperatorRuntimeApps(configs []platform.AppConfig, environment ProviderEnvironment) []RuntimeApp {
	result := RuntimeApps(configs, ConfigurationSourceEnvironment, environment)
	for index := range result {
		config := platform.NormalizeAppConfig(result[index].Config)
		if platform.IsBuiltInAppConfig(config) {
			result[index].Source = ConfigurationSourceBuiltIn
		}
	}
	return result
}

func (c *ConfigurationCatalog) Register(app RuntimeApp) error {
	if c == nil {
		return errors.New("provider configuration catalog is unavailable")
	}
	config := platform.NormalizeAppConfig(app.Config)
	if !providerPattern.MatchString(config.Provider) || !validConfigurationSource(app.Source) ||
		!validProviderEnvironment(app.ProviderEnvironment) {
		return errors.New("runtime provider app configuration is invalid")
	}
	fingerprint, err := AppFingerprint(config)
	if err != nil {
		return err
	}
	instanceFingerprint, err := InstanceFingerprint(config.InstanceURL)
	if err != nil {
		return err
	}
	resolved := RuntimeConfiguration{
		Provider:            config.Provider,
		AppFingerprint:      fingerprint,
		InstanceFingerprint: instanceFingerprint,
		ProviderEnvironment: app.ProviderEnvironment,
		Evidence: ConfigurationEvidence{
			State:          ConfigurationStateConfigured,
			Source:         app.Source,
			AppFingerprint: fingerprint,
		},
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.apps[catalogKey(config)] = resolved
	return nil
}

// catalogKey is the one lookup key for registration and resolution. Instance
// URLs are canonicalized the same way dynamic registration stores them, so a
// gate asked about "example.social" finds the app registered for
// "https://example.social". Fingerprints keep the configured spelling.
func catalogKey(app platform.AppConfig) string {
	app = platform.NormalizeAppConfig(app)
	app.InstanceURL = CanonicalInstanceURL(app.Provider, app.InstanceURL)
	return platform.AppConfigMergeKey(app)
}

// CanonicalInstanceURL returns the instance key readiness uses for providers
// whose apps are registered per instance (Mastodon and Pixelfed): https by
// default, lowercase scheme and host, no path, no trailing slash. Other
// providers and connection modes are returned trimmed and unchanged.
func CanonicalInstanceURL(provider, instanceURL string) string {
	instanceURL = strings.TrimRight(strings.TrimSpace(instanceURL), "/")
	if instanceURL == "" || !instanceKeyedProvider(provider) {
		return instanceURL
	}
	raw := instanceURL
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Hostname() == "" {
		return instanceURL
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	parsed.Host = strings.ToLower(parsed.Host)
	parsed.User = nil
	parsed.Path, parsed.RawPath, parsed.RawQuery, parsed.Fragment = "", "", "", ""
	parsed.ForceQuery, parsed.RawFragment = false, ""
	return strings.TrimRight(parsed.String(), "/")
}

func instanceKeyedProvider(provider string) bool {
	provider = strings.ToLower(strings.TrimSpace(provider))
	return provider == capabilities.ProviderMastodon || provider == capabilities.ProviderPixelfed
}

func (c *ConfigurationCatalog) Resolve(provider, instanceURL string, environment ProviderEnvironment) RuntimeConfiguration {
	provider = strings.ToLower(strings.TrimSpace(provider))
	instanceURL = CanonicalInstanceURL(provider, instanceURL)
	app := platform.AppConfig{Provider: provider, InstanceURL: instanceURL}
	fingerprintInstanceURL := instanceURL
	if provider == capabilities.ProviderDiscord && instanceURL == platform.ConnectionModeBot {
		app.ConnectionMode = platform.ConnectionModeBot
		fingerprintInstanceURL = ""
	}
	if provider == capabilities.ProviderInstagram && instanceURL == platform.ConnectionModeInstagramLogin {
		app.ConnectionMode = platform.ConnectionModeInstagramLogin
		fingerprintInstanceURL = ""
	}
	key := catalogKey(app)
	if c != nil {
		c.mu.RLock()
		configured, ok := c.apps[key]
		c.mu.RUnlock()
		if ok {
			return configured
		}
	}
	instanceFingerprint, _ := InstanceFingerprint(fingerprintInstanceURL)
	return RuntimeConfiguration{
		Provider:            provider,
		AppFingerprint:      missingAppFingerprint(provider, instanceFingerprint),
		InstanceFingerprint: instanceFingerprint,
		ProviderEnvironment: environment,
		Evidence:            ConfigurationEvidence{State: ConfigurationStateMissing, Source: ConfigurationSourceUnknown},
	}
}

// ContainsSubject reports whether the exact non-secret provider-app identity
// represented by a certification subject is still present in the effective
// runtime configuration. It deliberately compares fingerprints rather than
// accepting a provider name or adapter registration as configuration proof.
func (c *ConfigurationCatalog) ContainsSubject(subject Subject) bool {
	if c == nil {
		return false
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	for _, configured := range c.apps {
		if configured.Provider == subject.Provider &&
			configured.AppFingerprint == subject.AppFingerprint &&
			configured.InstanceFingerprint == subject.InstanceFingerprint &&
			configured.ProviderEnvironment == subject.ProviderEnvironment {
			return true
		}
	}
	return false
}

// AppFingerprint binds certification to the provider app identity and callback
// contract without storing or hashing the client secret. Secret rotation does
// not change provider approval or capability semantics.
func AppFingerprint(config platform.AppConfig) (string, error) {
	config = platform.NormalizeAppConfig(config)
	if !providerPattern.MatchString(config.Provider) {
		return "", errors.New("provider app is invalid")
	}
	if config.Provider == capabilities.ProviderPinterest || config.Provider == capabilities.ProviderTelegram ||
		(config.Provider == capabilities.ProviderInstagram && config.ConnectionMode == platform.ConnectionModeInstagramLogin) ||
		(config.Provider == capabilities.ProviderDiscord && config.ConnectionMode == platform.ConnectionModeBot) {
		return digestJSON(struct {
			Provider       string `json:"provider"`
			ConnectionMode string `json:"connection_mode"`
			ClientID       string `json:"client_id"`
			BotUsername    string `json:"bot_username"`
			RedirectURI    string `json:"redirect_uri"`
		}{
			Provider: config.Provider, ConnectionMode: config.ConnectionMode, ClientID: config.ClientID,
			BotUsername: config.BotUsername, RedirectURI: config.RedirectURI,
		})
	}
	// The X OAuth 2.0 client changes the authorization protocol, so it is
	// part of the app identity. Omitted when unset, which keeps fingerprints
	// of OAuth 1.0a-only X apps unchanged.
	return digestJSON(struct {
		Provider       string `json:"provider"`
		ClientID       string `json:"client_id"`
		RedirectURI    string `json:"redirect_uri"`
		InstanceURL    string `json:"instance_url"`
		OAuth2ClientID string `json:"oauth2_client_id,omitempty"`
	}{
		Provider:       config.Provider,
		ClientID:       config.ClientID,
		RedirectURI:    config.RedirectURI,
		InstanceURL:    config.InstanceURL,
		OAuth2ClientID: config.OAuth2ClientID,
	})
}

func InstanceFingerprint(instanceURL string) (string, error) {
	instanceURL = strings.TrimRight(strings.TrimSpace(instanceURL), "/")
	if instanceURL == "" {
		return "", nil
	}
	return digestJSON(instanceURL)
}

// AccountReferenceHash binds live certification to the exact internal account
// used for the test without storing the provider account ID, username, or
// workspace identity in the certification ledger.
func AccountReferenceHash(account models.SocialAccount) (string, error) {
	if strings.TrimSpace(account.ID) == "" || strings.TrimSpace(account.WorkspaceID) == "" ||
		!providerPattern.MatchString(strings.TrimSpace(account.Platform)) {
		return "", errors.New("provider certification account reference is invalid")
	}
	return digestJSON(struct {
		SchemaVersion int    `json:"schema_version"`
		WorkspaceID   string `json:"workspace_id"`
		AccountID     string `json:"account_id"`
		Provider      string `json:"provider"`
	}{
		SchemaVersion: 1,
		WorkspaceID:   strings.TrimSpace(account.WorkspaceID),
		AccountID:     strings.TrimSpace(account.ID),
		Provider:      strings.TrimSpace(account.Platform),
	})
}

func missingAppFingerprint(provider, instanceFingerprint string) string {
	digest, _ := digestJSON(struct {
		Missing             bool   `json:"missing"`
		Provider            string `json:"provider"`
		InstanceFingerprint string `json:"instance_fingerprint"`
	}{Missing: true, Provider: provider, InstanceFingerprint: instanceFingerprint})
	return digest
}

func digestJSON(value any) (string, error) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(encoded)
	return "sha256:" + hex.EncodeToString(sum[:]), nil
}

func PublicationContract(
	capability capabilities.Capability,
	operation Operation,
	enforceCertification bool,
	accountKind string,
	policyMode string,
) (CertificationContract, error) {
	if operation != OperationPublishImmediate && operation != OperationPublishScheduled {
		return CertificationContract{}, errors.New("publication readiness operation is invalid")
	}
	capabilityDigest, err := publicationOutputDigest(capability)
	if err != nil {
		return CertificationContract{}, err
	}
	accountKind = normalizedPolicyToken(accountKind, "standard")
	policyMode = normalizedPolicyToken(policyMode, capability.Provider+".unspecified")
	subject := Subject{
		Provider: capability.Provider, AccountKind: accountKind,
		OutputProfile: capability.OutputProfile, Operation: operation, PolicyMode: policyMode,
	}
	scopes := RequiredScopesForSubject(subject)
	policyDigest, err := policyDigest(capability.Provider, capability.OutputProfile, operation, policyMode, scopes)
	if err != nil {
		return CertificationContract{}, err
	}
	requiredApprovalTier := ""
	if enforceCertification && capability.Provider == capabilities.ProviderPinterest {
		requiredApprovalTier = "standard"
	}
	requirements := Requirements{
		RequireConfiguration:         true,
		RequireProductionDeployment:  enforceCertification,
		RequireProductionProviderApp: enforceCertification,
		RequireApproval:              enforceCertification,
		RequiredApprovalTier:         requiredApprovalTier,
		RequireAuthorization:         true,
		RequireLocalEvidence:         enforceCertification,
		RequireLiveEvidence:          enforceCertification,
		AllowTrialExecution:          enforceCertification,
	}
	if enforceCertification || capability.Provider == capabilities.ProviderSnapchat {
		requirements.RequiredScopes = scopes
	}
	if enforceCertification {
		checks := publicationCheckRequirements(operation)
		requirements.RequiredLocalChecks = append([]CheckRequirement(nil), checks...)
		requirements.RequiredLiveChecks = append([]CheckRequirement(nil), checks...)
	}
	return CertificationContract{
		SchemaVersion:    CertificationContractSchemaVersion,
		CapabilityDigest: capabilityDigest,
		PolicyDigest:     policyDigest,
		Requirements:     requirements,
	}, nil
}

type cachedOutputDigest struct {
	capability capabilities.Capability
	digest     string
}

// The catalog has a fixed set of output profiles, so this stays bounded to one
// canonical entry per profile. Account-adjusted capabilities are verified by
// value and never stored.
var outputDigestCache sync.Map

// A certification subject names an output profile, which can support several
// authoring formats. Bind all of their constraints to the same evidence.
func publicationOutputDigest(capability capabilities.Capability) (string, error) {
	key := capability.Provider + "\x00" + capability.OutputProfile + "\x00" + capability.Profile
	if cached, ok := outputDigestCache.Load(key); ok {
		entry := cached.(cachedOutputDigest)
		if reflect.DeepEqual(entry.capability, capability) {
			return entry.digest, nil
		}
	}
	formats := []capabilities.Capability{capability}
	for _, registered := range capabilities.All() {
		if registered.Provider != capability.Provider || registered.OutputProfile != capability.OutputProfile || registered.Profile == capability.Profile {
			continue
		}
		formats = append(formats, registered)
	}
	slices.SortFunc(formats, func(a, b capabilities.Capability) int { return strings.Compare(a.Profile, b.Profile) })
	digest, err := digestJSON(formats)
	if err != nil {
		return "", err
	}
	if canonical, found := capabilities.Find(capability.Provider, capability.Profile); found &&
		canonical.OutputProfile == capability.OutputProfile &&
		reflect.DeepEqual(canonical, capability) {
		outputDigestCache.Store(key, cachedOutputDigest{capability: capability, digest: digest})
	}
	return digest, nil
}

// OperationContract binds each non-publishing provider operation to independent
// readiness evidence rather than borrowing connect or publish certification.
func OperationContract(provider string, operation Operation, enforceCertification bool, accountKind string) (CertificationContract, error) {
	provider = strings.TrimSpace(provider)
	if !AccountOperationSupported(provider, "", operation) {
		return CertificationContract{}, errors.New("provider readiness operation is not implemented")
	}
	accountKind = normalizedPolicyToken(accountKind, "standard")
	policyMode := provider + "." + string(operation)
	capabilityDigest, err := digestJSON(struct {
		SchemaVersion int       `json:"schema_version"`
		Provider      string    `json:"provider"`
		Operation     Operation `json:"operation"`
	}{SchemaVersion: 1, Provider: provider, Operation: operation})
	if err != nil {
		return CertificationContract{}, err
	}
	subject := Subject{Provider: provider, AccountKind: accountKind, Operation: operation, PolicyMode: policyMode}
	scopes := RequiredScopesForSubject(subject)
	policyDigest, err := policyDigest(provider, "account", operation, policyMode, scopes)
	if err != nil {
		return CertificationContract{}, err
	}
	requirements := Requirements{
		RequireConfiguration:         true,
		RequireAuthorization:         provider == capabilities.ProviderPinterest || provider == capabilities.ProviderGoogleBusiness,
		RequireProductionDeployment:  enforceCertification,
		RequireProductionProviderApp: enforceCertification,
		RequireApproval:              enforceCertification,
		RequireLocalEvidence:         enforceCertification,
		RequireLiveEvidence:          enforceCertification,
		AllowTrialExecution:          enforceCertification && provider == capabilities.ProviderPinterest,
	}
	if provider == capabilities.ProviderGoogleBusiness {
		requirements.RequiredScopes = scopes
	}
	if enforceCertification {
		if provider == capabilities.ProviderPinterest {
			requirements.RequiredApprovalTier = "standard"
			requirements.RequiredScopes = scopes
		}
		checks := operationCheckRequirements(operation)
		requirements.RequiredLocalChecks = append([]CheckRequirement(nil), checks...)
		requirements.RequiredLiveChecks = append([]CheckRequirement(nil), checks...)
	}
	return CertificationContract{
		SchemaVersion: CertificationContractSchemaVersion, CapabilityDigest: capabilityDigest,
		PolicyDigest: policyDigest, Requirements: requirements,
	}, nil
}

func ConnectionContract(provider string, enforceCertification bool) (CertificationContract, error) {
	provider = strings.TrimSpace(provider)
	capabilityDigest, err := digestJSON(struct {
		SchemaVersion int    `json:"schema_version"`
		Provider      string `json:"provider"`
		Operation     string `json:"operation"`
	}{SchemaVersion: 1, Provider: provider, Operation: string(OperationConnect)})
	if err != nil {
		return CertificationContract{}, err
	}
	policyDigest, err := policyDigest(provider, "connect", OperationConnect, "default", nil)
	if err != nil {
		return CertificationContract{}, err
	}
	requiredApprovalTier := ""
	if enforceCertification && provider == capabilities.ProviderPinterest {
		requiredApprovalTier = "standard"
	}
	return CertificationContract{
		SchemaVersion:    CertificationContractSchemaVersion,
		CapabilityDigest: capabilityDigest,
		PolicyDigest:     policyDigest,
		Requirements: Requirements{
			RequireConfiguration:         true,
			RequireProductionDeployment:  enforceCertification,
			RequireProductionProviderApp: enforceCertification,
			RequireApproval:              enforceCertification,
			RequiredApprovalTier:         requiredApprovalTier,
			AllowTrialExecution:          enforceCertification,
		},
	}, nil
}

// PublicationPolicyMode normalizes provider policy dimensions that can change
// approval, scope, or delivery semantics. Scheduling remains represented by
// Operation and never enters this value.
func PublicationPolicyMode(
	account models.SocialAccount,
	capability capabilities.Capability,
	settings map[string]any,
) string {
	return providerpolicy.Mode(account, capability, settings)
}

func normalizedPolicyToken(value, fallback string) string {
	return providerpolicy.NormalizeToken(value, fallback)
}

// RequiredScopesForSubject binds authorization evidence to account kind,
// output, operation, and provider policy rather than a provider-wide union.
func RequiredScopesForSubject(subject Subject) []string {
	if !subject.Operation.IsPublish() {
		return accountOperationScopes(subject)
	}
	return publicationScopes(subject)
}

func accountOperationScopes(subject Subject) []string {
	if subject.Provider == capabilities.ProviderGoogleBusiness && subject.Operation == OperationAnalytics {
		return []string{"https://www.googleapis.com/auth/business.manage"}
	}
	if subject.Provider == capabilities.ProviderPinterest {
		switch subject.Operation {
		case OperationDiscover:
			return []string{"pins:read"}
		case OperationAnalytics:
			return []string{"pins:read", "user_accounts:read"}
		}
	}
	return nil
}

func publicationScopes(subject Subject) []string {
	switch subject.Provider {
	case capabilities.ProviderSnapchat:
		return []string{platform.SnapchatProfileScope}
	case capabilities.ProviderFacebook:
		return []string{"pages_manage_posts", "pages_read_engagement"}
	case capabilities.ProviderPinterest:
		return []string{"boards:read", "boards:write", "pins:read", "pins:write", "user_accounts:read"}
	case capabilities.ProviderInstagram:
		if strings.HasPrefix(subject.PolicyMode, "instagram.instagram_login.") {
			return []string{"instagram_business_basic", "instagram_business_content_publish"}
		}
		return []string{"instagram_basic", "instagram_content_publish"}
	case capabilities.ProviderYouTube:
		return []string{"https://www.googleapis.com/auth/youtube", "https://www.googleapis.com/auth/youtube.upload"}
	case capabilities.ProviderTikTok:
		if strings.HasPrefix(subject.PolicyMode, "tiktok.upload") {
			return []string{"user.info.basic", "video.upload"}
		}
		return []string{"user.info.basic", "video.publish"}
	case capabilities.ProviderLinkedIn:
		if subject.AccountKind == "organization" {
			return []string{"w_organization_social"}
		}
		return []string{"w_member_social"}
	case capabilities.ProviderThreads:
		return []string{"threads_basic", "threads_content_publish"}
	default:
		return nil
	}
}

func AuthorizationForAccount(account models.SocialAccount, grant *models.OAuthGrant, now time.Time) AuthorizationEvidence {
	grantedScopes := splitScopeSet(account.GrantedScopes)
	if !account.IsActive {
		return AuthorizationEvidence{
			State:         AuthorizationStateReconnectRequired,
			GrantedScopes: grantedScopes,
			ReasonCode:    "account_inactive",
		}
	}
	if grant == nil || grant.ID == "" || grant.ValidationStatus != "valid" || !grant.RevokedAt.IsZero() || grant.ValidatedAt.IsZero() {
		return AuthorizationEvidence{
			State:         AuthorizationStateReconnectRequired,
			GrantedScopes: grantedScopes,
			ReasonCode:    "grant_unverified",
		}
	}
	grantedScopes = splitScopeSet(grant.GrantedScopes)
	expiresAt := grant.AccessTokenExpiresAt
	if len(grant.RefreshTokenEnc) > 0 {
		expiresAt = grant.RefreshTokenExpiresAt
	}
	state := AuthorizationStateValid
	reason := ""
	if !expiresAt.IsZero() && !expiresAt.After(now) {
		state = AuthorizationStateReconnectRequired
		reason = "grant_expired"
	}
	return AuthorizationEvidence{
		State:         state,
		GrantedScopes: grantedScopes,
		ValidatedAt:   grant.ValidatedAt,
		ExpiresAt:     expiresAt,
		ReasonCode:    reason,
	}
}

func AccountKind(account models.SocialAccount) string {
	return providerpolicy.AccountKind(account)
}

func splitScopeSet(raw string) []string {
	fields := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ' ' || r == '\n' || r == '\t'
	})
	seen := make(map[string]struct{}, len(fields))
	result := make([]string, 0, len(fields))
	for _, field := range fields {
		field = strings.TrimSpace(field)
		if field == "" {
			continue
		}
		if _, duplicate := seen[field]; duplicate {
			continue
		}
		seen[field] = struct{}{}
		result = append(result, field)
	}
	slices.Sort(result)
	return result
}

func operationCheckRequirements(operation Operation) []CheckRequirement {
	checks := []CheckRequirement{{Kind: CheckConnect}, {Kind: CheckAuthorization}}
	switch operation {
	case OperationDiscover:
		checks = append(checks, CheckRequirement{Kind: CheckDiscovery})
	case OperationObservation:
		checks = append(checks, CheckRequirement{Kind: CheckObservation})
	case OperationAnalytics:
		checks = append(checks, CheckRequirement{Kind: CheckAnalytics})
	}
	return append(checks,
		CheckRequirement{Kind: CheckRefresh, AllowNotApplicable: true},
		CheckRequirement{Kind: CheckRevoke, AllowNotApplicable: true},
	)
}

func publicationCheckRequirements(operation Operation) []CheckRequirement {
	checks := []CheckRequirement{
		{Kind: CheckConnect},
		{Kind: CheckAuthorization},
		{Kind: CheckFinalResult},
		{Kind: CheckRefresh, AllowNotApplicable: true},
		{Kind: CheckRevoke, AllowNotApplicable: true},
	}
	if operation == OperationPublishScheduled {
		checks = append(checks, CheckRequirement{Kind: CheckPublishScheduled})
	} else {
		checks = append(checks, CheckRequirement{Kind: CheckPublishImmediate})
	}
	return checks
}

func policyDigest(provider, outputProfile string, operation Operation, policyMode string, scopes []string) (string, error) {
	return digestJSON(struct {
		SchemaVersion  int       `json:"schema_version"`
		PolicyRevision string    `json:"policy_revision"`
		Provider       string    `json:"provider"`
		OutputProfile  string    `json:"output_profile"`
		Operation      Operation `json:"operation"`
		PolicyMode     string    `json:"policy_mode"`
		RequiredScopes []string  `json:"required_scopes"`
	}{
		SchemaVersion:  1,
		PolicyRevision: "2026-08-09.1",
		Provider:       provider,
		OutputProfile:  outputProfile,
		Operation:      operation,
		PolicyMode:     policyMode,
		RequiredScopes: append([]string(nil), scopes...),
	})
}
