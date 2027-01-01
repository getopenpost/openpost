package providerreadiness

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/uptrace/bun"
)

type ServiceOptions struct {
	ZernioInstanceFingerprint    string
	ZernioKeyFingerprint         string
	Now                          func() time.Time
	DisabledProviders            []string
	DynamicRegistrationProviders []string
	DefaultControl               RuntimeControlState
	Configurations               *ConfigurationCatalog
	InstanceApps                 platform.InstanceApps
	ManagedProduction            bool
	EnforceCertification         bool
	CurrentRevision              string
}

type Service struct {
	zernioInstanceFingerprint string
	zernioKeyFingerprint      string
	ledger                    Ledger
	authorizations            AuthorizationSource
	now                       func() time.Time
	disabledProviders         map[string]struct{}
	implemented               map[string]struct{}
	dynamicRegistration       map[string]struct{}
	defaultControl            RuntimeControlState
	configurations            *ConfigurationCatalog
	instanceApps              platform.InstanceApps
	managedProduction         bool
	enforceCertification      bool
	currentRevision           string
	deployment                DeploymentEnvironment
	providerEnv               ProviderEnvironment
	cache                     *readCache
}

func NewService(ledger Ledger, options ServiceOptions) *Service {
	now := options.Now
	if now == nil {
		now = time.Now
	}
	disabled := make(map[string]struct{}, len(options.DisabledProviders))
	for _, provider := range options.DisabledProviders {
		if providerPattern.MatchString(provider) {
			disabled[provider] = struct{}{}
		}
	}
	implemented := make(map[string]struct{})
	for _, capability := range capabilities.All() {
		implemented[capability.Provider] = struct{}{}
	}
	dynamicRegistration := make(map[string]struct{}, len(options.DynamicRegistrationProviders))
	for _, provider := range options.DynamicRegistrationProviders {
		provider = strings.ToLower(strings.TrimSpace(provider))
		if _, ok := implemented[provider]; ok {
			dynamicRegistration[provider] = struct{}{}
		}
	}
	defaultControl := options.DefaultControl
	if defaultControl != RuntimeControlStateEnabled {
		defaultControl = RuntimeControlStateUnknown
	}
	deployment := DeploymentEnvironmentLocal
	providerEnv := ProviderEnvironmentDevelopment
	if options.ManagedProduction {
		deployment = DeploymentEnvironmentProduction
		providerEnv = ProviderEnvironmentProduction
	}
	service := &Service{
		zernioInstanceFingerprint: options.ZernioInstanceFingerprint,
		zernioKeyFingerprint:      options.ZernioKeyFingerprint,
		ledger:                    ledger,
		now:                       now,
		disabledProviders:         disabled,
		implemented:               implemented,
		dynamicRegistration:       dynamicRegistration,
		defaultControl:            defaultControl,
		configurations:            options.Configurations,
		instanceApps:              options.InstanceApps,
		managedProduction:         options.ManagedProduction,
		enforceCertification:      options.EnforceCertification,
		currentRevision:           strings.TrimSpace(options.CurrentRevision),
		deployment:                deployment,
		providerEnv:               providerEnv,
	}
	service.authorizations, _ = ledger.(AuthorizationSource)
	return service
}

// WithLedger returns a request-scoped copy that reads authorization and
// readiness facts through the supplied database boundary. Scheduling uses it
// with the same transaction that locks and snapshots the publication.
func (s *Service) WithLedger(ledger Ledger) *Service {
	if s == nil {
		return nil
	}
	clone := *s
	clone.ledger = ledger
	clone.authorizations, _ = ledger.(AuthorizationSource)
	// Facts read through another ledger boundary must never be reused.
	clone.cache = nil
	return &clone
}

type PublicationDecisionInput struct {
	Provider                    string
	InstanceURL                 string
	AccountKind                 string
	CurrentAccountReferenceHash string
	Capability                  capabilities.Capability
	Operation                   Operation
	Intent                      ExecutionIntent
	PolicyMode                  string
	Authorization               AuthorizationEvidence
}

type CertificationContext struct {
	Subject              Subject
	AccountReferenceHash string
	Contract             CertificationContract
	Authorization        AuthorizationEvidence
}

