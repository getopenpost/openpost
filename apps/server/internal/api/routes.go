package api

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/api/handlers"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/connectors"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/memes"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/accountfeatures"
	"github.com/openpost/backend/internal/services/aiprompts"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/services/botingress"
	cliauth "github.com/openpost/backend/internal/services/cli_auth"
	"github.com/openpost/backend/internal/services/crossposts"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/emailchange"
	"github.com/openpost/backend/internal/services/emailverification"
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
	"github.com/openpost/backend/internal/services/instancesettings"
	"github.com/openpost/backend/internal/services/mcpoauth"
	"github.com/openpost/backend/internal/services/mediasigner"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/memegeneration"
	messagingservice "github.com/openpost/backend/internal/services/messaging"
	"github.com/openpost/backend/internal/services/mfa"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/oauth2messaging"
	"github.com/openpost/backend/internal/services/organizationownership"
	"github.com/openpost/backend/internal/services/passwordmail"
	"github.com/openpost/backend/internal/services/planningruns"
	"github.com/openpost/backend/internal/services/postgeneration"
	"github.com/openpost/backend/internal/services/postimport"
	"github.com/openpost/backend/internal/services/providerapps"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationbuilder"
	"github.com/openpost/backend/internal/services/publicationdiscovery"
	"github.com/openpost/backend/internal/services/publicationpreflight"
	"github.com/openpost/backend/internal/services/publicurl"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/services/ratelimit"
	repostservice "github.com/openpost/backend/internal/services/reposts"
	"github.com/openpost/backend/internal/services/repurpose"
	"github.com/openpost/backend/internal/services/sessions"
	telegramservice "github.com/openpost/backend/internal/services/telegram"
	"github.com/openpost/backend/internal/services/trackedlinks"
	"github.com/openpost/backend/internal/services/updatestatus"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/services/waitlist"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/uptrace/bun"
)

type RouteDeps struct {
	OwnerPostHogSecret           string
	OwnerEmailEnabled            bool
	OwnerEvaluator               ai.Evaluator
	OwnerModel                   string
	PublicationPreflight         *publicationpreflight.Service
	PublicationHandlers          *PublicationHandlers
	AccountFeatures              *accountfeatures.Service
	ImageGeneration              *imagegeneration.Service
	WorkflowService              *workflows.Service
	DB                           *bun.DB
	Readiness                    *Readiness
	AuthService                  *auth.Service
	Authenticator                middleware.Authenticator
	SessionService               *sessions.Service
	APITokenService              *apitokens.Service
	CLIAuthService               *cliauth.Service
	MCPOAuthService              *mcpoauth.Service
	ExternalApps                 *externalapps.Service
	ExternalWebhooks             *externalwebhooks.Service
	BillingService               *billing.Service
	BotIngressService            *botingress.Service
	TelegramService              *telegramservice.Service
	MediaStorage                 mediastore.BlobStorage
	MediaSigner                  *mediasigner.Signer
	ImageCaptioner               imagecaption.Captioner
	MemeProvider                 memes.Provider
	MemeSuggester                memegeneration.Suggester
	PostBuilder                  postgeneration.Builder
	WebsiteReader                handlers.WebsiteReader
	EditorAgentGenerator         ai.Generator
	EditorAgentModel             string
	ContentBuilderEnabled        bool
	ContentDiscoveryEnabled      bool
	PublicationBuilder           *publicationbuilder.Application
	RepurposeSuggestions         *repurpose.Service
	PlanningRuns                 *planningruns.Service
	PublicationDiscovery         publicationdiscovery.Discoverer
	PublicMediaVerifier          *publicurl.MediaVerifier
	Entitlement                  entitlements.Service
	TokenEncryptor               *servicecrypto.TokenEncryptor
	TokenSource                  handlers.AccessTokenSource
	MFAService                   *mfa.Service
	PasswordResetSender          passwordmail.PasswordResetSender
	EmailVerificationSender      passwordmail.VerificationSender
	IdentityEmailSender          passwordmail.IdentitySender
	EmailVerificationService     *emailverification.Service
	EmailChangeService           *emailchange.Service
	EmailVerificationRequired    bool
	PurchaseChoiceRequired       bool
	PublicProfilesEnabled        bool
	AccountPolicy                handlers.AccountPolicy
	Providers                    *platform.Registry
	ConnectionFeatures           platform.FeatureResolver
	ProviderApps                 []platform.AppConfig
	TrackedLinks                 trackedlinks.Config
	FrontendURL                  string
	PublicURL                    string
	DisableRegistrations         bool
	DisableLinkedInThreadReplies bool
	ImageEditorEnabled           bool
	ImageEditorModelBaseURL      string
	StockMediaEnabled            bool
	PexelsAPIKey                 string
	UnsplashAccessKey            string
	StockRequestLimits           handlers.StockRequestLimits
	PixabayAPIKey                string
	FeedbackService              *feedback.Service
	WaitlistService              *waitlist.Service
	IdentityService              *identity.Service
	InstanceSettingsService      *instancesettings.Service
	AIPromptService              *aiprompts.Service
	AnalyticsService             *analyticsservice.Service
	PostImportService            *postimport.Service
	MessagingService             *messagingservice.Service
	XMessagingService            *oauth2messaging.Service
	EngagementService            *engagementservice.Service
	RepostService                *repostservice.Service
	CrosspostService             *crossposts.Service
	NotificationService          *notifications.Service
	OrganizationOwnershipService *organizationownership.Service
	UpdateStatusService          *updatestatus.Service
	GitHubStarsService           *githubstars.Service
	ProviderReadinessService     *providerreadiness.Service
	ConnectorRegistry            *connectors.Registry
	ConnectorStore               *connectors.Store
	GrowthService                *growthservice.Service
	AppVersion                   string
	AppRevision                  string
	Edition                      string
	Zernio                       config.ZernioKey
	Telemetry                    telemetry.Recorder
	DiagnosticsReporter          *diagnostics.Reporter
	// DiagnosticsIngester serves the public cross-instance receiver.
	// Nil disables the ingest route; the Discord webhook behind it stays
	// in server configuration and never reaches API responses.
	DiagnosticsIngester *diagnostics.Ingester

	MediaHandler *handlers.MediaHandler
	// TemplateRenderer is shared with the publication builder so headless
	// commits render visuals with the same renderer as the editor.
	TemplateRenderer *handlers.ScreenshotTemplateRenderer
	BillingHandler   *handlers.BillingHandler
	MCPOAuthHandler  *handlers.MCPOAuthHandler
	MCPHandler       *handlers.MCPHandler
	ProfileHandler   *handlers.ProfileHandler
}

