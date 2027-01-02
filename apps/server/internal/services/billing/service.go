package billing

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/openpost/backend/internal/telemetry"
	"github.com/openpost/backend/internal/textutil"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceprovisioning"
	"github.com/uptrace/bun"
)

const (
	ProviderPaddle = models.BillingProviderPaddle
	JobTypeWebhook = jobregistry.TypeBillingWebhook
	TrialDays      = PlanCatalogTrialDays
)

var (
	ErrPlanActive                = errors.New("this workspace already has a plan. Change it in Settings")
	ErrFirstWorkspaceExists      = errors.New("your first workspace already exists. Reload the page to open it")
	ErrOrganizationMemberExists  = errors.New("only the organization's owner can start this plan")
	ErrWelcomeConfirmationReplay = errors.New("your details changed since this checkout started. Start it again")
)

var ErrSubscriptionPending = errors.New("waiting for Paddle to link the checkout subscription")
var errConfiguration = errors.New("billing provider is not configured")
var errCanceledCheckoutReconciliation = errors.New("checkout was canceled during Paddle reconciliation")

func IsConfigurationError(err error) bool {
	return errors.Is(err, errConfiguration)
}

func configurationError(format string, args ...any) error {
	return fmt.Errorf("%w: %s", errConfiguration, fmt.Sprintf(format, args...))
}

type PaddleAPI interface {
	GetSubscription(context.Context, *paddle.GetSubscriptionRequest) (*paddle.Subscription, error)
	CancelSubscription(context.Context, *paddle.CancelSubscriptionRequest) (*paddle.Subscription, error)
	UpdateSubscription(context.Context, *paddle.UpdateSubscriptionRequest) (*paddle.Subscription, error)
	PreviewSubscriptionUpdate(context.Context, *paddle.PreviewSubscriptionUpdateRequest) (*paddle.SubscriptionPreview, error)
	GetTransaction(context.Context, *paddle.GetTransactionRequest) (*paddle.Transaction, error)
	GetCustomer(context.Context, *paddle.GetCustomerRequest) (*paddle.Customer, error)
	CreateCustomerPortalSession(context.Context, *paddle.CreateCustomerPortalSessionRequest) (*paddle.CustomerPortalSession, error)
}

type Service struct {
	db                      *bun.DB
	webhookSecret           string
	purchaseChoiceSecret    []byte
	verifier                *paddle.WebhookVerifier
	now                     func() time.Time
	paddle                  PaddleConfig
	api                     PaddleAPI
	apiInitErr              error
	discordNotifier         *billingDiscordNotifier
	discordInitErr          error
	beforeSubscriptionApply func()
	telemetry               telemetry.Recorder
}

type PaddleConfig struct {
	APIKey               string
	APIBaseURL           string
	Environment          string
	ClientToken          string
	AppURL               string
	ReturnURL            string
	DiscordWebhookURL    string
	Plans                map[string]PlanConfig
	PurchaseChoiceSecret string
	// Refused hears that Paddle no longer accepts this server's API key, or
	// that a billing job met a setting only the operator can correct.
	Refused func()
}

type PaddlePriceIDs struct {
	Monthly string
	Annual  string
}

type PlanConfig struct {
	Name            string
	PaddlePriceIDs  PaddlePriceIDs
	MonthlyPriceUSD int
	AnnualPriceUSD  int
	Limits          map[entitlements.LimitKey]int64
}

func DefaultPlanCatalog(founder, team, agency PaddlePriceIDs) map[string]PlanConfig {
	priceIDs := map[string]PaddlePriceIDs{
		"founder": founder,
		"team":    team,
		"agency":  agency,
	}
	catalog := make(map[string]PlanConfig, len(canonicalPlanCatalog))
	for _, planID := range canonicalPlanOrder {
		plan := canonicalPlanCatalog[planID]
		plan.PaddlePriceIDs = priceIDs[planID]
		plan.Limits = maps.Clone(plan.Limits)
		catalog[planID] = plan
	}
	return catalog
}

func NewService(db *bun.DB, webhookSecret string, paddleConfig ...PaddleConfig) *Service {
	cfg := PaddleConfig{}
	if len(paddleConfig) > 0 {
		cfg = paddleConfig[0]
	}
	service := &Service{
		db:                   db,
		webhookSecret:        strings.TrimSpace(webhookSecret),
		purchaseChoiceSecret: []byte(strings.TrimSpace(cfg.PurchaseChoiceSecret)),
		now:                  func() time.Time { return time.Now().UTC() },
		paddle:               cfg,
	}
	if service.webhookSecret != "" {
		service.verifier = paddle.NewWebhookVerifier(service.webhookSecret, paddle.VerifierWithTimestampTolerance(5*time.Minute))
	}
	if strings.TrimSpace(cfg.APIKey) != "" {
		service.api, service.apiInitErr = newPaddleAPI(cfg)
	}
	service.discordNotifier, service.discordInitErr = newBillingDiscordNotifier(cfg.DiscordWebhookURL)
	return service
}

func newPaddleAPI(cfg PaddleConfig) (*paddle.SDK, error) {
	environment := strings.ToLower(strings.TrimSpace(cfg.Environment))
	opts := []paddle.Option{paddle.WithClient(newWatchedPaddle(cfg.Refused))}
	if baseURL := strings.TrimRight(strings.TrimSpace(cfg.APIBaseURL), "/"); baseURL != "" {
		opts = append(opts, paddle.WithBaseURL(baseURL))
	}
	switch environment {
	case "production":
		return paddle.New(strings.TrimSpace(cfg.APIKey), opts...)
	case "sandbox":
		return paddle.NewSandbox(strings.TrimSpace(cfg.APIKey), opts...)
	default:
		return nil, configurationError("OPENPOST_PADDLE_ENVIRONMENT must be explicitly set to sandbox or production")
	}
}

func (s *Service) SetNowForTest(now func() time.Time) {
	if now != nil {
		s.now = now
	}
}

func (s *Service) SetPaddleClientForTest(client PaddleAPI) {
	s.api = client
	s.apiInitErr = nil
}

type CreateCheckoutInput struct {
	OrganizationID  string
	WorkspaceID     string
	UserID          string
	CustomerEmail   string
	PlanID          string
	BillingPeriod   string
	ReturnPath      string
	ConfirmationKey string
}

type CheckoutResult struct {
	URL             string
	ID              string
	ProviderPriceID string
	PriceIDs        map[string]string
	PlanID          string
	BillingPeriod   string
	TrialEndsAt     time.Time
	ReturnURL       string
	ClientToken     string
	Environment     string
	CustomerEmail   string
	WorkspaceID     string
	// Created is false when an open attempt for the same choice was picked up again.
	Created bool
}

type BrowserCheckoutConfig struct {
	ClientToken string
	Environment string
}

func (s *Service) BrowserCheckoutConfig() (BrowserCheckoutConfig, error) {
	environment := strings.ToLower(strings.TrimSpace(s.paddle.Environment))
	if environment != "sandbox" && environment != "production" {
		return BrowserCheckoutConfig{}, configurationError("OPENPOST_PADDLE_ENVIRONMENT must be explicitly set to sandbox or production")
	}
	clientToken := strings.TrimSpace(s.paddle.ClientToken)
	if clientToken == "" {
		return BrowserCheckoutConfig{}, configurationError("OPENPOST_PADDLE_CLIENT_TOKEN is required")
	}
	return BrowserCheckoutConfig{ClientToken: clientToken, Environment: environment}, nil
}

