/**
 * The poster of a Video project: one composited still of its first visible
 * frame, shown on the start page. Deciding which frame it is and when a stored
 * poster has gone stale is pure; rendering and storage live in
 * `project-poster-service.ts`.
 */
import type {
	ProjectTimeline,
	SubComposition,
	TimelineItem,
	TimelineItemKind,
	TimelineTrack
} from './types';

/** Long edge of the stored poster in pixels. */
export const PROJECT_POSTER_MAX_EDGE = 480;

const VISIBLE_KINDS: ReadonlySet<TimelineItemKind> = new Set([
	'video',
	'image',
	'lottie',
	'text',
	'shape',
	'background',
	'composition'
]);

export interface PosterSource {
	metadata: { width: number; height: number; backgroundColor?: string | null };
	timeline?: ProjectTimeline;
}

function visibleTrackIds(tracks: readonly TimelineTrack[]): Set<string> {
	return new Set(tracks.filter((track) => track.visible && !track.isGroup).map((t) => t.id));
}

function isVisibleItem(item: TimelineItem, trackIds: ReadonlySet<string>): boolean {
	return (
		VISIBLE_KINDS.has(item.type) &&
		!item.disabled &&
		item.durationInFrames > 0 &&
		trackIds.has(item.trackId)
	);
}

/** The first frame of the root timeline that shows anything, or null for an empty picture. */
export function projectPosterFrame(timeline: ProjectTimeline | undefined): number | null {
	if (!timeline) return null;
	const trackIds = visibleTrackIds(timeline.tracks);
	let first: number | null = null;
	for (const item of timeline.items) {
		if (!isVisibleItem(item, trackIds)) continue;
		const from = Math.max(0, item.from);
		if (first === null || from < first) first = from;
	}
	return first;
}

/** Sources the poster frame needs: rendering before they load would bake in a blank layer. */
export function projectPosterMediaIds(timeline: ProjectTimeline | undefined): string[] {
	const frame = projectPosterFrame(timeline);
	if (!timeline || frame === null) return [];
	const trackIds = visibleTrackIds(timeline.tracks);
	const ids = new Set<string>();
	for (const item of timeline.items) {
		if (
			item.mediaId &&
			isVisibleItem(item, trackIds) &&
			item.from <= frame &&
			frame < item.from + item.durationInFrames
		) {
			ids.add(item.mediaId);
		}
	}
	return [...ids];
}

export interface ProjectPosterSize {
	width: number;
	height: number;
}

/** Fit the project canvas inside the poster edge without upscaling. */
export function projectPosterSize(
	width: number,
	height: number,
	maxEdge = PROJECT_POSTER_MAX_EDGE
): ProjectPosterSize {
	const safeWidth = Math.max(1, width);
	const safeHeight = Math.max(1, height);
	const scale = Math.min(1, maxEdge / Math.max(safeWidth, safeHeight));
	return {
		width: Math.max(1, Math.round(safeWidth * scale)),
		height: Math.max(1, Math.round(safeHeight * scale))
	};
}

function referencedCompositions(
	items: readonly TimelineItem[],
	compositions: ReadonlyMap<string, SubComposition>
): SubComposition[] {
	const seen = new Set<string>();
	const found: SubComposition[] = [];
	const visit = (list: readonly TimelineItem[]): void => {
		for (const item of list) {
			if (!item.compositionId || seen.has(item.compositionId)) continue;
			seen.add(item.compositionId);
			const composition = compositions.get(item.compositionId);
			if (!composition) continue;
			found.push(composition);
			visit(composition.items);
		}
	};
	visit(items);
	return found;
}

function fnv1a(text: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < text.length; index += 1) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36);
}

/**
 * Identifies everything that decides how the poster looks: the poster frame,
 * the canvas, and the layers visible on that frame. Edits elsewhere on the
 * timeline leave it unchanged. Null when no frame shows anything.
 */
export function projectPosterSignature(source: PosterSource): string | null {
	const timeline = source.timeline;
	const frame = projectPosterFrame(timeline);
	if (!timeline || frame === null) return null;
	const trackIds = visibleTrackIds(timeline.tracks);
	const layers = timeline.items
		.filter(
			(item) =>
				isVisibleItem(item, trackIds) &&
				item.from <= frame &&
				frame < item.from + item.durationInFrames
		)
		.toSorted((left, right) => left.id.localeCompare(right.id));
	const layerIds = new Set(layers.map((item) => item.id));
	const compositions = new Map((timeline.compositions ?? []).map((entry) => [entry.id, entry]));
	return fnv1a(
		JSON.stringify({
			frame,
			canvas: [source.metadata.width, source.metadata.height, source.metadata.backgroundColor],
			order: timeline.tracks.filter((t) => trackIds.has(t.id)).map((t) => [t.id, t.order]),
			layers,
			transitions: (timeline.transitions ?? []).filter(
				(transition) => layerIds.has(transition.fromItemId) || layerIds.has(transition.toItemId)
			),
			compositions: referencedCompositions(layers, compositions)
		})
	);
}

export interface PosterState {
	/** Signature of the poster that was last stored, if any. */
	storedSignature: string | null;
	/** Whether a poster image is still in storage. */
	posterExists: boolean;
}

/** A poster is rewritten only when it is missing or its content changed. */
export function posterNeedsRegeneration(signature: string | null, state: PosterState): boolean {
	if (signature === null) return false;
	return !state.posterExists || state.storedSignature !== signature;
}
