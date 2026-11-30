import { expect, it } from 'vitest';
import { ComposerMedia } from './media.svelte';

it('forgets the image preparation notice when the composer clears its media', () => {
	const cleanup = $effect.root(() => {
		// SAFETY: clearing metadata reads no host state.
		const media = new ComposerMedia({} as ConstructorParameters<typeof ComposerMedia>[0]);
		media.imagePreparationNotice = 'Image optimized without quality loss. Original kept.';
		media.clearMetadata();
		expect(media.imagePreparationNotice).toBe('');
	});
	cleanup();
});
