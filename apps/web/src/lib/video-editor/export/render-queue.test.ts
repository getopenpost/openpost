import { get } from 'svelte/store';
import { describe, expect, it, vi } from 'vitest';
import {
	createRenderQueueStore,
	type RenderQueueJob,
	type RenderQueueSnapshot
} from './render-queue-store';
import {
	renderQueuePersistenceSignature,
	restoreRenderQueue,
	serializeRenderQueue
} from './render-queue-persistence';
import { RenderQueueRunner, type RenderQueueExecutor } from './render-queue-runner';

describe('queue controls', () => {
	function job(id: string, status: RenderQueueJob['status'] = 'queued'): RenderQueueJob {
		return {
			id,
			projectId: 'project',
			name: `Job ${id}`,
			status,
			progress: status === 'completed' ? 1 : 0,
			settings: {
				format: 'mp4',
				codec: 'avc',
				quality: 'standard',
				width: 1920,
				height: 1080,
				subtitleMode: 'burn',
				range: { startFrame: 0, endFrame: 300 }
			},
			snapshot: {
				projectId: 'project',
				projectName: 'Project',
				fps: 30,
				width: 1920,
				height: 1080,
				tracks: [],
				items: [],
				transitions: [],
				compositions: []
			},
			createdAt: 1
		};
	}

	describe('render queue store', () => {
		it('runs one queued job at a time and records terminal output', () => {
			const queue = createRenderQueueStore();
			queue.enqueue([job('a'), job('b')]);
			expect(queue.next()?.id).toBe('a');
			expect(queue.markRendering('a')).toBe(true);
			expect(queue.markRendering('b')).toBe(false);
			expect(get(queue).jobs[0]).toMatchObject({
				status: 'rendering',
				phase: 'preparing',
				progress: 0,
				framesDone: 0,
				totalFrames: 300
			});
			queue.updateProgress('a', {
				phase: 'rendering',
				progress: 0.5,
				framesDone: 150,
				totalFrames: 300
			});
			queue.markCompleted('a', {
				savedPath: 'exports/a.mp4',
				outputLabel: 'a.mp4',
				fileSize: 42
			});

			expect(get(queue).jobs[0]).toMatchObject({
				status: 'completed',
				progress: 1,
				savedPath: 'exports/a.mp4',
				outputLabel: 'a.mp4',
				fileSize: 42
			});
			expect(queue.next()?.id).toBe('b');
		});

		it('reorders only queued work and retries failed or cancelled jobs cleanly', () => {
			const queue = createRenderQueueStore();
			queue.hydrate([job('done', 'completed'), job('a'), job('failed', 'failed'), job('b')], false);
			queue.move('b', -1);
			expect(get(queue).jobs.map(({ id }) => id)).toEqual(['done', 'b', 'failed', 'a']);
			queue.retry('failed');
			expect(get(queue).jobs.find(({ id }) => id === 'failed')).toMatchObject({
				status: 'queued',
				progress: 0,
				error: undefined,
				phase: undefined,
				framesDone: undefined,
				totalFrames: undefined
			});
		});

		it('restores interrupted jobs as paused queued work and clears only finished jobs', () => {
			const queue = createRenderQueueStore();
			queue.hydrate([job('rendering', 'rendering'), job('done', 'completed'), job('queued')], true);
			expect(get(queue)).toMatchObject({ isPaused: true, activeJobId: null });
			expect(get(queue).jobs[0]).toMatchObject({ status: 'queued', progress: 0 });
			queue.clearFinished();
			expect(get(queue).jobs.map(({ id }) => id)).toEqual(['rendering', 'queued']);
		});
	});
});

describe('durable queue', () => {
	const snapshot: RenderQueueSnapshot = {
		projectId: 'project',
		projectName: 'Project',
		fps: 30,
		width: 1920,
		height: 1080,
		tracks: [],
		items: [],
		transitions: [],
		compositions: []
	};

	function job(id: string, status: RenderQueueJob['status']): RenderQueueJob {
		return {
			id,
			projectId: 'project',
			name: id,
			status,
			progress: status === 'rendering' ? 0.5 : 0,
			settings: {
				format: 'webm',
				codec: 'vp9',
				quality: 'standard',
				width: 1920,
				height: 1080,
				subtitleMode: 'burn',
				range: { startFrame: 0, endFrame: 30 }
			},
			snapshot,
			createdAt: 1
		};
	}

	describe('render queue persistence', () => {
		it('deduplicates shared snapshots and pauses restored in-flight work', () => {
			const rendering = {
				...job('a', 'rendering'),
				phase: 'rendering' as const,
				framesDone: 15,
				totalFrames: 30
			};
			const document = serializeRenderQueue([rendering, job('b', 'queued')], false);
			expect(Object.keys(document.snapshots)).toHaveLength(1);

			const restored = restoreRenderQueue(document);
			expect(restored.isPaused).toBe(true);
			expect(restored.jobs[0]?.snapshot).toBe(restored.jobs[1]?.snapshot);
			expect(restored.jobs[0]).toMatchObject({
				progress: 0.5,
				phase: 'rendering',
				framesDone: 15,
				totalFrames: 30
			});
		});

		it('detects frame progress changes that require a durable save', () => {
			const rendering = { ...job('a', 'rendering'), phase: 'rendering' as const };
			const before = renderQueuePersistenceSignature([rendering], false);
			const after = renderQueuePersistenceSignature(
				[{ ...rendering, progress: 0.5, framesDone: 15, totalFrames: 30 }],
				false
			);

			expect(after).not.toBe(before);
		});

		it('keeps queued work unpaused when the saved queue was running', () => {
			const restored = restoreRenderQueue(serializeRenderQueue([job('queued', 'queued')], false));

			expect(restored.isPaused).toBe(false);
			expect(restored.jobs).toHaveLength(1);
		});

		it('rejects unsupported documents without guessing', () => {
			// SAFETY: this deliberately invalid schema version exercises the runtime compatibility guard.
			expect(
				restoreRenderQueue({
					...serializeRenderQueue([], false),
					schemaVersion: 2
				} as never)
			).toEqual({ jobs: [], isPaused: false });
		});
	});
});

