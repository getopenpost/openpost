package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/google/uuid"
	"github.com/joho/godotenv"
	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
	"github.com/openpost/backend/internal/ai"
	apiroutes "github.com/openpost/backend/internal/api"
	"github.com/openpost/backend/internal/api/handlers"
	apimiddleware "github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/bundledpg"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/connectors"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/discordwebhook"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/memes"
	"github.com/openpost/backend/internal/netguard"
	operationallogging "github.com/openpost/backend/internal/operational/logging"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/queue"
	"github.com/openpost/backend/internal/services/accountavatar"
	"github.com/openpost/backend/internal/services/accountfeatures"
	accountpreflightservice "github.com/openpost/backend/internal/services/accountpreflight"
	"github.com/openpost/backend/internal/services/accountprovisioning"
	"github.com/openpost/backend/internal/services/aiprompts"
	"github.com/openpost/backend/internal/services/aiusage"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/services/botingress"
	cliauth "github.com/openpost/backend/internal/services/cli_auth"
	"github.com/openpost/backend/internal/services/contentfreshness"
	"github.com/openpost/backend/internal/services/contentreview"
	"github.com/openpost/backend/internal/services/crossposts"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/discordpresence"
	"github.com/openpost/backend/internal/services/emailchange"
	"github.com/openpost/backend/internal/services/emailverification"
	"github.com/openpost/backend/internal/services/encryptionrotation"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/externalwebhooks"
	"github.com/openpost/backend/internal/services/feedback"
	"github.com/openpost/backend/internal/services/githubstars"
	growthservice "github.com/openpost/backend/internal/services/growth"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/openpost/backend/internal/services/imagecaption"
	"github.com/openpost/backend/internal/services/imagegeneration"
	"github.com/openpost/backend/internal/services/instancebackup"
	"github.com/openpost/backend/internal/services/instancesettings"
	"github.com/openpost/backend/internal/services/mastodonapps"
	"github.com/openpost/backend/internal/services/mcpoauth"
	"github.com/openpost/backend/internal/services/mediaanalysis"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/mediasigner"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/memegeneration"
	messagingservice "github.com/openpost/backend/internal/services/messaging"
	"github.com/openpost/backend/internal/services/mfa"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/oauth2messaging"
	"github.com/openpost/backend/internal/services/organizationownership"
	"github.com/openpost/backend/internal/services/ownerissues"
	"github.com/openpost/backend/internal/services/ownermail"
	"github.com/openpost/backend/internal/services/passwordmail"
	"github.com/openpost/backend/internal/services/planningruns"
	"github.com/openpost/backend/internal/services/postgeneration"
	postimportservice "github.com/openpost/backend/internal/services/postimport"
	"github.com/openpost/backend/internal/services/providerapps"
	"github.com/openpost/backend/internal/services/providerinbox"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/proxyauth"
	"github.com/openpost/backend/internal/services/publicationbuilder"
	"github.com/openpost/backend/internal/services/publicationdiscovery"
	"github.com/openpost/backend/internal/services/publicationpreflight"
	"github.com/openpost/backend/internal/services/publicurl"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/services/publishrecheck"
	"github.com/openpost/backend/internal/services/ratelimit"
	repostservice "github.com/openpost/backend/internal/services/reposts"
	"github.com/openpost/backend/internal/services/repurpose"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/services/sourcecontext"
	telegramservice "github.com/openpost/backend/internal/services/telegram"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/services/trackedlinks"
	"github.com/openpost/backend/internal/services/updatestatus"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/services/videoprocessing"
	"github.com/openpost/backend/internal/services/waitlist"
	"github.com/openpost/backend/internal/services/websitestart"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/services/workspaceteam"
	"github.com/openpost/backend/internal/services/youtubeprofile"
	"github.com/openpost/backend/internal/sqliteimport"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/uptrace/bun"
)

var version = "dev"
var commit = "unknown"

const (
	processShutdownTimeout    = 10 * time.Second
	workerCancellationReserve = 3 * time.Second
	encryptionRotationTimeout = 15 * time.Minute

	// databaseDriver is reported to diagnostics and status output.
	databaseDriver = "postgres"
)

func newWorkerID() string {
	return "worker-" + uuid.NewString()
}

func main() {
	if handled, err := imageprepare.RunWorker(os.Args[1:], os.Stdin, os.Stdout); handled {
		if err != nil {
			os.Exit(1)
		}
		return
	}

	runOpenPost(context.Background())
}

