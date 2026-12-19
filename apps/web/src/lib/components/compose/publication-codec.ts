import { readLanguageSetting } from './youtube-languages';
import { z } from 'zod';
import { readMentionMetadata, type MentionMetadata } from '@openpost/platform-text/mentions';
import type { SocialAccount } from '#lib/api/client.ts';
import { supportsTextCards } from '#lib/text-cards.ts';
import { getPlatformKey } from '#lib/utils.ts';
import {
	AI_BUILD_METADATA_KEY,
	aiBuildMetadataSchema,
	attachmentRequirementSchema,
	type AIPlatformStrategy,
	type AttachmentRequirement
} from './ai-build-metadata';
import type {
	Capability,
	ComposerRenditionSegment,
	ProviderSettings,
	ProviderSettingValue,
	Publication,
	ResolvedAccountCapabilityWithReadiness
} from './composer-host';
import { firstComposerURL } from './composer-links';
import type { PostItem, VariantPost } from './draft-utils';
import { trackedLinksForSave } from './tracked-links';
import {
	buildPublicationPayload,
	parseComposerSettingOptionalString,
	type ComposerModeKey,
	type ComposerPublicationPayload,
	type ComposerSettings,
	type ComposerSettingValue,
	type PublicationMediaInput,
	type PublicationMediaPayload,
	type ResolvedComposerTarget
} from './modes';

export type CaptionMentionsEntry = {
	field: string;
	body: string;
	mentions: MentionMetadata;
};

const captionMentionsSchema = z.object({
	field: z.enum(['description', 'video_description']),
	body: z.string(),
	mentions: z.unknown()
});

export function nativeDescriptionKeyForProvider(
	platform: string,
	previewFormat: string
): 'description' | 'video_description' | undefined {
	const provider = getPlatformKey(platform);
	if (provider === 'youtube' || provider === 'peertube') return 'description';
	if (provider === 'facebook' && (previewFormat === 'video' || previewFormat === 'reel')) {
		return 'video_description';
	}
	return undefined;
}

export function parseComposerSettingValue(value: ProviderSettingValue): ComposerSettingValue {
	if (value === null) return null;
	if (String(value) === value) return String(value);
	if (Number.isFinite(value)) return Number(value);
	if (Boolean(value) === value) return Boolean(value);
	if (Array.isArray(value)) {
		if (value.every((item) => String(item) === item)) return value.map(String);
		if (value.every(Number.isFinite)) return value.map(Number);
		if (value.every((item) => Boolean(item) === item)) return value.map(Boolean);
	}
	return '';
}

export function parseComposerSettingsRecord(values: ProviderSettings): ComposerSettings {
	return Object.fromEntries(
		Object.entries(values).map(([key, value]) => [
			key,
			readLanguageSetting(key, value) ?? parseComposerSettingValue(value)
		])
	);
}

export interface HydrateCanonicalPublicationInput {
	publication: Pick<
		Publication,
		| 'id'
		| 'revision'
		| 'review_state'
		| 'repost_override'
		| 'social_set_id'
		| 'source_url'
		| 'metadata'
		| 'segments'
		| 'renditions'
	>;
	posts: PostItem[];
	existingVariants: ReadonlyMap<string, Record<string, VariantPost>>;
	mediaAltTexts: ReadonlyMap<string, string>;
}

export interface HydratedCanonicalPublication {
	publicationId: string;
	revision: number;
	reviewState: string;
	repostOverride: NonNullable<Publication['repost_override']>;
	aiAppliedStrategies: AIPlatformStrategy[];
	aiAttachmentRequirements: Record<string, AttachmentRequirement>;
	selectedSocialSetId: string;
	requestedOutputProfiles: Record<string, string>;
	formatLockedByAccount: Record<string, boolean>;
	scheduleOverridesByAccount: Record<string, string>;
	linkUrl: string;
	captionMentionsByAccount: Record<string, CaptionMentionsEntry | null>;
	settingsByAccount: Record<string, ComposerSettings>;
	variants: Map<string, Record<string, VariantPost>>;
	segmentSettingsByPost: Record<string, Record<string, ComposerSettings>>;
	mediaSettingsByAccount: Record<string, Record<string, ComposerSettings>>;
}

