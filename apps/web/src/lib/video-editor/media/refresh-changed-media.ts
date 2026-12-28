/**
 * Refresh linked local files that changed on disk without losing manual clip edits.
 *
 * Reads handle stats twice (~300 ms apart) to avoid probing a file that an external
 * tool is still writing, reuses `relinkMediaSource` to probe and drop derived caches,
 * and updates every referencing clip across all sequences and undo states.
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
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { applyRefreshedMediaToSequences } from '../timeline/actions/refreshed-clips';
import { captureSnapshot } from '../timeline/commands/snapshot.svelte';
import { relinkMediaSource } from './media-source-recovery';
import { mediaPool } from './pool.svelte';

const DEFAULT_SETTLE_DELAY_MS = 300;

export interface RefreshChangedMediaOptions {
	mediaIds?: readonly string[];
	/** Delay between the two size/mtime checks used to detect an active write. Defaults to 300 ms. */
	settleDelayMs?: number;
	/** Optional cancellation predicate checked before probing or applying updates. */
	shouldAbort?: () => boolean;
	/** The project as the caller knows it, to tell whether someone edited it since. */
	since?: AuthoredState;
}

export interface RefreshedMediaEntry {
	id: string;
	path?: string;
	oldDuration: number;
	newDuration: number;
	clipIds: string[];
	shortenedClipIds: string[];
}

export interface StillWritingMediaEntry {
	id: string;
	path?: string;
}

export interface FailedRefreshMediaEntry {
	id: string;
	path?: string;
	message: string;
	/** The file is there and changed, but could not be read. False when it is missing. */
	changed: boolean;
}

export interface RefreshChangedMediaResult {
	refreshed: RefreshedMediaEntry[];
	still_writing: StillWritingMediaEntry[];
	failed: FailedRefreshMediaEntry[];
	/** Someone changed the project while the files were read. */
	editedMeanwhile: boolean;
}

interface TargetCandidate {
	media: MediaMetadata;
	handle: FileSystemFileHandle;
	firstSize: number;
	firstMtime: number;
}

export type AuthoredState = readonly unknown[];

/** The parts of the open project an edit replaces. Compared by identity, so it costs nothing. */
export function authoredState(): AuthoredState {
	const {
		items,
		tracks,
		transitions,
		markers,
		pointerTracks,
		inPoint,
		outPoint,
		sequenceRegistry
	} = captureSnapshot();
	const active = sequenceStore.activeSequenceId;
	const { project } = editorSession;
	return [
		project?.id,
		project?.name,
		project?.animationPresets,
		project?.definitions,
		project?.fontAssets,
		active,
		items,
		tracks,
		transitions,
		markers,
		pointerTracks,
		inPoint,
		outPoint,
		sequenceRegistry.rootResolution,
		// Saving stores the open sequence in the registry again, which is no edit.
		...(active === null ? [] : [sequenceRegistry.rootTimeline]),
		...sequenceRegistry.compositions.filter((composition) => composition.id !== active),
		...mediaPool.order
	];
}

