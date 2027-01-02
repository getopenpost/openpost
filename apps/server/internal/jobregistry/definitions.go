package jobregistry

import (
	"sort"
	"time"
)

// Type is a durable Job kind stored in jobs.type.
const (
	TypeFacebookThumbnail       = "facebook_thumbnail"
	TypePublishPost             = "publish_post"
	TypePublishPublication      = "publish_publication"
	TypeRefreshToken            = "refresh_token"
	TypeMediaCleanup            = "media_cleanup"
	TypeStorageDelete           = "storage_delete"
	TypeFeedbackDelivery        = "deliver_feedback"
	TypeFounderMessage          = "deliver_founder_message"
	TypeOwnerGitHub             = "sync_owner_github"
	TypeOwnerTriage             = "triage_owner_issues"
	TypeOwnerEmail              = "deliver_owner_email"
	TypeFeedbackChatSync        = "sync_feedback_chat"
	TypeWaitlistNotification    = "waitlist_notification"
	TypeYouTubeProfileSweep     = "youtube_profile_sweep"
	TypeYouTubeProfileAccount   = "youtube_profile_account"
	TypeAnalyticsSweep          = "analytics_sweep"
	TypeAnalyticsAccount        = "analytics_account_sync"
	TypeAnalyticsExternal       = "analytics_external_sync"
	TypeAnalyticsRendition      = "analytics_rendition_sync"
	TypeBillingWebhook          = "billing_paddle_webhook"
	TypeEngagementCommentTriage = "engagement_comment_triage"
	TypeEngagementSweep         = "engagement_sweep"
	TypeMessagingSweep          = "messaging_sweep"
	TypeEngagementSync          = "engagement_sync"
	TypeEngagementExternalSync  = "engagement_external_sync"
	TypeEngagementAccountSync   = "engagement_account_sync"
	TypeEngagementNames         = "engagement_names"
	TypeMessagesSync            = "messages_sync"
	TypeEngagementAction        = "engagement_action"
	TypeEngagementReviewAction  = "engagement_review_action"
	TypeMessageSend             = "message_send"
	TypeNotificationEmail       = "notification_email"
	TypeQueueReminderSweep      = "queue_reminder_sweep"
	TypeOwnershipTransferExpiry = "organization_ownership_transfer_expiry"
	TypeRepostSweep             = "repost_sweep"
	TypeRepostEvaluate          = "repost_evaluate"
	TypeRepostExecute           = "repost_execute"
	TypeMediaAnalyze            = "media_analyze"
	TypeGrowthDiscovery         = "growth_discovery"
	TypeGrowthFollow            = "growth_follow"
	TypePublicationBuild        = "publication_build"
	TypeRepurposeSuggestions    = "repurpose_suggestions"
	TypePlanningRun             = "planning_run"
	TypeMediaUploadVerify       = "media_upload_verify"
	TypeImageGeneration         = "image_generation"
	TypeBotIngress              = "bot_ingress"
	TypeScheduledAccountCheck   = "scheduled_account_preflight"
	TypeExternalWebhookDelivery = "external_webhook_delivery"
	TypePostImportSync          = "post_import_sync"
	TypeTrackedLinkSweep        = "tracked_link_sweep"
	TypeInstagramRecheck        = "instagram_recheck"
	TypeWorkflowSweep           = "workflow_sweep"
	TypeCrosspostSweep          = "crosspost_sweep"
	TypeCrosspostCopy           = "crosspost_copy"
	TypeWorkflowPoll            = "workflow_poll"
	TypeWorkflowRun             = "workflow_run"
	TypeWorkflowApprovalNotice  = "workflow_approval_notice"
)

// ExecutionKind selects the injected implementation for a registered Job.
// Multiple Job kinds can share one execution implementation without exposing
// that internal seam to enqueue callers.
type ExecutionKind string