export function hydrateCanonicalPublication(
	input: HydrateCanonicalPublicationInput
): HydratedCanonicalPublication {
	const { publication, posts, existingVariants, mediaAltTexts } = input;
	const renditions = publication.renditions ?? [];

	const builderMetadata = aiBuildMetadataSchema.safeParse(
		publication.metadata?.[AI_BUILD_METADATA_KEY]
	);
	const aiAppliedStrategies = builderMetadata.success ? builderMetadata.data.strategies : [];
	const aiAttachmentRequirements = Object.fromEntries(
		renditions.flatMap((rendition) => {
			const requirement = attachmentRequirementSchema.safeParse(
				rendition.segments?.[0]?.settings?.attachment_requirement
			);
			return requirement.success ? [[rendition.social_account_id, requirement.data]] : [];
		})
	);
	const requestedOutputProfiles = Object.fromEntries(
		renditions
			.filter((rendition) => rendition.format_locked)
			.map((rendition) => [rendition.social_account_id, rendition.output_profile])
	);
	const formatLockedByAccount = Object.fromEntries(
		renditions.map((rendition) => [rendition.social_account_id, Boolean(rendition.format_locked)])
	);
	const scheduleOverridesByAccount = Object.fromEntries(
		renditions
			.filter((rendition) => Boolean(rendition.schedule_override))
			.map((rendition) => [rendition.social_account_id, rendition.schedule_override!])
	);
	const captionMentionsByAccount = Object.fromEntries(
		renditions.map((rendition) => {
			const parsed = captionMentionsSchema.safeParse(
				rendition.segments?.[0]?.settings?.caption_mentions
			);
			const caption = parsed.success ? parsed.data : undefined;
			const metadata = caption ? readMentionMetadata(caption.body, caption.mentions) : undefined;
			return [
				rendition.social_account_id,
				caption && metadata
					? { field: caption.field, body: caption.body, mentions: metadata }
					: null
			];
		})
	);
	const settingsByAccount = Object.fromEntries(
		renditions.map((rendition) => {
			const settings = parseComposerSettingsRecord(rendition.settings ?? {});
			if (supportsTextCards(rendition.platform) && settings.text_card === undefined) {
				settings.text_card = 'off';
			}
			return [rendition.social_account_id, settings];
		})
	);

	const canonicalSegments = [...(publication.segments ?? [])].sort(
		(left, right) => left.position - right.position
	);
	const hydratedVariants = new Map(existingVariants);
	for (const rendition of renditions) {
		const record: Record<string, VariantPost> = {};
		let hasOverride = false;
		for (const [index, post] of posts.entries()) {
			const canonical = canonicalSegments[index];
			const renditionSegment = canonical
				? (rendition.segments ?? []).find(
						(segment) => segment.publication_segment_id === canonical.id
					)
				: undefined;
			const legacyJoined =
				posts.length > 1 &&
				rendition.segments?.length === 1 &&
				!rendition.segments[0].source_overrides?.length;
			const joinedSource = (rendition.segments ?? [])
				.flatMap((segment) => segment.source_overrides ?? [])
				.find((source) => source.publication_segment_id === canonical?.id);
			const suppressLegacyContinuation =
				legacyJoined && index > 0 && rendition.segments?.[0]?.body_override !== undefined;
			const contentInherited = suppressLegacyContinuation
				? false
				: joinedSource
					? joinedSource.body_override === undefined
					: renditionSegment?.body_override === undefined;
			const suppressLegacyMedia =
				legacyJoined && index > 0 && rendition.segments?.[0]?.media_inherited === false;
			const mediaInherited = suppressLegacyMedia
				? false
				: (joinedSource?.media_inherited ?? renditionSegment?.media_inherited ?? true);
			if (!contentInherited || !mediaInherited) hasOverride = true;
			record[post.key] = {
				content: suppressLegacyContinuation
					? ''
					: contentInherited
						? post.content
						: (joinedSource?.body_override ??
							renditionSegment?.body_override ??
							renditionSegment?.body ??
							''),
				mediaIds: suppressLegacyMedia
					? []
					: mediaInherited
						? [...post.mediaIds]
						: joinedSource
							? (joinedSource.media ?? []).map((item) => item.media_id)
							: (renditionSegment?.media ?? []).map((item) => item.id),
				mentions: contentInherited
					? post.mentions
					: readMentionMetadata(
							joinedSource?.body_override ??
								renditionSegment?.body_override ??
								renditionSegment?.body ??
								'',
							joinedSource?.mentions ?? renditionSegment?.settings?.mentions
						),
				contentInherited,
				mediaInherited
			};
		}
		if (hasOverride) hydratedVariants.set(rendition.social_account_id, record);
		else hydratedVariants.delete(rendition.social_account_id);
	}

	const variantMediaIds = (accountId: string, postKey: string): string[] | null => {
		const variant = hydratedVariants.get(accountId)?.[postKey];
		return variant && !variant.mediaInherited ? variant.mediaIds : null;
	};

	const segmentSettingsByPost: Record<string, Record<string, ComposerSettings>> = {};
	const mediaSettingsByAccount: Record<string, Record<string, ComposerSettings>> = {};
	for (const rendition of renditions) {
		const hydratedSegmentIDs = new Set<string>();
		const renditionSegments = [...(rendition.segments ?? [])].sort(
			(left, right) => left.position - right.position
		);

		for (const [index, segment] of renditionSegments.entries()) {
			const canonicalIndex = canonicalSegments.findIndex(
				(candidate) => candidate.id === segment.publication_segment_id
			);
			const post = posts[canonicalIndex >= 0 ? canonicalIndex : index];
			if (!post) continue;
			if (hydratedSegmentIDs.has(segment.publication_segment_id)) {
				if (segment.body.trim()) {
					segmentSettingsByPost[post.key] = {
						...(segmentSettingsByPost[post.key] ?? {}),
						[rendition.social_account_id]: {
							...(segmentSettingsByPost[post.key]?.[rendition.social_account_id] ?? {}),
							first_comment: segment.body
						}
					};
				}
				continue;
			}
			hydratedSegmentIDs.add(segment.publication_segment_id);
			segmentSettingsByPost[post.key] = {
				...(segmentSettingsByPost[post.key] ?? {}),
				[rendition.social_account_id]: parseComposerSettingsRecord(segment.settings ?? {})
			};
			for (const media of segment.media ?? []) {
				const mediaSettings = parseComposerSettingsRecord(media.settings ?? {});
				if (
					posts.some((source) =>
						variantMediaIds(rendition.social_account_id, source.key)?.includes(media.id)
					) ||
					(media.alt_text ?? '') !== (mediaAltTexts.get(media.id) ?? '')
				) {
					mediaSettings.alt_text = media.alt_text ?? '';
				}
				if (media.thumbnail_timestamp_ms) {
					mediaSettings.thumbnail_timestamp_ms = media.thumbnail_timestamp_ms;
				}
				if (Object.keys(mediaSettings).length > 0) {
					mediaSettingsByAccount[media.id] = {
						...(mediaSettingsByAccount[media.id] ?? {}),
						[rendition.social_account_id]: mediaSettings
					};
				}
			}
		}
	}

	return {
		publicationId: publication.id,
		revision: publication.revision,
		reviewState: publication.review_state ?? '',
		repostOverride: publication.repost_override ?? { mode: 'inherit' },
		aiAppliedStrategies,
		aiAttachmentRequirements,
		selectedSocialSetId: publication.social_set_id ?? '',
		requestedOutputProfiles,
		formatLockedByAccount,
		scheduleOverridesByAccount,
		linkUrl: firstComposerURL(posts[0]?.content ?? '') || publication.source_url || '',
		captionMentionsByAccount,
		settingsByAccount,
		variants: hydratedVariants,
		segmentSettingsByPost,
		mediaSettingsByAccount
	};
}

