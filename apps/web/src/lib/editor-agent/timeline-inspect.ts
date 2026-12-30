/*
 * Scalable `timeline_inspect` response builder: supports filtering by time
 * range, track and item type, plus a compact one-line-per-clip format so 300
 * clips fit comfortably within ~6,000 tokens. Preserves the default shape when
 * `compact` is false or omitted.
 */
import { z } from 'zod';
import {
	TIMELINE_ITEM_KINDS,
	type TimelineItem,
	type TimelineMarker,
	type TimelineTrack,
	type TimelineTransition
} from '#lib/video-editor/project/types.ts';
import {
	isTrackEffectivelyLocked,
	stackedMediaTracks,
	trackBadges
} from '#lib/video-editor/timeline/utils/track-groups.ts';
import { EditorAgentOperationError } from './browser-relay';

const MAX_FULL_LIMIT = 100;
const MAX_COMPACT_LIMIT = 500;
const DEFAULT_FULL_LIMIT = 25;
const DEFAULT_COMPACT_LIMIT = 300;

const inspectArgsSchema = z.object({
	compact: z.boolean().optional(),
	offset: z.number().int().nonnegative().optional(),
	limit: z.number().int().min(1).max(MAX_COMPACT_LIMIT).optional(),
	item_id: z.string().min(1).optional(),
	from_frame: z.number().int().nonnegative().optional(),
	to_frame: z.number().int().nonnegative().optional(),
	from_seconds: z.number().finite().nonnegative().optional(),
	to_seconds: z.number().finite().nonnegative().optional(),
	track: z.string().trim().min(1).optional(),
	type: z.enum(TIMELINE_ITEM_KINDS).optional()
});

export interface StackedTrackSummary {
	id: string;
	position: number;
	label: string | null;
	name?: string;
	kind?: string;
	targeted?: boolean;
	locked?: boolean;
	muted?: boolean;
	visible?: boolean;
	solo?: boolean;
	sync_lock?: boolean;
	group_id?: string | null;
}

export interface TimelineInspectInput {
	projectId: string;
	revision: string;
	sequenceId: string;
	fps: number;
	tracks: readonly TimelineTrack[];
	stackedTrackSummaries: readonly StackedTrackSummary[];
	items: readonly TimelineItem[];
	transitions: readonly TimelineTransition[];
	markers: readonly TimelineMarker[];
	args: object;
}

function invalid(message: string): never {
	throw new EditorAgentOperationError('invalid_operation', message);
}

function cleanLabel(value: string | undefined): string {
	const single = (value ?? '').replace(/\s+/gu, ' ').trim();
	if (single.length <= 28) return single;
	return `${single.slice(0, 27)}...`;
}

function formatCompactItem(item: TimelineItem, badge: string, locked: boolean): string {
	const end = item.from + item.durationInFrames;
	const label = cleanLabel(item.type === 'text' ? (item.text ?? item.label) : item.label);
	const parts: string[] = [item.id, badge, item.type, `${item.from}-${end}`];
	if (label) parts.push(label);
	if ((item.type === 'video' || item.type === 'audio') && item.sourceStart !== undefined) {
		const s0 = Math.round(item.sourceStart);
		const s1 = item.sourceEnd !== undefined ? Math.round(item.sourceEnd) : '';
		parts.push(s1 !== '' ? `src:${s0}-${s1}` : `src:${s0}`);
	}
	if (item.speed !== undefined && item.speed !== 1) parts.push(`${item.speed}x`);
	if (item.volume === 0) parts.push('muted');
	if (item.disabled) parts.push('disabled');
	if (locked) parts.push('locked');
	return parts.join(' ');
}

function resolveTrackFilterIds(
	raw: string,
	tracks: readonly TimelineTrack[],
	badges: ReadonlyMap<string, string>
): Set<string> {
	const needle = raw.trim().toLowerCase();
	const matched = new Set<string>();
	for (const track of tracks) {
		const badge = badges.get(track.id)?.toLowerCase();
		if (
			track.id.toLowerCase() === needle ||
			badge === needle ||
			track.name.toLowerCase() === needle
		) {
			matched.add(track.id);
		}
	}
	return matched;
}

