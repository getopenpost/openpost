/**
 * Files being added to the Media Library from the page itself (drop, paste or
 * the file picker). Each one shows as a tile at once, from a local preview.
 *
 * The queue outlives the page: leaving Media keeps uploads running, and coming
 * back shows them again. Tiles belong to the actor and Workspace that started
 * them, so another scope never sees them.
 */
import { captureTelemetryEvent } from '@openpost/telemetry';
import { mediaQueryKeys } from '@openpost/query-catalog';
import {
	MEDIA_IMAGE_MAX_BYTES,
	MEDIA_VIDEO_MAX_BYTES,
	isVideoMediaFile,
	mediaFileSignature,
	mediaInputRejection,
	selectMediaInputFiles,
	type MediaInputRejectionReason,
	type MediaInputRules
} from '#lib/media-input.ts';
import { uploadMediaFile } from '#lib/media-upload-client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent,
	type QueryMutationSession
} from '#lib/query/authorization-boundary.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { showToast } from '#lib/toast.ts';
import { videoPreparationErrorMessage } from '#lib/video/errors.ts';

/** Files one drop, paste or pick may add. */
export const MEDIA_WALL_UPLOAD_LIMIT = 50;
const PARALLEL_UPLOADS = 2;
const ACCEPT = ['image/*', 'video/*', 'audio/*'];

export interface MediaUploadTarget {
	scopeKey: string;
	workspaceID: string;
	tagID?: string;
}

export interface WallUpload extends MediaUploadTarget {
	id: string;
	file: File;
	kind: 'image' | 'video' | 'audio';
	previewURL: string;
	status: 'waiting' | 'uploading' | 'done' | 'failed';
	/** 0 to 1, or null while the current step has no measure. */
	progress: number | null;
	error: string;
	/** False when the file itself is the problem, so trying again cannot help. */
	canRetry: boolean;
	mediaID: string;
}

function mediaInputErrorMessage(
	name: string,
	reason: MediaInputRejectionReason,
	maximum: number
): string {
	switch (reason) {
		case 'empty':
			return m.media_upload_empty_file({ name });
		case 'unsupported':
			return m.media_upload_unsupported({ name });
		case 'video_too_large':
			return m.media_upload_video_too_large({ name });
		case 'file_too_large':
			return m.media_upload_file_too_large({ name });
		case 'duplicate':
			return m.media_upload_duplicates();
		case 'capacity':
			return m.media_upload_too_many({ maximum });
	}
}

function fileKind(file: File): WallUpload['kind'] {
	if (isVideoMediaFile(file)) return 'video';
	return file.type.startsWith('audio/') ? 'audio' : 'image';
}

interface QueuedUpload extends WallUpload {
	session: QueryMutationSession;
}

class MediaUploads {
	items = $state.raw<QueuedUpload[]>([]);
	#controllers = new Map<string, AbortController>();
	#listeners = new Map<(mediaIDs: string[]) => void, string>();
	#settled: QueuedUpload[] = [];

	/** True while any file is still on its way. */
	readonly active = $derived(
		this.items.some((item) => item.status === 'waiting' || item.status === 'uploading')
	);

	forScope(scopeKey: string): WallUpload[] {
		return this.items.filter((item) => item.scopeKey === scopeKey);
	}

	/** Calls back when a run of uploads ends. While nobody listens, failures become toasts. */
	listen(scopeKey: string, onFinished: (mediaIDs: string[]) => void): () => void {
		this.#listeners.set(onFinished, scopeKey);
		return () => this.#listeners.delete(onFinished);
	}

	add(files: File[], target: MediaUploadTarget): void {
		const rules: MediaInputRules = {
			accept: ACCEPT,
			maxBytes: MEDIA_IMAGE_MAX_BYTES,
			maxVideoBytes: MEDIA_VIDEO_MAX_BYTES,
			maxFiles: MEDIA_WALL_UPLOAD_LIMIT
		};
		const pending = this.forScope(target.scopeKey);
		const { rejected } = selectMediaInputFiles(
			files,
			rules,
			pending.map((item) => mediaFileSignature(item.file))
		);
		const reasons = new Map(rejected.map(({ file, reason }) => [file, reason]));
		const skipped = [...reasons.values()].find(
			(reason) => reason === 'duplicate' || reason === 'capacity'
		);
		if (skipped) showToast(mediaInputErrorMessage('', skipped, MEDIA_WALL_UPLOAD_LIMIT), 'error');

		const session = captureQueryMutationSession();
		const additions = files.flatMap<QueuedUpload>((file) => {
			const reason = reasons.get(file);
			if (reason === 'duplicate' || reason === 'capacity') return [];
			const kind = fileKind(file);
			return [
				{
					...target,
					session,
					id: crypto.randomUUID(),
					file,
					kind,
					previewURL: !reason && kind !== 'audio' ? URL.createObjectURL(file) : '',
					status: reason ? 'failed' : 'waiting',
					progress: 0,
					error: reason ? mediaInputErrorMessage(file.name, reason, MEDIA_WALL_UPLOAD_LIMIT) : '',
					canRetry: !reason,
					mediaID: ''
				}
			];
		});
		this.items = [...additions, ...this.items];
		this.#pump();
	}

