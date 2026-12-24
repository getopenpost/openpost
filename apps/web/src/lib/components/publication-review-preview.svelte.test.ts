import { page } from 'vitest/browser';
import { expect, test } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import type { components } from '#lib/api/types.js';
import PublicationReviewPreview from './publication-review-preview.svelte';

type Schemas = components['schemas'];

const text = (key: string, label: string): Schemas['SettingDefinition'] => ({
	key,
	message_key: '',
	label,
	group: 'content',
	control: 'text',
	type: 'text',
	scope: 'destination',
	required: false
});

// Only what the preview reads; the rest of a stored post does not matter here.
function video(settings: Record<string, unknown>) {
	return {
		id: 'post',
		title: 'Launch film',
		renditions: [
			{
				id: 'video',
				social_account_id: 'channel',
				platform: 'youtube',
				output_profile: 'youtube.video',
				status: 'draft',
				title: 'Launch film',
				description: 'How we made it',
				body: '',
				settings,
				segments: []
			}
		]
	} as unknown as Schemas['PublicationResponse'];
}

test('a video whose settings name it differently shows both names', async () => {
	render(
		PublicationReviewPreview,
		{
			publication: video({ title: 'Launch film, 4K', description: 'Shot on a phone' }),
			accounts: [],
			link: {
				media: {},
				outputs: [
					{
						platform: 'youtube',
						output_profile: 'youtube.video',
						settings: [text('title', 'Title'), text('description', 'Description')]
					}
				]
			}
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: new QueryClient() } }
	);
	await expect.element(page.getByText('Launch film', { exact: true })).toBeVisible();
	await expect.element(page.getByText('Launch film, 4K', { exact: true })).toBeVisible();
	await expect.element(page.getByText('How we made it', { exact: true })).toBeVisible();
	await expect.element(page.getByText('Shot on a phone', { exact: true })).toBeVisible();
});
