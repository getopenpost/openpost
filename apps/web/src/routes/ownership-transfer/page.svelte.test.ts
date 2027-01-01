import { page } from '$app/state';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import OwnershipTransfer from './+page.svelte';

const nominee = {
	...userProfileDefaults,
	id: 'nominee',
	email: 'nominee@example.com',
	username: 'nominee',
	public_profile_enabled: false,
	is_admin: false,
	is_managed: false,
	has_password: true,
	legal_acceptance_required: false,
	email_verified: true,
	created_at: '2026-09-02T12:00:00Z'
};

afterEach(() => {
	cleanup();
	auth.clearLocal();
	vi.restoreAllMocks();
});

it('checks the same transfer link again when the signed-in person changes', async () => {
	vi.spyOn(page, 'url', 'get').mockReturnValue(
		new URL('https://example.com/ownership-transfer?id=t')
	);
	await auth.setUser(nominee);
	const lookup = vi
		.spyOn(client, 'GET')
		.mockResolvedValueOnce({
			data: {
				organization_id: 'studio',
				organization_name: 'Nightingale Studio',
				prior_owner_email: 'owner@example.com',
				expires_at: '2027-01-01T00:00:00Z'
			},
			response: new Response()
		})
		.mockResolvedValueOnce({
			error: { detail: 'Forbidden' },
			response: new Response(null, { status: 403 })
		});
	const screen = await render(OwnershipTransfer);
	await expect.element(screen.getByRole('button', { name: 'Accept ownership' })).toBeVisible();
	await auth.setUser({ ...nominee, id: 'other', email: 'other@example.com' });
	await expect
		.element(screen.getByRole('alert'))
		.toHaveTextContent('invalid, expired, or no longer pending');
	expect(lookup).toHaveBeenCalledTimes(2);
	await expect
		.element(screen.getByText('Nightingale Studio', { exact: false }))
		.not.toBeInTheDocument();
});
