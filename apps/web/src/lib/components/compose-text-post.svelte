<script lang="ts">
	import AiAllowanceHint from '#lib/components/ai-allowance-hint.svelte';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { formatWallClockTime, formatDateTime } from '#lib/relative-time.ts';
	import {
		accountMentionMinimumQueryLength,
		joinPostText,
		postTextForDestination,
		supportsAccountMentionLookup
	} from '@openpost/platform-text/mentions';
	import { searchSavedMentions, savedMentionCandidate } from '#lib/query/saved-mentions.ts';
	import type { SavedMention } from '@openpost/query-catalog';
	import {
		breakBefore,
		mergeIntoPrevious,
		overflowStart,
		sameThread,
		splitPost,
		type ThreadEdit
	} from './compose/thread-edits';
	import PostEditor from '@openpost/ui/components/post-editor';
	import { dismissToast, showToast } from '#lib/toast.ts';
	import { lookupComposerMentions } from '#lib/query/mentions.ts';
	import {
		readMentionMetadata,
		validTextMentions,
		remapMentionMetadata,
		type PostTextValue,
		type MentionMetadata,
		type MentionCandidate
	} from '@openpost/platform-text/mentions';
	import { firstComposerURL as accountTextURL } from './compose/composer-links';
	import { readinessNoticeMessages } from './compose/capability-readiness';
	import {
		readLinkDraft,
		linkChoice,
		linkURL,
		resolveLinkPreview,
		shouldSuppressPreviewLink,
		type LinkDraft,
		type LinkChoice
	} from './compose/links';
	import { settingLabel } from '#lib/setting-label.ts';
	import PreviewLinkEditor from './compose/preview-link-editor.svelte';
	import PreviewPollEditor from './compose/preview-poll-editor.svelte';
	import type {
		PreviewCard,
		PreviewMedia,
		PreviewModel,
		PreviewPoll,
		PreviewSegment
	} from '@openpost/social-preview/model';
	import type { Snippet } from 'svelte';
	import type { PreparedToolDraft } from '#lib/composer/tool-draft-storage.ts';
	import {
		readSharedPoll,
		resolvePollPreview,
		clearPollSettings,
		supportsNativePoll,
		type SharedPoll
	} from './compose/polls';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { isApplePlatform } from '#lib/shortcuts.ts';
	import { get } from 'svelte/store';
	import { auth } from '#lib/stores/auth.ts';
	import { onSaveRecovery } from '#lib/save-recovery.ts';
	import {
		readUnsavedDraft,
		removeUnsavedDraft,
		writeUnsavedDraft,
		type UnsavedDraft
	} from '#lib/composer/unsaved-draft-storage.ts';
	import { page } from '$app/state';
	import { beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { replaceAddress, staysOnPage } from '#lib/back-to-close.svelte.ts';
	import { takeFirstPost } from '#lib/first-post.ts';
	import { handOverStartWriting, rememberStartPlace } from '#lib/start-writing.ts';
	import { MediaQuery, SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { IsMobile } from '@openpost/ui/hooks/is-mobile.svelte';
	import { client, type SocialAccount, type Workspace } from '#lib/api/client.ts';
	import {
		loadCapabilityCatalog,
		loadWorkspaceAccounts,
		loadWorkspaceSocialSets
	} from '#lib/api/performance-cache.ts';
	import { composerStartCorrected } from '#lib/composer/start-data.ts';
	import {
		nextPostingSlotQueryOptions,
		publicationDetailQueryOptions,
		postBuilderStatusQueryOptions,
		publicationReviewsQueryOptions,
		schedulingQueryKeys
	} from '@openpost/query-catalog';
	import { publicationReviewQueryAPI } from '#lib/query/publication-reviews.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { queryAPI } from '#lib/query/api.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import type { components } from '#lib/api/types.js';
	import {
		MAX_COMPOSER_DRAFT_MEDIA,
		mediaCapabilityItemsFromIds,
		providerMediaWarningMessages
	} from '#lib/media-capabilities.ts';
	import { workspaceCtx, type WorkspaceSwitchRequest } from '#lib/stores/workspace.svelte.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import {
		SIDE_PREVIEW_WIDTH,
		rememberSidePreview,
		sidePreviewWanted
	} from '#lib/composer/side-preview.ts';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import SocialSetControl from './social-set-control.svelte';
	import ComposerRequiredFields from './composer-required-fields.svelte';
	import ComposerPublishActions from './composer-publish-actions.svelte';
	import ComposerAIActionButton from './composer-ai-action-button.svelte';
	import ComposerVoiceChip from './compose/composer-voice-chip.svelte';
	import ComposerPromptNote from './compose/composer-prompt-note.svelte';
	import CorrectionNotice from './compose/correction-notice.svelte';
	import CopiedFrom from '#lib/copies/copied-from.svelte';
	import ComposerDestinationTabs from './composer-destination-tabs.svelte';
	import ComposerVariantToolbar from './composer-variant-toolbar.svelte';
	import ComposerCharCounter from './composer-char-counter.svelte';
	import ComposerMediaGrid from './composer-media-grid.svelte';
	import ComposerMediaActions from './composer-media-actions.svelte';
	import PasteUploadList from './paste-upload-list.svelte';
	import SaveIndicator from './save-indicator.svelte';
	import { DraftCheck, draftIssues } from './compose/preflight.svelte';
	import ComposerValidationMenu from './composer-validation-menu.svelte';
	import InlineNotice from './inline-notice.svelte';
	import DestinationNoticeList from './destination-notice-list.svelte';
	import { destinationNotices, type DestinationNotice } from './compose/setting-rules';
	import TextCardPreview from './text-card-preview.svelte';
	import {
		supportsTextCards,
		textCardDefaultsFrom,
		textCardRequest,
		textCardIdentityForAccount,
		textCardRequestKey,
		savedTextCardPreviews,
		withTextCardImages,
		type TextCardResult
	} from '#lib/text-cards.ts';
	import WorkspaceSetupGuide from './workspace-setup-guide.svelte';
	import { formatSocialAccountName, getPlatformKey } from '#lib/utils.ts';
	import { CalendarDate } from '@internationalized/date';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { ui, type PendingPrompt } from '#lib/stores/ui.svelte.ts';
	import ReorderList from '#lib/components/reorder-list.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import {
		type PostItem,
		makeEmptyPost,
		getDraftSnapshot,
		hasAnyContent,
		type VariantPost,
		arraysEqual,
		makeVariantRecord,
		normalizeVariantRecord,
		variantRecordEquals
	} from './compose/draft-utils';
	import { platformTextLength, uniquePlatformLimits } from '#lib/platform-limits.ts';
	import {
		destinationAccountLabel as accountContextLabel,
		destinationPlatformName,
		readinessStateMessage
	} from './account-presentation';
	import { editorAccountIdAfterVariantLoad } from './compose/editor-target';
	import { isActionableAccountIssue } from './compose/account-attention';
	import {
		activeRequiredDestinationFields,
		requiredFieldIsMissing
	} from './compose/required-destination-fields';
	import { accountNeedsSegmentCopy } from './compose/segment-overrides';
	import {
		type LocalBlocker,
		composerIssues,
		isAccountSpecificIssue,
		issueConcernsAccount,
		uniqueIssueMessages,
		type ComposerIssue,
		type TargetedComposerIssue
	} from './compose/validation';
	import {
		composerDestinationSettings,
		invalidateDependentDestinationSettings
	} from './compose/destination-options';
	import { nextSlotChoice, pickerTimes } from './compose/schedule-slots';
	import { isTemporaryFailure, RetryLater } from './compose/retry-later';
	import { firstFreeTime } from '#lib/calendar/free-times.svelte.ts';
	import {
		isSchedulableInstant,
		workspaceClock,
		workspaceDateKeyFromISO,
		workspaceScheduleFromISO,
		workspaceScheduleToISO,
		parseScheduleDateParam
	} from './compose/schedule-timezone';
	import { scheduledDeleteQuestion } from '#lib/publications/delete-question.ts';
	import {
		parseComposerSettingOptionalString,
		type ComposerModeKey,
		type ComposerPublicationPayload,
		type ComposerSettings
	} from './compose/modes';
	import {
		buildComposerPublicationPayload,
		hydrateCanonicalPublication,
		nativeDescriptionKeyForProvider,
		parseComposerSettingsRecord,
		parseComposerSettingValue
	} from './compose/publication-codec';
	import { soundPreferences } from '#lib/stores/sound-preferences.svelte.ts';
	import { departures } from '#lib/departures/departures.svelte.ts';
	import { requestDestructiveAction } from '#lib/destructive-action.ts';
	import AppToast from './app-toast.svelte';
	import AppSelect from './app-select.svelte';
	import { toUserMessage, UserFacingError } from '#lib/errors.ts';
	import { destinationMediaRequirement } from './compose/destination-media';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { clearEditorHandoff, type ComposerRecoverySnapshot } from '#lib/editor-handoff.ts';
	import {
		parseComposerHandoffPayload,
		type ComposerHandoffPayload
	} from '#lib/composer/handoff-payload.ts';
	import type { DraftConflictProblem } from '#lib/draft-conflict.ts';
	import {
		ComposerClientError,
		ComposerSession,
		ComposerSessionError,
		type ComposerWorkspaceSwitchState,
		type PublicationDraft
	} from '#lib/composer/session.ts';
	import { composerErrorMessage } from '#lib/composer/error-presentation.ts';
	import {
		createComposerPublicationClient,
		publicationDraft
	} from '#lib/composer/publication-client.ts';
	import {
		buildComposerPreview,
		previewTextHighlighter,
		utf8MentionsToPreviewRanges
	} from '#lib/compose-preview.ts';
	import ComposerPreview from '#lib/components/composer-preview.svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { openPreviewWindow, type PreviewWindowSession } from '#lib/preview-window.ts';
	import { uploadMediaFile } from '#lib/media-upload-client.ts';
	import { composerURLs, firstComposerURL } from './compose/composer-links';
	import {
		presentProviderReadiness,
		type ProviderReadinessOperation,
		type ProviderReadinessPresentation
	} from '#lib/provider-readiness.ts';
	import { hasUnsettledPasteMediaUploads } from '#lib/composer/media-queue.ts';
	import { ComposerRewrite, type RewriteSource } from './compose/rewrite/composer-rewrite.svelte';
	import RewriteBar from './compose/rewrite/rewrite-bar.svelte';
	import { placeSpoken } from '#lib/voice-note/insert-text.ts';
	import VoiceNote from '#lib/voice-note/voice-note.svelte';
	import { postBuilderQueryAPI } from '#lib/query/post-builder.ts';
	import { ComposerLinkTracking } from './compose/link-tracking.svelte';
	import TrackedLinksButton from './compose/tracked-links-button.svelte';
	import {
		linkRanges,
		projectTrackedLinks,
		readTrackedLinks,
		remapTrackedLinks,
		validTrackedLinks
	} from './compose/tracked-links';
	import { ComposerMedia } from './compose/media.svelte';
	import { ComposerEditorHandoff } from './compose/editor-handoff.svelte';
	import { ComposerCapabilityResolver } from './compose/capability-resolver.svelte';
	import * as Sheet from '@openpost/ui/components/sheet';
	import { ComposerDestinationAction } from './compose/destination-action.svelte';
	import { ComposerAIBuilder } from './compose/ai-builder.svelte';
	import AIStrategySummary from './compose/ai-strategy-summary.svelte';
	import type {
		Capability,
		ComposerHost,
		ProviderSettingValue,
		Publication,
		SettingDefinition,
		SocialSet,
		ValidationIssue
	} from './compose/composer-host';

	interface Props {
		initialToolDraft?: PreparedToolDraft | null;
		initialPublication?: Publication | null;
		initialScheduleDate?: string | null;
		initialScheduleTime?: string | null;
		initialWorkspaceId?: string | null;
		initialAccountIds?: string[];
		initialMediaIds?: string[];
		onSuccess?: () => void;
		onDeleted?: () => void | Promise<void>;
		onDraftCreated?: (id: string) => void;
		onThreadStateChange?: (isThread: boolean) => void;
		onOpenVersionHistory?: () => void;
		onCopyAsDraft?: () => void | Promise<void>;
		copyingDraft?: boolean;
		hideSetupGuideOnDesktop?: boolean;
	}

	let {
		initialToolDraft = null,
		initialPublication = null,
		initialScheduleDate = null,
		initialScheduleTime = null,
		initialWorkspaceId = null,
		initialAccountIds = [],
		initialMediaIds = [],
		onSuccess,
		onDeleted,
		onDraftCreated,
		onThreadStateChange,
		onOpenVersionHistory,
		onCopyAsDraft,
		copyingDraft = false,
		hideSetupGuideOnDesktop = false
	}: Props = $props();
	const unsavedChangesKey = $props.id();
	const unsavedChanges = getOptionalUnsavedChanges();

	// The domain controllers below read and write composer state only through this host. Getters
	// are lazy, so they may reference state declared later in this script.
	const composer: ComposerHost = {
		get imageCaptionsUnavailable() {
			return writingHelp.data?.captions === false;
		},
		get isSubmitting() {
			return isSubmitting;
		},
		get validationIssues() {
			return validationIssues;
		},
		set validationIssues(value) {
			validationIssues = value;
		},
		get saveGeneration() {
			return saveGeneration;
		},
		get settingsByAccount() {
			return settingsByAccount;
		},
		set settingsByAccount(value) {
			settingsByAccount = value;
		},
		get segmentSettingsByPost() {
			return segmentSettingsByPost;
		},
		get mediaSettingsByAccount() {
			return mediaSettingsByAccount;
		},
		set mediaSettingsByAccount(value) {
			mediaSettingsByAccount = value;
		},
		get pageURL() {
			return page.url;
		},
		get activePost() {
			return activePost;
		},
		get settingsAccount() {
			return settingsAccount;
		},
		get settingsAccountId() {
			return settingsAccountId;
		},
		set settingsAccountId(value) {
			settingsAccountId = value;
		},
		get settingsDialogOpen() {
			return settingsDialogOpen;
		},
		set settingsDialogOpen(value) {
			settingsDialogOpen = value;
		},
		get textComposerMode() {
			return textComposerMode;
		},
		get captionMentionsByAccount() {
			return captionMentionsByAccount;
		},
		set captionMentionsByAccount(value) {
			captionMentionsByAccount = value;
		},
		get scheduleOverridesByAccount() {
			return scheduleOverridesByAccount;
		},
		set scheduleOverridesByAccount(value) {
			scheduleOverridesByAccount = value;
		},
		get attachmentRequirements() {
			return ai.aiAttachmentRequirements;
		},
		get mediaAltTexts() {
			return composerMedia.mediaAltTexts;
		},
		get composerDestroyed() {
			return composerDestroyed;
		},
		get selectedWorkspaceId() {
			return selectedWorkspaceId;
		},
		get publicationId() {
			return publicationId;
		},
		get error() {
			return error;
		},
		set error(value) {
			error = value;
		},
		get accounts() {
			return accounts;
		},
		get selectedAccountIds() {
			return selectedAccountIds;
		},
		set selectedAccountIds(value) {
			selectedAccountIds = value;
		},
		get selectedAccounts() {
			return selectedAccounts;
		},
		get selectedSocialSetId() {
			return selectedSocialSetId;
		},
		set selectedSocialSetId(value) {
			selectedSocialSetId = value;
		},
		get requestedOutputProfiles() {
			return requestedOutputProfiles;
		},
		set requestedOutputProfiles(value) {
			requestedOutputProfiles = value;
		},
		get formatLockedByAccount() {
			return formatLockedByAccount;
		},
		set formatLockedByAccount(value) {
			formatLockedByAccount = value;
		},
		get posts() {
			return posts;
		},
		set posts(value) {
			posts = value;
		},
		get activePostIndex() {
			return activePostIndex;
		},
		set activePostIndex(value) {
			activePostIndex = value;
		},
		get isThread() {
			return isThread;
		},
		get variants() {
			return variants;
		},
		set variants(value) {
			variants = value;
		},
		get activeVariantAccountId() {
			return activeVariantAccountId;
		},
		set activeVariantAccountId(value) {
			activeVariantAccountId = value;
		},
		get linkUrl() {
			return linkUrl;
		},
		set linkUrl(value) {
			linkUrl = value;
		},
		get composerMediaLimit() {
			return composerMediaLimit;
		},
		get hasPendingPasteMediaUploads() {
			return hasPendingPasteMediaUploads;
		},
		get imagePreparationContext() {
			return composerMedia.imagePreparationContext;
		},
		get mediaPickerOpen() {
			return mediaPickerOpen;
		},
		set mediaPickerOpen(value) {
			mediaPickerOpen = value;
		},
		get mediaPickerPostIndex() {
			return mediaPickerPostIndex;
		},
		set mediaPickerPostIndex(value) {
			mediaPickerPostIndex = value;
		},
		get mediaPickerInitialFiles() {
			return mediaPickerInitialFiles;
		},
		set mediaPickerInitialFiles(value) {
			mediaPickerInitialFiles = value;
		},
		get mediaPickerInitialMode() {
			return mediaPickerInitialMode;
		},
		set mediaPickerInitialMode(value) {
			mediaPickerInitialMode = value;
		},
		get resolvedCapabilities() {
			return capabilityResolver.resolvedCapabilities;
		},
		clearPickerMeme: () => ai.clearPickerMeme(),
		getVariantContent,
		getVariantPost,
		getVariantMediaIds,
		getEditorContentForPost,
		getEditorMediaIdsForPost,
		setEditorMediaIds,
		mergeMediaIds,
		settingsForAccount,
		visibleSettings,
		updateAccountSetting,
		joinedDescriptionKey,
		pasteMediaUploadBlocker: () => composerMedia.pasteMediaUploadBlocker(),
		saveMutationViewIsCurrent,
		sessionFor,
		canonicalPublicationForHandoff,
		composerHandoffPayload,
		restoreComposerHandoff,
		handleVariantChange,
		setPostContent,
		composerIssuePostIndex,
		accountContextLabel,
		prepareNewImageIds: (ids, workspaceId) => composerMedia.prepareNewImageIds(ids, workspaceId),
		hydrateMediaMetadata: (workspaceId, mediaIds, force) =>
			composerMedia.hydrateMediaMetadata(workspaceId, mediaIds, force),
		generateMissingMediaAltText: (mediaIds, postContext) =>
			composerMedia.generateMissingMediaAltText(mediaIds, postContext),
		saveDraft,
		scheduleAutoSave,
		includeConnectedAccounts,
		flushPendingDraft: flushPendingTextDraft,
		resolveCapabilities: () => capabilityResolver.resolveCapabilities(),
		scheduleCapabilityResolve: () => capabilityResolver.scheduleCapabilityResolve(),
		destinationSettingsForAccount,
		pollProjection,
		accountNeedsOwnSegmentCopy,
		refreshSavedTextCardPreviews,
		mediaAltTextForAccount: (mediaId, accountId) =>
			composerMedia.mediaAltTextForAccount(mediaId, accountId),
		startFirstComposition
	};
	let isEditMode = $derived(Boolean(initialPublication));

	let posts = $state<PostItem[]>([makeEmptyPost()]);
	let activePostIndex = $state(0);
	let publicationId = $state('');
	/** The failed post this draft corrects. */
	let correctsPublicationID = $state('');
	let copiedFrom = $state.raw<Publication['copied_from']>();
	let revision = $state(1);
	let reviewState = $state('');
	let lastInitializedPublicationId = $state<string | null>(null);
	let isSaving = $state(false);
	let isSubmitting = $state(false);
	let deliveryPublicationID = $state('');
	/** When the finished post goes out; empty when it was sent right away. */
	let deliveryScheduledAt = $state('');
	// The post is already on its way here, so a failed download only leaves the picture out.
	const departurePart = new OnDemand(
		() => import('#lib/departures/departure-view.svelte'),
		() => Boolean(deliveryPublicationID && !deliveryScheduledAt)
	);
	const landingPart = new OnDemand(
		() => import('#lib/departures/schedule-landing.svelte'),
		() => Boolean(deliveryPublicationID && deliveryScheduledAt)
	);
	// Provider notices for destinations that were just published, kept with the
	// result so later edits cannot change them.
	let publishedNotices = $state.raw<DestinationNotice[]>([]);
	let undoReorderIDs = $state<string[] | null>(null);
	let reorderScope = $state('');
	$effect(() => {
		const scope = `${selectedWorkspaceId}:${publicationId}`;
		if (scope !== reorderScope) {
			undoReorderIDs = null;
			reorderScope = scope;
		}
		if (
			undoReorderIDs &&
			(undoReorderIDs.length !== posts.length ||
				posts.some((post) => !undoReorderIDs?.includes(post.key)))
		)
			undoReorderIDs = null;
	});
	let isDeleting = $state(false);
	let showDeleteConfirm = $state(false);
	const deleteConfirmDialogPart = new OnDemand(
		() => import('./destructive-confirm-dialog.svelte'),
		() => showDeleteConfirm,
		() => (showDeleteConfirm = false)
	);
	let error = $state('');
	// The last failed draft save. Only this error clears when a later save works; one about
	// something the person asked for stays until they act on it.
	let saveError = '';
	/** The newest draft save failed. It runs again by itself when the reason can pass. */
	let saveFailed = $state(false);
	const saveRetry = new RetryLater(() => {
		if (isSubmitting || isSaving) saveRetry.schedule();
		else resumePendingSave();
	});
	let success = $state('');
	let activationPublicationID = $state('');
	let draftConflict = $state<DraftConflictProblem | null>(null);
	let conflictDialogOpen = $state(false);
	const conflictDialogPart = new OnDemand(
		() => import('./draft-conflict-dialog.svelte'),
		() => conflictDialogOpen,
		() => (conflictDialogOpen = false)
	);
	let linkUrl = $state('');
	/** A prompt opened from Prompts, shown above the editor until dismissed. */
	let writingPrompt = $state.raw<PendingPrompt | null>(null);
	let composerSettingsOpen = $state(false);
	const settingsSheetPart = new OnDemand(
		() => import('./compose/composer-settings-sheet.svelte'),
		() => composerSettingsOpen,
		() => (composerSettingsOpen = false)
	);
	let pollEditorPostKey = $state<string | null>(null);
	const sharedPollEditorPart = new OnDemand(
		() => import('./compose/shared-poll-editor.svelte'),
		() => Boolean(pollEditorPostKey) || posts.some((post) => Boolean(post.poll)),
		() => (pollEditorPostKey = null)
	);
	let sidePreviewVisible = $state(sidePreviewWanted());
	const wideLayout = new MediaQuery(SIDE_PREVIEW_WIDTH);

	// Below the side preview's width the preview opens in a sheet instead of a separate window.
	let compactPreviewOpen = $state(false);

	function showPreview(account?: SocialAccount) {
		if (wideLayout.current) {
			if (account) openAccountPreview(account);
			else toggleSidePreview();
			return;
		}
		if (account) sidePreviewAccountId = account.id;
		compactPreviewOpen = true;
	}

	function toggleSidePreview() {
		sidePreviewVisible = !sidePreviewVisible;
		rememberSidePreview(sidePreviewVisible);
	}

	let workspaces = $state.raw<Workspace[]>([]);
	let selectedWorkspaceId = $state<string>('');
	const compositionClaimedWorkspaceIDs = new SvelteSet<string>();
	const compositionClaimOrigins = new SvelteMap<string, string>();
	const compositionClaimPendingWorkspaceIDs = new SvelteSet<string>();
	let accounts = $state.raw<SocialAccount[]>([]);
	let selectedAccountIds = $state<string[]>([]);
	let destinationControl = $state<ReturnType<typeof SocialSetControl>>();
	let selectedSocialSetId = $state('');
	let capabilities = $state.raw<Capability[]>([]);
	let requestedOutputProfiles = $state<Record<string, string>>({});
	let formatLockedByAccount = $state<Record<string, boolean>>({});
	let scheduleOverridesByAccount = $state<Record<string, string>>({});
	let loadingWorkspaces = $state(true);
	let loadingAccounts = $state(false);
	let workspaceLoadError = $state('');
	let workspaceSettingsError = $state('');
	let workspaceChangeNotice = $state('');
	let scheduleNotice = $state('');
	let advancingStaleSchedule = false;
	let workspaceSwitchState = $state.raw<ComposerWorkspaceSwitchState | null>(null);
	const workspaceSwitchDialogPart = new OnDemand(
		() => import('./compose/workspace-switch-dialog.svelte'),
		() => workspaceSwitchState !== null,
		() => stayInComposerWorkspace()
	);
	let leaveEditorForWorkspaceID = '';
	let accountLoadError = $state('');
	let accountsWorkspaceId = $state('');
	let mentionDialogSequence = 0;
	let mentionDialog = $state.raw<{
		id: number;
		workspaceId: string;
		name: string;
		complete: (candidate: MentionCandidate) => void;
		session: QueryMutationSession;
	} | null>(null);
	$effect(() => {
		if (mentionDialog && mentionDialog.workspaceId !== selectedWorkspaceId) mentionDialog = null;
	});
	let accountRetryIds: string[] | undefined = undefined;
	let workspaceRequestSequence = 0;
	let accountRequestSequence = 0;
	let composerDestroyed = false;
	let nextSlotRequestSequence = 0;
	let saveGeneration = 0;
	let saveOperationSequence = 0;
	let composerSession: ComposerSession | null = null;
	let unsubscribeComposerSession: (() => void) | null = null;
	let allowNavigationOnce = false;

	let selectedDate = $state<CalendarDate | undefined>(undefined);
	let selectedTime = $state<string | null>(null);
	let suggestingSlot = $state(false);
	let showScheduleDialog = $state(false);
	let scheduleDialogSession = $state(0);
	let ScheduleDialog = $state<typeof import('./composer-schedule-dialog.svelte').default | null>(
		null
	);
	let randomDelayOverride = $state<string>('default');
	let repostOverride = $state<components['schemas']['Override']>({ mode: 'inherit' });

	const ai = new ComposerAIBuilder(composer);
	const requirementReviewPart = new OnDemand(
		() => import('./compose/composer-requirement-review.svelte'),
		() => Boolean(ai.requirementReviewId),
		() => (ai.requirementReviewId = '')
	);
	let toolDraftApplied = false;

	let variants = $state<Map<string, Record<string, VariantPost>>>(new Map());
	let activeVariantAccountId = $state<string | null>(null);

	const composerMedia = new ComposerMedia(composer);
	// Oversized images are fitted for each destination without user action, one at a time.
	$effect(() => {
		if (composerMedia.nextAutoFit()) untrack(() => void composerMedia.autoFitNext());
	});
	// Fitted copies follow All when its media changes.
	$effect(() => {
		void posts;
		void variants;
		untrack(() => composerMedia.releaseStaleFits());
	});
	composerMedia.onSharedMediaEdit = () => {
		sharedEdit = { ...sharedEdit, media: true };
	};
	const editorHandoff = new ComposerEditorHandoff(composer, composerMedia);
	const destinationActions = new ComposerDestinationAction(composer);
	const destinationActionDialogPart = new OnDemand(
		() => import('./compose/destination-action-dialog.svelte'),
		() => destinationActions.destinationActionOpen,
		() => (destinationActions.destinationActionOpen = false)
	);

	let settingsByAccount = $state<Record<string, ComposerSettings>>({});
	let captionMentionsByAccount = $state<
		Record<string, { field: string; body: string; mentions: MentionMetadata } | null>
	>({});
	const textCardResults = new SvelteMap<string, TextCardResult>();
	let textCardNoticeDismissed = $state(false);
	let savedCardPreviews = $state<Record<string, TextCardResult>>({});
	// Preserve authored destinations and rebuild text-card previews when the
	// account capabilities arrive after the draft.
	let savedRenditions: Publication['renditions'] | undefined;
	let segmentSettingsByPost = $state<Record<string, Record<string, ComposerSettings>>>({});
	let mediaSettingsByAccount = $state<Record<string, Record<string, ComposerSettings>>>({});
	let mediaPickerOpen = $state(false);
	const mediaPickerPart = new OnDemand(
		() => import('./media-picker.svelte'),
		() => mediaPickerOpen,
		() => (mediaPickerOpen = false)
	);
	let mediaPickerPostIndex = $state(0);
	let mediaPickerInitialFiles = $state.raw<File[]>([]);
	let mediaPickerInitialMode = $state<'upload' | 'meme'>('upload');
	let validationIssues = $state<ValidationIssue[]>([]);
	let settingsDialogOpen = $state(false);
	let initialSetting = $state('');
	$effect(() => {
		if (!settingsDialogOpen) initialSetting = '';
	});
	let settingsAccountId = $state('');

	const capabilityResolver = new ComposerCapabilityResolver(composer);

	let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
	let savedIndicatorTimer: ReturnType<typeof setTimeout> | null = null;
	const uiTimers = new Set<ReturnType<typeof setTimeout>>();

	function scheduleUiTimeout(callback: () => void, delayMs: number) {
		const timer = setTimeout(() => {
			uiTimers.delete(timer);
			if (!composerDestroyed) callback();
		}, delayMs);
		uiTimers.add(timer);
	}

	function clearUiTimers() {
		for (const timer of uiTimers) clearTimeout(timer);
		uiTimers.clear();
	}
	let savedIndicatorVisible = $state(false);
	let lastSavedSnapshot = $state('');
	let lastSavedScheduleAt = $state('');
	let appliedInitialContextKey = $state('');
	const previewSessions = new SvelteMap<string, PreviewWindowSession>();
	let pollCreationAccountID = $state<string | undefined>();
	let previewPollEditingKeys = new SvelteSet<string>();
	const randomDelayOptions = [0, 5, 10, 15, 30, 45, 60];
	const phoneLayout = new IsMobile();
	const accountControlLoading = $derived(
		loadingAccounts || (loadingWorkspaces && !accountsWorkspaceId)
	);
	const pollsUnknown = $derived(accountControlLoading || capabilities.length === 0);
	const canConnectAccounts = $derived(
		workspaceCtx.currentWorkspace?.id === selectedWorkspaceId &&
			(workspaceCtx.currentWorkspace?.can_connect ?? false)
	);
	let ConnectDialog = $state<
		typeof import('./compose/composer-connect-dialog.svelte').default | null
	>(null);
	let connectDialogOpen = $state(false);

	async function openConnectDialog() {
		ConnectDialog ??= (await import('./compose/composer-connect-dialog.svelte')).default;
		connectDialogOpen = true;
	}

	// A new account joins the draft's destinations; typing and selection stay as they were.
	async function includeConnectedAccounts(accountIDs: string[]) {
		if (!selectedWorkspaceId) return;
		const selection = [...new Set([...selectedAccountIds, ...accountIDs])];
		await loadAccounts(selectedWorkspaceId, selection, true);
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	async function handleAccountsConnected(accountIDs: string[]) {
		await includeConnectedAccounts(accountIDs);
		composerContentElement
			?.querySelector<HTMLElement>('[contenteditable="true"], textarea')
			?.focus();
	}
	const selectedWorkspaceSettingsReady = $derived(
		Boolean(selectedWorkspaceId) &&
			workspaceCtx.currentWorkspace?.id === selectedWorkspaceId &&
			workspaceCtx.settingsReady
	);

	function getComposerSession(workspaceId: string) {
		if (!composerSession || composerSession.workspaceId !== workspaceId) {
			unsubscribeComposerSession?.();
			composerSession = new ComposerSession({
				workspaceId,
				client: createComposerPublicationClient(workspaceId)
			});
			unsubscribeComposerSession = composerSession.subscribe((state) => {
				workspaceSwitchState = state.workspaceSwitch;
				if (state.publicationId) publicationId = state.publicationId;
				if (state.revision !== null) revision = state.revision;
				isSaving = state.phase === 'loading' || state.phase === 'saving';
				if (state.validationIssues.length > 0) {
					validationIssues = [...state.validationIssues];
				}
				if (state.conflict) {
					draftConflict = {
						code: 'draft_revision_conflict',
						detail: state.error
							? composerErrorMessage(state.error)
							: m.compose_update_draft_failed(),
						conflict: {
							aggregate_type: 'publication',
							aggregate_id: state.publicationId || publicationId,
							expected_revision: state.conflict.expectedRevision,
							current_revision: state.conflict.currentRevision,
							status: state.status || 'draft',
							changed_domains: []
						}
					};
					conflictDialogOpen = true;
				}
			});
		}
		return composerSession;
	}

	async function sessionFor(workspaceId: string, existingPublicationId = '') {
		const session = getComposerSession(workspaceId);
		if (existingPublicationId && session.snapshot.publicationId !== existingPublicationId) {
			await session.load(existingPublicationId);
		}
		return session;
	}

	const scheduleTimezoneLabel = $derived(workspaceCtx.settings.timezone || 'UTC');

	const activePost = $derived(posts[activePostIndex] ?? posts[0]);
	const isThread = $derived(posts.length > 1);
	const hasContent = $derived(hasAnyContent(posts));
	const hasPendingPasteMediaUploads = $derived(
		hasUnsettledPasteMediaUploads(composerMedia.pasteMediaUploads)
	);
	const canBuildPost = $derived(
		!isThread &&
			!activeVariantAccountId &&
			!isSubmitting &&
			!isSaving &&
			!hasPendingPasteMediaUploads
	);
	const totalChars = $derived(posts.reduce((sum, p) => sum + p.content.length, 0));
	const textComposerMode = $derived<ComposerModeKey>(isThread ? 'thread' : 'post');
	const autoSavesDraft = $derived(!isEditMode || initialPublication?.status === 'draft');
	const composerWorkspaceStateDirty = $derived(
		hasPendingPasteMediaUploads ||
			((hasContent || Boolean(lastSavedSnapshot)) && getSaveSnapshot() !== lastSavedSnapshot) ||
			Boolean(draftConflict)
	);
	const draftNotSaved = $derived(saveFailed && hasContent && composerWorkspaceStateDirty);
	// A quiet check stays after "Saved" fades, until the next change.
	const draftIsSaved = $derived(Boolean(publicationId) && !composerWorkspaceStateDirty);

	$effect(() => {
		unsavedChanges?.set(
			unsavedChangesKey,
			!loadingWorkspaces && !autoSavesDraft && composerWorkspaceStateDirty,
			m.compose_leave_without_saving(),
			// Workspace changes already have a save/discard/stay flow.
			{ guardWorkspaceSwitch: false }
		);
		return () => unsavedChanges?.clear(unsavedChangesKey);
	});
	const selectedAccounts = $derived(
		selectedAccountIds
			.map((id) => accounts.find((account) => account.id === id))
			.filter((account): account is SocialAccount => Boolean(account))
	);
	const textCardIdentities = $derived(
		Object.fromEntries(accounts.map((account) => [account.id, textCardIdentityForAccount(account)]))
	);
	const deliveryAccountLabels = $derived.by(() =>
		Object.fromEntries(accounts.map((account) => [account.id, accountLabel(account)]))
	);
	// Keep drafts permissive so one attachment can transition into a provider's
	// multi-image profile. Destination-specific limits are resolved and block
	// validation/publishing without discarding the user's media selection.
	const composerMediaLimit = MAX_COMPOSER_DRAFT_MEDIA;
	const settingsAccount = $derived(
		accounts.find((account) => account.id === settingsAccountId) ?? null
	);
	const settingsDialogFields = $derived(
		settingsAccount
			? visibleSettings(settingsAccount).filter(
					(field) =>
						!activePost?.poll ||
						activePost.poll.destinations[settingsAccount.id]?.mode === 'legacy' ||
						!field.key.startsWith('poll_')
				)
			: []
	);
	const settingsDialogValues = $derived(
		settingsAccount ? dialogSettingsForAccount(settingsAccount) : {}
	);
	const settingsDialogMedia = $derived(mediaForSettingsDialog());
	const coverImages = $derived.by(() => {
		const ids = new SvelteSet<string>();
		for (const post of posts) {
			for (const id of post.mediaIds) ids.add(id);
			for (const accountId of selectedAccountIds) {
				for (const id of getVariantMediaIds(accountId, post.key) ?? []) ids.add(id);
			}
		}
		return [...ids]
			.map((id) => ({
				id,
				mimeType: composerMedia.mediaMimeTypes.get(id) ?? '',
				size: composerMedia.mediaSizes.get(id)
			}))
			.filter((item) => item.mimeType.startsWith('image/'));
	});

	const settingsDialogMediaValues = $derived(
		settingsAccount ? mediaSettingsForDialog(settingsAccount) : {}
	);
	const requiredValuesByAccount = $derived(
		Object.fromEntries(
			selectedAccounts.map((account) => [account.id, dialogSettingsForAccount(account)])
		)
	);
	const publishNotices = $derived(
		destinationNotices(
			selectedAccountIds,
			capabilityResolver.resolvedCapabilities,
			requiredValuesByAccount,
			'publish'
		)
	);
	const activeAltTextMaxLength = $derived.by(() => {
		const scopeAccounts = activeVariantAccount ? [activeVariantAccount] : selectedAccounts;
		let tightest: number | undefined;
		for (const account of scopeAccounts) {
			const field = visibleSettings(account).find((item) => item.key === 'alt_text');
			const limit = field?.constraints?.max_length;
			if (limit !== undefined && limit > 0) {
				tightest = tightest === undefined ? limit : Math.min(tightest, limit);
			}
		}
		return tightest;
	});
	const editorMediaAltTexts = $derived.by(() => {
		const values = new SvelteMap(composerMedia.mediaAltTexts);
		if (activeVariantAccountId) {
			for (const [mediaId, settings] of Object.entries(mediaSettingsByAccount)) {
				const alt = parseComposerSettingOptionalString(settings[activeVariantAccountId]?.alt_text);
				if (alt !== undefined) values.set(mediaId, alt);
			}
		}
		return values;
	});
	const settingsDialogEmptyHint = $derived(
		settingsAccount && !settingsDialogFields.length && !settingsDialogMedia.length
			? settingsMediaHint(settingsAccount)
			: ''
	);
	function settingsMediaHint(account: SocialAccount): string {
		if (account.publishing_backend === 'zernio') {
			const requirement = mediaRequirement(account);
			return requirement ? mediaRequirementMessages[requirement]() : '';
		}
		return capabilityResolver.capabilityReadinessCurrent &&
			getPlatformKey(account.platform) === 'youtube' &&
			capabilityResolver.resolvedCapabilities[account.id]?.issues?.some(
				(issue) => issue.code === 'media_required'
			)
			? m.compose_settings_add_video_hint({ all: m.compose_all() })
			: '';
	}
	// Some networks have nothing to choose for a post. Their tab offers no settings.
	function hasDestinationSettings(account: SocialAccount): boolean {
		const hasMedia = activePost
			? (getVariantMediaIds(account.id, activePost.key) ?? activePost.mediaIds).length > 0
			: false;
		return (
			visibleSettings(account).some((setting) => setting.scope !== 'media_item' || hasMedia) ||
			(accountUsesManualFormat(account) && destinationFormatOptions(account).length > 1) ||
			Boolean(settingsMediaHint(account))
		);
	}

	const localBlockers = $derived(globalFormBlockers());
	const validationDestinations = $derived(
		selectedAccounts.map((account) => ({
			accountId: account.id,
			provider: getPlatformKey(account.platform),
			label: accountContextLabel(account)
		}))
	);
	const targetedRuntimeIssues = $derived.by(() =>
		selectedAccounts.flatMap<TargetedComposerIssue>((account) => {
			const provider = getPlatformKey(account.platform);
			const targetLabel = accountContextLabel(account);
			const readinessMessages = accountReadinessMessages(account);
			const recoveryMessage = accountNeedsReconnect(account)
				? accountReadiness(account, 'publish_immediate').action === 'reconnect'
					? readinessMessages[0]
					: readinessMessages.at(-1)
				: undefined;
			const runtimeMessages = uniqueIssueMessages([
				configuredPollErrorForAccount(account),
				...readinessMessages
			]).map<TargetedComposerIssue>((message, index) => ({
				id: `account-${account.id}-${index}-${message}`,
				message,
				recoveryHref:
					message === recoveryMessage ? resolveAppPath(accountRecoveryHref(account.id)) : undefined,
				accountId: account.id,
				targetLabel,
				provider
			}));
			const capabilityErrors = (capabilityResolver.resolvedCapabilities[account.id]?.issues ?? [])
				.filter((issue) => issue.severity === 'error')
				.map<TargetedComposerIssue>((issue, index) => ({
					id: `capability-${account.id}-${index}-${issue.code}-${issue.message}`,
					message: issue.message,
					severity: 'error',
					code: issue.code,
					accountId: account.id,
					targetLabel,
					provider,
					field: issue.field || undefined,
					segmentId: issue.segment_id || undefined,
					scopeId: issue.scope_id || undefined,
					mediaId: issue.media_id || undefined
				}));
			return [...runtimeMessages, ...capabilityErrors];
		})
	);
	const globalIssues = $derived(
		composerIssues(localBlockers, validationIssues, validationDestinations, targetedRuntimeIssues)
	);
	const firstGlobalError = $derived(
		globalIssues.find((issue) => issue.severity === 'error') ?? null
	);
	const draftCheck = new DraftCheck(() =>
		JSON.stringify([workspaceCtx.currentWorkspace?.id, getSaveSnapshot()])
	);
	const visibleGlobalIssues = $derived(
		hasContent ? [...globalIssues, ...draftIssues(draftCheck.result, validationDestinations)] : []
	);
	function checkDraft() {
		return draftCheck.run(async (signal) => {
			const draft = publicationPayload(publicationId || `publication-draft:${posts[0].key}`);
			const body = publicationId
				? { draft, publication_id: publicationId, expected_revision: revision }
				: { draft };
			const { data } = await client.POST('/publications/preflight', {
				signal,
				body
			});
			return data;
		});
	}
	const accountIssues = $derived.by(() =>
		Object.fromEntries(
			selectedAccounts
				.map((account) => [account.id, accountAttention(account)] as const)
				.filter(([, issues]) => issues.length > 0)
		)
	);
	// Saved validation issues stay visible but do not gate a new submission.
	const deliveryAccounts = $derived(
		selectedAccounts.map((account) => ({
			account,
			blockers: accountBlockers(account, true, false)
		}))
	);
	const sharedProviderKeys = $derived(
		new Set(selectedAccounts.map((account) => getPlatformKey(account.platform)))
	);
	const sharedTextIsYouTubeDescription = $derived(
		sharedProviderKeys.size === 1 && sharedProviderKeys.has('youtube')
	);
	type DeliveryOperation = Extract<
		ProviderReadinessOperation,
		'publish_immediate' | 'publish_scheduled'
	>;

	// Use the same readiness decision for the action and its explanation.
	function deliveryState(operation: DeliveryOperation) {
		if (!capabilityResolver.capabilityReadinessKnown) return { enabled: false, reasons: [] };
		const reasons = localBlockers.map((blocker) => blocker.message);
		let enabled = !hasPendingPasteMediaUploads && localBlockers.length === 0;
		for (const { account, blockers } of deliveryAccounts) {
			const readiness = accountReadiness(account, operation);
			if (readiness.canProceed && blockers.length === 0) continue;
			enabled = false;
			const network = destinationPlatformName(account);
			const messages = readiness.canProceed
				? blockers
				: [...blockers, readinessReason(account, readiness)];
			for (const message of messages) {
				reasons.push(message.includes(network) ? message : `${network}: ${message}`);
			}
		}
		return { enabled, reasons: uniqueIssueMessages(reasons) };
	}

	const hasNoAccounts = $derived(
		!accountControlLoading && !accountLoadError && accounts.length === 0
	);
	const immediate = $derived(deliveryState('publish_immediate'));
	const scheduled = $derived(deliveryState('publish_scheduled'));
	const canQuickSchedule = $derived(scheduled.enabled && selectedWorkspaceSettingsReady);
	// Why nobody knows yet whether the accounts can publish.
	const readinessWait = $derived.by(() => {
		if (capabilityResolver.resolveFailure === 'retrying') return m.compose_connection_retrying();
		if (capabilityResolver.resolveFailure) return m.compose_load_readiness_failed();
		return m.common_loading();
	});
	const publishDisabledReason = $derived.by(() => {
		if (hasNoAccounts) return m.compose_needs_connected_account();
		if (selectedAccounts.length === 0) return m.compose_publish_needs_destination();
		if (!capabilityResolver.capabilityReadinessKnown) return readinessWait;
		if (immediate.reasons.length === 1) return immediate.reasons[0];
		if (immediate.reasons.length > 1)
			return m.compose_fix_issues_to_publish({ count: immediate.reasons.length });
		return m.compose_publishing_issues();
	});
	const scheduleDisabledReason = $derived.by(() => {
		if (hasNoAccounts) return m.compose_needs_connected_account();
		if (selectedAccounts.length === 0) return m.compose_schedule_needs_destination();
		if (scheduled.enabled || !capabilityResolver.capabilityReadinessKnown) return readinessWait;
		if (scheduled.reasons.length === 1) return scheduled.reasons[0];
		if (scheduled.reasons.length > 1)
			return m.compose_fix_issues_to_schedule({ count: scheduled.reasons.length });
		return m.compose_publishing_issues();
	});
	// A draft that cannot be scheduled yet can still keep the date someone picked for it.
	const schedulePlan = $derived.by(() => {
		if (scheduled.enabled) return { mode: 'schedule' as const, note: '' };
		if (!autoSavesDraft) return { mode: 'blocked' as const, note: scheduleDisabledReason };
		if (hasNoAccounts) return { mode: 'plan' as const, note: m.compose_plan_until_connected() };
		if (selectedAccounts.length === 0)
			return { mode: 'plan' as const, note: m.compose_plan_until_account() };
		if (!capabilityResolver.capabilityReadinessKnown)
			return { mode: 'blocked' as const, note: readinessWait };
		const [first, ...others] = scheduled.reasons;
		if (!first) return { mode: 'plan' as const, note: m.compose_plan_until_fixed() };
		return {
			mode: 'plan' as const,
			note: others.length
				? m.compose_plan_until_issues({ issue: first, count: others.length })
				: m.compose_plan_until_issue({ issue: first })
		};
	});

	const canSaveEditedPost = $derived(
		hasContent &&
			selectedAccountIds.length > 0 &&
			(!(selectedDate && selectedTime) || scheduled.enabled)
	);

	const activeVariantAccount = $derived(
		activeVariantAccountId ? (accounts.find((a) => a.id === activeVariantAccountId) ?? null) : null
	);

	// Networks that join a multi-post thread into one post, for the visible tab.
	const joinedAccounts = $derived(
		posts.length > 1
			? (activeVariantAccount ? [activeVariantAccount] : selectedAccounts).filter(
					(account) =>
						capabilityResolver.resolvedCapabilities[account.id]?.segment_strategy === 'join'
				)
			: []
	);
	const visibleAccounts = $derived(
		activeVariantAccount ? [activeVariantAccount] : selectedAccounts
	);
	const activeAccountIssues = $derived(
		activeVariantAccount ? accountIssueMessages(activeVariantAccount) : []
	);
	// What the author last changed on All. The notice only covers that change.
	let sharedEdit = $state({ text: false, media: false });
	let keptSeparateAccountIds = $state.raw<string[]>([]);
	// Destinations the author customized whose text or media differs from the change just made on All.
	// Media fitted for a destination is derived from All, not customized.
	const skippedCustomAccounts = $derived(
		activeVariantAccountId || (!sharedEdit.text && !sharedEdit.media)
			? []
			: selectedAccounts.filter(
					(account) =>
						!keptSeparateAccountIds.includes(account.id) &&
						variants.has(account.id) &&
						skippedFields(account.id).length > 0
				)
	);
	const skippedCustomMessage = $derived.by(() => {
		const accounts = new Intl.ListFormat(getLocaleTag(), {
			style: 'long',
			type: 'conjunction'
		}).format(skippedCustomAccounts.map(accountContextLabel));
		const fields = new Set(skippedCustomAccounts.flatMap((account) => skippedFields(account.id)));
		if (fields.has('content') && fields.has('media'))
			return m.compose_custom_not_applied_both({ accounts });
		return fields.has('media')
			? m.compose_custom_not_applied_media({ accounts })
			: m.compose_custom_not_applied_text({ accounts });
	});
	// The side preview follows the open account tab; on All the author picks the network.
	let sidePreviewAccountId = $state('');
	const sidePreviewAccount = $derived(
		activeVariantAccount ??
			selectedAccounts.find((account) => account.id === sidePreviewAccountId) ??
			selectedAccounts[0] ??
			null
	);
	const activeVariantIsUnsynced = $derived(
		activeVariantAccountId ? variants.has(activeVariantAccountId) : false
	);
	const editorTextIsYouTubeDescription = $derived(
		activeVariantAccount
			? getPlatformKey(activeVariantAccount.platform) === 'youtube'
			: sharedTextIsYouTubeDescription
	);

	const editorTargetAccounts = $derived.by(() => {
		if (activeVariantAccountId) return activeVariantAccount ? [activeVariantAccount] : [];
		return selectedAccounts.filter((account) => !variants.has(account.id));
	});
	const editorPlatformLimits = $derived(
		uniquePlatformLimits(
			editorTargetAccounts,
			capabilityResolver.resolvedCapabilities,
			settingsByAccount
		)
	);

	const effectiveRandomDelayMinutes = $derived.by(() => {
		if (randomDelayOverride === 'default') return workspaceCtx.settings.random_delay_minutes;
		const value = Number(randomDelayOverride);
		return Number.isFinite(value)
			? Math.max(0, Math.round(value))
			: workspaceCtx.settings.random_delay_minutes;
	});
	const randomDelaySelectOptions = $derived.by(() => {
		const options = new SvelteSet(randomDelayOptions);
		const selected = Number(randomDelayOverride);
		if (randomDelayOverride !== 'default' && Number.isFinite(selected)) {
			options.add(selected);
		}
		return Array.from(options).sort((a, b) => a - b);
	});

	async function applyInitialScheduleDate(dateParam: string | null, timeParam: string | null) {
		const date = parseScheduleDateParam(dateParam);
		if (!date) return;
		if (date.compare(workspaceClock(scheduleTimezoneLabel).date) < 0) {
			error = m.compose_schedule_future();
			return;
		}
		let time = timeParam && /^([01]\d|2[0-3]):[0-5]\d$/.test(timeParam) ? timeParam : undefined;
		if (!time) {
			const workspaceId = selectedWorkspaceId;
			const context = appliedInitialContextKey;
			time = await firstFreeTime(workspaceId, date.toString(), effectiveRandomDelayMinutes).catch(
				() => undefined
			);
			if (
				composerDestroyed ||
				selectedWorkspaceId !== workspaceId ||
				appliedInitialContextKey !== context
			)
				return;
			// A full day still opens on that day, at the first time its posting hours allow.
			time ??= pickerTimes(date, workspaceCtx.settings, scheduleTimezoneLabel)[0] ?? '09:00';
		}
		selectedDate = date;
		selectedTime = time;
	}

	async function ensureComposerWorkspace(workspaceId: string) {
		const workspace = workspaces.find((candidate) => candidate.id === workspaceId);
		if (!workspace) throw new UserFacingError(m.workspace_load_failed());

		if (workspaceCtx.currentWorkspace?.id !== workspaceId) {
			await workspaceCtx.setWorkspace(workspace);
		} else if (!workspaceCtx.settingsReady) {
			await workspaceCtx.loadSettings(workspaceId);
		}

		if (!workspaceCtx.settingsReady || workspaceCtx.currentWorkspace?.id !== workspaceId) {
			throw new UserFacingError(m.compose_load_workspace_settings_failed());
		}
		workspaceSettingsError = '';
	}

	async function retryComposerWorkspaceSettings() {
		if (!selectedWorkspaceId || workspaceCtx.currentWorkspace?.id !== selectedWorkspaceId) return;
		workspaceSettingsError = '';
		await workspaceCtx.loadSettings(selectedWorkspaceId);
		if (!workspaceCtx.settingsReady) {
			workspaceSettingsError = m.compose_load_workspace_settings_failed();
		}
	}

	async function applyInitialComposerContext(
		dateParam: string | null,
		timeParam: string | null,
		workspaceParam: string | null,
		accountParams: string[]
	) {
		if (!dateParam && !timeParam && !workspaceParam && accountParams.length === 0) {
			appliedInitialContextKey = '';
			return;
		}

		const contextKey = `${dateParam ?? ''}|${timeParam ?? ''}|${workspaceParam ?? ''}|${accountParams.join(',')}`;
		if (contextKey === appliedInitialContextKey) return;
		appliedInitialContextKey = contextKey;

		const nextWorkspaceId =
			workspaceParam && workspaces.some((workspace) => workspace.id === workspaceParam)
				? workspaceParam
				: '';
		if (
			nextWorkspaceId &&
			(nextWorkspaceId !== selectedWorkspaceId ||
				workspaceCtx.currentWorkspace?.id !== nextWorkspaceId ||
				!workspaceCtx.settingsReady)
		) {
			try {
				await ensureComposerWorkspace(nextWorkspaceId);
			} catch (cause) {
				appliedInitialContextKey = '';
				workspaceLoadError = toUserMessage(cause, m.compose_load_workspace_settings_failed());
				return;
			}
			if (nextWorkspaceId !== selectedWorkspaceId) {
				composerMedia.pasteMediaUploadQueue.reset();
				linkTracking.reset();
				selectedWorkspaceId = nextWorkspaceId;
				variants = new Map();
				activeVariantAccountId = null;
				await loadAccounts(
					nextWorkspaceId,
					accountParams.length ? accountParams : undefined,
					accountParams.length > 0
				);
			} else if (accountsWorkspaceId !== nextWorkspaceId) {
				await loadAccounts(
					nextWorkspaceId,
					accountParams.length ? accountParams : undefined,
					accountParams.length > 0
				);
			}
		} else if (accountParams.length > 0 && selectedWorkspaceId) {
			await loadAccounts(selectedWorkspaceId, accountParams, true);
		}

		await applyInitialScheduleDate(dateParam, timeParam);
	}

	function sanitizeSelectedAccounts(validAccounts: SocialAccount[]) {
		const validIds = new Set(validAccounts.map((account) => account.id));
		const nextSelectedIds = selectedAccountIds.filter((id) => validIds.has(id));
		const nextSelectedIdSet = new Set(nextSelectedIds);
		if (!arraysEqual(nextSelectedIds, selectedAccountIds)) {
			selectedAccountIds = nextSelectedIds;
		}

		const nextVariants = new SvelteMap<string, Record<string, VariantPost>>();
		for (const [accountID, value] of variants.entries()) {
			if (validIds.has(accountID)) {
				nextVariants.set(accountID, value);
			}
		}
		if (nextVariants.size !== variants.size) {
			variants = nextVariants;
			activeVariantAccountId = editorAccountIdAfterVariantLoad(
				activeVariantAccountId,
				selectedAccountIds,
				nextVariants.keys()
			);
		}

		if (
			activeVariantAccountId &&
			(!nextSelectedIdSet.has(activeVariantAccountId) || !nextVariants.has(activeVariantAccountId))
		) {
			activeVariantAccountId = null;
		}

		composerMedia.pasteMediaUploadQueue.discardWhere((upload) => {
			const accountId = upload.target.variantAccountId;

			return (
				accountId !== null && (!nextSelectedIdSet.has(accountId) || !nextVariants.has(accountId))
			);
		});
	}

	function getScheduledAt(): string | undefined {
		if (!selectedDate || !selectedTime) return undefined;
		return workspaceScheduleToISO(selectedDate, selectedTime, scheduleTimezoneLabel);
	}

	function getSaveSnapshot(): string {
		const variantEntries = Array.from(variants.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([accountId, values]) => [
				accountId,
				Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)))
			]);
		const selectedAccountsSnapshot = [...selectedAccountIds].sort();
		return JSON.stringify({
			draft: getDraftSnapshot(posts),
			selectedAccounts: selectedAccountsSnapshot,
			selectedSocialSetId,
			requestedOutputProfiles,
			formatLockedByAccount,
			scheduleOverridesByAccount,
			variants: variantEntries,
			mediaAltTexts: Array.from(composerMedia.mediaAltTexts.entries()),
			linkUrl,
			settingsByAccount,
			captionMentionsByAccount,
			segmentSettingsByPost,
			mediaSettingsByAccount,
			aiAppliedStrategies: ai.aiAppliedStrategies,
			aiAttachmentRequirements: ai.aiAttachmentRequirements,
			scheduledDate: selectedDate?.toString() ?? null,
			selectedTime,
			randomDelayOverride,
			repostOverride,
			selectedWorkspaceId
		});
	}
	/** Until the account's own answer is here, what its network can do anywhere decides. */
	function mayHavePoll(account: SocialAccount): boolean {
		if (capabilityResolver.resolvedCapabilities[account.id])
			return supportsNativePoll(visibleSettings(account));
		const provider = getPlatformKey(account.platform);
		return capabilities.some(
			(capability) =>
				capability.provider === provider && supportsNativePoll(capability.settings ?? [])
		);
	}

	function settingsForAccount(account: SocialAccount): ComposerSettings {
		if (account.publishing_backend === 'zernio') {
			// Keep authored choices through the initial resolve, excluding the legacy
			// text-card default added when hydrating an Instagram post.
			const settings = { ...settingsByAccount[account.id] };
			delete settings.text_card;
			return normalizeSettings(account, settings, 'destination');
		}
		const defaults: ComposerSettings = supportsTextCards(getPlatformKey(account.platform))
			? { text_card: 'text_only' }
			: {};
		return normalizeSettings(
			account,
			{ ...defaults, ...settingsByAccount[account.id] },
			'destination'
		);
	}

	function segmentSettingsForAccount(account: SocialAccount): ComposerSettings {
		const post = activePost;
		if (!post) return {};
		return normalizeSettings(
			account,
			segmentSettingsByPost[post.key]?.[account.id] ?? {},
			'segment'
		);
	}

	function normalizeSettings(
		account: SocialAccount,
		current: ComposerSettings,
		scope: 'destination' | 'segment'
	): ComposerSettings {
		const next = { ...current };
		for (const field of visibleSettings(account)) {
			if (field.scope !== scope || next[field.key] !== undefined) continue;
			if (field.default !== undefined) next[field.key] = parseComposerSettingValue(field.default);
			else if (
				field.control === 'optional_boolean' ||
				field.key === 'caption_tracks' ||
				field.key === 'localizations'
			)
				continue;
			else if (field.type === 'boolean') next[field.key] = false;
			else next[field.key] = '';
		}
		return next;
	}

	function dialogSettingsForAccount(account: SocialAccount): ComposerSettings {
		const values = {
			...settingsForAccount(account),
			...segmentSettingsForAccount(account)
		};
		if (
			getPlatformKey(account.platform) === 'youtube' &&
			(String(values.description) !== values.description || !String(values.description).trim())
		) {
			values.description = posts[0]
				? (getVariantContent(account.id, posts[0].key) ?? posts[0].content)
				: '';
		}
		return values;
	}

	function visibleSettings(account: SocialAccount, post = activePost): SettingDefinition[] {
		const resolved = capabilityResolver.resolvedCapabilities[account.id];

		return composerDestinationSettings(
			getPlatformKey(account.platform),
			resolved?.output_profile || account.publishing_backend === 'zernio'
				? (resolved?.settings ?? [])
				: undefined,
			capabilities,
			requestedOutputProfiles[account.id] || resolved?.output_profile || ''
		).filter((field) => {
			if (
				['url', 'link_url', 'link_title', 'link_description'].includes(field.key) &&
				!(
					(post &&
						linkURL(
							post.link,
							account.id,
							getVariantContent(account.id, post.key) ?? post.content,
							{
								...settingsByAccount[account.id],
								...segmentSettingsByPost[post.key]?.[account.id]
							}
						)) ||
					linkUrl.trim()
				) &&
				!field.required
			) {
				return false;
			}
			return true;
		});
	}

	function mediaForSettingsDialog(): Array<{ id: string; label: string; mimeType: string }> {
		const mediaIDs = activePost
			? settingsAccount
				? (getVariantMediaIds(settingsAccount.id, activePost.key) ?? activePost.mediaIds)
				: getEditorMediaIdsForPost(activePost)
			: [];
		return mediaIDs.map((id, index) => ({
			id,
			label: `${m.compose_uploaded_media()} ${index + 1}`,
			mimeType: composerMedia.mediaMimeTypes.get(id) ?? 'application/octet-stream'
		}));
	}

	function mediaSettingsForDialog(account: SocialAccount): Record<string, ComposerSettings> {
		return Object.fromEntries(
			settingsDialogMedia.map((item) => [
				item.id,
				{ ...(mediaSettingsByAccount[item.id]?.[account.id] ?? {}) }
			])
		);
	}

	function pollProjection(post: PostItem, account: SocialAccount, tracked = true) {
		return resolvePollPreview(
			post.poll,
			account.id,
			visibleSettings(account),
			destinationPostText(post, account, tracked).body,
			segmentSettingsByPost[post.key]?.[account.id] ?? {}
		);
	}

	function updateSharedPoll(post: PostItem, poll: SharedPoll | undefined) {
		if (poll && !post.poll) {
			poll = {
				...poll,
				destinations: {
					...poll.destinations,
					...Object.fromEntries(
						selectedAccounts
							.filter((account) =>
								Boolean(segmentSettingsByPost[post.key]?.[account.id]?.poll_options)
							)
							.map((account) => [account.id, { mode: 'legacy' as const }])
					)
				}
			};
		}
		posts = posts.map((item) => (item.key === post.key ? { ...item, poll } : item));
		if (!poll && post.poll) {
			segmentSettingsByPost = {
				...segmentSettingsByPost,
				[post.key]: Object.fromEntries(
					Object.entries(segmentSettingsByPost[post.key] ?? {}).map(([id, settings]) => [
						id,
						post.poll?.destinations[id]?.mode === 'legacy' ? settings : clearPollSettings(settings)
					])
				)
			};
		}
		validationIssues = [];
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	function sharedPollError(post: PostItem, account: SocialAccount): string {
		const poll = post.poll;
		if (!poll) return '';
		const choice = poll.destinations[account.id];
		if (!choice) return m.compose_poll_decision();
		if (choice.mode === 'omit' || choice.mode === 'legacy') return '';
		const content = choice.mode === 'custom' ? choice.poll : poll;
		if (!content?.question.trim()) return m.compose_poll_question_required();
		const missing = content.options.findIndex((option) => !option.text.trim());
		if (missing >= 0) return m.compose_poll_option_required({ number: missing + 1 });
		if (content.options.length < 2) return m.compose_poll_minimum({ count: 2 });
		if (
			choice.mode !== 'text' &&
			posts.length > 1 &&
			capabilityResolver.resolvedCapabilities[account.id]?.segment_strategy === 'join'
		)
			return m.compose_poll_join_conflict();
		if (choice.mode === 'text') return '';
		const fields = visibleSettings(account);
		if (!supportsNativePoll(fields)) return m.compose_poll_unavailable();
		const definition = fields.find((field) => field.key === 'poll_options')!;
		if ((getVariantMediaIds(account.id, post.key) ?? post.mediaIds).length)
			return m.compose_poll_media_conflict();
		if (content.options.length > (definition.constraints?.max_items ?? 4))
			return m.compose_poll_maximum({ count: definition.constraints?.max_items ?? 4 });
		const maxLength = definition.constraints?.max_length;

		if (maxLength && content.options.some((option) => [...option.text.trim()].length > maxLength))
			return m.compose_poll_limit({ count: maxLength });
		if (
			(content.multiple && !fields.some((field) => field.key === 'poll_multiple')) ||
			(content.hide_totals && !fields.some((field) => field.key === 'poll_hide_totals'))
		)
			return m.compose_poll_feature_unsupported();
		if (
			fields.some((field) => field.key === 'poll_duration') &&
			![86400, 259200, 604800, 1209600].includes(content.duration_seconds)
		)
			return m.compose_poll_duration_invalid();

		return '';
	}

	function authoredPreviewForAccount(account: SocialAccount) {
		const joined =
			capabilityResolver.resolvedCapabilities[account.id]?.segment_strategy === 'join' &&
			posts.length > 1;
		const segments = posts.map((post) => {
			const mediaIds = getVariantMediaIds(account.id, post.key) ?? post.mediaIds;
			const resolvedText = destinationPostText(post, account);
			const projection = joined
				? {
						body: resolvedText.body,
						settings: segmentSettingsByPost[post.key]?.[account.id] ?? {}
					}
				: pollProjection(post, account);
			const mentions = utf8MentionsToPreviewRanges(resolvedText.body, resolvedText.mentions);
			return {
				id: post.key,
				text: projection.body,
				mentions,
				settings: resolveLinkPreview(
					post.link,
					account.id,
					getPlatformKey(account.platform),
					outgoingBody(post, account),
					{ ...settingsForAccount(account), ...projection.settings },
					mediaIds.length
				),
				url: previewLinkURL(post, account),
				media: mediaIds.map((id) => ({
					id,
					mimeType: composerMedia.mediaMimeTypes.get(id),
					altText: composerMedia.mediaAltTextForAccount(id, account.id),
					...composerMedia.mediaPreviewMetadata.get(id),
					settings: mediaSettingsByAccount[id]?.[account.id]
				}))
			};
		});
		if (joined) {
			const joinedParts: string[] = [];
			const joinedMentions: { start: number; end: number }[] = [];
			let offset = 0;
			for (const segment of segments) {
				const trimmed = segment.text.trim();
				if (!trimmed) continue;
				const leadTrim = segment.text.length - segment.text.trimStart().length;
				if (joinedParts.length > 0) offset += 2;
				for (const mention of segment.mentions ?? []) {
					const start = mention.start - leadTrim;
					const end = mention.end - leadTrim;
					if (start >= 0 && end > start && end <= trimmed.length) {
						joinedMentions.push({ start: offset + start, end: offset + end });
					}
				}
				joinedParts.push(trimmed);
				offset += trimmed.length;
			}
			let projection = {
				body: joinedParts.join('\n\n'),
				settings: segments[0].settings
			};
			for (const post of posts) {
				if (
					post.poll?.destinations[account.id]?.mode === 'text' ||
					post.poll?.destinations[account.id]?.mode === 'omit'
				) {
					projection = resolvePollPreview(
						post.poll,
						account.id,
						visibleSettings(account),
						projection.body,
						projection.settings
					);
				}
			}
			const seenMediaIds = new SvelteSet<string>();
			const joinedMedia = segments
				.flatMap((segment) => segment.media)
				.filter((item) => {
					if (seenMediaIds.has(item.id)) return false;
					seenMediaIds.add(item.id);
					return true;
				});
			segments.splice(0, segments.length, {
				...segments[0],
				text: projection.body,
				mentions: joinedMentions.length > 0 ? joinedMentions : undefined,
				media: joinedMedia,
				url: joinedPreviewLinkURL(account),
				settings: resolveLinkPreview(
					posts[0].link,
					account.id,
					getPlatformKey(account.platform),
					outgoingJoinedBody(account),
					{ ...settingsForAccount(account), ...projection.settings },
					segments.reduce((count, segment) => count + segment.media.length, 0)
				)
			});
		}
		const destinationSettings = destinationSettingsForAccount(account);
		return buildComposerPreview({
			account,
			mode: textComposerMode,
			outputProfile:
				requestedOutputProfiles[account.id] ??
				capabilityResolver.resolvedCapabilities[account.id]?.output_profile,
			segments,
			destinationSettings,
			title: nativePreviewTitle(account),
			linkUrl: segments[0]?.url ?? '',
			createdAtLabel: selectedDate && selectedTime ? formatScheduledDisplay() : undefined
		});
	}

	function cardRequestForAccount(account: SocialAccount, model?: PreviewModel) {
		return textCardRequest(
			account.id,
			getPlatformKey(account.platform),
			() => model ?? authoredPreviewForAccount(account),
			settingsForAccount(account),
			requestedOutputProfiles[account.id] ||
				capabilityResolver.resolvedCapabilities[account.id]?.output_profile ||
				''
		);
	}

	// Catalogue text-card defaults for one account, resolved once from the
	// account's resolved capability (falling back to the capability catalogue
	// while it is still resolving) and merged into settings before the request
	// key is computed, so omitted styling follows the catalogue.
	function textCardDefaultsForAccount(account: SocialAccount): ComposerSettings {
		return textCardDefaultsFrom(
			capabilityResolver.resolvedCapabilities[account.id] ?? visibleSettings(account)
		);
	}

	// Rebuild the stored text-card previews with the catalogue defaults the
	// current capabilities resolve to, so omitted styling keys from API-created
	// publications still match the preview request key.
	function refreshSavedTextCardPreviews(): void {
		const previews: Record<string, TextCardResult> = {};
		for (const rendition of savedRenditions ?? []) {
			const account = selectedAccounts.find(
				(candidate) => candidate.id === rendition.social_account_id
			);
			const defaults = account
				? textCardDefaultsForAccount(account)
				: textCardDefaultsFrom(capabilities.flatMap((capability) => capability.settings ?? []));
			Object.assign(previews, savedTextCardPreviews([rendition], textCardIdentities, defaults));
		}
		savedCardPreviews = previews;
	}

	function previewForAccount(account: SocialAccount) {
		const model = authoredPreviewForAccount(account);
		const cardRequest = cardRequestForAccount(account, model);
		if (!cardRequest) return model;
		const requestKey = textCardRequestKey(
			cardRequest,
			textCardIdentityForAccount(account),
			textCardDefaultsForAccount(account)
		);
		const saved = savedCardPreviews[account.id];
		const result = saved?.key === requestKey ? saved : textCardResults.get(account.id);
		return result?.key === requestKey ? withTextCardImages(model, result.images) : model;
	}

	const textCardAccounts = $derived(
		selectedAccounts.filter((account) => cardRequestForAccount(account))
	);

	// Cards are drawn by the server, so ask only for the ones on screen.
	const visibleTextCardAccounts = $derived.by(() => {
		const sidePreviewShown = wideLayout.current ? sidePreviewVisible : compactPreviewOpen;
		return textCardAccounts.filter(
			({ id }) =>
				previewSessions.has(id) ||
				id === activeVariantAccount?.id ||
				(sidePreviewShown && id === sidePreviewAccount?.id)
		);
	});

	function openAccountPreview(account: SocialAccount) {
		previewSessions.get(account.id)?.close();
		const session = openPreviewWindow(account.id, previewForAccount(account));
		if (!session) {
			error = m.preview_open_failed();
			return;
		}
		previewSessions.set(account.id, session);
	}

	$effect(() => {
		for (const [accountId, session] of previewSessions) {
			const account = accounts.find((candidate) => candidate.id === accountId);
			if (!account || !selectedAccountIds.includes(accountId)) {
				session.close();
				previewSessions.delete(accountId);
				continue;
			}
			session.update(previewForAccount(account));
		}
	});

	function updateAccountSetting(account: SocialAccount, key: string, value: ProviderSettingValue) {
		const caption = captionMentionsByAccount[account.id];
		if (caption?.field === key && caption.body !== String(value ?? '')) {
			const body = String(value ?? '');
			captionMentionsByAccount = {
				...captionMentionsByAccount,
				[account.id]: {
					...caption,
					body,
					mentions: remapMentionMetadata(caption.body, body, caption.mentions) ?? {
						version: 1,
						spans: []
					}
				}
			};
		}
		const definition = visibleSettings(account).find((field) => field.key === key);
		if (key === 'url' || key === 'link_url') {
			const uri = String(value ?? '').trim();
			posts = posts.map((post) => {
				if (definition?.scope === 'segment' && post.key !== activePost?.key) return post;
				const link = post.link ?? initialLinkDraft(post);
				return {
					...post,
					link: {
						...link,
						destinations: {
							...link.destinations,
							[account.id]: uri ? { mode: 'custom', url: uri } : { mode: 'post' }
						}
					}
				};
			});
		}
		if (definition?.scope === 'segment') {
			const post = activePost;
			if (!post) return;
			const invalidated = invalidateDependentDestinationSettings(
				visibleSettings(account).filter((field) => field.scope === 'segment'),
				segmentSettingsByPost[post.key]?.[account.id] ?? {},
				key,
				value
			);
			segmentSettingsByPost = {
				...segmentSettingsByPost,
				[post.key]: {
					...(segmentSettingsByPost[post.key] ?? {}),
					[account.id]: parseComposerSettingsRecord(invalidated.values ?? {})
				}
			};
		} else {
			const invalidated = invalidateDependentDestinationSettings(
				visibleSettings(account).filter((field) => field.scope === 'destination'),
				settingsForAccount(account),
				key,
				value
			);
			settingsByAccount = {
				...settingsByAccount,
				[account.id]: parseComposerSettingsRecord(invalidated.values ?? {})
			};
			if (invalidated.optionSources.length > 0) {
				const invalidSources = new Set(invalidated.optionSources);
				capabilityResolver.destinationOptionsByAccount = {
					...capabilityResolver.destinationOptionsByAccount,
					[account.id]: Object.fromEntries(
						Object.entries(capabilityResolver.destinationOptionsByAccount[account.id] ?? {}).filter(
							([source]) => !invalidSources.has(source)
						)
					)
				};
				capabilityResolver.destinationOptionCursorsByAccount = {
					...capabilityResolver.destinationOptionCursorsByAccount,
					[account.id]: Object.fromEntries(
						Object.entries(
							capabilityResolver.destinationOptionCursorsByAccount[account.id] ?? {}
						).filter(([source]) => !invalidSources.has(source))
					)
				};
				for (const source of invalidated.optionSources) {
					void capabilityResolver.loadDestinationOptions(account, true, source);
				}
			}
		}
		validationIssues = [];
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	function updateMediaAccountSetting(
		account: SocialAccount,
		mediaID: string,
		key: string,
		value: ProviderSettingValue
	) {
		for (let index = 0; index < posts.length; index++) {
			const ids = getVariantMediaIds(account.id, posts[index].key) ?? posts[index].mediaIds;
			if (ids.includes(mediaID)) composerMedia.setVariantMediaIds(account.id, index, [...ids]);
		}
		mediaSettingsByAccount = {
			...mediaSettingsByAccount,
			[mediaID]: {
				...(mediaSettingsByAccount[mediaID] ?? {}),
				[account.id]: {
					...(mediaSettingsByAccount[mediaID]?.[account.id] ?? {}),
					[key]: parseComposerSettingValue(value)
				}
			}
		};
		validationIssues = [];
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	async function uploadCaptionFile(file: File) {
		if (!selectedWorkspaceId) throw new UserFacingError(m.compose_please_select_workspace());
		const uploaded = await uploadMediaFile({ workspaceId: selectedWorkspaceId, file });
		return uploaded.id;
	}

	async function uploadDestinationSettingFile(
		setting: SettingDefinition,
		file: File,
		metadata?: { sourceMediaId: string; timestampMs: number }
	) {
		const account = settingsAccount;
		if (!account || !selectedWorkspaceId) {
			throw new UserFacingError(m.compose_please_select_workspace());
		}
		const uploaded = await uploadMediaFile({
			workspaceId: selectedWorkspaceId,
			file,
			parentMediaId: metadata?.sourceMediaId ?? ''
		});
		updateAccountSetting(account, setting.key, uploaded.id);
	}

	function configuredPollError(): string {
		for (const account of selectedAccounts) {
			const issue = configuredPollErrorForAccount(account);
			if (issue)
				return m.compose_account_error({ account: accountContextLabel(account), message: issue });
		}
		return '';
	}

	function configuredPollErrorForAccount(account: SocialAccount): string {
		for (const post of posts) {
			const sharedError = sharedPollError(post, account);
			if (sharedError) return sharedError;
			if (post.poll && post.poll.destinations[account.id]?.mode !== 'legacy') continue;
			const definition = visibleSettings(account).find(
				(setting) => setting.key === 'poll_options' && setting.scope === 'segment'
			);
			if (!definition) continue;
			const raw = segmentSettingsByPost[post.key]?.[account.id]?.poll_options;
			if (String(raw) !== raw || raw === '') continue;
			const options = String(raw).split('\n');
			const minimum = Math.max(2, definition.constraints?.min_items ?? 2);
			if (options.length < minimum) return m.compose_poll_minimum({ count: minimum });
			const emptyIndex = options.findIndex((option) => option.trim() === '');
			if (emptyIndex >= 0) {
				return m.compose_poll_option_required({ number: emptyIndex + 1 });
			}
			const maximum = Math.max(minimum, definition.constraints?.max_items ?? 4);
			if (options.length > maximum) return m.compose_poll_maximum({ count: maximum });
		}
		return '';
	}

	function globalFormBlockers(): LocalBlocker[] {
		const blockers: LocalBlocker[] = [];
		if (!selectedWorkspaceId) blockers.push({ message: m.compose_choose_workspace_blocker() });
		if (selectedAccountIds.length === 0)
			blockers.push({ message: m.compose_choose_account_blocker(), place: 'accounts' });
		if (!hasContent) blockers.push({ message: m.compose_please_enter_content(), place: 'text' });
		if (
			isThread &&
			posts.filter((post) => post.content.trim() || post.mediaIds.length > 0 || post.poll).length <
				2
		) {
			blockers.push({ message: m.compose_thread_minimum(), place: 'text' });
		}
		const pasteUploadIssue = composerMedia.pasteMediaUploadIssue();
		if (pasteUploadIssue) blockers.push({ message: pasteUploadIssue });
		// A lost connection is not something to fix in the post.
		if (
			capabilityResolver.resolveFailure === 'refused' &&
			capabilityResolver.capabilityResolveError
		)
			blockers.push({ message: capabilityResolver.capabilityResolveError });
		if (composerMedia.fittingImageId) blockers.push({ message: m.common_preparing_image() });
		return blockers;
	}

	function accountBlockers(
		account: SocialAccount,
		includeShared = true,
		includeServerValidation = true
	): string[] {
		const provider = getPlatformKey(account.platform);
		return uniqueIssueMessages([
			...(capabilityResolver.resolvedCapabilities[account.id]?.issues ?? [])
				.filter(
					(issue) => issue.severity === 'error' && (includeShared || isAccountSpecificIssue(issue))
				)
				.map((issue) => issue.message),
			...(includeServerValidation
				? validationIssues
						.filter(
							(issue) =>
								issue.severity === 'error' &&
								(includeShared || isAccountSpecificIssue(issue)) &&
								issueConcernsAccount(issue, { accountId: account.id, provider })
						)
						.map((issue) => issue.message)
				: []),
			configuredPollErrorForAccount(account)
		]);
	}

	function accountReadiness(
		account: SocialAccount,
		operation: DeliveryOperation
	): ProviderReadinessPresentation {
		const resolved = capabilityResolver.resolvedCapabilities[account.id];
		const decision =
			operation === 'publish_immediate'
				? resolved?.immediate_readiness
				: resolved?.scheduled_readiness;
		return presentProviderReadiness(decision, operation);
	}

	function readinessReason(
		account: SocialAccount,
		presentation: ProviderReadinessPresentation
	): string {
		if (
			account.publishing_backend === 'zernio' &&
			!account.zernio_managed &&
			presentation.state === 'reconnect_required'
		) {
			return m.accounts_zernio_check_connection();
		}
		return readinessStateMessage(presentation.state, destinationPlatformName(account));
	}

	function accountReadinessMessages(account: SocialAccount): string[] {
		if (!capabilityResolver.capabilityReadinessKnown) return [];
		const immediate = accountReadiness(account, 'publish_immediate');
		const scheduled = accountReadiness(account, 'publish_scheduled');
		return readinessNoticeMessages(
			{
				quiet: immediate.quiet,
				reason: immediate.quiet ? '' : readinessReason(account, immediate)
			},
			{
				quiet: scheduled.quiet,
				reason: scheduled.quiet ? '' : readinessReason(account, scheduled)
			},
			{
				publishNow: (reason) => m.compose_publish_now_readiness({ reason }),
				schedule: (reason) => m.compose_schedule_readiness({ reason })
			}
		);
	}

	// Workspace-owned Zernio credentials need a key check before reconnecting.
	function accountNeedsReconnect(account: SocialAccount): boolean {
		if (!capabilityResolver.capabilityReadinessKnown) return false;
		if (account.publishing_backend === 'zernio' && !account.zernio_managed) return false;
		return (['publish_immediate', 'publish_scheduled'] as const).some(
			(operation) => accountReadiness(account, operation).action === 'reconnect'
		);
	}

	function accountRecoveryHref(accountID?: string): string {
		return accountID
			? `/settings?tab=accounts&account_id=${encodeURIComponent(accountID)}`
			: '/settings?tab=accounts';
	}

	function operationReadinessBlocker(operation: DeliveryOperation): string {
		if (!capabilityResolver.capabilityReadinessKnown) return m.compose_load_readiness_failed();
		for (const account of selectedAccounts) {
			const presentation = accountReadiness(account, operation);
			if (presentation.canProceed) continue;
			const reason = readinessReason(account, presentation);
			return operation === 'publish_immediate'
				? m.compose_publish_now_readiness({ reason })
				: m.compose_schedule_readiness({ reason });
		}
		return '';
	}

	/** Why a post could not go out: what the server refused on the post, else the account's state. */
	async function deliveryFailure(
		cause: unknown,
		operation: DeliveryOperation
	): Promise<{ message: string; issue: ComposerIssue | null }> {
		const publishing = operation === 'publish_immediate';
		if (cause instanceof ComposerClientError && cause.issues.length > 0) {
			validationIssues = [...cause.issues];
			const issue = firstValidationIssue();
			if (issue) {
				const summary = { issue: blockingIssueSummary(issue) };
				return {
					issue,
					message: publishing
						? m.compose_fix_before_publishing(summary)
						: m.compose_fix_before_scheduling(summary)
				};
			}
		}
		const readinessFailure = (await capabilityResolver.resolveCapabilitiesCurrent())
			? operationReadinessBlocker(operation)
			: capabilityResolver.capabilityResolveError || m.compose_load_readiness_failed();
		if (readinessFailure) return { issue: firstGlobalError, message: readinessFailure };
		return {
			issue: null,
			message: toUserMessage(
				cause,
				publishing ? m.compose_publish_failed() : m.compose_schedule_failed()
			)
		};
	}

	// Settings the composer already asks for under the editor.
	function requiredFieldsFor(account: SocialAccount) {
		return activeRequiredDestinationFields(
			[account.id],
			capabilityResolver.resolvedCapabilities,
			requiredValuesByAccount
		);
	}

	function accountIssueMessages(account: SocialAccount): string[] {
		const provider = getPlatformKey(account.platform);
		const sourcePosts = isThread ? posts : activePost ? [activePost] : [];
		const resolved = capabilityResolver.resolvedCapabilities[account.id];
		const askedFields = new Set(requiredFieldsFor(account).map((field) => field.setting.key));
		const askedInPlace = (issue: ValidationIssue) =>
			issue.code === 'format_selection_required' ||
			(issue.code === 'setting_required' && askedFields.has(issue.field ?? ''));
		// Once server capabilities resolve for an account, they are authoritative; only fall
		// back to client-side media warnings before resolution (and never for generated cards).
		const mediaWarnings =
			account.publishing_backend === 'zernio' || cardRequestForAccount(account) || resolved
				? []
				: sourcePosts.flatMap((post) => {
						const mediaIds = getVariantMediaIds(account.id, post.key) ?? post.mediaIds;
						return providerMediaWarningMessages(
							provider,
							mediaCapabilityItemsFromIds(
								mediaIds,
								composerMedia.mediaMimeTypes,
								composerMedia.mediaSizes
							)
						);
					});
		return uniqueIssueMessages([
			configuredPollErrorForAccount(account),
			...accountReadinessMessages(account),
			...[
				...(resolved?.issues ?? []),
				...validationIssues.filter((issue) =>
					issueConcernsAccount(issue, { accountId: account.id, provider })
				)
			]
				.filter(
					(issue) =>
						isAccountSpecificIssue(issue) && isActionableAccountIssue(issue) && !askedInPlace(issue)
				)
				.map((issue) => issue.message),
			...mediaWarnings
		]);
	}

	// What still needs attention on a destination. An empty post has nothing to fix yet, so
	// choices such as a Discord channel only count once there is something to publish.
	function accountAttention(account: SocialAccount): string[] {
		const issues = accountIssueMessages(account);
		if (!hasContent) return issues;
		const values = requiredValuesByAccount[account.id] ?? {};
		const missing = requiredFieldsFor(account)
			.filter(({ setting }) => requiredFieldIsMissing(setting, values))
			.map(({ setting }) => m.compose_choose_value({ field: settingLabel(setting) }));
		if (capabilityResolver.resolvedCapabilities[account.id]?.format_selection_required)
			missing.push(m.common_choose_a_format());
		return uniqueIssueMessages([...issues, ...missing]);
	}

	function composerIssuePostIndex(issue: ComposerIssue): number {
		for (const identifier of [issue.scopeId, issue.segmentId]) {
			if (!identifier) continue;
			const directIndex = posts.findIndex((post) => post.key === identifier);
			if (directIndex >= 0) return directIndex;
			const legacyIndex = Number(identifier.match(/:(\d+)$/)?.[1] ?? Number.NaN);
			if (Number.isInteger(legacyIndex) && legacyIndex >= 0 && legacyIndex < posts.length) {
				return legacyIndex;
			}
		}
		if (issue.mediaId) {
			return posts.findIndex((post) => {
				if (post.mediaIds.includes(issue.mediaId!)) return true;
				return issue.accountId
					? (getVariantMediaIds(issue.accountId, post.key) ?? []).includes(issue.mediaId!)
					: false;
			});
		}
		return -1;
	}

	let pendingTextFocus = $state<{ accountId: string; key: string }>();

	function focusIssueTarget(target: HTMLElement | null) {
		target?.scrollIntoView({
			block: 'center',
			behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
		});
		target?.focus({ preventScroll: true });
	}

	// An account's preview loads after its tab opens and pushes what follows it down. Any input
	// from the author ends this, so it never scrolls against them.
	function keepInViewWhileLoading(target: HTMLElement) {
		const column = target.closest('[data-testid="composer-notes"]')?.parentElement;
		if (!column) return;
		const done = new AbortController();
		const observer = new ResizeObserver(() =>
			target.scrollIntoView({ block: 'center', behavior: 'instant' })
		);
		observer.observe(column);
		done.signal.addEventListener('abort', () => observer.disconnect());
		for (const type of ['pointerdown', 'wheel', 'keydown'])
			window.addEventListener(type, () => done.abort(), { signal: done.signal, passive: true });
		setTimeout(() => done.abort(), 2000);
	}

	// A new post is for writing, so on desktop the cursor is already in the editor. Touch keeps
	// the keyboard closed, and anyone already typing elsewhere keeps their place.
	$effect(() => {
		const key = posts[0]?.key;
		if (!key || isEditMode || !window.matchMedia('(pointer: fine)').matches) return;
		untrack(() => {
			if (hasContent || publicationId) return;
			void tick().then(() => {
				const active = document.activeElement;
				if (active && active !== document.body && !active.matches('a, button')) return;
				if (document.querySelector('[role="dialog"]')) return;
				document.getElementById('post-textarea-0')?.focus({ preventScroll: true });
			});
		});
	});

	// Words typed before the app had loaded move into the editor once, with their caret.
	function takeStartWriting() {
		return handOverStartWriting(({ text, caret, files, focused }) => {
			const editor = editors[posts[0]?.key];
			if (composerDestroyed || !editor?.editable()) return false;
			if (text) editor.insertText(text);
			if (focused) editor.focusAt(text ? caret : editor.caretOffset());
			if (files.length) composerMedia.addFiles(files, 0);
			return true;
		});
	}

	// A destination preview loads asynchronously. Its editor can mount after the tab switch.
	function focusMountedText(node: HTMLElement, key: string) {
		const request = pendingTextFocus;
		if (!request || request.key !== key || request.accountId !== activeVariantAccountId) return;
		void tick().then(() => {
			if (!node.isConnected || pendingTextFocus !== request) return;
			pendingTextFocus = undefined;
			focusIssueTarget(node.querySelector<HTMLElement>('[role="textbox"]'));
		});
	}

	async function focusComposerIssue(issue: ComposerIssue) {
		pendingTextFocus = undefined;
		if (issue.mediaId) composerMedia.previewMediaOpen = true;

		const postIndex = composerIssuePostIndex(issue);
		if (postIndex >= 0) activePostIndex = postIndex;

		const account = issue.accountId
			? selectedAccounts.find((candidate) => candidate.id === issue.accountId)
			: null;
		// A choice the composer already asks for under the post is made there, on the account's tab.
		if (account && issue.field) {
			activeVariantAccountId = account.id;
			await tick();
			const asked = document.getElementById(`required-${account.id}-${issue.field}`);
			if (asked) {
				focusIssueTarget(asked);
				keepInViewWhileLoading(asked);
				return;
			}
		}
		const destinationSetting =
			account && issue.field
				? visibleSettings(account).find((setting) => setting.key === issue.field)
				: null;
		const targetsTextField = ['body', 'description', 'source_text', 'text'].includes(
			issue.field ?? ''
		);
		if (account && destinationSetting) {
			initialSetting = destinationSetting.key;
			activeVariantAccountId = account.id;
			capabilityResolver.openDestinationSettings(account);
		} else if (account && targetsTextField && postIndex >= 0) {
			activeVariantAccountId =
				issue.field === 'text' || variants.has(account.id) ? account.id : null;
			if (activeVariantAccountId) {
				pendingTextFocus = { accountId: account.id, key: posts[postIndex].key };
				return;
			}
		} else if (account) {
			activeVariantAccountId = account.id;
		}

		await tick();
		let target: HTMLElement | null = null;
		if (destinationSetting) {
			// The lazy settings dialog owns focus once its fields mount.
			return;
		} else if (account && issue.field === 'media' && !issue.mediaId) {
			target = document.getElementById('composer-variant-add-media');
		} else if (issue.mediaId) {
			target = document.querySelector<HTMLElement>(
				`${composerMedia.previewMediaOpen && activeVariantAccountId ? '[data-testid="composer-media-editor"] ' : ''}[data-composer-media-id="${CSS.escape(issue.mediaId)}"]`
			);
		} else if (postIndex >= 0) {
			target = document.getElementById(`post-textarea-${postIndex}`);
		} else if (account) {
			target = document.getElementById(`composer-destination-${account.id}`);
		} else if (issue.place === 'accounts') {
			target = document.querySelector<HTMLElement>('[data-testid="composer-account-control"]');
			target?.click();
			return;
		} else if (issue.place === 'text') {
			target = document.getElementById(`post-textarea-${activePostIndex}`);
		}
		focusIssueTarget(target);
	}

	function firstValidationIssue(): ComposerIssue | null {
		return (
			composerIssues([], validationIssues, validationDestinations).find(
				(candidate) => candidate.severity === 'error'
			) ?? null
		);
	}

	function publicationPayload(targetPublicationID: string): ComposerPublicationPayload {
		return $state.snapshot(
			buildComposerPublicationPayload({
				targetPublicationID,
				mode: textComposerMode,
				workspaceId: selectedWorkspaceId,
				selectedAccounts,
				posts,
				linkUrl,
				scheduledAt: getScheduledAt(),
				socialSetId: selectedSocialSetId,
				requestedOutputProfiles,
				formatLockedByAccount,
				scheduleOverridesByAccount,
				settingsByAccount,
				segmentSettingsByPost,
				mediaSettingsByAccount,
				captionMentionsByAccount,
				variants,
				capabilities,
				resolvedCapabilities: capabilityResolver.resolvedCapabilities,
				mediaMimeTypes: composerMedia.mediaMimeTypes,
				mediaAltTexts: composerMedia.mediaAltTexts,
				aiAppliedStrategies: ai.aiAppliedStrategies,
				aiAttachmentRequirements: ai.aiAttachmentRequirements,
				settingsForAccount,
				getVariantContent,
				getVariantMediaIds,
				nativeDescriptionKey,
				joinedDescriptionKey,
				authoredJoinedBody
			})
		);
	}

	function hydrateCanonicalSettings(publication: Publication) {
		const hydrated = hydrateCanonicalPublication({
			publication,
			posts,
			existingVariants: variants,
			mediaAltTexts: composerMedia.mediaAltTexts
		});
		publicationId = hydrated.publicationId;
		revision = hydrated.revision;
		reviewState = hydrated.reviewState;
		repostOverride = hydrated.repostOverride;
		ai.aiAppliedStrategies = hydrated.aiAppliedStrategies;
		ai.aiAttachmentRequirements = hydrated.aiAttachmentRequirements;
		selectedSocialSetId = hydrated.selectedSocialSetId;
		requestedOutputProfiles = hydrated.requestedOutputProfiles;
		formatLockedByAccount = hydrated.formatLockedByAccount;
		scheduleOverridesByAccount = hydrated.scheduleOverridesByAccount;
		linkUrl = hydrated.linkUrl;
		captionMentionsByAccount = hydrated.captionMentionsByAccount;
		settingsByAccount = hydrated.settingsByAccount;
		variants = normalizeVariantsMap(hydrated.variants, posts);
		segmentSettingsByPost = hydrated.segmentSettingsByPost;
		mediaSettingsByAccount = hydrated.mediaSettingsByAccount;
	}

	function accountNeedsOwnSegmentCopy(accountID: string): boolean {
		if (
			posts.some((post) =>
				post.mentions?.spans.some((span) => span.target.provider === 'workspace')
			)
		)
			return true;
		return accountNeedsSegmentCopy(
			accountID,
			variants,
			ai.aiAttachmentRequirements,
			posts.some((post) => post.poll),
			mediaSettingsByAccount
		);
	}

	function getVariantPost(accountId: string, postKey: string): VariantPost | null {
		const values = variants.get(accountId);
		if (!values) return null;
		return values[postKey] ?? null;
	}

	function getVariantContent(accountId: string, postKey: string): string | null {
		const variant = getVariantPost(accountId, postKey);
		if (!variant || variant.contentInherited) return null;
		return variant.content;
	}

	function getVariantMediaIds(accountId: string, postKey: string): string[] | null {
		const variant = getVariantPost(accountId, postKey);
		if (!variant || variant.mediaInherited) return null;
		return variant.mediaIds;
	}

	function getVariantPayloadForSave(): Record<string, Record<string, VariantPost>> {
		return Object.fromEntries(
			Array.from(variants.entries()).map(([accountId, values]) => [accountId, values])
		);
	}
	function getEditorContentForPost(post: PostItem): string {
		if (!activeVariantAccountId) return post.content;
		return getVariantContent(activeVariantAccountId, post.key) ?? post.content;
	}

	function getEditorMediaIdsForPost(post: PostItem): string[] {
		if (!activeVariantAccountId) return post.mediaIds;
		return getVariantMediaIds(activeVariantAccountId, post.key) ?? post.mediaIds;
	}

	function clearAutoSaveTimer(keepRetry = false) {
		if (!keepRetry) saveRetry.cancel();
		if (autoSaveTimer) {
			clearTimeout(autoSaveTimer);
			autoSaveTimer = null;
		}
	}

	function clearSavedIndicator() {
		if (savedIndicatorTimer) {
			clearTimeout(savedIndicatorTimer);
			savedIndicatorTimer = null;
		}
		savedIndicatorVisible = false;
	}

	function showSavedIndicator() {
		clearSavedIndicator();
		savedIndicatorVisible = true;
		savedIndicatorTimer = setTimeout(() => {
			savedIndicatorVisible = false;
			savedIndicatorTimer = null;
		}, 1600);
	}

	function isVideoMedia(mediaId: string): boolean {
		return composerMedia.mediaMimeTypes.get(mediaId)?.startsWith('video/') ?? false;
	}

	function mergeMediaIds(current: string[], incoming: string[]): string[] {
		const seen = new SvelteSet<string>();
		const merged: string[] = [];
		for (const id of [...current, ...incoming]) {
			const clean = id.trim();
			if (!clean || seen.has(clean)) continue;
			seen.add(clean);
			merged.push(clean);
			if (merged.length >= composerMediaLimit) break;
		}
		return merged;
	}

	function setEditorMediaIds(postIndex: number, mediaIds: string[]) {
		const post = posts[postIndex];
		if (!post) return;
		const next = mergeMediaIds([], mediaIds);
		if (next.length > 0) void startFirstComposition('media');
		if (activeVariantAccountId) {
			composerMedia.setVariantMediaIds(activeVariantAccountId, postIndex, next);
		} else {
			posts = posts.map((item, index) =>
				index === postIndex ? { ...item, mediaIds: next } : item
			);
			sharedEdit = { ...sharedEdit, media: true };
		}
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	function openMediaPicker(postIndex: number) {
		const post = posts[postIndex];
		const target = post ? composerMedia.pasteMediaTargetForPost(post) : null;
		if (target && composerMedia.pasteMediaUploadsForTarget(target).length > 0) return;
		mediaPickerInitialFiles = [];
		mediaPickerInitialMode = 'upload';
		ai.clearPickerMeme();
		mediaPickerPostIndex = postIndex;
		mediaPickerOpen = true;
	}

	function composerHandoffPayload(): ComposerHandoffPayload {
		const payload: ComposerHandoffPayload = {
			posts: $state.snapshot(posts),
			variants: Array.from(variants.entries()),
			active_post_index: mediaPickerPostIndex,
			selected_account_ids: [...selectedAccountIds],
			selected_social_set_id: selectedSocialSetId,
			requested_output_profiles: $state.snapshot(requestedOutputProfiles),
			format_locked_by_account: $state.snapshot(formatLockedByAccount),
			schedule_overrides_by_account: $state.snapshot(scheduleOverridesByAccount),
			active_variant_account_id: activeVariantAccountId,
			publication_id: publicationId,
			link_url: linkUrl,
			settings_by_account: $state.snapshot(settingsByAccount),
			segment_settings_by_post: $state.snapshot(segmentSettingsByPost),
			media_settings_by_account: $state.snapshot(mediaSettingsByAccount),
			media_alt_texts: Array.from(composerMedia.mediaAltTexts.entries()),
			media_mime_types: Array.from(composerMedia.mediaMimeTypes.entries()),
			media_sizes: Array.from(composerMedia.mediaSizes.entries()),
			selected_date: selectedDate?.toString(),
			selected_time: selectedTime,
			random_delay_override: randomDelayOverride,
			repost_override: $state.snapshot(repostOverride),
			revision
		};
		return payload;
	}

	async function restoreComposerHandoff(
		snapshot: ComposerRecoverySnapshot,
		returnToken: string
	): Promise<ComposerHandoffPayload> {
		const payload = parseComposerHandoffPayload(snapshot.payload);
		if (!payload) throw new ComposerSessionError('session_content_missing');
		const boundPublicationID = snapshot.publication_id || payload.publication_id;
		const boundRevision = snapshot.publication_revision ?? payload.revision;
		if (snapshot.return_token && snapshot.return_token !== returnToken) {
			throw new ComposerSessionError('editor_return_token_mismatch');
		}
		if (snapshot.workspace_id !== selectedWorkspaceId) {
			throw new ComposerSessionError('editor_return_workspace_mismatch');
		}
		if (!boundPublicationID || boundPublicationID !== publicationId) {
			throw new ComposerSessionError('editor_return_publication_mismatch');
		}
		const session = await sessionFor(selectedWorkspaceId, boundPublicationID);
		session.acceptEditorHandoff({
			workspaceId: snapshot.workspace_id,
			publicationId: boundPublicationID,
			revision: boundRevision,
			returnToken
		});
		clearEditorHandoff(returnToken);
		posts = structuredClone(payload.posts);
		variants = new SvelteMap(payload.variants ?? []);
		activePostIndex = Math.max(
			0,
			Math.min(payload.active_post_index, Math.max(0, posts.length - 1))
		);
		mediaPickerPostIndex = activePostIndex;
		selectedAccountIds = [...(payload.selected_account_ids ?? [])];
		selectedSocialSetId = payload.selected_social_set_id ?? '';
		requestedOutputProfiles = structuredClone(payload.requested_output_profiles ?? {});
		formatLockedByAccount = structuredClone(payload.format_locked_by_account ?? {});
		scheduleOverridesByAccount = structuredClone(payload.schedule_overrides_by_account ?? {});
		activeVariantAccountId = payload.active_variant_account_id ?? null;
		publicationId = boundPublicationID;
		revision = boundRevision;
		linkUrl = firstComposerURL(payload.posts[0]?.content ?? '') || payload.link_url;
		settingsByAccount = structuredClone(payload.settings_by_account);
		segmentSettingsByPost = structuredClone(payload.segment_settings_by_post);
		mediaSettingsByAccount = structuredClone(payload.media_settings_by_account);
		composerMedia.mediaAltTexts = new SvelteMap(payload.media_alt_texts ?? []);
		composerMedia.mediaMimeTypes = new SvelteMap(payload.media_mime_types ?? []);
		composerMedia.mediaPreviewMetadata.clear();
		composerMedia.mediaSizes = new SvelteMap(payload.media_sizes ?? []);
		selectedDate = undefined;
		if (payload.selected_date) {
			const [year, month, day] = payload.selected_date.split('-').map(Number);
			selectedDate = new CalendarDate(year, month, day);
		}
		selectedTime = payload.selected_time ?? null;
		randomDelayOverride = payload.random_delay_override ?? 'default';
		repostOverride = structuredClone(payload.repost_override ?? { mode: 'inherit' });
		await loadAccounts(selectedWorkspaceId, selectedAccountIds);
		await capabilityResolver.resolveCapabilities();
		lastSavedSnapshot = getSaveSnapshot();
		return payload;
	}

	async function canonicalPublicationForHandoff(): Promise<Publication | null> {
		if (!publicationId) return null;
		const { data, error: publicationError } = await client.GET('/publications/{id}', {
			params: { path: { id: publicationId } }
		});
		if (publicationError || !data) {
			throw new UserFacingError(toUserMessage(publicationError, m.compose_load_composer_failed()));
		}
		return data;
	}

	function normalizeVariantsMap(
		nextVariants: Map<string, Record<string, VariantPost>>,
		sourcePosts: PostItem[] = posts
	): Map<string, Record<string, VariantPost>> {
		const normalized = new SvelteMap<string, Record<string, VariantPost>>();
		for (const accountId of selectedAccountIds) {
			const values = nextVariants.get(accountId);
			if (values) {
				normalized.set(accountId, normalizeVariantRecord(values, sourcePosts));
			}
		}
		return normalized;
	}

	async function initializeNewComposer(resolveAfter = true) {
		composerMedia.pasteMediaUploadQueue.reset();
		linkTracking.reset();
		clearAutoSaveTimer();
		saveRetry.reset();
		saveFailed = false;
		ai.generationUndo = null;
		ai.latestGenerationUndo = null;
		ai.aiAppliedResult = null;
		ai.aiAppliedStrategies = [];
		ai.aiAttachmentRequirements = {};
		ai.postBuilderError = '';
		publicationId = '';
		selectedSocialSetId = '';
		requestedOutputProfiles = {};
		formatLockedByAccount = {};
		scheduleOverridesByAccount = {};
		posts = [makeEmptyPost()];
		void tick().then(takeStartWriting);
		activePostIndex = 0;
		lastSavedSnapshot = '';
		lastSavedScheduleAt = '';
		variants = new Map();
		activeVariantAccountId = null;
		selectedAccountIds = [];
		composerMedia.clearMetadata();
		linkUrl = '';
		settingsByAccount = {};
		captionMentionsByAccount = {};
		segmentSettingsByPost = {};
		mediaSettingsByAccount = {};
		capabilityResolver.resolvedCapabilities = {};
		validationIssues = [];
		selectedDate = undefined;
		selectedTime = null;
		randomDelayOverride = 'default';
		repostOverride = { mode: 'inherit' };
		if (workspaces.length > 0) {
			selectedWorkspaceId = workspaceCtx.currentWorkspace?.id ?? workspaces[0].id;
			await ensureComposerWorkspace(selectedWorkspaceId);
			await loadAccounts(
				selectedWorkspaceId,
				initialAccountIds.length ? initialAccountIds : undefined,
				initialAccountIds.length > 0
			);
			if (resolveAfter) await capabilityResolver.resolveCapabilities();
			if (!initialToolDraft && initialMediaIds.length === 0) {
				await restoreUnsavedDraft(selectedWorkspaceId, '');
			}
		}
	}

	async function initializeFromPublication(publication: Publication, resolveAfter = true) {
		// Content and its revision must come from the same read, including cached drafts.
		getComposerSession(publication.workspace_id).hydrate({
			publication,
			draft: publicationDraft(publication)
		});
		composerMedia.pasteMediaUploadQueue.reset();
		linkTracking.reset();
		clearAutoSaveTimer();
		saveRetry.reset();
		saveFailed = false;
		ai.generationUndo = null;
		ai.latestGenerationUndo = null;
		ai.aiAppliedResult = null;
		ai.postBuilderError = '';
		publicationId = publication.id;
		correctsPublicationID = publication.corrects_publication_id ?? '';
		copiedFrom = publication.copied_from;
		revision = publication.revision;
		reviewState = publication.review_state ?? '';
		lastInitializedPublicationId = publication.id;
		selectedWorkspaceId = publication.workspace_id;
		savedRenditions = publication.renditions;
		selectedAccountIds = (publication.renditions ?? []).map(
			(rendition) => rendition.social_account_id
		);

		const canonicalSegments = [...(publication.segments ?? [])].sort(
			(left, right) => left.position - right.position
		);

		posts = canonicalSegments.map((segment) => ({
			key: segment.id,
			content: segment.body,
			mentions: readMentionMetadata(segment.body, segment.settings?.mentions),
			poll: readSharedPoll(segment.settings),
			link: readLinkDraft(segment.settings),
			trackedLinks: readTrackedLinks(segment.settings),
			mediaIds: (segment.media ?? []).map((media) => media.id)
		}));
		if (posts.length === 0) {
			posts = [
				{
					...makeEmptyPost(),
					content: publication.source_text ?? '',
					mediaIds: (publication.media ?? []).map((media) => media.id)
				}
			];
		}
		activePostIndex = 0;
		activeVariantAccountId = null;
		variants = new Map();
		composerMedia.mediaAltTexts = new Map();
		const publicationMedia = [
			...canonicalSegments.flatMap((segment) => segment.media ?? []),
			...(publication.media ?? []),
			...(publication.renditions ?? []).flatMap((rendition) => [
				...(rendition.media ?? []),
				...(rendition.segments ?? []).flatMap((segment) => segment.media ?? [])
			])
		];
		composerMedia.mediaMimeTypes = new Map(
			publicationMedia.map((media) => [media.id, media.mime_type] as const)
		);
		composerMedia.mediaSizes = new Map();
		composerMedia.mediaPreviewMetadata.clear();
		const mediaIDs = publicationMedia.map((media) => media.id);
		await ensureComposerWorkspace(publication.workspace_id);
		if (publication.scheduled_at && publication.scheduled_at !== '0001-01-01T00:00:00Z') {
			const schedule = workspaceScheduleFromISO(publication.scheduled_at, scheduleTimezoneLabel);
			selectedDate = schedule?.date;
			selectedTime = schedule?.time ?? null;
		} else {
			selectedDate = undefined;
			selectedTime = null;
		}
		lastSavedScheduleAt =
			publication.scheduled_at && publication.scheduled_at !== '0001-01-01T00:00:00Z'
				? publication.scheduled_at
				: '';
		await Promise.all([
			mediaIDs.length > 0
				? composerMedia.hydrateMediaMetadata(publication.workspace_id, mediaIDs)
				: Promise.resolve(),
			loadAccounts(selectedWorkspaceId, selectedAccountIds)
		]);

		composerMedia.mediaAltTexts = new SvelteMap(
			[
				...(publication.media ?? []),
				...canonicalSegments.flatMap((segment) => segment.media ?? [])
			].map((media) => [media.id, media.alt_text ?? ''])
		);
		hydrateCanonicalSettings(publication);
		if ((publication.renditions ?? []).length === 0)
			await applyDefaultSocialSet(publication.workspace_id);
		refreshSavedTextCardPreviews();
		if (resolveAfter) await capabilityResolver.resolveCapabilities();
		lastSavedSnapshot = getSaveSnapshot();
		await restoreUnsavedDraft(publication.workspace_id, publication.id, publication.revision);
	}

	async function initializeComposer() {
		const requestSequence = ++workspaceRequestSequence;
		loadingWorkspaces = true;
		workspaceLoadError = '';

		try {
			if (workspaceCtx.workspaces.length === 0) {
				await workspaceCtx.initialize();
			}
			if (requestSequence !== workspaceRequestSequence) return;
			workspaces = [...workspaceCtx.workspaces];
			await Promise.all([
				loadCapabilityCatalog().then((catalog) => {
					capabilities = catalog.capabilities ?? [];
					pruneMediaOnlyDestinations();
				}),
				initialPublication
					? initializeFromPublication(initialPublication, false)
					: initializeNewComposer(false)
			]);
			if (!initialPublication) void followStart();
			await capabilityResolver.resolveCapabilities();
		} catch (e) {
			if (composerDestroyed || requestSequence !== workspaceRequestSequence) return;
			console.error('Failed to load workspaces:', e);
			workspaceLoadError = m.workspace_load_failed();
		} finally {
			if (requestSequence === workspaceRequestSequence) {
				loadingWorkspaces = false;
			}
		}
	}

	// A new post opens with the accounts and sets this browser knew. When the server has others, they
	// take their place, and destinations someone already chose stay chosen.
	async function followStart() {
		const workspaceId = selectedWorkspaceId;
		const opened = hasContent || initialAccountIds.length > 0 ? '' : destinationChoices();
		const corrected = await composerStartCorrected();
		if (!corrected || composerDestroyed || selectedWorkspaceId !== workspaceId) return;
		capabilities = (await loadCapabilityCatalog()).capabilities ?? [];
		if (!publicationId && destinationChoices() === opened) {
			selectedSocialSetId = '';
			settingsByAccount = {};
			segmentSettingsByPost = {};
			await loadAccounts(workspaceId, 'default');
		} else {
			await loadAccounts(workspaceId);
		}
		destinationControl?.showNewSets();
		await capabilityResolver.resolveCapabilities();
	}

	function destinationChoices(): string {
		return JSON.stringify([
			selectedSocialSetId,
			selectedAccountIds,
			requestedOutputProfiles,
			formatLockedByAccount,
			settingsByAccount,
			segmentSettingsByPost,
			[...variants.keys()]
		]);
	}

	async function requestComposerWorkspaceSwitch(request: WorkspaceSwitchRequest): Promise<boolean> {
		if (!selectedWorkspaceId || request.from.id !== selectedWorkspaceId) {
			return true;
		}
		clearAutoSaveTimer();
		const session = await sessionFor(selectedWorkspaceId, publicationId);
		return session.requestWorkspaceSwitch({
			fromWorkspaceId: request.from.id,
			toWorkspaceId: request.to.id,
			toWorkspaceName: request.to.name,
			dirty: composerWorkspaceStateDirty,
			adapters: {
				save: async () => {
					if (hasPendingPasteMediaUploads)
						return { ok: false, error: composerMedia.pasteMediaUploadBlocker() };
					const saved = autoSavesDraft
						? await flushPendingTextDraft()
						: await saveEditedPost(false);
					return saved
						? { ok: true }
						: { ok: false, error: error || m.compose_workspace_switch_save_failed() };
				},
				discard: () => undefined,
				invalidate: () => {
					if (isEditMode) leaveEditorForWorkspaceID = request.to.id;
					clearAutoSaveTimer();
					saveGeneration += 1;
					invalidatePendingComposerRequests();
					composerMedia.pasteMediaUploadQueue.reset();
				},
				resume: () => {
					if (autoSavesDraft && hasContent) scheduleAutoSave();
				}
			}
		});
	}

	async function saveBeforeWorkspaceSwitch() {
		await composerSession?.decideWorkspaceSwitch('save');
	}

	function discardBeforeWorkspaceSwitch() {
		void composerSession?.decideWorkspaceSwitch('discard');
	}

	function stayInComposerWorkspace() {
		void composerSession?.decideWorkspaceSwitch('stay');
	}

	$effect(() => {
		ui.activeComposerDraft = publicationId ? { id: publicationId, revision } : null;
		return () => (ui.activeComposerDraft = null);
	});

	onMount(() => {
		const handleVisibilityChange = () => {
			if (document.visibilityState === 'hidden') void flushPendingTextDraft();
		};
		const handlePageHide = () => {
			rememberStart();
			composerDestroyed = true;
			invalidatePendingComposerRequests();
		};
		const unregisterComposerResetGuard = ui.registerComposerResetGuard(() => {
			if (!hasPendingPasteMediaUploads) return true;
			error = composerMedia.pasteMediaUploadBlocker();
			return false;
		});
		const unregisterWorkspaceSwitchGuard = workspaceCtx.registerWorkspaceSwitchGuard(
			requestComposerWorkspaceSwitch
		);
		document.addEventListener('visibilitychange', handleVisibilityChange);
		window.addEventListener('pagehide', handlePageHide);
		const stopSaveRecovery = onSaveRecovery(retrySaveNow);
		void (async () => {
			await initializeComposer();
			// Pick up a workspace-switch notice stashed by the pre-remount instance.
			if (selectedWorkspaceId && !workspaceChangeNotice) {
				const pending = ui.takePendingComposerWorkspaceNotice(selectedWorkspaceId);
				if (pending) workspaceChangeNotice = pending;
			}
			rememberStart();
			await editorHandoff.restoreImageEditorReturn();
			const dropped = initialPublication ? [] : ui.takePendingComposerFiles();
			if (dropped.length) composerMedia.addFiles(dropped, 0);
			if (!initialPublication && posts.length === 1 && !posts[0].content) {
				const written = takeFirstPost(selectedWorkspaceId);
				if (written) setEditorContent(0, written);
			}
		})();
		return () => {
			document.removeEventListener('visibilitychange', handleVisibilityChange);
			window.removeEventListener('pagehide', handlePageHide);
			stopSaveRecovery();
			unregisterComposerResetGuard();
			unregisterWorkspaceSwitchGuard();
		};
	});

	// A reload draws its first frame from what an empty new post looked like last.
	function rememberStart() {
		if (initialPublication || page.url.pathname !== resolve('/')) return;
		if (hasContent || activeVariantAccountId || accountControlLoading) return;
		const first = document.getElementById('post-textarea-0');
		if (first) rememberStartPlace(first, m.compose_ai_idea_placeholder());
	}

	function invalidatePendingComposerRequests() {
		linkTracking.reset();
		composerMedia.invalidateImagePreparation();
		workspaceRequestSequence++;
		accountRequestSequence++;
		nextSlotRequestSequence++;
		capabilityResolver.invalidate();
	}

	onDestroy(() => {
		composerDestroyed = true;
		void composerSession?.decideWorkspaceSwitch('stay');
		invalidatePendingComposerRequests();
		composerMedia.pasteMediaUploadQueue.reset();
		clearAutoSaveTimer();
		clearSavedIndicator();
		clearUiTimers();
		ai.dispose();
		capabilityResolver.dispose();
		composerMedia.dispose();
		for (const session of previewSessions.values()) session.close();
		previewSessions.clear();
		unsubscribeComposerSession?.();
	});

	beforeNavigate((navigation) => {
		if (staysOnPage(navigation)) return;

		if (hasPendingPasteMediaUploads) {
			navigation.cancel();
			error = composerMedia.pasteMediaUploadBlocker();
			return;
		}
		if (allowNavigationOnce) {
			allowNavigationOnce = false;
			invalidatePendingComposerRequests();
			return;
		}
		if (
			!navigation.to?.url ||
			!autoSavesDraft ||
			!hasContent ||
			getSaveSnapshot() === lastSavedSnapshot ||
			draftConflict
		) {
			invalidatePendingComposerRequests();
			return;
		}
		const target = `${navigation.to.url.pathname}${navigation.to.url.search}${navigation.to.url.hash}`;
		navigation.cancel();
		void flushPendingTextDraft().then((saved) => {
			if (!saved) return;
			allowNavigationOnce = true;
			return goto(resolveAppPath(target));
		});
	});

	$effect(() => {
		const publication = initialPublication;
		if (!loadingWorkspaces && publication && lastInitializedPublicationId !== publication.id) {
			void initializeFromPublication(publication);
		}
	});

	$effect(() => {
		const dateParam = initialScheduleDate;
		const timeParam = initialScheduleTime;
		const workspaceParam = initialWorkspaceId;
		const accountParams = initialAccountIds;
		if (!loadingWorkspaces && !isEditMode) {
			void applyInitialComposerContext(dateParam, timeParam, workspaceParam, accountParams);
		}
	});

	$effect(() => {
		const draft = initialToolDraft;
		if (
			!draft ||
			toolDraftApplied ||
			initialPublication ||
			loadingWorkspaces ||
			loadingAccounts ||
			!selectedWorkspaceId
		)
			return;
		toolDraftApplied = true;
		posts = draft.parts.map((content, index) => {
			const post: PostItem = {
				...makeEmptyPost(),
				content,
				mediaIds: index === 0 ? draft.media.map((item) => item.id) : []
			};
			if (index === 0 && draft.poll) {
				post.poll = {
					question: draft.poll.question,
					options: draft.poll.options.map((text) => ({ id: crypto.randomUUID(), text })),
					duration_seconds: draft.poll.durationSeconds,
					destinations: {}
				};
			}
			return post;
		});
		linkUrl = draft.link || firstComposerURL(draft.parts[0] ?? '');
		activePostIndex = 0;
		variants = new Map();
		activeVariantAccountId = null;
		composerMedia.mediaAltTexts = new SvelteMap(
			draft.media.map((item) => [item.id, item.alt_text])
		);
		composerMedia.mediaMimeTypes = new SvelteMap(
			draft.media.map((item) => [item.id, item.mime_type])
		);
		composerMedia.mediaSizes = new SvelteMap(draft.media.map((item) => [item.id, item.size]));
		void startFirstComposition(draft.media.length ? 'media' : 'text');
		scheduleAutoSave();
	});

	$effect(() => {
		const mediaIds = initialMediaIds;
		const workspaceParam = initialWorkspaceId;
		if (loadingWorkspaces || mediaIds.length === 0 || !selectedWorkspaceId) return;
		if (initialPublication && lastInitializedPublicationId !== initialPublication.id) return;
		if (workspaceParam && workspaceParam !== selectedWorkspaceId) return;
		void editorHandoff.applyInitialMediaHandoff(mediaIds);
	});

	$effect(() => {
		const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
		if (isEditMode && leaveEditorForWorkspaceID && workspaceId === leaveEditorForWorkspaceID) {
			leaveEditorForWorkspaceID = '';
			unsavedChanges?.clear(unsavedChangesKey);
			onSuccess?.();
		} else if (
			!isEditMode &&
			!initialWorkspaceId &&
			workspaceId &&
			workspaceId !== selectedWorkspaceId &&
			(!loadingWorkspaces || Boolean(selectedWorkspaceId))
		) {
			void handleWorkspaceChange(workspaceId);
		}
	});

	$effect(() => {
		const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
		const settingsFailed = workspaceCtx.settingsError;
		if (workspaceId && workspaceId === selectedWorkspaceId && settingsFailed) {
			workspaceSettingsError = m.compose_load_workspace_settings_failed();
		} else if (workspaceCtx.settingsReady && workspaceId === selectedWorkspaceId) {
			workspaceSettingsError = '';
		}
	});

	$effect(() => {
		const prompt = ui.pendingPrompt;
		if (prompt && !initialPublication && !loadingWorkspaces) {
			ui.clearPrompt();
			// The prompt guides the writer; its example is someone else's post, so
			// neither becomes the post text.
			writingPrompt = prompt;
			posts = [{ ...posts[0], content: '' }];
			linkUrl = '';
			activePostIndex = 0;
			variants = new Map();
			activeVariantAccountId = null;
		}
	});

	$effect(() => {
		const inputSnapshot = capabilityResolver.capabilityInputSnapshot;
		if (
			!loadingWorkspaces &&
			!loadingAccounts &&
			inputSnapshot !== capabilityResolver.lastResolvedCapabilityInputSnapshot
		) {
			capabilityResolver.scheduleCapabilityResolve();
		}
	});

	$effect(() => {
		const selected = new Set(selectedAccountIds);
		let changed = false;
		const nextVariants = new SvelteMap<string, Record<string, VariantPost>>();
		for (const [accountId, value] of variants.entries()) {
			if (selected.has(accountId)) {
				const normalized = normalizeVariantRecord(value, posts);
				nextVariants.set(accountId, normalized);
				if (!variantRecordEquals(value, normalized, posts)) changed = true;
			} else {
				changed = true;
			}
		}
		if (changed) {
			variants = nextVariants;
		}
		if (activeVariantAccountId && !selected.has(activeVariantAccountId)) {
			activeVariantAccountId = null;
		}
	});

	async function loadAccounts(
		workspaceId: string,
		preferred: string[] | 'default' | undefined = undefined,
		force = false
	) {
		const preferredAccountIds = preferred === 'default' ? undefined : preferred;
		const requestSequence = ++accountRequestSequence;
		if (!workspaceId) {
			accountsWorkspaceId = '';
			accounts = [];
			selectedAccountIds = [];
			accountLoadError = '';
			loadingAccounts = false;
			return;
		}

		const workspaceChanged = accountsWorkspaceId !== workspaceId;
		const selectionToPreserve = preferredAccountIds
			? [...preferredAccountIds]
			: workspaceChanged || preferred === 'default'
				? undefined
				: [...selectedAccountIds];
		accountRetryIds = selectionToPreserve;
		accountsWorkspaceId = workspaceId;
		accountLoadError = '';
		loadingAccounts = true;

		if (workspaceChanged) {
			accounts = [];
			selectedAccountIds = [];
			activeVariantAccountId = null;
			if (preferredAccountIds === undefined) {
				variants = new Map();
			}
		}

		try {
			// A new post opens with its default Social Set, never with every account first.
			const [data, defaultSet] = await Promise.all([
				loadWorkspaceAccounts(workspaceId, force),
				selectionToPreserve || initialPublication || publicationId
					? undefined
					: loadDefaultSocialSet(workspaceId)
			]);
			if (requestSequence !== accountRequestSequence || selectedWorkspaceId !== workspaceId) {
				return;
			}

			// A full draft save replaces all variants. Keep an existing invalid
			// variant visible until the author removes it, but never default to it.
			accounts = data.filter(
				(account) =>
					account.platform !== 'whatsapp' ||
					(selectionToPreserve?.includes(account.id) &&
						savedRenditions?.some((row) => row.social_account_id === account.id))
			);
			if (selectionToPreserve && selectionToPreserve.length > 0) {
				const validIds = accounts.map((account) => account.id);
				selectedAccountIds = selectionToPreserve.filter((id) => validIds.includes(id));
			} else {
				selectedAccountIds = accounts.map((account) => account.id);
			}
			sanitizeSelectedAccounts(accounts);
			if (defaultSet) applySocialSet(defaultSet, { automatic: true });
		} catch (e) {
			if (
				composerDestroyed ||
				requestSequence !== accountRequestSequence ||
				selectedWorkspaceId !== workspaceId
			) {
				return;
			}
			console.error('Failed to load accounts:', e);
			accountLoadError = m.compose_load_accounts_failed();
		} finally {
			if (requestSequence === accountRequestSequence && selectedWorkspaceId === workspaceId) {
				loadingAccounts = false;
			}
		}
	}

	function handleWorkspaceChange(value: string) {
		if (!value || value === selectedWorkspaceId) return;
		if (hasPendingPasteMediaUploads) {
			error = composerMedia.pasteMediaUploadBlocker();
			return;
		}
		const resetWorkspaceState = Boolean(
			publicationId ||
			hasContent ||
			selectedDate ||
			selectedTime ||
			posts.some((post) => post.mediaIds.length > 0)
		);
		composerMedia.pasteMediaUploadQueue.reset();
		linkTracking.reset();
		unsubscribeComposerSession?.();
		unsubscribeComposerSession = null;
		composerSession = null;
		clearAutoSaveTimer();
		saveRetry.reset();
		saveFailed = false;
		ai.resetForWorkspaceChange();
		saveGeneration += 1;
		nextSlotRequestSequence += 1;
		suggestingSlot = false;
		publicationId = '';
		correctsPublicationID = '';
		copiedFrom = undefined;
		selectedSocialSetId = '';
		requestedOutputProfiles = {};
		formatLockedByAccount = {};
		scheduleOverridesByAccount = {};
		lastSavedSnapshot = '';
		lastSavedScheduleAt = '';
		isSaving = false;
		showDeleteConfirm = false;
		selectedDate = undefined;
		selectedTime = null;
		showScheduleDialog = false;
		randomDelayOverride = 'default';
		posts = [makeEmptyPost()];
		activePostIndex = 0;
		onThreadStateChange?.(false);
		composerMedia.clearMetadata();
		linkUrl = '';
		settingsByAccount = {};
		captionMentionsByAccount = {};
		segmentSettingsByPost = {};
		mediaSettingsByAccount = {};
		validationIssues = [];
		settingsDialogOpen = false;
		settingsAccountId = '';
		capabilityResolver.resetForWorkspaceChange();
		selectedWorkspaceId = value;
		accounts = [];
		selectedAccountIds = [];
		variants = new Map();
		activeVariantAccountId = null;
		accountLoadError = '';
		workspaceChangeNotice = resetWorkspaceState ? m.compose_workspace_context_reset() : '';
		if (resetWorkspaceState) {
			// The layout remounts the app shell on workspace switches, destroying
			// this instance before the notice above can render. Stash it so the
			// remounted composer can show it.
			ui.setPendingComposerWorkspaceNotice({
				message: m.compose_workspace_context_reset(),
				workspaceId: value
			});
			void replaceAddress(resolve('/'));
		}
		void loadAccounts(value);
	}

	function toggleAccount(id: string) {
		pruneAutomaticSelection = false;
		const account = accounts.find((candidate) => candidate.id === id);
		if (!account) return;
		selectedSocialSetId = '';
		if (selectedAccountIds.includes(id)) {
			composerMedia.pasteMediaUploadQueue.discardWhere(
				(upload) => upload.target.variantAccountId === id
			);
			selectedAccountIds = selectedAccountIds.filter((a) => a !== id);
			if (variants.has(id)) {
				const nextVariants = new SvelteMap(variants);
				nextVariants.delete(id);
				variants = nextVariants;
			}
			if (activeVariantAccountId === id) {
				activeVariantAccountId = null;
			}
		} else {
			selectedAccountIds = [...selectedAccountIds, id];
		}
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	function selectAllAccounts() {
		selectedAccountIds = accounts.map((account) => account.id);
		selectedSocialSetId = '';
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	function clearAllAccounts() {
		composerMedia.pasteMediaUploadQueue.discardWhere(
			(upload) => upload.target.variantAccountId !== null
		);
		selectedAccountIds = [];
		selectedSocialSetId = '';
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	function mediaRequirement(account: SocialAccount) {
		return destinationMediaRequirement(
			getPlatformKey(account.platform),
			capabilities,
			account.publishing_backend
		);
	}
	const mediaRequirementMessages = {
		image: m.accounts_zernio_image,
		mp4: m.accounts_zernio_video,
		video: m.compose_needs_video,
		media: m.compose_needs_media
	};
	const accountConstraints = $derived.by((): Record<string, string> => {
		if (posts.some((post) => post.mediaIds.length > 0)) return {};
		return Object.fromEntries(
			accounts.flatMap((account) => {
				const requirement = mediaRequirement(account);
				if (!requirement) return [];
				return [[account.id, mediaRequirementMessages[requirement]()]];
			})
		);
	});

	// The automatic default set leaves out destinations that need media until the post has some.
	let pruneAutomaticSelection = false;
	function pruneMediaOnlyDestinations() {
		if (!pruneAutomaticSelection || capabilities.length === 0) return;
		pruneAutomaticSelection = false;
		if (posts.some((post) => post.mediaIds.length > 0)) return;
		const keep = selectedAccountIds.filter((id) => {
			const account = accounts.find((candidate) => candidate.id === id);
			return !account || !mediaRequirement(account);
		});
		if (keep.length > 0 && keep.length < selectedAccountIds.length) selectedAccountIds = keep;
	}

	async function loadDefaultSocialSet(workspaceId: string): Promise<SocialSet | undefined> {
		try {
			return (await loadWorkspaceSocialSets(workspaceId)).find((set) => set.is_default);
		} catch {
			// The destination control reports the failure and keeps the account fallback.
			return undefined;
		}
	}

	// A saved post without destinations starts from the default Social Set, as a new post does.
	async function applyDefaultSocialSet(workspaceId: string) {
		const defaultSet = await loadDefaultSocialSet(workspaceId);
		if (defaultSet && selectedWorkspaceId === workspaceId) {
			applySocialSet(defaultSet, { automatic: true });
		}
	}

	function applySocialSet(set: SocialSet | null, options: { automatic?: boolean } = {}) {
		pruneAutomaticSelection = Boolean(options.automatic);
		if (!set) {
			selectedSocialSetId = '';
			scheduleAutoSave();
			return;
		}
		selectedSocialSetId = set.id;
		const nextAccountIds = (set.accounts ?? [])
			.map((membership) => membership.social_account_id)
			.filter((id) => accounts.some((account) => account.id === id));
		composerMedia.pasteMediaUploadQueue.discardWhere(
			(upload) =>
				upload.target.variantAccountId !== null &&
				!nextAccountIds.includes(upload.target.variantAccountId)
		);
		selectedAccountIds = nextAccountIds;

		requestedOutputProfiles = Object.fromEntries(
			(set.accounts ?? [])
				.filter((membership) => membership.default_output_profile)
				.map((membership) => [membership.social_account_id, membership.default_output_profile!])
		);

		formatLockedByAccount = Object.fromEntries(
			(set.accounts ?? [])
				.filter((membership) => membership.default_output_profile)
				.map((membership) => [membership.social_account_id, true])
		);

		settingsByAccount = Object.fromEntries(
			(set.accounts ?? []).map((membership) => [
				membership.social_account_id,
				{
					...parseComposerSettingsRecord(membership.default_settings ?? {}),
					...(settingsByAccount[membership.social_account_id] ?? {})
				}
			])
		);
		segmentSettingsByPost = Object.fromEntries(
			posts.map((post) => [
				post.key,
				Object.fromEntries(
					(set.accounts ?? []).map((membership) => [
						membership.social_account_id,
						{
							...parseComposerSettingsRecord(membership.default_segment_settings ?? {}),
							...(segmentSettingsByPost[post.key]?.[membership.social_account_id] ?? {})
						}
					])
				)
			])
		);
		activeVariantAccountId = null;
		pruneMediaOnlyDestinations();
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	function accountLabel(account: SocialAccount): string {
		return (
			formatSocialAccountName(account.account_username, account.platform, account.alias) ||
			account.slug ||
			destinationPlatformName(account)
		);
	}

	function blockingIssueSummary(issue: ComposerIssue | null): string {
		if (!issue) return '';
		return issue.targetLabel ? `${issue.targetLabel}: ${issue.message}` : issue.message;
	}

	function destinationFormatOptions(account: SocialAccount) {
		const resolved = capabilityResolver.resolvedCapabilities[account.id];
		const current = requestedOutputProfiles[account.id] || resolved?.output_profile || '';
		const options = (resolved?.available_formats ?? []).map((format) => ({
			value: format.output_profile,
			label: format.compatible
				? format.label
				: m.compose_format_needs_changes({ format: format.label })
		}));
		if (current && !options.some((option) => option.value === current)) {
			options.unshift({ value: current, label: current });
		}
		return options;
	}

	function accountUsesManualFormat(account: SocialAccount): boolean {
		if (account.publishing_backend === 'zernio') {
			const resolved = capabilityResolver.resolvedCapabilities[account.id];
			return Boolean(requestedOutputProfiles[account.id] || resolved?.format_selection_required);
		}
		return ['instagram', 'facebook', 'tiktok'].includes(getPlatformKey(account.platform));
	}

	function selectDestinationFormat(account: SocialAccount, outputProfile: string) {
		requestedOutputProfiles = { ...requestedOutputProfiles, [account.id]: outputProfile };
		formatLockedByAccount = { ...formatLockedByAccount, [account.id]: true };
		validationIssues = [];
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}

	function scheduleAutoSave() {
		if (!autoSavesDraft) return;
		if (autoSaveTimer) clearTimeout(autoSaveTimer);
		autoSaveTimer = setTimeout(() => {
			if (!hasContent || isSubmitting) return;
			const snapshot = getSaveSnapshot();
			if (snapshot !== lastSavedSnapshot) {
				saveDraft({ background: true });
			}
		}, 2000);
	}

	function saveDraft(
		options: {
			saveAsCopy?: boolean;
			scheduledAt?: string | null;
			allowEmpty?: boolean;
			/** Nobody is waiting for this save, so a passing failure only shows beside the title. */
			background?: boolean;
		} = {}
	): Promise<string | null> {
		return saveDraftNow(options);
	}

	function saveMutationViewIsCurrent(
		session: QueryMutationSession,
		generation: number,
		workspaceId: string
	): boolean {
		return (
			!composerDestroyed &&
			generation === saveGeneration &&
			selectedWorkspaceId === workspaceId &&
			queryMutationSessionIsCurrent(session)
		);
	}

	async function saveDraftNow(options: {
		saveAsCopy?: boolean;
		scheduledAt?: string | null;
		allowEmpty?: boolean;
		background?: boolean;
	}): Promise<string | null> {
		if (!selectedWorkspaceId || (!hasContent && !options.allowEmpty)) return null;

		const generation = saveGeneration;
		const operationSequence = ++saveOperationSequence;
		const workspaceId = selectedWorkspaceId;
		const mutationSession = captureQueryMutationSession();
		const startingPublicationId = options.saveAsCopy ? '' : publicationId;
		const snapshot = getSaveSnapshot();
		const actorId = get(auth).user?.id ?? '';
		if (!options.saveAsCopy) void backUpUnsavedDraft(actorId, workspaceId, startingPublicationId);
		// The session-expired dialog owns this failure; the save resumes after sign-in.
		if (get(auth).sessionExpired) return null;
		clearSavedIndicator();
		isSaving = true;
		saveRetry.cancel();
		if (error === saveError) error = '';

		try {
			const proposedSchedule =
				options.scheduledAt === undefined ? (getScheduledAt() ?? null) : options.scheduledAt;
			const canonicalID = startingPublicationId || `publication-draft:${posts[0].key}`;
			const canonical = publicationPayload(canonicalID);
			const { workspace_id: _workspaceID, ...canonicalDraft } = canonical;
			const publication: PublicationDraft = {
				...canonicalDraft,
				repost_override: $state.snapshot(repostOverride)
			};
			if (proposedSchedule) publication.scheduled_at = proposedSchedule;
			if (proposedSchedule && randomDelayOverride !== 'default') {
				publication.random_delay_minutes = effectiveRandomDelayMinutes;
			}
			const session = await sessionFor(workspaceId, startingPublicationId);
			if (options.saveAsCopy) session.reset();
			session.edit(publication);
			const saved = await session.save();
			const savedPublicationId = saved.id;

			if (!saveMutationViewIsCurrent(mutationSession, generation, workspaceId)) return null;
			const createdPublication = !startingPublicationId;
			if (!options.saveAsCopy && getSaveSnapshot() === snapshot) {
				void removeUnsavedDraft(actorId, workspaceId, startingPublicationId);
			}
			publicationId = savedPublicationId;
			revision = saved.revision;
			reviewState = saved.review_state ?? '';
			savedRenditions = saved.renditions;
			refreshSavedTextCardPreviews();
			draftConflict = null;
			lastSavedSnapshot = snapshot;
			saveFailed = false;
			saveRetry.reset();
			// The server answers again, so a check that waits for it need not wait longer.
			capabilityResolver.retryNow();
			showSavedIndicator();
			const previousScheduleAt = lastSavedScheduleAt;
			lastSavedScheduleAt = proposedSchedule ?? '';
			const scheduleChanged = previousScheduleAt !== lastSavedScheduleAt;
			const affectedDateKeys = publicationDateKeys(previousScheduleAt, lastSavedScheduleAt);
			ui.invalidatePublications(
				{
					workspaceId,
					scopes: scheduleChanged ? ['activity', 'calendar', 'drafts'] : ['drafts'],
					dateKeys: affectedDateKeys,
					draftsReconciled: saved.status === 'draft'
				},
				{ immediate: createdPublication }
			);
			if (createdPublication) onDraftCreated?.(savedPublicationId);
			return savedPublicationId;
		} catch (cause) {
			console.error('Failed to save text post draft:', cause);
			if (
				saveMutationViewIsCurrent(mutationSession, generation, workspaceId) &&
				!get(auth).sessionExpired
			) {
				const temporary = isTemporaryFailure(cause);
				if (autoSavesDraft) {
					saveFailed = true;
					if (temporary) saveRetry.schedule();
				}
				// The offline notice already explains it, and the text saves on reconnect.
				if (navigator.onLine && !(temporary && options.background)) {
					error = saveError = toUserMessage(cause, m.compose_save_draft_failed());
				}
			}
			return null;
		} finally {
			if (operationSequence === saveOperationSequence) isSaving = false;
		}
	}

	// Unconfirmed text is kept on this device until the server saves it, so a
	// lost session, a reload or a closed tab never loses typing.
	async function backUpUnsavedDraft(actor: string, workspace: string, id: string) {
		await writeUnsavedDraft({
			actor,
			workspace,
			publicationId: id,
			revision: id ? revision : undefined,
			segments: posts.map((post) => ({
				key: post.key,
				content: post.content,
				mediaIds: [...post.mediaIds]
			}))
		});
	}

	async function keepAsDraft({ workspace, segments }: UnsavedDraft): Promise<boolean> {
		try {
			const { data } = await client.POST('/publications', {
				params: { header: { 'Idempotency-Key': `unsaved-draft:${segments[0].key}` } },
				body: {
					workspace_id: workspace,
					title: '',
					content_profile: segments.length > 1 ? 'thread' : 'short_text',
					source_text: segments[0].content,
					segments: segments.map((segment) => ({
						id: segment.key,
						body: segment.content,
						media: segment.mediaIds.map((media_id) => ({ media_id }))
					}))
				}
			});
			if (!data) return false;
		} catch {
			return false;
		}
		ui.invalidatePublications({ workspaceId: workspace, scopes: ['drafts'] });
		if (!composerDestroyed) showToast(m.compose_unsaved_kept());
		return true;
	}

	async function restoreUnsavedDraft(workspace: string, id: string, savedRevision?: number) {
		const actor = get(auth).user?.id ?? '';
		const draft = await readUnsavedDraft(actor, workspace, id);
		if (!draft || composerDestroyed || publicationId !== id || selectedWorkspaceId !== workspace)
			return;
		// The server moved on since this backup; its newer content wins.
		if (id && draft.revision !== savedRevision) {
			await removeUnsavedDraft(actor, workspace, id);
			return;
		}
		const unchanged =
			draft.segments.length === posts.length &&
			draft.segments.every(
				(segment, index) =>
					segment.content === posts[index].content &&
					segment.mediaIds.join() === posts[index].mediaIds.join()
			);
		if (
			unchanged ||
			draft.segments.every((segment) => !segment.content.trim() && !segment.mediaIds.length)
		) {
			await removeUnsavedDraft(actor, workspace, id);
			return;
		}
		// Someone who is already writing keeps their post. The earlier one becomes its own draft.
		if (!id && hasContent && (await keepAsDraft(draft))) {
			// The new post may already have taken this backup's place.
			const kept = await readUnsavedDraft(actor, workspace, id);
			if (kept?.savedAt === draft.savedAt) await removeUnsavedDraft(actor, workspace, id);
			return;
		}
		const typing = !id && hasContent;
		const restored = draft.segments.map((segment, index) => {
			const existing = typing
				? undefined
				: (posts.find((post) => post.key === segment.key) ?? posts[index]);
			if (!existing)
				return {
					...makeEmptyPost(),
					key: segment.key,
					content: segment.content,
					mediaIds: segment.mediaIds
				};
			if (existing.content === segment.content) return { ...existing, mediaIds: segment.mediaIds };
			return {
				...existing,
				content: segment.content,
				mentions: undefined,
				trackedLinks: remapTrackedLinks(
					existing.content,
					segment.content,
					existing.trackedLinks,
					(id) => getVariantContent(id, existing.key) === null
				),
				mediaIds: segment.mediaIds
			};
		});
		// Offline, the earlier post cannot become a draft yet, so it waits below the new words.
		posts = typing ? [...posts, ...restored] : restored;
		if (!typing) activePostIndex = 0;
		success = m.compose_unsaved_restored();
		scheduleAutoSave();
	}

	function resumePendingSave() {
		if (composerDestroyed || isSubmitting || !autoSavesDraft || !hasContent || draftConflict)
			return;
		if (getSaveSnapshot() === lastSavedSnapshot) {
			if (error === saveError && !isSaving) error = '';
			return;
		}
		void saveDraft({ background: true });
	}

	function retrySaveNow() {
		capabilityResolver.retryNow();
		resumePendingSave();
	}

	function publicationDateKeys(...timestamps: Array<string | null | undefined>) {
		return [
			...new Set(
				timestamps
					.map((value) => (value ? workspaceDateKeyFromISO(value, scheduleTimezoneLabel) : null))
					.filter((value): value is string => Boolean(value))
			)
		];
	}

	async function reloadSavedTextDraft() {
		if (!draftConflict) return;
		const { data, error: loadError } = await client.GET('/publications/{id}', {
			params: { path: { id: publicationId || draftConflict.conflict.aggregate_id } }
		});
		if (loadError || !data) {
			throw new UserFacingError(toUserMessage(loadError, m.compose_update_draft_failed()));
		}
		await initializeFromPublication(data);
		error = '';
		draftConflict = null;
	}

	async function saveConflictedTextDraftAsCopy() {
		const saved = await saveDraft({ saveAsCopy: true });
		if (!saved) throw new UserFacingError(error || m.compose_save_draft_failed());
		lastSavedSnapshot = getSaveSnapshot();
		draftConflict = null;
		conflictDialogOpen = false;
		success = m.common_draft_saved();
		error = '';
	}

	let reviewBaseline: { id: string; workspaceId: string; snapshot: string } | undefined;
	async function applyClientReview(post: Publication) {
		if (
			composerDestroyed ||
			!reviewBaseline ||
			post.id !== publicationId ||
			post.id !== reviewBaseline.id ||
			selectedWorkspaceId !== reviewBaseline.workspaceId ||
			getSaveSnapshot() !== reviewBaseline.snapshot
		)
			throw new UserFacingError(m.compose_ai_build_failed());
		await initializeFromPublication(post);
		reviewBaseline = { id: post.id, workspaceId: selectedWorkspaceId, snapshot: getSaveSnapshot() };
	}
	async function prepareClientReview(): Promise<Publication> {
		clearAutoSaveTimer();
		if (!(await flushPendingTextDraft())) throw new UserFacingError(m.compose_save_draft_failed());
		const id = publicationId || (await saveDraft({ allowEmpty: true }));
		if (!id) throw new UserFacingError(m.compose_save_draft_failed());
		const baseline = { id, workspaceId: selectedWorkspaceId, snapshot: getSaveSnapshot() };
		const post = await queryClient.query({
			...publicationDetailQueryOptions(queryAPI, baseline.workspaceId, id),
			staleTime: 0
		});
		if (!post) throw new UserFacingError(m.compose_save_draft_failed());
		if (
			composerDestroyed ||
			publicationId !== id ||
			selectedWorkspaceId !== baseline.workspaceId ||
			getSaveSnapshot() !== baseline.snapshot
		)
			throw new UserFacingError(m.compose_ai_build_failed());
		reviewBaseline = baseline;
		return post;
	}

	async function overwriteSavedTextDraft() {
		if (!draftConflict) return;
		const session = await sessionFor(selectedWorkspaceId, publicationId);
		const saved = await session.overwriteConflict();
		publicationId = saved.id;
		revision = saved.revision;
		reviewState = saved.review_state ?? '';
		savedRenditions = saved.renditions;
		refreshSavedTextCardPreviews();
		lastSavedSnapshot = getSaveSnapshot();
		draftConflict = null;
		success = m.compose_changes_saved();
		error = '';
	}

	async function flushPendingTextDraft(): Promise<boolean> {
		if (isSubmitting) return false;
		clearAutoSaveTimer();
		let flushed = true;
		if (composerSession) {
			try {
				await composerSession.flush();
			} catch (cause) {
				flushed = false;
				error = toUserMessage(cause, m.compose_save_draft_failed());
			}
		}
		if (isSubmitting) return false;
		if (
			flushed &&
			autoSavesDraft &&
			hasContent &&
			getSaveSnapshot() !== lastSavedSnapshot &&
			!draftConflict
		) {
			await saveDraft();
		}
		return flushed && !draftConflict && getSaveSnapshot() === lastSavedSnapshot;
	}

	async function deleteDraft(): Promise<DestructiveActionOutcome> {
		if (!publicationId || isDeleting) return { ok: false };
		clearAutoSaveTimer();
		isDeleting = true;
		error = '';
		try {
			const session = await sessionFor(selectedWorkspaceId, publicationId);
			await session.delete();

			const affectedDateKeys = publicationDateKeys(lastSavedScheduleAt);
			ui.invalidatePublications(
				{
					workspaceId: selectedWorkspaceId,
					scopes:
						affectedDateKeys.length > 0
							? ['activity', 'calendar', 'drafts']
							: ['activity', 'drafts'],
					dateKeys: affectedDateKeys
				},
				{ immediate: true }
			);
			composerMedia.pasteMediaUploadQueue.reset();
			linkTracking.reset();
			posts = [makeEmptyPost()];
			activePostIndex = 0;
			publicationId = '';
			lastSavedSnapshot = '';
			lastSavedScheduleAt = '';
			variants = new Map();
			activeVariantAccountId = null;
			selectedDate = undefined;
			selectedTime = null;
			randomDelayOverride = 'default';
			showDeleteConfirm = false;
			unsavedChanges?.clear(unsavedChangesKey);
			await onDeleted?.();
			return {
				ok: true,
				successMessage: m.common_post_deleted(),
				returnFocus: document.getElementById('post-textarea-0')
			};
		} catch (cause) {
			soundPreferences.play('error');
			return {
				ok: false,
				message: toUserMessage(cause, m.compose_delete_post_failed())
			};
		} finally {
			isDeleting = false;
		}
	}

	function requestDraftDelete(event: MouseEvent) {
		// Shift skips the question for drafts only. A scheduled post always asks.
		void requestDestructiveAction(
			{ shiftKey: event.shiftKey && autoSavesDraft },
			() => (showDeleteConfirm = true),
			deleteDraft
		);
	}

	const scheduledDelete = $derived(
		scheduledDeleteQuestion(
			initialPublication && {
				status: initialPublication.status,
				scheduled_at: lastSavedScheduleAt
			},
			scheduleTimezoneLabel
		)
	);

	let composerContentElement: HTMLDivElement | null = $state(null);
	let writingArea = $state<HTMLDivElement>();

	// Mod+Enter adds a post to the thread; Mod+Shift+Enter runs the primary action.
	function handleComposerShortcut(event: KeyboardEvent) {
		if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.altKey) return;
		if (event.defaultPrevented || event.isComposing) return;
		const target = event.target;
		if (!(target instanceof HTMLElement) || !composerContentElement?.contains(target)) return;
		if (!target.isContentEditable && target.tagName !== 'TEXTAREA') return;
		event.preventDefault();
		event.stopPropagation();
		if (!event.shiftKey) {
			if (activeVariantAccountId || isSubmitting) return;
			const post = activePost;
			const caret =
				post && target.id === `post-textarea-${activePostIndex}`
					? editors[post.key]?.caretOffset()
					: undefined;
			if (caret === undefined) addPost();
			else splitPostAt(activePostIndex, caret);
			return;
		}
		if (isSubmitting || isSaving) return;
		if (!autoSavesDraft) {
			if (canSaveEditedPost) void saveEditedPost();
		} else if (canQuickSchedule) {
			void quickSchedule();
		} else {
			focusFirstBlocker();
		}
	}

	function focusFirstBlocker() {
		if (!hasContent) {
			document.getElementById('post-textarea-0')?.focus();
			return;
		}
		if (firstGlobalError) void focusComposerIssue(firstGlobalError);
	}

	async function moveToDrafts() {
		if (!publicationId || isSaving || isSubmitting) return;
		error = '';
		success = '';
		const affectedDateKeys = publicationDateKeys(lastSavedScheduleAt);
		try {
			if (getSaveSnapshot() !== lastSavedSnapshot) {
				const savedID = await saveDraft({ scheduledAt: lastSavedScheduleAt || null });
				if (!savedID) throw new UserFacingError(m.compose_save_changes_failed());
			}
			isSaving = true;
			await (await sessionFor(selectedWorkspaceId, publicationId)).cancel();
			lastSavedSnapshot = getSaveSnapshot();
			success = m.compose_moved_to_drafts();
			ui.invalidatePublications(
				{
					workspaceId: selectedWorkspaceId,
					scopes: ['activity', 'calendar', 'drafts'],
					dateKeys: affectedDateKeys,
					activities: ['draft', 'scheduled']
				},
				{ immediate: true }
			);
			if (onSuccess) scheduleUiTimeout(() => onSuccess(), 500);
		} catch (cause) {
			error = toUserMessage(cause, m.compose_move_to_drafts_failed());
			soundPreferences.play('error');
		} finally {
			isSaving = false;
		}
	}

	function submissionError(): string {
		if (!selectedWorkspaceId) return m.compose_please_select_workspace();
		if (!hasContent) return m.compose_please_enter_content();
		const uploadError = composerMedia.pasteMediaUploadBlocker();
		if (uploadError) return uploadError;
		return selectedAccountIds.length === 0 ? m.compose_select_account() : '';
	}

	function sameScheduleInstant(left: string, right: string): boolean {
		if (left === right) return true;
		if (!left || !right) return false;
		const leftMs = Date.parse(left);
		const rightMs = Date.parse(right);
		return !Number.isNaN(leftMs) && leftMs === rightMs;
	}

	function canSkipSaveForDelivery(desiredScheduleAt: string): boolean {
		return (
			Boolean(publicationId) &&
			!draftConflict &&
			sameScheduleInstant(lastSavedScheduleAt, desiredScheduleAt) &&
			getSaveSnapshot() === lastSavedSnapshot &&
			(!composerSession ||
				(composerSession.snapshot.publicationId === publicationId &&
					!composerSession.snapshot.dirty))
		);
	}

	async function saveEditedPost(navigateOnSuccess = true): Promise<boolean> {
		if (!publicationId || !initialPublication) return false;
		error = submissionError();
		success = '';

		if (error) return false;
		if ((selectedDate && !selectedTime) || (!selectedDate && selectedTime)) {
			error = m.compose_select_date_time();
			return false;
		}
		const pollError = selectedDate && selectedTime ? configuredPollError() : '';
		if (pollError) {
			error = pollError;
			return false;
		}
		if (selectedDate && selectedTime && !selectedWorkspaceSettingsReady) {
			error = m.compose_load_workspace_settings_failed();
			workspaceSettingsError = error;
			return false;
		}
		const scheduledAt = getScheduledAt();
		if (selectedDate && selectedTime && !scheduledAt) {
			error = m.compose_invalid_timezone_time();
			return false;
		}
		isSaving = true;
		try {
			if (composerSession) await composerSession.flush();
			const targetPublicationID = canSkipSaveForDelivery(scheduledAt ?? '')
				? publicationId
				: await saveDraft({ scheduledAt: scheduledAt ?? null });
			if (!targetPublicationID) {
				throw new UserFacingError(error || m.compose_save_publication_failed());
			}
			if (scheduledAt) {
				try {
					await (await sessionFor(selectedWorkspaceId, targetPublicationID)).schedule();
				} catch (scheduleError) {
					const failure = await deliveryFailure(scheduleError, 'publish_scheduled');
					if (failure.issue) await focusComposerIssue(failure.issue);
					throw new UserFacingError(failure.message);
				}
				validationIssues = [];
			}

			lastSavedSnapshot = getSaveSnapshot();
			if (!scheduledAt || !navigateOnSuccess) success = m.compose_changes_saved();
			soundPreferences.play('success');
			ui.invalidatePublications(
				{
					workspaceId: selectedWorkspaceId,
					scopes: ['activity', 'drafts'],
					activities: scheduledAt ? ['draft', 'scheduled'] : ['draft']
				},
				{ immediate: true }
			);

			if (navigateOnSuccess && scheduledAt) {
				deliveryScheduledAt = scheduledAt;
				deliveryPublicationID = targetPublicationID;
			} else if (navigateOnSuccess && onSuccess) {
				scheduleUiTimeout(() => onSuccess(), 500);
			}
			return true;
		} catch (cause) {
			error = toUserMessage(cause, m.compose_save_changes_failed());
			saveError = '';
			soundPreferences.play('error');
			return false;
		} finally {
			isSaving = false;
		}
	}

	async function publish(publishNow: boolean = false, fromDialog = false) {
		// Publishing can stop before it saves, so a failed save still tries again.
		clearAutoSaveTimer(true);
		error = submissionError();
		success = '';
		publishedNotices = [];
		deliveryPublicationID = '';

		if (error) return;
		const pollError = configuredPollError();
		if (pollError) {
			error = pollError;
			return;
		}

		let scheduledAt: string | undefined;
		if (publishNow) {
			scheduledAt = new Date().toISOString();
		} else {
			if (!selectedWorkspaceSettingsReady) {
				error = m.compose_load_workspace_settings_failed();
				workspaceSettingsError = error;
				return;
			}
			scheduledAt = getScheduledAt();
			if (!scheduledAt) {
				error =
					selectedDate && selectedTime
						? m.compose_invalid_timezone_time()
						: m.compose_select_date_time();
				return;
			}
			if (!isSchedulableInstant(scheduledAt, effectiveRandomDelayMinutes)) {
				// Moving to the next slot changes the time on the button; scheduling
				// waits for another press so the post never goes out at an unseen time.
				if (fromDialog || !(await advanceStaleSchedule())) error = scheduleTooSoonMessage();
				return;
			}
		}

		let issueToFocusAfterSubmit: ComposerIssue | null = null;
		isSubmitting = true;

		try {
			if (isThread) {
				const validPosts = posts.filter(
					(post) => post.content.trim().length > 0 || post.mediaIds.length > 0
				);
				if (validPosts.length < 2) {
					throw new UserFacingError(m.compose_thread_minimum());
				}
			}

			const operation = publishNow ? 'publish_immediate' : 'publish_scheduled';
			// A current answer that lets this go out is enough, because the server checks again
			// before sending. One that blocks is asked again: it may have been fixed elsewhere.
			if (
				(!capabilityResolver.capabilityReadinessCurrent || operationReadinessBlocker(operation)) &&
				!(await capabilityResolver.resolveCapabilitiesCurrent())
			) {
				throw new UserFacingError(
					capabilityResolver.capabilityResolveError || m.compose_load_readiness_failed()
				);
			}
			const readinessBlocker = operationReadinessBlocker(operation);
			if (readinessBlocker) {
				issueToFocusAfterSubmit = firstGlobalError;
				throw new UserFacingError(readinessBlocker);
			}

			if (composerSession) await composerSession.flush();
			const desiredScheduleAt = publishNow ? '' : (scheduledAt ?? '');
			const targetPublicationID = canSkipSaveForDelivery(desiredScheduleAt)
				? publicationId
				: await saveDraft({
						scheduledAt: publishNow ? null : (scheduledAt ?? null)
					});

			if (!targetPublicationID) {
				throw new UserFacingError(error || m.compose_save_publication_failed());
			}
			let action;
			try {
				const session = await sessionFor(selectedWorkspaceId, targetPublicationID);
				action = publishNow ? await session.publishNow() : await session.schedule();
			} catch (actionError) {
				const failure = await deliveryFailure(actionError, operation);
				issueToFocusAfterSubmit = failure.issue;
				throw new UserFacingError(failure.message);
			}
			validationIssues = [];
			if (action?.workspace_activated && action.activation_publication_id) {
				activationPublicationID = action.activation_publication_id;
			}
			deliveryPublicationID = action?.publication_id || targetPublicationID;
			publishedNotices = publishNow
				? destinationNotices(
						selectedAccountIds,
						capabilityResolver.resolvedCapabilities,
						requiredValuesByAccount,
						'published'
					)
				: [];

			deliveryScheduledAt = publishNow ? '' : (scheduledAt ?? '');
			// A published post is only a success once the networks say so.
			if (publishNow) departures.follow(deliveryPublicationID);
			else soundPreferences.play('success');
			ui.invalidatePublications(
				{
					workspaceId: selectedWorkspaceId,
					scopes: ['activity', 'calendar', 'drafts'],
					dateKeys: publicationDateKeys(scheduledAt),
					activities: ['draft', publishNow ? 'published' : 'scheduled']
				},
				{ immediate: true }
			);
			ui.refreshWorkspaceSetup();
		} catch (cause) {
			error = toUserMessage(cause, m.compose_publish_failed());
			saveError = '';
			soundPreferences.play('error');
		} finally {
			isSubmitting = false;
			// The dialog still holds the focus and says what is wrong.
			if (issueToFocusAfterSubmit && !(fromDialog && showScheduleDialog)) {
				await tick();
				await focusComposerIssue(issueToFocusAfterSubmit);
			}
		}
	}

	function resetAfterDeliveryFeedback() {
		publishedNotices = [];
		deliveryPublicationID = '';
		activationPublicationID = '';
		if (isEditMode) {
			onSuccess?.();
			return;
		}
		resetAfterSuccessfulPublication();
	}

	/** An empty composer with its time already chosen. */
	async function writeForNextSlot() {
		const stays = !isEditMode;
		resetAfterDeliveryFeedback();
		if (!stays) return;
		await fillNextSlot(true);
		await tick();
		document.getElementById('post-textarea-0')?.focus();
	}

	function addPost() {
		void startFirstComposition('content_mode');
		const newIndex = activePostIndex + 1;
		posts = [...posts.slice(0, newIndex), makeEmptyPost(), ...posts.slice(newIndex)];
		variants = normalizeVariantsMap(variants, posts);
		activePostIndex = newIndex;
		onThreadStateChange?.(true);
		scheduleAutoSave();
		tick().then(() => {
			document.getElementById(`post-textarea-${newIndex}`)?.focus();
		});
	}

	function removePost(index: number) {
		if (posts.length <= 1) return;
		const before = { posts, variants, index, caret: posts[index]?.content.length ?? 0 };
		const removed = posts[index];
		const removedPostKey = removed?.key;
		if (removedPostKey) {
			composerMedia.pasteMediaUploadQueue.discardWhere(
				(upload) => upload.target.postKey === removedPostKey
			);
		}
		posts = posts.filter((_, i) => i !== index);
		variants = normalizeVariantsMap(variants, posts);
		if (activePostIndex >= posts.length) {
			activePostIndex = posts.length - 1;
		}
		onThreadStateChange?.(posts.length > 1);
		scheduleAutoSave();
		if (!removed?.content && !removed?.mediaIds.length && !removed?.poll) return;
		if (threadUndo) dismissToast(threadUndo.toastId);
		threadUndo = {
			before,
			after: posts,
			toastId: showToast(m.compose_post_removed(), 'neutral', {
				actionLabel: m.common_undo(),
				onAction: undoThreadEdit,
				duration: 8000
			})
		};
	}

	const editors: Record<string, PostEditor | undefined> = {};
	/** Removing a post clears its reference after the list has moved on, which can name a post that stays. */
	function registerEditor(key: string, editor: PostEditor | null | undefined) {
		if (editor) editors[key] = editor;
	}
	/** The thread before the last split or join, offered until the thread changes. */
	let threadUndo: { before: ThreadEdit; after: PostItem[]; toastId: string | number } | null = null;

	function applyThreadEdit(edit: ThreadEdit, message: string) {
		const before = { posts, variants, index: activePostIndex, caret: 0 };
		if (threadUndo) dismissToast(threadUndo.toastId);
		showThreadEdit(edit);
		threadUndo = {
			before,
			after: posts,
			toastId: showToast(message, 'neutral', {
				actionLabel: m.common_undo(),
				onAction: undoThreadEdit,
				duration: 8000
			})
		};
	}

	function showThreadEdit(edit: ThreadEdit) {
		for (const post of posts) {
			const next = edit.posts.find((item) => item.key === post.key);
			if (next) linkTracking.textChanged(post.key, null, post.content, next.content);
		}
		posts = edit.posts.map((post) =>
			post.link || !firstComposerURL(post.content)
				? post
				: { ...post, link: initialLinkDraft(post) }
		);
		variants = normalizeVariantsMap(edit.variants, posts);
		activePostIndex = edit.index;
		linkUrl = firstComposerURL(posts[0].content);
		validationIssues = [];
		onThreadStateChange?.(posts.length > 1);
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
		const key = posts[edit.index].key;
		void tick().then(() => editors[key]?.focusAt(edit.caret));
	}

	function undoThreadEdit() {
		const undo = threadUndo;
		threadUndo = null;
		if (!undo) return;
		dismissToast(undo.toastId);
		// Text written since then wins over the undo.
		if (sameThread(posts, undo.after)) showThreadEdit(undo.before);
	}

	// The editor's own history cannot see text that moved between posts.
	function handleThreadUndoShortcut(event: KeyboardEvent) {
		if (!threadUndo || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey)) return;
		if (event.key.toLowerCase() !== 'z' || activeVariantAccountId || isSubmitting) return;
		if (!sameThread(posts, threadUndo.after)) return;
		event.preventDefault();
		event.stopPropagation();
		undoThreadEdit();
	}

	function splitPostAt(index: number, offset: number) {
		const post = posts[index];
		if (!post || activeVariantAccountId || isSubmitting) return;
		if (!post.content.slice(0, offset).trim() || !post.content.slice(offset).trim()) {
			activePostIndex = index;
			addPost();
			return;
		}
		applyThreadEdit(
			splitPost(posts, variants, index, offset, makeEmptyPost().key),
			m.compose_post_split()
		);
	}

	/** Backspace at the start of a post joins it to the one above, unless something would be lost. */
	function joinPostAbove(index: number): boolean {
		const post = posts[index];
		if (!post || index === 0 || activeVariantAccountId || isSubmitting) return false;
		if (
			composerMedia.pasteMediaUploads.some((upload) => upload.target.postKey === post.key) ||
			Object.values(segmentSettingsByPost[post.key] ?? {}).some(
				(settings) => Object.keys(settings).length > 0
			)
		)
			return false;
		const joined = mergeIntoPrevious(posts, variants, index, composerMediaLimit);
		if (!joined) return false;
		if (post.content || post.mediaIds.length) applyThreadEdit(joined, m.compose_posts_joined());
		else showThreadEdit(joined);
		return true;
	}

	function overflowHighlights(text: string, sent: string) {
		const start = overflowStart(text, editorPlatformLimits, sent);
		return start === null
			? []
			: [
					{
						start,
						end: text.length,
						class: 'bg-destructive/15 text-destructive',
						acrossBreaks: true
					}
				];
	}

	function continueInNewPost(index: number) {
		const post = posts[index];
		const start = post && overflowStart(post.content, editorPlatformLimits, countedText(post));
		if (start) splitPostAt(index, breakBefore(post.content, start));
	}

	function pasteAnywhere(event: ClipboardEvent) {
		const target = event.target;
		if (deliveryPublicationID || event.defaultPrevented || !(target instanceof HTMLElement)) return;
		if (target.isContentEditable || target.closest('input, textarea, [role="dialog"]')) return;
		if (document.querySelector('[role="dialog"]')) return;
		composerMedia.handlePaste(event);
	}

	function handleReorder(newItems: PostItem[]) {
		if (newItems.every((post, index) => post.key === posts[index]?.key)) return;
		undoReorderIDs = posts.map((post) => post.key);
		const activeKey = posts[activePostIndex]?.key;
		posts = newItems;
		variants = normalizeVariantsMap(variants, newItems);
		activePostIndex = Math.max(
			0,
			newItems.findIndex((post) => post.key === activeKey)
		);
		scheduleAutoSave();
	}
	function undoThreadReorder() {
		if (!undoReorderIDs) return;
		const activeKey = posts[activePostIndex]?.key;
		posts = undoReorderIDs.flatMap((key) => posts.find((post) => post.key === key) ?? []);
		variants = normalizeVariantsMap(variants, posts);
		activePostIndex = Math.max(
			0,
			posts.findIndex((post) => post.key === activeKey)
		);
		undoReorderIDs = null;
		scheduleAutoSave();
	}

	function handleVariantChange(
		accountId: string,
		index: number,
		value: string,
		mentions?: MentionMetadata
	) {
		const newVariants = new SvelteMap(variants);
		const postKey = posts[index]?.key;
		if (!postKey) return;
		const previousContent = getVariantContent(accountId, postKey) ?? posts[index].content;
		const current = {
			...normalizeVariantRecord(newVariants.get(accountId), posts),
			[postKey]: {
				...(normalizeVariantRecord(newVariants.get(accountId), posts)[postKey] ?? {
					content: posts[index].content,
					mediaIds: [...posts[index].mediaIds]
				}),
				content: value,
				mentions:
					mentions ??
					remapMentionMetadata(
						getVariantContent(accountId, postKey) ?? posts[index].content,
						value,
						normalizeVariantRecord(newVariants.get(accountId), posts)[postKey]?.mentions
					),
				contentInherited: false
			}
		};
		newVariants.set(accountId, current);
		variants = newVariants;
		moveAccountLinks(accountId, postKey, previousContent, value);
		linkTracking.textChanged(postKey, accountId, previousContent, value);
		scheduleAutoSave();
	}

	function moveAccountLinks(accountId: string, postKey: string, before: string, after: string) {
		const post = posts.find((item) => item.key === postKey);
		if (before === after || !post?.trackedLinks?.some((link) => link.account_id === accountId))
			return;
		posts = posts.map((item) =>
			item.key === postKey
				? {
						...item,
						trackedLinks: remapTrackedLinks(
							before,
							after,
							item.trackedLinks,
							(id) => id === accountId
						)
					}
				: item
		);
	}

	/** Follows the account's URLs back into the shared text before its own version goes. */
	function returnLinksToSharedText(accountId: string) {
		for (const { key, content } of posts) {
			const own = getVariantContent(accountId, key);
			if (own !== null) moveAccountLinks(accountId, key, own, content);
		}
	}

	function activateVariantTab(accountId: string | null) {
		activeVariantAccountId = accountId;
		// Back on All, the preview stays with the account just edited.
		if (accountId) sidePreviewAccountId = accountId;
		composerMedia.previewMediaOpen = false;
		previewPollEditingKeys.clear();
	}

	function unsyncAccount(accountId: string) {
		if (!variants.has(accountId)) {
			variants = new Map([...variants, [accountId, makeVariantRecord(posts)]]);
		}
		activeVariantAccountId = accountId;
		scheduleAutoSave();
	}

	function editAccountVersion(accountId: string) {
		if (variants.has(accountId)) {
			activateVariantTab(accountId);
			return;
		}
		unsyncAccount(accountId);
	}

	function detachSharedContent(accountId: string) {
		const record = normalizeVariantRecord(variants.get(accountId), posts);
		for (const post of posts) {
			const variant = record[post.key];
			variant.content = getVariantContent(accountId, post.key) ?? post.content;
			variant.mediaIds = [...(getVariantMediaIds(accountId, post.key) ?? post.mediaIds)];
			variant.contentInherited = false;
			variant.mediaInherited = false;
			composerMedia.snapshotAccountMediaAltTexts(accountId, variant.mediaIds);
		}
		variants = new SvelteMap(variants).set(accountId, record);
		scheduleAutoSave();
	}

	function restoreSharedContent(account: SocialAccount) {
		const key = nativeDescriptionKey(account);
		if (key) {
			captionMentionsByAccount = { ...captionMentionsByAccount, [account.id]: null };
			updateAccountSetting(account, key, '');
		}
		resyncAccount(account.id);
	}

	function resyncAccount(accountId: string) {
		composerMedia.resetAccountMediaAltTexts(accountId);
		if (!variants.has(accountId)) return;
		returnLinksToSharedText(accountId);
		composerMedia.pasteMediaUploadQueue.discardWhere(
			(upload) => upload.target.variantAccountId === accountId
		);
		const nextVariants = new SvelteMap(variants);
		nextVariants.delete(accountId);
		variants = nextVariants;
		scheduleAutoSave();
	}

	function variantHasContentOverride(accountId: string): boolean {
		return Object.values(variants.get(accountId) ?? {}).some(
			(variant) => !variant.contentInherited
		);
	}

	function skippedFields(accountId: string): ('content' | 'media')[] {
		const fields: ('content' | 'media')[] = [];
		if (sharedEdit.text && variantFieldDiffers(accountId, 'content')) fields.push('content');
		if (sharedEdit.media && variantFieldDiffers(accountId, 'media')) fields.push('media');
		return fields;
	}

	function variantFieldDiffers(accountId: string, field: 'content' | 'media'): boolean {
		return posts.some((post) => {
			if (field === 'content') {
				const content = getVariantContent(accountId, post.key);
				return content !== null && content.trim() !== post.content.trim();
			}
			if (composerMedia.isFitDerived(accountId, post.key)) return false;
			const mediaIds = getVariantMediaIds(accountId, post.key);
			return mediaIds !== null && mediaIds.join('\n') !== post.mediaIds.join('\n');
		});
	}

	function applySharedToCustomVariants() {
		for (const account of skippedCustomAccounts) {
			for (const field of skippedFields(account.id)) resetNativeField(account, field);
		}
		sharedEdit = { text: false, media: false };
		scheduleAutoSave();
	}

	function keepCustomVariantsSeparate() {
		keptSeparateAccountIds = [
			...keptSeparateAccountIds,
			...skippedCustomAccounts.map((account) => account.id)
		];
		sharedEdit = { text: false, media: false };
	}

	function variantHasMediaOverride(accountId: string): boolean {
		return Object.values(variants.get(accountId) ?? {}).some((variant) => !variant.mediaInherited);
	}

	function resetVariantField(accountId: string, field: 'content' | 'media') {
		const existing = variants.get(accountId);
		if (!existing) return;
		if (field === 'media') {
			composerMedia.resetAccountMediaAltTexts(accountId);
			composerMedia.pasteMediaUploadQueue.discardWhere(
				(upload) => upload.target.variantAccountId === accountId
			);
		}
		if (field === 'content') returnLinksToSharedText(accountId);
		const nextRecord = normalizeVariantRecord(existing, posts);
		for (const post of posts) {
			const variant = nextRecord[post.key];
			if (!variant) continue;
			if (field === 'content') {
				variant.content = post.content;
				variant.contentInherited = true;
			} else {
				variant.mediaIds = [...post.mediaIds];
				variant.mediaInherited = true;
			}
		}
		if (
			Object.values(nextRecord).every(
				(variant) => variant.contentInherited && variant.mediaInherited
			)
		) {
			resyncAccount(accountId);
			return;
		}
		variants = new SvelteMap(variants).set(accountId, nextRecord);
		scheduleAutoSave();
	}

	function openScheduleDialog() {
		if (!selectedWorkspaceSettingsReady) {
			error = m.compose_load_workspace_settings_failed();
			workspaceSettingsError = error;
			return;
		}
		scheduleDialogSession++;
		showScheduleDialog = true;
		void loadScheduleDialog();
	}

	async function loadScheduleDialog() {
		try {
			ScheduleDialog ??= (await import('./composer-schedule-dialog.svelte')).default;
		} catch (cause) {
			if (!showScheduleDialog) return;
			showScheduleDialog = false;
			error = toUserMessage(cause, m.compose_load_composer_failed());
		}
	}

	function connectFromSchedule() {
		scheduleAutoSave();
		void openConnectDialog();
	}

	/** Schedules what the dialog holds. Returns why it did not happen, for the dialog to show. */
	async function scheduleFromDialog(): Promise<string> {
		if (!autoSavesDraft) await saveEditedPost(false);
		else await publish(false, true);
		return showScheduleDialog ? takeDialogError() : '';
	}

	// The dialog shows the error itself, so it is not repeated in a toast behind it.
	function takeDialogError(): string {
		const message = error;
		error = '';
		return message;
	}

	// A planned date belongs to the draft, so it is saved the moment it is chosen.
	async function savePlannedDate(): Promise<string> {
		if (!hasContent) return '';
		clearAutoSaveTimer();
		if (!(await saveDraft())) return takeDialogError() || m.compose_save_draft_failed();
		success = m.compose_schedule_planned({ date: formatScheduledDisplay() });
		scheduleUiTimeout(() => (success = ''), 3000);
		return '';
	}

	// A disabled action has no tooltip on touch, so a tap leads to what is missing.
	function resolveDeliveryBlocker() {
		if (hasNoAccounts && canConnectAccounts) void openConnectDialog();
		else if (selectedAccounts.length === 0) scheduleNotice = scheduleDisabledReason;
		else focusFirstBlocker();
	}

	async function fillNextSlot(showComposerError = false): Promise<boolean> {
		if (!selectedWorkspaceId) return false;
		if (!selectedWorkspaceSettingsReady) {
			workspaceSettingsError = m.compose_load_workspace_settings_failed();
			if (showComposerError) error = workspaceSettingsError;
			return false;
		}
		const requestSequence = ++nextSlotRequestSequence;
		const workspaceId = selectedWorkspaceId;
		const timeZone = scheduleTimezoneLabel;
		suggestingSlot = true;
		try {
			// Read again, so a slot taken since the button was drawn is never reused.
			const data = await queryClient.query({
				...nextPostingSlotQueryOptions(schedulingQueryAPI, workspaceId),
				staleTime: 0
			});
			if (
				requestSequence !== nextSlotRequestSequence ||
				selectedWorkspaceId !== workspaceId ||
				scheduleTimezoneLabel !== timeZone
			) {
				return false;
			}
			const slot = nextSlotChoice(data, timeZone);
			if (slot) {
				selectedDate = slot.date;
				selectedTime = slot.time;
				return true;
			}
			if (showComposerError) error = m.compose_no_free_slot();
		} catch (e) {
			if (requestSequence !== nextSlotRequestSequence || selectedWorkspaceId !== workspaceId) {
				return false;
			}
			console.error('Failed to get next available slot:', e);
			if (showComposerError) error = m.compose_next_free_slot_failed();
		} finally {
			if (requestSequence === nextSlotRequestSequence) suggestingSlot = false;
		}
		return false;
	}

	function selectedScheduleIsReachable(): boolean {
		const scheduledAt = getScheduledAt();
		return !scheduledAt || isSchedulableInstant(scheduledAt, effectiveRandomDelayMinutes);
	}

	function scheduleTooSoonMessage(): string {
		return effectiveRandomDelayMinutes > 0
			? m.compose_schedule_too_soon_for_delay({ minutes: effectiveRandomDelayMinutes })
			: m.compose_schedule_future();
	}

	// A draft's selected time goes stale while the composer stays open. Once the
	// random delay could run it before now, the server refuses it, so move it to
	// the next open slot and say so. Scheduled posts keep their time.
	async function advanceStaleSchedule(): Promise<boolean> {
		if (advancingStaleSchedule || !autoSavesDraft || !selectedDate || !selectedTime) return false;
		if (!selectedWorkspaceSettingsReady || selectedScheduleIsReachable()) return false;
		advancingStaleSchedule = true;
		const missed = formatScheduledDisplay();
		try {
			if (!(await fillNextSlot(false))) return false;
			scheduleNotice = m.compose_schedule_moved_to_next_slot({
				missed,
				schedule: formatScheduledDisplay()
			});
			return selectedScheduleIsReachable();
		} finally {
			advancingStaleSchedule = false;
		}
	}

	$effect(() => {
		if (!autoSavesDraft || !selectedDate || !selectedTime || !selectedWorkspaceSettingsReady) {
			return;
		}
		if (deliveryPublicationID) return;
		void effectiveRandomDelayMinutes;
		const check = () =>
			untrack(() => {
				if (!isSubmitting && !isSaving && !suggestingSlot) void advanceStaleSchedule();
			});
		const checkWhenVisible = () => {
			if (document.visibilityState === 'visible') check();
		};
		check();
		const timer = setInterval(check, 30_000);
		document.addEventListener('visibilitychange', checkWhenVisible);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', checkWhenVisible);
		};
	});

	async function quickSchedule() {
		if (!selectedDate || !selectedTime) {
			if (!(await fillNextSlot(true))) return;
		}
		showScheduleDialog = false;
		await publish(false);
	}

	function formatScheduledDisplay(): string {
		if (!selectedDate) return m.compose_schedule();
		return formatScheduleLabel(selectedDate, selectedTime);
	}

	function formatScheduleLabel(day: CalendarDate, time: string | null): string {
		const now = workspaceClock(scheduleTimezoneLabel).date;
		const diffDays = day.compare(now);
		const timeSuffix = time ? ` ${formatWallClockTime(time)}` : '';

		if (diffDays === 0) return `${m.common_today()}${timeSuffix}`;
		if (diffDays === 1) return `${m.common_tomorrow()}${timeSuffix}`;
		const date = day.toDate(scheduleTimezoneLabel);
		return `${date.toLocaleDateString(getLocaleTag(), {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			timeZone: scheduleTimezoneLabel
		})}${timeSuffix}`;
	}

	// A client's requested changes stay in view while the author edits, until the post is
	// sent for review again or approved (both change reviewState).
	let clientReviewRequested = $state(false);
	const clientReviewsQuery = createQuery(() => ({
		...publicationReviewsQueryOptions(
			publicationReviewQueryAPI,
			selectedWorkspaceId,
			publicationId
		),
		enabled: reviewState === 'changes_requested' && Boolean(selectedWorkspaceId && publicationId)
	}));
	const requestedChanges = $derived.by(() => {
		if (reviewState !== 'changes_requested') return undefined;
		const latest = clientReviewsQuery.data?.[0];
		return latest?.decision === 'changes_requested' && latest.feedback?.trim() ? latest : undefined;
	});
	function openClientReview() {
		clientReviewRequested = true;
		composerSettingsOpen = true;
	}

	// The next free queue slot, shown on the primary action before anyone presses it.
	// A failed read keeps the generic label; pressing the primary reports the failure.
	const queueSlotQuery = createQuery(() => ({
		...nextPostingSlotQueryOptions(schedulingQueryAPI, selectedWorkspaceId),
		// The open slot changes as time passes, so the label follows it.
		refetchInterval: 60_000,
		enabled:
			autoSavesDraft &&
			Boolean(selectedWorkspaceId) &&
			workspaceCtx.settingsReady &&
			workspaceCtx.currentWorkspace?.id === selectedWorkspaceId
	}));
	const queueSlotLabel = $derived.by(() => {
		const slot = autoSavesDraft
			? nextSlotChoice(queueSlotQuery.data, scheduleTimezoneLabel)
			: undefined;
		return slot ? formatScheduleLabel(slot.date, slot.time) : '';
	});

	function nativePreviewTitle(account: SocialAccount): string | undefined {
		const provider = getPlatformKey(account.platform);
		if (!['youtube', 'peertube', 'pinterest', 'lemmy', 'piefed', 'reddit'].includes(provider))
			return undefined;
		const values = settingsForAccount(account);
		return String(
			values.title ||
				values.video_title ||
				values.pin_title ||
				posts[0]?.content.split('\n')[0] ||
				''
		);
	}

	function nativeDescriptionKey(account: SocialAccount): string | undefined {
		const key = nativeDescriptionKeyForProvider(
			account.platform,
			previewForAccount(account).format
		);
		if (
			account.publishing_backend === 'zernio' &&
			!visibleSettings(account).some((field) => field.key === key)
		)
			return;
		return key;
	}
	function joinedDescriptionKey(account: SocialAccount): string | undefined {
		return posts.length > 1 &&
			capabilityResolver.resolvedCapabilities[account.id]?.segment_strategy === 'join'
			? nativeDescriptionKey(account)
			: undefined;
	}
	function nativeHasCaptionOverride(account: SocialAccount): boolean {
		const key = nativeDescriptionKey(account);

		return (
			Boolean(captionMentionsByAccount[account.id]) ||
			Boolean(key && settingsByAccount[account.id]?.[key])
		);
	}
	function nativeHasCustomText(account: SocialAccount): boolean {
		return variantHasContentOverride(account.id) || nativeHasCaptionOverride(account);
	}
	function nativeEditableText(post: PostItem): string {
		if (activeVariantAccount && posts.indexOf(post) === 0) {
			const key = nativeDescriptionKey(activeVariantAccount);
			const value = key
				? parseComposerSettingOptionalString(settingsByAccount[activeVariantAccount.id]?.[key])
				: undefined;
			if (value !== undefined && (value || captionMentionsByAccount[activeVariantAccount.id]))
				return value;
		}
		if (activeVariantAccount && joinedDescriptionKey(activeVariantAccount))
			return authoredJoinedBody(activeVariantAccount);
		return getEditorContentForPost(post);
	}
	function resetNativeField(account: SocialAccount, field: 'content' | 'media') {
		if (field === 'content') {
			const key = nativeDescriptionKey(account);
			const hasCaptionOverride = nativeHasCaptionOverride(account);
			const resetCaptionOnly = Boolean(joinedDescriptionKey(account) && hasCaptionOverride);
			if (key && hasCaptionOverride) {
				captionMentionsByAccount = { ...captionMentionsByAccount, [account.id]: null };
				updateAccountSetting(account, key, '');
			}
			if (resetCaptionOnly) return;
		}
		resetVariantField(account.id, field);
	}

	function initialLinkDraft(post: PostItem): LinkDraft {
		return {
			destinations: Object.fromEntries(
				selectedAccounts.map((account) => {
					const values = {
						...settingsByAccount[account.id],
						...segmentSettingsByPost[post.key]?.[account.id]
					};
					return [account.id, { mode: values.url || values.link_url ? 'legacy' : 'post' }];
				})
			)
		};
	}
	function authoredJoinedBody(account: SocialAccount): string {
		return posts
			.map((post) => (getVariantContent(account.id, post.key) ?? post.content).trim())
			.filter(Boolean)
			.join('\n\n');
	}
	function outgoingJoinedBody(account: SocialAccount): string {
		return posts
			.map((post) => outgoingBody(post, account).trim())
			.filter(Boolean)
			.join('\n\n');
	}
	function previewLinkURL(post: PostItem, account: SocialAccount): string {
		const body = outgoingBody(post, account);
		const mediaCount = (getVariantMediaIds(account.id, post.key) ?? post.mediaIds).length;
		const values = {
			...settingsForAccount(account),
			...segmentSettingsByPost[post.key]?.[account.id]
		};
		const provider = getPlatformKey(account.platform);
		const hasNativeOrCustomPoll = Boolean(
			post.poll && ['native', 'custom'].includes(post.poll.destinations[account.id]?.mode ?? '')
		);
		if (
			shouldSuppressPreviewLink(provider, mediaCount, post.link, account.id, hasNativeOrCustomPoll)
		) {
			return '';
		}
		return linkURL(post.link, account.id, body, values);
	}
	function joinedPreviewLinkURL(account: SocialAccount): string {
		return linkURL(
			posts[0]?.link,
			account.id,
			outgoingJoinedBody(account),
			settingsForAccount(account)
		);
	}
	function previewSourcePosts(segment: PreviewSegment): PostItem[] {
		if (activeVariantAccount && joinedDescriptionKey(activeVariantAccount))
			return posts.slice(0, 1);
		if (
			activeVariantAccount &&
			posts.length > 1 &&
			capabilityResolver.resolvedCapabilities[activeVariantAccount.id]?.segment_strategy === 'join'
		)
			return posts;
		const post = posts.find((item) => item.key === segment.id);
		return post ? [post] : [];
	}
	function handleNativeTextChange(
		post: PostItem,
		index: number,
		value: string,
		mentions?: MentionMetadata
	) {
		if (!activeVariantAccountId) return;
		const id = activeVariantAccountId;
		if (!post.link && accountTextURL(value))
			posts = posts.map((item) =>
				item.key === post.key ? { ...item, link: initialLinkDraft(post) } : item
			);
		const account = activeVariantAccount;
		if (account && joinedDescriptionKey(account)) {
			// A native caption replaces the delivered description, not authored source text.
			const field = joinedDescriptionKey(account)!;
			captionMentionsByAccount = {
				...captionMentionsByAccount,
				[id]: { field, body: value, mentions: mentions ?? { version: 1, spans: [] } }
			};
			updateAccountSetting(account, field, value);
			return;
		}
		if (account) {
			const key = nativeDescriptionKey(account);
			if (key) updateAccountSetting(account, key, value);
		}
		unsyncAccount(id);
		handleVariantChange(id, index, value, mentions);
	}
	function pollDestinationFor(post: PostItem, account: SocialAccount) {
		return {
			id: account.id,
			label: accountContextLabel(account),
			fields: visibleSettings(account),
			body: getVariantContent(account.id, post.key) ?? post.content,
			error: sharedPollError(post, account)
		};
	}
	function updatePreviewSettings(account: SocialAccount, index: number, changes: ComposerSettings) {
		activePostIndex = index;
		for (const [key, value] of Object.entries(changes)) updateAccountSetting(account, key, value);
	}
	function savePreviewLink(
		post: PostItem,
		account: SocialAccount,
		choice: LinkChoice,
		changes: ComposerSettings
	) {
		const index = posts.findIndex((item) => item.key === post.key);
		if (index < 0 || !selectedAccountIds.includes(account.id)) return;
		updatePreviewSettings(account, index, changes);
		const link = post.link ?? initialLinkDraft(post);
		posts = posts.map((item) =>
			item.key === post.key
				? {
						...item,
						link: { ...link, destinations: { ...link.destinations, [account.id]: choice } }
					}
				: item
		);
		validationIssues = [];
		scheduleAutoSave();
		capabilityResolver.scheduleCapabilityResolve();
	}
	function customizePollText(post: PostItem, account: SocialAccount, index: number) {
		activeVariantAccountId = account.id;
		activePostIndex = index;
		unsyncAccount(account.id);
		if (post.poll?.destinations[account.id]?.mode === 'text') {
			const body = pollProjection(post, account, false).body;
			handleVariantChange(account.id, index, body);
			updateSharedPoll(post, {
				...post.poll,
				destinations: { ...post.poll.destinations, [account.id]: { mode: 'omit' } }
			});
		}
	}

	function setPostContent(index: number, value: string, mentions?: MentionMetadata) {
		const before = posts[index];
		posts = posts.map((p, pi) =>
			pi === index
				? {
						...p,
						content: value,
						mentions: mentions ?? remapMentionMetadata(p.content, value, p.mentions),
						trackedLinks: remapTrackedLinks(
							p.content,
							value,
							p.trackedLinks,
							(id) => getVariantContent(id, p.key) === null
						),
						link: p.link ?? (firstComposerURL(value) ? initialLinkDraft(p) : undefined)
					}
				: p
		);
		if (before) linkTracking.textChanged(before.key, null, before.content, value);
		if (index === 0) linkUrl = firstComposerURL(value);
		ai.postBuilderError = '';
		scheduleAutoSave();
	}

	function setEditorContent(index: number, value: string, mentions?: MentionMetadata) {
		if (value.trim()) void startFirstComposition('text');
		if (activeVariantAccountId && activeVariantIsUnsynced) {
			handleVariantChange(activeVariantAccountId, index, value, mentions);
			return;
		}
		if (!activeVariantAccountId) sharedEdit = { ...sharedEdit, text: true };
		setPostContent(index, value, mentions);
	}

	function destinationSettingsForAccount(account: SocialAccount): ComposerSettings {
		const destinationSettings = { ...settingsForAccount(account) };
		// Chosen by provider alone: nativeDescriptionKey needs the built preview, and the preview
		// needs these settings, so using it here recurses until the stack overflows.
		const provider = getPlatformKey(account.platform);
		const descriptionKey =
			provider === 'youtube' || provider === 'peertube'
				? 'description'
				: provider === 'facebook'
					? 'video_description'
					: undefined;
		const description = descriptionKey
			? parseComposerSettingOptionalString(destinationSettings[descriptionKey])
			: undefined;
		if (
			descriptionKey &&
			description !== undefined &&
			posts[0] &&
			!captionMentionsByAccount[account.id]
		) {
			destinationSettings[descriptionKey] = postTextForDestination(
				accountEditorValue(posts[0], account, description, true),
				account.platform,
				account.instance_url
			).body;
		}
		return destinationSettings;
	}
	function accountEditorValue(
		post: PostItem,
		account: SocialAccount | undefined | null,
		body: string,
		native: boolean
	): PostTextValue {
		const caption = native && account ? captionMentionsByAccount[account.id] : undefined;
		if (caption && caption.body === body) return { body, mentions: caption.mentions.spans };
		const variant = account ? variants.get(account.id)?.[post.key] : undefined;
		const metadata = variant && !variant.contentInherited ? variant.mentions : post.mentions;
		if (
			native &&
			account &&
			posts.length > 1 &&
			capabilityResolver.resolvedCapabilities[account.id]?.segment_strategy === 'join'
		) {
			try {
				const joined = joinPostText(
					posts.map((source) => {
						const version = variants.get(account.id)?.[source.key];
						return {
							body: version && !version.contentInherited ? version.content : source.content,
							mentions: (version && !version.contentInherited ? version.mentions : source.mentions)
								?.spans
						};
					})
				);
				if (body === joined.body) return joined;
			} catch {
				/* The destination readiness owner reports invalid joined metadata. */
			}
		}
		return { body, mentions: metadata ? validTextMentions(body, metadata.spans) : undefined };
	}
	function editorValue(post: PostItem, native = false): PostTextValue {
		const body = native ? nativeEditableText(post) : getEditorContentForPost(post);
		return accountEditorValue(post, activeVariantAccount, body, native);
	}
	function editorChanged(post: PostItem, index: number, value: PostTextValue, native = false) {
		const metadata: MentionMetadata | undefined =
			value.mentions === undefined ? undefined : { version: 1, spans: value.mentions };
		if (native && activeVariantAccount) {
			if (nativeDescriptionKey(activeVariantAccount)) {
				handleNativeTextChange(post, index, value.body, metadata);
				return;
			}
			if (!activeVariantIsUnsynced) unsyncAccount(activeVariantAccount.id);
		}
		setEditorContent(index, value.body, metadata);
	}
	const mentionMinimumQueryLength = $derived(
		activeVariantAccount
			? accountMentionMinimumQueryLength(
					activeVariantAccount.platform,
					activeVariantAccount.account_kind
				)
			: 0
	);
	function mentionLookup(
		native = false
	): ((query: string, signal: AbortSignal) => Promise<MentionCandidate[]>) | undefined {
		const account = activeVariantAccount;
		const workspaceId = selectedWorkspaceId;
		if (!account) return (query, signal) => searchSavedMentions(workspaceId, query, signal);
		if (
			account.publishing_backend === 'zernio' ||
			!supportsAccountMentionLookup(account.platform, account.account_kind) ||
			(native && nativeDescriptionKey(account))
		)
			return undefined;

		const minimumQueryLength = accountMentionMinimumQueryLength(
			account.platform,
			account.account_kind
		);
		return (query, signal) =>
			lookupComposerMentions(workspaceId, account.id, query, signal, minimumQueryLength);
	}
	function createSavedMention(query: string, complete: (candidate: MentionCandidate) => void) {
		mentionDialog = {
			id: ++mentionDialogSequence,
			workspaceId: selectedWorkspaceId,
			name: query,
			complete,
			session: captureQueryMutationSession()
		};
	}
	function insertSavedMention(entry: SavedMention, origin: number) {
		const target = mentionDialog;
		if (target?.id !== origin) return;
		mentionDialog = null;
		if (
			target &&
			target.workspaceId === selectedWorkspaceId &&
			queryMutationSessionIsCurrent(target.session)
		)
			target.complete(savedMentionCandidate(entry));
	}
	function destinationPostText(post: PostItem, account: SocialAccount, tracked = true) {
		const variant = variants.get(account.id)?.[post.key];
		const body = getVariantContent(account.id, post.key) ?? post.content;
		const metadata = variant && !variant.contentInherited ? variant.mentions : post.mentions;
		const source = { body, mentions: metadata?.spans };
		return postTextForDestination(
			tracked ? projectTrackedLinks(source, post.trackedLinks, account.id) : source,
			account.platform,
			account.instance_url
		);
	}
	/** The account's source text as it is sent, with tracked URLs in place. */
	function outgoingBody(post: PostItem, account: SocialAccount): string {
		const body = getVariantContent(account.id, post.key) ?? post.content;
		return projectTrackedLinks({ body }, post.trackedLinks, account.id).body;
	}
	const linkTracking = new ComposerLinkTracking({
		get posts() {
			return posts;
		},
		set posts(value) {
			posts = value;
		},
		get selectedWorkspaceId() {
			return selectedWorkspaceId;
		},
		get selectedAccounts() {
			return selectedAccounts;
		},
		get actorId() {
			return get(auth).user?.id ?? '';
		},
		get editable() {
			return !composerDestroyed && !isSubmitting;
		},
		getVariantContent,
		usesSeparateCaption: (accountId) => {
			const account = selectedAccounts.find((item) => item.id === accountId);
			// YouTube and PeerTube save the description apart from the post text.
			return Boolean(
				account &&
				(nativeDescriptionKey(account) === 'description' || nativeHasCaptionOverride(account))
			);
		},
		onTracked: () => {
			validationIssues = [];
			scheduleAutoSave();
			capabilityResolver.scheduleCapabilityResolve();
		}
	});
	/** Whose text the open editor changes: one account's own version, or the shared text. */
	function linkScope(post: PostItem): string | null {
		return activeVariantAccountId && getVariantContent(activeVariantAccountId, post.key) !== null
			? activeVariantAccountId
			: null;
	}
	function trackedHighlights(post: PostItem, text: string) {
		if (!post.trackedLinks) return [];
		const ids = activeVariantAccountId
			? [activeVariantAccountId]
			: linkTracking.scopeAccounts(post.key, null).map((account) => account.id);
		const starts = new Set(
			ids.flatMap((id) => validTrackedLinks(text, post.trackedLinks, id).map((link) => link.start))
		);
		if (!starts.size) return [];
		const urls = composerURLs(text);
		return linkRanges(text).flatMap((range, index) =>
			starts.has(range.start)
				? [
						{
							start: urls[index].start,
							end: urls[index].end,
							class: 'underline decoration-dotted decoration-2 underline-offset-4'
						}
					]
				: []
		);
	}
	/** Counts what the longest destination sends, because a short URL changes the length. */
	function countedText(post: PostItem): string {
		const text = getEditorContentForPost(post);
		if (activeVariantAccount || !post.trackedLinks) return text;
		const outputs = linkTracking
			.scopeAccounts(post.key, null)
			.map((account) => outgoingBody(post, account));
		return outputs.reduce(
			(longest, output) => (output.length > longest.length ? output : longest),
			outputs[0] ?? text
		);
	}
	const writingHelp = createQuery(() => postBuilderStatusQueryOptions(postBuilderQueryAPI));
	const canRewrite = $derived(writingHelp.data?.rewrite === true);
	const rewrite = new ComposerRewrite({
		get workspaceId() {
			return selectedWorkspaceId;
		},
		get enabled() {
			return canRewrite && !isSubmitting && !deliveryPublicationID;
		},
		source: rewriteSource
	});
	/** The open editor of a post. On an account's tab that is the account's own text. */
	function rewriteSource(postKey: string): RewriteSource | undefined {
		const post = posts.find((item) => item.key === postKey);
		const editor = editors[postKey];
		if (!post || !editor?.editable()) return undefined;
		const value = editorValue(post, Boolean(activeVariantAccount));
		const sent = activeVariantAccount
			? projectTrackedLinks({ body: value.body }, post.trackedLinks, activeVariantAccount.id).body
			: countedText(post);
		return {
			editor,
			value,
			// A short link takes less room than the address it stands for.
			limits: editorPlatformLimits.map((limit) => ({
				...limit,
				limit:
					limit.limit +
					platformTextLength(limit.key, value.body) -
					platformTextLength(limit.key, sent)
			})),
			accountIds: editorTargetAccounts.map((account) => account.id),
			voiceProfileId: ai.aiVoiceProfileID
		};
	}
	/** Puts what was said at the caret, selected so saying it again replaces it. */
	function insertSpoken(post: PostItem, text: string): boolean {
		const editor = editors[post.key];
		if (!editor?.editable()) return false;
		const caret = editor.caretOffset();
		const range = editor.selectedRange() ?? { start: caret, end: caret };
		const { inserted, spoken } = placeSpoken(
			editorValue(post, Boolean(activeVariantAccount)).body,
			text,
			range
		);
		editor.replaceRange(range, { body: inserted });
		rewrite.hold(spoken);
		editor.selectRange(spoken);
		return true;
	}
	function editedPostKey(target: EventTarget | null): string | undefined {
		const text = target instanceof Element ? target.closest('[id^="post-textarea-"]') : null;
		return text ? posts[Number(text.id.slice('post-textarea-'.length))]?.key : undefined;
	}
	function handleRewriteKey(event: KeyboardEvent) {
		const target = event.target;
		if (!(target instanceof HTMLElement) || !composerContentElement?.contains(target)) return;
		const postKey = editedPostKey(target);
		const opens =
			event.key.toLowerCase() === 'j' &&
			(isApplePlatform() ? event.metaKey : event.ctrlKey) &&
			!event.shiftKey &&
			!event.altKey;
		const inBar = Boolean(target.closest('[data-testid="composer-rewrite"]'));
		if (!postKey && !inBar) return;
		if (opens && postKey ? !rewrite.open(postKey) : !rewrite.key(event, Boolean(postKey))) return;
		event.preventDefault();
		event.stopPropagation();
	}
	// Another tab, a sent post or another Workspace takes the text away from under a rewrite.
	$effect(() => {
		void [activeVariantAccountId, selectedWorkspaceId, isSubmitting];
		untrack(rewrite.close);
	});
	/** Shortens the text an account sends, on the tab that shows it. */
	async function shortenForIssue(issue: ComposerIssue) {
		const account =
			selectedAccounts.find((candidate) => candidate.id === issue.accountId) ??
			selectedAccounts.find(
				(candidate) => getPlatformKey(candidate.platform) === getPlatformKey(issue.provider ?? '')
			);
		if (!account) return;
		const own = variants.has(account.id) || nativeHasCaptionOverride(account);
		activateVariantTab(own ? account.id : null);
		await tick();
		const [limit] = uniquePlatformLimits(
			[account],
			capabilityResolver.resolvedCapabilities,
			settingsByAccount
		);
		const named = composerIssuePostIndex(issue);
		const longest = posts.findIndex(
			(post) => limit && platformTextLength(limit.key, getEditorContentForPost(post)) > limit.limit
		);
		const post = posts[named >= 0 ? named : Math.max(longest, 0)];
		// The account's preview loads the first time its tab opens.
		for (let wait = 0; wait < 60 && !editors[post.key]?.editable(); wait += 1)
			await new Promise(requestAnimationFrame);
		if (activeVariantAccountId === (own ? account.id : null)) rewrite.fit(post.key);
	}

	function setActivePost(index: number) {
		activePostIndex = index;
	}

	async function startFirstComposition(signal: 'text' | 'media' | 'content_mode') {
		const workspaceID = selectedWorkspaceId;
		if (
			!workspaceID ||
			compositionClaimedWorkspaceIDs.has(workspaceID) ||
			compositionClaimPendingWorkspaceIDs.has(workspaceID)
		) {
			return;
		}
		compositionClaimPendingWorkspaceIDs.add(workspaceID);
		const originKey = compositionClaimOrigins.get(workspaceID) ?? crypto.randomUUID();
		compositionClaimOrigins.set(workspaceID, originKey);
		try {
			const { data, error: claimError } = await client.POST('/workspaces/{id}/setup/composition', {
				params: { path: { id: workspaceID } },
				body: { signal, origin_key: originKey }
			});
			if (claimError || !data) return;
			compositionClaimedWorkspaceIDs.add(workspaceID);
			compositionClaimOrigins.delete(workspaceID);
			if (selectedWorkspaceId === workspaceID) ui.refreshWorkspaceSetup();
		} finally {
			compositionClaimPendingWorkspaceIDs.delete(workspaceID);
		}
	}

	function resetAfterSuccessfulPublication() {
		// The published post takes the previewed queue slot.
		if (selectedWorkspaceId) {
			void queryClient.invalidateQueries({
				queryKey: schedulingQueryKeys.nextPostingSlot(selectedWorkspaceId),
				exact: true
			});
		}
		composerMedia.pasteMediaUploadQueue.reset();
		linkTracking.reset();
		composerSession?.reset();
		posts = [makeEmptyPost()];
		writingPrompt = null;
		activePostIndex = 0;
		publicationId = '';
		lastSavedSnapshot = '';
		lastSavedScheduleAt = '';
		variants = new Map();
		activeVariantAccountId = null;
		linkUrl = '';
		settingsByAccount = {};
		captionMentionsByAccount = {};
		segmentSettingsByPost = {};
		mediaSettingsByAccount = {};
		capabilityResolver.resolvedCapabilities = {};
		validationIssues = [];
		ai.generationUndo = null;
		ai.latestGenerationUndo = null;
		ai.aiAppliedResult = null;
		ai.aiAppliedStrategies = [];
		ai.aiAttachmentRequirements = {};
		ai.postBuilderError = '';
		selectedDate = undefined;
		selectedTime = null;
		randomDelayOverride = 'default';
	}
</script>

{#if mentionDialog}
	{#key mentionDialog.workspaceId}
		<!-- Heavy, rarely opened dialogs load on first use so the composer route stays small. -->
		{#await import('./compose/saved-mention-dialog.svelte') then { default: SavedMentionDialog }}
			<SavedMentionDialog
				dialogId={mentionDialog.id}
				workspaceId={mentionDialog.workspaceId}
				{accounts}
				initialName={mentionDialog.name}
				onclose={() => {
					mentionDialog = null;
				}}
				oninsert={insertSavedMention}
			/>
		{/await}
	{/key}
{/if}

{#if linkTracking.dialog}
	{#await import('./compose/tracked-links-dialog.svelte') then { default: TrackedLinksDialog }}
		<TrackedLinksDialog
			tracking={linkTracking}
			accountLabel={accountContextLabel}
			disabled={isSubmitting}
		/>
	{/await}
{/if}

{#snippet sharedPollControl(post: PostItem, i: number, presentation: 'summary' | 'dialog')}
	{#if sharedPollEditorPart.component}
		<sharedPollEditorPart.component
			{presentation}
			creationAccountID={pollCreationAccountID}
			value={post.poll}
			body={post.content}
			destinations={selectedAccounts.map((account) => ({
				id: account.id,
				label: accountContextLabel(account),
				fields: visibleSettings(account),
				body: getVariantContent(account.id, post.key) ?? post.content,
				error: sharedPollError(post, account)
			}))}
			onChange={(poll) => updateSharedPoll(post, poll)}
			activeDestinationId={activeVariantAccountId}
			open={pollEditorPostKey === post.key}
			onOpenChange={(open) => (pollEditorPostKey = open ? post.key : null)}
			onOpenDestination={(id) => {
				activeVariantAccountId = id;
				activePostIndex = i;
			}}
			onLegacySettings={(id) => {
				activePostIndex = i;
				const account = selectedAccounts.find((item) => item.id === id);
				if (account) capabilityResolver.openDestinationSettings(account);
			}}
			onCustomizeText={(id) => {
				activeVariantAccountId = id;
				activePostIndex = i;
				unsyncAccount(id);
				const account = selectedAccounts.find((item) => item.id === id);
				if (account && post.poll?.destinations[id]?.mode === 'text') {
					const text = pollProjection(post, account, false).body;
					handleVariantChange(id, i, text);
					updateSharedPoll(post, {
						...post.poll,
						destinations: { ...post.poll.destinations, [id]: { mode: 'omit' } }
					});
				}
			}}
		/>
	{/if}
{/snippet}

{#snippet nativePostMedia(
	media: PreviewMedia,
	display: Snippet,
	segment: PreviewSegment | undefined
)}
	{@const sourceIndexes = posts.flatMap((post, index) =>
		(capabilityResolver.resolvedCapabilities[activeVariantAccountId!]?.segment_strategy ===
			'join' ||
			post.key === (segment?.id ?? posts[0]?.key)) &&
		getEditorMediaIdsForPost(post).includes(media.id)
			? [index]
			: []
	)}
	{#if sourceIndexes.length}
		<div class="relative h-full w-full" tabindex="-1" data-composer-media-id={media.id}>
			{@render display()}
			<ComposerMediaActions
				overlay
				onEdit={sourceIndexes.length === 1 && editorHandoff.canEditImage(media.id)
					? () => editorHandoff.editImage(sourceIndexes[0], media.id)
					: undefined}
				editBusy={editorHandoff.editingMediaId === media.id}
				mediaId={media.id}
				altTexts={editorMediaAltTexts}
				altTextMaxLength={activeAltTextMaxLength}
				captioningIds={composerMedia.captioningMediaIds}
				captionFailures={composerMedia.captionFailures}
				editing={composerMedia.editingAltMediaId === media.id}
				onRetryCaption={composerMedia.retryMediaAltText}
				onRemove={() => {
					for (const index of sourceIndexes) {
						const ids = getEditorMediaIdsForPost(posts[index]);
						composerMedia.removeMedia(index, ids.indexOf(media.id));
					}
				}}
				onAltText={composerMedia.setMediaAltText}
				onToggleAlt={() =>
					(composerMedia.editingAltMediaId =
						composerMedia.editingAltMediaId === media.id ? null : media.id)}
				onDoneAlt={() => (composerMedia.editingAltMediaId = null)}
			/>
		</div>
	{:else}
		{@render display()}
	{/if}
{/snippet}

{#snippet nativePostText(segment: PreviewSegment)}
	{@const sourcePosts = previewSourcePosts(segment)}
	{#each sourcePosts as post (post.key)}
		{@const index = posts.findIndex((item) => item.key === post.key)}
		<div
			class="min-w-0"
			{@attach (node) => focusMountedText(node, post.key)}
			role="region"
			aria-label={m.compose_drop_zone({ number: index + 1 })}
			onfocusin={() => setActivePost(index)}
			ondragover={(event) => composerMedia.handleDragOver(event, index)}
			ondrop={(event) => composerMedia.handleDrop(event, index)}
		>
			{#key `${post.key}:${activeVariantAccountId ?? 'shared'}`}
				<PostEditor
					bind:this={() => editors[post.key], (editor) => registerEditor(post.key, editor)}
					id="post-textarea-{index}"
					label={editorTextIsYouTubeDescription ? m.common_description() : m.common_post_text()}
					value={editorValue(post, true)}
					onchange={(value) => editorChanged(post, index, value, true)}
					lookup={mentionLookup(true)}
					highlight={(text) => [
						...(activeVariantAccount
							? previewTextHighlighter(activeVariantAccount.platform)(text)
							: []),
						...trackedHighlights(post, text),
						...(sourcePosts.length === 1 ? overflowHighlights(text, segment.text) : [])
					]}
					minimumQueryLength={mentionMinimumQueryLength}
					oncreate={activeVariantAccountId ? undefined : createSavedMention}
					mentionScope={activeVariantAccount
						? {
								provider: activeVariantAccount.platform,
								authority: activeVariantAccount.instance_url
							}
						: undefined}
					onpaste={(event) => composerMedia.handlePaste(event, index)}
					onpasted={({ start, end }) =>
						void linkTracking.pasted(post.key, linkScope(post), start, end)}
					onfocus={() => setActivePost(index)}
					onselect={(range) => rewrite.selected(post.key, range)}
					onmarkslost={rewrite.close}
					placeholder={m.compose_ai_idea_placeholder()}
					disabled={isSubmitting}
					class="native-post-input w-full rounded-sm border-0 bg-transparent p-0 shadow-none outline-none"
					style="min-height:44px; font:inherit; color:inherit; line-height:inherit;"
				/>
			{/key}
			{#if !previewPollEditingKeys.has(post.key)}
				{@const body = projectTrackedLinks(
					{ body: nativeEditableText(post) },
					post.trackedLinks,
					activeVariantAccountId ?? ''
				).body.trim()}
				{@const output = (
					sourcePosts.length === 1 ? segment.text : pollProjection(post, activeVariantAccount!).body
				).trim()}
				{#if output.startsWith(body) && output.trim() !== body}<p
						class="mt-2 whitespace-pre-wrap"
						dir="auto"
					>
						{output.slice(body.length).trim()}
					</p>{/if}
			{/if}
		</div>
	{/each}
{/snippet}

{#snippet nativePostTitle(title: string, segment: PreviewSegment)}
	{@const fields = activeVariantAccount ? visibleSettings(activeVariantAccount) : []}
	{@const definition = fields.find(
		(field) =>
			['title', 'video_title', 'pin_title', 'event_title'].includes(field.key) &&
			!field.unavailable_reason
	)}
	{#if definition && activeVariantAccount}
		<Input
			aria-label={settingLabel(definition)}
			value={String(settingsForAccount(activeVariantAccount)[definition.key] ?? '')}
			placeholder={title}
			maxlength={definition.constraints?.max_length}
			disabled={isSubmitting}
			oninput={(event) =>
				updateAccountSetting(activeVariantAccount!, definition.key, event.currentTarget.value)}
			class="w-full border-transparent bg-transparent px-0 shadow-none"
			style="font:inherit; color:inherit;"
		/>
	{:else}{title}{/if}
{/snippet}

{#snippet nativeLinkCard(card: PreviewCard, segment: PreviewSegment, display: Snippet)}
	{@const post = posts.find((item) => item.key === segment.id) ?? posts[0]}
	{#if post && activeVariantAccount}
		<PreviewLinkEditor
			disabled={isSubmitting}
			{card}
			{display}
			provider={getPlatformKey(activeVariantAccount.platform)}
			fields={visibleSettings(activeVariantAccount, post)}
			values={{
				...settingsForAccount(activeVariantAccount),
				...segmentSettingsByPost[post.key]?.[activeVariantAccount.id]
			}}
			choice={linkChoice(post.link, activeVariantAccount.id)}
			postURL={accountTextURL(getVariantContent(activeVariantAccount.id, post.key) ?? post.content)}
			onSave={(choice, changes) => savePreviewLink(post, activeVariantAccount!, choice, changes)}
		/>
	{/if}
{/snippet}

{#snippet nativePoll(preview: PreviewPoll, segment: PreviewSegment, display: Snippet)}
	{@const post = posts.find((item) => item.key === segment.id) ?? posts[0]}
	{@const index = posts.findIndex((item) => item.key === post?.key)}
	{#if post && activeVariantAccount}
		<PreviewPollEditor
			value={post.poll}
			{preview}
			{display}
			destination={pollDestinationFor(post, activeVariantAccount)}
			settings={pollProjection(post, activeVariantAccount).settings}
			disabled={isSubmitting}
			onChange={(poll) => updateSharedPoll(post, poll)}
			onLegacyChange={(changes) => updatePreviewSettings(activeVariantAccount!, index, changes)}
			onCustomizeText={() => customizePollText(post, activeVariantAccount!, index)}
			onEditingChange={(editing) => {
				if (editing) previewPollEditingKeys.add(post.key);
				else previewPollEditingKeys.delete(post.key);
			}}
		/>
	{/if}
{/snippet}

{#snippet microphone(post: PostItem)}
	<VoiceNote
		name="composer"
		saved={draftIsSaved}
		disabled={isSubmitting}
		insert={(text) => insertSpoken(post, text)}
	/>
{/snippet}

<!-- Controls shared by the phone and desktop composer toolbars. -->
{#snippet socialSetControl()}
	{#if selectedWorkspaceId && accounts.length === 0 && !accountControlLoading && !accountLoadError && canConnectAccounts}
		<!-- First run: the destination slot connects an account in place and keeps the draft. -->
		<Button
			type="button"
			variant="default"
			size="sm"
			class="shrink-0 gap-1.5 [@media(pointer:coarse)]:h-11"
			onclick={() => void openConnectDialog()}
			data-testid="composer-connect-account"
		>
			<ThemeIcon role="add" class="size-3.5" />
			{m.common_connect_an_account()}
		</Button>
	{:else if selectedWorkspaceId && accounts.length > 0}
		<SocialSetControl
			bind:this={destinationControl}
			workspaceId={selectedWorkspaceId}
			{accounts}
			{capabilities}
			{selectedAccountIds}
			customAccountIds={[...variants.keys()]}
			{accountIssues}
			{accountConstraints}
			bind:selectedSetId={selectedSocialSetId}
			disabled={isSaving || isSubmitting}
			autoApplyDefault={!initialPublication && !publicationId}
			onApply={applySocialSet}
			onToggle={(account) => toggleAccount(account.id)}
			onSelectAll={selectAllAccounts}
			onClearAll={clearAllAccounts}
		/>
	{:else if accountControlLoading}
		<div role="status" data-testid="composer-account-loading">
			<span class="sr-only">{m.compose_accounts_loading()}</span>
			<Skeleton class="h-9 w-44 max-w-full [@media(pointer:coarse)]:h-11" />
		</div>
	{/if}
{/snippet}

{#snippet saveIndicator()}
	{#if autoSavesDraft}
		<SaveIndicator
			saving={isSaving}
			saved={savedIndicatorVisible || draftIsSaved}
			failed={draftNotSaved}
			failedLabel={m.compose_not_saved_retry()}
			onRetry={retrySaveNow}
			iconOnly={phoneLayout.current && !isSaving && !savedIndicatorVisible}
			savingLabel={m.common_saving()}
			savedLabel={m.image_editor_saved()}
			testId="composer-save-indicator"
		/>
	{/if}
{/snippet}

{#snippet validationMenu()}
	{#if accounts.length > 0}
		<ComposerValidationMenu
			issues={visibleGlobalIssues}
			check={draftCheck}
			onCheck={hasContent && selectedAccounts.length ? checkDraft : undefined}
			onSelect={focusComposerIssue}
			onShorten={canRewrite ? (issue) => void shortenForIssue(issue) : undefined}
		/>
	{/if}
{/snippet}

{#snippet deliveryActions(className?: string)}
	{@const hasSchedule = selectedDate && selectedTime}
	{@const scheduleLabel = autoSavesDraft || hasSchedule ? formatScheduledDisplay() : ''}
	{@const queueLabel = queueSlotLabel
		? m.compose_queue_at_slot({ schedule: queueSlotLabel })
		: m.compose_queue_next_slot()}
	{@const busy = isSubmitting || isSaving}
	{#key autoSavesDraft}
		<ComposerPublishActions
			class={className}
			{scheduleLabel}
			{busy}
			deleting={isDeleting}
			canOpenSchedule={selectedWorkspaceSettingsReady}
			canPublish={immediate.enabled}
			{publishDisabledReason}
			onSchedule={openScheduleDialog}
			onMenuOpen={() => void loadScheduleDialog()}
			onPublish={() => publish(true)}
			onDelete={!autoSavesDraft || publicationId ? requestDraftDelete : undefined}
			primary={autoSavesDraft
				? {
						kind: 'schedule',
						label: hasSchedule
							? m.compose_schedule_selected_time({ schedule: scheduleLabel })
							: queueLabel,
						plannedLabel:
							hasSchedule && schedulePlan.mode === 'plan'
								? m.compose_planned_time({ schedule: scheduleLabel })
								: undefined,
						busy: suggestingSlot || isSubmitting,
						enabled: canQuickSchedule,
						disabledReason: scheduleDisabledReason,
						blockedReasons: scheduled.reasons,
						onBlocked: resolveDeliveryBlocker,
						onQuickSchedule: quickSchedule
					}
				: {
						kind: 'edit',
						saving: isSaving,
						enabled: canSaveEditedPost,
						onSave: () => saveEditedPost(),
						onMoveToDrafts: lastSavedScheduleAt ? moveToDrafts : undefined
					}}
		/>
	{/key}
{/snippet}

{#if ConnectDialog}
	<ConnectDialog
		bind:open={connectDialogOpen}
		onConnected={(ids) => void handleAccountsConnected(ids)}
	/>
{/if}

<svelte:window
	ononline={scheduleAutoSave}
	onkeydowncapture={(event) => {
		handleRewriteKey(event);
		if (event.defaultPrevented) return;
		handleThreadUndoShortcut(event);
		handleComposerShortcut(event);
	}}
	onpointerdowncapture={(event) => {
		const inBar =
			event.target instanceof Element && event.target.closest('[data-testid="composer-rewrite"]');
		if (!inBar) rewrite.pressed(editedPostKey(event.target));
	}}
	onpointerup={rewrite.released}
	onpointercancel={rewrite.released}
	onpaste={pasteAnywhere}
/>

<div
	class="flex min-h-0 flex-1 flex-col overflow-hidden max-md:overflow-clip"
	data-testid="text-thread-composer-content"
	role="group"
	bind:this={composerContentElement}
	ondragover={(event) => composerMedia.handleDragOver(event)}
	ondragleave={composerMedia.handleDragLeave}
	ondrop={(event) => composerMedia.handleDrop(event)}
>
	{#if selectedWorkspaceId}
		<WorkspaceSetupGuide
			workspaceID={selectedWorkspaceId}
			context="composer"
			wrapperClass={hideSetupGuideOnDesktop
				? 'border-b px-3 py-3 sm:px-4 md:hidden'
				: 'border-b px-3 py-3 sm:px-4'}
		/>
	{/if}
	<div
		class={[
			'flex items-center gap-1 border-b md:flex-wrap md:justify-between md:gap-2 md:px-4 md:py-3 max-md:px-3 max-md:py-1.5',
			deliveryPublicationID && 'hidden'
		]}
		data-testid={!phoneLayout.current ? 'desktop-composer-controls' : 'mobile-composer-controls'}
		data-start-frame="line"
		data-keyboard-collapse={!phoneLayout.current ? undefined : ''}
	>
		<div class="flex min-w-0 items-center gap-1 md:flex-wrap md:gap-2 max-md:flex-1">
			<div class="min-w-0 max-md:flex-1">
				{@render socialSetControl()}
			</div>
			{@render saveIndicator()}
		</div>

		<div class="flex items-center gap-1 md:flex-wrap md:gap-2">
			<!-- On a phone, issues and the preview make room for the message that the draft is not saved. -->
			{#if !(phoneLayout.current && draftNotSaved)}{@render validationMenu()}{/if}
			{#if phoneLayout.current && sidePreviewAccount && !draftNotSaved}
				<Button
					type="button"
					variant="ghost"
					size="icon"
					class="shrink-0 text-muted-foreground"
					onclick={() => showPreview()}
					aria-label={m.compose_show_preview()}
					data-testid="composer-phone-preview"
				>
					<ThemeIcon role="eye" class="size-4" />
				</Button>
			{/if}
			<Button
				type="button"
				variant="ghost"
				size="icon"
				class="shrink-0 text-muted-foreground [@media(pointer:coarse)]:size-11"
				onclick={() => (composerSettingsOpen = true)}
				aria-label={m.compose_post_settings()}
			>
				<ThemeIcon role="settings" class="size-4" />
			</Button>
			{#if !phoneLayout.current}
				<Button
					variant="ghost"
					size="icon"
					class={['text-muted-foreground', !wideLayout.current && !sidePreviewAccount && 'hidden']}
					onclick={() => showPreview()}
					aria-label={wideLayout.current && sidePreviewVisible
						? m.compose_hide_preview()
						: m.compose_show_preview()}
					aria-pressed={wideLayout.current ? sidePreviewVisible : undefined}
					data-testid="composer-side-preview-toggle"
				>
					<ThemeIcon role="eye" class="size-4" />
				</Button>
				{@render deliveryActions()}
			{/if}
		</div>
		{#if !phoneLayout.current}
			<DestinationNoticeList
				notices={publishNotices}
				accountLabels={deliveryAccountLabels}
				class="basis-full text-end"
			/>
		{/if}
	</div>

	{#if ScheduleDialog && scheduleDialogSession > 0}
		{#key scheduleDialogSession}
			<ScheduleDialog
				workspaceId={selectedWorkspaceId}
				{publicationId}
				bind:open={showScheduleDialog}
				bind:selectedDate
				bind:selectedTime
				pickerTimes={(day) => pickerTimes(day, workspaceCtx.settings, scheduleTimezoneLabel)}
				timezone={scheduleTimezoneLabel}
				weekStartsOn={workspaceCtx.weekStartsOn}
				submitting={isSubmitting}
				scheduled={!autoSavesDraft}
				mode={schedulePlan.mode}
				note={schedulePlan.note}
				onConnect={hasNoAccounts && canConnectAccounts ? connectFromSchedule : undefined}
				onFix={schedulePlan.mode === 'plan' && scheduled.reasons.length
					? focusFirstBlocker
					: undefined}
				bind:randomDelayOverride
				randomDelayOptions={randomDelaySelectOptions}
				defaultRandomDelayMinutes={workspaceCtx.settings.random_delay_minutes}
				submitLabel={!autoSavesDraft ? m.compose_reschedule() : undefined}
				onSchedule={scheduleFromDialog}
				onFailed={scheduleAutoSave}
				onPlan={savePlannedDate}
				onClear={async (was) => {
					if (!autoSavesDraft) return;
					if (hasContent && !(await saveDraft())) return;
					showToast(m.compose_date_cleared(), 'neutral', {
						actionLabel: m.common_undo(),
						onAction: async () => {
							if (selectedDate) return;
							selectedDate = was.date;
							selectedTime = was.time;
							error = await savePlannedDate();
						}
					});
				}}
			/>
		{/key}
	{/if}

	{#if workspaceLoadError}
		<AppToast
			message={workspaceLoadError}
			tone="error"
			onDismiss={() => (workspaceLoadError = '')}
			actionLabel={m.common_retry()}
			onAction={() => void initializeComposer()}
		/>
	{:else if workspaceSettingsError}
		<AppToast
			message={workspaceSettingsError}
			tone="error"
			onDismiss={() => (workspaceSettingsError = '')}
			actionLabel={m.common_retry()}
			onAction={() => void retryComposerWorkspaceSettings()}
		/>
	{:else if accountLoadError}
		<AppToast
			message={accountLoadError}
			tone="error"
			onDismiss={() => (accountLoadError = '')}
			actionLabel={m.common_retry()}
			onAction={() => void loadAccounts(selectedWorkspaceId, accountRetryIds, true)}
		/>
	{:else if capabilityResolver.capabilityResolveError && !(draftNotSaved && capabilityResolver.resolveFailure === 'retrying')}
		<AppToast
			message={capabilityResolver.capabilityResolveError}
			tone="error"
			onDismiss={() => (capabilityResolver.capabilityResolveError = '')}
			actionLabel={m.common_retry()}
			onAction={() => void capabilityResolver.resolveCapabilities()}
		/>
	{/if}
	{#if workspaceChangeNotice}
		<AppToast
			message={workspaceChangeNotice}
			onDismiss={() => {
				workspaceChangeNotice = '';
				ui.clearPendingComposerWorkspaceNotice();
			}}
		/>
	{/if}
	{#if scheduleNotice}
		<AppToast message={scheduleNotice} onDismiss={() => (scheduleNotice = '')} />
	{/if}
	{#if error}
		<AppToast message={error} tone="error" onDismiss={() => (error = '')} />
	{/if}
	{#if success}
		<AppToast message={success} tone="success" onDismiss={() => (success = '')} />
	{/if}
	<p class="sr-only" role="status" aria-live="polite">{composerMedia.pasteMediaAnnouncement}</p>

	<div class="flex min-h-0 flex-1 overflow-hidden">
		<!-- Compose Column -->
		<div class="flex min-h-0 flex-1 flex-col overflow-y-auto" bind:this={writingArea}>
			{#snippet afterDelivery()}
				<Button class="pointer-coarse:h-11" onclick={resetAfterDeliveryFeedback}
					>{m.common_new_post()}</Button
				>
				{#if !isEditMode}
					<Button variant="outline" class="pointer-coarse:h-11" onclick={writeForNextSlot}
						>{m.departure_next_slot()}</Button
					>
				{/if}
			{/snippet}
			{#if deliveryPublicationID}
				<div class="w-full px-3 py-6 md:px-6 md:py-10">
					{#if deliveryScheduledAt}
						{#if landingPart.component}
							<landingPart.component
								publicationID={deliveryPublicationID}
								workspaceId={selectedWorkspaceId}
								scheduledAt={deliveryScheduledAt}
								timeZone={scheduleTimezoneLabel}
								weekStartsOn={workspaceCtx.weekStartsOn}
								platforms={selectedAccounts.map((account) => account.platform)}
								words={posts.find((post) => post.content.trim())?.content.trim() ?? ''}
								onanother={writeForNextSlot}
							/>
						{/if}
					{:else if departurePart.component}
						<departurePart.component
							publicationID={deliveryPublicationID}
							workspaceId={selectedWorkspaceId}
							{accounts}
							timeZone={scheduleTimezoneLabel}
							canEdit
							first={Boolean(activationPublicationID)}
							next={afterDelivery}
						/>
					{/if}
					{#if (deliveryScheduledAt ? landingPart : departurePart).failed}
						<div class="mx-auto flex max-w-[58rem] flex-wrap items-center gap-2">
							<p class="me-auto font-medium" role="status">
								{deliveryScheduledAt ? m.calendar_status_scheduled() : m.departure_posting()}
							</p>
							{@render afterDelivery()}
						</div>
					{/if}
					<div class="mx-auto mt-6 max-w-[58rem] space-y-3 empty:hidden">
						<DestinationNoticeList
							notices={publishedNotices}
							accountLabels={deliveryAccountLabels}
						/>
					</div>
				</div>
			{/if}
			<!-- The post is on its way; the view above shows it. -->
			<div
				class={[
					'mx-auto w-full max-w-2xl px-3 py-4 md:px-6 md:py-6',
					deliveryPublicationID && 'hidden'
				]}
			>
				{#if correctsPublicationID && selectedWorkspaceId}
					<CorrectionNotice
						workspaceId={selectedWorkspaceId}
						publicationId={correctsPublicationID}
						accountIds={selectedAccountIds}
					/>
				{/if}
				{#if copiedFrom}<CopiedFrom from={copiedFrom} class="mb-3" />{/if}
				{#if requestedChanges}
					<InlineNotice tone="warning" class="mb-3">
						<p class="font-medium">{m.review_changes_requested()}</p>
						<p class="break-words whitespace-pre-wrap">{requestedChanges.feedback}</p>
						{#if requestedChanges.decided_at}<time
								class="text-xs opacity-80"
								datetime={requestedChanges.decided_at}
								>{formatDateTime(requestedChanges.decided_at)}</time
							>{/if}
						{#snippet actions()}
							<Button variant="ghost" size="sm" onclick={openClientReview}>{m.review_send()}</Button
							>
						{/snippet}
					</InlineNotice>
				{/if}
				{#each Object.entries(ai.aiAttachmentRequirements).filter(([accountID]) => selectedAccountIds.includes(accountID) && (!activeVariantAccountId || activeVariantAccountId === accountID)) as [accountID, requirement] (accountID)}
					{@const account = selectedAccounts.find((item) => item.id === accountID)}
					{@const attached = posts.some((post) =>
						(getVariantMediaIds(accountID, post.key) ?? post.mediaIds).some((id) =>
							composerMedia.mediaMimeTypes.get(id)?.startsWith(`${requirement.kind}/`)
						)
					)}
					{#if !attached}
						<section class="mb-3 rounded-lg border border-dashed p-3 text-sm">
							<p class="font-medium">
								{account ? accountLabel(account) : ''}: {requirement.kind === 'video'
									? m.ideate_video_needed()
									: m.ideate_image_needed()}
							</p>
							<p class="mt-1 text-muted-foreground">{requirement.brief}</p>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								class="mt-2"
								onclick={() => {
									ai.requirementReviewId = accountID;
									ai.requirementReviewText = posts[0]
										? (getVariantContent(accountID, posts[0].key) ?? posts[0].content)
										: '';
								}}>{m.ideate_remove_requirement()}</Button
							>
						</section>
					{/if}
				{/each}
				<!-- The row is there while accounts load, so the words below it never move. -->
				{#if selectedAccounts.length > 0 || accountControlLoading}
					<section class="mb-3" aria-label={m.common_destinations()}>
						<div class="flex items-center border-b" data-start-frame="line">
							<ComposerDestinationTabs
								accounts={selectedAccounts}
								activeAccountId={activeVariantAccountId}
								onActivate={activateVariantTab}
								{accountLabel}
								issuesFor={accountAttention}
								isCustomFor={(account) =>
									nativeHasCustomText(account) || variantHasMediaOverride(account.id)}
							/>
						</div>
						{#if activeVariantAccount}
							{@const postingAs =
								capabilityResolver.resolvedCapabilities[activeVariantAccount.id]?.posting_as}
							<div
								class={[
									'flex items-center pt-1',
									postingAs ? 'justify-between gap-2' : 'justify-end'
								]}
							>
								{#if postingAs}
									<p class="min-w-0 truncate text-xs text-muted-foreground">
										{m.compose_posting_to({ name: postingAs })}
									</p>
								{/if}
								<ComposerVariantToolbar
									hasContentOverride={nativeHasCustomText(activeVariantAccount)}
									resetTextLabel={nativeHasCustomText(activeVariantAccount) &&
									(!joinedDescriptionKey(activeVariantAccount) ||
										nativeHasCaptionOverride(activeVariantAccount))
										? joinedDescriptionKey(activeVariantAccount)
											? m.common_reset()
											: m.compose_reset_field()
										: undefined}
									hasMediaOverride={variantHasMediaOverride(activeVariantAccount.id)}
									isUnsynced={activeVariantIsUnsynced}
									uploadsPending={hasPendingPasteMediaUploads}
									restorableImages={composerMedia.restorableImages}
									restorablePending={!!composerMedia.fittingImageId}
									multiAccount={selectedAccounts.length > 1}
									onPreview={() => showPreview(activeVariantAccount!)}
									onUseOriginalImage={composerMedia.restoreOriginalImage}
									onSettings={hasDestinationSettings(activeVariantAccount)
										? () => capabilityResolver.openDestinationSettings(activeVariantAccount!)
										: undefined}
									onResetField={(field) => resetNativeField(activeVariantAccount!, field)}
									onToggleSync={() => {
										const account = activeVariantAccount!;
										if (nativeHasCustomText(account) || variantHasMediaOverride(account.id))
											restoreSharedContent(account);
										else detachSharedContent(account.id);
									}}
									onResync={() => restoreSharedContent(activeVariantAccount!)}
									onDestinationAction={destinationActions.openDestinationAction}
								/>
							</div>
						{/if}
					</section>
				{/if}

				{#if ai.visibleAIStrategies.length > 0}
					<AIStrategySummary strategies={ai.visibleAIStrategies} />
				{/if}

				{#each visibleTextCardAccounts as account (account.id)}
					<TextCardPreview
						request={cardRequestForAccount(account)}
						savedPreview={savedCardPreviews[account.id]}
						identity={textCardIdentityForAccount(account)}
						defaults={textCardDefaultsForAccount(account)}
						showImages={false}
						onResult={(result) => textCardResults.set(account.id, result)}
					/>
				{/each}

				{#if composerMedia.fittingImageId || composerMedia.imagePreparationNotice}<p
						class="py-2 text-sm text-muted-foreground"
						role="status"
					>
						{composerMedia.fittingImageId
							? m.common_preparing_image()
							: composerMedia.imagePreparationNotice}
					</p>{/if}
				{#if activeVariantAccount}
					{@const accountPreview = previewForAccount(activeVariantAccount)}
					{@const post = activePost}
					{#key activeVariantAccount.id}
						<div data-testid="composer-account-editor">
							<ComposerPreview
								model={accountPreview}
								editor={{
									text: nativePostText,
									media: composerMedia.previewMediaOpen ? undefined : nativePostMedia,
									title: nativePostTitle,
									card:
										activeVariantAccount.publishing_backend === 'zernio'
											? undefined
											: nativeLinkCard,
									poll: nativePoll
								}}
							/>
							{#if post}
								{@const pendingMediaUploads = composerMedia.visiblePasteMediaUploads(post)}
								{@const mediaBlockedReason = isSubmitting
									? m.tip_wait_for_save()
									: pendingMediaUploads.length > 0
										? m.tip_wait_for_uploads()
										: getEditorMediaIdsForPost(post).length >= composerMediaLimit
											? m.tip_media_limit_reached({ count: composerMediaLimit })
											: ''}
								<div class="flex flex-wrap items-center gap-2 py-2">
									<Tip label={mediaBlockedReason}>
										{#snippet trigger(tipProps)}
											<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
											<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
											<span
												{...tipProps}
												tabindex={mediaBlockedReason ? 0 : undefined}
												class="inline-flex"
											>
												<Button
													variant="ghost"
													size="icon"
													id="composer-variant-add-media"
													aria-label={m.media_picker_add_media()}
													disabled={!!mediaBlockedReason}
													onclick={() => openMediaPicker(activePostIndex)}
													><ThemeIcon role="image" class="size-4" /></Button
												>
											</span>
										{/snippet}
									</Tip>
									{#if posts.some((source) => getEditorMediaIdsForPost(source).length)}
										<Button
											variant="ghost"
											size="sm"
											aria-expanded={composerMedia.previewMediaOpen}
											onclick={() =>
												(composerMedia.previewMediaOpen = !composerMedia.previewMediaOpen)}
											>{m.compose_edit_media()}</Button
										>
									{/if}
									{#if !post.poll && !accountPreview.poll && supportsNativePoll(visibleSettings(activeVariantAccount))}
										<Button
											variant="ghost"
											size="icon"
											aria-label={m.compose_add_poll()}
											disabled={pollsUnknown}
											aria-busy={pollsUnknown}
											onclick={() => {
												pollCreationAccountID = activeVariantAccount!.id;
												pollEditorPostKey = post.key;
											}}><ThemeIcon role="poll" class="size-4" /></Button
										>
									{/if}
									{@render microphone(post)}
									<TrackedLinksButton
										rows={linkTracking.rows(post.key, linkScope(post))}
										disabled={isSubmitting}
										onclick={() => linkTracking.open(post.key, linkScope(post))}
									/>
									<div class="ms-auto">
										<ComposerCharCounter
											content={(
												accountPreview.segments.find((segment) => segment.id === post.key) ??
												accountPreview.segments[0]
											)?.text ?? ''}
											limits={editorPlatformLimits}
											onShorten={canRewrite ? () => rewrite.fit(post.key) : undefined}
										/>
									</div>
								</div>
								{#if composerMedia.previewMediaOpen}
									<div data-testid="composer-media-editor">
										{#each posts as source, index (source.key)}
											<div
												role="region"
												aria-label={m.compose_drop_zone({ number: index + 1 })}
												onfocusin={() => setActivePost(index)}
											>
												<ComposerMediaGrid
													editor={editorHandoff}
													postIndex={index}
													mediaIds={getEditorMediaIdsForPost(source)}
													mediaCount={getEditorMediaIdsForPost(source).length +
														composerMedia.visiblePasteMediaUploads(source).length}
													altTexts={editorMediaAltTexts}
													altTextMaxLength={activeAltTextMaxLength}
													captioningIds={composerMedia.captioningMediaIds}
													captionFailures={composerMedia.captionFailures}
													bind:editingAltMediaId={composerMedia.editingAltMediaId}
													pendingUploads={composerMedia.visiblePasteMediaUploads(source)}
													queue={composerMedia.pasteMediaUploadQueue}
													{isVideoMedia}
													onRemoveMedia={(mediaIndex) =>
														composerMedia.removeMedia(index, mediaIndex)}
													onReorder={(ids) => setEditorMediaIds(index, ids)}
													onAltText={composerMedia.setMediaAltText}
													onRetryCaption={composerMedia.retryMediaAltText}
												/>
											</div>
										{/each}
									</div>
								{:else}
									<PasteUploadList
										uploads={pendingMediaUploads}
										mediaCount={getEditorMediaIdsForPost(post).length + pendingMediaUploads.length}
										queue={composerMedia.pasteMediaUploadQueue}
									/>
								{/if}
							{/if}
							{#each posts as sourcePost, index (sourcePost.key)}
								{#if sourcePost.poll && !accountPreview.segments.some((segment) => segment.id === sourcePost.key && segment.poll)}
									<div class="border-t py-3">
										<PreviewPollEditor
											value={sourcePost.poll}
											destination={pollDestinationFor(sourcePost, activeVariantAccount)}
											settings={pollProjection(sourcePost, activeVariantAccount).settings}
											onChange={(poll) => updateSharedPoll(sourcePost, poll)}
											onLegacyChange={(values) =>
												updatePreviewSettings(activeVariantAccount!, index, values)}
											onCustomizeText={() =>
												customizePollText(sourcePost, activeVariantAccount!, index)}
										/>
									</div>
								{/if}
								{@render sharedPollControl(sourcePost, index, 'dialog')}
							{/each}
						</div>
					{/key}
				{:else}
					<!-- Posts -->
					<div class="space-y-0">
						{#if undoReorderIDs}<Button variant="ghost" size="sm" onclick={undoThreadReorder}
								>{m.interaction_reorder_undo()}</Button
							>{/if}
						<ReorderList
							items={posts}
							scope={`${selectedWorkspaceId}:${publicationId}`}
							label={m.common_post_text()}
							onReorder={handleReorder}
						>
							{#snippet item(post, i, handle)}
								{@const editorContent = getEditorContentForPost(post)}
								{@const editorMediaIds = getEditorMediaIdsForPost(post)}
								{@const pendingMediaUploads = composerMedia.visiblePasteMediaUploads(post)}
								{@const pasteFeedback = composerMedia.visiblePasteMediaFeedback(post)}
								{@const editorMediaCount = editorMediaIds.length + pendingMediaUploads.length}
								{@const addMediaBlockedReason = isSubmitting
									? m.tip_wait_for_save()
									: pendingMediaUploads.length > 0
										? m.tip_wait_for_uploads()
										: editorMediaCount >= composerMediaLimit
											? m.tip_media_limit_reached({ count: composerMediaLimit })
											: !!activeVariantAccountId && !activeVariantIsUnsynced
												? m.tip_customize_to_change_media()
												: ''}
								<div
									class={[
										'group/post relative rounded-lg',
										composerMedia.isDraggingFile &&
											composerMedia.dropPostIndex === i &&
											'bg-primary/5 outline-2 outline-offset-8 outline-primary/60 outline-dashed'
									]}
									role="region"
									aria-label={m.compose_drop_zone({ number: i + 1 })}
									onfocusin={() => setActivePost(i)}
									ondragover={(e) => composerMedia.handleDragOver(e, i)}
									ondrop={(e) => composerMedia.handleDrop(e, i)}
								>
									{#if isThread && i < posts.length - 1}
										<div class="absolute start-3 top-0 bottom-0 w-px bg-border"></div>
									{/if}

									<div class="relative flex gap-3 {isThread ? 'ps-7' : ''}">
										{#if isThread}
											<div class="relative flex flex-col items-center pt-3">
												<button
													type="button"
													class="drag-handle -ms-6 flex size-6 cursor-grab items-center justify-center rounded-md text-muted-foreground opacity-70 transition-opacity hover:bg-muted hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing md:-ms-4 md:opacity-0 md:group-hover/post:opacity-60 [@media(pointer:coarse)]:size-11"
													aria-label={`${m.compose_thread_post({ number: i + 1 })}. ${m.common_drag_to_reorder()}`}
													{...handle}
												>
													<ThemeIcon role="drag" class="h-4 w-4" />
												</button>
											</div>
										{/if}

										<div class="min-w-0 flex-1">
											{#if i === 0 && writingPrompt && !activeVariantAccountId}
												<ComposerPromptNote
													prompt={writingPrompt}
													onDismiss={() => (writingPrompt = null)}
												/>
											{/if}
											<div class="relative">
												{#key `${post.key}:${activeVariantAccountId ?? 'shared'}`}
													<PostEditor
														bind:this={
															() => editors[post.key], (editor) => registerEditor(post.key, editor)
														}
														id="post-textarea-{i}"
														label={editorTextIsYouTubeDescription
															? m.common_description()
															: m.common_post_text()}
														value={editorValue(post)}
														onchange={(value) => editorChanged(post, i, value)}
														lookup={mentionLookup()}
														minimumQueryLength={mentionMinimumQueryLength}
														oncreate={activeVariantAccountId ? undefined : createSavedMention}
														onpaste={(event) => composerMedia.handlePaste(event, i)}
														onpasted={({ start, end }) =>
															void linkTracking.pasted(post.key, linkScope(post), start, end)}
														highlight={(text) => [
															...trackedHighlights(post, text),
															...overflowHighlights(text, countedText(post))
														]}
														onbackspaceatstart={() => joinPostAbove(i)}
														onfocus={() => setActivePost(i)}
														onselect={(range) => rewrite.selected(post.key, range)}
														onmarkslost={rewrite.close}
														placeholder={i === 0
															? editorTextIsYouTubeDescription
																? m.compose_describe_video()
																: writingPrompt
																	? m.compose_prompt_placeholder()
																	: m.compose_ai_idea_placeholder()
															: m.compose_add_to_thread()}
														class="relative z-10 w-full border-0 bg-transparent py-2 {isThread
															? 'pe-12'
															: 'pe-3 md:pe-4'} text-base leading-7 text-foreground md:py-3 md:text-lg md:leading-8"
														style="min-height: {isThread || editorMediaCount > 0
															? '56px'
															: '168px'};"
														disabled={isSubmitting ||
															(!!activeVariantAccountId && !activeVariantIsUnsynced)}
													/>
												{/key}
											</div>

											{#if pasteFeedback.length > 0}
												<div
													class="mb-3 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
													role="status"
													aria-live="polite"
													data-testid="composer-paste-feedback"
												>
													<ul class="min-w-0 flex-1 space-y-1">
														{#each pasteFeedback as message (message)}
															<li>{message}</li>
														{/each}
													</ul>
													<button
														type="button"
														class="flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-destructive/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
														onclick={() => (composerMedia.pasteMediaFeedback = null)}
														aria-label={m.common_dismiss()}
													>
														<ThemeIcon role="close" class="size-3.5" />
													</button>
												</div>
											{/if}

											<ComposerMediaGrid
												editor={editorHandoff}
												postIndex={i}
												mediaIds={editorMediaIds}
												mediaCount={editorMediaCount}
												altTexts={editorMediaAltTexts}
												altTextMaxLength={activeAltTextMaxLength}
												captioningIds={composerMedia.captioningMediaIds}
												captionFailures={composerMedia.captionFailures}
												bind:editingAltMediaId={composerMedia.editingAltMediaId}
												pendingUploads={pendingMediaUploads}
												queue={composerMedia.pasteMediaUploadQueue}
												{isVideoMedia}
												onRemoveMedia={(mi) => composerMedia.removeMedia(i, mi)}
												onReorder={(ids) => setEditorMediaIds(i, ids)}
												onAltText={composerMedia.setMediaAltText}
												onRetryCaption={composerMedia.retryMediaAltText}
											/>

											{@render sharedPollControl(post, i, 'summary')}

											<!-- What goes into the post at the start, how it is doing at the end. -->
											<div
												class={[
													'-ms-2 flex min-h-9 flex-wrap items-center gap-x-0.5 pb-1 transition-opacity duration-150 [@media(pointer:coarse)]:min-h-11',
													activePostIndex !== i && 'pointer-events-none opacity-0'
												]}
												role="group"
												aria-label={m.compose_post_tools()}
											>
												<Tip label={addMediaBlockedReason || m.media_picker_add_media()}>
													{#snippet trigger(tipProps)}
														<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
														<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
														<span
															{...tipProps}
															tabindex={addMediaBlockedReason ? 0 : undefined}
															class="inline-flex"
														>
															<button
																type="button"
																class="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,transform] hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-50 [@media(pointer:coarse)]:size-11"
																disabled={!!addMediaBlockedReason}
																aria-busy={pendingMediaUploads.length > 0}
																onclick={() => openMediaPicker(i)}
																aria-label={m.media_picker_add_media()}
															>
																<ThemeIcon role="image" class="size-4.5" />
															</button>
														</span>
													{/snippet}
												</Tip>
												{#if !post.poll}
													{@const anyDestinationSupportsPolls =
														selectedAccounts.length === 0 || selectedAccounts.some(mayHavePoll)}
													{@const pollDisabled = pollsUnknown || !anyDestinationSupportsPolls}
													<Tip
														label={!pollsUnknown && !anyDestinationSupportsPolls
															? m.compose_poll_unavailable()
															: m.compose_add_poll()}
													>
														{#snippet trigger(tipProps)}
															<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
															<span
																{...tipProps}
																tabindex={pollDisabled ? 0 : undefined}
																class="inline-flex"
															>
																<button
																	type="button"
																	class="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,transform] hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.96] disabled:pointer-events-none disabled:opacity-50 [@media(pointer:coarse)]:size-11"
																	disabled={pollDisabled}
																	aria-busy={pollsUnknown}
																	onclick={() => {
																		pollCreationAccountID = undefined;
																		pollEditorPostKey = post.key;
																	}}
																	aria-label={m.compose_add_poll()}
																>
																	<ThemeIcon role="poll" class="size-4.5" />
																</button>
															</span>
														{/snippet}
													</Tip>
												{/if}

												{#if activePostIndex === i}{@render microphone(post)}{/if}
												<TrackedLinksButton
													rows={linkTracking.rows(post.key, linkScope(post))}
													disabled={isSubmitting}
													onclick={() => linkTracking.open(post.key, linkScope(post))}
												/>

												<button
													type="button"
													class="flex min-h-8 items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap text-muted-foreground transition-[color,background-color,transform] hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.96] [@media(pointer:coarse)]:min-h-11"
													onclick={addPost}
													aria-keyshortcuts="Control+Enter Meta+Enter"
												>
													<ThemeIcon role="add" class="size-4" />{m.compose_add_post()}
												</button>

												<div class="ms-auto flex items-center gap-1">
													<ComposerCharCounter
														content={countedText(post)}
														limits={editorPlatformLimits}
														onShorten={canRewrite ? () => rewrite.fit(post.key) : undefined}
														onContinue={activeVariantAccountId
															? undefined
															: () => continueInNewPost(i)}
													/>
													{#if i === 0 && !activeVariantAccountId && !isThread}
														<ComposerVoiceChip
															workspaceId={selectedWorkspaceId}
															voiceProfileId={ai.aiVoiceProfileID}
															accounts={selectedAccounts.map((account) => ({
																id: account.id,
																label: accountLabel(account)
															}))}
															bind:voiceName={ai.aiVoiceName}
															onChange={(id) => (ai.aiVoiceProfileID = id)}
														/>
														<ComposerAIActionButton
															disabled={!canBuildPost}
															label={m.compose_write_with_ai()}
															onclick={ai.buildPostWithAI}
														/>
													{/if}
												</div>
											</div>

											{#if i === 0 && !activeVariantAccountId && !isThread && canRewrite}<AiAllowanceHint
												/>{/if}
											{#if i === 0 && !activeVariantAccountId && !isThread && ai.postBuilderError}
												<p class="border-t py-3 text-sm text-destructive" role="alert">
													{ai.postBuilderError}
												</p>
											{:else if i === 0 && !activeVariantAccountId && ai.generationUndo}
												<div class="space-y-3 border-t py-3">
													<div class="flex flex-wrap items-center gap-2">
														<p class="min-w-0 flex-1 text-sm text-muted-foreground">
															{m.compose_ai_ready({ count: selectedAccounts.length })}
														</p>
														{#if isThread}
															<Button
																type="button"
																variant="ghost"
																size="sm"
																class="min-h-8 [@media(pointer:coarse)]:min-h-11"
																onclick={ai.convertGeneratedThreadToPost}
															>
																{m.compose_ai_convert_to_post()}
															</Button>
														{/if}
														{#if ai.latestGenerationUndo && ai.latestGenerationUndo !== ai.generationUndo}
															<Button
																type="button"
																variant="ghost"
																size="sm"
																class="min-h-8 gap-1.5 [@media(pointer:coarse)]:min-h-11"
																onclick={ai.undoLatestGenerationApply}
															>
																<ThemeIcon role="undo" class="size-3.5" />
																{m.common_undo()}
															</Button>
														{/if}
														<Button
															type="button"
															variant="ghost"
															size="sm"
															class="min-h-8 gap-1.5 [@media(pointer:coarse)]:min-h-11"
															onclick={ai.restoreIdea}
														>
															<ThemeIcon role="undo" class="size-3.5" />
															{m.compose_ai_restore_idea()}
														</Button>
													</div>
												</div>
												{#if ai.aiMemeCandidates.length > 0 || ai.aiMemeError}
													<div class="border-t py-4">
														{#await import('#lib/components/post-builder/ai-meme-recommendation.svelte') then { default: AIMemeRecommendation }}
															<AIMemeRecommendation
																candidates={ai.aiMemeCandidates}
																copy={ai.aiMemeCopy}
																bind:selectedCandidateId={ai.aiMemeSelectedID}
																error={ai.aiMemeError}
																onUse={ai.useAIMeme}
																onEdit={ai.editAIMeme}
																onRetry={ai.previewAIMemeCandidate}
															/>
														{/await}
													</div>
												{/if}
											{/if}
											{#if isThread}
												<button
													type="button"
													class="absolute end-0 top-1 z-20 flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-70 transition-opacity hover:bg-muted hover:text-destructive focus-visible:opacity-100 md:top-3 md:opacity-0 md:group-hover/post:opacity-100 [@media(pointer:coarse)]:size-11"
													onclick={() => removePost(i)}
													aria-label={m.compose_remove_post()}
												>
													<ThemeIcon role="delete" class="h-3.5 w-3.5" />
												</button>
											{/if}
										</div>
									</div>
								</div>
							{/snippet}
						</ReorderList>
					</div>
				{/if}
				<!-- These follow the editor, so appearing or resolving never moves the text being written. -->
				<div class="mt-4 space-y-3 empty:hidden" data-testid="composer-notes">
					{#if visibleAccounts.length > 0}
						<ComposerRequiredFields
							accounts={visibleAccounts}
							resolvedByAccount={capabilityResolver.resolvedCapabilities}
							valuesByAccount={requiredValuesByAccount}
							optionGroupsByAccount={capabilityResolver.destinationOptionsByAccount}
							optionErrorsByAccount={capabilityResolver.destinationOptionsErrors}
							optionsLoadingAccountIds={capabilityResolver.destinationOptionsLoadingAccountIds}
							onChange={updateAccountSetting}
							onFormatChange={selectDestinationFormat}
							onAddMedia={() => openMediaPicker(activePostIndex)}
							mediaActionDisabled={hasPendingPasteMediaUploads}
						/>
					{/if}
					{#if activeVariantAccount && activeAccountIssues.length > 0}
						<InlineNotice tone="warning" size="compact">
							<ul class="space-y-0.5" data-testid="composer-account-issues">
								{#each activeAccountIssues as issue (issue)}<li>{issue}</li>{/each}
							</ul>
							{#snippet actions()}
								{#if accountNeedsReconnect(activeVariantAccount!)}
									<Button
										variant="ghost"
										size="sm"
										href={resolveAppPath(accountRecoveryHref(activeVariantAccount!.id))}
										data-testid="composer-account-recovery"
										>{m.compose_recovery_open_account()}</Button
									>
								{/if}
							{/snippet}
						</InlineNotice>
					{/if}
					{#if skippedCustomAccounts.length > 0}
						<InlineNotice tone="warning" size="compact" message={skippedCustomMessage}>
							{#snippet actions()}
								<Button variant="ghost" size="sm" onclick={applySharedToCustomVariants}
									>{m.compose_custom_apply_too()}</Button
								>
								<Button variant="ghost" size="sm" onclick={keepCustomVariantsSeparate}
									>{m.compose_custom_keep_separate()}</Button
								>
							{/snippet}
						</InlineNotice>
					{/if}
					{#if textCardAccounts.length && !textCardNoticeDismissed}
						<InlineNotice
							message={m.text_card_notice({
								platform: [...new Set(textCardAccounts.map(destinationPlatformName))].join(', ')
							})}
							dismissLabel={m.common_dismiss()}
							onDismiss={() => (textCardNoticeDismissed = true)}
						>
							{#snippet actions()}<Button
									variant="ghost"
									size="sm"
									aria-label={m.text_card_customize()}
									onclick={() =>
										capabilityResolver.openDestinationSettings(
											activeVariantAccount && textCardAccounts.includes(activeVariantAccount)
												? activeVariantAccount
												: textCardAccounts[0]
										)}
									><ThemeIcon role="settings" class="size-4 sm:hidden" /><span
										class="hidden sm:inline">{m.text_card_customize()}</span
									></Button
								>{/snippet}
						</InlineNotice>
					{/if}
					{#if joinedAccounts.length > 0}
						<p class="text-sm text-muted-foreground" data-testid="composer-thread-joined">
							{m.compose_thread_joined_on({
								networks: [...new Set(joinedAccounts.map(destinationPlatformName))].join(', ')
							})}
						</p>
					{/if}
				</div>
			</div>
		</div>
		{#if deliveryPublicationID}
			<!-- The view shows the post itself. -->
		{:else if wideLayout.current && sidePreviewVisible && sidePreviewAccount && !activeVariantAccount}
			{@const sidePreviewModel = previewForAccount(sidePreviewAccount)}
			<aside
				class="flex w-[22rem] shrink-0 flex-col border-s bg-muted/20"
				aria-label={m.compose_preview()}
				data-testid="composer-side-preview"
				data-start-frame="preview"
			>
				<div
					class="flex shrink-0 items-center justify-between gap-2 border-b bg-background/60 px-4 py-3"
					data-start-frame="line"
				>
					{@render previewHeading(sidePreviewAccount)}
					<Button
						variant="ghost"
						size="icon-sm"
						class="shrink-0 text-muted-foreground"
						onclick={toggleSidePreview}
						aria-label={m.compose_hide_preview()}
						data-testid="composer-side-preview-hide"
					>
						<ThemeIcon role="close" class="size-4" />
					</Button>
				</div>
				<div class="min-h-0 flex-1 overflow-y-auto">
					<ComposerPreview
						model={sidePreviewModel}
						activeSegmentId={isThread ? activePost?.key : undefined}
					/>
				</div>
			</aside>
		{:else if wideLayout.current && sidePreviewVisible && (sidePreviewAccount || accountControlLoading)}
			<!-- An account tab is its own preview, and accounts can still be loading. Holding the
			     column keeps the editor in place. -->
			<div
				class={['w-[22rem] shrink-0', accountControlLoading && 'border-s bg-muted/20']}
				aria-hidden="true"
			></div>
		{/if}
	</div>
	{#if phoneLayout.current && !deliveryPublicationID}
		<div
			class="sticky bottom-(--mobile-bottom-nav-clearance,0px) z-20 shrink-0 border-t bg-background px-3 py-2"
			data-slot="mobile-action-bar"
			data-testid="mobile-composer-action-bar"
		>
			<DestinationNoticeList
				notices={publishNotices}
				accountLabels={deliveryAccountLabels}
				class="mb-2"
			/>
			{@render deliveryActions('w-full')}
		</div>
	{/if}
	{#if canRewrite}
		<RewriteBar
			{rewrite}
			phone={phoneLayout.current}
			area={() => writingArea?.getBoundingClientRect()}
		/>
	{/if}
</div>

{#snippet previewHeading(account: SocialAccount)}
	{#if !activeVariantAccount && selectedAccounts.length > 1}
		<AppSelect
			size="sm"
			class="min-w-0 flex-1"
			ariaLabel={m.compose_preview_as()}
			value={account.id}
			options={selectedAccounts.map((option) => ({
				value: option.id,
				label: `${accountLabel(option)} · ${destinationPlatformName(option)}`
			}))}
			onValueChange={(value) => (sidePreviewAccountId = value)}
		/>
	{:else}
		<p class="min-w-0 truncate text-sm font-medium">
			{m.compose_preview()} · {destinationPlatformName(account)}
		</p>
	{/if}
{/snippet}

{#if !wideLayout.current && sidePreviewAccount}
	<Sheet.Root bind:open={compactPreviewOpen}>
		<Sheet.Content
			side={!phoneLayout.current ? 'right' : 'bottom'}
			class="w-full! gap-0 p-0 max-sm:max-h-[90dvh] max-sm:rounded-t-xl sm:max-w-md!"
			data-testid="composer-compact-preview"
		>
			<Sheet.Header class="border-b px-4 py-3 pe-16 text-start">
				<Sheet.Title class="sr-only">{m.compose_preview()}</Sheet.Title>
				{@render previewHeading(sidePreviewAccount)}
			</Sheet.Header>
			<div class="min-h-0 flex-1 overflow-y-auto">
				<ComposerPreview
					model={previewForAccount(sidePreviewAccount)}
					activeSegmentId={isThread ? activePost?.key : undefined}
				/>
			</div>
		</Sheet.Content>
	</Sheet.Root>
{/if}

{#if requirementReviewPart.component}
	<requirementReviewPart.component {ai} />
{/if}

{#if destinationActionDialogPart.component}
	<destinationActionDialogPart.component
		action={destinationActions}
		accounts={selectedAccounts}
		activeAccountId={activeVariantAccountId}
		uploadsPending={hasPendingPasteMediaUploads}
		{accountLabel}
	/>
{/if}

{#if settingsSheetPart.component}
	<settingsSheetPart.component
		bind:open={composerSettingsOpen}
		workspaceId={selectedWorkspaceId}
		{publicationId}
		{reviewState}
		prepareReview={prepareClientReview}
		onReviewChanged={applyClientReview}
		bind:reviewRequested={clientReviewRequested}
		sourcePlatforms={[
			...new Set(selectedAccounts.map((account) => getPlatformKey(account.platform)))
		]}
		bind:repostOverride
		busy={isSaving || isSubmitting}
		onRepostChange={scheduleAutoSave}
		{onOpenVersionHistory}
		{onCopyAsDraft}
		{copyingDraft}
	/>
{/if}

{#if mediaPickerPart.component}
	<mediaPickerPart.component
		bind:open={mediaPickerOpen}
		workspaceId={selectedWorkspaceId}
		currentSelection={mediaPickerInitialMode === 'meme'
			? []
			: posts[mediaPickerPostIndex]
				? getEditorMediaIdsForPost(posts[mediaPickerPostIndex])
				: []}
		currentMediaMimeTypes={Object.fromEntries(composerMedia.mediaMimeTypes)}
		maxSelection={composerMediaLimit}
		multiple={composerMediaLimit > 1}
		purpose={isThread ? 'thread_segment' : 'post_media'}
		loadMemeEditor={() => import('./meme-generator.svelte')}
		compactNavigation
		autoConfirmUploads
		initialMode={mediaPickerInitialMode}
		memeInitialIdea={ai.mediaPickerMemeIdea}
		memeInitialCandidate={ai.mediaPickerMemeCandidate}
		memeInitialPreview={ai.mediaPickerMemePreview}
		initialFiles={mediaPickerInitialFiles}
		onInitialFilesConsumed={() => (mediaPickerInitialFiles = [])}
		onConfirm={async (ids) => {
			const postContext = posts[mediaPickerPostIndex]
				? getEditorContentForPost(posts[mediaPickerPostIndex])
				: '';
			const previousIds = posts[mediaPickerPostIndex]
				? getEditorMediaIdsForPost(posts[mediaPickerPostIndex])
				: [];
			if (mediaPickerInitialMode === 'meme' && ai.mediaPickerMemeCandidate) {
				if (!(await ai.confirmPickerMeme(ids))) return false;
				mediaPickerInitialMode = 'upload';
				return true;
			}
			const addedIds = ids.filter((id) => !previousIds.includes(id));
			const post = posts[mediaPickerPostIndex];
			if (!post) return false;
			const target = composerMedia.pasteMediaTargetForPost(post);
			if (!target) return false;
			const authoredContext = composerMedia.imagePreparationContext;
			const preparedAdded = await composerMedia.prepareNewImageIds(addedIds, target.workspaceId);
			if (
				!preparedAdded ||
				authoredContext !== composerMedia.imagePreparationContext ||
				!arraysEqual(composerMedia.mediaIdsForPasteTarget(target), previousIds)
			)
				return false;
			const preparedIds = ids.map((id) => {
				const index = addedIds.indexOf(id);
				return index < 0 ? id : preparedAdded[index];
			});
			composerMedia.setPasteTargetMediaIds(target, preparedIds);
			void composerMedia.generateMissingMediaAltText(
				preparedIds.filter((id) => !previousIds.includes(id)),
				postContext
			);
		}}
		onCreate={editorHandoff.openImageEditorFromComposer}
		onCreateTemplate={editorHandoff.openTemplateEditorFromComposer}
		onCreateVideo={editorHandoff.openVideoEditorFromComposer}
	/>
{/if}

{#if settingsDialogOpen}
	{#await import('./destination-settings-dialog.svelte') then { default: DestinationSettingsDialog }}
		<DestinationSettingsDialog
			bind:open={settingsDialogOpen}
			{initialSetting}
			textCardSavedPreview={settingsAccount ? savedCardPreviews[settingsAccount.id] : undefined}
			textCardText={settingsAccount
				? authoredPreviewForAccount(settingsAccount)
						.segments.map((segment) => segment.text)
						.join('\n\n')
				: ''}
			textCardAttachmentCount={settingsAccount
				? authoredPreviewForAccount(settingsAccount).media.length
				: 0}
			account={settingsAccount}
			notices={settingsAccount
				? (capabilityResolver.resolvedCapabilities[settingsAccount.id]?.notices ?? [])
				: []}
			postingAs={settingsAccount
				? (capabilityResolver.resolvedCapabilities[settingsAccount.id]?.posting_as ?? '')
				: ''}
			settings={settingsDialogFields}
			emptySettingsHint={settingsDialogEmptyHint}
			onAddMedia={settingsAccount?.id === activeVariantAccountId &&
			activePost &&
			!isSubmitting &&
			!hasPendingPasteMediaUploads
				? () => {
						settingsDialogOpen = false;
						openMediaPicker(activePostIndex);
					}
				: undefined}
			values={settingsDialogValues}
			mediaItems={settingsDialogMedia}
			{coverImages}
			mediaValues={settingsDialogMediaValues}
			optionGroups={settingsAccount
				? (capabilityResolver.destinationOptionsByAccount[settingsAccount.id] ?? {})
				: {}}
			optionNextCursors={settingsAccount
				? (capabilityResolver.destinationOptionCursorsByAccount[settingsAccount.id] ?? {})
				: {}}
			optionsLoading={settingsAccount
				? capabilityResolver.destinationOptionsLoadingAccountIds.has(settingsAccount.id)
				: false}
			optionsError={settingsAccount
				? (capabilityResolver.destinationOptionsErrors[settingsAccount.id] ?? '')
				: ''}
			scopeLabel={isThread ? m.compose_thread_post({ number: activePostIndex + 1 }) : ''}
			formatValue={settingsAccount
				? requestedOutputProfiles[settingsAccount.id] ||
					capabilityResolver.resolvedCapabilities[settingsAccount.id]?.output_profile ||
					''
				: ''}
			formatOptions={settingsAccount && accountUsesManualFormat(settingsAccount)
				? destinationFormatOptions(settingsAccount)
				: []}
			formatRequired={settingsAccount
				? (capabilityResolver.resolvedCapabilities[settingsAccount.id]?.format_selection_required ??
					false)
				: false}
			socialSet={selectedSocialSetId && selectedWorkspaceId
				? { workspaceId: selectedWorkspaceId, id: selectedSocialSetId }
				: undefined}
			onFormatChange={(value) => {
				if (settingsAccount) selectDestinationFormat(settingsAccount, value);
			}}
			onChange={(key, value) => {
				if (settingsAccount) updateAccountSetting(settingsAccount, key, value);
			}}
			onMediaChange={(mediaID, key, value) => {
				if (settingsAccount) updateMediaAccountSetting(settingsAccount, mediaID, key, value);
			}}
			onOptionSearch={(setting, search) => {
				if (settingsAccount && setting.options_source) {
					void capabilityResolver.loadDestinationOptions(
						settingsAccount,
						true,
						setting.options_source,
						search
					);
				}
			}}
			onOptionLoadMore={(setting) => {
				if (settingsAccount && setting.options_source) {
					void capabilityResolver.loadDestinationOptions(
						settingsAccount,
						true,
						setting.options_source,
						'',
						true
					);
				}
			}}
			onRetry={() => {
				if (
					settingsAccount?.publishing_backend === 'zernio' &&
					settingsAccount.platform === 'tiktok'
				) {
					void capabilityResolver.resolveCapabilities();
				} else if (settingsAccount) {
					void capabilityResolver.loadDestinationOptions(settingsAccount, true);
				}
			}}
			onFileChange={uploadDestinationSettingFile}
			onCaptionUpload={uploadCaptionFile}
			onEditCover={editorHandoff.editDestinationCover}
		/>
	{/await}
{/if}

{#if workspaceSwitchDialogPart.component}
	<workspaceSwitchDialogPart.component
		state={workspaceSwitchState}
		editMode={isEditMode}
		onStay={stayInComposerWorkspace}
		onDiscard={discardBeforeWorkspaceSwitch}
		onSave={saveBeforeWorkspaceSwitch}
	/>
{/if}

{#if deleteConfirmDialogPart.component}
	<deleteConfirmDialogPart.component
		bind:open={showDeleteConfirm}
		title={scheduledDelete?.title ?? m.common_delete_this_draft()}
		description={scheduledDelete?.description ?? m.compose_delete_draft_body()}
		onConfirm={deleteDraft}
	/>
{/if}

{#if conflictDialogPart.component}
	<conflictDialogPart.component
		bind:open={conflictDialogOpen}
		conflict={draftConflict}
		onReload={reloadSavedTextDraft}
		onSaveCopy={saveConflictedTextDraftAsCopy}
		onOverwrite={overwriteSavedTextDraft}
	/>
{/if}

<style>
	.destination-tabs-scrollbar {
		scrollbar-width: thin;
		scrollbar-color: color-mix(in oklch, var(--foreground) 22%, transparent) transparent;
	}

	.destination-tabs-scrollbar::-webkit-scrollbar {
		height: 6px;
	}

	.destination-tabs-scrollbar::-webkit-scrollbar-track {
		background: transparent;
	}

	.destination-tabs-scrollbar::-webkit-scrollbar-button {
		display: none;
		width: 0;
		height: 0;
	}

	.destination-tabs-scrollbar::-webkit-scrollbar-thumb {
		border-radius: 999px;
		background-color: color-mix(in oklch, var(--foreground) 22%, transparent);
	}

	@media (hover: hover) and (pointer: fine) {
		.destination-tabs-scrollbar::-webkit-scrollbar-thumb:hover {
			background-color: color-mix(in oklch, var(--foreground) 34%, transparent);
		}
	}
</style>