//nolint:gocyclo
func runOpenPost(startupCtx context.Context) {
	runtimeLogger := operationallogging.New(operationallogging.NewWriter(os.Stdout), "openpost", runningBuildRevision())
	defer runtimeLogger.Flush()
	slog.SetDefault(runtimeLogger.Slog())
	log.SetFlags(0)
	log.SetOutput(runtimeLogger.LegacyWriter())

	command, commandErr := parseProcessCommand(os.Args[1:])
	if commandErr != nil {
		log.Fatal(commandErr) //nolint:gocritic // The log package's writer flushes every line itself.
	}
	if command.showHelp {
		fmt.Println(processUsage)
		return
	}
	if err := godotenv.Load(); err != nil {
		slog.Debug("dotenv_unavailable")
	}

	if command.importSQLite != nil {
		if err := runImportSQLiteCommand(command.importSQLite, os.Stdout); err != nil {
			log.Fatalf("SQLite import failed: %v", err)
		}
		return
	}

	cfg := config.Load()
	if cfg.DebugLogging {
		runtimeLogger.EnableDebug()
	}
	cfg.BundledPostgres = cfg.Edition != config.EditionCloud && strings.TrimSpace(cfg.DatabaseURL) == "" && bundledpg.Available()
	// The diagnostics reporter resolves its decision from environment
	// configuration only, so startup failures (database initialization,
	// migrations) can report without the application database. Reporting
	// defaults to enabled; the operator's environment kill-switch wins.
	diagnosticsReporter := diagnostics.NewReporter(diagnostics.Config{
		Enabled:            cfg.DiagnosticsEnabled,
		EnvDisabled:        cfg.DiagnosticsEnvSet && !cfg.DiagnosticsEnabled,
		ReceiverURL:        cfg.DiagnosticsReceiverURL,
		PublicURL:          cfg.PublicURL,
		DeploymentSecret:   cfg.JWTSecret,
		InstallationIDFile: diagnostics.DefaultInstallationIDFile(),
		Version:            version,
		Revision:           runningBuildRevision(),
		DBDriver:           databaseDriver,
		StorageDriver:      cfg.StorageDriver,
	})
	defer closeDiagnostics(diagnosticsReporter)
	refused := func(service diagnostics.Service) func() {
		return func() { diagnosticsReporter.ServiceRefused(service) }
	}
	cfg.Zernio.Refused = refused(diagnostics.ServiceZernio)
	if command.checkConfig {
		runCheckConfigCommand(cfg, diagnosticsReporter)
		return
	}

	if err := cfg.ValidateEncryptionKeyring(); err != nil {
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	if command.rotateEncryptionKey && cfg.EncryptionKeyID == "" {
		fatalWithDiagnostics(diagnosticsReporter, "rotate-encryption-key requires an explicit OPENPOST_ENCRYPTION_KEY_ID")
	}
	if !cfg.BundledPostgres && strings.TrimSpace(cfg.DatabaseURL) == "" {
		failDatabaseStartup(diagnosticsReporter, "", "db_init", database.ErrDatabaseURLRequired)
	}
	if command.role == processRoleMigrate || command.role == processRoleMaintenance {
		if err := cfg.ValidateRuntime(); err != nil {
			fatalWithDiagnostics(diagnosticsReporter, err)
		}
	}

	instanceBackupPaths := instancebackup.Paths{DataDir: instanceDataDir(cfg.MediaPath), MediaDir: cfg.MediaPath}

	db, closeDatabase := openApplicationDatabase(startupCtx, cfg, command, instanceBackupPaths, diagnosticsReporter)

	if command.role == processRoleMigrate {
		reportMigrationStatus(diagnosticsReporter)
		closeDatabase()
		return
	}

	if command.grantAdminEmail != "" {
		runGrantAdminCommand(db, command.grantAdminEmail, closeDatabase, diagnosticsReporter)
		closeDatabase()
		return
	}

	if command.createAccount != nil {
		runCreateAccountCommand(db, cfg.JWTSecret, command.createAccount, closeDatabase, diagnosticsReporter)
		closeDatabase()
		return
	}

	tokenEncryptor := buildTokenEncryptor(cfg, closeDatabase, diagnosticsReporter)

	if command.rotateEncryptionKey {
		runKeyRotationCommand(db, tokenEncryptor, closeDatabase, diagnosticsReporter)
		closeDatabase()
		return
	}

	instanceSettingsService := instancesettings.NewService(db, tokenEncryptor, cfg)
	aiPromptService := aiprompts.NewService(db, tokenEncryptor)
	if err := instanceSettingsService.ApplyStored(context.Background(), cfg); err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to load administrator-managed instance settings: %v", err)
	}
	instanceSettingsService.CaptureRuntime(cfg)
	if err := cfg.ValidateRuntime(); err != nil {
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	allowedPrivateNetworks, err := cfg.AllowedPrivateNetworks()
	if err != nil {
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	netguard.AllowPrivateNetworks(allowedPrivateNetworks)
	telemetryRecorder, err := telemetry.New(telemetry.Config{
		Enabled:         cfg.TelemetryEnabled,
		ProjectToken:    cfg.PostHogProjectToken,
		Endpoint:        cfg.PostHogAPIHost,
		BrowserEndpoint: cfg.PostHogBrowserHost,
		UIHost:          cfg.PostHogUIHost,
		Environment:     cfg.TelemetryEnvironment,
		Edition:         cfg.Edition,
		Version:         version,
		Revision:        runningBuildRevision(),
	})
	if err != nil {
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	readiness := apiroutes.NewReadiness()
	e := echo.New()
	apimiddleware.UseTrustedProxies(e, cfg.TrustedProxyCIDRs)
	linkConfig := trackedlinks.Config{SharedHost: cfg.LinkSharedHost, CNAME: cfg.LinkCNAME, Hosted: cfg.Edition == config.EditionCloud}
	if command.role.runsWeb() {
		closeLinks, linkErr := trackedlinks.RegisterRedirects(e, db, linkConfig, cfg.LinkCountryDB, cfg.PublicURL, cfg.FrontendURL, cfg.UploadURL, cfg.MediaURL)
		if linkErr != nil {
			fatalWithDiagnostics(diagnosticsReporter, linkErr)
		}
		defer closeLinks()
	}
	e.Server.ReadHeaderTimeout = 15 * time.Second
	e.Server.IdleTimeout = 60 * time.Second
	e.Use(echo.WrapMiddleware(telemetryRecorder.WrapHTTP))
	e.Use(middleware.RequestID())
	e.Use(apimiddleware.RecordClientClosedRequests())
	e.Use(operationallogging.RequestLogger())
	e.Use(middleware.Recover())
	e.Use(capturePanics(telemetryRecorder, diagnosticsReporter))
	e.Use(observeHTTPFailures(telemetryRecorder, diagnosticsReporter))
	e.Use(middleware.Secure())
	e.Use(apimiddleware.PrivateResponsesByDefault())
	e.Use(middleware.CORSWithConfig(middleware.CORSConfig{
		AllowOrigins:     cfg.CORSOrigins,
		AllowMethods:     []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodOptions},
		AllowHeaders:     []string{echo.HeaderOrigin, echo.HeaderContentType, echo.HeaderAuthorization, "MCP-Protocol-Version", "Mcp-Session-Id", "Last-Event-ID", "X-PostHog-Distinct-ID", "X-PostHog-Session-ID", "X-OpenPost-Client"},
		AllowCredentials: true,
	}))
	e.HTTPErrorHandler = handlers.ProblemHTTPErrorHandler(e.DefaultHTTPErrorHandler)
	installTelemetryErrorHandler(e, telemetryRecorder, diagnosticsReporter)

	authService := auth.NewService(cfg.JWTSecret)
	if cfg.ProxyAuthSecret != "" {
		e.Use(proxyauth.NewMiddleware(db, authService, proxyauth.Config{
			SharedSecret:  cfg.ProxyAuthSecret,
			WorkspaceName: cfg.ProxyAuthWorkspaceName,
		}))
	}
	googleIssuer := ""
	if cfg.GoogleAuthClientID != "" {
		googleIssuer = "https://accounts.google.com"
	}
	firstPartyIdentityProviders := []identity.EnvironmentProviderConfig{{
		ID:           identity.GoogleProviderID,
		Source:       "first_party",
		Issuer:       googleIssuer,
		ClientID:     cfg.GoogleAuthClientID,
		ClientSecret: cfg.GoogleAuthClientSecret,
		Name:         "Google",
		Scopes:       []string{"openid", "profile", "email"},
		JITEnabled:   true,
	}}
	feedbackService, err := feedback.NewConfiguredService(db, feedback.Config{
		PublicURL:  cfg.PublicURL,
		Enabled:    cfg.FeedbackEnabled,
		Hosted:     cfg.Edition == config.EditionCloud,
		OwnerInbox: cfg.OwnerUserID != "",
		Recipient:  cfg.FeedbackRecipient,
		SupportURL: cfg.FeedbackSupportURL,
		AppVersion: version,
	}, cfg.FeedbackDestinationURL)
	if err != nil {
		if cfg.Edition == config.EditionCloud {
			fatalfWithDiagnostics(diagnosticsReporter, "feedback destination configuration is invalid: %v", err)
		}
		// Incomplete settings could be saved when feedback defaulted to off.
		// Keep the instance usable without sending reports to another recipient.
		slog.Warn("feedback_disabled", "error", err)
		feedbackService = feedback.NewService(db, feedback.Config{SupportURL: cfg.FeedbackSupportURL, AppVersion: version}, nil)
	}

	feedbackService.ConfigureChat(cfg.FounderDiscordBotToken, cfg.FounderDiscordChannelID, cfg.FounderDiscordUserID)

	identityService := identity.NewService(db, tokenEncryptor, identity.Config{
		OnVerifiedSignup:             feedbackService.EnqueueSignup,
		PublicURL:                    cfg.PublicURL,
		RegistrationsDisabled:        cfg.DisableRegistrations,
		RegistrationsClosedByDefault: cfg.RegistrationsClosedByDefault(),
		RequireExplicitSignup:        cfg.Edition == config.EditionCloud,
		WaitlistEnabled:              cfg.HostedWaitlistEnabled,
		Environment: identity.EnvironmentProviderConfig{
			Issuer:            cfg.OIDCIssuer,
			ClientID:          cfg.OIDCClientID,
			ClientSecret:      cfg.OIDCClientSecret,
			Name:              cfg.OIDCName,
			Scopes:            cfg.OIDCScopes,
			JITEnabled:        cfg.OIDCJITEnabled,
			BootstrapSubjects: cfg.OIDCBootstrapAllowlist,
		},
		FirstParty: firstPartyIdentityProviders,
	})
	if err := identityService.SyncEnvironmentProvider(context.Background()); err != nil {
		slog.Warn("oidc_configuration_unavailable", "error", err)
	}
	if _, err := identityService.ApplyBreakGlassEmails(context.Background(), cfg.OIDCBreakGlassEmails); err != nil {
		slog.Error("sso_recovery_configuration_failed", "error", err)
	}
	apiTokenService := apitokens.NewService(db)
	sessionService := sessions.NewService(db)
	waitlistService := waitlist.NewService(db, cfg.BillingDiscordWebhookURL)
	waitlistService.SetTelemetry(telemetryRecorder)
	billingService := billing.NewService(db, cfg.PaddleWebhookSecret, billing.PaddleConfig{
		APIKey:               cfg.PaddleAPIKey,
		APIBaseURL:           cfg.PaddleAPIBaseURL,
		Environment:          cfg.PaddleEnvironment,
		ClientToken:          cfg.PaddleClientToken,
		AppURL:               cfg.FrontendURL,
		ReturnURL:            cfg.PaddleCheckoutReturnURL,
		DiscordWebhookURL:    cfg.BillingDiscordWebhookURL,
		PurchaseChoiceSecret: cfg.JWTSecret,
		Refused:              refused(diagnostics.ServiceBilling),
		Plans: billing.DefaultPlanCatalog(
			billing.PaddlePriceIDs{Monthly: cfg.PaddleFounderMonthlyPriceID, Annual: cfg.PaddleFounderAnnualPriceID},
			billing.PaddlePriceIDs{Monthly: cfg.PaddleTeamMonthlyPriceID, Annual: cfg.PaddleTeamAnnualPriceID},
			billing.PaddlePriceIDs{Monthly: cfg.PaddleAgencyMonthlyPriceID, Annual: cfg.PaddleAgencyAnnualPriceID},
		),
	})
	billingService.SetTelemetry(telemetryRecorder)
	entitlementService := entitlements.Service(entitlements.NewSelfHostedService())
	if cfg.Edition == config.EditionCloud {
		entitlementService = entitlements.NewSubscriptionService(db, entitlements.NewCloudBootstrapService())
	}
	workspaceaccess.RequirePlans(cfg.Edition == config.EditionCloud)
	authenticator := apimiddleware.NewCompositeServiceWithSessions(authService, apiTokenService, sessionService)
	cliAuthService := cliauth.NewService(db, apiTokenService)
	mcpOAuthService := mcpoauth.NewService(db, apiTokenService)
	externalApplicationService := externalapps.NewService(db, apiTokenService, cfg.PublicURL)
	externalApplicationService.SetDynamicRegistrationEnabled(cfg.OAuthDCR)
	externalWebhookService := externalwebhooks.NewService(db, tokenEncryptor)
	mediaSigner := mediasigner.New(cfg.MediaSigningKey)
	mfaService, err := mfa.NewService("OpenPost", mfa.RelyingPartyConfig{
		Name:    "OpenPost",
		ID:      cfg.WebAuthnRPID,
		Origins: []string{cfg.PublicURL},
	})
	if err != nil {
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	var authMailSender passwordmail.Sender
	switch cfg.EmailProvider {
	case "smtp":
		authMailSender, err = passwordmail.NewSMTPSender(passwordmail.SMTPConfig{
			Refused:    refused(diagnostics.ServiceMail),
			Host:       cfg.SMTPHost,
			Port:       cfg.SMTPPort,
			Username:   cfg.SMTPUsername,
			Password:   cfg.SMTPPassword,
			From:       cfg.EmailFrom,
			TLSMode:    cfg.SMTPTLSMode,
			ServerName: cfg.SMTPServerName,
		})
	case "resend":
		authMailSender, err = passwordmail.NewResendSender(passwordmail.ResendConfig{
			Refused: refused(diagnostics.ServiceMail),
			APIKey:  cfg.ResendAPIKey,
			From:    cfg.EmailFrom,
		})
	case "cloudflare":
		authMailSender, err = passwordmail.NewCloudflareSender(passwordmail.CloudflareConfig{
			Refused:   refused(diagnostics.ServiceMail),
			AccountID: cfg.CloudflareEmailAccountID,
			APIToken:  cfg.CloudflareEmailAPIToken,
			From:      cfg.EmailFrom,
		})
	}
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "authentication email configuration is invalid: %v", err)
	}
	var ownerSender ownermail.Sender
	if sender, ok := authMailSender.(*passwordmail.ResendSender); ok && cfg.OwnerUserID != "" && cfg.Edition == config.EditionCloud && strings.HasPrefix(cfg.PublicURL, "https://") {
		ownerSender = sender
	}
	emailVerificationService := emailverification.NewService(db, emailverification.Config{
		OnVerifiedSignup:      feedbackService.EnqueueSignup,
		Secret:                cfg.JWTSecret,
		PromoteFirstVerified:  true,
		RegistrationsDisabled: cfg.DisableRegistrations,
	})
	emailChangeService := emailchange.NewService(db, emailchange.Config{Secret: cfg.JWTSecret})
	tokenManager := tokenmanager.NewTokenManager(db, tokenEncryptor)
	usageService := usage.NewService(db)
	xMessagingConfig := config.LoadXMessaging()
	publishSvc := publisher.NewService(db, tokenManager)
	publishSvc.SetMediaStateEncryptor(tokenEncryptor)
	publishSvc.SetConnectionPublisher(publishingconnections.NewPublisherResolver(db, tokenEncryptor, cfg.Zernio))
	publishSvc.SetUsage(usageService)
	publishSvc.SetEntitlement(entitlementService)
	publishSvc.SetDisableLinkedInThreadReplies(cfg.DisableLinkedInThreadReplies)
	publishSvc.SetMediaSigner(mediaSigner)
	if cfg.MediaURL != "" && !strings.HasPrefix(cfg.MediaURL, "/") {
		publishSvc.SetPublicMediaURL(cfg.MediaURL)
	}

	mastodonAppService := mastodonapps.NewService(db, tokenEncryptor, mastodonapps.Options{
		RedirectURI: cfg.MastodonRedirectURI,
		Website:     cfg.PublicURL,
	})

	dbProviderApps, err := providerapps.NewService(db, tokenEncryptor).ListActiveAppConfigs(context.Background())
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to load provider app registry from database: %v", err)
	}
	if len(dbProviderApps) > 0 {
		slog.Debug("provider_apps_loaded", "count", len(dbProviderApps))
	}
	// Direct and file-backed environment values are the operator-owned layer
	// and remain authoritative over administrator-managed database fallbacks.
	providerAppConfigs := platform.MergeAppConfigs(dbProviderApps, cfg.ProviderApps...)
	botIngressService := botingress.New(db, []byte("openpost:bot-connection:v1:"+cfg.JWTSecret))
	var telegramConnectionService *telegramservice.Service
	for _, app := range providerAppConfigs {
		app = platform.NormalizeAppConfig(app)
		if app.Provider != "telegram" || app.ConnectionMode != platform.ConnectionModeBot {
			continue
		}
		telegramConnectionService = telegramservice.NewService(
			db,
			telegramservice.NewHTTPBotAPI(app.BotToken, nil),
			app.BotUsername,
			app.WebhookSecret,
		)
		if err := botIngressService.RegisterProcessor("telegram", telegramConnectionService); err != nil {
			fatalWithDiagnostics(diagnosticsReporter, "failed to register Telegram ingress processor")
		}
		break
	}
	providerEnvironment := providerreadiness.ProviderEnvironmentDevelopment
	defaultProviderControl := providerreadiness.RuntimeControlStateEnabled
	managedProviderProduction := cfg.Edition == config.EditionCloud
	enforceProviderCertification := managedProviderProduction && cfg.ProviderCertificationEnforced
	if managedProviderProduction {
		providerEnvironment = providerreadiness.ProviderEnvironmentProduction
	}
	if enforceProviderCertification {
		defaultProviderControl = providerreadiness.RuntimeControlStateUnknown
	}
	providerConfigurationCatalog, err := providerreadiness.NewConfigurationCatalog(
		providerreadiness.RuntimeApps(dbProviderApps, providerreadiness.ConfigurationSourceDatabase, providerEnvironment),
		providerreadiness.OperatorRuntimeApps(cfg.ProviderApps, providerEnvironment),
	)
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to build provider readiness configuration: %v", err)
	}
	providerReadinessService := providerreadiness.NewService(
		providerreadiness.NewRepository(db),
		providerreadiness.ServiceOptions{
			ZernioKeyFingerprint:         cfg.Zernio.Fingerprint(),
			ZernioInstanceFingerprint:    cfg.Zernio.InstanceFingerprint(),
			Configurations:               providerConfigurationCatalog,
			InstanceApps:                 mastodonAppService,
			ManagedProduction:            managedProviderProduction,
			EnforceCertification:         enforceProviderCertification,
			CurrentRevision:              runningBuildRevision(),
			DisabledProviders:            cfg.DisabledProviders,
			DynamicRegistrationProviders: []string{capabilities.ProviderMastodon, capabilities.ProviderPixelfed},
			DefaultControl:               defaultProviderControl,
		},
	)
	if telegramConnectionService != nil {
		telegramConnectionService.SetProviderReadiness(providerReadinessService)
	}
	var retryTelegram bool
	if command.role.runsWeb() && telegramConnectionService != nil && !slices.Contains(cfg.DisabledProviders, capabilities.ProviderTelegram) {
		configureCtx, cancelConfigure := context.WithTimeout(context.Background(), 15*time.Second)
		configureErr := telegramConnectionService.ConfigureWebhook(configureCtx, cfg.PublicURL)
		cancelConfigure()
		if errors.Is(configureErr, telegramservice.ErrProviderUnavailable) {
			slog.Warn("telegram_webhook_pending", "retry_in", "1m")
			retryTelegram = true
		} else if configureErr != nil {
			fatalWithDiagnostics(diagnosticsReporter, "failed to configure Telegram webhook")
		}
	}
	configured, providerEntries, err := platform.BuildAdapterRegistry(providerAppConfigs, platform.RegistryOptions{
		LinkedInAuthMode:              cfg.LinkedInAuthMode,
		DisableLinkedInThreadReplies:  cfg.DisableLinkedInThreadReplies,
		EnableLinkedInOrganizations:   cfg.EnableLinkedInOrganizations,
		EnableLinkedInMemberReads:     cfg.EnableLinkedInMemberReads,
		EnableLinkedInMemberAnalytics: cfg.EnableLinkedInMemberAnalytics,
		DisableFacebookInsights:       !cfg.EnableFacebookInsights,
		DisableTikTokDisplayAPI:       cfg.DisableTikTokDisplayAPI,
		DisableTikTokDirectPost:       cfg.DisableTikTokDirectPost,
		DisableTikTokInboxUpload:      cfg.DisableTikTokInboxUpload,
		XCreditUsed:                   refused(diagnostics.ServiceX),
	})
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to build provider app registry: %v", err)
	}
	providers := platform.NewRegistry(configured, mastodonAppService)
	if telegramConnectionService != nil {
		providers.Telegram = telegramConnectionService
	}
	tokenManager.Adapters = providers
	publishSvc.Adapters = providers
	connectorConfig, err := connectors.LoadConfig(cfg.ConnectorsFile)
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to load connector configuration: %v", err)
	}
	connectorRegistry, err := connectors.NewRegistry(context.Background(), connectorConfig, connectors.RegistryOptions{})
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize connector registry: %v", err)
	}
	connectorStore := connectors.NewStore(db)
	if err := connectorStore.SyncRegistry(context.Background(), connectorRegistry); err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to synchronize connector registry: %v", err)
	}
	for _, entry := range connectorRegistry.All() {
		slog.Debug("connector_loaded", "installation_id", entry.InstallationID, "status", entry.Status)
	}
	publishSvc.SetConnectorRegistry(connectorRegistry, connectorStore)
	if cfg.Edition == config.EditionCloud {
		if _, xEnabled := providers.Configured(usage.ProviderX); xEnabled {
			if err := usageService.SetProviderCostPolicy(oauth2messaging.AddPricing(usage.NewXProviderCostPolicy(
				cfg.XMonthlyBudgetMicrousd,
				cfg.XPostCreateCostMicrousd,
				cfg.XPostCreateWithURLCostMicrousd,
			), xMessagingConfig.MonthlyBudgetMicrousd)); err != nil {
				fatalfWithDiagnostics(diagnosticsReporter, "hosted X provider cost configuration is invalid: %v", err)
			}
			now := time.Now().UTC()
			if err := usageService.ReconcileProviderCosts(context.Background(), now); err != nil {
				fatalfWithDiagnostics(diagnosticsReporter, "failed to reconcile current provider cost counters: %v", err)
			}
			if cfg.ProviderUsageRetentionDays > 0 {
				cutoff := now.AddDate(0, 0, -cfg.ProviderUsageRetentionDays)
				if openPeriod := usage.MonthStart(now); cutoff.After(openPeriod) {
					cutoff = openPeriod
				}
				if _, err := usageService.PruneProviderUsageEvents(context.Background(), cutoff, 1000); err != nil {
					log.Printf("Failed to prune provider usage events: %v", err)
				}
				if _, err := usageService.PruneProviderUsageReservations(context.Background(), cutoff, 1000); err != nil {
					log.Printf("Failed to prune provider usage reservations: %v", err)
				}
			}
		}
	}
	for _, entry := range providerEntries {
		slog.Debug("provider_registered", "provider", entry.Key)
	}
	publishSvc.SetProviderReadiness(providerReadinessService)
	publishSvc.SetTelemetry(telemetryRecorder)

	youtubeProfileService := youtubeprofile.NewService(db, tokenManager, nil)
	youtubeProfileService.Adapters = providers
	analyticsService := analyticsservice.NewService(db, tokenManager)
	analyticsService.Adapters = providers
	analyticsService.SetCursorSigningKey(cfg.JWTSecret)
	analyticsService.SetUsage(usageService)
	analyticsService.SetProviderReadiness(providerReadinessService)
	if telegramConnectionService != nil {
		telegramConnectionService.SetChannelObserver(analyticsService)
	}
	repostService := repostservice.NewService(db, tokenManager)
	repostService.Adapters = providers
	repostService.SetUsage(usageService)
	repostService.SetEntitlement(entitlementService)
	growthService := growthservice.NewService(db, tokenManager, telemetryRecorder)
	growthService.Adapters = providers
	postImportService := postimportservice.NewService(db, tokenManager)
	postImportService.Adapters = providers
	notificationService := notifications.NewService(db, notifications.Options{
		EmailDelivery: authMailSender, Encryptor: tokenEncryptor, PublicURL: cfg.PublicURL,
	})
	tokenManager.SetNotifications(notificationService)
	accountPreflightService := accountpreflightservice.NewService(db, tokenManager, notificationService)
	accountPreflightService.Adapters = providers
	publishRecheckService := publishrecheck.NewService(db, tokenManager, notificationService)
	publishRecheckService.Adapters = providers
	publishSvc.SetNotificationService(notificationService)
	publishSvc.SetRepostScheduler(repostService)
	engagementService := engagementservice.NewService(db, tokenManager, notificationService)
	engagementService.Adapters = providers
	notificationService.AskForNames = engagementService.AskForNames
	engagementService.SetXDailyReadBudget(cfg.XEngagementDailyReadBudget)
	messagingService := messagingservice.NewService(db, tokenManager, notificationService)
	messagingService.Adapters = providers
	if cfg.Edition != config.EditionCloud && xMessagingConfig.MonthlyBudgetMicrousd > 0 {
		if err := usageService.SetProviderCostPolicy(oauth2messaging.AddPricing(usage.ProviderCostPolicy{}, xMessagingConfig.MonthlyBudgetMicrousd)); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "X messaging cost policy is invalid: %v", err)
		}
	}
	xMessagingService := oauth2messaging.NewService(db, tokenEncryptor, oauth2messaging.Config{ClientID: xMessagingConfig.ClientID, ClientSecret: xMessagingConfig.ClientSecret, RedirectURI: xMessagingConfig.RedirectURI, WebhookID: xMessagingConfig.WebhookID, MonthlyBudgetMicrousd: xMessagingConfig.MonthlyBudgetMicrousd, ProviderSpendingLimitConfirmed: xMessagingConfig.ProviderSpendingLimitConfirmed}, usageService)
	messagingService.SetMessagingTokenSource(xMessagingService, oauth2messaging.ErrNotConnected)
	inboxIngress := providerinbox.NewService(db, tokenEncryptor)
	inboxIngress.SetReceiptScheduler(messagingService.ScheduleReceiptDrain)
	xMessagingService.SetReceiptScheduler(messagingService.ScheduleReceiptDrain)
	// The inboxes share only the job: a failure in one never holds back the
	// messages or comments of another.
	drainInbox := func(ctx context.Context) error {
		const (
			drainBatchSize = 100
			maxDrainPasses = 10
		)
		fingerprint := cfg.Zernio.InstanceFingerprint()
		var errs []error
		for pass := 0; pass < maxDrainPasses; pass++ {
			if err := ctx.Err(); err != nil {
				errs = append(errs, err)
				break
			}
			metaCount, metaErr := inboxIngress.ProcessPending(ctx, drainBatchSize, func(applyCtx context.Context, event providerinbox.Event) error {
				return messagingService.ProcessMetaReceipt(applyCtx, event, engagementService.RefreshFromWebhook)
			})
			xCount, xErr := xMessagingService.Drain(ctx, func(applyCtx context.Context, accountID string, batch platform.FetchMessagesResult) error {
				return messagingService.ApplyProviderEvents(applyCtx, accountID, platform.FetchMessageEventsResult{Conversations: batch.Conversations})
			}, drainBatchSize)
			var zernioCount int
			var zernioErr error
			if fingerprint != "" {
				zernioCount, zernioErr = inboxIngress.ProcessPendingZernio(ctx, fingerprint, drainBatchSize, func(applyCtx context.Context, event providerinbox.ZernioEvent) error {
					return engagementService.ApplyZernioWebhookEvent(applyCtx, event.AccountID, event.Payload)
				})
			}
			errs = append(errs, metaErr, xErr, zernioErr)
			if metaCount < drainBatchSize && xCount < drainBatchSize && zernioCount < drainBatchSize {
				break
			}
		}
		return errors.Join(errs...)
	}
	messagingService.SetReceiptDrainer(drainInbox)
	if x, ok := configured[usage.ProviderX].(*platform.XAdapter); ok {
		x.SetMessagingQuotaGate(xMessagingService)
	}
	mediaSnapshotMu := &sync.RWMutex{}
	storage, err := mediastore.New(context.Background(), mediastore.Config{
		Refused:         refused(diagnostics.ServiceStorage),
		Driver:          cfg.StorageDriver,
		LocalPath:       cfg.MediaPath,
		LocalSnapshotMu: mediaSnapshotMu,
		BaseURL:         cfg.MediaURL,
		S3: mediastore.S3Config{
			Endpoint:        cfg.S3Endpoint,
			Region:          cfg.S3Region,
			Bucket:          cfg.S3Bucket,
			AccessKeyID:     cfg.S3AccessKeyID,
			SecretAccessKey: cfg.S3SecretAccessKey,
			PublicBaseURL:   cfg.S3PublicBaseURL,
			ForcePathStyle:  cfg.S3ForcePathStyle,
		},
	})
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize media storage: %v", err)
	}
	publishSvc.SetStorage(storage)
	youtubeProfileService.SetAvatarCache(accountavatar.New(storage))
	publicMediaVerifier := publicurl.NewMediaVerifier(cfg.MediaURL, storage, mediaSigner)
	videoProcessingService := videoprocessing.NewService(db, storage, mediaanalysis.FFmpegAnalyzer{})
	mediaHandler := handlers.NewMediaHandler(db, storage, authService, authenticator, mediaSigner)
	mediaHandler.SetEntitlement(entitlementService)
	mediaHandler.SetPublicMediaVerifier(publicMediaVerifier)
	mediaHandler.SetVideoProcessor(videoProcessingService)
	profileHandler := handlers.NewProfileHandler(db, authenticator, storage)

	aiAccount := ai.Account{Refused: refused(diagnostics.ServiceAI)}
	var allowance *aiusage.Allowance
	if cfg.Edition == config.EditionCloud {
		allowance = aiusage.NewAllowance(db, notificationService)
		aiAccount.Meter = allowance
	}
	var imageGenerator ai.Client
	var decisionGenerator interface {
		ai.Decider
		ai.Evaluator
	}
	var contentGenerator ai.Client
	if cfg.OpenAIAPIKey != "" {
		contentGenerator, err = aiAccount.Client(ai.NewOpenAI(cfg.OpenAIAPIKey, contentAIRequestTimeout))
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize OpenAI: %v", err)
		}
		imageGenerator = contentGenerator
		if cfg.DecisionAIEnabled {
			decisionGenerator = contentGenerator
		}
		log.Print("Direct OpenAI enabled for writing, editor chat and images")
	} else if cfg.AIAPIKey != "" {
		imageConfig, contentConfig := openRouterConfigs(cfg)
		imageGenerator, err = aiAccount.Client(ai.NewOpenRouter(imageConfig))
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize OpenRouter image generator: %v", err)
		}
		contentGenerator, err = aiAccount.Client(ai.NewOpenRouter(contentConfig))
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize OpenRouter text generator: %v", err)
		}
		if decisionConfig, enabled := openRouterDecisionConfig(cfg); enabled {
			decisions, err := aiAccount.Client(ai.NewOpenRouter(decisionConfig))
			if err != nil {
				fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize AI decisions: %v", err)
			}
			decisionGenerator = decisions
			log.Printf(
				"AI decisions enabled with model %s provider %s zero_data_retention=%t",
				cfg.EffectiveDecisionModel(),
				decisionConfig.Provider,
				decisionConfig.RequireZDR,
			)
		}
	}

	evaluator, _ := decisionGenerator.(ai.Evaluator)
	if evaluator != nil {
		engagementService.SetCommentTriage(evaluator, cfg.EffectiveDecisionModel())
	}
	contentChecks := contentreview.Checker{Evaluator: evaluator, Model: cfg.EffectiveDecisionModel(), Usage: aiusage.NewService(db)}
	freshness := contentfreshness.NewService(db, evaluator, cfg.EffectiveDecisionModel())
	analyticsService.SetFreshness(freshness)
	repostService.SetFreshness(freshness)
	usage := aiusage.NewService(db)
	var imageCaptioner imagecaption.Captioner
	var postBuilder postgeneration.Builder
	if imageGenerator != nil {
		imageCaptioner, err = imagecaption.New(usage.Track(imageGenerator, "alt_text"), cfg.ImageCaptionModel)
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize automatic image captioning: %v", err)
		}
		if cfg.OpenAIAPIKey == "" {
			log.Printf(
				"Automatic image captioning enabled with model %s provider %s zero_data_retention=%t",
				cfg.ImageCaptionModel,
				cfg.ImageCaptionProvider,
				cfg.ImageCaptionRequireZDR,
			)
		}
	}
	if contentGenerator != nil {
		posts, err := postgeneration.New(usage.Track(contentGenerator, "post_draft"), cfg.TextGenerationModel, aiPromptService)
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize AI post builder: %v", err)
		}
		posts.SetContentReview(contentChecks)
		posts.SetUsage(aiusage.NewService(db))
		postBuilder = posts
		if cfg.OpenAIAPIKey == "" {
			log.Printf(
				"AI post builder enabled with model %s provider %s zero_data_retention=%t",
				cfg.TextGenerationModel,
				cfg.ContentAIProvider,
				cfg.ContentAIRequireZDR,
			)
		}
	}

	websiteLoader, err := sourcecontext.New(sourcecontext.Config{})
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize website loader: %v", err)
	}
	websiteReader := websitestart.New(db, websiteLoader, contentGenerator, cfg.TextGenerationModel)

	repurposeSuggestions := repurpose.New(db, contentGenerator, cfg.TextGenerationModel)
	var imageProvider ai.ImageProvider
	if cfg.FalAPIKey != "" {
		imageProvider = aiAccount.QueuedImages(ai.NewFalImages(cfg.FalAPIKey))
	}
	imageGeneration := imagegeneration.New(db, imageProvider, storage, mediaHandler)
	if cfg.OpenAIAPIKey != "" {
		imageGeneration.SetOpenAI(aiAccount.DirectImages(ai.NewOpenAIImages(cfg.OpenAIAPIKey)))
	}
	imageGeneration.SetNotifier(notificationService)
	var publicSourceLoader sourcecontext.Loader
	var publicationBuilderApplication *publicationbuilder.Application
	var publicationBuilderService *publicationbuilder.Service
	var publicationDiscoveryService publicationdiscovery.Discoverer
	if contentGenerator != nil {
		publicSourceLoader, err = sourcecontext.New(sourcecontext.Config{})
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize public source loader: %v", err)
		}
		publicationBuilderService, err = publicationbuilder.New(usage.Track(contentGenerator, "post_builder"), publicationbuilder.Config{Model: cfg.TextGenerationModel, Timeout: publicationBuilderTimeout, Decisions: contentChecks})
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize publication builder: %v", err)
		}
		publicationBuilderApplication, err = publicationbuilder.NewApplication(
			db,
			publicationBuilderService,
			publicationbuilder.ApplicationConfig{
				Telemetry:    telemetryRecorder,
				Model:        cfg.TextGenerationModel,
				SourceLoader: publicSourceLoader,
				AssetLoader:  publicationbuilder.NewMediaAssetLoader(db, storage),
				Notifier:     notificationService,
			},
		)
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize durable publication builder: %v", err)
		}
		publicationDiscoveryService, err = publicationdiscovery.New(usage.Track(contentGenerator, "ideate"), publicationdiscovery.Config{
			Model:        cfg.TextGenerationModel,
			SourceLoader: publicSourceLoader,
		})
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize publication discovery: %v", err)
		}
	}

	planningRuns := planningruns.New(db)
	planningRuns.SetNotifier(notificationService)
	if publicationBuilderService != nil {
		planningRuns.Register(planningruns.KindAngles, publicationbuilder.AnglePlanExecutor(publicationBuilderApplication, publicationBuilderService), "AI directions could not be created. Try again.")
	}
	if publicationDiscoveryService != nil {
		planningRuns.Register(planningruns.KindDiscovery, publicationdiscovery.RunExecutor(publicationDiscoveryService), "Publication discovery failed.")
	}

	var memeProvider memes.Provider
	var memeSuggester memegeneration.Suggester
	if cfg.MemeGeneratorEnabled {
		memeProvider, err = memes.NewBuiltinProvider()
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize built-in meme catalog: %v", err)
		}
		if contentGenerator != nil {
			memeService, err := memegeneration.New(usage.Track(contentGenerator, "meme"), cfg.MemeGenerationModel)
			if err != nil {
				fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize AI meme suggestions: %v", err)
			}
			memeService.SetTemplateProvider(memeProvider)
			memeService.SetContentReview(contentChecks)
			memeSuggester = memeService
			log.Printf("AI meme suggestions enabled with model %s", cfg.MemeGenerationModel)
		}
		log.Printf("Meme generator enabled with renderer %s", memeProvider.Key())
	}

	if publicationBuilderService != nil {
		publicationBuilderService.SetMemeProvider(memeProvider)
	}
	// One renderer serves editor previews, exports and headless build commits.
	templateRenderer := handlers.NewScreenshotTemplateRenderer(db, storage, mediaHandler)
	if publicationBuilderApplication != nil {
		publicationBuilderApplication.SetVisualRenderer(templateRenderer)
	}

	organizationOwnershipService := organizationownership.NewService(db, notificationService, identityService)
	workflowService := workflows.NewService(db, nil, tokenEncryptor)
	workflowService.SetTelemetry(telemetryRecorder)
	workflowService.SetAI(contentGenerator, cfg.TextGenerationModel)
	monthlyCalls := cfg.WorkflowsAIMonthlyCalls
	if allowance != nil {
		monthlyCalls = 0
	}
	workflowService.SetAILimits(cfg.WorkflowsAIEnabled, monthlyCalls)
	workflowService.SetDecisionAI(decisionGenerator, cfg.EffectiveDecisionModel())
	features := accountfeatures.NewService(db, providers, &accountfeatures.EntitlementPlanPolicy{Entitlements: entitlementService})
	connectionFeatures := publishingconnections.NewFeatureResolver(db, tokenEncryptor, cfg.Zernio)
	features.ConnectionFeatures = connectionFeatures
	analyticsService.ConnectionFeatures = connectionFeatures
	engagementService.ConnectionFeatures = connectionFeatures
	messagingService.ConnectionFeatures = connectionFeatures
	analyticsService.SetFeatureGate(features)
	messagingService.SetFeatureGate(features)
	engagementService.SetFeatureGate(features)
	growthService.SetFeatureGate(features)

	linkConfig.Plans = entitlementService
	linkConfig.StopSharedIssuance = cfg.LinkStopIssuance
	publicationDeps := apiroutes.RouteDeps{
		MediaSigner:          mediaSigner,
		PublicationPreflight: publicationpreflight.New(db, decisionGenerator, cfg.EffectiveDecisionModel()),
		TokenEncryptor:       tokenEncryptor, Zernio: cfg.Zernio,
		TrackedLinks: linkConfig,
		DB:           db, Authenticator: authenticator, Entitlement: entitlementService,
		MediaStorage: storage, Providers: providers, TokenSource: tokenManager,
		PublicMediaVerifier: publicMediaVerifier, ConnectorRegistry: connectorRegistry, ConnectorStore: connectorStore,
		RepostService: repostService, ProviderReadinessService: providerReadinessService,
		Telemetry: telemetryRecorder, NotificationService: notificationService,
		PublicationBuilder: publicationBuilderApplication, PlanningRuns: planningRuns,
		WorkflowService: workflowService, AnalyticsService: analyticsService, EngagementService: engagementService,
	}
	publicationHandlers := apiroutes.NewPublicationHandlers(publicationDeps)
	publicationHandlers.WireWorkflowActions(publicationDeps)
	crosspostService := crossposts.NewService(crossposts.Config{
		DB: db, Adapters: providers, Connections: connectionFeatures, Tokens: tokenManager,
		Costs: usageService, Notifications: notificationService,
	})
	publicationHandlers.WireCrossposts(crosspostService, mediaHandler)

	var worker *queue.BackgroundWorker
	var laneWorkers inboxWorkers
	var discordPresenceService *discordpresence.Service
	if command.role.runsWorker() {
		for _, app := range providerAppConfigs {
			app = platform.NormalizeAppConfig(app)
			if app.Provider != capabilities.ProviderDiscord || app.ConnectionMode != platform.ConnectionModeBot || app.BotToken == "" || slices.Contains(cfg.DisabledProviders, capabilities.ProviderDiscord) {
				continue
			}
			discordPresenceService, err = discordpresence.NewService(app.BotToken, discordpresence.Options{
				StreamURL: cfg.DiscordPresenceStreamURL,
			})
			if err != nil {
				fatalfWithDiagnostics(diagnosticsReporter, "Discord presence configuration is invalid: %v", err)
			}
			break
		}
		workerServices := queue.Services{
			TrackedLinks: linkConfig,
			Publisher:    publishSvc, Tokens: tokenManager, Storage: storage,
			Workflows: workflowService, Crossposts: crosspostService, Feedback: feedbackService, Analytics: analyticsService,
			// Every worker validates the complete lane. Without a sender, queued mail fails closed.
			OwnerMail:      ownermail.New(ownerSender, db, cfg.PublicURL),
			OwnerIssues:    ownerissues.NewAutomation(db, cfg.Edition, cfg.OwnerUserID, evaluator, cfg.EffectiveDecisionModel()),
			YouTubeProfile: youtubeProfileService, Billing: billingService, Waitlist: waitlistService,
			BotIngress: botIngressService, Engagement: engagementService, Messaging: messagingService,
			Notifications: notificationService, OrganizationOwnership: organizationOwnershipService,
			Reposts: repostService, Video: videoProcessingService, Growth: growthService,
			PublicationBuilder: publicationBuilderApplication, RepurposeSuggestions: repurposeSuggestions,
			PlanningRuns: planningRuns, ImageGeneration: imageGeneration, PostImports: postImportService,
			AccountPreflight: accountPreflightService, ExternalWebhooks: externalWebhookService, PublishRecheck: publishRecheckService,
			Telemetry: telemetryRecorder, Diagnostics: diagnosticsReporter,
		}
		// Each worker runs its lane's jobs one at a time; the registry says how
		// many workers a lane has.
		for _, lane := range jobregistry.Lanes() {
			services := workerServices
			if lane.Lane == jobregistry.LaneInboxCollection || lane.Lane == jobregistry.LaneInboxSend {
				services.Telemetry, services.Diagnostics = nil, nil
			}
			for range lane.Workers {
				laneWorker := queue.NewWorker(db, newWorkerID(), queue.IdleSafetyPoll, services)
				laneWorker.SetLane(lane.Lane)
				if lane.Lane == jobregistry.LaneGeneral {
					worker = laneWorker
				} else {
					laneWorkers = append(laneWorkers, laneWorker)
				}
			}
		}
		for _, laneWorker := range append(inboxWorkers{worker}, laneWorkers...) {
			if err := laneWorker.ValidateExecutors(); err != nil {
				fatalWithDiagnostics(diagnosticsReporter, err)
			}
		}
		if err := trackedlinks.Schedule(context.Background(), db); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule link analytics: %v", err)
		}
		if err := workflowService.ScheduleSweep(context.Background(), time.Now().UTC()); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule workflows: %v", err)
		}
		if err := crosspostService.Schedule(context.Background()); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule copies of new posts: %v", err)
		}
		if err := videoProcessingService.EnqueuePendingAnalysis(context.Background()); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule pending video analysis: %v", err)
		}
		if err := youtubeProfileService.ScheduleSweep(context.Background(), time.Now().UTC()); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule YouTube profile refresh: %v", err)
		}
		if err := analyticsService.ScheduleSweep(context.Background(), time.Now().UTC()); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule analytics collection: %v", err)
		}
		if err := engagementService.ScheduleSweep(context.Background(), time.Now().UTC()); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule engagement collection: %v", err)
		}
		if err := messagingService.ScheduleSweep(context.Background(), time.Now().UTC()); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule messaging collection: %v", err)
		}
		if err := repostService.ScheduleSweep(context.Background(), time.Now().UTC()); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule repost automation: %v", err)
		}
		if err := accountPreflightService.Schedule(context.Background(), time.Now().UTC()); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to schedule upcoming account checks: %v", err)
		}
		// Correcting old records is no reason to keep a server from starting.
		if err := publishRecheckService.Schedule(context.Background()); err != nil {
			slog.Warn("instagram_recheck_schedule_failed", "error", err)
		}
	}

	defer closeDatabase()
	defer startNotificationListener(cfg.DatabaseURL, string(command.role), db)()
	apiroutes.InstallProblemDetails()
	if command.role.runsWeb() {
		apiGroup := e.Group("/api/v1")
		humaConfig := apiroutes.OpenAPIConfig("1.0.0")
		api := humaecho.NewV4WithGroup(e, apiGroup, humaConfig)
		instanceBackupHandler := handlers.NewInstanceBackupHandler(db, authenticator, handlers.InstanceBackupConfig{
			Paths:           instanceBackupPaths,
			MediaSnapshotMu: mediaSnapshotMu,
			AppVersion:      version,
			StorageDriver:   cfg.StorageDriver,
			EncryptionKey:   cfg.EncryptionKey,
			ProcessRole:     string(command.role),
			Restart: func() {
				if process, err := os.FindProcess(os.Getpid()); err == nil {
					_ = process.Signal(syscall.SIGTERM)
				}
			},
		})
		billingHandler := handlers.NewBillingHandler(billingService, db, authenticator)
		billingHandler.SetUsage(usageService)
		billingHandler.SetAIAllowance(allowance)
		billingHandler.SetTelemetry(telemetryRecorder)
		invitationDeliveryService := workspaceteam.NewService(db, entitlementService, notificationService)
		if err := registerE2EDeliveryProjection(e, db, authenticator, cfg.AppE2EDeliveryProjection); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to configure E2E delivery projection: %v", err)
		}

		mcpHandler := handlers.NewMCPHandler(db, authenticator, entitlementService)
		mcpHandler.SetRateLimiter(ratelimit.NewShared(db), 0, 0)
		mcpHandler.SetToolMode(cfg.MCPMode)
		mcpHandler.SetServerVersion(version)
		mcpHandler.SetMediaStorage(storage)
		mcpHandler.SetMediaHandler(mediaHandler)
		mcpHandler.SetPublicMediaVerifier(publicMediaVerifier)
		mcpHandler.SetPublicURL(cfg.PublicURL)
		mcpHandler.SetUploadURL(cfg.UploadURL)
		mcpHandler.SetAllowedOrigins(cfg.CORSOrigins)
		mcpHandler.SetAdapters(providers)
		mcpHandler.SetProviderReadiness(providerReadinessService)
		mcpHandler.SetTokenEncryptor(tokenEncryptor)
		mcpHandler.SetTokenSource(tokenManager)
		mcpHandler.SetConnectionFeatures(connectionFeatures)
		mcpHandler.SetEngagementService(engagementService)
		mcpHandler.SetFeatureGate(features)
		mcpOAuthHandler := handlers.NewMCPOAuthHandler(mcpOAuthService, authenticator, cfg.PublicURL)
		mcpOAuthHandler.SetIdentityService(identityService)
		mcpOAuthHandler.SetExternalApplicationService(externalApplicationService)
		plainRoutes{
			openAPI: api.OpenAPI, inbox: inboxIngress, providerApps: providerAppConfigs,
			zernioSecret: cfg.ZernioWebhookSecret, zernioFingerprint: cfg.Zernio.InstanceFingerprint(),
			xMessaging: handlers.NewXMessagingHandler(authenticator, xMessagingService),
			telegram:   telegramConnectionService, botIngress: botIngressService,
			media: mediaHandler, instanceBackup: instanceBackupHandler, profile: profileHandler, billing: billingHandler,
			emailDelivery: handlers.NewEmailDeliveryWebhookHandler(invitationDeliveryService, cfg.EmailDeliveryWebhookSecret),
			discovery:     handlers.NewPublicDiscoveryHandler(cfg.PublicURL, version),
			mcp:           mcpHandler, mcpOAuth: mcpOAuthHandler,
		}.register(e)
		updateChecksEnabled := cfg.Edition == config.EditionSelfHost && cfg.UpdateCheckEnabled
		updateChecksDisabledReason := ""
		if cfg.Edition != config.EditionSelfHost {
			updateChecksDisabledReason = "managed_edition"
		} else if !cfg.UpdateCheckEnabled {
			updateChecksDisabledReason = "configuration"
		}
		updateStatusService := updatestatus.NewService(updatestatus.Options{
			Enabled:        updateChecksEnabled,
			DisabledReason: updateChecksDisabledReason,
			RunningVersion: version,
			RunningBuild:   runningBuildRevision(),
		})
		githubStarsService := githubstars.NewService(githubstars.Options{})
		var registrationWaitlist *waitlist.Service
		if cfg.HostedWaitlistEnabled {
			waitlistService.SetSignupLinkHash(cfg.HostedSignupLinkHash)
			registrationWaitlist = waitlistService
		}
		apiroutes.RegisterHumaRoutes(api, apiroutes.RouteDeps{
			PublicationHandlers:       publicationHandlers,
			AccountFeatures:           features,
			WaitlistService:           registrationWaitlist,
			DB:                        db,
			WorkflowService:           workflowService,
			CrosspostService:          crosspostService,
			Readiness:                 readiness,
			AuthService:               authService,
			Authenticator:             authenticator,
			SessionService:            sessionService,
			APITokenService:           apiTokenService,
			CLIAuthService:            cliAuthService,
			MCPOAuthService:           mcpOAuthService,
			ExternalApps:              externalApplicationService,
			ExternalWebhooks:          externalWebhookService,
			BillingService:            billingService,
			BotIngressService:         botIngressService,
			TelegramService:           telegramConnectionService,
			MediaStorage:              storage,
			MediaSigner:               mediaSigner,
			ImageCaptioner:            imageCaptioner,
			MemeProvider:              memeProvider,
			MemeSuggester:             memeSuggester,
			PostBuilder:               postBuilder,
			WebsiteReader:             websiteReader,
			EditorAgentGenerator:      contentGenerator,
			EditorAgentModel:          cfg.EditorAgentModel,
			ContentBuilderEnabled:     publicationBuilderApplication != nil,
			ContentDiscoveryEnabled:   publicationDiscoveryService != nil,
			PublicationBuilder:        publicationBuilderApplication,
			RepurposeSuggestions:      repurposeSuggestions,
			ImageGeneration:           imageGeneration,
			PlanningRuns:              planningRuns,
			PublicationDiscovery:      publicationDiscoveryService,
			Entitlement:               entitlementService,
			TokenEncryptor:            tokenEncryptor,
			TokenSource:               tokenManager,
			MFAService:                mfaService,
			PasswordResetSender:       authMailSender,
			EmailVerificationSender:   authMailSender,
			IdentityEmailSender:       authMailSender,
			EmailVerificationService:  emailVerificationService,
			EmailChangeService:        emailChangeService,
			EmailVerificationRequired: cfg.EmailVerificationRequired,
			PurchaseChoiceRequired:    cfg.Edition == config.EditionCloud || cfg.AppE2EHostedSignup,
			PublicProfilesEnabled:     cfg.PublicProfilesEnabled,
			OwnerPostHogSecret:        cfg.OwnerPostHogSecret,
			OwnerEmailEnabled:         ownerSender != nil,
			OwnerEvaluator:            evaluator,
			OwnerModel:                cfg.EffectiveDecisionModel(),
			AccountPolicy: handlers.AccountPolicy{
				OwnerUserID:    cfg.OwnerUserID,
				Required:       cfg.LegalAcceptanceRequired,
				TermsURL:       cfg.TermsURL,
				PrivacyURL:     cfg.PrivacyURL,
				TermsVersion:   cfg.TermsVersion,
				PrivacyVersion: cfg.PrivacyVersion,
				SupportEmail:   cfg.SupportEmail,
			},
			Providers:                    providers,
			ConnectionFeatures:           connectionFeatures,
			ProviderApps:                 cfg.ProviderApps,
			ProviderReadinessService:     providerReadinessService,
			ConnectorRegistry:            connectorRegistry,
			ConnectorStore:               connectorStore,
			TrackedLinks:                 linkConfig,
			FrontendURL:                  cfg.FrontendURL,
			PublicURL:                    cfg.PublicURL,
			DisableRegistrations:         cfg.DisableRegistrations,
			DisableLinkedInThreadReplies: cfg.DisableLinkedInThreadReplies,
			ImageEditorEnabled:           cfg.ImageEditorEnabled,
			ImageEditorModelBaseURL:      cfg.ImageEditorModelBaseURL,
			StockMediaEnabled:            cfg.StockMediaEnabled,
			PexelsAPIKey:                 cfg.PexelsAPIKey,
			UnsplashAccessKey:            cfg.UnsplashAccessKey,
			StockRequestLimits: handlers.StockRequestLimits{
				PexelsPerHour: cfg.PexelsRequestsPerHour, PexelsPerMonth: cfg.PexelsRequestsPerMonth, UnsplashPerHour: cfg.UnsplashRequestsPerHour,
			},
			PixabayAPIKey:                cfg.PixabayAPIKey,
			FeedbackService:              feedbackService,
			IdentityService:              identityService,
			InstanceSettingsService:      instanceSettingsService,
			AIPromptService:              aiPromptService,
			AnalyticsService:             analyticsService,
			PostImportService:            postImportService,
			MessagingService:             messagingService,
			XMessagingService:            xMessagingService,
			EngagementService:            engagementService,
			RepostService:                repostService,
			GrowthService:                growthService,
			NotificationService:          notificationService,
			OrganizationOwnershipService: organizationOwnershipService,
			UpdateStatusService:          updateStatusService,
			GitHubStarsService:           githubStarsService,
			AppVersion:                   version,
			AppRevision:                  runningBuildRevision(),
			Edition:                      cfg.Edition,
			Zernio:                       cfg.Zernio,
			Telemetry:                    telemetryRecorder,
			DiagnosticsReporter:          diagnosticsReporter,
			DiagnosticsIngester:          newDiagnosticsIngester(cfg, db, authMailSender),
			MediaHandler:                 mediaHandler,
			TemplateRenderer:             templateRenderer,
			PublicMediaVerifier:          publicMediaVerifier,
			ProfileHandler:               profileHandler,
			BillingHandler:               billingHandler,
			MCPOAuthHandler:              mcpOAuthHandler,
			MCPHandler:                   mcpHandler,
		})
		apiroutes.FinalizeOpenAPIContract(api)

		RegisterSpaRoutes(e, db, cfg.PublicURL, cfg.Edition == config.EditionCloud, cfg.PublicProfilesEnabled, newRecentPages(cfg.RecentPagesPath))
	}

	workerCtx, cancelWorker := context.WithCancel(context.Background())
	defer cancelWorker()
	if retryTelegram {
		go retryTelegramWebhook(workerCtx, cfg.PublicURL, telegramConnectionService.ConfigureWebhook)
	}
	var inboxBackground *inboxProcess
	if worker != nil {
		go worker.Start(workerCtx)
		for _, laneWorker := range laneWorkers {
			go laneWorker.Start(workerCtx)
		}
		inboxBackground = startInboxProcess(workerCtx, append(inboxWorkers{worker}, laneWorkers...), messagingService.RunCollector, func(ctx context.Context) { messagingService.RunTransports(ctx, inboxIngress) }, func(ctx context.Context) {
			runInboxMaintenance(ctx, db, inboxIngress, messagingService.ScheduleReceiptDrain, cfg.Zernio.InstanceFingerprint() != "")
		})
		if discordPresenceService != nil {
			discordPresenceService.Start(workerCtx)
		}
		slog.Info("workers_starting", "role", command.role)
	}

	var serverErrCh <-chan error
	if command.role.runsWeb() {
		address := listenAddress(cfg.Port)
		slog.Info("http_starting", "address", address)
		slog.Debug("openapi_available", "port", cfg.Port)
		serverErrors := make(chan error, 1)
		serverErrCh = serverErrors
		go func() {
			serverErrors <- serveHTTP(e, address)
		}()
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(sigCh)

	var runtimeErr error
	select {
	case sig := <-sigCh:
		slog.Info("process_draining", "role", command.role, "signal", sig)
	case err := <-serverErrCh:
		if err != nil && err != http.ErrServerClosed {
			runtimeErr = err
		}
	}

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), processShutdownTimeout)
	defer shutdownCancel()
	var forceWorkerCancellation *time.Timer
	if worker != nil {
		forceWorkerCancellation = time.AfterFunc(processShutdownTimeout-workerCancellationReserve, cancelWorker)
		defer forceWorkerCancellation.Stop()
	}
	var webRuntime webProcess
	if command.role.runsWeb() {
		webRuntime = e
	}
	var workerRuntime workerProcess
	if worker != nil {
		workerRuntime = inboxBackground
	}
	for _, err := range drainRuntime(shutdownCtx, readiness, webRuntime, workerRuntime) {
		if errors.Is(err, context.DeadlineExceeded) {
			slog.Warn("process_drain_timeout", "role", command.role, "timeout", processShutdownTimeout.String())
		} else {
			slog.Error("process_drain_failed", "role", command.role, "error", err)
		}
	}
	cancelWorker()
	closeTelemetry(telemetryRecorder)
	if runtimeErr != nil {
		slog.Error("http_server_failed", "error", runtimeErr)
		return
	}
	slog.Info("process_stopped", "role", command.role)
}

