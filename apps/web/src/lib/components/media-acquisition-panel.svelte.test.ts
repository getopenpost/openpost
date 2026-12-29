import { expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import MediaAcquisitionPanel from './media-acquisition-panel.svelte';
import { queryClient } from '#lib/query/client.ts';

it('stops the queue when the panel closes during the first storage lookup', async () => {
	const first = Promise.withResolvers<never>();
	const storage = vi.spyOn(queryClient, 'query').mockReturnValue(first.promise);
	const revoke = vi.spyOn(URL, 'revokeObjectURL');
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	const onUploaded = vi.fn();
	const initialFiles = ['one.jpg', 'two.jpg'].map(
		(name) => new File([name], name, { type: 'image/jpeg' })
	);
	const panel = await render(MediaAcquisitionPanel, {
		mode: 'device',
		workspaceId: 'ws',
		initialFiles,
		onUploaded
	});
	expect(storage).toHaveBeenCalledOnce();
	await panel.unmount();
	await new Promise((resolve) => requestAnimationFrame(resolve));
	expect(revoke).toHaveBeenCalledTimes(2);
	expect(storage).toHaveBeenCalledOnce();
	expect(onUploaded).not.toHaveBeenCalled();
});
