import { afterEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { get } from 'svelte/store';
import { renderQueueStore, type RenderQueueJob } from '../export/render-queue-store';
import RenderQueueController from './render-queue-controller.svelte';

function job(id: string): RenderQueueJob {
	return {
		id,
		projectId: 'project-1',
		name: 'Clip',
		status: 'queued',
		progress: 0,
		settings: {
			format: 'mp4',
			codec: 'avc',
			quality: 'high',
			width: 1920,
			height: 1080,
			subtitleMode: 'none',
			range: { startFrame: 0, endFrame: 30 }
		},
		snapshot: {
			projectId: 'project-1',
			projectName: 'Clip',
			fps: 30,
			width: 1920,
			height: 1080,
			tracks: [],
			items: [],
			transitions: [],
			compositions: [],
			masterVolumeDb: 0,
			masterMuted: false
		},
		createdAt: 0
	};
}

afterEach(() => renderQueueStore.hydrate([], false));

test('a running export survives the parent re-rendering with the same project', async () => {
	// Paused, so the shared runner leaves the job alone while the test watches the queue.
	const loadQueue = vi.fn(async () => ({ jobs: [], isPaused: true }));
	const saveQueue = vi.fn(async () => undefined);
	const screen = render(RenderQueueController, { projectId: 'project-1', loadQueue, saveQueue });
	await vi.waitFor(() => expect(loadQueue).toHaveBeenCalledTimes(1));
	await new Promise((resolve) => setTimeout(resolve, 0));

	renderQueueStore.enqueue([job('job-1')]);
	// The editor passes the id from a derived project object that changes on every edit.
	await screen.rerender({ projectId: 'project-1' });
	await new Promise((resolve) => setTimeout(resolve, 50));

	expect(get(renderQueueStore).jobs.map((entry) => entry.id)).toEqual(['job-1']);
	expect(loadQueue).toHaveBeenCalledTimes(1);
	await vi.waitFor(() =>
		expect(saveQueue).toHaveBeenLastCalledWith(
			'project-1',
			[expect.objectContaining({ id: 'job-1' })],
			true
		)
	);
});