func RegisterHumaRoutes(api huma.API, deps RouteDeps) {
	profileHandler := deps.ProfileHandler
	if profileHandler == nil {
		profileHandler = handlers.NewProfileHandler(deps.DB, deps.Authenticator, deps.MediaStorage)
	}
	profileHandler.RegisterRoutes(api)

	mediaHandler := deps.MediaHandler
	if mediaHandler == nil {
		mediaHandler = handlers.NewMediaHandler(deps.DB, deps.MediaStorage, deps.AuthService, deps.Authenticator, deps.MediaSigner)
		mediaHandler.SetEntitlement(deps.Entitlement)
	}
	mediaHandler.SetPublicMediaVerifier(deps.PublicMediaVerifier)
	mediaHandler.RegisterRoutes(api)
	mediaHandler.RegisterImageCaptionRoutes(api, deps.ImageCaptioner)
	memeHandler := handlers.NewMemeHandler(
		deps.DB,
		deps.Authenticator,
		mediaHandler,
		deps.PublicMediaVerifier,
		deps.MemeProvider,
		deps.MemeSuggester,
	)
	templateRenderer := templateRendererFor(deps, mediaHandler)
	templateRenderer.SetMemes(memeHandler)
	handlers.NewScreenshotTemplateHandler(deps.DB, deps.Authenticator, templateRenderer).RegisterRoutes(api)
	memeHandler.RegisterRoutes(api)
	handlers.NewImageEditorHandler(
		deps.DB,
		deps.Authenticator,
		deps.ImageEditorEnabled,
		deps.ImageEditorModelBaseURL,
	).RegisterRoutes(api)
	stockMediaHandler := handlers.NewStockMediaHandler(
		deps.DB,
		deps.StockMediaEnabled,
		deps.PexelsAPIKey,
		deps.UnsplashAccessKey,
		deps.PixabayAPIKey,
		deps.StockRequestLimits,
	)
	stockMediaHandler.RegisterRoutes(api)

	billingHandler := deps.BillingHandler
	if billingHandler == nil {
		billingHandler = handlers.NewBillingHandler(deps.BillingService, deps.DB, deps.Authenticator)
	}
	billingHandler.SetTelemetry(deps.Telemetry)
	billingHandler.RegisterAPIRoutes(api)

	authHandler := handlers.NewAuthHandler(
		deps.DB,
		deps.AuthService,
		deps.Authenticator,
		deps.TokenEncryptor,
		deps.MFAService,
		deps.DisableRegistrations,
	)
	authHandler.SetRateLimiter(ratelimit.NewShared(deps.DB))
	authHandler.SetWaitlist(deps.WaitlistService)
	authHandler.SetFounderChat(deps.FeedbackService)
	authHandler.JoinWaitlist(api)
	authHandler.SetSessionService(deps.SessionService)
	authHandler.SetPasswordResetSender(deps.PasswordResetSender, deps.PublicURL)
	authHandler.SetEmailVerification(deps.EmailVerificationService, deps.EmailVerificationSender, deps.EmailVerificationRequired)
	authHandler.SetPublicProfilesEnabled(deps.PublicProfilesEnabled)
	authHandler.SetAccountPolicy(deps.AccountPolicy)
	authHandler.SetIdentityService(deps.IdentityService)
	authHandler.SetPurchaseChoices(deps.BillingService, deps.PurchaseChoiceRequired)
	authHandler.SetTelemetry(deps.Telemetry)
	authHandler.Configuration(api)
	authHandler.AcceptAccountPolicy(api)
	authHandler.Register(api)
	authHandler.ConfirmEmailVerification(api)
	authHandler.ResendEmailVerification(api)
	authHandler.Login(api)
	authHandler.Logout(api)
	authHandler.RequestPasswordReset(api)
	authHandler.ResetPassword(api)
	authHandler.ChangePassword(api)
	authHandler.VerifyTOTPLogin(api)
	authHandler.VerifyRecoveryCodeLogin(api)
	authHandler.BeginPasskeyLogin(api)
	authHandler.FinishPasskeyLogin(api)
	authHandler.BeginPasskeyReauthentication(api)
	authHandler.FinishPasskeyReauthentication(api)
	authHandler.SessionState(api)
	authHandler.Me(api)
	authHandler.UpdateProfile(api)
	authHandler.SecurityStatus(api)
	authHandler.ListSessions(api)
	authHandler.RevokeSession(api)
	authHandler.BeginTOTPSetup(api)
	authHandler.ConfirmTOTPSetup(api)
	authHandler.AcknowledgeTOTPSetup(api)
	authHandler.RecoveryCodeStatus(api)
	authHandler.BeginRecoveryCodeRegeneration(api)
	authHandler.AcknowledgeRecoveryCodeRegeneration(api)
	authHandler.DisableTOTP(api)
	authHandler.BeginPasskeyRegistration(api)
	authHandler.FinishPasskeyRegistration(api)
	authHandler.RemovePasskey(api)
	handlers.NewAppBootstrapHandler(
		deps.DB,
		deps.Authenticator,
		deps.AccountPolicy,
		deps.IdentityService,
	).RegisterRoutes(api)
	handlers.NewEmailChangeHandler(
		deps.EmailChangeService,
		deps.IdentityService,
		deps.IdentityEmailSender,
		deps.Authenticator,
		deps.PublicURL,
		ratelimit.NewShared(deps.DB),
	).RegisterRoutes(api)
	handlers.NewOIDCHandler(deps.IdentityService, authHandler, deps.Authenticator).RegisterRoutes(api)
	handlers.NewPublicProfileHandler(deps.DB, deps.PublicProfilesEnabled).RegisterRoutes(api)

	accountLifecycleHandler := handlers.NewAccountLifecycleHandler(
		deps.DB,
		deps.AuthService,
		deps.Authenticator,
		deps.MediaStorage,
	)
	accountLifecycleHandler.SetIdentityService(deps.IdentityService)
	accountLifecycleHandler.SetInvitationDecryptor(deps.TokenEncryptor)
	accountLifecycleHandler.RegisterRoutes(api)

	handlers.NewAPITokenHandler(deps.APITokenService, deps.Authenticator, deps.DB, authHandler).RegisterRoutes(api)
	handlers.NewExternalApplicationHandler(deps.ExternalApps, deps.DB, deps.Authenticator).RegisterRoutes(api)
	handlers.NewExternalWebhookHandler(deps.ExternalWebhooks, deps.DB, deps.Authenticator).RegisterRoutes(api)
	cliAuthHandler := handlers.NewCLIAuthHandler(deps.CLIAuthService, deps.Authenticator, deps.PublicURL)
	cliAuthHandler.SetRateLimiter(ratelimit.NewShared(deps.DB))
	cliAuthHandler.SetIdentityService(deps.IdentityService)
	cliAuthHandler.RegisterRoutes(api)
	handlers.NewMCPActivityHandler(deps.DB, deps.Authenticator).RegisterRoutes(api)
	providerAppOptions := []handlers.ProviderAppHandlerOption{
		handlers.WithEnvironmentProviderApps(deps.ProviderApps),
		handlers.WithProviderAppFrontendURL(deps.FrontendURL),
	}
	if deps.ProviderReadinessService != nil {
		providerAppOptions = append(providerAppOptions, handlers.WithProviderAppEnvironment(deps.ProviderReadinessService.ProviderEnvironment()))
	}
	handlers.NewProviderAppHandler(
		providerapps.NewService(deps.DB, deps.TokenEncryptor),
		deps.DB,
		deps.Authenticator,
		providerAppOptions...,
	).RegisterRoutes(api)
	handlers.NewTelegramConnectionHandler(deps.DB, deps.Authenticator, deps.BotIngressService, deps.TelegramService, deps.Entitlement).RegisterRoutes(api)
	handlers.RegisterCapabilityRoutes(api)
	handlers.NewLinkPreviewHandler(deps.Authenticator).RegisterRoutes(api)
	publications := deps.PublicationHandlers
	if publications == nil {
		publications = NewPublicationHandlers(deps)
	}
	capabilityResolverHandler := publications.resolver
	mediaHandler.SetCapabilityResolver(capabilityResolverHandler)
	capabilityResolverHandler.RegisterRoutes(api)
	handlers.NewProviderReadinessHandler(deps.DB, deps.Authenticator, deps.ProviderReadinessService).RegisterRoutes(api)
	handlers.NewProviderReadinessAdminHandler(deps.DB, deps.Authenticator, deps.ProviderReadinessService).RegisterRoutes(api)
	destinationOptionsHandler := handlers.NewDestinationOptionsHandler(deps.DB, deps.Authenticator, deps.Providers, deps.TokenSource)
	destinationOptionsHandler.ConnectionOptions = publishingconnections.NewOptionsResolver(deps.DB, deps.TokenEncryptor, deps.Zernio)
	if deps.TelegramService != nil {
		destinationOptionsHandler.SetTelegramChatOptions(deps.TelegramService)
	}
	destinationOptionsHandler.RegisterRoutes(api)
	publications.publication.RegisterRoutes(api)
	publications.publication.RegisterScratchpadRoutes(api)
	publications.build.RegisterRoutes(api)
	handlers.NewRepurposeHandler(deps.RepurposeSuggestions, deps.Authenticator, ratelimit.NewShared(deps.DB)).RegisterRoutes(api)
	handlers.NewImageGenerationHandler(deps.ImageGeneration, deps.Authenticator).RegisterRoutes(api)
	registerWorkflowRoutes(api, deps, publications)
	discoveryHandler := handlers.NewPublicationDiscoveryHandler(deps.DB, deps.Authenticator, deps.PublicationDiscovery)
	discoveryHandler.SetPlanningRuns(deps.PlanningRuns)
	discoveryHandler.RegisterRoutes(api)
	handlers.NewVoiceProfileHandler(deps.DB, deps.Authenticator).RegisterRoutes(api)
	handlers.NewThemeHandler(deps.DB, deps.Authenticator, deps.MediaStorage).RegisterRoutes(api)
	handlers.NewAppBrandingHandler(deps.DB, deps.Authenticator, deps.MediaStorage).RegisterRoutes(api)
	postBuilderHandler := handlers.NewPostBuilderHandler(deps.DB, deps.Authenticator, deps.PostBuilder)
	postBuilderHandler.Captions = deps.ImageCaptioner != nil
	postBuilderHandler.RegisterRoutes(api)
	handlers.NewWebsiteStartHandler(deps.DB, deps.Authenticator, deps.WebsiteReader, ratelimit.NewShared(deps.DB)).RegisterRoutes(api)
	socialSetHandler := handlers.NewSocialSetHandler(deps.DB, deps.Authenticator)
	socialSetHandler.SetCapabilityResolver(capabilityResolverHandler)
	socialSetHandler.RegisterRoutes(api)
	handlers.NewVideoProjectHandler(deps.DB, deps.Authenticator, deps.MediaStorage).RegisterRoutes(api)
	handlers.NewEditorAgentHandler(deps.DB, deps.Authenticator).RegisterRoutes(api)
	handlers.NewEditorPreferencesHandler(deps.DB, deps.Authenticator).RegisterRoutes(api)
	handlers.NewEditorAgentAssistantHandler(deps.DB, deps.Authenticator, deps.Entitlement, deps.EditorAgentGenerator, deps.EditorAgentModel, deps.Edition).RegisterRoutes(api)
	handlers.NewRepostHandler(deps.DB, deps.RepostService, deps.Authenticator).RegisterRoutes(api)
	registerCrosspostRoutes(api, deps, publications, mediaHandler)
	commentHandler := handlers.NewCommentHandler(deps.DB, deps.Authenticator, deps.Providers, deps.TokenEncryptor)
	commentHandler.SetTokenSource(deps.TokenSource)
	commentHandler.SetConnectionFeatures(deps.ConnectionFeatures)
	commentHandler.RegisterRoutes(api)
	analyticsHandler := handlers.NewAnalyticsHandler(deps.DB, deps.Authenticator, deps.AnalyticsService)
	analyticsHandler.RegisterRoutes(api)
	engagementMessagingHandler := handlers.NewEngagementMessagingHandler(deps.Authenticator, deps.MessagingService, deps.EngagementService)
	engagementMessagingHandler.RegisterRoutes(api)
	handlers.NewTodayHandler(deps.DB, deps.Authenticator, publications.publication, deps.AnalyticsService, deps.EngagementService, deps.MessagingService).RegisterRoutes(api)
	handlers.NewWeekHandler(deps.DB, deps.Authenticator, deps.AnalyticsService, templateRenderer).RegisterRoutes(api)
	handlers.NewXMessagingHandler(deps.Authenticator, deps.XMessagingService).RegisterRoutes(api)
	handlers.NewNotificationHandler(deps.DB, deps.Authenticator, deps.NotificationService).RegisterRoutes(api)
	growthHandler := handlers.NewGrowthHandler(deps.GrowthService, deps.Authenticator)
	growthHandler.RegisterRoutes(api)
	handlers.RegisterOwnerPostHog(api, deps.DB, deps.Edition, deps.OwnerPostHogSecret)
	handlers.RegisterOwner(api, deps.DB, deps.Authenticator, deps.Edition, deps.AccountPolicy.OwnerUserID, deps.BillingService, deps.FeedbackService, deps.OwnerEvaluator, deps.OwnerModel, deps.OwnerEmailEnabled, deps.DiagnosticsIngester)
	handlers.RegisterProviderHealth(api, deps.DB, deps.Authenticator, deps.Edition)
	handlers.NewInstanceAdminHandler(
		deps.DB,
		deps.Authenticator,
		deps.AuthService,
		deps.SessionService,
		deps.FrontendURL,
		deps.AccountPolicy.OwnerUserID,
	).RegisterRoutes(api)
	handlers.NewInstanceSettingsHandler(deps.InstanceSettingsService, deps.DB, deps.Authenticator).RegisterRoutes(api)
	handlers.NewAIPromptHandler(deps.AIPromptService, deps.DB, deps.Authenticator).RegisterRoutes(api)
	handlers.NewUpdateStatusHandler(deps.DB, deps.Authenticator, deps.UpdateStatusService, deps.InstanceSettingsService).RegisterRoutes(api)
	handlers.NewGitHubStarsHandler(deps.GitHubStarsService).RegisterRoutes(api)

	mcpOAuthHandler := deps.MCPOAuthHandler
	if mcpOAuthHandler == nil {
		mcpOAuthHandler = handlers.NewMCPOAuthHandler(deps.MCPOAuthService, deps.Authenticator, deps.PublicURL)
	}
	mcpOAuthHandler.SetRateLimiter(ratelimit.NewShared(deps.DB))
	mcpOAuthHandler.SetIdentityService(deps.IdentityService)
	mcpOAuthHandler.SetExternalApplicationService(deps.ExternalApps)
	mcpOAuthHandler.RegisterAPIRoutes(api)

	workspaceHandler := handlers.NewWorkspaceHandler(deps.DB, deps.Authenticator, deps.Entitlement)
	workspaceHandler.SetSensitiveActionServices(deps.AuthService, deps.IdentityService, deps.TokenEncryptor)
	workspaceHandler.SetFrontendURL(deps.FrontendURL)
	workspaceHandler.SetNotificationService(deps.NotificationService)
	workspaceHandler.SetTelemetry(deps.Telemetry)
	workspaceHandler.CreateWorkspace(api)
	workspaceHandler.ListWorkspaces(api)
	workspaceHandler.GetWorkspaceDeletionPreview(api)
	workspaceHandler.DeleteWorkspace(api)
	workspaceHandler.GetOrganizationDeletionPreview(api)
	workspaceHandler.CancelOrganizationCheckoutAttempts(api)
	workspaceHandler.DeleteOrganization(api)
	workspaceHandler.ListOrganizations(api)
	workspaceHandler.ListOrganizationTeam(api)
	workspaceHandler.ListOrganizationAudit(api)
	workspaceHandler.ExportOrganizationAudit(api)
	workspaceHandler.ListInstanceAudit(api)
	workspaceHandler.ExportInstanceAudit(api)
	workspaceHandler.ListWorkspaceTeam(api)
	workspaceHandler.CreateWorkspaceInvitation(api)
	workspaceHandler.ResendWorkspaceInvitation(api)
	workspaceHandler.RevokeWorkspaceInvitation(api)
	workspaceHandler.UpdateWorkspaceMember(api)
	workspaceHandler.RemoveWorkspaceMember(api)
	workspaceHandler.ListWorkspaceAccessAudit(api)
	workspaceHandler.AcceptWorkspaceInvitation(api)
	workspaceHandler.GetWorkspaceSetup(api)
	workspaceHandler.StartWorkspaceComposition(api)
	workspaceHandler.GetWorkspaceSettings(api)
	workspaceHandler.UpdateWorkspaceSettings(api)
	ownershipService := deps.OrganizationOwnershipService
	if ownershipService == nil {
		ownershipService = organizationownership.NewService(deps.DB, deps.NotificationService, deps.IdentityService)
	}
	handlers.NewOrganizationOwnershipHandler(ownershipService, deps.Authenticator).RegisterRoutes(api)

	postingScheduleHandler := handlers.NewPostingScheduleHandler(deps.DB, deps.Authenticator)
	postingScheduleHandler.ListSchedules(api)
	postingScheduleHandler.CreateSchedule(api)
	postingScheduleHandler.UpdateSchedule(api)
	postingScheduleHandler.DeleteSchedule(api)
	postingScheduleHandler.BatchDeleteSchedules(api)
	postingScheduleHandler.SuggestSchedule(api)
	postingScheduleHandler.GetNextAvailableSlot(api)
	postingScheduleHandler.ListFreeTimes(api)

	promptHandler := handlers.NewPromptHandler(deps.DB, deps.Authenticator)
	handlers.RegisterSavedMentionRoutes(api, deps.DB, deps.Authenticator)
	var readsHistory func(context.Context, models.SocialAccount) bool
	if deps.MessagingService != nil {
		readsHistory = deps.MessagingService.ReadsHistory
	}
	handlers.RegisterPeopleRoutes(api, deps.DB, deps.Authenticator, readsHistory)
	handlers.RegisterSearchRoutes(api, deps.DB, deps.Authenticator)
	handlers.RegisterTrackedLinkRoutes(api, deps.DB, deps.Authenticator, deps.TrackedLinks)
	handlers.RegisterLinkReportRoutes(api, deps.DB, deps.Authenticator)
	promptHandler.ListPrompts(api)
	promptHandler.CreatePrompt(api)
	promptHandler.UpdatePrompt(api)
	promptHandler.DeletePrompt(api)
	promptHandler.GetRandomPrompt(api)
	promptHandler.GetCategories(api)

	handlers.NewJobHandler(deps.DB, deps.Authenticator).RegisterRoutes(api)
	handlers.NewFeedbackHandler(deps.FeedbackService, deps.Authenticator).RegisterRoutes(api)
	handlers.RegisterFeedbackReceiver(api, deps.FeedbackService, ratelimit.NewShared(deps.DB))
	handlers.NewDiagnosticsHandler(deps.DiagnosticsReporter, deps.Authenticator).RegisterRoutes(api)
	handlers.NewIngestHandler(deps.DiagnosticsIngester).RegisterRoutes(api)

	oauthHandler := handlers.NewOAuthHandler(
		deps.DB,
		deps.TokenEncryptor,
		deps.Providers,
		deps.Authenticator,
		deps.DisableLinkedInThreadReplies,
		deps.FrontendURL,
	)
	oauthHandler.SetEntitlement(deps.Entitlement)
	oauthHandler.SetProviderReadiness(deps.ProviderReadinessService)
	oauthHandler.SetConnectorRegistry(deps.ConnectorRegistry, deps.ConnectorStore)
	if deps.MCPHandler != nil {
		deps.MCPHandler.SetTrackedLinks(deps.TrackedLinks)
		deps.MCPHandler.SetAnalytics(deps.AnalyticsService)
		deps.MCPHandler.SetPublishingHandlers(capabilityResolverHandler, destinationOptionsHandler)
	}
	oauthHandler.SetTelemetry(deps.Telemetry)
	oauthHandler.SetTokenSource(deps.TokenSource)
	oauthHandler.SetAccountAvatarStorage(deps.MediaStorage)
	oauthHandler.RegisterPublishingConnections(api, deps.Zernio)
	oauthHandler.ListProviders(api)
	oauthHandler.ConnectConnector(api)
	oauthHandler.ListMastodonServers(api)
	oauthHandler.ListPixelfedServers(api)
	oauthHandler.GetAuthURL(api)
	oauthHandler.Callback(api)
	oauthHandler.ExchangeCode(api)
	oauthHandler.BlueskyLogin(api)
	oauthHandler.DevNullLogin(api)
	oauthHandler.PeerTubeLogin(api)
	oauthHandler.LemmyLogin(api)
	oauthHandler.PieFedLogin(api)
	oauthHandler.DiscordWebhookLogin(api)
	oauthHandler.GetAccountSelection(api)
	oauthHandler.CompleteAccountSelection(api)
	oauthHandler.ListAccounts(api)
	oauthHandler.UpdateAccount(api)
	oauthHandler.RefreshAccountMetadata(api)
	oauthHandler.DisconnectAccount(api)
	oauthHandler.RevokeAccountGrant(api)
	handlers.NewPostImportHandler(deps.DB, deps.PostImportService, deps.Authenticator).RegisterRoutes(api)

	afhService := deps.AccountFeatures
	if afhService == nil {
		var policy accountfeatures.PlanPolicy
		if deps.Entitlement != nil {
			policy = &accountfeatures.EntitlementPlanPolicy{Entitlements: deps.Entitlement}
		}
		afhService = accountfeatures.NewService(deps.DB, deps.Providers, policy)
	}
	afhHandler := handlers.NewAccountFeaturesHandler(afhService, deps.Authenticator)
	afhHandler.ReadFeatures(api)
	afhHandler.SaveFeatures(api)
	handlers.NewExternalCommentsHandler(deps.DB, deps.Authenticator, deps.EngagementService).RegisterRoutes(api)
	oauthHandler.SetAccountFeaturesService(afhService)

	commentHandler.SetFeatureGate(afhService)
	analyticsHandler.SetFeatureGate(afhService)
	engagementMessagingHandler.SetFeatureGate(afhService)
	growthHandler.SetFeatureGate(afhService)

	RegisterHealth(api, deps.DB, deps.Readiness, deps.MediaStorage, deps.DiagnosticsIngester)
	RegisterVersion(api, BuildInfo{
		Version:  deps.AppVersion,
		Revision: deps.AppRevision,
		Edition:  deps.Edition,
	})
	RegisterTelemetryConfig(api, deps.Telemetry)
	RegisterDiagnosticsConfig(api, deps.DiagnosticsReporter)
}

