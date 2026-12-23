import { type PostItem, type VariantPost, normalizeVariantRecord } from './draft-utils';
import {
	type PublicationBuildResult,
	type PublicationBuildRequest
} from '#lib/post-builder/client.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	type AIMemeRecommendationCandidate,
	type AIMemeRecommendationCopy
} from '#lib/components/post-builder/ai-meme-recommendation.ts';
import { type MemeSuggestionCandidate } from '#lib/meme-generator/types.ts';
import { composerBuildFingerprint } from '#lib/post-builder/composer-state.ts';
import { getPlatformName } from '#lib/utils.ts';
import { blankPostContext, ideate } from '#lib/post-builder/ideate.svelte.ts';
import { soundPreferences } from '#lib/stores/sound-preferences.svelte.ts';
import { SvelteMap } from 'svelte/reactivity';
import { applyPublicationBuildResult } from '#lib/post-builder/apply.ts';
import { firstComposerURL } from './composer-links';
import {
	previewMeme,
	memePreviewDataURL,
	suggestMemes,
	renderMeme
} from '#lib/meme-generator/api.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { joinPostText } from '@openpost/platform-text/mentions';
import type { ComposerHost } from './composer-host';
import {
	attachmentRequirementSchema,
	type AIPlatformStrategy,
	type AttachmentRequirement
} from './ai-build-metadata';

interface AIComposerCheckpoint {
	selectedAccountIds: string[];
	selectedSocialSetId: string;
	posts: PostItem[];
	variants: Array<[string, Record<string, VariantPost>]>;
	linkUrl: string;
	requestedOutputProfiles: Record<string, string>;
	formatLockedByAccount: Record<string, boolean>;
	strategies: AIPlatformStrategy[];
	attachmentRequirements: Record<string, AttachmentRequirement>;
}

type AIBuilderHost = Pick<
	ComposerHost,
	| 'composerDestroyed'
	| 'validationIssues'
	| 'handleVariantChange'
	| 'scheduleCapabilityResolve'
	| 'selectedWorkspaceId'
	| 'publicationId'
	| 'error'
	| 'accounts'
	| 'selectedAccountIds'
	| 'selectedAccounts'
	| 'selectedSocialSetId'
	| 'requestedOutputProfiles'
	| 'formatLockedByAccount'
	| 'posts'
	| 'activePostIndex'
	| 'isThread'
	| 'variants'
	| 'activeVariantAccountId'
	| 'linkUrl'
	| 'composerMediaLimit'
	| 'hasPendingPasteMediaUploads'
	| 'imagePreparationContext'
	| 'mediaPickerOpen'
	| 'mediaPickerPostIndex'
	| 'mediaPickerInitialFiles'
	| 'mediaPickerInitialMode'
	| 'accountContextLabel'
	| 'prepareNewImageIds'
	| 'hydrateMediaMetadata'
	| 'generateMissingMediaAltText'
	| 'saveDraft'
	| 'scheduleAutoSave'
	| 'includeConnectedAccounts'
	| 'resolveCapabilities'
	| 'startFirstComposition'
>;

/**
 * What the composer does with the shared "Write with AI" dialog: hands over the draft, applies
 * the chosen post and its meme, and keeps the checkpoints that let the author undo it.
 */
export class ComposerAIBuilder {
	private readonly host: AIBuilderHost;

	requirementReviewId = $state('');

	requirementReviewText = $state('');

	aiAttachmentRequirements = $state.raw<Record<string, AttachmentRequirement>>({});

	private modalApply: import('#lib/post-builder/ideate.svelte').IdeateEntry['apply'];

	postBuilderError = $state('');

	private aiOptionMedia = $state.raw<Record<string, string[]> | undefined>();

	aiVoiceName = $state<string>(m.compose_ai_default_voice());

	aiVoiceProfileID = $state('');

	private aiPendingResult = $state.raw<PublicationBuildResult | null>(null);

	aiAppliedResult = $state.raw<PublicationBuildResult | null>(null);

