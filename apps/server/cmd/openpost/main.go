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
	"github.com/uptrace/bun"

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

//nolint:gocyclo
func main() {
	if handled, err := imageprepare.RunWorker(os.Args[1:], os.Stdin, os.Stdout); handled {
		if err != nil {
			os.Exit(1)
		}
		return
	}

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
		log.Println("No .env file found, using environment variables")
	}

	if command.importSQLite != nil {
		if err := runImportSQLiteCommand(command.importSQLite, os.Stdout); err != nil {
			log.Fatalf("SQLite import failed: %v", err)
		}
		return
	}

	cfg := config.Load()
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
	if command.role == processRoleMigrate || command.role == processRoleMaintenance {
		if err := cfg.ValidateRuntime(); err != nil {
			fatalWithDiagnostics(diagnosticsReporter, err)
		}
	}

	instanceBackupPaths := instancebackup.Paths{DataDir: instanceDataDir(cfg.MediaPath), MediaDir: cfg.MediaPath}

	db, closeDatabase := openApplicationDatabase(cfg, command, instanceBackupPaths, diagnosticsReporter)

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
	e.Use(middleware.RequestLoggerWithConfig(middleware.RequestLoggerConfig{
		LogLatency:      true,
		LogRemoteIP:     true,
		LogMethod:       true,
		LogURIPath:      true,
		LogRoutePath:    true,
		LogRequestID:    true,
		LogUserAgent:    true,
		LogStatus:       true,
		LogError:        true,
		LogResponseSize: true,
		HandleError:     true,
		LogValuesFunc: func(c echo.Context, values middleware.RequestLoggerValues) error {
			route := normalizedRequestRoute(values.RoutePath)
			runtimeLogger.Info(
				"http_request",
				"method", values.Method,
				"path", values.URIPath,
				"route", route,
				"consumer", requestConsumerClass(route, values.UserAgent, c.Request().Header.Get("X-OpenPost-Client")),
				"status", values.Status,
				"latency_ms", values.Latency.Milliseconds(),
				"bytes_out", values.ResponseSize,
				"remote_ip", values.RemoteIP,
				"request_id", values.RequestID,
				"error", values.Error,
			)
			return nil
		},
	}))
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
		log.Printf("In-app feedback disabled: %v", err)
		feedbackService = feedback.NewService(db, feedback.Config{SupportURL: cfg.FeedbackSupportURL, AppVersion: version}, nil)
	}

	feedbackService.ConfigureChat(cfg.FounderDiscordBotToken, cfg.FounderDiscordChannelID, cfg.FounderDiscordUserID)

	identityService := identity.NewService(db, tokenEncryptor, identity.Config{
		OnVerifiedSignup:             feedbackService.EnqueueSignup,
		PublicURL:                    cfg.PublicURL,
		NativeCallbackURL:            cfg.OIDCNativeCallbackURL,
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
		log.Printf("OIDC provider configuration is unavailable: %v", err)
	}
	if _, err := identityService.ApplyBreakGlassEmails(context.Background(), cfg.OIDCBreakGlassEmails); err != nil {
		log.Printf("Failed to apply SSO break-glass account configuration: %v", err)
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
			APIKey: cfg.ResendAPIKey,
			From:   cfg.EmailFrom,
		})
	case "cloudflare":
		authMailSender, err = passwordmail.NewCloudflareSender(passwordmail.CloudflareConfig{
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

	dynamicMastodonApps, err := mastodonAppService.ListActiveAppConfigs(context.Background())
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to load dynamic mastodon app registry from database: %v", err)
	}
	if len(dynamicMastodonApps) > 0 {
		log.Printf("Loaded %d dynamic mastodon app config(s) from database", len(dynamicMastodonApps))
	}
	dbProviderApps, err := providerapps.NewService(db, tokenEncryptor).ListActiveAppConfigs(context.Background())
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to load provider app registry from database: %v", err)
	}
	if len(dbProviderApps) > 0 {
		log.Printf("Loaded %d provider app config(s) from database", len(dbProviderApps))
	}
	providerAppConfigs := platform.MergeAppConfigs(dynamicMastodonApps, dbProviderApps...)
	// Direct and file-backed environment values are the operator-owned layer
	// and remain authoritative over administrator-managed database fallbacks.
	providerAppConfigs = platform.MergeAppConfigs(providerAppConfigs, cfg.ProviderApps...)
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
		// The same credential-safe boundary owns Telegram publishing. The
		// instance bot token never enters a Workspace SocialAccount or job.
		publishSvc.SetProvider(capabilities.ProviderTelegram, telegramConnectionService)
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
		providerreadiness.RuntimeApps(dynamicMastodonApps, providerreadiness.ConfigurationSourceDynamic, providerEnvironment),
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
	if command.role.runsWeb() && telegramConnectionService != nil {
		configureCtx, cancelConfigure := context.WithTimeout(context.Background(), 15*time.Second)
		if err := telegramConnectionService.ConfigureWebhook(configureCtx, cfg.PublicURL); err != nil {
			cancelConfigure()
			if errors.Is(err, telegramservice.ErrProviderUnavailable) {
				log.Printf("Telegram webhook registration skipped: provider readiness is unavailable")
			} else {
				fatalWithDiagnostics(diagnosticsReporter, "failed to configure Telegram webhook")
			}
		} else {
			cancelConfigure()
		}
	}
	providers, providerEntries, err := platform.BuildAdapterRegistry(providerAppConfigs, platform.RegistryOptions{
		LinkedInAuthMode:              cfg.LinkedInAuthMode,
		DisableLinkedInThreadReplies:  cfg.DisableLinkedInThreadReplies,
		EnableLinkedInOrganizations:   cfg.EnableLinkedInOrganizations,
		EnableLinkedInMemberReads:     cfg.EnableLinkedInMemberReads,
		EnableLinkedInMemberAnalytics: cfg.EnableLinkedInMemberAnalytics,
		DisableFacebookInsights:       !cfg.EnableFacebookInsights,
		DisableTikTokDisplayAPI:       cfg.DisableTikTokDisplayAPI,
		DisableTikTokDirectPost:       cfg.DisableTikTokDirectPost,
		DisableTikTokInboxUpload:      cfg.DisableTikTokInboxUpload,
	})
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to build provider app registry: %v", err)
	}
	blueskyPDSEntries, err := blueskyPDSRegistryEntries(context.Background(), db, providers)
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to load bluesky PDS registry from database: %v", err)
	}
	for _, entry := range blueskyPDSEntries {
		providers[entry.Key] = entry.Adapter
	}
	providerEntries = append(providerEntries, blueskyPDSEntries...)
	fediverseInstanceEntries, err := fediverseInstanceRegistryEntries(context.Background(), db, providers)
	if err != nil {
		fatalfWithDiagnostics(diagnosticsReporter, "failed to load fediverse instance registry from database: %v", err)
	}
	for _, entry := range fediverseInstanceEntries {
		providers[entry.Key] = entry.Adapter
	}
	providerEntries = append(providerEntries, fediverseInstanceEntries...)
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
		log.Printf("Loaded connector installation %s: %s", entry.InstallationID, entry.Status)
	}
	publishSvc.SetConnectorRegistry(connectorRegistry, connectorStore)
	if cfg.Edition == config.EditionCloud {
		if _, xEnabled := providers[usage.ProviderX]; xEnabled {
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
		log.Printf("Registered provider adapter: %s", entry.Key)
	}
	publishSvc.SetProviderReadiness(providerReadinessService)
	publishSvc.SetTelemetry(telemetryRecorder)

	youtubeProfileService := youtubeprofile.NewService(db, tokenManager, nil)
	analyticsService := analyticsservice.NewService(db, tokenManager)
	analyticsService.SetCursorSigningKey(cfg.JWTSecret)
	analyticsService.SetUsage(usageService)
	analyticsService.SetProviderReadiness(providerReadinessService)
	if telegramConnectionService != nil {
		analyticsService.SetExternalSource(capabilities.ProviderTelegram, telegramConnectionService)
		telegramConnectionService.SetChannelObserver(analyticsService)
	}
	repostService := repostservice.NewService(db, tokenManager)
	repostService.SetUsage(usageService)
	repostService.SetEntitlement(entitlementService)
	growthService := growthservice.NewService(db, tokenManager, telemetryRecorder)
	postImportService := postimportservice.NewService(db, tokenManager)
	notificationService := notifications.NewService(db, notifications.Options{
		EmailDelivery: authMailSender, Encryptor: tokenEncryptor, PublicURL: cfg.PublicURL,
	})
	tokenManager.SetNotifications(notificationService)
	accountPreflightService := accountpreflightservice.NewService(db, tokenManager, notificationService)
	publishRecheckService := publishrecheck.NewService(db, tokenManager, notificationService)
	publishSvc.SetNotificationService(notificationService)
	publishSvc.SetRepostScheduler(repostService)
	engagementService := engagementservice.NewService(db, tokenManager, notificationService)
	engagementService.SetXDailyReadBudget(cfg.XEngagementDailyReadBudget)
	messagingService := messagingservice.NewService(db, tokenManager, notificationService)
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
	registerRuntimeProvider := func(name string, adapter platform.Adapter) {
		if x, ok := adapter.(*platform.XAdapter); ok {
			x.SetMessagingQuotaGate(xMessagingService)
		}
		tokenManager.SetProvider(name, adapter)
		publishSvc.SetProvider(name, adapter)
		youtubeProfileService.SetProvider(name, adapter)
		analyticsService.SetProvider(name, adapter)
		postImportService.SetProvider(name, adapter)
		if engagementAdapter, ok := adapter.(platform.EngagementAdapter); ok {
			engagementService.SetProvider(name, engagementAdapter)
		}
		if activityAdapter, ok := adapter.(platform.AccountActivityAdapter); ok {
			engagementService.SetActivityProvider(name, activityAdapter)
		}
		if messagingAdapter, ok := adapter.(platform.MessagingAdapter); ok {
			messagingService.SetProvider(name, messagingAdapter)
		}
		repostService.SetProvider(name, adapter)
		growthService.SetProvider(name, adapter)
		accountPreflightService.SetProvider(name, adapter)
		publishRecheckService.SetProvider(name, adapter)
	}
	for name, adapter := range providers {
		registerRuntimeProvider(name, adapter)
	}
	mediaSnapshotMu := &sync.RWMutex{}
	storage, err := mediastore.New(context.Background(), mediastore.Config{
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

	var imageGenerator ai.Generator
	var decisionGenerator interface {
		ai.Decider
		ai.Evaluator
	}
	var contentGenerator ai.Generator
	if cfg.OpenAIAPIKey != "" {
		direct, initErr := ai.NewOpenAI(cfg.OpenAIAPIKey, contentAIRequestTimeout)
		if initErr != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize OpenAI: %v", initErr)
		}
		imageGenerator, contentGenerator = direct, direct
		if cfg.DecisionAIEnabled {
			decisionGenerator = direct
			engagementService.SetCommentTriage(direct, cfg.EffectiveDecisionModel())
		}
		log.Print("Direct OpenAI enabled for writing, editor chat and images")
	} else if cfg.AIAPIKey != "" {
		imageConfig, contentConfig := openRouterConfigs(cfg)
		imageGenerator, err = ai.NewOpenRouter(imageConfig)
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize OpenRouter image generator: %v", err)
		}
		contentGenerator, err = ai.NewOpenRouter(contentConfig)
		if err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize OpenRouter text generator: %v", err)
		}
		if decisionConfig, enabled := openRouterDecisionConfig(cfg); enabled {
			decisions, err := ai.NewOpenRouter(decisionConfig)
			if err != nil {
				fatalfWithDiagnostics(diagnosticsReporter, "failed to initialize AI decisions: %v", err)
			}
			decisionGenerator = decisions
			engagementService.SetCommentTriage(decisions, cfg.EffectiveDecisionModel())
			log.Printf(
				"AI decisions enabled with model %s provider %s zero_data_retention=%t",
				cfg.EffectiveDecisionModel(),
				decisionConfig.Provider,
				decisionConfig.RequireZDR,
			)
		}
	}

	evaluator, _ := decisionGenerator.(ai.Evaluator)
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
		imageProvider = ai.NewFalImages(cfg.FalAPIKey)
	}
	imageGeneration := imagegeneration.New(db, imageProvider, storage, mediaHandler)
	if cfg.OpenAIAPIKey != "" {
		imageGeneration.SetOpenAI(ai.NewOpenAIImages(cfg.OpenAIAPIKey))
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
	workflowService.SetAILimits(cfg.WorkflowsAIEnabled, cfg.WorkflowsAIMonthlyCalls)
	workflowService.SetDecisionAI(decisionGenerator, cfg.EffectiveDecisionModel())
	features := accountfeatures.NewService(db, providers, &accountfeatures.EntitlementPlanPolicy{Entitlements: entitlementService})
	if telegramConnectionService != nil {
		features.SetAnalyticsSource(capabilities.ProviderTelegram, telegramConnectionService)
	}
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
			Workflows: workflowService, Feedback: feedbackService, Analytics: analyticsService,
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
			log.Printf("Could not schedule the check of older Instagram posts: %v", err)
		}
	}

	defer closeDatabase()
	defer startNotificationListener(cfg.DatabaseURL, string(command.role), db)()
	apiroutes.InstallProblemDetails()
	if command.role.runsWeb() {
		apiGroup := e.Group("/api/v1")
		humaConfig := apiroutes.OpenAPIConfig("1.0.0")
		api := humaecho.NewV4WithGroup(e, apiGroup, humaConfig)
		registerMetaInbox(e, inboxIngress, providerAppConfigs)
		registerZernioInbox(e, inboxIngress, cfg.ZernioWebhookSecret, cfg.Zernio.InstanceFingerprint())
		handlers.NewXMessagingHandler(authenticator, xMessagingService).RegisterWebhook(e)
		if telegramConnectionService != nil {
			telegramConnectionService.RegisterWebhook(e, botIngressService)
		}

		mediaHandler.RegisterLegacyRoutes(e)
		handlers.NewInstanceBackupHandler(db, authenticator, handlers.InstanceBackupConfig{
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
		}).RegisterRoutes(e)
		profileHandler.RegisterLegacyRoutes(e)
		billingHandler := handlers.NewBillingHandler(billingService, db, authenticator)
		billingHandler.SetUsage(usageService)
		billingHandler.SetTelemetry(telemetryRecorder)
		billingHandler.RegisterRoutes(e)
		invitationDeliveryService := workspaceteam.NewService(db, entitlementService, notificationService)
		handlers.NewEmailDeliveryWebhookHandler(invitationDeliveryService, cfg.EmailDeliveryWebhookSecret).RegisterRoutes(e)
		if err := registerE2EDeliveryProjection(e, db, authenticator, cfg.AppE2EDeliveryProjection); err != nil {
			fatalfWithDiagnostics(diagnosticsReporter, "failed to configure E2E delivery projection: %v", err)
		}

		e.GET("/openapi.json", func(c echo.Context) error {
			spec := api.OpenAPI()
			data, err := json.Marshal(spec)
			if err != nil {
				return c.JSON(http.StatusInternalServerError, map[string]string{"error": "failed to marshal spec"})
			}
			return c.Blob(http.StatusOK, "application/json", data)
		})

		handlers.NewPublicDiscoveryHandler(cfg.PublicURL, version).RegisterRoutes(e)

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
		mcpHandler.SetProviderCatalog(providers, mastodonAppService != nil)
		mcpHandler.SetProviderReadiness(providerReadinessService)
		mcpHandler.SetTokenEncryptor(tokenEncryptor)
		mcpHandler.SetTokenSource(tokenManager)
		mcpHandler.SetConnectionFeatures(connectionFeatures)
		mcpHandler.SetEngagementService(engagementService)
		mcpHandler.SetFeatureGate(features)
		mcpHandler.RegisterRoutes(e)
		mcpOAuthHandler := handlers.NewMCPOAuthHandler(mcpOAuthService, authenticator, cfg.PublicURL)
		mcpOAuthHandler.SetIdentityService(identityService)
		mcpOAuthHandler.SetExternalApplicationService(externalApplicationService)
		mcpOAuthHandler.RegisterEchoRoutes(e)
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
			ProviderRegistrars:           []func(string, platform.Adapter){registerRuntimeProvider},
			MastodonAppService:           mastodonAppService,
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
			DiagnosticsIngester:          newDiagnosticsIngester(cfg, db),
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
		log.Printf("Starting OpenPost %s process", command.role)
	}

	var serverErrCh <-chan error
	if command.role.runsWeb() {
		address := listenAddress(cfg.Port)
		log.Println("Starting OpenPost on " + address)
		log.Println("OpenAPI spec available at http://localhost:" + cfg.Port + "/openapi.json")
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
		log.Printf("Shutting down after %s...", sig)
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
		log.Printf("Process drain error: %v", err)
	}
	cancelWorker()
	closeTelemetry(telemetryRecorder)
	if runtimeErr != nil {
		log.Printf("Server error: %v", runtimeErr)
		return
	}
	log.Printf("OpenPost %s process stopped", command.role)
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

