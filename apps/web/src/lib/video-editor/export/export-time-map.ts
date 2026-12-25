/*
 * Export receipt time maps: every finished export records a small map of its
 * sequence, revision and each output stretch (item id, source file and source
 * range). `mapExportTimeToTimeline` and `mapExportRangeToTimeline` translate
 * review timestamps from an older export (such as "26:30") into where that
 * material sits on the current timeline, or report "removed".
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { PROJECTS_DIR, readJson, writeJsonAtomic } from '@openpost/editor-shared/workspace';
import { formatTimelinePreviewTimecode } from '../preview/timeline-preview-scrub';
import type { Project, TimelineItem, TimelineItemKind, TimelineTrack } from '../project/types';
import {
	sourceFrameToTimelineOffset,
	timelineOffsetToSourceFrame
} from '../timeline/source-time-map';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames';
import {
	effectiveMediaTracks,
	isAudioTrack,
	stackedMediaTracks,
	trackBadges
} from '../timeline/utils/track-groups';
import { exportStorageRoot } from '../workspace-fs/export-storage';

const EXPORT_RECEIPTS_FILE = 'export-receipts.json';
const MAX_STORED_RECEIPTS = 50;

export interface ExportMapStretch {
	/** 0-based frame range in the exported file (end exclusive). */
	outStartFrame: number;
	outEndFrame: number;
	/** Frame range in the sequence at export time. */
	seqStartFrame: number;
	seqEndFrame: number;
	itemId: string;
	itemType: TimelineItemKind;
	mediaId?: string;
	sourceFile?: string;
	/** Source range in seconds at export time (for video/audio items). */
	sourceStartSec?: number;
	sourceEndSec?: number;
	speed?: number;
	isReversed?: boolean;
	track?: string;
}

export interface ExportReceiptMap {
	version: 1;
	exportId: string;
	fileName: string;
	savedPath: string;
	exportedAt: number;
	sequenceId: string;
	revision: string;
	fps: number;
	startFrame: number;
	endFrame: number;
	stretches: ExportMapStretch[];
}

export interface ExportMapPointResult {
	status: 'mapped' | 'removed' | 'gap' | 'out_of_range';
	export_frame: number;
	export_seconds: number;
	export_timecode: string;
	item_id: string | null;
	frame: number | null;
	time_seconds: number | null;
	timecode: string | null;
	track?: string;
	previous_item_id?: string;
	source_file?: string;
	source_seconds?: number;
}

export interface ExportMapRangePiece {
	item_id: string;
	start_frame: number;
	end_frame: number;
	start_seconds: number;
	end_seconds: number;
	start_timecode: string;
	end_timecode: string;
	track?: string;
}

export interface ExportMapRangeResult {
	status: 'mapped' | 'partial' | 'removed' | 'gap' | 'out_of_range';
	export_start_frame: number;
	export_end_frame: number;
	export_start_seconds: number;
	export_end_seconds: number;
	export_start_timecode: string;
	export_end_timecode: string;
	item_id: string | null;
	start_frame: number | null;
	end_frame: number | null;
	matches: ExportMapRangePiece[];
	note?: string;
}

export interface CurrentTimelineState {
	items: readonly TimelineItem[];
	tracks: readonly TimelineTrack[];
	fps: number;
	mediaList: readonly MediaMetadata[];
}

const memoryReceipts = new Map<string, ExportReceiptMap[]>();
const listeners = new Set<(projectId: string) => void>();

function notify(projectId: string): void {
	for (const listener of listeners) listener(projectId);
}