// ResolveCertificationContext derives the immutable certification subject
// from the exact stored account and current runtime. Callers cannot supply
// app identity, account kind, account reference, scopes, or contract digests.
//
//nolint:gocyclo // Certification context centralizes read and publish subject derivation without parallel evidence paths.
func (s *Service) ResolveCertificationContext(
	ctx context.Context,
	account models.SocialAccount,
	outputProfile string,
	operation Operation,
	settings map[string]any,
	claimedPolicyMode string,
) (CertificationContext, error) {
	if s == nil || s.authorizations == nil {
		return CertificationContext{}, errors.New("provider readiness authorization source is unavailable")
	}
	if !operation.IsPublish() && !operation.IsAccountRead() {
		return CertificationContext{}, errors.New("provider certification operation is invalid")
	}
	var capability capabilities.Capability
	if operation.IsPublish() {
		var found bool
		capability, found = capabilities.FindOutput(account.Platform, strings.TrimSpace(outputProfile))
		if !found || !s.isPublicationImplemented(account.Platform, capability.OutputProfile) {
			return CertificationContext{}, errors.New("provider certification output profile is not implemented")
		}
	} else if strings.TrimSpace(outputProfile) != "" {
		return CertificationContext{}, errors.New("account read certification does not use an output profile")
	}
	configuration := s.accountConfiguration(ctx, account.Platform, accountConfigurationRef(account))
	if configuration.Evidence.State != ConfigurationStateConfigured {
		return CertificationContext{}, errors.New("provider certification account is not exactly configured")
	}
	policyMode := account.Platform + "." + string(operation)
	accountKind := AccountKind(account)
	if operation.IsPublish() {
		policyMode = PublicationPolicyMode(account, capability, settings)
	}
	contract, err := s.certificationContract(account.Platform, capability, operation, accountKind, policyMode)
	if claimedPolicyMode = strings.TrimSpace(claimedPolicyMode); claimedPolicyMode != "" && claimedPolicyMode != policyMode {
		return CertificationContext{}, errors.New("provider certification policy mode does not match the account settings")
	}
	if err != nil {
		return CertificationContext{}, err
	}
	authorization, err := s.authorizationForAccount(ctx, account, s.decisionTime())
	if err != nil {
		return CertificationContext{}, err
	}
	if contract.Requirements.RequireAuthorization && authorization.State != AuthorizationStateValid {
		return CertificationContext{}, errors.New("provider certification account authorization is not valid")
	}
	if !contract.Requirements.RequireAuthorization {
		authorization = AuthorizationEvidence{State: AuthorizationStateNotApplicable}
	}
	for _, requiredScope := range contract.Requirements.RequiredScopes {
		if !slices.Contains(authorization.GrantedScopes, requiredScope) {
			return CertificationContext{}, fmt.Errorf("provider certification account is missing required scope %s", requiredScope)
		}
	}
	accountReferenceHash, err := AccountReferenceHash(account)
	if err != nil {
		return CertificationContext{}, err
	}
	return CertificationContext{
		Subject:              s.subject(configuration, accountKind, capability.OutputProfile, operation, policyMode),
		AccountReferenceHash: accountReferenceHash,
		Contract:             contract, Authorization: authorization,
	}, nil
}

func (s *Service) ApprovalReviewByID(ctx context.Context, id string) (*ApprovalReview, error) {
	if s == nil || s.ledger == nil {
		return nil, errors.New("provider readiness ledger is unavailable")
	}
	return s.ledger.ApprovalReviewByID(ctx, id)
}

func (s *Service) CurrentRevision() string {
	return s.revision()
}

func (s *Service) DecideConnection(ctx context.Context, provider, instanceURL string, intent ExecutionIntent) Decision {
	configuration := s.resolveConnectionConfiguration(provider, instanceURL)
	mandatoryCertification := RequiresMandatoryCertification(provider)
	contract, _ := ConnectionContract(provider, (s != nil && s.enforceCertification) || mandatoryCertification)
	if mandatoryCertification && (s == nil || !s.managedProduction) {
		allowNonProductionCertification(&contract)
	}
	return s.Decide(ctx, DecisionRequest{
		Implemented:     s.isImplemented(provider),
		Subject:         s.subject(configuration, "", "", OperationConnect, "default"),
		Intent:          intent,
		CurrentRevision: s.revision(),
		Contract:        contract,
		Configuration:   configuration.Evidence,
		Authorization:   AuthorizationEvidence{State: AuthorizationStateNotApplicable},
		Policy:          PolicyEvidence{State: PolicyStateAllowed},
	})
}