const (
	ExecuteFacebookThumbnail     ExecutionKind = TypeFacebookThumbnail
	ExecutePublishPublication    ExecutionKind = "publish_publication"
	ExecuteRefreshToken          ExecutionKind = "refresh_token"
	ExecuteMediaCleanup          ExecutionKind = "media_cleanup"
	ExecuteStorageDelete         ExecutionKind = "storage_delete"
	ExecuteFeedback              ExecutionKind = "feedback"
	ExecuteFounderMessage        ExecutionKind = "founder_message"
	ExecuteOwnerIssues           ExecutionKind = "owner_issues"
	ExecuteOwnerEmail            ExecutionKind = "owner_email"
	ExecuteFeedbackChatSync      ExecutionKind = "feedback_chat_sync"
	ExecuteWaitlist              ExecutionKind = "waitlist"
	ExecuteYouTubeProfile        ExecutionKind = "youtube_profile"
	ExecuteAnalytics             ExecutionKind = "analytics"
	ExecuteBilling               ExecutionKind = "billing"
	ExecuteEngagement            ExecutionKind = "engagement"
	ExecuteMessaging             ExecutionKind = "messaging"
	ExecuteNotification          ExecutionKind = "notification"
	ExecuteOrganizationOwnership ExecutionKind = "organization_ownership"
	ExecuteRepost                ExecutionKind = "repost"
	ExecuteVideo                 ExecutionKind = "video"
	ExecuteGrowth                ExecutionKind = "growth"
	ExecutePublicationBuild      ExecutionKind = "publication_build"
	ExecuteRepurposeSuggestions  ExecutionKind = "repurpose_suggestions"
	ExecutePlanningRun           ExecutionKind = "planning_run"
	ExecuteMediaUploadVerify     ExecutionKind = "media_upload_verify"
	ExecuteImageGeneration       ExecutionKind = "image_generation"
	ExecuteBotIngress            ExecutionKind = "bot_ingress"
	ExecuteScheduledAccountCheck ExecutionKind = "scheduled_account_preflight"
	ExecuteExternalWebhook       ExecutionKind = "external_webhook"
	ExecutePostImport            ExecutionKind = "post_import"
	ExecuteTrackedLinkSweep      ExecutionKind = "tracked_link_sweep"
	ExecuteInstagramRecheck      ExecutionKind = "instagram_recheck"
	ExecuteWorkflow              ExecutionKind = "workflow"
	ExecuteCrosspost             ExecutionKind = "crosspost"
)

// FailurePolicy describes how the runtime interprets an execution error.
type FailurePolicy string

const (
	FailureDefault       FailurePolicy = "default"
	FailurePublish       FailurePolicy = "publish"
	FailureProviderRead  FailurePolicy = "provider_read"
	FailureProviderWrite FailurePolicy = "provider_write"
	FailureMediaCleanup  FailurePolicy = "media_cleanup"
)

// RecoveryPolicy describes what an interrupted processing Job becomes after
// its lock expires.
type RecoveryPolicy string

const (
	RecoveryRequeue              RecoveryPolicy = "requeue"
	RecoveryReconcilePublication RecoveryPolicy = "reconcile_publication"
	RecoveryFailAmbiguous        RecoveryPolicy = "fail_ambiguous"
	RecoverySupersedeSweep       RecoveryPolicy = "supersede_sweep"
)

// Lane names the workers that claim a Job kind. A worker runs one job at a
// time, so a kind that can take minutes never shares a lane with work somebody
// waits on or that has a time to keep.
type Lane string

const (
	// LaneGeneral runs short work: sweeps, token refresh, emails, webhooks.
	LaneGeneral Lane = "general"
	// LanePublish sends one destination of one post per job.
	LanePublish         Lane = "publish"
	LaneInboxCollection Lane = "inbox_collection"
	LaneInboxSend       Lane = "inbox_send"
	// LaneCollection reads analytics, comments and imports from the networks,
	// page after page.
	LaneCollection Lane = "collection"
	// LaneWorkflows runs workflow steps, which may call HTTP services and AI.
	LaneWorkflows Lane = "workflows"
	// LaneCrossposts notices new posts on watched accounts and copies them.
	LaneCrossposts Lane = "crossposts"
	// LaneBuild runs the AI builds and generated images people come back to.
	LaneBuild Lane = "build"
	// LaneUpkeep probes stored media and deletes what is no longer used.
	LaneUpkeep Lane = "upkeep"
	// LanePlanning runs the AI planning requests a person waits on, so they
	// never queue behind publication builds or media work.
	LanePlanning Lane = "planning"
	// LaneMediaVerify hashes large uploads, which can take minutes, so they
	// never hold up the general lane.
	LaneMediaVerify Lane = "media_verify"
	// LaneCommentTriage keeps optional model calls off collection and user-facing lanes.
	LaneCommentTriage Lane = "comment_triage"
)