export type ComposerCodecAccount = Pick<
	SocialAccount,
	'id' | 'platform' | 'account_username' | 'publishing_backend'
>;

export type ComposerCodecCapability = Pick<
	ResolvedAccountCapabilityWithReadiness,
	| 'provider'
	| 'profile'
	| 'output_profile'
	| 'segment_strategy'
	| 'capability_revision'
	| 'compatible'
	| 'settings'
>;

export interface BuildComposerPublicationPayloadInput<
	TAccount extends ComposerCodecAccount = SocialAccount
> {
	targetPublicationID: string;
	mode: ComposerModeKey;
	workspaceId: string;
	selectedAccounts: TAccount[];
	posts: PostItem[];
	linkUrl: string;
	scheduledAt?: string;
	socialSetId: string;
	requestedOutputProfiles: Record<string, string>;
	formatLockedByAccount: Record<string, boolean>;
	scheduleOverridesByAccount: Record<string, string>;
	settingsByAccount: Record<string, ComposerSettings>;
	segmentSettingsByPost: Record<string, Record<string, ComposerSettings>>;
	mediaSettingsByAccount: Record<string, Record<string, ComposerSettings>>;
	captionMentionsByAccount: Record<string, CaptionMentionsEntry | null>;
	variants: ReadonlyMap<string, Record<string, VariantPost>>;
	capabilities: Capability[];
	resolvedCapabilities: Record<string, ComposerCodecCapability>;
	mediaMimeTypes: ReadonlyMap<string, string>;
	mediaAltTexts: ReadonlyMap<string, string>;
	aiAppliedStrategies: AIPlatformStrategy[];
	aiAttachmentRequirements: Record<string, AttachmentRequirement>;
	settingsForAccount: (account: TAccount) => ComposerSettings;
	getVariantContent: (accountId: string, postKey: string) => string | null;
	getVariantMediaIds: (accountId: string, postKey: string) => string[] | null;
	nativeDescriptionKey: (account: TAccount) => string | undefined;
	joinedDescriptionKey: (account: TAccount) => string | undefined;
	authoredJoinedBody: (account: TAccount) => string;
}

