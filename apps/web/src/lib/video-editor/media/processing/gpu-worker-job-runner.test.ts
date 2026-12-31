import { describe, expect, it, vi } from 'vitest';
import type { MediaMetadata, ProjectAssetImporter } from '@openpost/editor-shared/media';
import {
	GpuWorkerJobRunner,
	type GpuJobWorker,
	type GpuWorkerJobDependencies,
	type GpuWorkerResponse
} from './gpu-worker-job-runner';

type Stage = 'preparing' | 'rendering';
type Response = GpuWorkerResponse<Stage, { label: string }>;

class FakeWorker implements GpuJobWorker {
	onmessage: GpuJobWorker['onmessage'] = null;
	onerror: GpuJobWorker['onerror'] = null;
	readonly posted: { type: string; jobId: string }[] = [];
	terminated = false;

	postMessage(message: { type: string; jobId: string }): void {
		this.posted.push(message);
	}

	terminate(): void {
		this.terminated = true;
	}

	reply(message: Response): void {
		this.onmessage?.(new MessageEvent('message', { data: message }));
	}

	crash(message: string): void {
		// SAFETY: the runner reads only `message` from the worker error event, which Node does not define.
		this.onerror?.({ message } as ErrorEvent);
	}

	lastRequest(): { type: string; jobId: string } {
		const request = this.posted.at(-1);
		if (!request) throw new Error('The worker received no request.');
		return request;
	}
}

function media(id: string): MediaMetadata {
	// SAFETY: the runner reads only id, fileName and fps from source media.
	return { id, fileName: `${id}.mp4`, fps: 30, mimeType: 'video/mp4' } as MediaMetadata;
}

async function waitForRunRequest(
	workers: readonly FakeWorker[],
	workerIndex = 0,
	expectedRuns = 1
): Promise<FakeWorker> {
	await vi.waitFor(() => {
		const worker = workers[workerIndex];
		expect(worker).toBeDefined();
		expect(worker!.posted.filter((message) => message.type === 'run')).toHaveLength(expectedRuns);
	});
	return workers[workerIndex]!;
}

function setup(overrides: Partial<GpuWorkerJobDependencies> = {}) {
	const workers: FakeWorker[] = [];
	const lease = { acquired: 0, released: 0 };
	const finishedTasks: string[] = [];
	const removedScratch: string[] = [];
	const rolledBack: string[] = [];
	const removedFromPool: string[] = [];
	const imports: { name: string; tags?: string[] }[] = [];
	const dependencies: GpuWorkerJobDependencies = {
		createWorker: () => {
			const worker = new FakeWorker();
			workers.push(worker);
			return worker;
		},
		resolveSource: async () => new Blob(['source']),
		importVideo: async (file, options) => {
			imports.push({ name: file.name, tags: options.tags });
			return media(`imported-${imports.length}`);
		},
		rollbackImport: async (_projectId, mediaId) => {
			rolledBack.push(mediaId);
		},
		readScratch: async () => new File(['rendered'], 'scratch.mp4'),
		removeScratch: async (jobId) => {
			removedScratch.push(jobId);
		},
		...overrides
	};
	const runner = new GpuWorkerJobRunner<number, Stage, { label: string }>(
		{
			taskKind: 'upscale',
			logger: { error: () => {} },
			messages: {
				cancelled: 'Job was cancelled.',
				crashed: 'Worker crashed.',
				emptyRender: 'Render produced no file.',
				importCancelled: 'Import was cancelled.'
			},
			buildRequest: (job, source) => ({ type: 'run', jobId: job.jobId, size: source.size }),
			outputFileName: (job, result) => `${job.media.id}-${result.label}.mp4`,
			outputTags: (job) => ['generated', `factor-${job.params}`]
		},
		dependencies,
		{
			acquireGpu: async () => {
				lease.acquired++;
				let released = false;
				return () => {
					if (released) return;
					released = true;
					lease.released++;
				};
			},
			tasks: {
				start: () => 1,
				update: () => {},
				finish: (id) => {
					finishedTasks.push(id);
				}
			},
			removePooledMedia: (mediaId) => {
				removedFromPool.push(mediaId);
			}
		}
	);
	return {
		runner,
		workers,
		lease,
		finishedTasks,
		removedScratch,
		rolledBack,
		removedFromPool,
		imports
	};
}