function sameState(before: AuthoredState, now: AuthoredState): boolean {
	return before.length === now.length && before.every((part, index) => part === now[index]);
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
 * referencing clips across every sequence.
 */
export async function refreshChangedMedia(
	options: RefreshChangedMediaOptions = {}
): Promise<RefreshChangedMediaResult> {
	const settleDelayMs = options.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS;
	const shouldAbort = options.shouldAbort ?? (() => false);
	const result: RefreshChangedMediaResult = {
		refreshed: [],
		still_writing: [],
		failed: [],
		editedMeanwhile: false
	};
	const wanted = options.mediaIds && new Set(options.mediaIds);
	const targets = mediaPool.mediaList.filter(
		(entry) => entry.storageType === 'handle' && (!wanted || wanted.has(entry.id))
	);
	if (targets.length === 0 || shouldAbort()) return result;

	let known = options.since ?? authoredState();
	const projectId = editorSession.project?.id;
	const root = getWorkspaceRoot();
	const isCurrent = () => editorSession.project?.id === projectId && getWorkspaceRoot() === root;
	const pathOf = (media: MediaMetadata) => media.sourcePath ?? media.fileName;
	const fail = (media: MediaMetadata, message: string, changed: boolean) =>
		result.failed.push({
			id: media.id,
			path: pathOf(media),
			message,
			changed
		});

	const candidates: TargetCandidate[] = [];
	for (const media of targets) {
		if (shouldAbort()) return result;
		const stored = await readStoredStats(media);
		if (!stored.handle) {
			fail(media, m.video_editor_media_recovery_missing(), false);
			continue;
		}
		try {
			const file = await stored.handle.getFile();
			if (fileChangedFromStored(file, stored))
				candidates.push({
					media,
					handle: stored.handle,
					firstSize: file.size,
					firstMtime: file.lastModified
				});
		} catch (error) {
			fail(media, toUserMessage(error, m.video_editor_media_recovery_failed()), false);
		}
	}
	if (candidates.length === 0 || shouldAbort()) return result;
	await wait(settleDelayMs);

	for (const { media, handle, firstSize, firstMtime } of candidates) {
		if (shouldAbort() || !isCurrent()) break;
		try {
			const file = await handle.getFile();
			if (file.size !== firstSize || file.lastModified !== firstMtime) {
				result.still_writing.push({ id: media.id, path: pathOf(media) });
				continue;
			}
			const updated = await relinkMediaSource(media, handle, {
				sourcePath: media.sourcePath,
				file,
				savedAgain: true,
				isCurrent
			});
			if (!sameState(known, authoredState())) result.editedMeanwhile = true;
			// The file is already swapped, so its clips follow even when playback has started.
			const stats = applyRefreshedMediaToSequences([{ oldMedia: media, newMedia: updated }]).get(
				updated.id
			);
			known = authoredState();
			result.refreshed.push({
				id: updated.id,
				path: pathOf(updated),
				oldDuration: roundDuration(media.duration),
				newDuration: roundDuration(updated.duration),
				clipIds: stats?.clipIds ?? [],
				shortenedClipIds: stats?.shortenedClipIds ?? []
			});
		} catch (error) {
			if (isCurrent())
				fail(media, toUserMessage(error, m.video_editor_media_recovery_failed()), true);
		}
	}
	return result;
}

function isExportRunning(): boolean {
	const queue = get(renderQueueStore);
	return (
		hasActiveEditorExport() ||
		Boolean(queue.activeJobId) ||
		queue.jobs.some((job) => job.status === 'rendering')
	);
}

function isRefreshBlocked(): boolean {
	return (
		editorSession.loading ||
		!editorSession.project ||
		Boolean(editorSession.storageWorkspaceId) ||
		!getWorkspaceRoot() ||
		isExportRunning()
	);
}

let refreshInFlight: Promise<RefreshChangedMediaResult | null> | null = null;

/**
 * Automatic refresh when the editor regains focus or visibility on a local project.
 * It waits for playback to stop, so a video someone is watching does not change under them.
 */
export function refreshChangedMediaOnFocus(
	options: { settleDelayMs?: number } = {}
): Promise<RefreshChangedMediaResult | null> {
	return refreshAutomatically(options, () => editorSession.isPlaying || isRefreshBlocked());
}

/**
 * Automatic refresh before an agent looks at the video, shows it to the person or exports it.
 * The agent just saved the file, so the person has to see the same version even while playing.
 */
export function refreshChangedMediaForAgent(
	since: AuthoredState
): Promise<RefreshChangedMediaResult | null> {
	return refreshAutomatically({ since }, isRefreshBlocked);
}

/** At most one automatic run is active at a time, and none during an export. */
function refreshAutomatically(
	options: Pick<RefreshChangedMediaOptions, 'settleDelayMs' | 'since'>,
	blocked: () => boolean
): Promise<RefreshChangedMediaResult | null> {
	if (refreshInFlight) return refreshInFlight;
	if (blocked()) return Promise.resolve(null);

	const run = (async () => {
		const result = await refreshChangedMedia({
			...options,
			shouldAbort: blocked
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

	refreshInFlight = run;
	void run.finally(() => {
		if (refreshInFlight === run) refreshInFlight = null;
	});
	return run;
}
