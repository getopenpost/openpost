import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import FediverseConnectDialog from './fediverse-connect-dialog.svelte';

it('lets keyboard users identify and choose PeerTube channels without a display name', async () => {
	const onChannel = vi.fn();
	const screen = await render(FediverseConnectDialog, {
		open: true,
		provider: 'peertube',
		loading: false,
		error: '',
		channels: [],
		connectionID: '',
		onSubmit: vi.fn(),
		onChannel,
		onErrorDismiss: vi.fn()
	});

	await page.getByLabelText('Password', { exact: true }).fill('sample');
	await screen.rerender({
		connectionID: 'selection',
		channels: [
			{ id: 'one', display_name: 'Studio' },
			{ id: 'releases', display_name: '' }
		]
	});
	await expect.element(page.getByRole('button', { name: 'Studio' })).toHaveFocus();
	await userEvent.keyboard('{Tab}');
	await expect.element(page.getByRole('button', { name: 'releases' })).toHaveFocus();
	await userEvent.keyboard('{Enter}');
	expect(onChannel).toHaveBeenCalledExactlyOnceWith('releases');
});
