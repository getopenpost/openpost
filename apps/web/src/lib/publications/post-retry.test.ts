import { expect, it, vi } from 'vitest';
import { client } from '#lib/api/client.ts';
import { registerQueryAuthorizationBoundary } from '#lib/query/authorization-boundary.ts';
import { retryDestinations } from './post-retry.ts';

it('stops retrying remaining networks when the signed-in actor changes', async () => {
	let current = true;
	const unregister = registerQueryAuthorizationBoundary({
		captureIdentity: () => ({ userID: 'author', epoch: 1 }),
		isIdentityCurrent: () => current,
		settleUnauthorized: () => {}
	});
	const request = vi.fn().mockImplementation(async () => {
		current = false;
		return { data: undefined, response: new Response() };
	});
	const post = vi.spyOn(client, 'POST').mockImplementation(request);
	try {
		const result = await retryDestinations(
			{ id: 'post', workspace_id: 'ws' },
			['first', 'second'].map((social_account_id) => ({
				social_account_id,
				target_key: ''
			}))
		);
		expect(result).toBe(false);
		expect(post).toHaveBeenCalledOnce();
	} finally {
		post.mockRestore();
		unregister();
	}
});
