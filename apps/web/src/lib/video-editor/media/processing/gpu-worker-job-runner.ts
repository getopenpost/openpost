import { abortError } from '#lib/errors.ts';
import { abortable } from '#lib/abortable.ts';
import type { MediaMetadata, ProjectAssetImporter } from '@openpost/editor-shared/media';
import {
	mediaTaskId,
	type MediaTaskKind,
	type MediaTaskUpdate,
	type StartMediaTask
} from '../media-tasks.svelte';

const PROGRESS_EMIT_INTERVAL_MS = 150;
const PROGRESS_EMIT_MIN_DELTA = 0.01;

export type GpuWorkerResponse<TStage extends string, TResult> =
	| {
			type: 'progress';
			jobId: string;
			stage: TStage;
			progress: number;
			etaSeconds?: number | null;
			receivedBytes?: number;
			totalBytes?: number;
	  }
	| { type: 'complete'; jobId: string; result: TResult }
	| { type: 'error'; jobId: string; error: string }
	| { type: 'cancelled'; jobId: string };

export interface GpuJobWorkerRequest {
	type: string;
	jobId: string;
}

export interface GpuJobWorker {
	onmessage: ((event: MessageEvent) => void) | null;
	onerror: ((event: ErrorEvent) => void) | null;
	postMessage(message: GpuJobWorkerRequest): void;
	terminate(): void;
}

/** Model-independent I/O a GPU media service injects. */
export interface GpuWorkerJobDependencies {
	createWorker: () => GpuJobWorker;
	resolveSource: (media: MediaMetadata) => Promise<Blob>;
	importVideo: (
		file: File,
		options: { projectId: string; tags?: string[] }
	) => Promise<MediaMetadata>;
	rollbackImport: (projectId: string, mediaId: string) => Promise<void>;
	readScratch: (jobId: string) => Promise<File | null>;
	removeScratch: (jobId: string) => Promise<void>;
}

/** App-wide owners shared by every GPU media service. */
export interface GpuWorkerJobRuntime {
	acquireGpu: (signal: AbortSignal) => Promise<() => void>;
	tasks: {
		start(input: StartMediaTask): number;
		update(id: string, patch: MediaTaskUpdate, revision?: number): void;
		finish(id: string, revision?: number): void;
	};
	removePooledMedia: (mediaId: string) => void;
}

export interface GpuWorkerJobInput<TParams> {
	readonly jobId: string;
	readonly media: MediaMetadata;
	readonly projectId: string;
	readonly params: TParams;
}

export interface GpuWorkerJobAdapter<TParams, TResult> {
	taskKind: MediaTaskKind;
	logger: { error(message: string, ...details: unknown[]): void };
	messages: {
		cancelled: string;
		crashed: string;
		emptyRender: string;
		importCancelled: string;
	};
	buildRequest: (job: GpuWorkerJobInput<TParams>, source: Blob) => GpuJobWorkerRequest;
	outputFileName: (job: GpuWorkerJobInput<TParams>, result: TResult) => string;
	/** Tags for the imported output. Project asset importers also receive a leading `video` tag. */
	outputTags: (job: GpuWorkerJobInput<TParams>) => string[];
}

interface RunnerJob<TParams> extends GpuWorkerJobInput<TParams> {
	importAsset?: ProjectAssetImporter;
	taskId: string;
	taskRevision: number;
	cancelled: boolean;
	dispatched: boolean;
	controller: AbortController;
	releaseGpu?: () => void;
	resolve: (media: MediaMetadata) => void;
	reject: (error: Error) => void;
}

/**
 * Runs one GPU media job at a time in a lazily created worker. Jobs are keyed by media ID,
 * hold the shared GPU lease while active, render to an OPFS scratch file and import the result.
 */