type ConfirmFirstWorkspaceInput struct {
	UserID, CustomerEmail, WorkspaceName, ReturnPath, ConfirmationKey string
	Choice                                                            PurchaseChoice
}

type FirstWorkspaceConfirmation struct {
	Checkout       CheckoutResult
	Workspace      models.Workspace
	OrganizationID string
	Created        bool
}

func (s *Service) ConfirmFirstWorkspace(ctx context.Context, input ConfirmFirstWorkspaceInput) (FirstWorkspaceConfirmation, error) {
	var confirmation FirstWorkspaceConfirmation
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var txErr error
		confirmation, txErr = s.confirmFirstWorkspaceTx(txCtx, tx, input)
		return txErr
	})
	return confirmation, err
}

func (s *Service) confirmFirstWorkspaceTx(ctx context.Context, tx bun.Tx, input ConfirmFirstWorkspaceInput) (FirstWorkspaceConfirmation, error) {
	// Different confirmation keys still compete for one user's first Workspace.
	if _, err := tx.ExecContext(
		ctx,
		"SELECT pg_advisory_xact_lock(hashtextextended('openpost:first-workspace:' || ?, 0))",
		input.UserID,
	); err != nil {
		return FirstWorkspaceConfirmation{}, fmt.Errorf("locking first Workspace confirmation: %w", err)
	}
	var existing models.BillingCheckoutAttempt
	err := tx.NewSelect().Model(&existing).Where("user_id = ?", input.UserID).Where("confirmation_key = ?", input.ConfirmationKey).Scan(ctx)
	if err == nil {
		return s.resumeFirstWorkspace(ctx, tx, input, existing)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return FirstWorkspaceConfirmation{}, err
	}
	if err := ensureFirstWorkspaceEligibility(ctx, tx, input.UserID); err != nil {
		return FirstWorkspaceConfirmation{}, err
	}
	return s.createFirstWorkspace(ctx, tx, input)
}

func (s *Service) resumeFirstWorkspace(ctx context.Context, tx bun.Tx, input ConfirmFirstWorkspaceInput, existing models.BillingCheckoutAttempt) (FirstWorkspaceConfirmation, error) {
	var workspace models.Workspace
	if err := tx.NewSelect().Model(&workspace).Where("id = ?", existing.WorkspaceID).Scan(ctx); err != nil {
		return FirstWorkspaceConfirmation{}, err
	}
	if workspace.Name != input.WorkspaceName || existing.PlanID != input.Choice.PlanID || existing.BillingPeriod != input.Choice.BillingPeriod || existing.ReturnPath != strings.TrimSpace(input.ReturnPath) {
		return FirstWorkspaceConfirmation{}, ErrWelcomeConfirmationReplay
	}
	checkout, _, err := s.ResumeCheckout(ctx, tx, existing.CheckoutAttemptID, input.UserID, input.CustomerEmail)
	return FirstWorkspaceConfirmation{Checkout: checkout, Workspace: workspace, OrganizationID: existing.OrganizationID}, err
}

func ensureFirstWorkspaceEligibility(ctx context.Context, tx bun.Tx, userID string) error {
	for _, membership := range []struct {
		table string
		err   error
	}{{"workspace_members", ErrFirstWorkspaceExists}, {"organization_members", ErrOrganizationMemberExists}} {
		var count int
		if err := tx.NewSelect().ColumnExpr("COUNT(*)").TableExpr(membership.table).Where("user_id = ?", userID).Scan(ctx, &count); err != nil {
			return err
		}
		if count != 0 {
			return membership.err
		}
	}
	return nil
}

func (s *Service) createFirstWorkspace(ctx context.Context, tx bun.Tx, input ConfirmFirstWorkspaceInput) (FirstWorkspaceConfirmation, error) {
	now := s.now().UTC()
	organizationID := uuid.NewString()
	workspace := models.Workspace{ID: uuid.NewString(), OrganizationID: organizationID, Name: input.WorkspaceName, WeekStart: 1, CreatedAt: now}
	if err := workspaceprovisioning.Create(ctx, tx, workspaceprovisioning.Boundary{
		Organization:       &models.Organization{ID: organizationID, Name: input.WorkspaceName, CreatedByID: input.UserID, CreatedAt: now, UpdatedAt: now},
		OrganizationMember: &models.OrganizationMember{OrganizationID: organizationID, UserID: input.UserID, Role: models.OrganizationRoleOwner, CreatedAt: now},
		Workspace:          &workspace,
		WorkspaceMember:    &models.WorkspaceMember{WorkspaceID: workspace.ID, UserID: input.UserID, Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive, CreatedAt: now, UpdatedAt: now},
	}); err != nil {
		return FirstWorkspaceConfirmation{}, err
	}
	checkout, err := s.CreateCheckoutWithDB(ctx, tx, CreateCheckoutInput{
		OrganizationID: organizationID, WorkspaceID: workspace.ID, UserID: input.UserID,
		CustomerEmail: input.CustomerEmail, PlanID: input.Choice.PlanID, BillingPeriod: input.Choice.BillingPeriod,
		ReturnPath: input.ReturnPath, ConfirmationKey: input.ConfirmationKey,
	})
	return FirstWorkspaceConfirmation{Checkout: checkout, Workspace: workspace, OrganizationID: organizationID, Created: err == nil}, err
}

func (s *Service) CreateCheckout(ctx context.Context, input CreateCheckoutInput) (CheckoutResult, error) {
	return s.CreateCheckoutWithDB(ctx, s.db, input)
}

func (s *Service) CreateCheckoutWithDB(ctx context.Context, db bun.IDB, input CreateCheckoutInput) (CheckoutResult, error) {
	period := normalizeBillingPeriod(input.BillingPeriod)
	returnPath, err := normalizeCheckoutReturnPath(input.ReturnPath)
	if err != nil {
		return CheckoutResult{}, err
	}
	providerPriceID, err := s.planFor(input.PlanID, period)
	if err != nil {
		return CheckoutResult{}, err
	}
	browserConfig, err := s.BrowserCheckoutConfig()
	if err != nil {
		return CheckoutResult{}, err
	}
	organizationID := strings.TrimSpace(input.OrganizationID)
	if organizationID == "" {
		organizationID = strings.TrimSpace(input.WorkspaceID)
	}
	if organizationID == "" {
		return CheckoutResult{}, fmt.Errorf("organization id is required")
	}
	email := strings.TrimSpace(input.CustomerEmail)
	if email == "" {
		return CheckoutResult{}, fmt.Errorf("add an email address before you pay")
	}

	now := s.now().UTC()
	attemptID := "chkat_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	created := true
	if db != nil {
		if err := ensureNoPaidPlan(ctx, db, organizationID); err != nil {
			return CheckoutResult{}, err
		}
		attempt := &models.BillingCheckoutAttempt{
			CheckoutAttemptID: attemptID,
			OrganizationID:    organizationID,
			WorkspaceID:       strings.TrimSpace(input.WorkspaceID),
			UserID:            strings.TrimSpace(input.UserID),
			Provider:          ProviderPaddle,
			ProviderPriceID:   providerPriceID,
			PlanID:            strings.ToLower(strings.TrimSpace(input.PlanID)),
			BillingPeriod:     period,
			ConfirmationKey:   strings.TrimSpace(input.ConfirmationKey),
			ReturnPath:        returnPath,
			Status:            "created",
			CreatedAt:         now,
			UpdatedAt:         now,
		}
		open, err := reopenCheckoutAttempt(ctx, db, attempt)
		if err != nil {
			return CheckoutResult{}, err
		}
		if open != "" {
			attemptID, created = open, false
		} else if _, err := db.NewInsert().Model(attempt).Exec(ctx); err != nil {
			return CheckoutResult{}, fmt.Errorf("recording checkout attempt: %w", err)
		}
	}

	return CheckoutResult{
		URL:             s.checkoutURL(input.PlanID, period),
		ID:              attemptID,
		ProviderPriceID: providerPriceID,
		PriceIDs:        s.priceIDsForPeriod(period),
		PlanID:          strings.ToLower(strings.TrimSpace(input.PlanID)),
		BillingPeriod:   period,
		TrialEndsAt:     now.AddDate(0, 0, TrialDays),
		ReturnURL:       s.returnURL(attemptID),
		ClientToken:     browserConfig.ClientToken,
		Environment:     browserConfig.Environment,
		CustomerEmail:   email,
		WorkspaceID:     strings.TrimSpace(input.WorkspaceID),
		Created:         created,
	}, nil
}