// Registration is idempotent. A temporarily unavailable readiness check
// must not leave the bot waiting for the next process restart.
func retryTelegramWebhook(ctx context.Context, publicURL string, configure func(context.Context, string) error) {
	for delay := time.Minute; ; delay = min(delay*2, 30*time.Minute) {
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		attempt, cancel := context.WithTimeout(ctx, 15*time.Second)
		err := configure(attempt, publicURL)
		cancel()
		switch {
		case ctx.Err() != nil:
			return
		case err == nil:
			slog.Info("telegram_webhook_registered")
			return
		case !errors.Is(err, telegramservice.ErrProviderUnavailable):
			slog.Error("telegram_webhook_registration_failed")
			return
		}
	}
}

func runCheckConfigCommand(cfg *config.Config, diagnosticsReporter *diagnostics.Reporter) {
	if err := cfg.ValidateRuntime(); err != nil {
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	if err := cfg.ValidateConfiguredSecrets(); err != nil {
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	if err := json.NewEncoder(os.Stdout).Encode(map[string]string{
		"status":          "ok",
		"edition":         cfg.Edition,
		"database_driver": databaseDriver,
		"storage_driver":  cfg.StorageDriver,
	}); err != nil {
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
}

// instanceDataDir is the folder that holds media, the bundled PostgreSQL and
// backup working folders: /data in the container image.
func instanceDataDir(mediaPath string) string {
	return filepath.Dir(bundledpg.DataDir(mediaPath))
}

func openApplicationDatabase(ctx context.Context, cfg *config.Config, command processCommand, backupPaths instancebackup.Paths, reporter *diagnostics.Reporter) (*bun.DB, func()) {
	if cfg.BundledPostgres {
		server, err := bundledpg.Start(ctx, bundledpg.DataDir(cfg.MediaPath), log.Printf)
		if err != nil {
			failDatabaseStartup(reporter, "bundled PostgreSQL", "db_init.bundled", err)
		}
		bundledPostgres = server
		cfg.DatabaseURL = server.URL()
	}
	db, address, err := database.OpenReady(ctx, cfg.DatabaseURL, string(command.role))
	if cfg.BundledPostgres {
		address = "bundled PostgreSQL"
	}
	if err != nil {
		failDatabaseStartup(reporter, address, "db_init", err)
	}
	closeDatabase := func() {
		if closeErr := db.Close(); closeErr != nil {
			slog.Warn("database_close_failed", "error", closeErr)
		}
		stopBundledPostgres()
	}
	if err := prepareApplicationDatabase(ctx, db, cfg, command.role, backupPaths); err != nil {
		closeDatabase()
		var stageErr startupStageError
		if errors.As(err, &stageErr) {
			failDatabaseStartup(reporter, address, stageErr.stage, err)
		}
		if database.ErrorCode(err) != "" {
			failDatabaseStartup(reporter, address, "db_init", err)
		}
		fatalWithDiagnostics(reporter, err)
	}
	return db, closeDatabase
}

func failDatabaseStartup(reporter *diagnostics.Reporter, address, stage string, err error) {
	operation := diagnostics.DatabaseStartupOperation(stage, err)
	reporter.ReportStartupFailureSync(operation)
	title, action, _ := diagnostics.StartupAdvice(operation)
	// Retain local repair details such as affected rows and whether a SQLite
	// import committed. Connection errors can contain credentials and names.
	if stage != "db_init" {
		log.Print(err)
	}
	if address != "" {
		log.Printf("Database at %q (%s)", address, operation)
	}
	fatalWithDiagnostics(reporter, title, ". ", action, " See OpenPost does not start at https://openpo.st/docs/self-hosting/startup")
}

// startupStageError marks a start-up failure that diagnostics report under
// stage.
type startupStageError struct {
	stage string
	err   error
}

func (e startupStageError) Error() string { return e.err.Error() }
func (e startupStageError) Unwrap() error { return e.err }

// prepareApplicationDatabase brings the database to the state role needs:
// secrets resolved, a staged restore applied, a pending v7 SQLite file
// imported and migrations run, or the schema verified for roles that do not
// migrate.
func prepareApplicationDatabase(ctx context.Context, db *bun.DB, cfg *config.Config, role processRole, backupPaths instancebackup.Paths) error {
	pendingImport := false
	if role.autoMigrates() {
		var err error
		if pendingImport, err = sqliteimport.Pending(ctx, cfg.V7SQLiteImportPath, cfg.DatabaseURL); err != nil {
			return startupStageError{"db_migrate.sqlite_inspect", fmt.Errorf("v7 SQLite import check failed; the SQLite file was left untouched: %w", err)}
		}
	}
	// The migrate role needs no secrets unless it imports v7 data; every
	// other process resolves them before a staged restore compares key
	// fingerprints.
	needsSecrets := role != processRoleMigrate || pendingImport
	var secrets config.SecretResolution
	if needsSecrets {
		var err error
		if secrets, err = resolveInstanceSecrets(ctx, db, cfg, backupPaths.DataDir); err != nil {
			return err
		}
	}
	if role == processRoleAll && cfg.StorageDriver == config.StorageDriverLocal {
		if err := applyStagedRestore(ctx, db, cfg, backupPaths); err != nil {
			return err
		}
	}
	if err := migrateApplicationDatabase(ctx, db, cfg, role, pendingImport, secrets); err != nil {
		return err
	}
	if needsSecrets && cfg.Edition != config.EditionCloud {
		return settleInstanceSecrets(ctx, db, cfg, secrets, backupPaths.DataDir)
	}
	return nil
}

func applyStagedRestore(ctx context.Context, db *bun.DB, cfg *config.Config, backupPaths instancebackup.Paths) error {
	versions, err := database.SchemaVersions()
	if err != nil {
		return fmt.Errorf("failed to read the backup schema versions: %w", err)
	}
	applied, err := instancebackup.ApplyPending(ctx, db, backupPaths, instancebackup.Current{
		StorageDriver:            cfg.StorageDriver,
		SchemaVersions:           versions,
		EncryptionKeyFingerprint: instancebackup.KeyFingerprint(cfg.EncryptionKey),
	}, time.Now())
	if err != nil {
		return fmt.Errorf("failed to apply the staged backup restore: %w", err)
	}
	if applied {
		log.Println("Applied the staged backup restore; the previous data was kept in a pre-restore folder")
	}
	return nil
}

// migrateApplicationDatabase imports a pending v7 SQLite file and applies the
// migrations for roles that migrate; other roles only verify the schema.
func migrateApplicationDatabase(ctx context.Context, db *bun.DB, cfg *config.Config, role processRole, pendingImport bool, secrets config.SecretResolution) error {
	if !role.autoMigrates() {
		if err := database.RequireCurrentSchema(ctx, db); err != nil {
			return startupStageError{"db_migrate", err}
		}
		return nil
	}
	if pendingImport {
		if err := importV7Database(ctx, cfg, secrets); err != nil {
			return err
		}
	}
	if err := database.Migrate(ctx, db); err != nil {
		return startupStageError{"db_migrate", err}
	}
	if err := medialifecycle.AdvanceEditorRevisionMediaBackfill(ctx, db); err != nil {
		return startupStageError{"db_migrate", fmt.Errorf("design revision media index failed: %w", err)}
	}
	return nil
}

func reportMigrationStatus(diagnosticsReporter *diagnostics.Reporter) {
	if err := json.NewEncoder(os.Stdout).Encode(map[string]string{
		"status":          "migrated",
		"database_driver": databaseDriver,
	}); err != nil {
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
}

func runGrantAdminCommand(db *bun.DB, email string, closeDatabase func(), diagnosticsReporter *diagnostics.Reporter) {
	result, grantErr := grantInstanceAdmin(context.Background(), db, email)
	if grantErr != nil {
		closeDatabase()
		fatalWithDiagnostics(diagnosticsReporter, grantErr)
	}
	if err := json.NewEncoder(os.Stdout).Encode(struct {
		Status string `json:"status"`
		grantAdminResult
	}{Status: "granted", grantAdminResult: result}); err != nil {
		closeDatabase()
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
}

func runCreateAccountCommand(db *bun.DB, jwtSecret string, command *createAccountCommand, closeDatabase func(), diagnosticsReporter *diagnostics.Reporter) {
	result, err := createAccount(context.Background(), db, auth.NewService(jwtSecret), command)
	if err != nil {
		closeDatabase()
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	if err := json.NewEncoder(os.Stdout).Encode(struct {
		Status string `json:"status"`
		accountprovisioning.Result
	}{Status: "created", Result: result}); err != nil {
		closeDatabase()
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
}

func buildTokenEncryptor(cfg *config.Config, closeDatabase func(), diagnosticsReporter *diagnostics.Reporter) *crypto.TokenEncryptor {
	if cfg.EncryptionKeyID == "" {
		return crypto.NewTokenEncryptor(cfg.EncryptionKey)
	}
	tokenEncryptor, err := crypto.NewTokenEncryptorWithKeyring(
		cfg.EncryptionKeyID,
		cfg.EncryptionKey,
		cfg.EncryptionPreviousKeys,
	)
	if err != nil {
		closeDatabase()
		fatalfWithDiagnostics(diagnosticsReporter, "invalid encryption keyring configuration: %v", err)
	}
	return tokenEncryptor
}

func runKeyRotationCommand(db *bun.DB, tokenEncryptor *crypto.TokenEncryptor, closeDatabase func(), diagnosticsReporter *diagnostics.Reporter) {
	rotationCtx, cancelRotation := context.WithTimeout(context.Background(), encryptionRotationTimeout)
	result, rotationErr := encryptionrotation.Rotate(rotationCtx, db, tokenEncryptor)
	cancelRotation()
	if rotationErr != nil {
		closeDatabase()
		fatalfWithDiagnostics(diagnosticsReporter, "encryption key rotation failed: %v", rotationErr)
	}
	if err := json.NewEncoder(os.Stdout).Encode(struct {
		Status string `json:"status"`
		encryptionrotation.Result
	}{Status: "rotated", Result: result}); err != nil {
		closeDatabase()
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
}

func closeTelemetry(recorder telemetry.Recorder) {
	if closeErr := recorder.Close(); closeErr != nil {
		slog.Warn("telemetry_close_failed", "error", closeErr)
	}
}

const telemetryPanicCapturedKey = "openpost.telemetry.panic-captured"
const telemetryHTTPErrorHandledKey = "openpost.telemetry.http-error-handled"

// diagnosticsCapturedKey marks requests already reported through the
// diagnostics channel (panic capture or error handler) so the final-status
// observer does not double-report. Deduplication in the reporter is the
// backstop; this flag keeps the common path to one observation.
const diagnosticsCapturedKey = "openpost.diagnostics.captured"

// observeHTTPFailures covers adapters which write 5xx responses and return nil.
// The returned-error and panic boundaries mark requests before this observer runs,
// so both error channels receive one report regardless of the adapter's error path.
func observeHTTPFailures(recorder telemetry.Recorder, reporter *diagnostics.Reporter) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			request := c.Request()
			c.SetRequest(request.WithContext(diagnostics.WithResponseTracking(request.Context())))
			err := next(c)
			captureAPIMutation(recorder, c)
			if !c.Response().Committed {
				return err
			}
			status := c.Response().Status
			report, failed := diagnostics.RequestReport(c.Request().Context(), c.Request().Method, normalizedRequestRoute(c.Path()), status, err)
			if !failed {
				return err
			}
			if recorder != nil && recorder.Enabled() {
				handled, _ := c.Get(telemetryHTTPErrorHandledKey).(bool)
				panicked, _ := c.Get(telemetryPanicCapturedKey).(bool)
				if !handled && !panicked {
					c.Set(telemetryHTTPErrorHandledKey, true)
					captureErr := recorder.CaptureException(c.Request().Context(), telemetry.Exception{
						Title:       "OpenPost HTTP " + strconv.Itoa(status),
						Description: "An HTTP request failed",
						Properties: map[string]any{
							"method": c.Request().Method, "route": normalizedRequestRoute(c.Path()),
							"status": status, "request_id": c.Response().Header().Get(echo.HeaderXRequestID),
							"error_boundary": "http_response", "response_committed": true,
						},
					})
					if captureErr != nil {
						log.Printf("Failed to enqueue HTTP response telemetry: %v", captureErr)
					}
				}
			}
			captured, _ := c.Get(diagnosticsCapturedKey).(bool)
			if reporter != nil && reporter.Enabled() && !captured {
				c.Set(diagnosticsCapturedKey, true)
				reporter.Report(report)
			}
			return err
		}
	}
}

func closeDiagnostics(reporter *diagnostics.Reporter) {
	if reporter == nil {
		return
	}
	if err := reporter.Close(); err != nil {
		slog.Warn("diagnostics_close_failed", "error", err)
	}
}

func fatalWithDiagnostics(reporter *diagnostics.Reporter, values ...any) {
	closeDiagnostics(reporter)
	log.Print(values...)
	stopBundledPostgres()
	os.Exit(1)
}

func fatalfWithDiagnostics(reporter *diagnostics.Reporter, format string, values ...any) {
	closeDiagnostics(reporter)
	log.Printf(format, values...)
	stopBundledPostgres()
	os.Exit(1)
}

// bundledPostgres is the PostgreSQL child process when the image runs its
// own database; every exit path stops it.
var bundledPostgres *bundledpg.Server

func stopBundledPostgres() {
	if bundledPostgres != nil {
		bundledPostgres.Stop()
	}
}

// newDiagnosticsIngester builds the public cross-instance receiver. It is
// enabled only when the operator runs the official receiver and configures
// the maintainer Discord webhook. The webhook URL is a secret: it is passed
// by value and never logged here or anywhere downstream.
func newDiagnosticsIngester(cfg *config.Config, db *bun.DB, sender notifications.EmailDeliveryPort) *diagnostics.Ingester {
	if cfg == nil {
		return diagnostics.NewIngester(diagnostics.IngestConfig{})
	}
	return diagnostics.NewIngester(diagnostics.IngestConfig{
		Enabled:           cfg.Edition == config.EditionCloud && cfg.DiagnosticsIngestEnabled,
		ReceiverVersion:   version,
		DB:                db,
		DiscordWebhookURL: cfg.DiagnosticsDiscordWebhookURL,
		OnDeliveryFailure: func(status string) {
			if sender == nil || cfg.OwnerUserID == "" {
				return
			}
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			var recipient string
			if err := db.NewRaw("SELECT email FROM users WHERE id=? AND is_admin AND email_verified_at IS NOT NULL", cfg.OwnerUserID).Scan(ctx, &recipient); err != nil {
				slog.Error("alert_owner_lookup_failed", "error", err)
				return
			}
			body := "OpenPost will retry automatically. Check Issues in the Owner console for missed alerts."
			if status == discordwebhook.Rejected {
				body = "Create a new Discord webhook, set OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL and restart the web process. Check Issues in the Owner console for missed alerts."
			}
			if err := sender.DeliverNotificationEmail(ctx, notifications.EmailMessage{Recipient: recipient, Title: "OpenPost could not deliver alerts to Discord", Body: body, IdempotencyKey: uuid.NewString()}); err != nil {
				slog.Error("alert_owner_email_failed", "error", err)
			}
		},
		DeploymentSecret: cfg.JWTSecret,
	})
}

func capturePanics(recorder telemetry.Recorder, diagnosticsReporter *diagnostics.Reporter) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) (err error) {
			defer func() {
				if recovered := recover(); recovered != nil {
					if abort, ok := recovered.(error); ok && errors.Is(abort, http.ErrAbortHandler) {
						panic(recovered)
					}
					c.Set(telemetryPanicCapturedKey, true)
					c.Set(diagnosticsCapturedKey, true)
					if diagnosticsReporter != nil {
						diagnosticsReporter.Report(diagnostics.Report{
							Surface:    diagnostics.SurfaceBackend,
							Operation:  normalizedRequestRoute(c.Path()),
							ErrorCode:  diagnostics.CodeHTTPPanic,
							HTTPMethod: c.Request().Method,
							Frames:     diagnostics.CaptureFrames(3),
							FirstSeen:  time.Now().UTC(),
							LastSeen:   time.Now().UTC(),
						})
					}
					captureErr := recorder.CaptureException(c.Request().Context(), telemetry.Exception{
						Title:       "OpenPost request panic",
						Description: "An HTTP request panicked",
						Properties: map[string]any{
							"method":         c.Request().Method,
							"route":          normalizedRequestRoute(c.Path()),
							"request_id":     c.Response().Header().Get(echo.HeaderXRequestID),
							"panic_type":     fmt.Sprintf("%T", recovered),
							"error_boundary": "http_panic",
						},
					})
					if captureErr != nil {
						log.Printf("Failed to enqueue request panic telemetry: %v", captureErr)
					}
					panic(recovered)
				}
			}()
			return next(c)
		}
	}
}

func installTelemetryErrorHandler(e *echo.Echo, recorder telemetry.Recorder, diagnosticsReporter *diagnostics.Reporter) {
	defaultHandler := e.HTTPErrorHandler
	e.HTTPErrorHandler = func(err error, c echo.Context) {
		defer defaultHandler(err, c)
		// The request logger and Echo can both route the same failure here.
		if handled, _ := c.Get(telemetryHTTPErrorHandledKey).(bool); handled {
			return
		}
		c.Set(telemetryHTTPErrorHandledKey, true)
		if panicCaptured, _ := c.Get(telemetryPanicCapturedKey).(bool); panicCaptured {
			return
		}
		if requestErr := c.Request().Context().Err(); requestErr != nil && errors.Is(err, requestErr) {
			return
		}

		status := http.StatusInternalServerError
		if c.Response().Committed {
			status = c.Response().Status
		} else {
			var httpError *echo.HTTPError
			if errors.As(err, &httpError) {
				status = httpError.Code
			}
		}
		report, failed := diagnostics.RequestReport(c.Request().Context(), c.Request().Method, normalizedRequestRoute(c.Path()), status, err)
		streamFailed := c.Response().Committed && status < http.StatusInternalServerError
		if !failed && !streamFailed {
			return
		}
		title := "OpenPost HTTP " + strconv.Itoa(status)
		description := "An HTTP request failed"
		boundary := "http_error"
		if streamFailed {
			title = "OpenPost HTTP response stream failed"
			description = "An HTTP response failed after headers were sent"
			boundary = "http_stream_error"
			report = diagnostics.Report{
				Surface: diagnostics.SurfaceBackend, Operation: normalizedRequestRoute(c.Path()),
				ErrorCode: diagnostics.CodeHTTPStreamFailed, HTTPStatus: status, HTTPMethod: c.Request().Method,
				ErrorKind: diagnostics.ErrorKind(err),
			}
		}
		c.Set(diagnosticsCapturedKey, true)
		if diagnosticsReporter != nil {
			diagnosticsReporter.Report(report)
		}
		captureErr := recorder.CaptureException(c.Request().Context(), telemetry.Exception{
			Title:       title,
			Description: description,
			Properties: map[string]any{
				"method":               c.Request().Method,
				"route":                normalizedRequestRoute(c.Path()),
				"status":               status,
				"request_id":           c.Response().Header().Get(echo.HeaderXRequestID),
				"error_type":           telemetry.ErrorType(err),
				"error_boundary":       boundary,
				"response_committed":   c.Response().Committed,
				"request_context_done": c.Request().Context().Err() != nil,
			},
		})
		if captureErr != nil {
			log.Printf("Failed to enqueue HTTP error telemetry: %v", captureErr)
		}
	}
}

func runningBuildRevision() string {
	if strings.TrimSpace(commit) != "" && commit != "unknown" {
		return commit
	}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return "unknown"
	}
	revision := ""
	dirty := false
	for _, setting := range info.Settings {
		switch setting.Key {
		case "vcs.revision":
			revision = setting.Value
		case "vcs.modified":
			dirty = setting.Value == "true"
		}
	}
	if revision == "" {
		return "unknown"
	}
	if dirty {
		return revision + "-dirty"
	}
	return revision
}