func (s *Service) DecidePublication(ctx context.Context, input PublicationDecisionInput) Decision {
	return s.decidePublication(ctx, input, nil)
}

// DecideAccountPublication resolves the account's authorization and applies
// the same projection used by scheduling, workers, REST, MCP, and CLI views.
func (s *Service) DecideAccountPublication(
	ctx context.Context,
	account models.SocialAccount,
	capability capabilities.Capability,
	operation Operation,
	intent ExecutionIntent,
	policyMode string,
) Decision {
	accountReferenceHash, referenceErr := AccountReferenceHash(account)
	if s == nil || s.authorizations == nil {
		return s.decidePublication(ctx, PublicationDecisionInput{
			Provider: account.Platform, InstanceURL: accountConfigurationRef(account),
			AccountKind: AccountKind(account), Capability: capability,
			Operation: operation, Intent: intent, PolicyMode: policyMode,
			CurrentAccountReferenceHash: accountReferenceHash,
		}, errors.Join(errors.New("provider authorization source is unavailable"), referenceErr))
	}
	authorization, err := s.authorizationForAccount(ctx, account, s.decisionTime())
	err = errors.Join(err, referenceErr)
	if account.PublishingConnectionID != "" {
		// Use the backend binding and runtime controls independently of native OAuth.
		expected := s.zernioKeyFingerprint
		if account.InstanceManaged() {
			expected = s.zernioInstanceFingerprint
		}
		if authorization.serverKeyFingerprint != "" && authorization.serverKeyFingerprint != expected {
			authorization = AuthorizationEvidence{State: AuthorizationStateReconnectRequired}
		}
		feed, supported := capabilities.ZernioCapability(account.Platform, capability.Profile, capability.OutputProfile)
		if err != nil || intent != ExecutionIntentProduction ||
			account.PublishingBackend != models.PublishingBackendZernio || !supported || account.Platform != capability.Provider {
			return UnavailableDecision(operation)
		}
		fingerprint, _ := digestJSON([]string{account.PublishingBackend, "v2", account.PublishingConnectionID})
		config := RuntimeConfiguration{Provider: account.Platform, ProviderEnvironment: s.providerEnv, AppFingerprint: fingerprint}
		mode := account.Platform + ".zernio"
		contract, err := PublicationContract(feed, operation, s.enforceCertification, account.PublishingBackend, mode)
		if err != nil {
			return UnavailableDecision(operation)
		}
		return s.Decide(ctx, DecisionRequest{
			Implemented: true, Subject: s.subject(config, account.PublishingBackend, feed.OutputProfile, operation, mode),
			CurrentAccountReferenceHash: accountReferenceHash, Intent: intent, CurrentRevision: s.revision(), Contract: contract,
			Configuration: ConfigurationEvidence{State: ConfigurationStateConfigured, Source: ConfigurationSourceDatabase, AppFingerprint: fingerprint},
			Authorization: authorization, Policy: PolicyEvidence{State: PolicyStateAllowed},
		})
	}
	return s.decidePublication(ctx, PublicationDecisionInput{
		Provider: account.Platform, InstanceURL: accountConfigurationRef(account),
		AccountKind: AccountKind(account), Capability: capability,
		Operation: operation, Intent: intent, PolicyMode: policyMode,
		CurrentAccountReferenceHash: accountReferenceHash, Authorization: authorization,
	}, err)
}

// DecideAccountOperation evaluates discovery, observation, and analytics
// independently from connection and publishing.
func (s *Service) DecideAccountOperation(ctx context.Context, account models.SocialAccount, operation Operation, intent ExecutionIntent) Decision {
	if account.PublishingConnectionID != "" {
		return UnavailableDecision(operation)
	}
	configuration := s.accountConfiguration(ctx, account.Platform, accountConfigurationRef(account))
	accountKind := AccountKind(account)
	policyMode := account.Platform + "." + string(operation)
	contract, _ := s.certificationContract(account.Platform, capabilities.Capability{}, operation, accountKind, policyMode)
	accountReferenceHash, referenceErr := AccountReferenceHash(account)
	request := DecisionRequest{
		Implemented:                 s.isAccountOperationImplemented(account, operation),
		Subject:                     s.subject(configuration, accountKind, "", operation, policyMode),
		CurrentAccountReferenceHash: accountReferenceHash,
		Intent:                      intent,
		CurrentRevision:             s.revision(),
		Contract:                    contract,
		Configuration:               configuration.Evidence,
		Authorization:               AuthorizationEvidence{State: AuthorizationStateNotApplicable},
		Policy:                      PolicyEvidence{State: PolicyStateAllowed},
	}
	if referenceErr != nil {
		return unavailableDecision(request, s.currentTime())
	}
	if contract.Requirements.RequireAuthorization {
		if s == nil || s.authorizations == nil {
			return unavailableDecision(request, s.currentTime())
		}
		authorization, err := s.authorizationForAccount(ctx, account, s.decisionTime())
		if err != nil {
			return unavailableDecision(request, s.currentTime())
		}
		request.Authorization = authorization
	}
	return s.Decide(ctx, request)
}