// ensureNoPaidPlan stops a second subscription for an Organization that
// already pays for one. Its plan changes in Settings instead.
func ensureNoPaidPlan(ctx context.Context, db bun.IDB, organizationID string) error {
	paying, err := db.NewSelect().Model((*models.BillingSubscription)(nil)).
		Where("organization_id = ? AND provider = ?", organizationID, ProviderPaddle).
		Where("LOWER(status) IN (?)", bun.List([]string{"active", "trialing", "past_due"})).
		Exists(ctx)
	if err != nil {
		return fmt.Errorf("checking the current plan: %w", err)
	}
	if paying {
		return ErrPlanActive
	}
	return nil
}

// LastCheckoutChoice is the plan and period this person last picked without
// paying. Coming back to the checkout continues with it.
func (s *Service) LastCheckoutChoice(ctx context.Context, userID, organizationID string) (planID, period string, err error) {
	var attempt models.BillingCheckoutAttempt
	err = s.db.NewSelect().Model(&attempt).
		Column("plan_id", "billing_period").
		Where("user_id = ? AND organization_id = ? AND provider = ?", userID, organizationID, ProviderPaddle).
		Where("COALESCE(provider_subscription_id, '') = ''").
		OrderExpr("updated_at DESC").Limit(1).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", nil
	}
	if err != nil {
		return "", "", fmt.Errorf("loading the last checkout choice: %w", err)
	}
	return attempt.PlanID, attempt.BillingPeriod, nil
}

// reopenCheckoutAttempt picks up the person's unpaid attempt for the same
// choice, so going back and forth between plans does not record a new attempt
// each time. First-Workspace confirmations keep their own attempt.
func reopenCheckoutAttempt(ctx context.Context, db bun.IDB, wanted *models.BillingCheckoutAttempt) (string, error) {
	if wanted.ConfirmationKey != "" || wanted.UserID == "" {
		return "", nil
	}
	var attempt models.BillingCheckoutAttempt
	err := db.NewSelect().Model(&attempt).
		Where("user_id = ? AND organization_id = ? AND workspace_id = ?", wanted.UserID, wanted.OrganizationID, wanted.WorkspaceID).
		Where("provider = ? AND provider_price_id = ? AND plan_id = ? AND billing_period = ?", wanted.Provider, wanted.ProviderPriceID, wanted.PlanID, wanted.BillingPeriod).
		Where("status = ? AND COALESCE(provider_subscription_id, '') = ''", wanted.Status).
		OrderExpr("updated_at DESC").Limit(1).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("loading the open checkout attempt: %w", err)
	}
	if _, err := db.NewUpdate().Model((*models.BillingCheckoutAttempt)(nil)).
		Set("updated_at = ?", wanted.UpdatedAt).
		Set("return_path = ?", wanted.ReturnPath).
		Where("checkout_attempt_id = ?", attempt.CheckoutAttemptID).
		Exec(ctx); err != nil {
		return "", fmt.Errorf("reopening the checkout attempt: %w", err)
	}
	return attempt.CheckoutAttemptID, nil
}

func (s *Service) ResumeCheckout(ctx context.Context, db bun.IDB, attemptID, userID, customerEmail string) (CheckoutResult, models.BillingCheckoutAttempt, error) {
	var attempt models.BillingCheckoutAttempt
	if db == nil || strings.TrimSpace(attemptID) == "" || strings.TrimSpace(userID) == "" {
		return CheckoutResult{}, attempt, sql.ErrNoRows
	}
	if err := db.NewSelect().Model(&attempt).
		Where("checkout_attempt_id = ?", strings.TrimSpace(attemptID)).
		Where("user_id = ?", strings.TrimSpace(userID)).
		Where("provider = ?", ProviderPaddle).
		Scan(ctx); err != nil {
		return CheckoutResult{}, attempt, err
	}
	if attempt.Status != "created" || attempt.ProviderSubscriptionID != "" {
		return CheckoutResult{}, attempt, fmt.Errorf("this checkout has expired. Start it again")
	}
	providerPriceID, err := s.planFor(attempt.PlanID, attempt.BillingPeriod)
	if err != nil || providerPriceID != attempt.ProviderPriceID {
		return CheckoutResult{}, attempt, ErrPurchaseChoiceMismatch
	}
	browserConfig, err := s.BrowserCheckoutConfig()
	if err != nil {
		return CheckoutResult{}, attempt, err
	}
	return CheckoutResult{
		URL:             s.checkoutURL(attempt.PlanID, attempt.BillingPeriod),
		ID:              attempt.CheckoutAttemptID,
		ProviderPriceID: attempt.ProviderPriceID,
		PriceIDs:        s.priceIDsForPeriod(attempt.BillingPeriod),
		PlanID:          attempt.PlanID,
		BillingPeriod:   attempt.BillingPeriod,
		TrialEndsAt:     s.now().UTC().AddDate(0, 0, TrialDays),
		ReturnURL:       s.returnURL(attempt.CheckoutAttemptID),
		ClientToken:     browserConfig.ClientToken,
		Environment:     browserConfig.Environment,
		CustomerEmail:   strings.TrimSpace(customerEmail),
		WorkspaceID:     attempt.WorkspaceID,
	}, attempt, nil
}

func (s *Service) checkoutURL(planID, period string) string {
	base := strings.TrimRight(strings.TrimSpace(s.paddle.AppURL), "/")
	if base == "" {
		return ""
	}
	values := url.Values{}
	values.Set("plan", strings.ToLower(strings.TrimSpace(planID)))
	values.Set("billing_period", normalizeBillingPeriod(period))
	return base + "/checkout?" + values.Encode()
}

func (s *Service) priceIDsForPeriod(period string) map[string]string {
	prices := make(map[string]string, len(s.paddle.Plans))
	for planID, plan := range s.paddle.Plans {
		priceID := plan.PaddlePriceIDs.Monthly
		if normalizeBillingPeriod(period) == "annual" {
			priceID = plan.PaddlePriceIDs.Annual
		}
		if strings.TrimSpace(priceID) != "" {
			prices[planID] = priceID
		}
	}
	return prices
}

type CustomerPortalResult struct {
	ID                  string
	URL                 string
	Purpose             CustomerPortalPurpose
	UsedGenericFallback bool
}

type CustomerPortalPurpose string

const (
	CustomerPortalPurposeManage              CustomerPortalPurpose = "manage"
	CustomerPortalPurposeUpdatePaymentMethod CustomerPortalPurpose = "update_payment_method"
	CustomerPortalPurposeCancelSubscription  CustomerPortalPurpose = "cancel_subscription"
	CustomerPortalPurposeInvoices            CustomerPortalPurpose = "invoices"
	CustomerPortalPurposeBillingDetails      CustomerPortalPurpose = "billing_details"
)

