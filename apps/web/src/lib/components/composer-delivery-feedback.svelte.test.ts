import type { ComponentProps } from 'svelte';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import ComposerDeliveryFeedback from './composer-delivery-feedback.svelte';

type Props = ComponentProps<typeof ComposerDeliveryFeedback>;
const outcome = (platform: string, state: string): Props['renditions'][number] => ({
	id: platform,
	social_account_id: platform,
	platform,
	status: state,
	target_key: '',
	// SAFETY: the component reads only the state of a delivery.
	delivery: { state } as Props['renditions'][number]['delivery']
});

function show(props: Partial<Props>) {
	render(ComposerDeliveryFeedback, {
		publicationID: 'post',
		timeZone: 'Europe/Lisbon',
		platforms: ['linkedin'],
		renditions: [],
		onRetry: vi.fn(),
		onManualResolution: vi.fn(),
		onCreateAnother: vi.fn(),
		...props
	});
}

it('says when and where a scheduled post goes, and nothing about parts that are fine', async () => {
	show({
		scheduledAt: '2099-07-21T14:30:00Z',
		renditions: [outcome('linkedin', 'queued'), outcome('bluesky', 'queued')]
	});
	await expect
		.element(page.getByRole('heading'))
		.toHaveTextContent('Scheduled for Tuesday, July 21, 2099 at 3:30 PM on LinkedIn and Bluesky');
	await expect.element(page.getByRole('link', { name: 'View post' })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'New post' })).toBeVisible();
	expect(page.getByText('Queued').elements()).toHaveLength(0);
});

it('leaves a refused network out of the sentence and shows only that account', async () => {
	show({
		renditions: [outcome('linkedin', 'queued'), outcome('x', 'rejected')],
		accountLabels: { linkedin: 'Tejo Clay', x: '@tejoclay' }
	});
	await expect
		.element(page.getByRole('heading').first())
		.toHaveTextContent('Publishing now on LinkedIn');
	await expect.element(page.getByText('@tejoclay').first()).toBeVisible();
	expect(page.getByText('Tejo Clay').elements()).toHaveLength(0);
});