export class GpuWorkerJobRunner<TParams, TStage extends string, TResult> {
	private readonly pendingJobs: RunnerJob<TParams>[] = [];
	private readonly jobsByMediaId = new Map<string, RunnerJob<TParams>>();
	private readonly lastEmit = new Map<string, { at: number; progress: number }>();
	private activeJob: RunnerJob<TParams> | null = null;
	private worker: GpuJobWorker | null = null;

	constructor(
		private readonly adapter: GpuWorkerJobAdapter<TParams, TResult>,
		private readonly dependencies: GpuWorkerJobDependencies,
		private readonly runtime: GpuWorkerJobRuntime
	) {}

	isGenerating(mediaId: string): boolean {
		return this.jobsByMediaId.has(mediaId);
	}

	isLoaded(): boolean {
		return this.worker !== null || this.activeJob !== null || this.pendingJobs.length > 0;
	}

	enqueue(
		media: MediaMetadata,
		projectId: string,
		params: TParams,
		importAsset?: ProjectAssetImporter
	): Promise<MediaMetadata> {
		return new Promise((resolve, reject) => {
			const taskId = mediaTaskId(this.adapter.taskKind, media.id);
			const job: RunnerJob<TParams> = {
				jobId: crypto.randomUUID(),
				media,
				projectId,
				params,
				importAsset,
				taskId,
				taskRevision: 0,
				cancelled: false,
				dispatched: false,
				controller: new AbortController(),
				resolve,
				reject
			};
			job.taskRevision = this.runtime.tasks.start({
				id: taskId,
				kind: this.adapter.taskKind,
				mediaId: media.id,
				label: media.fileName,
				stage: 'queued',
				status: 'queued',
				progress: 0,
				onCancel: () => this.cancel(media.id)
			});
			this.jobsByMediaId.set(media.id, job);
			this.pendingJobs.push(job);
			void this.drain();
		});
	}

	cancel(mediaId: string): void {
		const job = this.jobsByMediaId.get(mediaId);
		if (!job || job.cancelled) return;
		job.cancelled = true;
		job.controller.abort();
		const queuedIndex = this.pendingJobs.indexOf(job);
		if (queuedIndex >= 0) {
			this.pendingJobs.splice(queuedIndex, 1);
			this.settle(job, this.cancelledError());
			return;
		}
		if (this.activeJob === job && job.dispatched) {
			this.getWorker().postMessage({ type: 'cancel', jobId: job.jobId });
		}
	}

	cancelAll(): void {
		for (const mediaId of [...this.jobsByMediaId.keys()]) this.cancel(mediaId);
	}

	/** Cancel all work and terminate the worker so it releases its compiled model sessions. */
	unload(): void {
		this.cancelAll();
		const active = this.activeJob;
		this.activeJob = null;
		this.worker?.terminate();
		this.worker = null;
		if (!active) return;
		active.releaseGpu?.();
		if (this.jobsByMediaId.has(active.media.id)) this.settle(active, this.cancelledError());
		void this.dependencies.removeScratch(active.jobId);
		void this.drain();
	}

	private cancelledError(): Error {
		return abortError(this.adapter.messages.cancelled);
	}

	private getWorker(): GpuJobWorker {
		if (this.worker) return this.worker;
		const worker = this.dependencies.createWorker();
		worker.onmessage = (event: MessageEvent<GpuWorkerResponse<TStage, TResult>>) => {
			void this.handleWorkerMessage(event.data);
		};
		worker.onerror = (event) => {
			this.adapter.logger.error(this.adapter.messages.crashed, event);
			const active = this.activeJob;
			this.activeJob = null;
			worker.terminate();
			this.worker = null;
			if (active) {
				active.releaseGpu?.();
				this.settle(active, new Error(event.message || this.adapter.messages.crashed));
				void this.dependencies.removeScratch(active.jobId);
			}
			void this.drain();
		};
		this.worker = worker;
		return worker;
	}