/** Build the `timeline_inspect` payload with optional range/track/type filters and compact mode. */
export function buildTimelineInspectResult(input: TimelineInspectInput) {
	const parsed = inspectArgsSchema.safeParse(input.args);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const field = issue?.path.join('.') || 'arguments';
		invalid(`${field}: ${issue?.message ?? 'invalid argument'}`);
	}
	const args = parsed.data;
	const { fps, tracks } = input;
	const compact = args.compact === true;
	const maxLimit = compact ? MAX_COMPACT_LIMIT : MAX_FULL_LIMIT;
	const defaultLimit = compact ? DEFAULT_COMPACT_LIMIT : DEFAULT_FULL_LIMIT;

	const offset = args.offset ?? 0;
	const limit = args.limit ?? defaultLimit;
	if (limit < 1 || limit > maxLimit) {
		invalid(`limit must be from 1 to ${maxLimit}`);
	}

	if (args.from_frame !== undefined && args.from_seconds !== undefined) {
		invalid('use from_frame or from_seconds, not both');
	}
	if (args.to_frame !== undefined && args.to_seconds !== undefined) {
		invalid('use to_frame or to_seconds, not both');
	}
	const fromFrame =
		args.from_frame !== undefined
			? args.from_frame
			: args.from_seconds !== undefined
				? Math.round(args.from_seconds * fps)
				: undefined;
	const toFrame =
		args.to_frame !== undefined
			? args.to_frame
			: args.to_seconds !== undefined
				? Math.round(args.to_seconds * fps)
				: undefined;
	if (fromFrame !== undefined && toFrame !== undefined && toFrame <= fromFrame) {
		invalid('to_frame / to_seconds must be greater than from_frame / from_seconds');
	}

	const badges = trackBadges(tracks);
	const trackFilterIds = args.track ? resolveTrackFilterIds(args.track, tracks, badges) : undefined;

	let selected: TimelineItem[];
	if (args.item_id) {
		selected = input.items.filter((entry) => entry.id === args.item_id);
		if (selected.length === 0) {
			throw new EditorAgentOperationError(
				'missing_target',
				`Timeline item ${args.item_id} does not exist`
			);
		}
	} else {
		selected = input.items.filter((entry) => {
			if (fromFrame !== undefined && entry.from + entry.durationInFrames <= fromFrame) return false;
			if (toFrame !== undefined && entry.from >= toFrame) return false;
			if (trackFilterIds && !trackFilterIds.has(entry.trackId)) return false;
			if (args.type && entry.type !== args.type) return false;
			return true;
		});
	}

	const filteredMarkers = input.markers.filter((marker) => {
		if (fromFrame !== undefined && marker.frame < fromFrame) return false;
		if (toFrame !== undefined && marker.frame >= toFrame) return false;
		return true;
	});

	const hasFilters =
		fromFrame !== undefined ||
		toFrame !== undefined ||
		trackFilterIds !== undefined ||
		args.type !== undefined;
	const filteredTransitions =
		hasFilters && input.transitions.length > 0
			? (() => {
					const selectedItemIds = new Set(selected.map((entry) => entry.id));
					return input.transitions.filter(
						(transition) =>
							selectedItemIds.has(transition.fromItemId) || selectedItemIds.has(transition.toItemId)
					);
				})()
			: input.transitions;

	if (compact && !args.item_id) {
		const orderIndex = new Map(stackedMediaTracks(tracks).map((track, idx) => [track.id, idx]));
		const ordered = selected.toSorted(
			(a, b) =>
				a.from - b.from || (orderIndex.get(a.trackId) ?? 0) - (orderIndex.get(b.trackId) ?? 0)
		);
		const page = ordered.slice(offset, offset + limit);
		return {
			project_id: input.projectId,
			revision: input.revision,
			sequence_id: input.sequenceId,
			fps,
			compact: true as const,
			format: 'id track type from-end label [src:start-end] [rate] [flags]',
			tracks: input.stackedTrackSummaries.map((track) => {
				const flags = [
					track.targeted ? 'target' : '',
					track.locked ? 'locked' : '',
					track.muted ? 'muted' : '',
					track.visible === false ? 'hidden' : ''
				]
					.filter(Boolean)
					.join(',');
				return `${track.label} ${track.id} ${track.kind}${flags ? ` ${flags}` : ''}`;
			}),
			items: page.map((entry) =>
				formatCompactItem(
					entry,
					badges.get(entry.trackId) ?? entry.trackId,
					isTrackEffectivelyLocked(entry.trackId, tracks)
				)
			),
			item_count: ordered.length,
			offset,
			has_more: offset + limit < ordered.length,
			...(offset + limit < ordered.length && { next_offset: offset + limit }),
			transitions: filteredTransitions
				.slice(0, 100)
				.map(
					(t) =>
						`${t.id} ${t.fromItemId}->${t.toItemId} ${t.presentation ?? t.type} ${t.durationInFrames}f`
				),
			transition_count: filteredTransitions.length,
			markers: filteredMarkers
				.slice(0, 100)
				.map((marker) => `${marker.frame} ${cleanLabel(marker.label)}`.trim()),
			marker_count: filteredMarkers.length
		};
	}

	return {
		project_id: input.projectId,
		revision: input.revision,
		sequence_id: input.sequenceId,
		fps,
		stacking:
			'tracks are listed top to bottom: an item on a video track draws over items on every video track below it; V1 is the bottom video track and A1 the first audio track; targeted tracks receive media.insert and paste without a track_id',
		tracks: input.stackedTrackSummaries,
		items: selected.slice(offset, offset + limit).map((entry) =>
			args.item_id
				? entry
				: {
						id: entry.id,
						type: entry.type,
						label: entry.label,
						text: entry.text,
						track_id: entry.trackId,
						from_frame: entry.from,
						duration_frames: entry.durationInFrames,
						media_id: entry.mediaId,
						source_start_frame: entry.sourceStart,
						source_end_frame: entry.sourceEnd,
						source_fps: entry.sourceFps,
						speed: entry.speed,
						linked_group_id: entry.linkedGroupId,
						locked: isTrackEffectivelyLocked(entry.trackId, tracks)
					}
		),
		item_count: selected.length,
		offset,
		has_more: offset + limit < selected.length,
		...(offset + limit < selected.length && {
			next_offset: offset + limit,
			hint: 'Pass compact: true, offset, or filter by track, type, from_seconds/to_seconds.'
		}),
		transitions: filteredTransitions.slice(0, 100),
		transition_count: filteredTransitions.length,
		markers: filteredMarkers.slice(0, 100),
		marker_count: filteredMarkers.length
	};
}