type CreateCustomerPortalInput struct {
	OrganizationID string
	Purpose        CustomerPortalPurpose
}

func (s *Service) CreateCustomerPortalSession(ctx context.Context, input CreateCustomerPortalInput) (CustomerPortalResult, error) {
	organizationID := strings.TrimSpace(input.OrganizationID)
	if organizationID == "" {
		return CustomerPortalResult{}, fmt.Errorf("organization id is required")
	}
	purpose, err := normalizeCustomerPortalPurpose(input.Purpose)
	if err != nil {
		return CustomerPortalResult{}, err
	}
	if s.db == nil {
		return CustomerPortalResult{}, fmt.Errorf("billing database is not configured")
	}
	if err := s.ensureAPI(); err != nil {
		return CustomerPortalResult{}, err
	}
	var subscription models.BillingSubscription
	if err := s.db.NewSelect().Model(&subscription).Where("organization_id = ?", organizationID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return CustomerPortalResult{}, fmt.Errorf("this organization has no subscription yet. Choose a plan first")
		}
		return CustomerPortalResult{}, fmt.Errorf("loading billing subscription: %w", err)
	}
	if subscription.Provider != ProviderPaddle || strings.TrimSpace(subscription.ProviderCustomerID) == "" || strings.TrimSpace(subscription.ProviderSubscriptionID) == "" {
		return CustomerPortalResult{}, fmt.Errorf("billing is still being set up for this subscription. Try again in a minute")
	}
	session, err := s.api.CreateCustomerPortalSession(ctx, &paddle.CreateCustomerPortalSessionRequest{
		CustomerID:      subscription.ProviderCustomerID,
		SubscriptionIDs: []string{subscription.ProviderSubscriptionID},
	})
	if err != nil {
		return CustomerPortalResult{}, fmt.Errorf("creating Paddle customer portal session: %w", err)
	}
	if session == nil || strings.TrimSpace(session.ID) == "" {
		return CustomerPortalResult{}, fmt.Errorf("paddle customer portal response missing session id")
	}
	if strings.TrimSpace(session.CustomerID) != subscription.ProviderCustomerID {
		return CustomerPortalResult{}, fmt.Errorf("paddle customer portal response customer does not match subscription")
	}
	portalURL, usedGenericFallback, err := customerPortalURL(session, subscription.ProviderSubscriptionID, purpose)
	if err != nil {
		return CustomerPortalResult{}, err
	}
	return CustomerPortalResult{
		ID: session.ID, URL: portalURL, Purpose: purpose, UsedGenericFallback: usedGenericFallback,
	}, nil
}

func normalizeCustomerPortalPurpose(purpose CustomerPortalPurpose) (CustomerPortalPurpose, error) {
	if purpose == "" {
		return CustomerPortalPurposeManage, nil
	}
	switch purpose {
	case CustomerPortalPurposeManage,
		CustomerPortalPurposeUpdatePaymentMethod,
		CustomerPortalPurposeCancelSubscription,
		CustomerPortalPurposeInvoices,
		CustomerPortalPurposeBillingDetails:
		return purpose, nil
	default:
		return "", fmt.Errorf("unsupported customer portal purpose %q", purpose)
	}
}

func customerPortalURL(session *paddle.CustomerPortalSession, subscriptionID string, purpose CustomerPortalPurpose) (string, bool, error) {
	overviewURL := strings.TrimSpace(session.URLs.General.Overview)
	if purpose == CustomerPortalPurposeManage {
		if overviewURL != "" {
			return overviewURL, false, nil
		}
		return "", false, fmt.Errorf("paddle customer portal response missing overview URL")
	}

	var matchingURL string
	if purpose == CustomerPortalPurposeUpdatePaymentMethod || purpose == CustomerPortalPurposeCancelSubscription {
		for _, links := range session.URLs.Subscriptions {
			if strings.TrimSpace(links.ID) != subscriptionID {
				continue
			}
			if matchingURL != "" {
				return "", false, fmt.Errorf("paddle customer portal response contains duplicate subscription links")
			}
			if purpose == CustomerPortalPurposeUpdatePaymentMethod {
				matchingURL = strings.TrimSpace(links.UpdateSubscriptionPaymentMethod)
			} else {
				matchingURL = strings.TrimSpace(links.CancelSubscription)
			}
		}
	}
	if matchingURL != "" {
		return matchingURL, false, nil
	}
	if overviewURL != "" {
		return overviewURL, true, nil
	}
	return "", false, fmt.Errorf("paddle customer portal response missing purpose-specific and overview URLs")
}

func (s *Service) ensureAPI() error {
	if s.apiInitErr != nil {
		return configurationError("initializing Paddle API client: %v", s.apiInitErr)
	}
	if s.api == nil {
		return configurationError("OPENPOST_PADDLE_API_KEY is required")
	}
	return nil
}

func (s *Service) planFor(planID, billingPeriod string) (string, error) {
	planID = strings.ToLower(strings.TrimSpace(planID))
	if planID == "" {
		return "", fmt.Errorf("plan id is required")
	}
	plan, ok := s.paddle.Plans[planID]
	if !ok {
		return "", fmt.Errorf("unknown billing plan %q", planID)
	}
	period := normalizeBillingPeriod(billingPeriod)
	providerPriceID := plan.PaddlePriceIDs.Monthly
	if period == "annual" {
		providerPriceID = plan.PaddlePriceIDs.Annual
	}
	if strings.TrimSpace(providerPriceID) == "" {
		return "", configurationError("%s is required for billing plan %q", paddlePriceEnvVar(planID, period), planID)
	}
	return providerPriceID, nil
}

func normalizeBillingPeriod(value string) string {
	if strings.EqualFold(strings.TrimSpace(value), "annual") || strings.EqualFold(strings.TrimSpace(value), "yearly") {
		return "annual"
	}
	return "monthly"
}

func paddlePriceEnvVar(planID, period string) string {
	return "OPENPOST_PADDLE_" + strings.ToUpper(strings.ReplaceAll(planID, "-", "_")) + "_" + strings.ToUpper(normalizeBillingPeriod(period)) + "_PRICE_ID"
}

func (s *Service) returnURL(attemptID string) string {
	value := strings.TrimSpace(s.paddle.ReturnURL)
	if value == "" {
		base := strings.TrimRight(strings.TrimSpace(s.paddle.AppURL), "/")
		if base == "" {
			return ""
		}
		value = base + "/checkout"
	}
	parsed, err := url.Parse(value)
	if err != nil {
		return ""
	}
	query := parsed.Query()
	query.Set("status", "success")
	query.Set("attempt", attemptID)
	parsed.RawQuery = query.Encode()
	return parsed.String()
}

func normalizeCheckoutReturnPath(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", nil
	}
	if len(value) > 2048 || strings.ContainsAny(value, "\r\n") {
		return "", fmt.Errorf("checkout return path must be a same-origin OpenPost route")
	}
	parsed, err := url.ParseRequestURI(value)
	if err != nil || parsed.IsAbs() || parsed.Host != "" || !strings.HasPrefix(parsed.Path, "/") || strings.HasPrefix(parsed.Path, "//") {
		return "", fmt.Errorf("checkout return path must be a same-origin OpenPost route")
	}
	return parsed.String(), nil
}

type CheckoutReturnResult struct {
	Status, ReturnPath, WorkspaceID, PlanID, BillingPeriod string
	Consumed                                               bool
}