// RegisterDiagnosticsConfig exposes the browser-safe diagnostics switch so
// the browser knows whether it may report through its own instance. It
// carries no receiver URL, token, or installation identifier.
func RegisterDiagnosticsConfig(api huma.API, reporter *diagnostics.Reporter) {
	huma.Register(api, huma.Operation{
		OperationID: "get-diagnostics-public-config",
		Method:      http.MethodGet,
		Path:        "/diagnostics/public-config",
		Summary:     "Get maintainer diagnostics reporting switch",
		Description: "Whether this instance sends privacy-limited diagnostic reports to OpenPost. Browser reports always go through their own instance.",
		Tags:        []string{"Diagnostics"},
	}, func(_ context.Context, _ *struct{}) (*handlers.DiagnosticsConfigOutput, error) {
		config := diagnostics.Status{}
		if reporter != nil {
			config = reporter.PublicConfig()
		}
		return &handlers.DiagnosticsConfigOutput{Body: config}, nil
	})
}

func RegisterTelemetryConfig(api huma.API, recorder telemetry.Recorder) {
	huma.Register(api, huma.Operation{
		OperationID: "get-telemetry-config",
		Method:      http.MethodGet,
		Path:        "/telemetry/config",
		Summary:     "Get browser telemetry configuration",
		Description: "Returns only the browser-safe project token and ingestion hosts. Self-hosted telemetry is disabled unless the operator enables it.",
		Tags:        []string{"System"},
	}, func(_ context.Context, _ *struct{}) (*struct {
		Body telemetry.BrowserConfig
	}, error) {
		config := telemetry.BrowserConfig{}
		if recorder != nil {
			config = recorder.PublicConfig()
		}
		return &struct{ Body telemetry.BrowserConfig }{Body: config}, nil
	})
}

