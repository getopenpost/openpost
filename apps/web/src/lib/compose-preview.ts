import { z } from 'zod';
import { firstComposerURL } from '#lib/components/compose/composer-links.ts';
import {
	appendsLinkToTextPreview,
	prefersInlineURLForLinkCard
} from '#lib/components/compose/links.ts';
import { pollDurationLabel } from '#lib/components/compose/polls.ts';
import {
	createPreviewModel,
	normalizePreviewPlatform,
	supportsPreviewFormat,
	type PreviewBusinessPost,
	type PreviewCard,
	type PreviewFormat,
	type PreviewMedia,
	type PreviewMentionRange,
	type PreviewModel,
	type PreviewPoll,
	type PreviewSegment
} from '@openpost/social-preview/model';
import { richTextTokens } from '@openpost/social-preview/rich-text';
import {
	readMentionMetadata,
	validTextMentions,
	type TextMention
} from '@openpost/platform-text/mentions';
import type { SocialAccount } from '#lib/api/client.ts';
import { getAuthenticatedMediaByID } from '#lib/media-url.ts';
import { getPlatformName } from '#lib/utils.ts';
import type {
	ComposerModeKey,
	ComposerSettings,
	ComposerSettingValue
} from '#lib/components/compose/modes.ts';

export interface ComposerPreviewMedia {
	id: string;
	mimeType?: string;
	altText?: string;
	poster?: string;
	durationLabel?: string;
	aspectRatio?: number;
	settings?: ComposerSettings;
}

