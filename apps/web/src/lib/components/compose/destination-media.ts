import type { components } from '#lib/api/types.js';

type MediaConstraint = components['schemas']['MediaConstraint'];
type Capability = { provider: string; media: Pick<MediaConstraint, 'min_count' | 'allowed_mimes'> };

/**
 * Minimum attachment needed when selecting accounts, before account resolution.
 * Zernio supports a narrower set of formats than the native catalogue.
 */
export function destinationMediaRequirement(
	provider: string,
	capabilities: readonly Capability[],
	publishingBackend?: string
): 'image' | 'mp4' | 'video' | 'media' | null {
	if (publishingBackend === 'zernio') {
		if (provider === 'instagram' || provider === 'pinterest') return 'image';
		if (provider === 'youtube' || provider === 'tiktok') return 'mp4';
		if (provider === 'snapchat') return 'media';
		return null;
	}
	const formats = capabilities.filter((capability) => capability.provider === provider);
	if (formats.length === 0 || formats.some((capability) => capability.media.min_count < 1)) {
		return null;
	}
	return formats.every((capability) =>
		(capability.media.allowed_mimes ?? []).every((mime) => mime.startsWith('video/'))
	)
		? 'video'
		: 'media';
}