type BuildInfo struct {
	Version  string
	Revision string
	Edition  string
}

func RegisterVersion(api huma.API, info BuildInfo) {
	huma.Register(api, huma.Operation{
		OperationID: "get-running-version",
		Method:      http.MethodGet,
		Path:        "/version",
		Summary:     "Running version",
		Description: "Returns the public release and source revision currently serving requests.",
		Tags:        []string{"System"},
	}, func(_ context.Context, _ *struct{}) (*struct {
		Body struct {
			Version  string `json:"version" doc:"Release version embedded in the server"`
			Revision string `json:"revision" doc:"Full source revision embedded in the server"`
			Edition  string `json:"edition" doc:"Configured OpenPost edition"`
		}
	}, error) {
		resp := &struct {
			Body struct {
				Version  string `json:"version" doc:"Release version embedded in the server"`
				Revision string `json:"revision" doc:"Full source revision embedded in the server"`
				Edition  string `json:"edition" doc:"Configured OpenPost edition"`
			}
		}{}
		resp.Body.Version = info.Version
		resp.Body.Revision = info.Revision
		resp.Body.Edition = info.Edition
		return resp, nil
	})
}

func RegisterHealth(api huma.API, db *bun.DB, readiness *Readiness, storage mediastore.BlobStorage, alerts *diagnostics.Ingester) {
	// GNU wget --spider probes with HEAD. Like GET, liveness stays up while draining.
	huma.Register(api, huma.Operation{
		OperationID:   "health-probe",
		Method:        http.MethodHead,
		Path:          "/health",
		DefaultStatus: http.StatusOK,
		Hidden:        true,
	}, func(_ context.Context, _ *struct{}) (*struct{}, error) {
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "health-check",
		Method:      http.MethodGet,
		Path:        "/health",
		Summary:     "Health check",
		Tags:        []string{"System"},
	}, func(_ context.Context, _ *struct{}) (*struct {
		Body struct {
			Status string `json:"status" doc:"Health status"`
		}
	}, error) {
		resp := &struct {
			Body struct {
				Status string `json:"status" doc:"Health status"`
			}
		}{}
		resp.Body.Status = "ok"
		return resp, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "readiness-check",
		Method:      http.MethodGet,
		Path:        "/ready",
		Summary:     "Readiness check",
		Tags:        []string{"System"},
		Errors:      []int{503},
	}, func(ctx context.Context, _ *struct{}) (*struct {
		Body struct {
			Status        string `json:"status" doc:"Readiness status"`
			Database      string `json:"database" doc:"Database dependency status"`
			Storage       string `json:"storage,omitempty" doc:"Required object storage dependency status"`
			AlertDelivery string `json:"alert_delivery,omitempty" enum:"rejected,retrying" doc:"Discord alert delivery problem, if any"`
		}
	}, error) {
		// Probes ask so that they hear this answer. What is behind it is
		// reported by the work it stops.
		diagnostics.ExpectStatus(ctx, http.StatusServiceUnavailable)
		if !readiness.IsReady() {
			return nil, huma.NewError(http.StatusServiceUnavailable, "process is draining")
		}
		if db == nil {
			return nil, handlers.DatabaseNotReady(nil)
		}
		var one int
		if err := db.NewSelect().ColumnExpr("1").Scan(ctx, &one); err != nil {
			return nil, handlers.DatabaseNotReady(err)
		}
		remoteStorageReady := false
		if storage != nil && storage.Driver() == "s3" {
			checker, ok := storage.(mediastore.ReadinessStorage)
			if !ok {
				return nil, huma.NewError(http.StatusServiceUnavailable, "object storage is not ready")
			}
			if err := checker.CheckReady(ctx); err != nil {
				return nil, huma.NewError(http.StatusServiceUnavailable, "object storage is not ready", err)
			}
			remoteStorageReady = true
		}
		resp := &struct {
			Body struct {
				Status        string `json:"status" doc:"Readiness status"`
				Database      string `json:"database" doc:"Database dependency status"`
				Storage       string `json:"storage,omitempty" doc:"Required object storage dependency status"`
				AlertDelivery string `json:"alert_delivery,omitempty" enum:"rejected,retrying" doc:"Discord alert delivery problem, if any"`
			}
		}{}
		resp.Body.Status = "ready"
		resp.Body.AlertDelivery = alerts.AlertStatus()
		resp.Body.Database = "ok"
		if remoteStorageReady {
			resp.Body.Storage = "ok"
		}
		return resp, nil
	})
}

