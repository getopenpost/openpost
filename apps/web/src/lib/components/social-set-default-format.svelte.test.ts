import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import type { components } from '#lib/api/types.js';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import SocialSetDefaultFormat from './social-set-default-format.svelte';

type SocialSet = components['schemas']['SocialSetResponse'];

const getMock = vi.fn();
const putMock = vi.fn();
vi.spyOn(client, 'GET').mockImplementation(getMock);
vi.spyOn(client, 'PUT').mockImplementation(putMock);

const ok = <T>(data: T) => ({
	data,
	error: undefined,
	response: new Response(null, { status: 200 })
});

function set(): SocialSet {
	return {
		id: 'set-1',
		workspace_id: 'ws',
		name: 'Launch',
		is_default: true,
		created_at: '2026-09-01T10:00:00Z',
		updated_at: '2026-09-01T10:00:00Z',
		accounts: [
			{
				social_account_id: 'acc-1',
				platform: 'instagram',
				display_order: 0,
				default_output_profile: 'instagram.post',
				default_settings: {},
				default_segment_settings: {}
			},
			{
				social_account_id: 'acc-2',
				platform: 'x',
				display_order: 1,
				default_output_profile: 'x.post',
				default_settings: { reply_settings: 'following' },
				default_segment_settings: {}
			}
		]
	};
}

describe('Make default in a Social Set', () => {
	beforeEach(() => {
		queryClient.clear();
		getMock.mockReset();
		putMock.mockReset();
		getMock.mockImplementation(() => Promise.resolve(ok([set()])));
	});

	it('saves the chosen format on that account only and confirms', async () => {
		putMock.mockResolvedValue(ok(set()));
		const screen = await render(SocialSetDefaultFormat, {
			workspaceId: 'ws',
			socialSetId: 'set-1',
			accountId: 'acc-1',
			outputProfile: 'instagram.reel'
		});
		await screen.getByRole('button', { name: 'Make default in Launch' }).click();
		expect(putMock).toHaveBeenCalledTimes(1);
		const [path, request] = putMock.mock.calls[0];
		expect(path).toBe('/social-sets/{id}');
		expect(request.params.path.id).toBe('set-1');
		expect(request.body.accounts).toEqual([
			{
				social_account_id: 'acc-1',
				default_output_profile: 'instagram.reel',
				default_settings: {},
				default_segment_settings: {}
			},
			{
				social_account_id: 'acc-2',
				default_output_profile: 'x.post',
				default_settings: { reply_settings: 'following' },
				default_segment_settings: {}
			}
		]);
		await expect.element(screen.getByText('Default format saved for Launch')).toBeVisible();
	});

	it('shows nothing without a set or when the format is already the default', async () => {
		const withoutSet = await render(SocialSetDefaultFormat, {
			workspaceId: 'ws',
			socialSetId: '',
			accountId: 'acc-1',
			outputProfile: 'instagram.reel'
		});
		await expect
			.element(withoutSet.getByRole('button', { name: /Make default/ }))
			.not.toBeInTheDocument();
		withoutSet.unmount();
		const same = await render(SocialSetDefaultFormat, {
			workspaceId: 'ws',
			socialSetId: 'set-1',
			accountId: 'acc-1',
			outputProfile: 'instagram.post'
		});
		await vi.waitFor(() => expect(getMock).toHaveBeenCalled());
		await expect
			.element(same.getByRole('button', { name: /Make default/ }))
			.not.toBeInTheDocument();
		expect(page.getByRole('status').elements()).toHaveLength(0);
	});
});