describe('running the queue', () => {
	async function waitUntil(assertion: () => void): Promise<void> {
		let lastError: unknown;
		for (let attempt = 0; attempt < 100; attempt += 1) {
			try {
				assertion();
				return;
			} catch (error) {
				lastError = error;
				await new Promise((resolve) => setTimeout(resolve, 0));
			}
		}
		throw lastError;
	}

	function job(id: string): RenderQueueJob {
		return {
			id,
			projectId: 'project',
			name: id,
			status: 'queued',
			progress: 0,
			settings: {
				format: 'mp4',
				codec: 'avc',
				quality: 'standard',
				width: 1920,
				height: 1080,
				subtitleMode: 'burn',
				range: { startFrame: 0, endFrame: 30 }
			},
			snapshot: {
				projectId: 'project',
				projectName: 'Project',
				fps: 30,
				width: 1920,
				height: 1080,
				tracks: [],
				items: [],
				transitions: [],
				compositions: []
			},
			createdAt: 1
		};
	}

	describe('RenderQueueRunner', () => {
		it('records a failed export as a sentence people can act on, never the raw error', async () => {
			const queue = createRenderQueueStore();
			vi.spyOn(console, 'error').mockImplementation(() => {});
			const runner = new RenderQueueRunner(queue, async () => {
				throw new TypeError('Failed to fetch');
			});
			runner.start();
			queue.enqueue([job('offline')]);
			await waitUntil(() => expect(get(queue).jobs[0]?.status).toBe('failed'));
			const error = get(queue).jobs[0]?.error ?? '';
			expect(error).not.toContain('Failed to fetch');
			expect(error).toBe('The export could not finish. Check your connection and try again.');
			runner.stop();
		});

		it('drains serially, reports progress, and cancels the active job before continuing', async () => {
			const queue = createRenderQueueStore();
			const calls: string[] = [];
			const execute = vi.fn(async (next: RenderQueueJob, options) => {
				calls.push(next.id);
				options.onProgress({
					phase: 'rendering',
					framesDone: 1,
					totalFrames: 2,
					progress: 0.5
				});
				if (next.id === 'a') {
					await new Promise<void>((_resolve, reject) => {
						options.signal.addEventListener('abort', () =>
							reject(new DOMException('cancelled', 'AbortError'))
						);
					});
				}
				return {
					kind: 'artifact' as const,
					savedPath: `exports/${next.id}.mp4`,
					outputLabel: `${next.id}.mp4`,
					fileSize: 2
				};
			});
			const runner = new RenderQueueRunner(queue, execute);
			runner.start();
			queue.enqueue([job('a'), job('b')]);
			await waitUntil(() => expect(get(queue).activeJobId).toBe('a'));
			expect(get(queue).jobs[0]?.progress).toBe(0.5);
			runner.cancel('a');

			await waitUntil(() => expect(get(queue).jobs[1]?.status).toBe('completed'));
			expect(calls).toEqual(['a', 'b']);
			expect(get(queue).jobs[0]?.status).toBe('cancelled');
			runner.stop();
		});
	});

	it.each([false, true])(
		'stops draining the queue until restarted (active render: %s)',
		async (active) => {
			const queue = createRenderQueueStore();
			const execute = vi.fn<RenderQueueExecutor>(async (next, { signal }) => {
				if (active && next.id === 'a')
					await new Promise<never>((_resolve, reject) => {
						signal.addEventListener('abort', () =>
							reject(new DOMException('cancelled', 'AbortError'))
						);
					});
				return {
					kind: 'artifact',
					savedPath: `exports/${next.id}.mp4`,
					outputLabel: `${next.id}.mp4`,
					fileSize: 2
				};
			});
			const runner = new RenderQueueRunner(queue, execute);
			try {
				runner.start();
				queue.enqueue([job('a'), job('b')]);
				if (active) await waitUntil(() => expect(get(queue).activeJobId).toBe('a'));
				runner.stop();
				if (active) await waitUntil(() => expect(get(queue).jobs[0]?.status).toBe('cancelled'));
				// Drain queued microtasks as well as the cancelled render's finally block.
				await new Promise((resolve) => setTimeout(resolve, 0));
				expect(execute.mock.calls.map(([next]) => next.id)).toEqual(active ? ['a'] : []);
				expect(get(queue).jobs[1]?.status).toBe('queued');
				runner.start();
				await waitUntil(() => expect(get(queue).jobs[1]?.status).toBe('completed'));
				expect(execute.mock.calls.map(([next]) => next.id)).toEqual(['a', 'b']);
			} finally {
				queue.clearAll();
				runner.stop();
			}
		}
	);
});