// PublicationHandlers owns the adapters shared by API routes and native workflow actions.
type PublicationHandlers struct {
	resolver    *handlers.CapabilityResolverHandler
	publication *handlers.PublicationHandler
	build       *handlers.PublicationBuildHandler
}

func NewPublicationHandlers(deps RouteDeps) *PublicationHandlers {
	capabilityResolverHandler := handlers.NewCapabilityResolverHandler(deps.DB, deps.Authenticator, deps.Providers, deps.TokenSource)
	capabilityResolverHandler.SetPublicMediaVerifier(deps.PublicMediaVerifier)
	capabilityResolverHandler.SetProviderReadiness(deps.ProviderReadinessService)
	capabilityResolverHandler.SetConnectorRegistry(deps.ConnectorRegistry, deps.ConnectorStore)
	publicationHandler := handlers.NewPublicationHandler(deps.DB, deps.Authenticator, deps.Entitlement)
	limits := publishingconnections.NewCapabilityResolver(deps.DB, deps.TokenEncryptor, deps.Zernio)
	capabilityResolverHandler.ConnectionCapabilities = limits
	publicationHandler.ConnectionCapabilities = limits
	publicationHandler.SetTextCardStorage(deps.MediaStorage)
	publicationHandler.SetCapabilityDependencies(deps.Providers, deps.TokenSource)
	publicationHandler.SetConnectorRegistry(deps.ConnectorRegistry)
	publicationHandler.SetPublicMediaVerifier(deps.PublicMediaVerifier)
	publicationHandler.SetRepostService(deps.RepostService)
	publicationHandler.SetProviderReadiness(deps.ProviderReadinessService)
	publicationHandler.SetPreflight(deps.PublicationPreflight)
	publicationHandler.SetTelemetry(deps.Telemetry)
	publicationHandler.SetNotificationService(deps.NotificationService)
	publicationHandler.SetReviewLinks(deps.MediaSigner, ratelimit.NewShared(deps.DB))
	publicationBuildHandler := handlers.NewPublicationBuildHandler(deps.DB, deps.Authenticator, deps.PublicationBuilder)
	publicationBuildHandler.SetPublicationApplication(publicationHandler.BuilderApplication())
	publicationBuildHandler.SetCapabilityResolver(capabilityResolverHandler)
	publicationBuildHandler.SetPlanningRuns(deps.PlanningRuns)
	return &PublicationHandlers{resolver: capabilityResolverHandler, publication: publicationHandler, build: publicationBuildHandler}
}