	aiAppliedStrategies = $state.raw<AIPlatformStrategy[]>([]);

	aiMemeCandidates = $state.raw<AIMemeRecommendationCandidate[]>([]);

	aiMemeSelectedID = $state('');

	aiMemeError = $state('');

	private aiMemeTargetAccountIDs = $state.raw<string[]>([]);

	private aiMemeWorkspaceID = '';

	private aiMemeRequestGeneration = 0;

	private mediaPickerMemeTargetAccountIDs: string[] = [];

	private mediaPickerMemeRequestGeneration = 0;

	generationUndo = $state.raw<AIComposerCheckpoint | null>(null);

	latestGenerationUndo = $state.raw<AIComposerCheckpoint | null>(null);

	mediaPickerMemeIdea = $state('');

	mediaPickerMemeCandidate = $state.raw<MemeSuggestionCandidate | undefined>(undefined);

	mediaPickerMemePreview = $state('');

	readonly aiMemeCopy: AIMemeRecommendationCopy = {
		title: m.compose_ai_meme_title(),
		description: m.compose_ai_meme_description(),
		recommendedLabel: m.compose_ai_meme_best_fit(),
		alternativesLabel: m.compose_ai_meme_alternatives(),
		useLabel: m.compose_ai_meme_use(),
		usingLabel: m.compose_ai_meme_adding(),
		editLabel: m.common_edit(),
		editingLabel: m.compose_ai_meme_opening(),
		retryLabel: m.common_retry_preview(),
		retryingLabel: m.compose_ai_meme_rendering_preview(),
		previewLoading: m.meme_generator_candidate_preview_loading(),
		previewUnavailable: m.compose_ai_meme_preview_unavailable(),
		emptyTitle: m.compose_ai_meme_empty_title(),
		emptyDescription: m.compose_ai_meme_empty_description(),
		actionFailed: m.compose_ai_meme_action_failed(),
		selectAlternative: (templateName, position) =>
			m.compose_ai_meme_select_alternative({ templateName, position })
	};

	readonly visibleAIStrategies = $derived(
		this.aiAppliedStrategies.filter(
			(destination) =>
				!this.host.activeVariantAccountId ||
				destination.account_id === this.host.activeVariantAccountId
		)
	);

	private composerAISnapshot = (): string => {
		return (
			JSON.stringify(this.aiAttachmentRequirements) +
			composerBuildFingerprint({
				posts: this.host.posts,
				variants: this.host.variants,
				linkUrl: this.host.linkUrl,
				accountIds: this.host.selectedAccountIds,
				requestedOutputProfiles: this.host.requestedOutputProfiles,
				formatLockedByAccount: this.host.formatLockedByAccount
			})
		);
	};

	private selectedAIAssets = (): NonNullable<PublicationBuildRequest['assets']> => {
		return [...new Set(this.host.posts.flatMap((post) => post.mediaIds))]
			.slice(0, 10)
			.map((mediaID) => ({
				media_id: mediaID,
				role: 'context' as const,
				may_publish: true
			}));
	};

	private publicationBuildRequest = (idea: string): PublicationBuildRequest => {
		const request: PublicationBuildRequest = {
			workspace_id: this.host.selectedWorkspaceId,
			idea,
			account_ids: [...this.host.selectedAccountIds],
			destination_policy: 'require_all'
		};
		if (this.host.selectedSocialSetId) request.social_set_id = this.host.selectedSocialSetId;
		if (this.aiVoiceProfileID) request.voice_profile_id = this.aiVoiceProfileID;
		const assets = this.selectedAIAssets();
		if (assets.length > 0) request.assets = assets;
		return request;
	};

