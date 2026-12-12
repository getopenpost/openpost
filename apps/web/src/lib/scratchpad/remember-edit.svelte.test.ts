import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { page } from 'vitest/browser';
import type { VoiceProfile } from '@openpost/query-catalog';
import { queryClient } from '#lib/query/client.ts';
import { client } from '#lib/api/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import RememberEdit from './remember-edit.svelte';
import '../../routes/layout.css';

const workspaceId = 'voices';

function voice(revision: number, corrections: VoiceProfile['definition']['corrections']) {
	return {
		id: 'founder',
		name: 'Founder',
		workspace_id: workspaceId,
		is_default: true,
		revision,
		schema_version: 1,
		assigned_account_ids: null,
		created_at: '2026-01-01T10:00:00Z',
		updated_at: '2026-01-01T10:00:00Z',
		definition: { expertise: ['Search'], corrections }
	} satisfies VoiceProfile;
}

afterEach(() => {
	queryClient.clear();
	workspaceCtx.currentWorkspace = null;
	vi.restoreAllMocks();
});

it('adds the reviewed edit to the latest voice revision after a conflict', async () => {
	// SAFETY: The form only reads the workspace ID and edit permission in this fixture.
	workspaceCtx.currentWorkspace = {
		id: workspaceId,
		can_edit: true
	} as typeof workspaceCtx.currentWorkspace;
	const stale = voice(3, [{ original: 'Old', preferred: 'New' }]);
	const latest = voice(4, [
		{ original: 'Old', preferred: 'New' },
		{ original: 'Elsewhere', preferred: 'Saved' }
	]);
	// SAFETY: The generic route spy cannot infer the GET voice list response.
	vi.spyOn(client, 'GET').mockResolvedValue({
		data: [latest],
		response: new Response()
	} as never);
	const put = vi.spyOn(client, 'PUT');
	// SAFETY: The generic spy represents the voice update conflict response.
	put.mockResolvedValueOnce({
		error: { detail: 'revision changed' },
		response: new Response(null, { status: 409 })
	} as never);
	// SAFETY: This voice profile is the response for PUT /voice-profiles/{id}.
	put.mockResolvedValueOnce({
		data: voice(5, []),
		response: new Response()
	} as never);
	const onDone = vi.fn();
	await render(
		RememberEdit,
		{
			workspaceId,
			profile: stale,
			original: 'Excited to announce our launch',
			preferred: 'We launched',
			onDone
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);

	await page.getByLabelText('Write this').fill('We launched today');
	await page.getByLabelText('What should change next time?').fill('Lead with the result');
	await page.getByRole('button', { name: 'Save to voice' }).click();
	await expect.element(page.getByText(/changed elsewhere/)).toBeVisible();
	expect(onDone).not.toHaveBeenCalled();

	await page.getByRole('button', { name: 'Save to voice' }).click();
	await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
	const edit = {
		original: 'Excited to announce our launch',
		preferred: 'We launched today',
		lesson: 'Lead with the result'
	};
	expect(put).toHaveBeenNthCalledWith(1, '/voice-profiles/{id}', {
		params: { path: { id: 'founder' } },
		body: {
			workspace_id: workspaceId,
			expected_revision: 3,
			name: 'Founder',
			definition: {
				expertise: ['Search'],
				corrections: [...stale.definition.corrections!, edit]
			}
		}
	});
	expect(put).toHaveBeenNthCalledWith(2, '/voice-profiles/{id}', {
		params: { path: { id: 'founder' } },
		body: {
			workspace_id: workspaceId,
			expected_revision: 4,
			name: 'Founder',
			definition: {
				expertise: ['Search'],
				corrections: [...latest.definition.corrections!, edit]
			}
		}
	});
});

it('replaces the oldest edit when the voice is full', async () => {
	// SAFETY: The form only reads the workspace ID and edit permission in this fixture.
	workspaceCtx.currentWorkspace = {
		id: workspaceId,
		can_edit: true
	} as typeof workspaceCtx.currentWorkspace;
	const full = voice(
		7,
		Array.from({ length: 20 }, (_, i) => ({
			original: `before ${i}`,
			preferred: `after ${i}`
		}))
	);
	// SAFETY: The generic PUT spy cannot infer the route-specific voice profile response.
	const put = vi.spyOn(client, 'PUT').mockResolvedValue({
		data: voice(8, []),
		response: new Response()
	} as never);
	const onDone = vi.fn();
	await render(
		RememberEdit,
		{
			workspaceId,
			profile: full,
			original: 'Utilize',
			preferred: 'Use',
			onDone
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await expect.element(page.getByText(/replaces the oldest/)).toBeVisible();
	await page.getByRole('button', { name: 'Save to voice' }).click();
	await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
	expect(put).toHaveBeenCalledWith(
		'/voice-profiles/{id}',
		expect.objectContaining({
			body: expect.objectContaining({
				definition: expect.objectContaining({
					corrections: [
						...full.definition.corrections!.slice(1),
						{ original: 'Utilize', preferred: 'Use', lesson: '' }
					]
				})
			})
		})
	);
});