// LaneWorkers says how many jobs of a lane one process runs at a time.
type LaneWorkers struct {
	Lane    Lane
	Workers int
}

// Lanes returns every lane with its workers. The process starts exactly these,
// so a lane cannot exist without somebody claiming its jobs.
func Lanes() []LaneWorkers {
	return []LaneWorkers{
		// The general lane also owns startup scheduling and retention.
		{LaneGeneral, 1},
		// Destinations due at the same minute go out side by side: one long
		// video upload must not hold back everyone else's schedule.
		{LanePublish, 12},
		{LaneInboxCollection, 1},
		{LaneInboxSend, 1},
		{LaneCollection, 1},
		{LaneWorkflows, 1},
		// One reads accounts while the other copies, so a slow download never
		// delays the next check.
		{LaneCrossposts, 2},
		{LanePlanning, 1},
		{LaneBuild, 1},
		{LaneMediaVerify, 1},
		{LaneUpkeep, 1},
		{LaneCommentTriage, 1},
	}
}

// StaleProcessingAge is how long a processing Job may go without a heartbeat
// before recovery treats its worker as gone. Workers renew the lease well
// inside this window, and only until the Job's deadline.
const StaleProcessingAge = 15 * time.Minute

// DefaultTimeout bounds one execution of a Job kind without its own deadline.
const DefaultTimeout = 10 * time.Minute

// Definition owns the durable policy that enqueue callers and the runtime
// must agree on for one Job kind.
type Definition struct {
	Type               string
	DefaultMaxAttempts int
	RetryDelays        []time.Duration
	Recurrence         time.Duration
	Execution          ExecutionKind
	Failure            FailurePolicy
	Recovery           RecoveryPolicy
	FailureMessage     string
	RecoveryMessage    string
	// Lane selects the worker; the zero value is LaneGeneral.
	Lane Lane
	// Timeout bounds one execution attempt; retries get a fresh one.
	Timeout  time.Duration
	identity func(string) (Identity, error)
}

