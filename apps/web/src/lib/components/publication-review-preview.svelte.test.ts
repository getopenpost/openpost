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

function video(settings: Schemas['RenditionResponse']['settings']): Schemas['PublicationResponse'] {
	return {
		id: 'post',
		workspace_id: 'workspace',
		created_by: 'user',
		title: 'Launch film',
		intent: 'video',
		creation_preset: 'post',
		creation_source: 'web',
		content_profile: 'short_text',
		source_text: '',
		status: 'draft',
		revision: 1,
		random_delay_minutes: 0,
		random_delay_inherited: true,
		metadata: {},
		created_at: '2026-12-24T09:00:00Z',
		updated_at: '2026-12-24T09:00:00Z',
		segments: [],
		media: [],
		repost_override: { mode: 'inherit' },
		renditions: [
			{
				id: 'video',
				publication_id: 'post',
				social_account_id: 'channel',
				target_key: 'channel',
				platform: 'youtube',
				profile: 'video',
				output_profile: 'youtube.video',
				format_locked: false,
				error_retryable: false,
				status: 'draft',
				title: 'Launch film',
				description: 'How we made it',
				body: '',
				settings,
				segments: [],
				media: []
			}
		]
	};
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
