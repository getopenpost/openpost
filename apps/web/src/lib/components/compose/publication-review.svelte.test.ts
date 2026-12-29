import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { queryAPI } from '#lib/query/api.ts';
import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
import { UserFacingError } from '#lib/errors.ts';
import PublicationReviewControl from '../publication-review-control.svelte';

afterEach(() => {
	vi.restoreAllMocks();
});

it('ignores an earlier preparation error after the review dialog reopens', async () => {
	vi.spyOn(workspaceSettingsQueryAPI, 'getWorkspaceTeam').mockResolvedValue({
		can_manage: false,
		current_seats: 0,
		invitations: [],
		members: []
	});
	vi.spyOn(queryAPI, 'listAccounts').mockResolvedValue([]);
	const earlier = Promise.withResolvers<never>();
	const prepare = vi
		.fn()
		.mockReturnValueOnce(earlier.promise)
		.mockRejectedValueOnce(new UserFacingError('Save your recent edits.'));
	await render(
		PublicationReviewControl,
		{
			workspaceId: 'studio',
			reviewState: 'pending',
			prepare,
			onChanged: vi.fn()
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: new QueryClient() } }
	);
	const trigger = page.getByRole('button', { name: 'Awaiting client approval' });
	await trigger.click();
	await userEvent.keyboard('{Escape}');
	await trigger.click();
	const current = page.getByText('Save your recent edits.');
	await expect.element(current).toBeVisible();
	earlier.reject(new Error('Internal transport error'));
	await new Promise((resolve) => requestAnimationFrame(resolve));
	expect(document.body.textContent).not.toContain('Internal transport error');
	expect(current.element()).toBeVisible();
});