func accountConfigurationRef(account models.SocialAccount) string {
	if account.Platform == capabilities.ProviderInstagram &&
		platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState) == capabilities.ProviderInstagram+":"+platform.ConnectionModeInstagramLogin {
		return platform.ConnectionModeInstagramLogin
	}
	if account.Platform == capabilities.ProviderDiscord &&
		platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState) == capabilities.ProviderDiscord+":"+platform.ConnectionModeBot {
		return platform.ConnectionModeBot
	}
	return account.InstanceURL
}

func (s *Service) decidePublication(ctx context.Context, input PublicationDecisionInput, authorizationErr error) Decision {
	configuration := s.accountConfiguration(ctx, input.Provider, input.InstanceURL)
	outputProfile := strings.TrimSpace(input.Capability.OutputProfile)
	if outputProfile == "" {
		outputProfile = strings.TrimSpace(input.Capability.Profile)
	}
	accountKind := strings.TrimSpace(input.AccountKind)
	if accountKind == "" {
		accountKind = "standard"
	}
	policyMode := normalizedPolicyToken(input.PolicyMode, input.Provider+".unspecified")
	contract, _ := s.certificationContract(input.Provider, input.Capability, input.Operation, accountKind, policyMode)
	request := DecisionRequest{
		Implemented:                 s.isPublicationImplemented(input.Provider, outputProfile),
		Subject:                     s.subject(configuration, accountKind, outputProfile, input.Operation, policyMode),
		CurrentAccountReferenceHash: input.CurrentAccountReferenceHash,
		Intent:                      input.Intent,
		CurrentRevision:             s.revision(),
		Contract:                    contract,
		Configuration:               configuration.Evidence,
		Authorization:               input.Authorization,
		Policy:                      PolicyEvidence{State: PolicyStateAllowed},
	}
	if authorizationErr != nil {
		return unavailableDecision(request, s.currentTime())
	}
	return s.Decide(ctx, request)
}

func (s *Service) ProviderEnvironment() ProviderEnvironment {
	if s == nil {
		return ProviderEnvironmentUnknown
	}
	return s.providerEnv
}

func (s *Service) Configuration(provider, instanceURL string) RuntimeConfiguration {
	return s.resolveConfiguration(provider, instanceURL)
}

// A worker can see the account before it has seen the registration. Use the
// current app identity for the same certification checks as configured apps.
func (s *Service) accountConfiguration(ctx context.Context, provider, server string) RuntimeConfiguration {
	configured := s.resolveConfiguration(provider, server)
	if s == nil || s.instanceApps == nil || !instanceKeyedProvider(provider) || server == "" {
		return configured
	}
	var db bun.IDB
	if repo, ok := s.ledger.(*Repository); ok {
		db = repo.db
	}
	app, err := s.instanceApps.InstanceApp(ctx, db, CanonicalInstanceURL(provider, server))
	if err == nil && configured.Evidence.State == ConfigurationStateConfigured && configured.Evidence.Source != ConfigurationSourceDynamic {
		return configured
	}
	if err == nil && app.InstanceURL != "" {
		app.Provider = provider
		resolved, err := runtimeConfiguration(RuntimeApp{Config: app, Source: ConfigurationSourceDynamic, ProviderEnvironment: s.providerEnv})
		if err == nil {
			return resolved
		}
	}
	return (*ConfigurationCatalog)(nil).Resolve(provider, server, s.providerEnv)
}

func (s *Service) resolveConfiguration(provider, instanceURL string) RuntimeConfiguration {
	providerEnv := ProviderEnvironmentDevelopment
	if s != nil {
		providerEnv = s.providerEnv
	}
	if s == nil || s.configurations == nil {
		return (*ConfigurationCatalog)(nil).Resolve(provider, instanceURL, providerEnv)
	}
	return s.configurations.Resolve(provider, instanceURL, providerEnv)
}