func (s *Service) ConsumeCheckoutReturn(ctx context.Context, attemptID, userID string) (CheckoutReturnResult, error) {
	attemptID = strings.TrimSpace(attemptID)
	userID = strings.TrimSpace(userID)
	if attemptID == "" || userID == "" || s.db == nil {
		return CheckoutReturnResult{}, sql.ErrNoRows
	}
	var attempt models.BillingCheckoutAttempt
	if err := s.db.NewSelect().Model(&attempt).
		Where("checkout_attempt_id = ?", attemptID).
		Where("user_id = ?", userID).
		Where("provider = ?", ProviderPaddle).
		Scan(ctx); err != nil {
		return CheckoutReturnResult{}, err
	}
	status := strings.ToLower(strings.TrimSpace(attempt.Status))
	result := CheckoutReturnResult{
		Status: "pending", Consumed: !attempt.ReturnConsumedAt.IsZero(), WorkspaceID: attempt.WorkspaceID,
		PlanID: attempt.PlanID, BillingPeriod: attempt.BillingPeriod,
	}
	if status != "active" && status != "trialing" {
		switch status {
		case "canceled", "paused", "past_due":
			result.Status = "failed"
		}
		return result, nil
	}
	result.Status = "success"
	if result.Consumed {
		return result, nil
	}
	now := s.now().UTC()
	update, err := s.db.NewUpdate().Model((*models.BillingCheckoutAttempt)(nil)).
		Set("return_consumed_at = ?", now).
		Set("updated_at = ?", now).
		Where("checkout_attempt_id = ?", attemptID).
		Where("user_id = ?", userID).
		Where("return_consumed_at IS NULL").
		Where("LOWER(status) IN ('active', 'trialing')").
		Exec(ctx)
	if err != nil {
		return CheckoutReturnResult{}, fmt.Errorf("consuming checkout return: %w", err)
	}
	rows, _ := update.RowsAffected()
	if rows == 1 {
		result.Consumed = true
		result.ReturnPath = attempt.ReturnPath
		return result, nil
	}
	result.Consumed = true
	return result, nil
}

type WebhookResult struct {
	EventID   string
	EventType string
	Duplicate bool
}

type paddleEvent struct {
	EventID    string          `json:"event_id"`
	EventType  string          `json:"event_type"`
	OccurredAt string          `json:"occurred_at"`
	Data       json.RawMessage `json:"data"`
}

func (s *Service) AcceptPaddleWebhook(ctx context.Context, body []byte, signature string) (WebhookResult, error) {
	if s.verifier == nil {
		return WebhookResult{}, configurationError("OPENPOST_PADDLE_WEBHOOK_SECRET is required")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/billing/paddle/webhook", bytes.NewReader(body))
	if err != nil {
		return WebhookResult{}, err
	}
	req.Header.Set("Paddle-Signature", strings.TrimSpace(signature))
	verified, err := s.verifier.Verify(req)
	if err != nil || !verified {
		if err == nil {
			err = errors.New("signature mismatch")
		}
		return WebhookResult{}, fmt.Errorf("invalid Paddle webhook signature: %w", err)
	}
	if s.db == nil {
		return WebhookResult{}, fmt.Errorf("billing database is not configured")
	}
	var event paddleEvent
	if err := json.Unmarshal(body, &event); err != nil {
		return WebhookResult{}, fmt.Errorf("invalid webhook payload: %w", err)
	}
	if strings.TrimSpace(event.EventID) == "" || strings.TrimSpace(event.EventType) == "" {
		return WebhookResult{}, fmt.Errorf("webhook event_id and event_type are required")
	}
	occurredAt, err := parseRequiredPaddleTime("webhook occurred_at", event.OccurredAt)
	if err != nil {
		return WebhookResult{}, err
	}

	result := WebhookResult{EventID: event.EventID, EventType: event.EventType}
	err = s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		inserted, err := insertWebhookEvent(txCtx, tx, event.EventID, event.EventType, occurredAt, s.now())
		if err != nil {
			return err
		}
		if !inserted {
			result.Duplicate = true
			return nil
		}
		if !eventNeedsReconciliation(event.EventType) {
			return nil
		}
		return enqueueWebhookJob(txCtx, tx, body, s.now().UTC())
	})
	return result, err
}

func enqueueWebhookJob(ctx context.Context, db bun.IDB, body []byte, runAt time.Time) error {
	if _, _, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: JobTypeWebhook, Payload: string(body), RunAt: runAt}); err != nil {
		return fmt.Errorf("queueing Paddle webhook: %w", err)
	}
	return nil
}

func eventNeedsReconciliation(eventType string) bool {
	switch eventType {
	case "customer.created", "customer.updated",
		"subscription.created", "subscription.updated", "subscription.activated", "subscription.trialing",
		"subscription.past_due", "subscription.paused", "subscription.resumed", "subscription.canceled",
		"transaction.completed":
		return true
	default:
		return false
	}
}

func insertWebhookEvent(
	ctx context.Context,
	tx bun.Tx,
	eventID string,
	eventType string,
	occurredAt time.Time,
	processedAt time.Time,
) (bool, error) {
	event := &models.BillingWebhookEvent{
		EventID:     eventID,
		Provider:    ProviderPaddle,
		EventType:   eventType,
		OccurredAt:  occurredAt.UTC(),
		ProcessedAt: processedAt.UTC(),
	}
	res, err := tx.NewInsert().Model(event).On("CONFLICT (event_id) DO NOTHING").Exec(ctx)
	if err != nil {
		return false, fmt.Errorf("recording webhook event: %w", err)
	}
	rows, _ := res.RowsAffected()
	return rows > 0, nil
}

func (s *Service) HandleJob(ctx context.Context, jobType, payload string) error {
	err := s.handleWebhookJob(ctx, jobType, payload)
	if IsConfigurationError(err) && s.paddle.Refused != nil {
		s.paddle.Refused()
	}
	return err
}

func (s *Service) handleWebhookJob(ctx context.Context, jobType, payload string) error {
	if jobType != JobTypeWebhook {
		return fmt.Errorf("unsupported billing job type %q", jobType)
	}
	if err := s.ensureAPI(); err != nil {
		return err
	}
	var event paddleEvent
	if err := json.Unmarshal([]byte(payload), &event); err != nil {
		return fmt.Errorf("invalid queued Paddle webhook: %w", err)
	}
	entityID := eventEntityID(event.Data)
	if entityID == "" && eventNeedsReconciliation(event.EventType) {
		return fmt.Errorf("paddle event missing entity id")
	}
	subscription, err := s.processPaddleEvent(ctx, event, entityID)
	if errors.Is(err, paddle.ErrForbidden) {
		return configurationError("Paddle denied access")
	}
	if err != nil {
		return err
	}
	return s.announceBillingEvent(ctx, event, payload, subscription)
}

// processPaddleEvent stores what the event is about and returns its
// subscription, if it has one.
func (s *Service) processPaddleEvent(ctx context.Context, event paddleEvent, entityID string) (*paddle.Subscription, error) {
	switch {
	case !eventNeedsReconciliation(event.EventType):
		return nil, nil
	case strings.HasPrefix(event.EventType, "subscription."):
		return s.processSubscriptionEvent(ctx, entityID)
	case strings.HasPrefix(event.EventType, "transaction."):
		return s.processTransactionEvent(ctx, entityID)
	default:
		return nil, s.reconcileCustomerByID(ctx, entityID)
	}
}