	buildPostWithAI = () => {
		if (
			this.host.isThread ||
			this.host.activeVariantAccountId ||
			this.host.hasPendingPasteMediaUploads
		)
			return;
		const sourcePost = this.host.posts[0];
		if (!sourcePost || !this.host.selectedWorkspaceId) return;
		const workspaceID = this.host.selectedWorkspaceId;
		const targetID = this.host.publicationId;
		let baseline = this.composerAISnapshot();
		const request = this.publicationBuildRequest(sourcePost.content.trim());
		const blank = !targetID && !request.idea && !sourcePost.mediaIds.length;
		this.modalApply = async (option, media) => {
			if (
				this.host.composerDestroyed ||
				workspaceID !== this.host.selectedWorkspaceId ||
				(targetID && targetID !== this.host.publicationId) ||
				this.composerAISnapshot() !== baseline
			) {
				throw new Error(m.compose_ai_progress_conflict());
			}
			this.aiPendingResult = option;
			this.aiOptionMedia = media;
			this.applyReadyPublicationBuild(
				option.destinations.map((destination) => destination.account_id)
			);
		};
		ideate.show({
			workspaceId: workspaceID,
			contextKey: blank ? blankPostContext : `composer:${targetID || sourcePost.key}`,
			input: request,
			apply: this.modalApply,
			onAccountsConnected: async (accountIDs) => {
				if (this.host.composerDestroyed || workspaceID !== this.host.selectedWorkspaceId) return;
				const untouched = this.composerAISnapshot() === baseline;
				await this.host.includeConnectedAccounts(accountIDs);
				if (untouched) baseline = this.composerAISnapshot();
			}
		});
	};

	private captureAIComposerCheckpoint = (): AIComposerCheckpoint => {
		return {
			selectedAccountIds: [...this.host.selectedAccountIds],
			selectedSocialSetId: this.host.selectedSocialSetId,
			posts: this.host.posts.map((post) => ({ ...post, mediaIds: [...post.mediaIds] })),
			variants: Array.from(this.host.variants.entries()).map(([accountID, record]) => [
				accountID,
				structuredClone(record)
			]),
			linkUrl: this.host.linkUrl,
			requestedOutputProfiles: { ...this.host.requestedOutputProfiles },
			formatLockedByAccount: { ...this.host.formatLockedByAccount },
			strategies: structuredClone(this.aiAppliedStrategies),
			attachmentRequirements: structuredClone(this.aiAttachmentRequirements)
		};
	};

	private restoreAIComposerCheckpoint = (checkpoint: AIComposerCheckpoint): void => {
		this.host.selectedAccountIds = [...checkpoint.selectedAccountIds];
		this.host.selectedSocialSetId = checkpoint.selectedSocialSetId;
		this.host.posts = checkpoint.posts.map((post) => ({ ...post, mediaIds: [...post.mediaIds] }));
		this.host.variants = new SvelteMap(
			checkpoint.variants.map(([accountID, record]) => [accountID, structuredClone(record)])
		);
		this.host.linkUrl = checkpoint.linkUrl;
		this.host.requestedOutputProfiles = { ...checkpoint.requestedOutputProfiles };
		this.host.formatLockedByAccount = { ...checkpoint.formatLockedByAccount };
		this.aiAppliedStrategies = structuredClone(checkpoint.strategies);
		this.aiAttachmentRequirements = structuredClone(checkpoint.attachmentRequirements);
		this.aiAppliedResult = null;
		this.aiMemeCandidates = [];
		this.aiMemeError = '';
		this.postBuilderError = '';
		this.host.activePostIndex = 0;
		this.host.activeVariantAccountId = null;
		void this.host.resolveCapabilities();
		this.host.scheduleAutoSave();
	};