// resolveConnectionConfiguration is the single configuration rule behind every
// connect gate and the provider-readiness projection. For a provider with
// dynamic registration, connecting any instance is governed by the
// provider-wide dynamic decision unless an operator or administrator
// configured an app for that exact instance. An instance this process has not
// registered yet (typed differently, or registered by another replica) is
// therefore never reported as missing configuration (#514, #575).
func (s *Service) resolveConnectionConfiguration(provider, instanceURL string) RuntimeConfiguration {
	configuration := s.resolveConfiguration(provider, instanceURL)
	provider = strings.ToLower(strings.TrimSpace(provider))
	if s == nil {
		return configuration
	}
	if _, ok := s.dynamicRegistration[provider]; !ok {
		return configuration
	}
	if configuration.Evidence.State != ConfigurationStateMissing &&
		configuration.Evidence.Source != ConfigurationSourceDynamic {
		return configuration
	}
	fingerprint, _ := digestJSON(struct {
		Provider string `json:"provider"`
		Mode     string `json:"mode"`
	}{Provider: provider, Mode: "dynamic_registration"})
	return RuntimeConfiguration{
		Provider:            provider,
		AppFingerprint:      fingerprint,
		ProviderEnvironment: s.providerEnv,
		Evidence: ConfigurationEvidence{
			State: ConfigurationStateDynamic, Source: ConfigurationSourceDynamic,
			AppFingerprint: fingerprint,
		},
	}
}

func (s *Service) certificationContract(
	provider string,
	capability capabilities.Capability,
	operation Operation,
	accountKind string,
	policyMode string,
) (CertificationContract, error) {
	mandatoryCertification := RequiresMandatoryCertification(provider)
	// Production publishing keeps the explicit evidence gate. Account-read
	// operations only require recorded proof when their provider policy marks
	// them mandatory, so normal Discord bot analytics is not certification-gated.
	enforceCertification := (operation.IsPublish() && s != nil && s.enforceCertification) || mandatoryCertification
	var contract CertificationContract
	var err error
	if operation.IsPublish() {
		contract, err = PublicationContract(capability, operation, enforceCertification, accountKind, policyMode)
	} else {
		contract, err = OperationContract(provider, operation, enforceCertification, accountKind)
	}
	if err != nil {
		return CertificationContract{}, err
	}
	if mandatoryCertification && (s == nil || !s.managedProduction) {
		allowNonProductionCertification(&contract)
	}
	return contract, nil
}

func allowNonProductionCertification(contract *CertificationContract) {
	if contract == nil {
		return
	}
	contract.Requirements.RequireProductionDeployment = false
	contract.Requirements.RequireProductionProviderApp = false
}

func (s *Service) isImplemented(provider string) bool {
	if s == nil {
		return false
	}
	_, ok := s.implemented[strings.ToLower(strings.TrimSpace(provider))]
	return ok
}

func (s *Service) isAccountOperationImplemented(account models.SocialAccount, operation Operation) bool {
	return s.isImplemented(account.Platform) && AccountOperationApplies(account, operation)
}

func (s *Service) isPublicationImplemented(provider, outputProfile string) bool {
	if !s.isImplemented(provider) || strings.TrimSpace(outputProfile) == "" {
		return false
	}
	capability, ok := capabilities.FindOutput(provider, outputProfile)
	return ok && capability.Provider == provider
}

func (s *Service) subject(
	configuration RuntimeConfiguration,
	accountKind, outputProfile string,
	operation Operation,
	policyMode string,
) Subject {
	deployment := DeploymentEnvironmentLocal
	if s != nil {
		deployment = s.deployment
	}
	return Subject{
		Provider:              configuration.Provider,
		AppFingerprint:        configuration.AppFingerprint,
		DeploymentEnvironment: deployment,
		ProviderEnvironment:   configuration.ProviderEnvironment,
		InstanceFingerprint:   configuration.InstanceFingerprint,
		AccountKind:           accountKind,
		OutputProfile:         outputProfile,
		Operation:             operation,
		PolicyMode:            policyMode,
	}
}

func (s *Service) revision() string {
	if s == nil {
		return "unknown"
	}
	return s.currentRevision
}