/** Subscribe to export receipt additions for reactive UI updates. */
export function subscribeExportReceipts(listener: (projectId: string) => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function getCachedExportReceipts(projectId: string): ExportReceiptMap[] {
	return memoryReceipts.get(projectId) ?? [];
}

export function clearExportReceiptsCache(projectId?: string): void {
	if (projectId) memoryReceipts.delete(projectId);
	else memoryReceipts.clear();
}

function roundSec(value: number): number {
	return Math.round(value * 1000) / 1000;
}

function isMediaTimed(type: TimelineItemKind): boolean {
	return type === 'video' || type === 'audio';
}

function stretchPriority(
	stretch: ExportMapStretch,
	trackRank: ReadonlyMap<string, number>
): number {
	const typeGroup =
		stretch.itemType === 'video'
			? 0
			: stretch.itemType === 'image' ||
				  stretch.itemType === 'composition' ||
				  stretch.itemType === 'lottie'
				? 1
				: stretch.itemType === 'audio'
					? 2
					: 3;
	const rank = stretch.track ? (trackRank.get(stretch.track) ?? 100) : 100;
	return typeGroup * 1000 + rank;
}

/** Build a compact export receipt map from the exported project snapshot and range. */
export function buildExportReceiptMap(options: {
	project: Project;
	sequenceId?: string;
	revision?: string;
	fileName: string;
	savedPath: string;
	range?: { startFrame: number; endFrame: number };
	mediaList: readonly MediaMetadata[];
	exportId?: string;
	exportedAt?: number;
}): ExportReceiptMap {
	const { project, mediaList } = options;
	const fps = Math.max(1, project.metadata.fps || 30);
	const items = project.timeline?.items ?? [];
	const tracks = project.timeline?.tracks ?? [];
	const effective = effectiveMediaTracks(tracks);
	const trackMap = new Map(effective.map((track) => [track.id, track]));
	const badges = trackBadges(tracks);
	const stacked = stackedMediaTracks(tracks);
	const visualFromBottom = stacked.filter((track) => !isAudioTrack(track)).toReversed();
	const audioFromTop = stacked.filter((track) => isAudioTrack(track));
	const trackRank = new Map<string, number>();
	visualFromBottom.forEach((track, idx) => trackRank.set(badges.get(track.id) ?? track.id, idx));
	audioFromTop.forEach((track, idx) => trackRank.set(badges.get(track.id) ?? track.id, 100 + idx));

	const mediaById = new Map(mediaList.map((media) => [media.id, media]));
	const soloActive = effective.some((track) => track.solo);
	const maxEnd = items.reduce(
		(max, item) => (item.disabled ? max : Math.max(max, item.from + item.durationInFrames)),
		0
	);
	const startFrame = Math.max(0, Math.round(options.range?.startFrame ?? 0));
	const endFrame = Math.max(startFrame, Math.round(options.range?.endFrame ?? maxEnd));

	const stretches: ExportMapStretch[] = [];
	for (const item of items) {
		if (item.disabled || item.type === 'adjustment' || item.type === 'controller') continue;
		const track = trackMap.get(item.trackId);
		if (!track) continue;
		if (item.type === 'audio') {
			if (track.muted || (soloActive && !track.solo) || (item.volume ?? 1) <= 0) continue;
		} else if (track.visible === false) {
			continue;
		}

		const clipStart = Math.max(item.from, startFrame);
		const clipEnd = Math.min(item.from + item.durationInFrames, endFrame);
		if (clipEnd <= clipStart) continue;

		const media = item.mediaId ? mediaById.get(item.mediaId) : undefined;
		const sourceFile = media?.sourcePath ?? media?.fileName;
		let sourceStartSec: number | undefined;
		let sourceEndSec: number | undefined;

		if (isMediaTimed(item.type) && item.mediaId) {
			const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : fps;
			const startOffset = clipStart - item.from;
			const endOffset = clipEnd - item.from;
			const s0 = timelineOffsetToSourceFrame(item, startOffset, fps) / sourceFps;
			const s1 = timelineOffsetToSourceFrame(item, endOffset, fps) / sourceFps;
			sourceStartSec = roundSec(Math.max(0, Math.min(s0, s1)));
			sourceEndSec = roundSec(Math.max(sourceStartSec, Math.max(s0, s1)));
		}

		const stretch: ExportMapStretch = {
			outStartFrame: clipStart - startFrame,
			outEndFrame: clipEnd - startFrame,
			seqStartFrame: clipStart,
			seqEndFrame: clipEnd,
			itemId: item.id,
			itemType: item.type,
			track: badges.get(item.trackId) ?? track.name
		};
		if (item.mediaId) stretch.mediaId = item.mediaId;
		if (sourceFile) stretch.sourceFile = sourceFile;
		if (sourceStartSec !== undefined) stretch.sourceStartSec = sourceStartSec;
		if (sourceEndSec !== undefined) stretch.sourceEndSec = sourceEndSec;
		if (item.speed && item.speed !== 1) stretch.speed = item.speed;
		if (item.isReversed) stretch.isReversed = true;
		stretches.push(stretch);
	}

	stretches.sort(
		(left, right) =>
			stretchPriority(left, trackRank) - stretchPriority(right, trackRank) ||
			left.outStartFrame - right.outStartFrame
	);

	return {
		version: 1,
		exportId: options.exportId ?? crypto.randomUUID(),
		fileName: options.fileName,
		savedPath: options.savedPath,
		exportedAt: options.exportedAt ?? Date.now(),
		sequenceId: options.sequenceId ?? 'root',
		revision: options.revision ?? `snapshot:${project.updatedAt ?? 0}:${stretches.length}`,
		fps,
		startFrame,
		endFrame,
		stretches
	};
}

function receiptPath(projectId: string): string[] {
	return [PROJECTS_DIR, projectId, EXPORT_RECEIPTS_FILE];
}

/** Persist a finished export's receipt map to memory and project export storage. */
export async function saveExportReceipt(
	projectId: string,
	receipt: ExportReceiptMap
): Promise<ExportReceiptMap> {
	const existing = await listExportReceipts(projectId);
	const merged = [
		receipt,
		...existing.filter((entry) => entry.exportId !== receipt.exportId)
	].slice(0, MAX_STORED_RECEIPTS);
	memoryReceipts.set(projectId, merged);
	notify(projectId);
	try {
		const root = await exportStorageRoot(projectId);
		await writeJsonAtomic(root, receiptPath(projectId), {
			version: 1,
			receipts: merged
		});
	} catch {
		// Receipt persistence is best-effort and must never fail a finished export.
	}
	return receipt;
}

/** Load a project's saved export receipt maps, newest first. */
export async function listExportReceipts(projectId: string): Promise<ExportReceiptMap[]> {
	const cached = memoryReceipts.get(projectId);
	try {
		const root = await exportStorageRoot(projectId);
		const stored = await readJson<{ version?: number; receipts?: ExportReceiptMap[] }>(
			root,
			receiptPath(projectId)
		);
		if (stored && Array.isArray(stored.receipts)) {
			const merged = new Map<string, ExportReceiptMap>();
			for (const entry of cached ?? []) merged.set(entry.exportId, entry);
			for (const entry of stored.receipts) {
				if (!merged.has(entry.exportId)) merged.set(entry.exportId, entry);
			}
			const list = [...merged.values()]
				.toSorted((a, b) => b.exportedAt - a.exportedAt)
				.slice(0, MAX_STORED_RECEIPTS);
			memoryReceipts.set(projectId, list);
			return list;
		}
	} catch {
		// Fall back to in-memory receipts when workspace storage is unavailable.
	}
	return cached ?? [];
}

/**
 * Parse an older-export timestamp into an output frame:
 * - number: seconds (e.g. `1590`, `12.5`)
 * - `"26:30"` -> MM:SS
 * - `"1:26:30"` -> HH:MM:SS (when 3 parts and no frames suffix, wait: handle HH:MM:SS vs HH:MM:SS:FF!)
 * - `"00:26:30:15"` -> HH:MM:SS:FF
 * - `"45s"` or `"120f"`
 */
export function parseExportTimeInput(value: number | string, fps: number): number | null {
	const safeFps = Math.max(1, fps);
	if (typeof value === 'number') {
		if (!Number.isFinite(value) || value < 0) return null;
		return Math.round(value * safeFps);
	}
	const text = value.trim().toLowerCase().replace(/\s+/gu, '');
	if (!text) return null;
	const unit = /^(\d+(?:\.\d+)?)(s|f)$/u.exec(text);
	if (unit) {
		const amount = Number(unit[1]);
		if (!Number.isFinite(amount) || amount < 0) return null;
		return unit[2] === 'f' ? Math.round(amount) : Math.round(amount * safeFps);
	}
	if (/^\d+(?:\.\d+)?$/u.test(text)) {
		return Math.round(Number(text) * safeFps);
	}
	if (/^\d+(?::\d+(?:\.\d+)?){1,3}$/u.test(text)) {
		const parts = text.split(':').map(Number);
		if (parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
		if (parts.length === 2) {
			const [minutes = 0, seconds = 0] = parts;
			return Math.round((minutes * 60 + seconds) * safeFps);
		}
		if (parts.length === 3) {
			// People write "1:02:30" for 1 hour 2 minutes 30 seconds in review notes.
			const [hours = 0, minutes = 0, seconds = 0] = parts;
			return Math.round((hours * 3600 + minutes * 60 + seconds) * safeFps);
		}
		if (parts.length === 4) {
			const [hours = 0, minutes = 0, seconds = 0, frames = 0] = parts;
			if (frames >= Math.round(safeFps)) return null;
			return Math.round((hours * 3600 + minutes * 60 + seconds) * safeFps + frames);
		}
	}
	return null;
}

function findMatchingCurrentItems(
	stretch: ExportMapStretch,
	current: CurrentTimelineState,
	mediaById: ReadonlyMap<string, MediaMetadata>
): TimelineItem[] {
	const enabled = current.items.filter((item) => !item.disabled);
	if (isMediaTimed(stretch.itemType) && (stretch.mediaId || stretch.sourceFile)) {
		return enabled.filter((item) => {
			if (!isMediaTimed(item.type)) return false;
			if (stretch.mediaId && item.mediaId === stretch.mediaId) return true;
			if (stretch.sourceFile && item.mediaId) {
				const media = mediaById.get(item.mediaId);
				if (
					media &&
					(media.sourcePath === stretch.sourceFile || media.fileName === stretch.sourceFile)
				) {
					return true;
				}
			}
			return false;
		});
	}
	const exact = enabled.filter((item) => item.id === stretch.itemId);
	if (exact.length > 0) return exact;
	if (stretch.mediaId) {
		return enabled.filter(
			(item) => item.mediaId === stretch.mediaId && item.type === stretch.itemType
		);
	}
	return [];
}

function sourceSecAtExportFrame(stretch: ExportMapStretch, outFrame: number): number | undefined {
	if (stretch.sourceStartSec === undefined || stretch.sourceEndSec === undefined) return undefined;
	const length = Math.max(1, stretch.outEndFrame - stretch.outStartFrame);
	const frac = Math.min(1, Math.max(0, (outFrame - stretch.outStartFrame) / length));
	return stretch.isReversed
		? stretch.sourceEndSec - frac * (stretch.sourceEndSec - stretch.sourceStartSec)
		: stretch.sourceStartSec + frac * (stretch.sourceEndSec - stretch.sourceStartSec);
}

/** Map a single frame in an older export onto the current timeline. */
export function mapExportTimeToTimeline(
	receipt: ExportReceiptMap,
	outFrame: number,
	current: CurrentTimelineState
): ExportMapPointResult {
	const exportFps = Math.max(1, receipt.fps);
	const currentFps = Math.max(1, current.fps);
	const exportDuration = Math.max(0, receipt.endFrame - receipt.startFrame);
	const safeOutFrame = Math.max(0, Math.round(outFrame));
	const base = {
		export_frame: safeOutFrame,
		export_seconds: roundSec(safeOutFrame / exportFps),
		export_timecode: formatTimelinePreviewTimecode(safeOutFrame, exportFps)
	};

	if (safeOutFrame >= exportDuration) {
		return {
			...base,
			status: 'out_of_range',
			item_id: null,
			frame: null,
			time_seconds: null,
			timecode: null
		};
	}

	const stretch = receipt.stretches.find(
		(candidate) => safeOutFrame >= candidate.outStartFrame && safeOutFrame < candidate.outEndFrame
	);
	if (!stretch) {
		return {
			...base,
			status: 'gap',
			item_id: null,
			frame: null,
			time_seconds: null,
			timecode: null
		};
	}

	const badges = trackBadges(current.tracks);
	const mediaById = new Map(current.mediaList.map((media) => [media.id, media]));
	const candidates = findMatchingCurrentItems(stretch, current, mediaById);
	const sourceSec = sourceSecAtExportFrame(stretch, safeOutFrame);

	if (sourceSec !== undefined) {
		const tolerance = 0.6 / Math.max(exportFps, currentFps);
		const containing = candidates.filter((item) => {
			const span = getItemSourceSpanSeconds(item, currentFps);
			return Boolean(
				span && sourceSec >= span.start - tolerance && sourceSec <= span.end + tolerance
			);
		});
		if (containing.length === 0) {
			return {
				...base,
				status: 'removed',
				item_id: null,
				frame: null,
				time_seconds: null,
				timecode: null,
				previous_item_id: stretch.itemId,
				source_file: stretch.sourceFile,
				source_seconds: roundSec(sourceSec)
			};
		}
		containing.sort((a, b) => {
			const aExact = a.id === stretch.itemId ? 0 : 1;
			const bExact = b.id === stretch.itemId ? 0 : 1;
			if (aExact !== bExact) return aExact - bExact;
			return Math.abs(a.from - stretch.seqStartFrame) - Math.abs(b.from - stretch.seqStartFrame);
		});
		const matched = containing[0]!;
		const sourceFps = matched.sourceFps && matched.sourceFps > 0 ? matched.sourceFps : currentFps;
		const offset = sourceFrameToTimelineOffset(matched, sourceSec * sourceFps, currentFps);
		const clampedOffset = Math.min(
			Math.max(0, Math.round(offset)),
			Math.max(0, matched.durationInFrames - 1)
		);
		const frameNow = matched.from + clampedOffset;
		return {
			...base,
			status: 'mapped',
			item_id: matched.id,
			frame: frameNow,
			time_seconds: roundSec(frameNow / currentFps),
			timecode: formatTimelinePreviewTimecode(frameNow, currentFps),
			track: badges.get(matched.trackId) ?? matched.trackId,
			source_file: stretch.sourceFile,
			source_seconds: roundSec(sourceSec)
		};
	}

	// Non-timed items (images, text, shapes): match by id or media id and preserve local offset.
	const matched = candidates[0];
	if (!matched) {
		return {
			...base,
			status: 'removed',
			item_id: null,
			frame: null,
			time_seconds: null,
			timecode: null,
			previous_item_id: stretch.itemId,
			source_file: stretch.sourceFile
		};
	}
	const localSec = (safeOutFrame - stretch.outStartFrame) / exportFps;
	const localFrames = Math.round(localSec * currentFps);
	if (localFrames >= matched.durationInFrames) {
		return {
			...base,
			status: 'removed',
			item_id: null,
			frame: null,
			time_seconds: null,
			timecode: null,
			previous_item_id: stretch.itemId,
			source_file: stretch.sourceFile
		};
	}
	const frameNow = matched.from + Math.max(0, localFrames);
	return {
		...base,
		status: 'mapped',
		item_id: matched.id,
		frame: frameNow,
		time_seconds: roundSec(frameNow / currentFps),
		timecode: formatTimelinePreviewTimecode(frameNow, currentFps),
		track: badges.get(matched.trackId) ?? matched.trackId,
		source_file: stretch.sourceFile
	};
}

/** Map an output range `[startFrame, endFrame)` from an older export onto the current timeline. */
export function mapExportRangeToTimeline(
	receipt: ExportReceiptMap,
	startFrame: number,
	endFrame: number,
	current: CurrentTimelineState,
	note?: string
): ExportMapRangeResult {
	const exportFps = Math.max(1, receipt.fps);
	const currentFps = Math.max(1, current.fps);
	const exportDuration = Math.max(0, receipt.endFrame - receipt.startFrame);
	const sFrame = Math.max(0, Math.round(startFrame));
	const eFrame = Math.max(sFrame, Math.round(endFrame));
	const base: Pick<
		ExportMapRangeResult,
		| 'export_start_frame'
		| 'export_end_frame'
		| 'export_start_seconds'
		| 'export_end_seconds'
		| 'export_start_timecode'
		| 'export_end_timecode'
		| 'note'
	> = {
		export_start_frame: sFrame,
		export_end_frame: eFrame,
		export_start_seconds: roundSec(sFrame / exportFps),
		export_end_seconds: roundSec(eFrame / exportFps),
		export_start_timecode: formatTimelinePreviewTimecode(sFrame, exportFps),
		export_end_timecode: formatTimelinePreviewTimecode(eFrame, exportFps)
	};
	if (note) base.note = note;

	if (eFrame <= sFrame || sFrame >= exportDuration) {
		return {
			...base,
			status: 'out_of_range',
			item_id: null,
			start_frame: null,
			end_frame: null,
			matches: []
		};
	}

	const clampedEnd = Math.min(eFrame, exportDuration);
	const overlapping = receipt.stretches.filter(
		(stretch) => stretch.outStartFrame < clampedEnd && stretch.outEndFrame > sFrame
	);
	if (overlapping.length === 0) {
		return {
			...base,
			status: 'gap',
			item_id: null,
			start_frame: null,
			end_frame: null,
			matches: []
		};
	}

	// Pick the primary (highest-priority) layer's stretches covering the range without duplicating audio/overlays.
	const primaryType = overlapping[0]!.itemType;
	const chosen = overlapping
		.filter((stretch) => stretch.itemType === primaryType)
		.toSorted((a, b) => a.outStartFrame - b.outStartFrame);

	const badges = trackBadges(current.tracks);
	const mediaById = new Map(current.mediaList.map((media) => [media.id, media]));
	const matches: ExportMapRangePiece[] = [];
	let coveredExportFrames = 0;
	let totalExportFrames = 0;

	for (const stretch of chosen) {
		const partStart = Math.max(sFrame, stretch.outStartFrame);
		const partEnd = Math.min(clampedEnd, stretch.outEndFrame);
		if (partEnd <= partStart) continue;
		totalExportFrames += partEnd - partStart;

		const candidates = findMatchingCurrentItems(stretch, current, mediaById);
		const s0 = sourceSecAtExportFrame(stretch, partStart);
		const s1 = sourceSecAtExportFrame(stretch, partEnd);

		if (s0 !== undefined && s1 !== undefined) {
			const wantMin = Math.min(s0, s1);
			const wantMax = Math.max(s0, s1);
			const wantSpan = Math.max(1e-6, wantMax - wantMin);
			let matchedSpan = 0;
			for (const item of candidates) {
				const span = getItemSourceSpanSeconds(item, currentFps);
				if (!span) continue;
				const ovStart = Math.max(wantMin, span.start);
				const ovEnd = Math.min(wantMax, span.end);
				if (ovEnd <= ovStart + 1e-4) continue;
				matchedSpan += ovEnd - ovStart;
				const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : currentFps;
				const offA = sourceFrameToTimelineOffset(item, ovStart * sourceFps, currentFps);
				const offB = sourceFrameToTimelineOffset(item, ovEnd * sourceFps, currentFps);
				const fStart = item.from + Math.max(0, Math.round(Math.min(offA, offB)));
				const fEnd =
					item.from +
					Math.min(item.durationInFrames, Math.max(1, Math.round(Math.max(offA, offB))));
				matches.push({
					item_id: item.id,
					start_frame: fStart,
					end_frame: fEnd,
					start_seconds: roundSec(fStart / currentFps),
					end_seconds: roundSec(fEnd / currentFps),
					start_timecode: formatTimelinePreviewTimecode(fStart, currentFps),
					end_timecode: formatTimelinePreviewTimecode(fEnd, currentFps),
					track: badges.get(item.trackId) ?? item.trackId
				});
			}
			coveredExportFrames += Math.min(
				partEnd - partStart,
				Math.round((matchedSpan / wantSpan) * (partEnd - partStart))
			);
		} else if (candidates[0]) {
			const item = candidates[0];
			const startOff = Math.round(((partStart - stretch.outStartFrame) / exportFps) * currentFps);
			const endOff = Math.round(((partEnd - stretch.outStartFrame) / exportFps) * currentFps);
			if (startOff < item.durationInFrames) {
				const fStart = item.from + Math.max(0, startOff);
				const fEnd = item.from + Math.min(item.durationInFrames, Math.max(startOff + 1, endOff));
				coveredExportFrames += partEnd - partStart;
				matches.push({
					item_id: item.id,
					start_frame: fStart,
					end_frame: fEnd,
					start_seconds: roundSec(fStart / currentFps),
					end_seconds: roundSec(fEnd / currentFps),
					start_timecode: formatTimelinePreviewTimecode(fStart, currentFps),
					end_timecode: formatTimelinePreviewTimecode(fEnd, currentFps),
					track: badges.get(item.trackId) ?? item.trackId
				});
			}
		}
	}

	matches.sort((a, b) => a.start_frame - b.start_frame);
	const status =
		matches.length === 0
			? 'removed'
			: coveredExportFrames + 2 >= totalExportFrames
				? 'mapped'
				: 'partial';

	return {
		...base,
		status,
		item_id: matches[0]?.item_id ?? null,
		start_frame: matches[0]?.start_frame ?? null,
		end_frame: matches.at(-1)?.end_frame ?? null,
		matches
	};
}