func (s *Service) processSubscriptionEvent(ctx context.Context, entityID string) (*paddle.Subscription, error) {
	subscription, err := s.api.GetSubscription(ctx, &paddle.GetSubscriptionRequest{SubscriptionID: entityID})
	if err != nil {
		return nil, fmt.Errorf("fetching current Paddle subscription: %w", err)
	}
	return subscription, s.reconcileSubscription(ctx, subscription, nil)
}

func (s *Service) processTransactionEvent(ctx context.Context, entityID string) (*paddle.Subscription, error) {
	transaction, err := s.api.GetTransaction(ctx, &paddle.GetTransactionRequest{TransactionID: entityID})
	if err != nil {
		return nil, fmt.Errorf("fetching current Paddle transaction: %w", err)
	}
	subscriptionID := pointerString(transaction.SubscriptionID)
	if subscriptionID == "" {
		// Paddle can complete checkout before the transaction exposes its
		// subscription. Keep the signed event queued for another canonical read.
		attempt, err := s.checkoutAttempt(ctx, customDataString(transaction.CustomData, "checkout_id"))
		if err != nil {
			return nil, err
		}
		if attempt.CheckoutAttemptID != "" && attempt.ProviderSubscriptionID == "" && attempt.Status != "canceled" {
			return nil, ErrSubscriptionPending
		}
		customerID := textutil.FirstNonEmpty(pointerString(transaction.CustomerID), transaction.Customer.ID)
		if customerID == "" {
			return nil, nil
		}
		return nil, s.reconcileCustomerByID(ctx, customerID)
	}
	subscription, err := s.api.GetSubscription(ctx, &paddle.GetSubscriptionRequest{SubscriptionID: subscriptionID})
	if err != nil {
		return nil, fmt.Errorf("fetching Paddle subscription for transaction: %w", err)
	}
	return subscription, s.reconcileSubscription(ctx, subscription, transaction.CustomData)
}

func eventEntityID(data json.RawMessage) string {
	var entity struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(data, &entity) != nil {
		return ""
	}
	return strings.TrimSpace(entity.ID)
}

func (s *Service) reconcileCustomerByID(ctx context.Context, customerID string) error {
	customer, err := s.api.GetCustomer(ctx, &paddle.GetCustomerRequest{CustomerID: customerID})
	if err != nil {
		return fmt.Errorf("fetching current Paddle customer: %w", err)
	}
	return s.upsertCustomer(ctx, customer)
}

func (s *Service) upsertCustomer(ctx context.Context, customer *paddle.Customer) error {
	if customer == nil || strings.TrimSpace(customer.ID) == "" {
		return fmt.Errorf("paddle customer payload missing id")
	}
	name := ""
	if customer.Name != nil {
		name = strings.TrimSpace(*customer.Name)
	}
	raw, _ := json.Marshal(customer)
	now := s.now().UTC()
	model := &models.BillingCustomer{
		Provider:           ProviderPaddle,
		ProviderCustomerID: customer.ID,
		Email:              strings.TrimSpace(customer.Email),
		Name:               name,
		RawPayload:         string(raw),
		CreatedAt:          now,
		UpdatedAt:          now,
	}
	_, err := s.db.NewInsert().Model(model).
		On("CONFLICT (provider, provider_customer_id) DO UPDATE").
		Set("email = EXCLUDED.email").
		Set("name = EXCLUDED.name").
		Set("raw_payload = EXCLUDED.raw_payload").
		Set("updated_at = EXCLUDED.updated_at").
		Exec(ctx)
	if err != nil {
		return fmt.Errorf("upserting Paddle customer: %w", err)
	}
	return nil
}

type resolvedPaddleSubscription struct {
	Attempt   models.BillingCheckoutAttempt
	Plan      PlanConfig
	PlanID    string
	PriceID   string
	ProductID string
}

// subscriptionChoice returns the plan, period and price a snapshot must match.
// The checkout fixes them for the first snapshot. After that the subscription
// may move to any catalogue price through a plan change.
func (s *Service) subscriptionChoice(attempt models.BillingCheckoutAttempt, subscriptionID, priceID string) (planID, period, expectedPriceID string) {
	if attempt.ProviderSubscriptionID != "" && attempt.ProviderSubscriptionID == subscriptionID {
		if planID, period := s.catalogPlanForPrice(priceID); planID != "" {
			return planID, period, priceID
		}
	}
	planID = attempt.PlanID
	if planID == "" {
		planID = s.planIDForProviderPrice(priceID)
	}
	return planID, attempt.BillingPeriod, attempt.ProviderPriceID
}

// errOtherCheckoutSubscription marks a second subscription for a checkout that
// already has one. While it is active, someone may be paying twice.
var errOtherCheckoutSubscription = errors.New("paddle subscription does not match the checkout subscription")

func (s *Service) resolvePaddleSubscription(ctx context.Context, subscription *paddle.Subscription, fallbackCustom paddle.CustomData) (resolvedPaddleSubscription, error) {
	customData := subscription.CustomData
	if customDataString(customData, "checkout_id") == "" {
		customData = fallbackCustom
	}
	attempt, err := s.checkoutAttempt(ctx, customDataString(customData, "checkout_id"))
	if err != nil {
		return resolvedPaddleSubscription{}, err
	}
	if attempt.OrganizationID == "" {
		attempt, err = s.checkoutAttemptForSubscription(ctx, subscription.ID)
		if err != nil {
			return resolvedPaddleSubscription{}, err
		}
	}
	priceID, productID := subscriptionCatalogIDs(subscription)
	if attempt.OrganizationID == "" {
		return resolvedPaddleSubscription{}, fmt.Errorf("paddle subscription missing a valid OpenPost checkout_id")
	}
	planID, period, checkoutPriceID := s.subscriptionChoice(attempt, subscription.ID, priceID)
	plan, ok := s.paddle.Plans[planID]
	if !ok {
		return resolvedPaddleSubscription{}, fmt.Errorf("paddle subscription references unknown OpenPost plan %q", planID)
	}
	expectedPrice, err := s.planFor(planID, period)
	if err != nil {
		return resolvedPaddleSubscription{}, err
	}
	if priceID == "" || priceID != checkoutPriceID || priceID != expectedPrice {
		return resolvedPaddleSubscription{}, fmt.Errorf("paddle subscription price does not match the checkout plan and billing period")
	}
	if attempt.ProviderSubscriptionID != "" && attempt.ProviderSubscriptionID != subscription.ID {
		return resolvedPaddleSubscription{}, errOtherCheckoutSubscription
	}
	return resolvedPaddleSubscription{
		Attempt:   attempt,
		Plan:      plan,
		PlanID:    planID,
		PriceID:   priceID,
		ProductID: productID,
	}, nil
}

// ignoreCanceledDuplicate drops the failure of an extra subscription once it is
// canceled. The one the checkout belongs to is unaffected.
func ignoreCanceledDuplicate(subscription *paddle.Subscription, err error) error {
	if errors.Is(err, errOtherCheckoutSubscription) && subscription.Status == paddle.SubscriptionStatusCanceled {
		return nil
	}
	return err
}