	private applyReadyPublicationBuild = (destinations?: string[]): void => {
		const result = this.aiPendingResult;
		const sourcePost = this.host.posts[0];
		if (!result || !sourcePost) return;
		const checkpoint = this.captureAIComposerCheckpoint();
		if (!this.generationUndo) this.generationUndo = checkpoint;
		this.latestGenerationUndo = checkpoint;
		if (destinations) {
			this.host.selectedAccountIds = destinations;
			this.host.selectedSocialSetId = '';
		}
		const applied = applyPublicationBuildResult(result, sourcePost, this.aiOptionMedia);
		this.host.posts = applied.posts;
		this.host.variants = new SvelteMap(Object.entries(applied.variants));
		this.host.requestedOutputProfiles = {
			...this.host.requestedOutputProfiles,
			...applied.requestedOutputProfiles
		};
		this.host.formatLockedByAccount = {
			...this.host.formatLockedByAccount,
			...applied.formatLockedByAccount
		};
		this.host.activePostIndex = 0;
		this.host.activeVariantAccountId = null;
		this.host.linkUrl = firstComposerURL(this.host.posts[0]?.content ?? '');
		this.aiAttachmentRequirements = Object.fromEntries(
			result.destinations.flatMap((destination) => {
				const kind =
					destination.media.treatment === 'attach_image'
						? 'image'
						: destination.media.treatment === 'attach_video'
							? 'video'
							: '';
				return kind
					? [
							[
								destination.account_id,
								attachmentRequirementSchema.parse({ kind, brief: destination.media.brief })
							]
						]
					: [];
			})
		);
		this.aiAppliedResult = result;
		this.aiAppliedStrategies = result.destinations.map((destination) => ({
			account_id: destination.account_id,
			platform: destination.platform,
			objective: destination.objective,
			archetype: destination.archetype,
			media: structuredClone(destination.media),
			warnings: destination.warnings ? [...destination.warnings] : undefined
		}));
		this.aiPendingResult = null;
		this.postBuilderError = (result.skipped ?? [])
			.map((destination) => `${getPlatformName(destination.platform)}: ${destination.reason}`)
			.join(' ');
		if (!this.aiOptionMedia) void this.loadAIMemeRecommendations(result);
		this.aiOptionMedia = undefined;
		void this.host.startFirstComposition('text');
		void this.host.resolveCapabilities();
		soundPreferences.play('success');
		this.host.scheduleAutoSave();
	};

	private aiMemeRecipe = (candidate: AIMemeRecommendationCandidate) => {
		return {
			workspaceId: this.host.selectedWorkspaceId,
			templateId: candidate.suggestion.template_id,
			captions: candidate.suggestion.caption_lines,
			overlayMediaIds: [],
			format: 'png' as const,
			altText: candidate.suggestion.alt_text
		};
	};

	previewAIMemeCandidate = async (
		candidate: AIMemeRecommendationCandidate,
		generation = this.aiMemeRequestGeneration,
		workspaceID = this.aiMemeWorkspaceID
	): Promise<void> => {
		if (
			generation !== this.aiMemeRequestGeneration ||
			workspaceID !== this.host.selectedWorkspaceId
		)
			return;
		this.aiMemeCandidates = this.aiMemeCandidates.map((current) =>
			current.id === candidate.id ? { ...current, previewState: 'loading' } : current
		);
		try {
			const preview = await previewMeme(this.aiMemeRecipe(candidate));
			if (
				generation !== this.aiMemeRequestGeneration ||
				workspaceID !== this.host.selectedWorkspaceId
			)
				return;
			this.aiMemeCandidates = this.aiMemeCandidates.map((current) =>
				current.id === candidate.id
					? { ...current, previewUrl: memePreviewDataURL(preview), previewState: 'ready' }
					: current
			);
		} catch {
			if (
				generation !== this.aiMemeRequestGeneration ||
				workspaceID !== this.host.selectedWorkspaceId
			)
				return;
			this.aiMemeCandidates = this.aiMemeCandidates.map((current) =>
				current.id === candidate.id ? { ...current, previewState: 'failed' } : current
			);
		}
	};

