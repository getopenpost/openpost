import type { components } from '#lib/api/types.js';

type MediaConstraint = components['schemas']['MediaConstraint'];
type Capability = { provider: string; media: Pick<MediaConstraint, 'min_count' | 'allowed_mimes'> };

/**
 * What a destination needs before it can publish anything: `video` or `media`
 * when every format the provider offers requires an attachment (YouTube needs a
 * video), `null` when a text-only post can go out.
 */
export function destinationMediaRequirement(
	provider: string,
	capabilities: readonly Capability[]
): 'video' | 'media' | null {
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
