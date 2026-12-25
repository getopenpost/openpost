import { captureTelemetryEvent } from '@openpost/telemetry';
import { downloadBlob } from '@openpost/editor-shared/download-blob';
import { m } from '#lib/paraglide/messages.js';
import { toUserMessage } from '#lib/errors.ts';
import { projectForRenderJob } from './render-queue-job';
import { estimateExportSeconds } from './export-fixes';
import { recordExportSpeed } from './export-speed';
import type { RenderExportProgress } from '../media/render-export';
import { renderQueueStore, type RenderQueueJob, type RenderQueueStore } from './render-queue-store';
import type { ExportPathReport, RenderExportResult } from '../media/persist-rendered-export';

function pathReport(artifact: RenderExportResult): ExportPathReport {
	return {
		renderPath: artifact.renderPath,
		fallbackReason: artifact.fallbackReason,
		reencodedSeconds: artifact.reencodedSeconds,
		cachedSeconds: artifact.cachedSeconds
	};
}

export type QueueExecutionResult =
	| {
			kind: 'artifact';
			savedPath: string;
			outputLabel: string;
			fileSize: number;
			result?: ExportPathReport;
			/** Workspace Media id when the job was sent to a post. */
			mediaId?: string;
	  }
	| {
			kind: 'directory';
			savedPath: string;
			outputLabel: string;
			fileSize: number;
	  }
	| {
			kind: 'external-directory';
			savedPath: null;
			outputLabel: string;
			fileSize: number;
	  }
	| {
			kind: 'download';
			savedPath: null;
			outputLabel: string;
			fileSize: number;
	  };

export type RenderQueueExecutor = (
	job: RenderQueueJob,
	options: {
		signal: AbortSignal;
		onProgress: (progress: RenderExportProgress) => void;
	}
) => Promise<QueueExecutionResult>;

/**
 * Folders picked for image-sequence jobs in this session. A picked folder
 * cannot be persisted, so a job restored after a reload writes a ZIP instead.
 */
export const sequenceDirectoryHandles = new Map<string, FileSystemDirectoryHandle>();

/** Upload a finished file to Workspace Media when the job is for a post. */
async function deliver(
	job: RenderQueueJob,
	artifact: RenderExportResult,
	options: {
		signal: AbortSignal;
		onProgress: (progress: RenderExportProgress) => void;
	}
): Promise<string | undefined> {
	if (job.destination !== 'post' || !job.workspaceId) return undefined;
	const totalFrames = Math.max(0, job.settings.range.endFrame - job.settings.range.startFrame);
	options.onProgress({
		phase: 'uploading',
		progress: 0.99,
		framesDone: totalFrames,
		totalFrames
	});
	const { sendToOpenPost } = await import('../send-to-openpost');
	const uploaded = await sendToOpenPost({
		workspaceId: job.workspaceId,
		blob: artifact.blob,
		fileName: artifact.fileName,
		signal: options.signal
	});
	return uploaded.mediaId;
}

async function executeRenderJob(
	job: RenderQueueJob,
	options: {
		signal: AbortSignal;
		onProgress: (progress: RenderExportProgress) => void;
	}
): Promise<QueueExecutionResult> {
	const { renderVideoExport, renderAudioExport, renderImageSequenceExport } =
		await import('../media/render-execution');
	const project = projectForRenderJob(job);
	const range = job.settings.range;
	if (
		job.settings.format === 'mp3' ||
		job.settings.format === 'aac' ||
		job.settings.format === 'wav'
	) {
		const artifact = await renderAudioExport(project, {
			format: job.settings.format,
			range,
			plan: job.plan,
			signal: options.signal,
			onProgress: options.onProgress
		});
		return {
			kind: 'artifact',
			savedPath: artifact.relPath,
			outputLabel: artifact.fileName,
			fileSize: artifact.blob.size,
			result: pathReport(artifact),
			mediaId: await deliver(job, artifact, options)
		};
	}
	if (
		job.settings.format === 'png-sequence' ||
		job.settings.format === 'jpeg-sequence' ||
		job.settings.format === 'webp-sequence'
	) {
		const format =
			job.settings.format === 'png-sequence'
				? 'png'
				: job.settings.format === 'webp-sequence'
					? 'webp'
					: 'jpeg';
		const directory = sequenceDirectoryHandles.get(job.id);
		const { result } = await renderImageSequenceExport({
			project,
			destination: directory ?? 'zip',
			options: {
				format,
				width: job.settings.width,
				height: job.settings.height,
				range,
				jpegQuality: job.settings.jpegQuality
			},
			signal: options.signal,
			onProgress: options.onProgress
		});
		if (result.kind === 'workspace-directory') {
			return {
				kind: 'directory',
				savedPath: result.relPath,
				outputLabel: result.directoryName,
				fileSize: result.totalBytes
			};
		}
		if (result.kind === 'zip') {
			if (result.savedToWorkspace && result.relPath) {
				return {
					kind: 'artifact',
					savedPath: result.relPath,
					outputLabel: result.fileName,
					fileSize: result.blob.size
				};
			}
			if (typeof document === 'undefined') {
				throw new Error('Download not supported in this environment and workspace save failed', {
					cause: result.workspaceSaveError
				});
			}
			downloadBlob(result.blob, result.fileName);
			return {
				kind: 'download',
				savedPath: null,
				outputLabel: result.fileName,
				fileSize: result.blob.size
			};
		}
		// External directory-handle: truthfully no workspace path; expose directory name for display.
		return {
			kind: 'external-directory',
			savedPath: null,
			outputLabel: result.directoryName,
			fileSize: result.totalBytes
		};
	}
	const artifact = await renderVideoExport(project, {
		format: job.settings.format,
		codec: job.settings.codec,
		quality: job.settings.quality,
		width: job.settings.width,
		height: job.settings.height,
		subtitleMode: job.settings.subtitleMode,
		range,
		plan: job.plan,
		signal: options.signal,
		onProgress: options.onProgress
	});
	return {
		kind: 'artifact',
		savedPath: artifact.relPath,
		outputLabel: artifact.fileName,
		fileSize: artifact.blob.size,
		result: pathReport(artifact),
		mediaId: await deliver(job, artifact, options)
	};
}