var definitions = withRuntimePolicy(map[string]Definition{
	TypeYouTubeProfileSweep:   providerReadDefinition(TypeYouTubeProfileSweep, 5, ExecuteYouTubeProfile, RecoveryRequeue, "YouTube profile refresh failed.", ""),
	TypeYouTubeProfileAccount: providerReadDefinition(TypeYouTubeProfileAccount, 5, ExecuteYouTubeProfile, RecoveryRequeue, "YouTube profile refresh failed.", ""),
	TypeWaitlistNotification:  definition(TypeWaitlistNotification, 10, ExecuteWaitlist, FailureDefault, RecoveryRequeue),
	TypeFacebookThumbnail: {
		Type: TypeFacebookThumbnail, DefaultMaxAttempts: 5, RetryDelays: []time.Duration{time.Minute, 2 * time.Minute, 5 * time.Minute, 10 * time.Minute},
		Execution: ExecuteFacebookThumbnail, Failure: FailureProviderWrite, Recovery: RecoveryRequeue,
		FailureMessage: "Facebook could not apply the video cover.",
	},
	TypePublishPublication: {
		Type: TypePublishPublication, DefaultMaxAttempts: 3,
		Execution: ExecutePublishPublication, Failure: FailurePublish, Recovery: RecoveryReconcilePublication,
		identity: publishPublicationIdentity,
	},
	TypeRefreshToken: providerReadDefinition(TypeRefreshToken, 5, ExecuteRefreshToken, RecoveryRequeue,
		"Token refresh failed. OpenPost will retry when the failure is temporary.", ""),
	TypeMediaCleanup: {
		Type: TypeMediaCleanup, DefaultMaxAttempts: 3, Recurrence: 24 * time.Hour,
		Execution: ExecuteMediaCleanup, Failure: FailureMediaCleanup, Recovery: RecoveryRequeue,
		identity: mediaCleanupIdentity,
	},
	TypeStorageDelete:    definition(TypeStorageDelete, 10, ExecuteStorageDelete, FailureDefault, RecoveryRequeue),
	TypeFeedbackDelivery: definition(TypeFeedbackDelivery, 3, ExecuteFeedback, FailureDefault, RecoveryRequeue),
	TypeFounderMessage:   definition(TypeFounderMessage, 5, ExecuteFounderMessage, FailureDefault, RecoveryRequeue),
	TypeOwnerEmail:       definition(TypeOwnerEmail, 5, ExecuteOwnerEmail, FailureDefault, RecoveryRequeue),
	TypeOwnerGitHub: {
		Type: TypeOwnerGitHub, DefaultMaxAttempts: 1, Recurrence: 5 * time.Minute,
		Execution: ExecuteOwnerIssues, Failure: FailureDefault, Recovery: RecoveryRequeue,
	},
	TypeOwnerTriage: {
		Type: TypeOwnerTriage, DefaultMaxAttempts: 1, Recurrence: time.Minute,
		Execution: ExecuteOwnerIssues, Failure: FailureDefault, Recovery: RecoveryRequeue,
	},
	TypeFeedbackChatSync: {
		Type: TypeFeedbackChatSync, DefaultMaxAttempts: 3, Recurrence: 10 * time.Second,
		Execution: ExecuteFeedbackChatSync, Failure: FailureDefault, Recovery: RecoveryRequeue,
	},
	TypeAnalyticsSweep: providerReadDefinition(TypeAnalyticsSweep, 3, ExecuteAnalytics, RecoverySupersedeSweep,
		"Analytics collection failed. OpenPost will retry when the failure is temporary.",
		"A later analytics sweep remains queued; this sweep will not retry."),
	TypeAnalyticsAccount: providerReadDefinition(TypeAnalyticsAccount, 3, ExecuteAnalytics, RecoveryRequeue,
		"Analytics collection failed. OpenPost will retry when the failure is temporary.", ""),
	TypeAnalyticsExternal: providerReadDefinition(TypeAnalyticsExternal, 3, ExecuteAnalytics, RecoveryRequeue,
		"External analytics collection failed. OpenPost will retry when the failure is temporary.", ""),
	TypeAnalyticsRendition: providerReadDefinition(TypeAnalyticsRendition, 3, ExecuteAnalytics, RecoveryRequeue,
		"Analytics collection failed. OpenPost will retry when the failure is temporary.", ""),
	TypeBillingWebhook: definition(TypeBillingWebhook, 8, ExecuteBilling, FailureDefault, RecoveryRequeue),
	TypeEngagementCommentTriage: {
		Type: TypeEngagementCommentTriage, DefaultMaxAttempts: 1, Execution: ExecuteEngagement,
		Failure: FailureDefault, Recovery: RecoveryRequeue, identity: commentTriageIdentity,
	},
	TypeEngagementSweep: providerReadDefinition(TypeEngagementSweep, 5, ExecuteEngagement, RecoverySupersedeSweep,
		"Engagement collection failed. OpenPost will retry when the failure is temporary.",
		"A later engagement sweep remains queued; this sweep will not retry."),
	TypeEngagementSync: providerReadDefinition(TypeEngagementSync, 5, ExecuteEngagement, RecoveryRequeue,
		"Engagement collection failed. OpenPost will retry when the failure is temporary.", ""),
	TypeEngagementExternalSync: providerReadDefinition(TypeEngagementExternalSync, 5, ExecuteEngagement, RecoveryRequeue,
		"External post comment collection failed. OpenPost will retry when the failure is temporary.", ""),
	TypeEngagementAccountSync: providerReadDefinition(TypeEngagementAccountSync, 5, ExecuteEngagement, RecoveryRequeue,
		"Account activity collection failed. OpenPost will retry when the failure is temporary.", ""),
	TypeEngagementNames: providerReadDefinition(TypeEngagementNames, 3, ExecuteEngagement, RecoveryRequeue,
		"The names of the people who wrote could not be stored. OpenPost will retry when the failure is temporary.", ""),
	TypeMessagingSweep: providerReadDefinition(TypeMessagingSweep, 5, ExecuteMessaging, RecoverySupersedeSweep,
		"Messaging collection failed. OpenPost will retry when the failure is temporary.",
		"A later Messaging sweep remains queued; this sweep will not retry."),
	TypeMessagesSync: providerReadDefinition(TypeMessagesSync, 5, ExecuteMessaging, RecoveryRequeue,
		"Messaging collection failed. OpenPost will retry when the failure is temporary.", ""),
	TypeEngagementReviewAction: {
		Type: TypeEngagementReviewAction, DefaultMaxAttempts: 1, Execution: ExecuteEngagement, Failure: FailureProviderWrite, Recovery: RecoveryRequeue,
		FailureMessage: "The review reply could not complete. Inspect its receipt before replacing the reply.",
	},
	TypeEngagementAction: providerWriteDefinition(TypeEngagementAction, ExecuteEngagement,
		"The network did not confirm this. It may have gone through, so OpenPost did not send it again."),
	TypeMessageSend: providerWriteDefinition(TypeMessageSend, ExecuteMessaging,
		"The network did not confirm this message. It may have arrived, so OpenPost did not send it again."),
	TypeNotificationEmail: definition(TypeNotificationEmail, 5, ExecuteNotification, FailureDefault, RecoveryRequeue),
	TypeQueueReminderSweep: {
		Type: TypeQueueReminderSweep, DefaultMaxAttempts: 3, Recurrence: time.Hour,
		Execution: ExecuteNotification, Failure: FailureDefault, Recovery: RecoveryRequeue,
	},
	TypeOwnershipTransferExpiry: definition(TypeOwnershipTransferExpiry, 5, ExecuteOrganizationOwnership, FailureDefault, RecoveryRequeue),
	TypeRepostSweep: providerReadDefinition(TypeRepostSweep, 3, ExecuteRepost, RecoverySupersedeSweep,
		"Repost evaluation failed. OpenPost will retry when the failure is temporary.",
		"A later repost sweep remains queued; this sweep will not retry."),
	TypeRepostEvaluate: providerReadDefinition(TypeRepostEvaluate, 3, ExecuteRepost, RecoveryRequeue,
		"Repost evaluation failed. OpenPost will retry when the failure is temporary.", ""),
	TypeRepostExecute: providerWriteDefinition(TypeRepostExecute, ExecuteRepost,
		"The network did not confirm this repost. It may have gone through, so OpenPost did not repeat it."),
	TypeMediaAnalyze: definition(TypeMediaAnalyze, 3, ExecuteVideo, FailureDefault, RecoveryRequeue),
	TypeGrowthDiscovery: providerReadDefinition(TypeGrowthDiscovery, 3, ExecuteGrowth, RecoveryRequeue,
		"Growth discovery failed. OpenPost will retry when the failure is temporary.", ""),
	TypeGrowthFollow: providerWriteDefinition(TypeGrowthFollow, ExecuteGrowth,
		"The network did not confirm this follow. It may have gone through, so OpenPost did not repeat it."),
	TypeImageGeneration: definition(TypeImageGeneration, 10, ExecuteImageGeneration, FailureDefault, RecoveryRequeue),
	TypeRepurposeSuggestions: {
		Type: TypeRepurposeSuggestions, DefaultMaxAttempts: 3, Execution: ExecuteRepurposeSuggestions, Failure: FailureDefault, Recovery: RecoveryRequeue, identity: repurposeIdentity,
	},
	TypePlanningRun: {
		Type: TypePlanningRun, DefaultMaxAttempts: 2, Execution: ExecutePlanningRun, Failure: FailureDefault, Recovery: RecoveryRequeue, identity: planningRunIdentity,
	},
	TypeMediaUploadVerify: {
		Type: TypeMediaUploadVerify, DefaultMaxAttempts: 3, Execution: ExecuteMediaUploadVerify, Failure: FailureDefault, Recovery: RecoveryRequeue, identity: mediaUploadVerifyIdentity,
	},
	TypePublicationBuild: {
		Type: TypePublicationBuild, DefaultMaxAttempts: 2,
		Execution: ExecutePublicationBuild, Failure: FailureDefault, Recovery: RecoveryRequeue,
		identity: publicationBuildIdentity,
	},
	TypeBotIngress: {
		Type: TypeBotIngress, DefaultMaxAttempts: 8,
		Execution: ExecuteBotIngress, Failure: FailureDefault, Recovery: RecoveryRequeue,
		FailureMessage: "Bot event processing failed with a safe normalized error.",
		identity:       botIngressIdentity,
	},
	TypeScheduledAccountCheck: {
		Type: TypeScheduledAccountCheck, DefaultMaxAttempts: 3, Recurrence: 15 * time.Minute,
		Execution: ExecuteScheduledAccountCheck, Failure: FailureProviderRead, Recovery: RecoveryRequeue,
		FailureMessage: "A scheduled account check failed. OpenPost will retry without changing the account connection.",
	},
	TypeExternalWebhookDelivery: definition(TypeExternalWebhookDelivery, 8, ExecuteExternalWebhook, FailureDefault, RecoveryRequeue),
	TypePostImportSync: providerReadDefinition(TypePostImportSync, 3, ExecutePostImport, RecoveryRequeue,
		"Native post import failed. OpenPost will resume from its stored checkpoint when the failure is temporary.", ""),
	TypeInstagramRecheck: providerReadDefinition(TypeInstagramRecheck, 5, ExecuteInstagramRecheck, RecoveryRequeue,
		"Checking an older Instagram post failed. OpenPost will retry when the failure is temporary.", ""),
	TypeTrackedLinkSweep:       {Type: TypeTrackedLinkSweep, DefaultMaxAttempts: 5, Recurrence: 15 * time.Second, Execution: ExecuteTrackedLinkSweep, Failure: FailureDefault, Recovery: RecoveryRequeue},
	TypeWorkflowSweep:          {Type: TypeWorkflowSweep, DefaultMaxAttempts: 5, Recurrence: time.Minute, Execution: ExecuteWorkflow, Failure: FailureDefault, Recovery: RecoveryRequeue},
	TypeCrosspostSweep:         {Type: TypeCrosspostSweep, DefaultMaxAttempts: 5, Recurrence: time.Minute, Execution: ExecuteCrosspost, Failure: FailureDefault, Recovery: RecoveryRequeue},
	TypeCrosspostCopy:          {Type: TypeCrosspostCopy, DefaultMaxAttempts: 5, Recurrence: time.Minute, Execution: ExecuteCrosspost, Failure: FailureDefault, Recovery: RecoveryRequeue},
	TypeWorkflowPoll:           definition(TypeWorkflowPoll, 3, ExecuteWorkflow, FailureDefault, RecoveryRequeue),
	TypeWorkflowRun:            definition(TypeWorkflowRun, 5, ExecuteWorkflow, FailureDefault, RecoveryRequeue),
	TypeWorkflowApprovalNotice: definition(TypeWorkflowApprovalNotice, 5, ExecuteWorkflow, FailureDefault, RecoveryRequeue),
})

