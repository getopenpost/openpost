/**
 * Refresh linked local files that changed on disk without losing manual clip edits.
 *
 * Reads handle stats twice (~300 ms apart) to avoid probing a file that an external
 * tool is still writing, reuses `relinkMediaSource` to probe and drop derived caches,
 * and updates every referencing clip across all sequences in one undo entry.
 */
import { get } from 'svelte/store';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { getHandle, getWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { m } from '#lib/paraglide/messages.js';
import { toUserMessage } from '#lib/errors.ts';
import { showToast } from '#lib/toast.ts';
import { hasActiveEditorExport } from '#lib/editor-agent/export-jobs.ts';
import { editorSession } from '../editor.svelte';
import { renderQueueStore } from '../export/render-queue-store';
import {
	applyRefreshedMediaToSequences,
	type RefreshClipLengthMode,
	type RefreshedMediaChange
} from '../timeline/actions/replace-clip-media';
import { mediaLibraryKind } from './library-view';
import { relinkMediaSource } from './media-source-recovery';
import { mediaPool } from './pool.svelte';

const DEFAULT_SETTLE_DELAY_MS = 300;
const KIND_MISMATCH_PREFIX = 'Choose a ';

export type RefreshLengthMode = RefreshClipLengthMode;

export interface RefreshChangedMediaOptions {
	mediaIds?: readonly string[];
	paths?: readonly string[];
	length?: RefreshLengthMode;
	/** Delay between the two size/mtime checks used to detect an active write. Defaults to 300 ms. */
	settleDelayMs?: number;
	/** Optional cancellation predicate checked before probing or applying updates. */
	shouldAbort?: () => boolean;
}

export interface RefreshedMediaEntry {
	id: string;
	path?: string;
	oldDuration: number;
	newDuration: number;
	clipIds: string[];
	shortenedClipIds: string[];
	moreMaterialAvailable: boolean;
}

export interface StillWritingMediaEntry {
	id: string;
	path?: string;
}

export interface FailedRefreshMediaEntry {
	id: string;
	path?: string;
	message: string;
	kindMismatch?: boolean;
}

export interface RefreshChangedMediaResult {
	refreshed: RefreshedMediaEntry[];
	still_writing: StillWritingMediaEntry[];
	failed: FailedRefreshMediaEntry[];
}

interface TargetCandidate {
	media: MediaMetadata;
	handle: FileSystemFileHandle;
	firstSize: number;
	firstMtime: number;
}

function normalizeRelativePath(raw: string): string {
	return raw.normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function isDirectoryHandle(handle: FileSystemHandle): handle is FileSystemDirectoryHandle {
	return handle.kind === 'directory';
}

function isFileHandle(handle: FileSystemHandle): handle is FileSystemFileHandle {
	return handle.kind === 'file';
}

async function resolveHandleAtPath(
	root: FileSystemDirectoryHandle,
	normalizedPath: string
): Promise<FileSystemFileHandle | null> {
	const parts = normalizedPath.split('/').filter(Boolean);
	if (parts.length === 0) return null;
	let current: FileSystemHandle = root;
	for (const part of parts) {
		if (!isDirectoryHandle(current)) return null;
		let found: FileSystemHandle | null = null;
		for await (const entry of current.values()) {
			if (entry.name.normalize('NFC') === part) {
				found = entry;
				break;
			}
		}
		if (!found) return null;
		current = found;
	}
	return isFileHandle(current) ? current : null;
}

async function isSameFileHandle(
	a: FileSystemFileHandle,
	b: FileSystemFileHandle
): Promise<boolean> {
	try {
		return await a.isSameEntry(b);
	} catch {
		return false;
	}
}

async function resolveTargets(options: RefreshChangedMediaOptions): Promise<{
	targets: MediaMetadata[];
	failed: FailedRefreshMediaEntry[];
}> {
	const hasExplicitIds = options.mediaIds !== undefined && options.mediaIds.length > 0;
	const hasExplicitPaths = options.paths !== undefined && options.paths.length > 0;
	const handleMedia = mediaPool.mediaList.filter((entry) => entry.storageType === 'handle');

	if (!hasExplicitIds && !hasExplicitPaths) {
		return { targets: handleMedia, failed: [] };
	}

	const targets: MediaMetadata[] = [];
	const seenIds = new Set<string>();
	const failed: FailedRefreshMediaEntry[] = [];
	const addTarget = (media: MediaMetadata) => {
		if (seenIds.has(media.id)) return;
		seenIds.add(media.id);
		targets.push(media);
	};

	for (const mediaId of options.mediaIds ?? []) {
		const media = mediaPool.get(mediaId);
		if (!media) {
			failed.push({ id: mediaId, message: `Media not found: ${mediaId}` });
			continue;
		}
		if (media.storageType !== 'handle') continue;
		addTarget(media);
	}

	if (hasExplicitPaths) {
		const root = getWorkspaceRoot();
		const bySourcePath = new Map<string, MediaMetadata>();
		for (const entry of handleMedia) {
			if (entry.sourcePath) {
				bySourcePath.set(normalizeRelativePath(entry.sourcePath), entry);
			}
		}
		for (const rawPath of options.paths ?? []) {
			const normalized = normalizeRelativePath(rawPath);
			let matched = bySourcePath.get(normalized);
			if (!matched && root) {
				const handle = await resolveHandleAtPath(root, normalized).catch(() => null);
				if (handle) {
					for (const candidate of handleMedia) {
						if (candidate.fileHandle && (await isSameFileHandle(candidate.fileHandle, handle))) {
							matched = candidate;
							break;
						}
					}
				}
			}
			if (!matched) {
				matched = handleMedia.find(
					(entry) => entry.fileName.normalize('NFC') === normalized && !entry.sourcePath
				);
			}
			if (!matched) {
				failed.push({
					id: '',
					path: rawPath,
					message: m.video_editor_folder_file_missing({ path: rawPath })
				});
				continue;
			}
			addTarget(matched);
		}
	}

	return { targets, failed };
}

async function readStoredStats(media: MediaMetadata): Promise<{
	handle: FileSystemFileHandle | null;
	sizes: number[];
	mtimes: number[];
}> {
	const record = await getHandle('media', media.id).catch(() => undefined);
	// SAFETY: handles stored under kind 'media' are always FileSystemFileHandle.
	const handle = media.fileHandle ?? (record?.handle as FileSystemFileHandle | undefined) ?? null;
	const sizes: number[] = [];
	if (Number.isFinite(media.sourceFileSize)) sizes.push(media.sourceFileSize!);
	if (Number.isFinite(media.fileSize)) sizes.push(media.fileSize);
	if (record && Number.isFinite(record.lastSeenSize)) sizes.push(record.lastSeenSize!);
	const mtimes: number[] = [];
	if (Number.isFinite(media.fileLastModified)) mtimes.push(media.fileLastModified!);
	if (record && Number.isFinite(record.lastSeenMtime)) mtimes.push(record.lastSeenMtime!);
	return { handle, sizes, mtimes };
}

function fileChangedFromStored(
	file: File,
	stored: { sizes: readonly number[]; mtimes: readonly number[] }
): boolean {
	const sizeChanged = stored.sizes.some((size) => file.size !== size);
	const mtimeChanged = stored.mtimes.some((mtime) => file.lastModified !== mtime);
	return sizeChanged || mtimeChanged;
}

function wait(ms: number): Promise<void> {
	if (ms <= 0) return Promise.resolve();
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function roundDuration(seconds: number): number {
	return Math.round(seconds * 1000) / 1000;
}

/**
 * Inspect linked local files, probe any whose size or lastModified changed (after
 * checking they are no longer being written), drop derived caches, and update all
 * referencing clips across every sequence in one undo entry.
 */
export async function refreshChangedMedia(
	options: RefreshChangedMediaOptions = {}
): Promise<RefreshChangedMediaResult> {
	const length = options.length ?? 'keep';
	const settleDelayMs = options.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS;
	const shouldAbort = options.shouldAbort ?? (() => false);
	const refreshed: RefreshedMediaEntry[] = [];
	const still_writing: StillWritingMediaEntry[] = [];
	const { targets, failed } = await resolveTargets(options);

	if (targets.length === 0 || shouldAbort()) {
		return { refreshed, still_writing, failed };
	}

	const changedCandidates: TargetCandidate[] = [];
	for (const media of targets) {
		if (shouldAbort()) return { refreshed, still_writing, failed };
		const stored = await readStoredStats(media);
		if (!stored.handle) {
			failed.push({
				id: media.id,
				path: media.sourcePath ?? media.fileName,
				message: m.video_editor_media_recovery_missing()
			});
			continue;
		}
		try {
			const file = await stored.handle.getFile();
			if (fileChangedFromStored(file, stored)) {
				changedCandidates.push({
					media,
					handle: stored.handle,
					firstSize: file.size,
					firstMtime: file.lastModified
				});
			}
		} catch (error) {
			failed.push({
				id: media.id,
				path: media.sourcePath ?? media.fileName,
				message: toUserMessage(error, m.video_editor_media_recovery_failed())
			});
		}
	}

	if (changedCandidates.length === 0 || shouldAbort()) {
		return { refreshed, still_writing, failed };
	}

	await wait(settleDelayMs);
	if (shouldAbort()) {
		return { refreshed, still_writing, failed };
	}

	const stableChanges: RefreshedMediaChange[] = [];
	for (const candidate of changedCandidates) {
		if (shouldAbort()) break;
		const path = candidate.media.sourcePath ?? candidate.media.fileName;
		let secondFile: File;
		try {
			secondFile = await candidate.handle.getFile();
		} catch (error) {
			failed.push({
				id: candidate.media.id,
				path,
				message: toUserMessage(error, m.video_editor_media_recovery_failed())
			});
			continue;
		}
		if (
			secondFile.size !== candidate.firstSize ||
			secondFile.lastModified !== candidate.firstMtime
		) {
			still_writing.push({ id: candidate.media.id, path });
			continue;
		}

		try {
			const oldMedia = candidate.media;
			const newMedia = await relinkMediaSource(oldMedia, candidate.handle, oldMedia.sourcePath);
			stableChanges.push({ oldMedia, newMedia });
		} catch (error) {
			const message = toUserMessage(error, m.video_editor_media_recovery_failed());
			const kindMismatch =
				error instanceof Error &&
				error.message.startsWith(KIND_MISMATCH_PREFIX) &&
				error.message.includes(mediaLibraryKind(candidate.media));
			failed.push({
				id: candidate.media.id,
				path,
				message,
				...(kindMismatch && { kindMismatch: true })
			});
		}
	}

	if (stableChanges.length > 0 && !shouldAbort()) {
		const statsById = applyRefreshedMediaToSequences(stableChanges, length);
		for (const { oldMedia, newMedia } of stableChanges) {
			const stats = statsById.get(newMedia.id) ?? {
				clipIds: [],
				shortenedClipIds: [],
				moreMaterialAvailable: false
			};
			refreshed.push({
				id: newMedia.id,
				path: newMedia.sourcePath ?? newMedia.fileName,
				oldDuration: roundDuration(oldMedia.duration),
				newDuration: roundDuration(newMedia.duration),
				clipIds: stats.clipIds,
				shortenedClipIds: stats.shortenedClipIds,
				moreMaterialAvailable: stats.moreMaterialAvailable
			});
		}
	}

	return { refreshed, still_writing, failed };
}

function isExportRunning(): boolean {
	const queue = get(renderQueueStore);
	return (
		hasActiveEditorExport() ||
		Boolean(queue.activeJobId) ||
		queue.jobs.some((job) => job.status === 'rendering')
	);
}

function isFocusRefreshBlocked(): boolean {
	return (
		editorSession.loading ||
		!editorSession.project ||
		Boolean(editorSession.storageWorkspaceId) ||
		!getWorkspaceRoot() ||
		editorSession.isPlaying ||
		isExportRunning()
	);
}

let focusRefreshInFlight: Promise<RefreshChangedMediaResult | null> | null = null;

/**
 * Automatic refresh when the editor regains focus or visibility on a local project.
 * At most one run is active at a time, and it never runs during playback or export.
 */
export function refreshChangedMediaOnFocus(
	options: { settleDelayMs?: number } = {}
): Promise<RefreshChangedMediaResult | null> {
	if (focusRefreshInFlight) return focusRefreshInFlight;
	if (isFocusRefreshBlocked()) return Promise.resolve(null);

	const run = (async () => {
		const result = await refreshChangedMedia({
			settleDelayMs: options.settleDelayMs,
			shouldAbort: isFocusRefreshBlocked
		});
		if (result.refreshed.length > 0) {
			editorSession.scheduleAutosave();
			const count = result.refreshed.length;
			showToast(
				count === 1
					? m.video_editor_media_refreshed_one()
					: m.video_editor_media_refreshed_many({ count }),
				'info'
			);
		}
		return result;
	})().catch(() => null);

	focusRefreshInFlight = run;
	void run.finally(() => {
		if (focusRefreshInFlight === run) focusRefreshInFlight = null;
	});
	return run;
}
