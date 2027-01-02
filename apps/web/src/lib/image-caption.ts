import { apiProblem, isAllowanceProblem } from '#lib/errors.ts';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';

export type ImageCaptionResult = components['schemas']['GenerateMediaAltTextOutputBody'];

export type ImageCaptionOptions = {
	locale: string;
	postContext?: string;
	/** Nobody asked for it, so it leaves the last of the AI allowance alone. */
	automatic?: boolean;
	signal?: AbortSignal;
};

export const MAX_IMAGE_CAPTION_POST_CONTEXT_CHARACTERS = 1000;

export function boundImageCaptionPostContext(value: string): string {
	return Array.from(value.trim()).slice(0, MAX_IMAGE_CAPTION_POST_CONTEXT_CHARACTERS).join('');
}

export function resolveImageCaptionRetryContext(
	storedContext: string | undefined,
	currentContext: string
): string {
	return storedContext ?? boundImageCaptionPostContext(currentContext);
}

export async function generateImageAltText(
	mediaID: string,
	options: ImageCaptionOptions
): Promise<ImageCaptionResult | null> {
	const postContext = boundImageCaptionPostContext(options.postContext ?? '');
	const body: components['schemas']['GenerateMediaAltTextInputBody'] = {
		locale: options.locale
	};
	if (postContext) body.post_context = postContext;
	if (options.automatic) body.automatic = true;
	const { data, error, response } = await client.POST('/media/{id}/alt-text/generate', {
		params: { path: { id: mediaID } },
		body,
		signal: options.signal
	});

	// This server has no image descriptions.
	if (response.status === 501) return null;
	if (error || !data) {
		if (isAllowanceProblem(error)) throw apiProblem({ error, response });
		throw new Error(error?.detail ?? 'OpenPost could not generate image alt text.');
	}
	return data;
}