// Execution deadlines and lanes that differ from the defaults.
var (
	timeouts = map[string]time.Duration{
		TypePublishPublication:      30 * time.Minute, // large video uploads and provider processing polls
		TypePublicationBuild:        10 * time.Minute,
		TypeImageGeneration:         5 * time.Minute,
		TypeRepurposeSuggestions:    5 * time.Minute,
		TypePlanningRun:             10 * time.Minute, // source loading plus an 8-minute direction budget
		TypeMediaAnalyze:            10 * time.Minute,
		TypeMediaUploadVerify:       30 * time.Minute, // hashes up to 16 GiB from cold object storage
		TypeMediaCleanup:            15 * time.Minute,
		TypeStorageDelete:           15 * time.Minute,
		TypePostImportSync:          15 * time.Minute,
		TypeMessagesSync:            2 * time.Minute,
		TypeInstagramRecheck:        2 * time.Minute,
		TypeMessageSend:             2 * time.Minute,
		TypeFounderMessage:          time.Minute,
		TypeOwnerEmail:              time.Minute,
		TypeOwnerGitHub:             55 * time.Second,
		TypeOwnerTriage:             75 * time.Second,
		TypeFeedbackChatSync:        45 * time.Second,
		TypeEngagementAccountSync:   45 * time.Second, // 20s activity or 30s discovery plus checkpoint overhead
		TypeEngagementAction:        2 * time.Minute,
		TypeEngagementCommentTriage: 30 * time.Second,
	}
	lanes = map[string]Lane{
		TypePublishPublication:      LanePublish,
		TypeMessagesSync:            LaneInboxCollection,
		TypeMessageSend:             LaneInboxSend,
		TypeFounderMessage:          LaneInboxSend,
		TypeOwnerEmail:              LaneInboxSend,
		TypeOwnerGitHub:             LaneCollection,
		TypeOwnerTriage:             LaneCommentTriage,
		TypeFeedbackChatSync:        LaneInboxCollection,
		TypeEngagementAction:        LaneInboxSend,
		TypeEngagementReviewAction:  LaneInboxSend,
		TypeEngagementSync:          LaneCollection,
		TypeEngagementExternalSync:  LaneCollection,
		TypeEngagementAccountSync:   LaneCollection,
		TypeEngagementNames:         LaneInboxCollection,
		TypeAnalyticsAccount:        LaneCollection,
		TypeAnalyticsExternal:       LaneCollection,
		TypeAnalyticsRendition:      LaneCollection,
		TypeYouTubeProfileAccount:   LaneCollection,
		TypePostImportSync:          LaneCollection,
		TypeGrowthDiscovery:         LaneCollection,
		TypeInstagramRecheck:        LaneCollection,
		TypeWorkflowPoll:            LaneWorkflows,
		TypeCrosspostSweep:          LaneCrossposts,
		TypeCrosspostCopy:           LaneCrossposts,
		TypeWorkflowRun:             LaneWorkflows,
		TypePublicationBuild:        LaneBuild,
		TypeRepurposeSuggestions:    LaneBuild,
		TypeImageGeneration:         LaneBuild,
		TypeMediaAnalyze:            LaneUpkeep,
		TypeMediaCleanup:            LaneUpkeep,
		TypeStorageDelete:           LaneUpkeep,
		TypePlanningRun:             LanePlanning,
		TypeEngagementCommentTriage: LaneCommentTriage,
		TypeMediaUploadVerify:       LaneMediaVerify,
	}
)