func (s *Service) reconcileSubscription(ctx context.Context, subscription *paddle.Subscription, fallbackCustom paddle.CustomData) error {
	if subscription == nil || strings.TrimSpace(subscription.ID) == "" {
		return fmt.Errorf("paddle subscription payload missing id")
	}
	terminated, err := s.terminateCanceledCheckoutSubscription(ctx, subscription, fallbackCustom)
	if err != nil || terminated {
		return err
	}
	providerUpdatedAt, err := parseRequiredPaddleTime("paddle subscription updated_at", subscription.UpdatedAt)
	if err != nil {
		return err
	}
	resolved, err := s.resolvePaddleSubscription(ctx, subscription, fallbackCustom)
	if err != nil {
		return ignoreCanceledDuplicate(subscription, err)
	}

	if strings.TrimSpace(subscription.CustomerID) != "" {
		if err := s.reconcileCustomerByID(ctx, subscription.CustomerID); err != nil {
			return err
		}
	}
	status := strings.ToLower(string(subscription.Status))
	periodEnd := time.Time{}
	if subscription.CurrentBillingPeriod != nil {
		periodEnd = parsePaddleTime(subscription.CurrentBillingPeriod.EndsAt)
	}
	cancelAtPeriodEnd := status != string(paddle.SubscriptionStatusCanceled) &&
		subscription.ScheduledChange != nil && subscription.ScheduledChange.Action == paddle.ScheduledChangeActionCancel
	now := s.now().UTC()
	raw, _ := json.Marshal(subscription)
	snapshot, _ := json.Marshal(map[string]any{
		"provider":   ProviderPaddle,
		"plan_id":    resolved.PlanID,
		"status":     status,
		"product_id": resolved.ProductID,
		"price_id":   resolved.PriceID,
		"limits":     resolved.Plan.Limits,
	})
	model := &models.BillingSubscription{
		OrganizationID:         resolved.Attempt.OrganizationID,
		WorkspaceID:            resolved.Attempt.WorkspaceID,
		Provider:               ProviderPaddle,
		ProviderCustomerID:     subscription.CustomerID,
		ProviderSubscriptionID: subscription.ID,
		ProviderProductID:      resolved.ProductID,
		ProviderPriceID:        resolved.PriceID,
		Status:                 status,
		PlanID:                 resolved.PlanID,
		EntitlementSnapshot:    string(snapshot),
		CurrentPeriodEnd:       periodEnd,
		CancelAtPeriodEnd:      cancelAtPeriodEnd,
		ProviderUpdatedAt:      providerUpdatedAt,
		RawPayload:             string(raw),
		CreatedAt:              now,
		UpdatedAt:              now,
	}
	if status == string(paddle.SubscriptionStatusPastDue) {
		model.PastDueSince = providerUpdatedAt
	}

	if s.beforeSubscriptionApply != nil {
		s.beforeSubscriptionApply()
	}
	err = s.storeSubscription(ctx, model, resolved.Attempt, now)
	if errors.Is(err, errCanceledCheckoutReconciliation) {
		_, terminateErr := s.terminateCanceledCheckoutSubscription(ctx, subscription, fallbackCustom)
		return terminateErr
	}
	return err
}

func (s *Service) storeSubscription(ctx context.Context, model *models.BillingSubscription, attempt models.BillingCheckoutAttempt, now time.Time) error {
	var change subscriptionChange
	if err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return applySubscriptionReconciliation(txCtx, tx, model, attempt, model.Status, model.ProviderSubscriptionID, now, &change)
	}); err != nil {
		return err
	}
	s.captureSubscriptionChange(ctx, attempt.UserID, change, model)
	return nil
}

func (s *Service) terminateCanceledCheckoutSubscription(ctx context.Context, subscription *paddle.Subscription, fallbackCustom paddle.CustomData) (bool, error) {
	customData := subscription.CustomData
	if customDataString(customData, "checkout_id") == "" {
		customData = fallbackCustom
	}
	checkoutID := customDataString(customData, "checkout_id")
	if checkoutID == "" {
		return false, nil
	}
	var cancellation models.BillingCheckoutCancellation
	err := s.db.NewSelect().Model(&cancellation).
		Where("checkout_attempt_id = ? AND provider = ?", checkoutID, ProviderPaddle).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("loading canceled Paddle checkout boundary: %w", err)
	}
	if subscription.Status != paddle.SubscriptionStatusCanceled {
		if s.api == nil {
			return true, configurationError("Paddle API is required to terminate a late canceled-checkout subscription")
		}
		immediately := paddle.EffectiveFromImmediately
		if _, err := s.api.CancelSubscription(ctx, &paddle.CancelSubscriptionRequest{
			SubscriptionID: subscription.ID,
			EffectiveFrom:  &immediately,
		}); err != nil {
			return true, fmt.Errorf("canceling late Paddle subscription for canceled checkout: %w", err)
		}
	}
	if _, err := s.db.NewUpdate().Model((*models.BillingCheckoutCancellation)(nil)).
		Set("provider_subscription_id = ?", subscription.ID).
		Set("resolved_at = ?", s.now().UTC()).
		Where("checkout_attempt_id = ?", checkoutID).
		Exec(ctx); err != nil {
		return true, fmt.Errorf("recording canceled Paddle checkout resolution: %w", err)
	}
	return true, nil
}

func applySubscriptionReconciliation(ctx context.Context, tx bun.Tx, model *models.BillingSubscription, attempt models.BillingCheckoutAttempt, status, providerSubscriptionID string, now time.Time, change *subscriptionChange) error {
	if err := organizationguard.LockOrganization(ctx, tx, attempt.OrganizationID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("subscription references a deleted Organization")
		}
		return fmt.Errorf("locking Organization for Paddle reconciliation: %w", err)
	}
	canceled, err := tx.NewSelect().Model((*models.BillingCheckoutCancellation)(nil)).
		Where("checkout_attempt_id = ?", attempt.CheckoutAttemptID).Exists(ctx)
	if err != nil {
		return fmt.Errorf("rechecking canceled checkout boundary: %w", err)
	}
	if !canceled {
		canceled, err = tx.NewSelect().Model((*models.BillingCheckoutAttempt)(nil)).
			Where("checkout_attempt_id = ? AND status = ?", attempt.CheckoutAttemptID, "canceled").Exists(ctx)
		if err != nil {
			return fmt.Errorf("rechecking Paddle checkout status: %w", err)
		}
	}
	if canceled {
		return errCanceledCheckoutReconciliation
	}
	allowed, err := subscriptionReconciliationOwnsCheckout(ctx, tx, attempt, status, providerSubscriptionID)
	if err != nil || !allowed {
		return err
	}
	if err := change.readBefore(ctx, tx, attempt.OrganizationID); err != nil {
		return err
	}
	applied, err := upsertSubscription(ctx, tx, model)
	if err != nil {
		return err
	}
	change.stored = applied
	if applied && attempt.CheckoutAttemptID != "" {
		if _, err := tx.NewUpdate().Model((*models.BillingCheckoutAttempt)(nil)).
			Set("status = ?", status).
			Set("provider_subscription_id = ?", providerSubscriptionID).
			Set("updated_at = ?", now).
			Where("checkout_attempt_id = ?", attempt.CheckoutAttemptID).
			Exec(ctx); err != nil {
			return fmt.Errorf("updating Paddle checkout attempt: %w", err)
		}
	}
	return nil
}

func subscriptionCatalogIDs(subscription *paddle.Subscription) (string, string) {
	for _, item := range subscription.Items {
		if item.Recurring {
			return item.Price.ID, item.Price.ProductID
		}
	}
	if len(subscription.Items) > 0 {
		return subscription.Items[0].Price.ID, subscription.Items[0].Price.ProductID
	}
	return "", ""
}

func customDataString(data paddle.CustomData, key string) string {
	value, ok := data[key]
	if !ok {
		return ""
	}
	text, _ := value.(string)
	return strings.TrimSpace(text)
}

