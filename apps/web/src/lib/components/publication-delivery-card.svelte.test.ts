import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import PublicationDeliveryCard from './publication-delivery-card.svelte';

afterEach(cleanup);

const checked = {
	target_key: 'tiktok',
	current_attempt_id: 'attempt',
	current_attempt_number: 1,
	current_attempt_created_at: '2026-03-02T10:00:00Z',
	recovery_action: 'none' as const,
	last_reconciled_at: '2026-03-02T10:05:00Z'
};

function show(status: string, state: string, next?: string) {
	render(PublicationDeliveryCard, {
		rendition: {
			id: 'rendition',
			platform: 'tiktok',
			target_key: 'tiktok',
			status,
			delivery: { ...checked, state, next_reconciliation_at: next }
		}
	});
}

it('keeps showing the next check of a destination its network still processes', async () => {
	show('publishing', 'processing', '2026-03-02T10:10:00Z');
	await expect.element(page.getByText(/^Next check .*10/)).toBeVisible();
	await expect.element(page.getByText(/^Checked /)).not.toBeInTheDocument();
});

it('shows only the last check once the destination is live', async () => {
	show('published', 'live');
	await expect.element(page.getByText(/^Checked /)).toBeVisible();
	await expect.element(page.getByText(/^Next check /)).not.toBeInTheDocument();
});

it('opens the network, and offers no retry, where a post may already be live', async () => {
	render(PublicationDeliveryCard, {
		rendition: {
			id: 'rendition',
			platform: 'instagram',
			target_key: 'instagram',
			status: 'failed',
			error_action: 'open_provider',
			error_message: 'This may already be live. Check Instagram before you publish again.',
			delivery: { ...checked, state: 'manual_resolution', recovery_action: 'manual_resolution' }
		},
		onRetry: () => {},
		onEdit: () => {}
	});
	const open = page.getByRole('link', { name: 'Open Instagram' });
	await expect.element(open).toHaveAttribute('href', 'https://www.instagram.com/');
	await expect.element(open).toHaveAttribute('target', '_blank');
	await expect.element(open).toHaveAttribute('rel', 'noopener noreferrer');
	await expect.element(page.getByText(/may already be live/)).toBeVisible();
	await expect.element(page.getByRole('button')).not.toBeInTheDocument();
});