export function buildComposerPublicationPayload<
	TAccount extends ComposerCodecAccount = SocialAccount
>(input: BuildComposerPublicationPayloadInput<TAccount>): ComposerPublicationPayload {
	const {
		targetPublicationID,
		mode,
		workspaceId,
		selectedAccounts,
		posts,
		linkUrl,
		scheduledAt,
		socialSetId,
		requestedOutputProfiles,
		formatLockedByAccount,
		scheduleOverridesByAccount,
		settingsByAccount,
		segmentSettingsByPost,
		mediaSettingsByAccount,
		captionMentionsByAccount,
		variants,
		capabilities,
		resolvedCapabilities,
		mediaMimeTypes,
		mediaAltTexts,
		aiAppliedStrategies,
		aiAttachmentRequirements,
		settingsForAccount,
		getVariantContent,
		getVariantMediaIds,
		nativeDescriptionKey,
		joinedDescriptionKey,
		authoredJoinedBody
	} = input;

	const publicationMedia = (mediaIDs: string[]): PublicationMediaInput[] =>
		mediaIDs.map((id) => ({
			id,
			mimeType: mediaMimeTypes.get(id) ?? 'application/octet-stream',
			altText: mediaAltTexts.get(id),
			settingsByAccount: Object.fromEntries(
				selectedAccounts.map((account) => [
					account.id,
					{ ...(mediaSettingsByAccount[id]?.[account.id] ?? {}) }
				])
			)
		}));

	const providerSettingKeys = (provider: string): string[] =>
		capabilities
			.filter((capability) => capability.provider === provider)
			.flatMap((capability) => (capability.settings ?? []).map((setting) => setting.key));

	const payload = buildPublicationPayload({
		mode,
		workspaceId,
		accounts: selectedAccounts.map((account) => ({
			id: account.id,
			platform: account.platform,
			account_username: account.account_username,
			publishing_backend: account.publishing_backend
		})),
		fields: {
			postText: posts[0]?.content ?? '',
			linkUrl
		},
		media: publicationMedia(posts[0]?.mediaIds ?? []),
		segments: posts.map((post, index) => ({
			id: `legacy-segment:${targetPublicationID}:${index}`,
			content: post.content,
			mentions: post.mentions,
			poll: post.poll,
			link: post.link,
			trackedLinks: trackedLinksForSave(
				post.trackedLinks,
				selectedAccounts.map((account) => account.id),
				(accountId) => getVariantContent(accountId, post.key) ?? post.content
			),
			url: index === 0 ? linkUrl : '',
			media: publicationMedia(post.mediaIds),
			settingsByAccount: segmentSettingsByPost[post.key] ?? {}
		})),
		scheduledAt,
		settingsByAccount: Object.fromEntries(
			selectedAccounts.map((account) => [account.id, settingsForAccount(account)])
		),
		socialSetId,
		requestedOutputProfiles,
		formatLockedByAccount,
		scheduleOverridesByAccount,
		resolvedByAccount: Object.fromEntries(
			Object.entries(resolvedCapabilities).map(([accountID, capability]) => [
				accountID,
				{
					profile: capability.profile,
					outputProfile: capability.output_profile,
					segmentStrategy: capability.segment_strategy,
					revision: capability.capability_revision,
					compatible: capability.compatible,
					settingKeys: (capability.settings ?? []).map((setting) => setting.key),
					providerSettingKeys: providerSettingKeys(capability.provider)
				} satisfies ResolvedComposerTarget
			])
		)
	});

	for (const rendition of payload.renditions) {
		const source = variants.get(rendition.social_account_id);
		if (!source) continue;
		const strategy = resolvedCapabilities[rendition.social_account_id]?.segment_strategy;
		rendition.segments = rendition.segments.map((segment, index) => {
			const joinsSegments = index === 0 && posts.length > 1 && strategy === 'join';
			if (index > 0 && posts.length > 1 && strategy === 'join') return segment;
			const sourcePosts = joinsSegments ? posts : posts[index] ? [posts[index]] : [];
			if (sourcePosts.length === 0) return segment;
			const sourceVariants = sourcePosts.map((post) => source[post.key]).filter(Boolean);
			if (sourceVariants.length === 0) return segment;
			const contentInherited = sourceVariants.every((variant) => variant.contentInherited);
			const mediaInherited = sourceVariants.every((variant) => variant.mediaInherited);
			const body = sourcePosts
				.map((post) => getVariantContent(rendition.social_account_id, post.key) ?? post.content)
				.map((value) => (joinsSegments ? value.trim() : value))
				.filter(Boolean)
				.join(joinsSegments ? '\n\n' : '');
			const mediaIds = sourcePosts.flatMap(
				(post) => getVariantMediaIds(rendition.social_account_id, post.key) ?? post.mediaIds
			);

			const media = publicationMedia(mediaIds).map((item) => {
				const accountSettings = item.settingsByAccount?.[rendition.social_account_id] ?? {};
				const altText =
					String(accountSettings.alt_text) === accountSettings.alt_text
						? String(accountSettings.alt_text).trim()
						: item.altText;
				const settings = { ...accountSettings };
				delete settings.alt_text;
				const nextMedia: PublicationMediaPayload = {
					media_id: item.id,
					role: item.role || 'attachment'
				};
				if (altText !== undefined) nextMedia.alt_text = altText;
				if (Object.keys(settings).length > 0) nextMedia.settings = settings;
				return nextMedia;
			});
			const renditionSegment: ComposerRenditionSegment = {
				...segment,
				body,
				media_inherited: mediaInherited,
				media: mediaInherited ? segment.media : media
			};
			if (joinsSegments) {
				renditionSegment.source_overrides = sourcePosts.map((post, sourceIndex) => {
					const variant = source[post.key];
					const sourceMedia = publicationMedia(
						getVariantMediaIds(rendition.social_account_id, post.key) ?? post.mediaIds
					);
					const override: NonNullable<ComposerRenditionSegment['source_overrides']>[number] = {
						publication_segment_id: payload.segments[sourceIndex].id,
						media_inherited: variant?.mediaInherited ?? true,
						media: sourceMedia.map(
							(item) =>
								media.find((candidate) => candidate.media_id === item.id) ?? {
									media_id: item.id,
									role: item.role || 'attachment'
								}
						)
					};
					if (variant && !variant.contentInherited) {
						override.body_override = variant.content;
						override.mentions = variant.mentions;
					}
					return override;
				});
			}
			if (!contentInherited) {
				renditionSegment.body_override = body;
				if (!joinsSegments && sourcePosts[0]) {
					const metadata = source[sourcePosts[0].key]?.mentions;
					renditionSegment.settings = { ...renditionSegment.settings };
					delete renditionSegment.settings.mentions;
					if (metadata) renditionSegment.settings.mentions = metadata;
				}
			}
			return renditionSegment;
		});
		const first = rendition.segments[0];
		if (first) {
			rendition.body = first.body;
			rendition.media = first.media.map(({ media_id, role }) => ({ media_id, role }));
		}
	}

	for (const rendition of payload.renditions) {
		const account = selectedAccounts.find((item) => item.id === rendition.social_account_id);
		if (!account || nativeDescriptionKey(account) !== 'description') continue;
		const explicit = parseComposerSettingOptionalString(settingsByAccount[account.id]?.description);
		const body = joinedDescriptionKey(account)
			? authoredJoinedBody(account)
			: posts[0]
				? (getVariantContent(account.id, posts[0].key) ?? posts[0].content)
				: '';
		const description =
			explicit !== undefined && (explicit || captionMentionsByAccount[account.id])
				? explicit
				: body;
		rendition.description = description;
		if (rendition.segments[0]) rendition.segments[0].description = description;
	}

	for (const rendition of payload.renditions) {
		const first = rendition.segments?.[0];
		if (!first) continue;
		const settings: typeof first.settings = {
			...first.settings,
			caption_mentions: captionMentionsByAccount[rendition.social_account_id] ?? null
		};
		delete settings.attachment_requirement;
		const requirement = aiAttachmentRequirements[rendition.social_account_id];
		if (requirement) settings.attachment_requirement = requirement;
		first.settings = settings;
	}

	if (aiAppliedStrategies.length > 0) {
		payload.metadata[AI_BUILD_METADATA_KEY] = {
			version: 1,
			strategies: aiAppliedStrategies
		};
	}

	return payload;
}