	private loadAIMemeRecommendations = async (result: PublicationBuildResult): Promise<void> => {
		const generation = ++this.aiMemeRequestGeneration;
		const workspaceID = this.host.selectedWorkspaceId;
		const memeDestinations = result.destinations.filter(
			(destination) => destination.media.treatment === 'meme'
		);
		this.aiMemeCandidates = [];
		this.aiMemeTargetAccountIDs = [];
		this.aiMemeWorkspaceID = '';
		this.aiMemeError = '';
		if (memeDestinations.length === 0) {
			return;
		}
		const targetAccountIDs = memeDestinations.map((destination) => destination.account_id);
		this.aiMemeTargetAccountIDs = targetAccountIDs;
		this.aiMemeWorkspaceID = workspaceID;
		try {
			const suggestions = await suggestMemes({
				workspaceId: workspaceID,
				idea: [result.direction.angle, memeDestinations[0]?.media.brief]
					.filter(Boolean)
					.join('\n\n'),
				tone: 'balanced',
				language: getLocaleTag(),
				count: 3
			});
			if (
				generation !== this.aiMemeRequestGeneration ||
				workspaceID !== this.host.selectedWorkspaceId
			)
				return;
			this.aiMemeCandidates = suggestions.candidates.slice(0, 3).map((suggestion, index) => ({
				id: `${suggestion.template_id}:${index}`,
				suggestion,
				previewState: 'loading'
			}));
			this.aiMemeSelectedID = this.aiMemeCandidates[0]?.id ?? '';
			for (let index = 0; index < this.aiMemeCandidates.length; index += 2) {
				await Promise.all(
					this.aiMemeCandidates
						.slice(index, index + 2)
						.map((candidate) => this.previewAIMemeCandidate(candidate, generation, workspaceID))
				);
			}
		} catch (cause) {
			if (
				generation !== this.aiMemeRequestGeneration ||
				workspaceID !== this.host.selectedWorkspaceId
			)
				return;
			this.aiMemeError = cause instanceof Error ? cause.message : m.compose_ai_meme_unavailable();
		}
	};

	private canAttachAIMemeToTargets = (
		targetAccountIDs = this.aiMemeTargetAccountIDs,
		workspaceID = this.aiMemeWorkspaceID,
		mediaID = ''
	): boolean => {
		this.aiMemeError = '';
		const post = this.host.posts[0];
		if (
			!post ||
			targetAccountIDs.length === 0 ||
			workspaceID !== this.host.selectedWorkspaceId ||
			targetAccountIDs.some((accountID) => !this.host.selectedAccountIds.includes(accountID))
		) {
			this.aiMemeError = this.aiMemeCopy.actionFailed;
			return false;
		}
		for (const accountID of targetAccountIDs) {
			const record = normalizeVariantRecord(this.host.variants.get(accountID), this.host.posts);
			const current = record[post.key];
			const currentMediaIDs = current?.mediaInherited === false ? current.mediaIds : post.mediaIds;
			if (
				!currentMediaIDs.includes(mediaID) &&
				currentMediaIDs.length >= this.host.composerMediaLimit
			) {
				const account = this.host.accounts.find((candidate) => candidate.id === accountID);
				this.aiMemeError = m.compose_ai_meme_remove_media({
					account: account
						? this.host.accountContextLabel(account)
						: m.compose_ai_this_destination()
				});
				return false;
			}
		}
		return true;
	};

	private attachAIMemeToTargets = async (
		mediaID: string,
		targetAccountIDs = this.aiMemeTargetAccountIDs,
		workspaceID = this.aiMemeWorkspaceID
	): Promise<boolean> => {
		if (!mediaID || !this.canAttachAIMemeToTargets(targetAccountIDs, workspaceID, mediaID))
			return false;
		const post = this.host.posts[0];
		if (!post) return false;
		const context = this.host.imagePreparationContext;
		const prepared = await this.host.prepareNewImageIds([mediaID], workspaceID);
		if (
			!prepared ||
			context !== this.host.imagePreparationContext ||
			!this.canAttachAIMemeToTargets(targetAccountIDs, workspaceID, prepared[0])
		)
			return false;
		mediaID = prepared[0];
		const nextVariants = new SvelteMap(this.host.variants);
		for (const accountID of targetAccountIDs) {
			const record = normalizeVariantRecord(nextVariants.get(accountID), this.host.posts);
			const current = record[post.key];
			const currentMediaIDs = current?.mediaInherited === false ? current.mediaIds : post.mediaIds;
			record[post.key] = {
				...current,
				mediaIds: [...new Set([...currentMediaIDs, mediaID])],
				mediaInherited: false
			};
			nextVariants.set(accountID, record);
		}
		this.host.variants = nextVariants;
		await this.host.hydrateMediaMetadata(this.host.selectedWorkspaceId, [mediaID], true);
		void this.host.generateMissingMediaAltText([mediaID], post.content);
		this.host.scheduleAutoSave();
		return true;
	};