// withRuntimePolicy gives every Job kind a lane and an execution deadline.
func withRuntimePolicy(items map[string]Definition) map[string]Definition {
	for jobType, item := range items {
		item.Timeout = timeouts[jobType]
		if item.Timeout <= 0 {
			item.Timeout = DefaultTimeout
		}
		item.Lane = lanes[jobType]
		if item.Lane == "" {
			item.Lane = LaneGeneral
		}
		items[jobType] = item
	}
	return items
}

// Timeout returns the execution deadline of a Job kind. Unregistered kinds get
// DefaultTimeout so a worker never runs a job without a deadline.
func Timeout(jobType string) time.Duration {
	if item, ok := definitions[jobType]; ok && item.Timeout > 0 {
		return item.Timeout
	}
	return DefaultTimeout
}

// TypesByLane returns the registered Job kinds a lane claims, in stable order.
func TypesByLane(lane Lane) []string {
	var out []string
	for _, item := range Definitions() {
		if item.Lane == lane {
			out = append(out, item.Type)
		}
	}
	return out
}

// TypesOutsideLane returns the registered Job kinds other lanes claim.
func TypesOutsideLane(lane Lane) []string {
	var out []string
	for _, item := range Definitions() {
		if item.Lane != lane {
			out = append(out, item.Type)
		}
	}
	return out
}