// Decide resolves approval, local/live certification, and runtime controls from
// one repository before calling the pure projection. Repository failures become
// an explicit blocked decision; callers never need to choose between an error
// path and a safe result.
func (s *Service) Decide(ctx context.Context, request DecisionRequest) Decision {
	now := s.decisionTime()
	if s == nil || s.ledger == nil {
		return unavailableDecision(request, now)
	}
	if _, disabled := s.disabledProviders[request.Subject.Provider]; disabled {
		return Evaluate(evaluationInput(request, now, ApprovalEvidence{
			State: ApprovalStateUnknown,
		}, RuntimeControl{
			State:      RuntimeControlStateDisabled,
			ReasonCode: "environment_disabled",
		}, nil, nil))
	}
	approval, err := s.approvalFor(ctx, request.Subject)
	if err != nil && !errors.Is(err, ErrLedgerFactNotFound) {
		return unavailableDecision(request, now)
	}
	approvalEvidence := ApprovalEvidence{State: ApprovalStateUnknown}
	if approval != nil {
		approvalEvidence = approval.Evidence
	}

	control, err := s.controlFor(ctx, request.Subject, now)
	if err != nil {
		if !errors.Is(err, ErrLedgerFactNotFound) {
			return unavailableDecision(request, now)
		}
		control = RuntimeControl{State: s.defaultControl}
	}

	var local *CertificationEvidence
	if request.Contract.Requirements.RequireLocalEvidence {
		local, err = s.certificationFor(ctx, request.Subject, EvidenceKindLocal, "")
		if err != nil && !errors.Is(err, ErrLedgerFactNotFound) {
			return unavailableDecision(request, now)
		}
	}
	var live *CertificationEvidence
	if request.Contract.Requirements.RequireLiveEvidence {
		live, err = s.certificationFor(
			ctx, request.Subject, EvidenceKindLive, request.CurrentAccountReferenceHash,
		)
		if err != nil && !errors.Is(err, ErrLedgerFactNotFound) {
			return unavailableDecision(request, now)
		}
	}

	return Evaluate(evaluationInput(request, now, approvalEvidence, control, local, live))
}

func (s *Service) Require(ctx context.Context, request DecisionRequest) (Decision, error) {
	decision := s.Decide(ctx, request)
	if decision.Executable {
		return decision, nil
	}
	return decision, &NotReadyError{Decision: decision}
}

func (s *Service) AppendApprovalReview(ctx context.Context, review ApprovalReview) error {
	if s == nil || s.ledger == nil {
		return errors.New("provider readiness ledger is unavailable")
	}
	return s.ledger.AppendApprovalReview(ctx, review)
}

func (s *Service) AppendCertification(ctx context.Context, approvalReviewID string, account models.SocialAccount, evidence CertificationEvidence) error {
	if s == nil || s.ledger == nil {
		return errors.New("provider readiness ledger is unavailable")
	}
	// Recheck the account's app before appending evidence. A registration
	// can change on another replica after the subject was resolved.
	config := s.accountConfiguration(ctx, account.Platform, accountConfigurationRef(account))
	if err := s.validateCertificationContract(config, evidence); err != nil {
		return err
	}
	return s.ledger.AppendCertification(ctx, approvalReviewID, evidence)
}

//nolint:gocyclo // Validation keeps read and publish evidence bound to their independently derived contracts.
func (s *Service) validateCertificationContract(config RuntimeConfiguration, evidence CertificationEvidence) error {
	if evidence.Subject.DeploymentEnvironment != s.deployment ||
		!config.matches(evidence.Subject) {
		return errors.New("provider certification subject is not configured in this runtime")
	}
	if !evidence.Subject.Operation.IsPublish() && !evidence.Subject.Operation.IsAccountRead() {
		return errors.New("provider certification operation is not supported")
	}
	var capability capabilities.Capability
	if evidence.Subject.Operation.IsPublish() {
		var ok bool
		capability, ok = capabilities.FindOutput(evidence.Subject.Provider, evidence.Subject.OutputProfile)
		if !ok {
			return errors.New("provider certification output profile is not implemented")
		}
	} else if evidence.Subject.OutputProfile != "" || !s.isImplemented(evidence.Subject.Provider) {
		return errors.New("provider certification account read operation is not implemented")
	}
	contract, err := s.certificationContract(
		evidence.Subject.Provider, capability, evidence.Subject.Operation,
		evidence.Subject.AccountKind, evidence.Subject.PolicyMode,
	)
	if err != nil {
		return errors.New("provider certification contract is invalid")
	}
	digest, err := contract.Digest()
	if err != nil || digest != evidence.ContractDigest ||
		!sameStringSet(contract.Requirements.RequiredScopes, evidence.RequiredScopes) {
		return errors.New("provider certification contract does not match the current runtime")
	}
	requiredChecks := contract.Requirements.RequiredLocalChecks
	if evidence.Kind == EvidenceKindLive {
		requiredChecks = contract.Requirements.RequiredLiveChecks
	}
	if !certificationChecksMatchContract(evidence.Checks, requiredChecks, evidence.TestedAt, s.currentTime()) {
		return errors.New("provider certification checks do not match the current contract")
	}
	return nil
}