	private emitProgress(
		job: RunnerJob<TParams>,
		progress: number,
		stage: TStage | 'rendering',
		etaSeconds?: number | null,
		receivedBytes?: number,
		totalBytes?: number
	): void {
		const last = this.lastEmit.get(job.jobId);
		const now = Date.now();
		if (
			last &&
			now - last.at < PROGRESS_EMIT_INTERVAL_MS &&
			Math.abs(progress - last.progress) < PROGRESS_EMIT_MIN_DELTA &&
			progress < 1
		) {
			return;
		}
		this.lastEmit.set(job.jobId, { at: now, progress });
		this.runtime.tasks.update(
			job.taskId,
			{ stage, status: 'running', progress, etaSeconds, receivedBytes, totalBytes },
			job.taskRevision
		);
	}

	private settle(job: RunnerJob<TParams>, result: MediaMetadata | Error): void {
		this.jobsByMediaId.delete(job.media.id);
		this.lastEmit.delete(job.jobId);
		this.runtime.tasks.finish(job.taskId, job.taskRevision);
		if (result instanceof Error) job.reject(result);
		else job.resolve(result);
	}

	private async drain(): Promise<void> {
		if (this.activeJob) return;
		const job = this.pendingJobs.shift();
		if (!job) return;
		this.activeJob = job;
		try {
			job.releaseGpu = await this.runtime.acquireGpu(job.controller.signal);
			this.runtime.tasks.update(
				job.taskId,
				{ stage: 'preparing', status: 'running', progress: 0 },
				job.taskRevision
			);
			const source = await abortable(
				this.dependencies.resolveSource(job.media),
				job.controller.signal,
				() => this.cancelledError()
			);
			if (job.cancelled) throw this.cancelledError();
			job.dispatched = true;
			this.getWorker().postMessage(this.adapter.buildRequest(job, source));
		} catch (error) {
			this.activeJob = null;
			job.releaseGpu?.();
			this.settle(job, error instanceof Error ? error : new Error(String(error)));
			void this.drain();
		}
	}

	private async handleWorkerMessage(message: GpuWorkerResponse<TStage, TResult>): Promise<void> {
		const job = this.activeJob;
		if (!job || job.jobId !== message.jobId) return;
		if (message.type === 'progress') {
			if (!job.cancelled) {
				this.emitProgress(
					job,
					message.progress,
					message.stage,
					message.etaSeconds,
					message.receivedBytes,
					message.totalBytes
				);
			}
			return;
		}

		this.activeJob = null;
		job.releaseGpu?.();
		try {
			if (job.cancelled || message.type === 'cancelled') {
				this.settle(job, this.cancelledError());
			} else if (message.type === 'error') {
				this.settle(job, new Error(message.error));
			} else {
				this.settle(job, await this.importResult(job, message.result));
			}
		} catch (error) {
			if (this.jobsByMediaId.has(job.media.id))
				this.settle(job, error instanceof Error ? error : new Error(String(error)));
		} finally {
			await this.dependencies.removeScratch(job.jobId);
			void this.drain();
		}
	}

	private async importResult(job: RunnerJob<TParams>, result: TResult): Promise<MediaMetadata> {
		this.emitProgress(job, 1, 'rendering', 0);
		const rendered = await this.dependencies.readScratch(job.jobId);
		if (!rendered?.size) throw new Error(this.adapter.messages.emptyRender);
		if (job.cancelled) throw this.cancelledError();
		const file = new File([rendered], this.adapter.outputFileName(job, result), {
			type: 'video/mp4'
		});
		const tags = this.adapter.outputTags(job);
		const imported = job.importAsset
			? await job.importAsset(file, { projectId: job.projectId, tags: ['video', ...tags] })
			: await this.dependencies.importVideo(file, { projectId: job.projectId, tags });
		if (!imported) throw new Error(this.adapter.messages.importCancelled);
		if (job.cancelled) {
			if (job.importAsset) this.runtime.removePooledMedia(imported.id);
			else await this.dependencies.rollbackImport(job.projectId, imported.id);
			throw this.cancelledError();
		}
		return imported;
	}
}
