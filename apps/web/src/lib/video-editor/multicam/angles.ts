/**
 * Where every recording of a camera group is at any moment.
 *
 * A group is a sequence with one track per recording. Pieces on the timeline are ordinary clips
 * of one recording, so preview and export need to know nothing about groups: this file finds the
 * same moment in another recording when a camera is chosen, and nothing is resolved later.
 */
import type { SubComposition, TimelineItem } from '../project/types';

/** A stretch of one file, in seconds on the group's clock. */
export interface AngleWindow {
	item: TimelineItem;
	start: number;
	end: number;
	/** File time at `start`. */
	fileStart: number;
	/** File seconds per second on the group's clock. Not 1 when the recorder's clock drifted. */
	rate: number;
}

export interface GroupAngle {
	id: string;
	name: string;
	/** What people press and agents pass, from 1. */
	number: number;
	picture: boolean;
	windows: AngleWindow[];
}

export interface CameraGroup {
	id: string;
	angles: GroupAngle[];
	soundId?: string;
}

/** Below this a joint between two recordings cannot be seen or heard. */
const SAME_MOMENT_SECONDS = 1e-6;

const groups = new WeakMap<SubComposition, CameraGroup>();

function windowOf(item: TimelineItem, fps: number): AngleWindow {
	const sourceFps = item.sourceFps || fps;
	return {
		item,
		start: item.from / fps,
		end: (item.from + item.durationInFrames) / fps,
		fileStart: (item.sourceStart ?? 0) / sourceFps,
		rate: item.speed ?? 1
	};
}

/** The recordings of a camera group, or null for an ordinary sequence. */
export function cameraGroup(composition: SubComposition | undefined): CameraGroup | null {
	if (!composition?.multicam) return null;
	const known = groups.get(composition);
	if (known) return known;
	const group: CameraGroup = {
		id: composition.id,
		soundId: composition.multicam.soundId,
		angles: composition.multicam.angles.map((angle, index) => {
			const windows = composition.items
				.filter((item) => item.trackId === angle.trackId && item.mediaId)
				.map((item) => windowOf(item, composition.fps))
				.toSorted((left, right) => left.start - right.start);
			return {
				id: angle.id,
				name: angle.name,
				number: index + 1,
				picture: windows.some(({ item }) => item.type === 'video'),
				windows
			};
		})
	};
	groups.set(composition, group);
	return group;
}

export function windowAt(
	angle: Pick<GroupAngle, 'windows'>,
	time: number
): AngleWindow | undefined {
	return angle.windows.find(
		(window) =>
			time >= window.start - SAME_MOMENT_SECONDS && time < window.end - SAME_MOMENT_SECONDS
	);
}

export function fileTimeAt(window: AngleWindow, time: number): number {
	return window.fileStart + (time - window.start) * window.rate;
}

/** The angle for a number, name or id, as a person or an agent would write it. */
export function findAngle(group: CameraGroup, value: string | number): GroupAngle | undefined {
	const text = String(value).trim().toLowerCase();
	return (
		group.angles.find((angle) => angle.id === value) ??
		group.angles.find((angle) => angle.name.trim().toLowerCase() === text) ??
		group.angles.find((angle) => String(angle.number) === text)
	);
}

/** Straight-line map from timeline frames of one piece to the group's clock. */
export interface PieceClock {
	from: number;
	/** Group time at the first frame of the piece. */
	start: number;
	/** Group seconds per timeline second. */
	rate: number;
}

export function groupTimeAt(clock: PieceClock, frame: number, fps: number): number {
	return clock.start + ((frame - clock.from) / fps) * clock.rate;
}

/** The moment a piece shows, read from the file it uses now. */
export function pieceClock(
	piece: TimelineItem,
	angle: GroupAngle | undefined,
	fps: number
): PieceClock | null {
	const own = angle?.windows.filter(({ item }) => item.mediaId === piece.mediaId) ?? [];
	if (own.length === 0) return null;
	const sourceFps = piece.sourceFps || fps;
	const fileStart = (piece.sourceStart ?? 0) / sourceFps;
	const fileEnd = (piece.sourceEnd ?? piece.sourceStart ?? 0) / sourceFps;
	const middle = (fileStart + fileEnd) / 2;
	const distance = (window: AngleWindow) => {
		const windowEnd = fileTimeAt(window, window.end);
		return Math.max(window.fileStart - middle, middle - windowEnd, 0);
	};
	const window = own.reduce((best, next) => (distance(next) < distance(best) ? next : best));
	return {
		from: piece.from,
		start: window.start + (fileStart - window.fileStart) / window.rate,
		rate: (piece.speed ?? 1) / window.rate
	};
}

export interface CameraStretch {
	from: number;
	to: number;
	angle: GroupAngle;
	/** The chosen angle was not recording here. */
	fallback: boolean;
}

/**
 * Which recording to show over a range when `wanted` is chosen. Where it was not recording,
 * another one takes over, because a hole would be black. The previous choice is preferred.
 * Frames that nobody recorded are left out.
 */
export function coverRange(options: {
	from: number;
	to: number;
	timeAt: (frame: number) => number;
	wanted: GroupAngle;
	angles: readonly GroupAngle[];
	preferred?: GroupAngle;
}): CameraStretch[] {
	const { from, to, timeAt, wanted, angles } = options;
	const rate = timeAt(from + 1) - timeAt(from);
	const start = timeAt(from);
	// An angle is used for a frame when it covers the middle of it.
	const frameOf = (time: number) => Math.max(from, Math.ceil((time - start) / rate + from - 0.5));
	const covers = (angle: GroupAngle, frame: number) => windowAt(angle, timeAt(frame + 0.5));
	const stretches: CameraStretch[] = [];
	let preferred = options.preferred;
	let frame = from;
	while (frame < to) {
		const chosen = covers(wanted, frame);
		if (chosen) {
			const end = Math.min(to, Math.max(frame + 1, frameOf(chosen.end)));
			stretches.push({ from: frame, to: end, angle: wanted, fallback: false });
			preferred = wanted;
			frame = end;
			continue;
		}
		const back = Math.min(
			to,
			...wanted.windows.map((window) => frameOf(window.start)).filter((next) => next > frame)
		);
		const candidates = angles.flatMap((angle) => {
			const window = covers(angle, frame);
			return window ? [{ angle, end: frameOf(window.end) }] : [];
		});
		const other =
			candidates.find(({ angle }) => angle.id === preferred?.id) ??
			candidates.toSorted((left, right) => right.end - left.end)[0];
		if (other) {
			const end = Math.min(back, Math.max(frame + 1, other.end));
			stretches.push({ from: frame, to: end, angle: other.angle, fallback: true });
			preferred = other.angle;
			frame = end;
			continue;
		}
		const starts = angles.flatMap((angle) => angle.windows.map((window) => frameOf(window.start)));
		frame = Math.min(to, ...starts.filter((next) => next > frame));
	}
	return stretches;
}

/**
 * The speed that keeps a piece on the group's clock. A drift that stays under half a frame is
 * left alone, because a clip at normal speed keeps its original picture data in an export.
 */
export function pieceSpeed(exact: number, plain: number, seconds: number, fps: number): number {
	return Math.abs(exact - plain) * seconds < 0.5 / fps ? plain : exact;
}