func definition(jobType string, attempts int, execution ExecutionKind, failure FailurePolicy, recovery RecoveryPolicy) Definition {
	return Definition{Type: jobType, DefaultMaxAttempts: attempts, Execution: execution, Failure: failure, Recovery: recovery}
}

func providerReadDefinition(jobType string, attempts int, execution ExecutionKind, recovery RecoveryPolicy, failureMessage, recoveryMessage string) Definition {
	result := definition(jobType, attempts, execution, FailureProviderRead, recovery)
	result.FailureMessage = failureMessage
	result.RecoveryMessage = recoveryMessage
	return result
}

func providerWriteDefinition(jobType string, execution ExecutionKind, message string) Definition {
	result := definition(jobType, 1, execution, FailureProviderWrite, RecoveryFailAmbiguous)
	result.FailureMessage = message
	result.RecoveryMessage = message
	return result
}

// Definitions returns every executable durable Job kind in stable order.
func Definitions() []Definition {
	out := make([]Definition, 0, len(definitions))
	for _, item := range definitions {
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Type < out[j].Type })
	return out
}

// TypesByRecovery returns the registered Job kinds with one recovery policy.
func TypesByRecovery(policy RecoveryPolicy) []string {
	var out []string
	for _, item := range Definitions() {
		if item.Recovery == policy {
			out = append(out, item.Type)
		}
	}
	return out
}
