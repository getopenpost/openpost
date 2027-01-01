import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import type { Destination } from '../post-item.ts';
import PostDestinations from './post-destinations.svelte';

afterEach(cleanup);

const now = Date.parse('2026-12-23T10:00:00Z');

function show(overrides: Partial<Destination>, canEdit = true) {
	// SAFETY: a fixture with every field the list reads.
	const destination = {
		id: 'instagram',
		social_account_id: 'account',
		platform: 'instagram',
		target_key: '',
		account: { platform: 'instagram', username: 'tejoclay', display_name: '@tejoclay' },
		...overrides
	} as Destination;
	render(PostDestinations, {
		destinations: [destination],
		measured: [],
		reported: [],
		label: () => undefined,
		avatarUrl: () => undefined,
		canEdit,
		timeZone: 'UTC',
		now,
		busy: false,
		onretry: () => {},
		onedit: () => {}
	});
}
// SAFETY: only these fields of a delivery are read.
const delivery = (value: Partial<NonNullable<Destination['delivery']>>) =>
	value as Destination['delivery'];
const open = page.getByRole('link', { name: 'Open Instagram: @tejoclay' });

it.each([true, false])(
	'asks for a look on the network before anything is sent again (can edit: %s)',
	async (canEdit) => {
		await page.viewport(320, 700);
		show(
			{
				status: 'failed',
				error_action: 'open_provider',
				error_message:
					'This may already be live. OpenPost did not send it again. Check Instagram before you publish again.',
				delivery: delivery({ state: 'manual_resolution', recovery_action: 'manual_resolution' })
			},
			canEdit
		);
		await expect.element(open).toHaveAttribute('href', 'https://www.instagram.com/tejoclay/');
		await expect.element(page.getByText(/This may already be live/)).toBeVisible();
		// The reason already asks for the check, so it is not said twice.
		await expect.element(page.getByText(/Open the account and check/)).not.toBeInTheDocument();
		await expect.element(page.getByRole('button')).not.toBeInTheDocument();
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	}
);

it('says that an unclear answer is still being checked', async () => {
	show({
		status: 'publishing',
		error_action: 'open_provider',
		error_retryable: true,
		error_message:
			'Instagram has not confirmed this post yet. OpenPost is checking and will not send it twice.',
		delivery: delivery({ state: 'processing', error_kind: 'provider_unknown' })
	});
	await expect.element(page.getByText(/has not confirmed this post yet/)).toBeVisible();
	await expect.element(open).toBeVisible();
	await expect.element(page.getByRole('button')).not.toBeInTheDocument();
});

it('says what a live post is missing, and nothing about a complete one', async () => {
	await page.viewport(320, 700);
	const live = {
		platform: 'youtube',
		account: { platform: 'youtube', username: 'tejoclay', display_name: '@tejoclay' },
		status: 'published',
		external_url: 'https://www.youtube.com/watch?v=launch',
		delivery: delivery({ state: 'live' })
	};
	show({ ...live, refused_parts: ['thumbnail', 'playlist'] });
	await expect
		.element(page.getByText('YouTube did not accept the thumbnail. Add it there.'))
		.toBeVisible();
	await expect
		.element(page.getByText('YouTube did not add the video to the playlist. Add it there.'))
		.toBeVisible();
	await expect
		.element(page.getByRole('link', { name: /@tejoclay/ }))
		.toHaveAttribute('href', 'https://www.youtube.com/watch?v=launch');
	await expect.element(page.getByRole('button')).not.toBeInTheDocument();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);

	await cleanup();
	show(live);
	await expect.element(page.getByText('Live')).toBeVisible();
	await expect.element(page.getByText(/did not/)).not.toBeInTheDocument();
});