/** Teaches the dialog's estimate how long this export took against its model. */
function learnExportSpeed(
	job: RenderQueueJob,
	report: ExportPathReport,
	fileSize: number,
	started: number
): void {
	const fps = Math.max(1, job.snapshot.fps);
	const totalSeconds = (job.settings.range.endFrame - job.settings.range.startFrame) / fps;
	// Do not skew render speed estimates when most of the video came from the piece store.
	if (report.renderPath === 'render' && (report.cachedSeconds ?? 0) > totalSeconds * 0.25) return;
	const modelled = estimateExportSeconds({
		kind: report.renderPath,
		estimatedBytes: fileSize,
		durationSeconds: totalSeconds,
		width: job.settings.width,
		height: job.settings.height,
		fps
	});
	recordExportSpeed(report.renderPath, modelled, (performance.now() - started) / 1000);
}

export class RenderQueueRunner {
	#running = false;
	#scheduled = false;
	#unsubscribe: (() => void) | null = null;
	#controllers = new Map<string, AbortController>();

	constructor(
		private readonly queue: RenderQueueStore,
		private readonly execute: RenderQueueExecutor = executeRenderJob
	) {}

	start(): void {
		if (this.#unsubscribe) return;
		this.#unsubscribe = this.queue.subscribe(() => this.#schedule());
		this.#schedule();
	}

	stop(): void {
		this.#unsubscribe?.();
		this.#unsubscribe = null;
		for (const controller of this.#controllers.values()) controller.abort();
		this.#controllers.clear();
	}

	cancel(jobId: string): void {
		const controller = this.#controllers.get(jobId);
		if (controller) controller.abort();
		else this.queue.cancel(jobId);
	}

	#schedule(): void {
		if (!this.#unsubscribe || this.#scheduled || this.#running) return;
		this.#scheduled = true;
		queueMicrotask(() => {
			this.#scheduled = false;
			void this.#drain();
		});
	}

	async #drain(): Promise<void> {
		if (!this.#unsubscribe || this.#running) return;
		const job = this.queue.next();
		if (!job || !this.queue.markRendering(job.id)) return;
		this.#running = true;
		const controller = new AbortController();
		this.#controllers.set(job.id, controller);
		const started = performance.now();
		try {
			const result = await this.execute(job, {
				signal: controller.signal,
				onProgress: (progress) => this.queue.updateProgress(job.id, progress)
			});
			const pathResult = result.kind === 'artifact' ? result.result : undefined;
			if (pathResult) learnExportSpeed(job, pathResult, result.fileSize, started);
			captureTelemetryEvent('video export completed', {
				format: job.settings.format,
				variant_count: 1,
				editor: 'video',
				render_path: pathResult?.renderPath
			});
			this.queue.markCompleted(job.id, {
				savedPath: result.savedPath,
				outputLabel: result.outputLabel,
				fileSize: result.fileSize,
				result: pathResult,
				mediaId: result.kind === 'artifact' ? result.mediaId : undefined
			});
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') {
				this.queue.markCancelled(job.id);
			} else {
				captureTelemetryEvent('video export failed', {
					editor: 'video',
					format: job.settings.format,
					error_kind: 'export_failed'
				});
				// The queue shows this sentence with Retry, so it never carries raw exception text.
				this.queue.markFailed(job.id, toUserMessage(error, m.video_editor_export_failed()));
			}
		} finally {
			sequenceDirectoryHandles.delete(job.id);
			this.#controllers.delete(job.id);
			this.#running = false;
			this.#schedule();
		}
	}
}

export const renderQueueRunner = new RenderQueueRunner(renderQueueStore);