func certificationChecksMatchContract(
	checks []CheckResult,
	required []CheckRequirement,
	testedAt, now time.Time,
) bool {
	if len(checks) != len(required) || !validEvidenceChecks(checks, required, testedAt, now) {
		return false
	}
	requirements := make(map[CheckKind]CheckRequirement, len(required))
	for _, requirement := range required {
		requirements[requirement.Kind] = requirement
	}
	for _, check := range checks {
		requirement, ok := requirements[check.Kind]
		if !ok || (check.Outcome == CheckOutcomeNotApplicable && !requirement.AllowNotApplicable) {
			return false
		}
	}
	return true
}

func (s *Service) AppendRuntimeControl(ctx context.Context, event RuntimeControlEvent) error {
	if s == nil || s.ledger == nil {
		return errors.New("provider readiness ledger is unavailable")
	}
	return s.ledger.AppendRuntimeControl(ctx, event)
}

type NotReadyError struct {
	Decision Decision
}

func (e *NotReadyError) Error() string {
	if e == nil {
		return "provider operation is not ready"
	}
	return fmt.Sprintf("provider operation is not ready: %s", e.Decision.State)
}

func evaluationInput(
	request DecisionRequest,
	now time.Time,
	approval ApprovalEvidence,
	control RuntimeControl,
	local, live *CertificationEvidence,
) EvaluationInput {
	return EvaluationInput{
		Now:                         now,
		Implemented:                 request.Implemented,
		Subject:                     request.Subject,
		CurrentAccountReferenceHash: request.CurrentAccountReferenceHash,
		Intent:                      request.Intent,
		CurrentRevision:             request.CurrentRevision,
		Contract:                    request.Contract,
		Configuration:               request.Configuration,
		Approval:                    approval,
		Authorization:               request.Authorization,
		Policy:                      request.Policy,
		Control:                     control,
		LocalEvidence:               local,
		LiveEvidence:                live,
	}
}

func unavailableDecision(request DecisionRequest, now time.Time) Decision {
	contractDigest, _ := request.Contract.Digest()
	return Decision{
		State:          EffectiveStateDegraded,
		ContractDigest: contractDigest,
		Facts: Facts{
			Configuration:     effectiveConfigurationState(request.Configuration),
			LocalTest:         EvidenceStateMissing,
			LiveCertification: EvidenceStateMissing,
			Approval:          ApprovalStateUnknown,
			Authorization:     effectiveAuthorizationState(request.Authorization, now),
			Control:           RuntimeControlStateUnknown,
			Policy:            effectivePolicyState(request.Policy),
		},
		Blockers: []Blocker{{Code: BlockerReadinessUnavailable}},
	}
}

// UnavailableDecision is the only safe projection when a production entry
// point has not been wired to the readiness service. It keeps constructors and
// tests from turning dependency injection into an authorization bypass.
func UnavailableDecision(Operation) Decision {
	decision := Decision{
		State: EffectiveStateDegraded,
		Facts: Facts{
			Configuration: ConfigurationStateUnknown, LocalTest: EvidenceStateMissing,
			LiveCertification: EvidenceStateMissing, Approval: ApprovalStateUnknown,
			Authorization: AuthorizationStateUnknown, Control: RuntimeControlStateUnknown,
			Policy: PolicyStateUnknown,
		},
		Blockers: []Blocker{{Code: BlockerReadinessUnavailable}},
	}
	decision.Connectable = false
	decision.Publishable = false
	return decision
}

func (s *Service) currentTime() time.Time {
	if s == nil || s.now == nil {
		return time.Now().UTC()
	}
	return s.now().UTC()
}
