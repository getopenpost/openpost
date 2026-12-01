import { getPlatformKey } from '#lib/utils.ts';

export type MediaCapabilitySeverity = 'error' | 'warning';

export interface MediaCapabilityItem {
	id: string;
	mimeType: string;
	size?: number;
}

export interface MediaCapabilityIssue {
	provider: string;
	mediaId?: string;
	severity: MediaCapabilitySeverity;
	message: string;
}

const videoTypeMP4 = 'video/mp4';
const videoTypeQuickTime = 'video/quicktime';
const blueskyVideoLimitBytes = 100 * 1024 * 1024;
const blueskyGalleryMaxImages = 10;
const blueskyGIFLimitBytes = 300_000_000;
const maxCarouselMedia = 10;
const maxThreadsCarouselMedia = 20;
const maxPinterestImages = 5;
const maxPinterestImageBytes = 20 * 1024 * 1024;
const maxTikTokPhotos = 35;
export const MAX_COMPOSER_DRAFT_MEDIA = maxTikTokPhotos;
const feedImageMimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const linkedInImageMimeTypes = new Set(['image/jpeg', 'image/png', 'image/gif']);
const standardVideoMimeTypes = new Set([videoTypeMP4, videoTypeQuickTime]);
const tiktokPhotoMimeTypes = new Set(['image/jpeg', 'image/webp']);

export function mediaCapabilityItemsFromIds(
	mediaIds: string[],
	mimeTypes: ReadonlyMap<string, string>,
	sizes?: ReadonlyMap<string, number>
): MediaCapabilityItem[] {
	return mediaIds
		.map((id) => ({
			id,
			mimeType: mimeTypes.get(id) ?? '',
			size: sizes?.get(id)
		}))
		.filter((item) => item.id);
}

export function providerMediaWarningMessages(
	provider: string,
	media: MediaCapabilityItem[]
): string[] {
	return validateProviderMedia(provider, media).map((issue) => issue.message);
}

export function validateProviderMedia(
	provider: string,
	media: MediaCapabilityItem[]
): MediaCapabilityIssue[] {
	const key = getPlatformKey(provider);

	switch (key) {
		case 'x':
			return validateXMedia(media);
		case 'mastodon':
			return validateMastodonMedia(media);
		case 'pixelfed':
			return validatePixelfedMedia(media);
		case 'peertube':
			return validatePeerTubeMedia(media);
		case 'lemmy':
		case 'piefed':
			return validateCommunityMedia(provider, media);
		case 'bluesky':
			return validateBlueskyMedia(media);
		case 'devnull':
			return validateDevNullMedia(media);
		case 'linkedin':
			return validateLinkedInMedia(media);
		case 'threads':
			return validateThreadsMedia(media);
		case 'facebook':
			return validateFacebookMedia(media);
		case 'instagram':
			return validateInstagramMedia(media);
		case 'pinterest':
			return validatePinterestMedia(media);
		case 'tiktok':
			return validateTikTokMedia(media);
		case 'youtube':
			return validateYouTubeMedia(media);
		case 'discord':
			return validateDiscordMedia(media);
		default:
			return [];
	}
}

export function videoProviderSupportLabel(mimeType: string): string | null {
	return isVideoMime(mimeType) ? 'Rules vary by network' : null;
}

export function videoProviderSupportDetail(mimeType: string): string | null {
	if (!isVideoMime(mimeType)) return null;
	const normalized = normalizeMime(mimeType);
	if (normalized === videoTypeMP4) {
		return 'MP4 works on the most networks. YouTube and TikTok require one video. X and Bluesky cannot mix video with images.';
	}
	if (normalized === 'video/quicktime') {
		return 'Several video posts accept MOV, but MP4 works on more social networks.';
	}
	if (normalized === 'video/webm') {
		return 'WebM works best on Mastodon. Use MP4 for more social networks.';
	}
	return 'Each selected social network has its own video rules. MP4 works best.';
}

function validateXMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) return [];

	const videos = media.filter((item) => isVideoMime(item.mimeType));
	if (videos.length === 0) {
		if (media.length > 4) {
			return [issue('x', 'error', 'X supports up to 4 images per post.')];
		}
		return [];
	}

	if (videos.length > 1 || media.length > 1) {
		return [issue('x', 'error', 'X supports one video per post and cannot mix video with images.')];
	}
	if (normalizeMime(videos[0].mimeType) !== videoTypeMP4) {
		return [
			issue('x', 'warning', 'X video publishing is most reliable with MP4 video.', videos[0].id)
		];
	}
	return [];
}

function validateMastodonMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) return [];
	for (const item of media) {
		if (isVideoMime(item.mimeType) && !isMastodonLikelyVideoMime(item.mimeType)) {
			return [
				issue(
					'mastodon',
					'warning',
					'Mastodon video support depends on the instance; MP4, MOV, and WebM are the safest formats.',
					item.id
				)
			];
		}
	}
	return [];
}

function validatePixelfedMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) return [];
	for (const item of media) {
		if (isVideoMime(item.mimeType)) {
			return [
				issue(
					'pixelfed',
					'warning',
					'Pixelfed is photo-first; video support depends on the instance and version.',
					item.id
				)
			];
		}
	}
	if (media.length > 4) {
		return [issue('pixelfed', 'error', 'Pixelfed supports up to 4 photos per post.')];
	}
	return [];
}

function validatePeerTubeMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) {
		return [issue('peertube', 'error', 'PeerTube publishes exactly one video per post.')];
	}
	if (media.length > 1) {
		return [issue('peertube', 'error', 'PeerTube publishes exactly one video per post.')];
	}
	if (!isVideoMime(media[0].mimeType)) {
		return [issue('peertube', 'error', 'PeerTube only publishes video.', media[0].id)];
	}
	return [];
}

function validateCommunityMedia(
	provider: string,
	media: MediaCapabilityItem[]
): MediaCapabilityIssue[] {
	if (media.length === 0) return [];
	if (media.length > 1) {
		return [
			issue(
				getPlatformKey(provider),
				'error',
				'Community posts accept one image; attach a single image or post a link instead.'
			)
		];
	}
	if (!isImageMime(media[0].mimeType)) {
		return [
			issue(getPlatformKey(provider), 'error', 'Community posts accept images only.', media[0].id)
		];
	}
	return [];
}

function validateBlueskyMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) return [];

	const gifItem = media.find((item) => normalizeMime(item.mimeType) === 'image/gif');
	if (gifItem) {
		if (media.length > 1) {
			return [
				issue(
					'bluesky',
					'error',
					'Bluesky supports one GIF per post and cannot mix GIFs with other media.',
					gifItem.id
				)
			];
		}
		if (Number.isFinite(gifItem.size) && Number(gifItem.size) > blueskyGIFLimitBytes) {
			return [issue('bluesky', 'error', 'Bluesky GIF must be 300 MB or less.', gifItem.id)];
		}
		return [];
	}

	let hasVideo = false;
	for (const item of media) {
		if (!isVideoMime(item.mimeType)) continue;
		if (hasVideo) {
			return [issue('bluesky', 'error', 'Bluesky supports only 1 video per post.', item.id)];
		}
		hasVideo = true;
		if (normalizeMime(item.mimeType) !== videoTypeMP4) {
			return [issue('bluesky', 'error', 'Bluesky supports MP4 video only.', item.id)];
		}
		if (Number.isFinite(item.size) && Number(item.size) > blueskyVideoLimitBytes) {
			return [issue('bluesky', 'error', 'Bluesky video must be under 100MB.', item.id)];
		}
	}

	if (hasVideo) {
		if (media.length > 1) {
			return [
				issue('bluesky', 'error', 'Bluesky does not support mixing video and images in one post.')
			];
		}
		return [];
	}

	if (media.length > blueskyGalleryMaxImages) {
		return [issue('bluesky', 'error', 'Bluesky supports up to 10 images per post.')];
	}
	const unsupported = media.find((item) => !feedImageMimeTypes.has(normalizeMime(item.mimeType)));
	if (unsupported) {
		return [
			issue('bluesky', 'error', 'Bluesky images must be JPEG, PNG, or WebP.', unsupported.id)
		];
	}
	return [];
}

function validateDevNullMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) return [];
	if (media.length > 3) {
		return [issue('devnull', 'error', 'dev/null commits carry up to 3 images.')];
	}
	const unsupported = media.find((item) => !feedImageMimeTypes.has(normalizeMime(item.mimeType)));
	if (unsupported) {
		return [
			issue(
				'devnull',
				'error',
				'dev/null commits accept JPEG, PNG, or WebP images.',
				unsupported.id
			)
		];
	}
	const oversized = media.find(
		(item) => Number.isFinite(item.size) && Number(item.size) > 10 * 1024 * 1024
	);
	if (oversized) {
		return [issue('devnull', 'error', 'dev/null images must be 10 MB or less.', oversized.id)];
	}
	return [];
}

function validateLinkedInMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) return [];
	if (media.length > 20) {
		return [issue('linkedin', 'error', 'LinkedIn multi-image posts support 2-20 images.')];
	}
	if (media.length > 1) {
		const unsupported = media.find(
			(item) => !linkedInImageMimeTypes.has(normalizeMime(item.mimeType))
		);
		return unsupported
			? [
					issue(
						'linkedin',
						'error',
						'LinkedIn multi-image posts support JPEG, PNG, or GIF images only.',
						unsupported.id
					)
				]
			: [];
	}
	if (
		isImageMime(media[0].mimeType) &&
		!linkedInImageMimeTypes.has(normalizeMime(media[0].mimeType))
	) {
		return [
			issue(
				'linkedin',
				'error',
				'LinkedIn image posts support JPEG, PNG, or GIF images.',
				media[0].id
			)
		];
	}
	if (isVideoMime(media[0].mimeType) && normalizeMime(media[0].mimeType) !== videoTypeMP4) {
		return [
			issue(
				'linkedin',
				'warning',
				'LinkedIn video publishing is most reliable with MP4 video.',
				media[0].id
			)
		];
	}
	return [];
}

function validateThreadsMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) return [];
	if (media.length > maxThreadsCarouselMedia) {
		return [issue('threads', 'error', 'Threads supports up to 20 media attachments per post.')];
	}

	const issues: MediaCapabilityIssue[] = [];
	for (const item of media) {
		if (isSupportedFeedImage(item.mimeType) || isThreadsVideoMime(item.mimeType)) continue;
		if (isVideoMime(item.mimeType)) {
			issues.push(issue('threads', 'error', 'Threads supports MP4 or MOV video.', item.id));
			continue;
		}
		issues.push(
			issue('threads', 'error', 'Threads supports JPEG, PNG, WebP, MP4, or MOV media.', item.id)
		);
	}
	return issues;
}

function validateFacebookMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) return [];
	if (media.length > maxCarouselMedia) {
		return [issue('facebook', 'error', 'Facebook photo posts support up to 10 media attachments.')];
	}
	if (media.length > 1) {
		const unsupported = media.find((item) => !isSupportedFeedImage(item.mimeType));
		return unsupported
			? [
					issue(
						'facebook',
						'error',
						'Facebook multi-photo posts support JPEG, PNG, or WebP images only.',
						unsupported.id
					)
				]
			: [];
	}
	if (isSupportedFeedImage(media[0].mimeType) || isStandardVideo(media[0].mimeType)) return [];
	return [
		issue(
			'facebook',
			'error',
			'Facebook supports one JPEG, PNG, WebP, MP4, or MOV attachment.',
			media[0].id
		)
	];
}

function validateInstagramMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length < 1 || media.length > maxCarouselMedia) {
		return [
			issue('instagram', 'error', 'Instagram publishing requires 1-10 image or video attachments.')
		];
	}
	for (const item of media) {
		if (isSupportedFeedImage(item.mimeType) || isStandardVideo(item.mimeType)) continue;
		return [
			issue('instagram', 'error', 'Instagram supports JPEG, PNG, WebP, MP4, or MOV media.', item.id)
		];
	}
	return [];
}

function validatePinterestMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length < 1 || media.length > maxPinterestImages) {
		return [issue('pinterest', 'error', 'Pinterest Pins require 1-5 images.')];
	}
	const unsupported = media.find((item) => !isSupportedFeedImage(item.mimeType));
	if (unsupported) {
		return [
			issue(
				'pinterest',
				'error',
				'Pinterest Pins support JPEG, PNG, or WebP images only.',
				unsupported.id
			)
		];
	}
	const oversized = media.find(
		(item) => Number.isFinite(item.size) && Number(item.size) > maxPinterestImageBytes
	);
	return oversized
		? [issue('pinterest', 'error', 'Pinterest images must be 20MB or smaller.', oversized.id)]
		: [];
}

function validateTikTokMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length === 0) {
		return [
			issue('tiktok', 'error', 'TikTok publishing requires one video or 1-35 photo attachments.')
		];
	}
	if (media.length === 1 && isVideoMime(media[0].mimeType)) {
		return isStandardVideo(media[0].mimeType)
			? []
			: [
					issue(
						'tiktok',
						'error',
						'TikTok video publishing supports MP4 or MOV video.',
						media[0].id
					)
				];
	}
	if (media.every((item) => isImageMime(item.mimeType))) {
		if (media.length > maxTikTokPhotos) {
			return [issue('tiktok', 'error', 'TikTok photo posts support 1-35 images.')];
		}
		const unsupported = media.find(
			(item) => !tiktokPhotoMimeTypes.has(normalizeMime(item.mimeType))
		);
		return unsupported
			? [
					issue(
						'tiktok',
						'error',
						'TikTok photo posts support JPEG or WebP images only.',
						unsupported.id
					)
				]
			: [];
	}
	return [
		issue(
			'tiktok',
			'error',
			'TikTok publishing supports one MP4 or MOV video, or 1-35 JPEG or WebP images.'
		)
	];
}

function isSupportedFeedImage(mimeType: string): boolean {
	return feedImageMimeTypes.has(normalizeMime(mimeType));
}

function isStandardVideo(mimeType: string): boolean {
	return standardVideoMimeTypes.has(normalizeMime(mimeType));
}

function validateYouTubeMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length !== 1) {
		return [
			issue(
				'youtube',
				'error',
				'YouTube publishing currently requires exactly one video attachment.'
			)
		];
	}
	if (!isVideoMime(media[0].mimeType)) {
		return [
			issue('youtube', 'error', 'YouTube publishing supports video attachments only.', media[0].id)
		];
	}
	return [];
}

function validateDiscordMedia(media: MediaCapabilityItem[]): MediaCapabilityIssue[] {
	if (media.length > 10) {
		return [issue('discord', 'error', 'Discord webhook messages support up to 10 attachments.')];
	}
	return [];
}

function issue(
	provider: string,
	severity: MediaCapabilitySeverity,
	message: string,
	mediaId?: string
): MediaCapabilityIssue {
	const capabilityIssue: MediaCapabilityIssue = { provider, severity, message };
	if (mediaId) capabilityIssue.mediaId = mediaId;
	return capabilityIssue;
}

function isVideoMime(mimeType: string): boolean {
	return normalizeMime(mimeType).startsWith('video/');
}

function isImageMime(mimeType: string): boolean {
	return normalizeMime(mimeType).startsWith('image/');
}

function isThreadsVideoMime(mimeType: string): boolean {
	const normalized = normalizeMime(mimeType);
	return normalized === videoTypeMP4 || normalized === 'video/quicktime';
}

function isMastodonLikelyVideoMime(mimeType: string): boolean {
	const normalized = normalizeMime(mimeType);
	return (
		normalized === videoTypeMP4 ||
		normalized === videoTypeQuickTime ||
		normalized === 'video/webm' ||
		normalized === 'image/gif'
	);
}

function normalizeMime(mimeType: string): string {
	return mimeType.trim().toLowerCase();
}