func openApplicationDatabase(cfg *config.Config, command processCommand, backupPaths instancebackup.Paths, diagnosticsReporter *diagnostics.Reporter) (*bun.DB, func()) {
	if cfg.BundledPostgres {
		server, err := bundledpg.Start(context.Background(), bundledpg.DataDir(cfg.MediaPath), log.Printf)
		if err != nil {
			diagnosticsReporter.ReportStartupFailureSync("db_init", diagnostics.CodeStartupFailed)
			fatalWithDiagnostics(diagnosticsReporter, err)
		}
		bundledPostgres = server
		cfg.DatabaseURL = server.URL()
	} else if strings.TrimSpace(cfg.DatabaseURL) == "" {
		fatalWithDiagnostics(diagnosticsReporter, "OPENPOST_DATABASE_URL is not set and no PostgreSQL server programs are installed: set OPENPOST_DATABASE_URL to a PostgreSQL 17 database, or run the official container image, which bundles PostgreSQL")
	}
	db, err := database.Open(cfg.DatabaseURL, string(command.role))
	if err != nil {
		diagnosticsReporter.ReportStartupFailureSync("db_init", diagnostics.CodeStartupFailed)
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	closeDatabase := func() {
		if closeErr := db.Close(); closeErr != nil {
			log.Printf("database shutdown failed: %v", closeErr)
		}
		stopBundledPostgres()
	}
	if err := prepareApplicationDatabase(context.Background(), db, cfg, command.role, backupPaths); err != nil {
		closeDatabase()
		var stageErr startupStageError
		if errors.As(err, &stageErr) {
			diagnosticsReporter.ReportStartupFailureSync(stageErr.stage, diagnostics.CodeStartupFailed)
		}
		fatalWithDiagnostics(diagnosticsReporter, err)
	}
	return db, closeDatabase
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

// Diagnostic operations may identify the shipped migration and a known
// failure class. Keep server text, SQL, file paths and unknown SQLSTATEs local.
func migrationFailure(err error) error {
	stage := "db_migrate"
	var schema *database.MigrationError
	switch {
	case errors.As(err, &schema):
		stage += fmt.Sprintf(".schema_%04d", schema.Version)
	case errors.Is(err, database.ErrUnknownSchema):
		stage += ".incompatible_version"
	case errors.Is(err, database.ErrV7SchemaTooOld):
		stage += ".legacy_version"
	}
	switch database.ErrorCode(err) {
	case "42501":
		stage += ".permission_denied"
	case "42P07":
		stage += ".duplicate_table"
	case database.CodeUniqueViolation:
		stage += ".duplicate_value"
	case database.CodeForeignKeyViolation:
		stage += ".foreign_key"
	case database.CodeCheckViolation:
		stage += ".check_violation"
	case database.CodeQueryCanceled:
		stage += ".canceled"
	case database.CodeLockNotAvailable:
		stage += ".lock_unavailable"
	}
	return startupStageError{stage, err}
}

// migrateApplicationDatabase imports a pending v7 SQLite file and applies the
// migrations for roles that migrate; other roles only verify the schema.
func migrateApplicationDatabase(ctx context.Context, db *bun.DB, cfg *config.Config, role processRole, pendingImport bool, secrets config.SecretResolution) error {
	if !role.autoMigrates() {
		return database.RequireCurrentSchema(ctx, db)
	}
	if pendingImport {
		if err := importV7Database(ctx, cfg, secrets); err != nil {
			return err
		}
	}
	if err := database.Migrate(ctx, db); err != nil {
		return migrationFailure(fmt.Errorf("database schema initialization failed: %w", err))
	}
	if err := medialifecycle.AdvanceEditorRevisionMediaBackfill(ctx, db); err != nil {
		return fmt.Errorf("design revision media index failed: %w", err)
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
		log.Printf("PostHog shutdown failed: %v", closeErr)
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
			status := c.Response().Status
			if !c.Response().Committed || status < http.StatusInternalServerError || (err == nil && diagnostics.IsExpectedStatus(c.Request().Context(), status)) {
				return err
			}
			// Someone left the page mid-request, so nobody received this answer
			// and the failure behind it is only the canceled work.
			if errors.Is(c.Request().Context().Err(), context.Canceled) {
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
				now := time.Now().UTC()
				reporter.Report(diagnostics.Report{
					Surface: diagnostics.SurfaceBackend, Operation: normalizedRequestRoute(c.Path()),
					ErrorCode: diagnostics.CodeAPI5xx, HTTPStatus: status, HTTPMethod: c.Request().Method,
					ErrorKind: diagnostics.ErrorKind(err), FirstSeen: now, LastSeen: now,
				})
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
		log.Printf("diagnostics shutdown failed: %v", err)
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
func newDiagnosticsIngester(cfg *config.Config, db *bun.DB) *diagnostics.Ingester {
	if cfg == nil {
		return diagnostics.NewIngester(diagnostics.IngestConfig{})
	}
	return diagnostics.NewIngester(diagnostics.IngestConfig{
		Enabled:           cfg.Edition == config.EditionCloud && cfg.DiagnosticsIngestEnabled,
		ReceiverVersion:   version,
		DB:                db,
		DiscordWebhookURL: cfg.DiagnosticsDiscordWebhookURL,
		DeploymentSecret:  cfg.JWTSecret,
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
		if !c.Response().Committed && (status < http.StatusInternalServerError || diagnostics.IsExpectedStatus(c.Request().Context(), status)) {
			return
		}
		title := "OpenPost HTTP " + strconv.Itoa(status)
		description := "An HTTP request failed"
		boundary := "http_error"
		code := diagnostics.CodeAPI5xx
		if status < http.StatusInternalServerError {
			title = "OpenPost HTTP response stream failed"
			description = "An HTTP response failed after headers were sent"
			boundary = "http_stream_error"
			code = diagnostics.CodeHTTPStreamFailed
		}
		c.Set(diagnosticsCapturedKey, true)
		if diagnosticsReporter != nil {
			diagnosticsReporter.Report(diagnostics.Report{
				Surface:    diagnostics.SurfaceBackend,
				Operation:  normalizedRequestRoute(c.Path()),
				ErrorCode:  code,
				HTTPStatus: status,
				HTTPMethod: c.Request().Method,
				ErrorKind:  diagnostics.ErrorKind(err),
				FirstSeen:  time.Now().UTC(),
				LastSeen:   time.Now().UTC(),
			})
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

// Bluesky has no instance table like Mastodon's, so the connected accounts are
// the record of which PDSes need an adapter after a restart.
func fediverseInstanceRegistryEntries(ctx context.Context, db *bun.DB, providers map[string]platform.Adapter) ([]platform.RegistryEntry, error) {
	// Credential-connected Fediverse instances (PeerTube, Lemmy, PieFed)
	// need no stored OAuth client: the adapter is stateless besides the
	// instance URL, so distinct connected instances re-register here at
	// startup exactly like Bluesky PDS entries.
	constructors := map[string]func(string) platform.Adapter{
		capabilities.ProviderPeerTube: func(instanceURL string) platform.Adapter { return platform.NewPeerTubeAdapter(instanceURL) },
		capabilities.ProviderLemmy:    func(instanceURL string) platform.Adapter { return platform.NewLemmyAdapter(instanceURL) },
		capabilities.ProviderPieFed:   func(instanceURL string) platform.Adapter { return platform.NewPieFedAdapter(instanceURL) },
	}
	entries := make([]platform.RegistryEntry, 0)
	seen := map[string]struct{}{}
	for provider, construct := range constructors {
		if _, ok := providers[provider]; !ok {
			continue
		}
		var instanceURLs []string
		if err := db.NewSelect().
			ColumnExpr("DISTINCT instance_url").
			TableExpr("social_accounts").
			Where("platform = ?", provider).
			Where("is_active = ?", true).
			Where("instance_url IS NOT NULL AND instance_url <> ?", "").
			Scan(ctx, &instanceURLs); err != nil {
			return nil, err
		}
		for _, instanceURL := range instanceURLs {
			key := platform.AccountProviderKey(provider, instanceURL, "")
			if _, exists := providers[key]; exists {
				continue
			}
			if _, duplicate := seen[key]; duplicate {
				continue
			}
			seen[key] = struct{}{}
			entries = append(entries, platform.RegistryEntry{
				Key:         key,
				Provider:    provider,
				Name:        instanceURL,
				InstanceURL: instanceURL,
				Adapter:     construct(instanceURL),
			})
		}
	}
	return entries, nil
}

func blueskyPDSRegistryEntries(ctx context.Context, db *bun.DB, providers map[string]platform.Adapter) ([]platform.RegistryEntry, error) {
	if _, ok := providers[capabilities.ProviderBluesky]; !ok {
		return nil, nil
	}
	var instanceURLs []string
	if err := db.NewSelect().
		ColumnExpr("DISTINCT instance_url").
		TableExpr("social_accounts").
		Where("platform = ?", capabilities.ProviderBluesky).
		Where("is_active = ?", true).
		Where("instance_url IS NOT NULL AND instance_url <> ?", "").
		Scan(ctx, &instanceURLs); err != nil {
		return nil, err
	}
	entries := make([]platform.RegistryEntry, 0, len(instanceURLs))
	seen := map[string]struct{}{}
	for _, instanceURL := range instanceURLs {
		key := platform.AccountProviderKey(capabilities.ProviderBluesky, instanceURL, "")
		if _, exists := providers[key]; exists {
			continue
		}
		if _, duplicate := seen[key]; duplicate {
			continue
		}
		seen[key] = struct{}{}
		entries = append(entries, platform.RegistryEntry{
			Key:         key,
			Provider:    capabilities.ProviderBluesky,
			Name:        instanceURL,
			InstanceURL: instanceURL,
			Adapter:     platform.NewResolvedBlueskyAdapter(instanceURL),
		})
	}
	return entries, nil
}