describe('GpuWorkerJobRunner', () => {
	it('imports a completed render with adapter file name and tags, then releases the lease', async () => {
		const { runner, workers, lease, removedScratch, imports } = setup();
		const result = runner.enqueue(media('clip'), 'project', 2);
		const worker = await waitForRunRequest(workers);

		const request = worker.lastRequest();
		expect(request).toEqual({ type: 'run', jobId: request.jobId, size: 6 });
		worker.reply({ type: 'complete', jobId: request.jobId, result: { label: 'done' } });

		await expect(result).resolves.toMatchObject({ id: 'imported-1' });
		expect(imports).toEqual([{ name: 'clip-done.mp4', tags: ['generated', 'factor-2'] }]);
		expect(lease).toEqual({ acquired: 1, released: 1 });
		expect(removedScratch).toEqual([request.jobId]);
		expect(runner.isGenerating('clip')).toBe(false);
	});

	it('passes a leading video tag to a project asset importer', async () => {
		const { runner, workers } = setup();
		const assetImports: string[][] = [];
		const importAsset: ProjectAssetImporter = async (_file, options) => {
			assetImports.push(options.tags ?? []);
			return media('asset');
		};
		const result = runner.enqueue(media('clip'), 'project', 4, importAsset);
		const worker = await waitForRunRequest(workers);
		worker.reply({ type: 'complete', jobId: worker.lastRequest().jobId, result: { label: 'x' } });

		await expect(result).resolves.toMatchObject({ id: 'asset' });
		expect(assetImports).toEqual([['video', 'generated', 'factor-4']]);
	});

	it('cancels a queued job without dispatching it', async () => {
		const { runner, workers, finishedTasks } = setup();
		const first = runner.enqueue(media('first'), 'project', 2);
		const second = runner.enqueue(media('second'), 'project', 2);
		const worker = await waitForRunRequest(workers);
		expect(worker.posted).toHaveLength(1);

		runner.cancel('second');
		await expect(second).rejects.toMatchObject({ name: 'AbortError' });
		expect(finishedTasks).toEqual(['upscale:second']);
		expect(runner.isGenerating('second')).toBe(false);

		worker.reply({ type: 'complete', jobId: worker.lastRequest().jobId, result: { label: 'ok' } });
		await expect(first).resolves.toBeDefined();
		await vi.waitFor(() => expect(runner.isGenerating('first')).toBe(false));
		expect(worker.posted).toHaveLength(1);
	});

	it('asks the worker to stop a dispatched job and starts the next job after it confirms', async () => {
		const { runner, workers, lease, removedScratch } = setup();
		const first = runner.enqueue(media('first'), 'project', 2);
		const second = runner.enqueue(media('second'), 'project', 2);
		const worker = await waitForRunRequest(workers);
		const firstJobId = worker.lastRequest().jobId;

		runner.cancel('first');
		expect(worker.posted.at(-1)).toEqual({ type: 'cancel', jobId: firstJobId });
		expect(lease.released).toBe(0);

		worker.reply({ type: 'cancelled', jobId: firstJobId });
		await expect(first).rejects.toMatchObject({ name: 'AbortError' });
		await waitForRunRequest(workers, 0, 2);
		expect(removedScratch).toContain(firstJobId);
		expect(lease).toEqual({ acquired: 2, released: 1 });
		expect(worker.lastRequest().type).toBe('run');
		expect(worker.lastRequest().jobId).not.toBe(firstJobId);

		worker.reply({ type: 'complete', jobId: worker.lastRequest().jobId, result: { label: 'ok' } });
		await expect(second).resolves.toBeDefined();
	});

	it('terminates a crashed worker, releases the lease and runs the next job in a new worker', async () => {
		const { runner, workers, lease, removedScratch } = setup();
		const first = runner.enqueue(media('first'), 'project', 2);
		const second = runner.enqueue(media('second'), 'project', 2);
		const crashed = await waitForRunRequest(workers);
		const firstJobId = crashed.lastRequest().jobId;

		crashed.crash('GPU device lost');
		await expect(first).rejects.toThrow('GPU device lost');
		const replacement = await waitForRunRequest(workers, 1, 1);

		expect(crashed.terminated).toBe(true);
		expect(removedScratch).toContain(firstJobId);
		expect(lease).toEqual({ acquired: 2, released: 1 });
		expect(workers).toHaveLength(2);
		replacement.reply({
			type: 'complete',
			jobId: replacement.lastRequest().jobId,
			result: { label: 'ok' }
		});
		await expect(second).resolves.toBeDefined();
	});

	it('rolls back a generated import when the job is cancelled while importing', async () => {
		const importStarted = Promise.withResolvers<void>();
		const importFinished = Promise.withResolvers<MediaMetadata>();
		const { runner, workers, rolledBack, lease } = setup({
			importVideo: () => {
				importStarted.resolve();
				return importFinished.promise;
			}
		});
		const result = runner.enqueue(media('clip'), 'project', 2);
		const worker = await waitForRunRequest(workers);
		worker.reply({ type: 'complete', jobId: worker.lastRequest().jobId, result: { label: 'x' } });
		await importStarted.promise;

		runner.cancel('clip');
		importFinished.resolve(media('late'));

		await expect(result).rejects.toMatchObject({ name: 'AbortError' });
		expect(rolledBack).toEqual(['late']);
		expect(lease.released).toBe(1);
	});

	it('removes a project asset from the pool when cancelled while importing', async () => {
		const { runner, workers, removedFromPool, rolledBack } = setup();
		const importStarted = Promise.withResolvers<void>();
		const importFinished = Promise.withResolvers<MediaMetadata>();
		const importAsset: ProjectAssetImporter = () => {
			importStarted.resolve();
			return importFinished.promise;
		};
		const result = runner.enqueue(media('clip'), 'project', 2, importAsset);
		const worker = await waitForRunRequest(workers);
		worker.reply({ type: 'complete', jobId: worker.lastRequest().jobId, result: { label: 'x' } });
		await importStarted.promise;

		runner.cancel('clip');
		importFinished.resolve(media('late-asset'));

		await expect(result).rejects.toMatchObject({ name: 'AbortError' });
		expect(removedFromPool).toEqual(['late-asset']);
		expect(rolledBack).toEqual([]);
	});

	it('unload terminates the worker, rejects active work and releases the lease', async () => {
		const { runner, workers, lease } = setup();
		const result = runner.enqueue(media('clip'), 'project', 2);
		await waitForRunRequest(workers);

		runner.unload();

		await expect(result).rejects.toMatchObject({ name: 'AbortError' });
		expect(workers[0]!.terminated).toBe(true);
		expect(lease).toEqual({ acquired: 1, released: 1 });
		expect(runner.isLoaded()).toBe(false);
	});
});