	retry(id: string): void {
		const item = this.items.find((entry) => entry.id === id);
		if (!item?.canRetry || item.status !== 'failed') return;
		this.#patch(id, {
			status: 'waiting',
			progress: 0,
			error: '',
			session: captureQueryMutationSession()
		});
		this.#pump();
	}

	/** Takes a tile away, stopping its upload when it is still running. */
	remove(id: string): void {
		this.#controllers.get(id)?.abort();
		const item = this.items.find((entry) => entry.id === id);
		if (item?.previewURL) URL.revokeObjectURL(item.previewURL);
		this.items = this.items.filter((entry) => entry.id !== id);
	}

	#patch(id: string, patch: Partial<QueuedUpload>): void {
		this.items = this.items.map((item) => (item.id === id ? { ...item, ...patch } : item));
	}

	#pump(): void {
		while (this.#controllers.size < PARALLEL_UPLOADS) {
			const next = this.items.find((item) => item.status === 'waiting');
			if (!next) break;
			if (queryMutationSessionIsCurrent(next.session)) void this.#upload(next);
			else this.remove(next.id);
		}
		if (this.#controllers.size > 0 || !this.#settled.length) return;
		const settled = this.#settled;
		this.#settled = [];
		void this.#flushSettled(settled);
	}

	async #upload(item: QueuedUpload): Promise<void> {
		const { session } = item;
		const controller = new AbortController();
		this.#controllers.set(item.id, controller);
		this.#patch(item.id, { status: 'uploading' });
		try {
			const result = await uploadMediaFile({
				workspaceId: item.workspaceID,
				file: item.file,
				source: 'upload',
				retentionClass: 'library',
				tagId: item.tagID,
				signal: controller.signal,
				onProgress: ({ fraction, indeterminate }) =>
					this.#patch(item.id, {
						progress: indeterminate ? null : Math.max(0, Math.min(1, fraction))
					})
			});
			if (controller.signal.aborted || !queryMutationSessionIsCurrent(session)) {
				this.remove(item.id);
				return;
			}
			const done = { ...item, status: 'done' as const, progress: 1, mediaID: result.id };
			this.#patch(item.id, done);
			this.#settled.push(done);
		} catch (cause) {
			if (controller.signal.aborted || !queryMutationSessionIsCurrent(session)) {
				this.remove(item.id);
			} else {
				const error = videoPreparationErrorMessage(cause, m.media_picker_upload_failed());
				this.#patch(item.id, {
					status: 'failed',
					error,
					canRetry: !mediaInputRejection(item.file, {
						accept: ACCEPT,
						maxBytes: MEDIA_IMAGE_MAX_BYTES,
						maxVideoBytes: MEDIA_VIDEO_MAX_BYTES,
						maxFiles: MEDIA_WALL_UPLOAD_LIMIT
					})
				});
				if (this.#listeners.size === 0) showToast(`${item.file.name}: ${error}`, 'error');
			}
		} finally {
			this.#controllers.delete(item.id);
			this.#pump();
		}
	}

	/** One refresh per Workspace, even when two libraries shared the queue. */
	async #flushSettled(settled: QueuedUpload[]): Promise<void> {
		const current = settled.filter((item) => queryMutationSessionIsCurrent(item.session));
		const workspaces = new Map(current.map((item) => [item.workspaceID, item.session]));
		try {
			await Promise.all(
				[...workspaces].map(([workspaceID, session]) =>
					reconcileQueryMutation(queryClient, session, {
						invalidate: [{ queryKey: mediaQueryKeys.lists(workspaceID) }]
					})
				)
			);
		} finally {
			const settledIDs = new Set(settled.map((item) => item.id));
			for (const item of settled) {
				if (item.previewURL) URL.revokeObjectURL(item.previewURL);
			}
			this.items = this.items.filter((entry) => !settledIDs.has(entry.id));
		}
		const finished = current.filter((item) => queryMutationSessionIsCurrent(item.session));
		if (!finished.length) return;
		captureTelemetryEvent('media uploaded', { count: finished.length, source: 'upload' });
		for (const [listener, scopeKey] of this.#listeners) {
			const ids = finished.filter((item) => item.scopeKey === scopeKey).map((item) => item.mediaID);
			if (ids.length) listener(ids);
		}
	}
}

export const mediaUploads = new MediaUploads();