export interface ComposerPreviewSegment {
	id: string;
	text: string;
	mentions?: PreviewMentionRange[];
	url?: string;
	media?: ComposerPreviewMedia[];
	settings?: ComposerSettings;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * Converts stored UTF-8 byte mention spans into UTF-16 code-unit ranges for
 * `PreviewSegment.mentions`, keeping offsets accurate around emoji and non-ASCII text.
 */
export function utf8MentionsToPreviewRanges(
	body: string,
	spans?: readonly TextMention[]
): PreviewMentionRange[] | undefined {
	if (!spans || spans.length === 0) return undefined;
	const valid = validTextMentions(body, spans);
	if (valid.length === 0) return undefined;
	const bytes = utf8Encoder.encode(body);
	let byteOffset = 0;
	let offset = 0;
	return valid.map((span) => {
		const start = offset + utf8Decoder.decode(bytes.subarray(byteOffset, span.start)).length;
		byteOffset = span.end;
		offset = start + span.text.length;
		return { start, end: offset };
	});
}

export interface ComposerPreviewInput {
	account: Pick<SocialAccount, 'platform' | 'account_username' | 'slug' | 'account_avatar_url'>;
	mode: ComposerModeKey;
	segments: ComposerPreviewSegment[];
	media?: ComposerPreviewMedia[];
	outputProfile?: string;
	segmentStrategy?: 'preserve' | 'join';
	destinationSettings?: ComposerSettings;
	title?: string;
	subtitle?: string;
	linkUrl?: string;
	location?: string;
	/** When the post goes out, shown where the network shows its timestamp. */
	createdAtLabel?: string;
	/** Where a file is read from, for readers without a signed-in session. */
	mediaURL?: (mediaID: string) => string;
}

/**
 * Editor highlight ranges for the links, tags and mentions a network turns into
 * links, so inline preview editing colours them like the published post.
 */
export function previewTextHighlighter(platform: string) {
	const key = normalizePreviewPlatform(platform);
	return (text: string) =>
		richTextTokens(text, key)
			.filter((token) => token.kind !== 'text')
			.map((token) => ({
				start: token.start,
				end: token.end,
				class: `rt-entity rt-${token.kind}`
			}));
}

/** Open Graph metadata for one linked page, as the link preview endpoint returns it. */
export interface LinkMetadata {
	title?: string;
	description?: string;
	image_url?: string;
	site_name?: string;
}

/** The pages whose metadata a preview's link cards can show. */
export function previewCardURLs(model: PreviewModel): string[] {
	const urls = [model.card, ...model.segments.map((segment) => segment.card)]
		.filter((card) => card?.kind === 'link' && card.url)
		.map((card) => card!.url!);
	return [...new Set(urls)];
}

/**
 * Fills link cards from the linked page, as the networks (or OpenPost, for
 * Bluesky) read it when the post goes out. A title or description set on the
 * variant still wins.
 */
export function withLinkMetadata(
	model: PreviewModel,
	metadata: ReadonlyMap<string, LinkMetadata>
): PreviewModel {
	if (metadata.size === 0) return model;
	const fill = (card: PreviewCard | undefined): PreviewCard | undefined => {
		const page = card?.kind === 'link' && card.url ? metadata.get(card.url) : undefined;
		if (!card || !page) return card;
		const fallbackTitle = card.title === card.domain || card.title === 'Shared link';
		return {
			...card,
			title: (fallbackTitle && page.title) || card.title,
			description: card.description || page.description || undefined,
			imageUrl: card.imageUrl || page.image_url || undefined,
			siteName: card.siteName || page.site_name || undefined
		};
	};
	return {
		...model,
		card: fill(model.card),
		segments: model.segments.map((segment) =>
			segment.card ? { ...segment, card: fill(segment.card) } : segment
		)
	};
}

const coverFrameMilliseconds = z
	.union([z.number(), z.string().trim().min(1).transform(Number)])
	.pipe(z.number().finite().nonnegative());

interface MediaPreviewContext {
	platform: PreviewModel['platform'];
	outputProfile: string;
	settings: ComposerSettings;
	mediaURL: (mediaID: string) => string;
}

export function buildComposerPreview(input: ComposerPreviewInput): PreviewModel {
	const platform = normalizePreviewPlatform(input.account.platform);
	const destinationSettings = input.destinationSettings ?? {};
	const firstSegment = input.segments[0];
	const mergedSettings = {
		...destinationSettings,
		...(firstSegment?.settings ?? {})
	};
	const normalizedSegments = previewSources(input);
	const mediaContext = {
		platform,
		outputProfile: input.outputProfile ?? '',
		mediaURL: input.mediaURL ?? getAuthenticatedMediaByID
	};
	const previewSegments = normalizedSegments.map((segment) =>
		previewSegment(segment, {
			...mediaContext,
			settings: { ...destinationSettings, ...segment.settings }
		})
	);
	const media =
		previewSegments[0]?.media ??
		(input.media ?? []).map((item) =>
			previewMedia(item, { ...mediaContext, settings: mergedSettings })
		);
	const format = previewFormat(platform, input.mode, media, input.outputProfile);
	return createPreviewModel({
		platform,
		format: threadFormat(format, platform, previewSegments.length),
		identity: previewIdentity(input.account, platform),
		segments: previewSegments,
		media,
		poll: previewPoll(mergedSettings),
		card: previewCard(
			platform,
			mergedSettings,
			normalizedSegments[0]?.url ??
				(firstComposerURL(normalizedSegments[0]?.text ?? '') || input.linkUrl)
		),
		contentWarning: previewWarning(mergedSettings),
		visibility: parseSettingText(mergedSettings, 'visibility') || undefined,
		location:
			input.location ||
			parseSettingText(mergedSettings, 'location_name') ||
			parseSettingText(mergedSettings, 'location'),
		...previewTitles(input, platform, mergedSettings),
		business: platform === 'googlebusiness' ? previewBusinessPost(mergedSettings) : undefined,
		createdAtLabel: input.createdAtLabel
	});
}

/** A preserved multi-post thread must not collapse to its first post. */
function threadFormat(
	format: PreviewFormat,
	platform: PreviewModel['platform'],
	posts: number
): PreviewFormat {
	if (format !== 'post' || posts < 2 || platform === 'unsupported') return format;
	return supportsPreviewFormat(platform, 'thread') ? 'thread' : format;
}

function previewIdentity(
	account: ComposerPreviewInput['account'],
	platform: PreviewModel['platform']
) {
	return {
		displayName: account.account_username || getPlatformName(account.platform),
		handle: account.account_username || account.slug || platform,
		avatarUrl: account.account_avatar_url || undefined
	};
}

function previewSources(input: ComposerPreviewInput) {
	const segmentsWithMentions = input.segments.map((segment) => ({
		...segment,
		mentions:
			segment.mentions ??
			utf8MentionsToPreviewRanges(
				segment.text,
				readMentionMetadata(segment.text, segment.settings?.mentions)?.spans
			)
	}));
	const sourceSegments =
		input.segmentStrategy === 'join' && segmentsWithMentions.length > 1
			? [joinPreviewSegments(segmentsWithMentions)]
			: segmentsWithMentions;
	return sourceSegments.map((segment) => ({
		...segment,
		media: input.segmentStrategy === 'join' ? uniqueMedia(segment.media ?? []) : segment.media
	}));
}

function joinPreviewSegments(
	segmentsWithMentions: ComposerPreviewSegment[]
): ComposerPreviewSegment {
	const parts: string[] = [];
	const joinedMentions: PreviewMentionRange[] = [];
	let offset = 0;
	for (const segment of segmentsWithMentions) {
		const trimmed = segment.text.trim();
		if (!trimmed) continue;
		const leadTrim = segment.text.length - segment.text.trimStart().length;
		if (parts.length > 0) offset += 2;
		for (const mention of segment.mentions ?? []) {
			const start = mention.start - leadTrim;
			const end = mention.end - leadTrim;
			if (start >= 0 && end > start && end <= trimmed.length) {
				joinedMentions.push({
					start: offset + start,
					end: offset + end
				});
			}
		}
		parts.push(trimmed);
		offset += trimmed.length;
	}
	return {
		...segmentsWithMentions[0],
		text: parts.join('\n\n'),
		mentions: joinedMentions.length > 0 ? joinedMentions : undefined,
		media: segmentsWithMentions.flatMap((segment) => segment.media ?? [])
	};
}

function previewTitles(
	input: ComposerPreviewInput,
	platform: PreviewModel['platform'],
	mergedSettings: ComposerSettings
) {
	const title =
		input.title ||
		parseSettingText(mergedSettings, 'title') ||
		parseSettingText(mergedSettings, 'video_title') ||
		parseSettingText(mergedSettings, 'document_title') ||
		parseSettingText(mergedSettings, 'pin_title') ||
		parseSettingText(mergedSettings, 'event_title');
	const subtitle =
		input.subtitle ||
		(platform === 'facebook' && parseSettingText(mergedSettings, 'video_description')) ||
		parseSettingText(mergedSettings, 'description') ||
		parseSettingText(mergedSettings, 'video_description') ||
		parseSettingText(mergedSettings, 'community');

	return { title, subtitle };
}

function previewSegment(
	segment: ComposerPreviewSegment,
	context: MediaPreviewContext
): PreviewSegment {
	const { platform, settings } = context;
	const text = deliveryPreviewText(platform, segment.text, settings, segment.media?.length ?? 0);
	const trim = text === segment.text ? 0 : segment.text.length - segment.text.trimStart().length;
	return {
		id: segment.id,
		text,
		mentions: trim
			? segment.mentions?.map(({ start, end }) => ({ start: start - trim, end: end - trim }))
			: segment.mentions,
		media: segment.media?.map((item) => previewMedia(item, context)),
		poll: previewPoll(settings),
		card: previewCard(
			platform,
			settings,
			segment.url ?? (firstComposerURL(segment.text) || undefined)
		),
		contentWarning: previewWarning(settings)
	};
}

const previewFormats: PreviewFormat[] = [
	'post',
	'photo',
	'thread',
	'story',
	'reel',
	'short',
	'video',
	'document'
];

function previewFormat(
	platform: PreviewModel['platform'],
	mode: ComposerModeKey,
	media: PreviewMedia[] = [],
	outputProfile = ''
): PreviewFormat {
	const profileSuffix = outputProfile.trim().toLowerCase().split('.').at(-1);
	const explicit = previewFormats.find((format) => format === profileSuffix);
	if (explicit) return explicit;
	if (['feed', 'carousel', 'multi_image', 'article'].includes(profileSuffix ?? '')) return 'post';
	if (mode === 'thread' && !outputProfile) return 'thread';
	if (platform === 'youtube' || platform === 'peertube') return 'video';
	if (platform === 'linkedin' && media.some((item) => item.kind === 'document')) return 'document';
	if (platform === 'tiktok' && media.length > 0 && media.every((item) => item.kind === 'image')) {
		return 'photo';
	}
	if (media.some((item) => item.kind === 'video')) return 'video';
	if (platform === 'pinterest') return 'photo';
	return 'post';
}

function uniqueMedia(items: ComposerPreviewMedia[]): ComposerPreviewMedia[] {
	const seen = new Set<string>();
	return items.filter((item) => {
		if (seen.has(item.id)) return false;
		seen.add(item.id);
		return true;
	});
}

function previewMedia(item: ComposerPreviewMedia, context: MediaPreviewContext): PreviewMedia {
	const mimeType = item.mimeType ?? '';
	const cover = previewCover({
		...context,
		settings: { ...context.settings, ...item.settings }
	});
	return {
		id: item.id,
		kind: mimeType.startsWith('video/')
			? 'video'
			: mimeType === 'application/pdf'
				? 'document'
				: 'image',
		src: context.mediaURL(item.id),
		alt: item.altText,
		poster: cover.poster || (cover.previewFrameSeconds === undefined ? item.poster : undefined),
		previewFrameSeconds: cover.previewFrameSeconds,
		focalPoint:
			context.platform === 'mastodon'
				? previewFocalPoint(parseSettingText(item.settings ?? {}, 'focal_point'))
				: undefined,
		durationLabel: item.durationLabel,
		aspectRatio: item.aspectRatio
	};
}

function previewCover(
	context: MediaPreviewContext
): Pick<PreviewMedia, 'poster' | 'previewFrameSeconds'> {
	let coverKey = '';
	let frameKey = '';
	switch (context.platform) {
		case 'youtube':
		case 'peertube':
		case 'facebook':
			coverKey = 'thumbnail_media_id';
			break;
		case 'instagram':
			if (context.outputProfile.trim().toLowerCase().endsWith('.carousel')) return {};
			coverKey = 'cover_media_id';
			frameKey = 'thumbnail_timestamp_ms';
			break;
		case 'pinterest':
			coverKey = 'cover_media_id';
			break;
		case 'tiktok':
			frameKey = 'cover_timestamp_ms';
			break;
		default:
			return {};
	}
	const coverID = coverKey ? parseSettingText(context.settings, coverKey) : '';
	if (coverID)
		return {
			poster: /^https?:\/\//u.test(coverID) ? coverID : context.mediaURL(coverID)
		};
	const frame = coverFrameMilliseconds.safeParse(context.settings[frameKey]);
	return frame.success ? { previewFrameSeconds: frame.data / 1000 } : {};
}

function previewFocalPoint(value: string): PreviewMedia['focalPoint'] {
	const parts = value.split(',');
	if (parts.some((part) => !part.trim())) return undefined;
	const coordinates = parts.map(Number);
	if (
		coordinates.length !== 2 ||
		coordinates.some((value) => !Number.isFinite(value) || Math.abs(value) > 1)
	)
		return undefined;
	return { x: coordinates[0], y: coordinates[1] };
}

function previewPoll(settings: ComposerSettings): PreviewPoll | undefined {
	const options = parseSeparatedValues(settings.poll_options);
	if (options.length < 2) return undefined;
	const duration =
		pollDurationLabelForEnum(parseSettingText(settings, 'poll_duration')) ||
		parseDurationLabel(settings.poll_duration_minutes, 'minute') ||
		parseDurationLabel(settings.poll_expires_in_seconds, 'second');
	return {
		options,
		question: parseSettingText(settings, 'poll_question') || undefined,
		durationLabel: duration || undefined,
		allowMultiple: settingBoolean(settings, 'poll_multiple')
	};
}

function deliveryPreviewText(
	platform: PreviewModel['platform'],
	text: string,
	settings: ComposerSettings,
	mediaCount: number
): string {
	if (mediaCount || !appendsLinkToTextPreview(platform)) return text;
	const uri = parseSettingText(settings, 'url') || parseSettingText(settings, 'link_url');
	return uri && !text.includes(uri) ? [text.trim(), uri].filter(Boolean).join('\n') : text;
}

function previewCard(
	platform: PreviewModel['platform'],
	settings: ComposerSettings,
	fallbackURL?: string
): PreviewCard | undefined {
	const quoteURL = parseSettingText(settings, 'quote_url');
	if (quoteURL) {
		return {
			kind: 'quote',
			title: 'Quoted post',
			description: quoteURL,
			domain: safeDomain(quoteURL)
		};
	}
	const url =
		(prefersInlineURLForLinkCard(platform) ? fallbackURL : undefined) ||
		parseSettingText(settings, 'url') ||
		parseSettingText(settings, 'link_url') ||
		parseSettingText(settings, 'destination_link') ||
		fallbackURL?.trim() ||
		'';
	if (!url) return undefined;
	return {
		kind: 'link',
		url,
		title:
			(platform === 'linkedin'
				? parseSettingText(settings, 'article_title')
				: parseSettingText(settings, 'link_title')) ||
			safeDomain(url) ||
			'Shared link',
		description:
			(platform === 'linkedin'
				? parseSettingText(settings, 'article_description')
				: parseSettingText(settings, 'link_description')) || undefined,
		domain: safeDomain(url),
		imageUrl:
			parseSettingText(settings, 'link_image_url') ||
			parseSettingText(settings, 'thumbnail_url') ||
			undefined
	};
}

function previewWarning(settings: ComposerSettings): string | undefined {
	return (
		parseSettingText(settings, 'spoiler_text') ||
		(settingBoolean(settings, 'spoiler') || settingBoolean(settings, 'sensitive')
			? 'Sensitive media'
			: undefined)
	);
}

function isBusinessAction(value: string): value is NonNullable<PreviewBusinessPost['action']> {
	return ['book', 'order', 'learn_more', 'call', 'sign_up', 'shop'].includes(value);
}

function previewBusinessPost(settings: ComposerSettings): PreviewBusinessPost {
	const topic = parseSettingText(settings, 'topic_type');
	const action = parseSettingText(settings, 'call_to_action');
	return {
		topic: topic === 'event' || topic === 'offer' ? topic : 'standard',
		startDate: parseSettingText(settings, 'event_start_date') || undefined,
		endDate: parseSettingText(settings, 'event_end_date') || undefined,
		startTime: parseSettingText(settings, 'event_start_time') || undefined,
		endTime: parseSettingText(settings, 'event_end_time') || undefined,
		action: topic !== 'offer' && isBusinessAction(action) ? action : undefined,
		actionUrl:
			topic !== 'offer' && action === 'call'
				? undefined
				: parseSettingText(settings, topic === 'offer' ? 'offer_redeem_url' : 'action_url') ||
					undefined,
		couponCode: parseSettingText(settings, 'offer_coupon_code') || undefined,
		terms: parseSettingText(settings, 'offer_terms') || undefined
	};
}

function parseSettingText(settings: ComposerSettings, key: string): string {
	const value = settings[key];
	return typeof value === 'string' ? value.trim() : '';
}

function settingBoolean(settings: ComposerSettings, key: string): boolean {
	return settings[key] === true || settings[key] === 'true';
}

function parseSeparatedValues(value: ComposerSettingValue | undefined): string[] {
	if (Array.isArray(value))
		return value
			.map(String)
			.map((item) => item.trim())
			.filter(Boolean);
	if (typeof value !== 'string') return [];
	return value
		.split('\n')
		.map((item) => item.trim())
		.filter(Boolean);
}

function parseDurationLabel(
	value: ComposerSettingValue | undefined,
	unit: 'minute' | 'second'
): string {
	const amount = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(amount) || amount <= 0) return '';
	return pollDurationLabel(unit === 'minute' ? amount * 60 : amount);
}

function safeDomain(value: string): string {
	try {
		return new URL(value).hostname.replace(/^www\./u, '');
	} catch {
		return '';
	}
}

function pollDurationLabelForEnum(value: string): string {
	const days = new Map([
		['ONE_DAY', 1],
		['THREE_DAYS', 3],
		['SEVEN_DAYS', 7],
		['FOURTEEN_DAYS', 14],
		['ONE_WEEK', 7],
		['TWO_WEEKS', 14]
	]).get(value);
	return days ? pollDurationLabel(days * 86400) : '';
}