	useAIMeme = async (candidate: AIMemeRecommendationCandidate): Promise<void> => {
		const generation = this.aiMemeRequestGeneration;
		const workspaceID = this.aiMemeWorkspaceID;
		const targetAccountIDs = [...this.aiMemeTargetAccountIDs];
		if (!this.canAttachAIMemeToTargets(targetAccountIDs, workspaceID)) return;
		const rendered = await renderMeme(this.aiMemeRecipe(candidate));
		if (
			generation !== this.aiMemeRequestGeneration ||
			workspaceID !== this.host.selectedWorkspaceId
		)
			return;
		if (!(await this.attachAIMemeToTargets(rendered.media.id, targetAccountIDs, workspaceID)))
			return;
		this.aiMemeCandidates = [];
		soundPreferences.play('success');
	};

	editAIMeme = (candidate: AIMemeRecommendationCandidate): void => {
		if (!this.canAttachAIMemeToTargets(this.aiMemeTargetAccountIDs, this.aiMemeWorkspaceID)) return;
		this.host.mediaPickerPostIndex = 0;
		this.host.mediaPickerInitialFiles = [];
		this.host.mediaPickerInitialMode = 'meme';
		this.mediaPickerMemeIdea = this.host.posts[0]?.content.trim() ?? '';
		this.mediaPickerMemeCandidate = candidate.suggestion;
		this.mediaPickerMemePreview = candidate.previewUrl ?? '';
		this.mediaPickerMemeTargetAccountIDs = [...this.aiMemeTargetAccountIDs];
		this.mediaPickerMemeRequestGeneration = this.aiMemeRequestGeneration;
		this.host.mediaPickerOpen = true;
	};

	/** Attaches a meme confirmed in the media picker to the destinations it was recommended for. */
	confirmPickerMeme = async (ids: string[]): Promise<boolean> => {
		let attached = false;
		if (this.mediaPickerMemeRequestGeneration === this.aiMemeRequestGeneration) {
			for (const mediaID of ids) {
				attached =
					(await this.attachAIMemeToTargets(
						mediaID,
						this.mediaPickerMemeTargetAccountIDs,
						this.host.selectedWorkspaceId
					)) || attached;
			}
		}
		if (!attached) return false;
		this.mediaPickerMemeIdea = '';
		this.mediaPickerMemeCandidate = undefined;
		this.mediaPickerMemePreview = '';
		this.mediaPickerMemeTargetAccountIDs = [];
		this.aiMemeCandidates = [];
		return true;
	};

	/** Returns the media picker to plain uploads before it opens for another purpose. */
	clearPickerMeme = () => {
		this.mediaPickerMemeIdea = '';
		this.mediaPickerMemeCandidate = undefined;
		this.mediaPickerMemePreview = '';
	};

	/** Saves the reviewed text for a destination and drops its AI media requirement. */
	saveRequirementWithoutMedia = () => {
		if (!this.host.posts[0]) return;
		const accountId = this.requirementReviewId;
		this.host.handleVariantChange(accountId, 0, this.requirementReviewText);
		const next = { ...this.aiAttachmentRequirements };
		delete next[accountId];
		this.aiAttachmentRequirements = next;
		const profiles = { ...this.host.requestedOutputProfiles };
		delete profiles[accountId];
		this.host.requestedOutputProfiles = profiles;
		this.host.formatLockedByAccount = { ...this.host.formatLockedByAccount, [accountId]: false };
		this.host.validationIssues = [];
		this.aiAppliedStrategies = this.aiAppliedStrategies.map((strategy) =>
			strategy.account_id === accountId
				? { ...strategy, media: { treatment: 'none', role: 'none', brief: '' } }
				: strategy
		);
		this.requirementReviewId = '';
		this.host.scheduleCapabilityResolve();
		this.host.scheduleAutoSave();
	};

