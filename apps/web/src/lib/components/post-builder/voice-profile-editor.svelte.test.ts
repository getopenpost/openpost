import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { page } from 'vitest/browser';
import {
	activityPublicationsInfiniteQueryOptions,
	type VoiceProfile
} from '@openpost/query-catalog';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { client } from '#lib/api/client.ts';
import VoiceProfileEditor from './voice-profile-editor.svelte';
import '../../../routes/layout.css';

afterEach(() => {
	queryClient.clear();
	vi.restoreAllMocks();
});

it('saves selected published writing and corrections against the original revision', async () => {
	const workspaceId = 'voices';
	const profile: VoiceProfile = {
		id: 'founder',
		name: 'Founder',
		workspace_id: workspaceId,
		is_default: true,
		revision: 3,
		schema_version: 1,
		assigned_account_ids: null,
		created_at: '2026-01-01T10:00:00Z',
		updated_at: '2026-01-01T10:00:00Z',
		definition: {
			expertise: ['Search'],
			examples: [{ text: 'Old example', why_it_fits: 'Old reason' }],
			corrections: [{ original: 'Old', preferred: 'New' }]
		}
	};
	const { queryKey } = activityPublicationsInfiniteQueryOptions(
		queryAPI,
		workspaceId,
		'published',
		{
			limit: 12
		}
	);
	queryClient.setQueryData(queryKey, {
		pages: [
			{
				items: [
					{
						id: 'one',
						workspace_id: workspaceId,
						source_text: 'Shared text',
						renditions: [
							{ id: 'x', platform: 'x', status: 'failed', body: 'Failed attempt' },
							{
								id: 'li',
								platform: 'linkedin',
								status: 'published',
								segments: [{ body: 'We shipped search.' }, { body: 'Try it.' }]
							}
						]
					}
				]
			}
		],
		pageParams: ['']
	});
	const put = vi
		.spyOn(client, 'PUT')
		.mockResolvedValue({ data: profile, response: new Response() });
	const screen = await render(
		VoiceProfileEditor,
		{ workspaceId, profile, canEdit: true, onSaved: vi.fn() },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await page.getByRole('button', { name: 'Choose from published posts' }).click();
	await expect.element(page.getByText('Failed attempt')).not.toBeInTheDocument();
	await page.getByRole('button', { name: /We shipped search/ }).click();
	await page.getByRole('button', { name: 'Remove example 1' }).click();
	await page.getByLabelText('What sounds like you here?').fill('Short opening');
	await page.getByRole('button', { name: 'Remove edit 1' }).click();
	await page.getByRole('button', { name: 'Teach an edit' }).click();
	await page.getByLabelText('Instead of').fill('Excited to announce');
	await page.getByLabelText('Write this').fill('Shipped');
	await page.getByLabelText('What should change next time?').fill('Lead with the result');
	await screen.rerender({ profile: { ...profile, revision: 4 } });
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	expect(put).toHaveBeenCalledWith('/voice-profiles/{id}', {
		params: { path: { id: 'founder' } },
		body: {
			workspace_id: workspaceId,
			expected_revision: 3,
			name: 'Founder',
			definition: expect.objectContaining({
				expertise: ['Search'],
				examples: [
					{
						text: 'We shipped search.\n\nTry it.',
						platform: 'linkedin',
						why_it_fits: 'Short opening'
					}
				],
				corrections: [
					{ original: 'Excited to announce', preferred: 'Shipped', lesson: 'Lead with the result' }
				]
			})
		}
	});
});