func (s *Service) checkoutAttempt(ctx context.Context, attemptID string) (models.BillingCheckoutAttempt, error) {
	var attempt models.BillingCheckoutAttempt
	if strings.TrimSpace(attemptID) == "" {
		return attempt, nil
	}
	err := s.db.NewSelect().Model(&attempt).
		Where("checkout_attempt_id = ?", attemptID).
		Where("provider = ?", ProviderPaddle).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return models.BillingCheckoutAttempt{}, nil
	}
	if err != nil {
		return models.BillingCheckoutAttempt{}, fmt.Errorf("loading Paddle checkout attempt: %w", err)
	}
	return attempt, nil
}

func (s *Service) checkoutAttemptForSubscription(ctx context.Context, subscriptionID string) (models.BillingCheckoutAttempt, error) {
	var attempt models.BillingCheckoutAttempt
	err := s.db.NewSelect().Model(&attempt).
		Where("provider = ?", ProviderPaddle).
		Where("provider_subscription_id = ?", subscriptionID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return models.BillingCheckoutAttempt{}, nil
	}
	if err != nil {
		return models.BillingCheckoutAttempt{}, fmt.Errorf("loading Paddle checkout attempt by subscription: %w", err)
	}
	return attempt, nil
}

func (s *Service) planIDForProviderPrice(providerPriceID string) string {
	for planID, plan := range s.paddle.Plans {
		if providerPriceID == plan.PaddlePriceIDs.Monthly || providerPriceID == plan.PaddlePriceIDs.Annual {
			return planID
		}
	}
	return ""
}

func upsertSubscription(ctx context.Context, tx bun.Tx, subscription *models.BillingSubscription) (bool, error) {
	const targetPrefix = "billing_subscription."
	// PostgreSQL can choose either unique index when concurrent first
	// snapshots conflict on both organization_id and subscription ID. The
	// organization conflict is the one this upsert reconciles, so serialize
	// that organization's snapshots before PostgreSQL enters speculative
	// insertion.
	if _, err := tx.ExecContext(
		ctx,
		"SELECT pg_advisory_xact_lock(hashtextextended('openpost:billing-subscription:' || ?, 0))",
		subscription.OrganizationID,
	); err != nil {
		return false, fmt.Errorf("locking billing subscription reconciliation: %w", err)
	}
	pastDueExpression := fmt.Sprintf(`past_due_since = CASE
		WHEN EXCLUDED.status = 'past_due' THEN
			CASE
				WHEN LOWER(%[1]sstatus) = 'past_due'
					AND %[1]spast_due_since IS NOT NULL
				THEN %[1]spast_due_since
				ELSE EXCLUDED.provider_updated_at
			END
		ELSE NULL
	END`, targetPrefix)
	versionPredicate := fmt.Sprintf("%[1]sprovider_updated_at IS NULL OR %[1]sprovider_updated_at < EXCLUDED.provider_updated_at", targetPrefix)

	result, err := tx.NewInsert().Model(subscription).
		On("CONFLICT (organization_id) DO UPDATE").
		Set("workspace_id = EXCLUDED.workspace_id").
		Set("provider = EXCLUDED.provider").
		Set("provider_customer_id = EXCLUDED.provider_customer_id").
		Set("provider_subscription_id = EXCLUDED.provider_subscription_id").
		Set("provider_product_id = EXCLUDED.provider_product_id").
		Set("provider_price_id = EXCLUDED.provider_price_id").
		Set("status = EXCLUDED.status").
		Set("plan_id = EXCLUDED.plan_id").
		Set("entitlement_snapshot = EXCLUDED.entitlement_snapshot").
		Set("current_period_end = EXCLUDED.current_period_end").
		Set("cancel_at_period_end = EXCLUDED.cancel_at_period_end").
		Set("provider_updated_at = EXCLUDED.provider_updated_at").
		Set(pastDueExpression).
		Set("raw_payload = EXCLUDED.raw_payload").
		Set("updated_at = EXCLUDED.updated_at").
		Where(versionPredicate).
		Exec(ctx)
	if err != nil {
		return false, fmt.Errorf("upserting billing subscription: %w", err)
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("checking billing subscription reconciliation result: %w", err)
	}
	if rows > 0 {
		return true, nil
	}
	if err := validateSkippedSubscriptionSnapshot(ctx, tx, subscription); err != nil {
		return false, err
	}
	return false, nil
}

func validateSkippedSubscriptionSnapshot(ctx context.Context, tx bun.Tx, incoming *models.BillingSubscription) error {
	var current models.BillingSubscription
	if err := tx.NewSelect().
		Model(&current).
		Where("organization_id = ?", incoming.OrganizationID).
		Scan(ctx); err != nil {
		return fmt.Errorf("loading current billing subscription after skipped reconciliation: %w", err)
	}
	if current.ProviderUpdatedAt.Equal(incoming.ProviderUpdatedAt) && !sameSubscriptionSnapshot(current, *incoming) {
		return fmt.Errorf("conflicting Paddle subscription snapshots share updated_at %s", incoming.ProviderUpdatedAt.Format(time.RFC3339Nano))
	}
	return nil
}

func sameSubscriptionSnapshot(current, incoming models.BillingSubscription) bool {
	return current.OrganizationID == incoming.OrganizationID &&
		current.WorkspaceID == incoming.WorkspaceID &&
		current.Provider == incoming.Provider &&
		current.ProviderCustomerID == incoming.ProviderCustomerID &&
		current.ProviderSubscriptionID == incoming.ProviderSubscriptionID &&
		current.ProviderProductID == incoming.ProviderProductID &&
		current.ProviderPriceID == incoming.ProviderPriceID &&
		current.Status == incoming.Status &&
		current.PlanID == incoming.PlanID &&
		current.EntitlementSnapshot == incoming.EntitlementSnapshot &&
		current.CurrentPeriodEnd.Equal(incoming.CurrentPeriodEnd) &&
		current.CancelAtPeriodEnd == incoming.CancelAtPeriodEnd
}

func parsePaddleTime(value string) time.Time {
	parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(value))
	if err != nil {
		return time.Time{}
	}
	return parsed.UTC()
}

func parseRequiredPaddleTime(field, value string) (time.Time, error) {
	parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(value))
	if err != nil {
		return time.Time{}, fmt.Errorf("%s must be a valid RFC3339 timestamp", field)
	}
	return parsed.UTC(), nil
}

func subscriptionReconciliationOwnsCheckout(ctx context.Context, tx bun.Tx, attempt models.BillingCheckoutAttempt, status, providerSubscriptionID string) (bool, error) {
	// Provider timestamps order events within a subscription, not across checkouts.
	// A superseded checkout cannot regain ownership through a later cancellation
	// or activation event. The organization lock fences this comparison and write.
	var current models.BillingSubscription
	currentErr := tx.NewSelect().Model(&current).Where("organization_id = ?", attempt.OrganizationID).Scan(ctx)
	if currentErr != nil && !errors.Is(currentErr, sql.ErrNoRows) {
		return false, currentErr
	}
	if currentErr == nil && current.ProviderSubscriptionID != providerSubscriptionID {
		if status != "active" && status != "trialing" {
			return false, nil
		}
		var previous models.BillingCheckoutAttempt
		previousErr := tx.NewSelect().Model(&previous).Where("provider_subscription_id = ? AND organization_id = ?", current.ProviderSubscriptionID, attempt.OrganizationID).OrderExpr("created_at DESC").Limit(1).Scan(ctx)
		if previousErr != nil && !errors.Is(previousErr, sql.ErrNoRows) {
			return false, previousErr
		}
		if previousErr == nil && !attempt.CreatedAt.After(previous.CreatedAt) {
			return false, nil
		}
	}

	return true, nil
}