	restoreIdea = () => {
		if (!this.generationUndo) return;
		this.restoreAIComposerCheckpoint(this.generationUndo);
		this.generationUndo = null;
		this.latestGenerationUndo = null;
	};

	undoLatestGenerationApply = () => {
		if (!this.latestGenerationUndo) return;
		const restoresOriginalIdea = this.latestGenerationUndo === this.generationUndo;
		this.restoreAIComposerCheckpoint(this.latestGenerationUndo);
		this.latestGenerationUndo = null;
		if (restoresOriginalIdea) this.generationUndo = null;
	};

	convertGeneratedThreadToPost = (): void => {
		if (!this.generationUndo || this.host.posts.length < 2) return;
		if (this.host.posts.slice(1).some((post) => post.poll)) {
			this.host.error = m.compose_poll_join_conflict();
			return;
		}
		const source = this.host.posts[0];
		let joinedSource: PostItem;
		const nextVariants = new SvelteMap<string, Record<string, VariantPost>>();
		try {
			const joined = joinPostText(
				this.host.posts.map((post) => ({ body: post.content, mentions: post.mentions?.spans }))
			);
			joinedSource = {
				...source,
				content: joined.body,
				mentions:
					joined.mentions === undefined ? undefined : { version: 1, spans: joined.mentions },
				mediaIds: [...new Set(this.host.posts.flatMap((post) => post.mediaIds))]
			};
			for (const [accountID, record] of this.host.variants.entries()) {
				const values = this.host.posts.map(
					(post) =>
						record[post.key] ?? {
							content: post.content,
							mentions: post.mentions,
							mediaIds: post.mediaIds,
							contentInherited: true,
							mediaInherited: true
						}
				);
				const projected = joinPostText(
					values.map((value, index) => ({
						body: value.contentInherited ? this.host.posts[index].content : value.content,
						mentions: (value.contentInherited ? this.host.posts[index].mentions : value.mentions)
							?.spans
					}))
				);
				nextVariants.set(accountID, {
					[joinedSource.key]: {
						content: projected.body,
						mentions:
							projected.mentions === undefined
								? undefined
								: { version: 1, spans: projected.mentions },
						mediaIds: [...new Set(values.flatMap((value) => value.mediaIds))],
						contentInherited: values.every((value) => value.contentInherited),
						mediaInherited: values.every((value) => value.mediaInherited)
					}
				});
			}
		} catch {
			this.host.error = m.editor_mention_limit();
			return;
		}
		this.host.posts = [joinedSource];
		this.host.variants = nextVariants;
		this.host.activePostIndex = 0;
		this.host.linkUrl = firstComposerURL(joinedSource.content);
		void this.host.resolveCapabilities();
		this.host.scheduleAutoSave();
	};

	/** Stops AI work and clears generation state that belongs to the previous Workspace. */
	resetForWorkspaceChange = () => {
		this.aiMemeRequestGeneration += 1;
		this.aiPendingResult = null;
		this.aiAppliedResult = null;
		this.aiAppliedStrategies = [];
		this.aiAttachmentRequirements = {};
		this.aiVoiceName = m.compose_ai_default_voice();
		this.aiVoiceProfileID = '';
		this.aiMemeCandidates = [];
		this.aiMemeTargetAccountIDs = [];
		this.aiMemeWorkspaceID = '';
		this.aiMemeError = '';
		this.generationUndo = null;
		this.latestGenerationUndo = null;
		this.postBuilderError = '';
	};

	/** Releases timers, requests, and the shared builder's apply callback when the composer unmounts. */
	dispose = () => {
		if (ideate.entry?.apply === this.modalApply && ideate.entry)
			ideate.entry = { ...ideate.entry, apply: undefined, onAccountsConnected: undefined };
	};

	constructor(host: AIBuilderHost) {
		this.host = host;
	}
}