func (p *PublicationHandlers) WireWorkflowActions(deps RouteDeps) {
	workflowService := deps.WorkflowService
	workflowService.SetActions(handlers.NewWorkflowActionsWithEngagement(p.publication, p.build, deps.AnalyticsService, deps.EngagementService, deps.TrackedLinks))
	workflowService.SetNotificationService(deps.NotificationService)
	if deps.EngagementService != nil {
		deps.EngagementService.SetAutomationRunStopper(workflowService.CancelCommentReplyRuns)
	}
}

func registerWorkflowRoutes(api huma.API, deps RouteDeps, publications *PublicationHandlers) {
	workflowService := deps.WorkflowService
	if workflowService == nil {
		workflowService = workflows.NewService(deps.DB, nil, deps.TokenEncryptor)
		fallbackDeps := deps
		fallbackDeps.WorkflowService = workflowService
		publications.WireWorkflowActions(fallbackDeps)
	}
	handlers.NewWorkflowHandler(workflowService, deps.Authenticator).RegisterRoutes(api)
}

// WireCrossposts lets copied posts go through the same owner as every other post.
func (p *PublicationHandlers) WireCrossposts(service *crossposts.Service, media *handlers.MediaHandler) {
	service.SetPosts(handlers.NewCrosspostPosts(p.publication, media))
}

func registerCrosspostRoutes(api huma.API, deps RouteDeps, publications *PublicationHandlers, media *handlers.MediaHandler) {
	service := deps.CrosspostService
	if service == nil {
		service = crossposts.NewService(crossposts.Config{
			DB: deps.DB, Adapters: deps.Providers, Connections: deps.ConnectionFeatures, Tokens: deps.TokenSource,
			Costs: usage.NewService(deps.DB), Notifications: deps.NotificationService,
		})
		publications.WireCrossposts(service, media)
	}
	handlers.NewCrosspostHandler(deps.DB, service, deps.Authenticator).RegisterRoutes(api)
}

// templateRendererFor shares the publication builder's renderer when one is
// configured, so editor and headless builds use the same instance.
func templateRendererFor(deps RouteDeps, mediaHandler *handlers.MediaHandler) *handlers.ScreenshotTemplateRenderer {
	if deps.TemplateRenderer != nil {
		return deps.TemplateRenderer
	}
	return handlers.NewScreenshotTemplateRenderer(deps.DB, deps.MediaStorage, mediaHandler)
}
