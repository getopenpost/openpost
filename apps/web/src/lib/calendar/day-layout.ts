/** Heights in pixels, gap included. They match the chip variants in `post-chip.svelte`. */
export const TALL_ROW = 66;
export const CARD_ROW = 44;
export const LINE_ROW = 24;
export const MORE_ROW = 20;

export type ChipVariant = 'tall' | 'card' | 'line';

export const ROW_HEIGHT = { tall: TALL_ROW, card: CARD_ROW, line: LINE_ROW } satisfies Record<
	ChipVariant,
	number
>;

export interface DayFold {
	/** `tall` gives the title two lines, `card` one, and `line` is a single row. */
	variant: ChipVariant;
	shown: number;
}

/**
 * A quiet day shows whole cards. A busy one turns to rows, then folds the rest behind "more". Rows
 * are too small for a finger, so on touch the cards fold instead.
 */
export function foldDay(count: number, height: number, touch = false): DayFold {
	if (count * TALL_ROW <= height) return { variant: 'tall', shown: count };
	if (count * CARD_ROW <= height) return { variant: 'card', shown: count };
	const variant = touch ? 'card' : 'line';
	const row = ROW_HEIGHT[variant];
	if (count * row <= height) return { variant, shown: count };
	const shown = Math.max(1, Math.floor((height - MORE_ROW) / row));
	return { variant, shown: Math.min(count, shown) };
}

/** What stays in sight on a folded day, in order. `priority` entries never go behind "more" first. */
export function visibleEntries<T>(
	entries: readonly T[],
	shown: number,
	priority: (entry: T) => number
): T[] {
	const kept = new Set(entries.toSorted((a, b) => priority(b) - priority(a)).slice(0, shown));
	return entries.filter((entry) => kept.has(entry));
}

export interface PlacedEntry<T> {
	entry: T;
	top: number;
	lane: number;
	lanes: number;
}

export interface LaneLayout<T> {
	placed: PlacedEntry<T>[];
	folds: LaneFold<T>[];
}

export interface LaneFold<T> {
	top: number;
	hidden: T[];
	lanes: number;
}

/**
 * Places posts at their minute. Posts that would cover each other share the width in lanes; past
 * `maxLanes` the last lane says how many more there are.
 */
export function placeInLanes<T extends { minutes: number }>(
	entries: readonly T[],
	{ hourHeight, height, maxLanes }: { hourHeight: number; height: number; maxLanes: number }
): LaneLayout<T> {
	const placed: PlacedEntry<T>[] = [];
	const folds: LaneFold<T>[] = [];
	let cluster: { entry: T; top: number; lane: number }[] = [];
	let laneEnds: number[] = [];

	const close = () => {
		const lanes = Math.min(laneEnds.length, maxLanes);
		const open = laneEnds.length > maxLanes ? maxLanes - 1 : lanes;
		const hidden = cluster.filter((item) => item.lane >= open);
		for (const item of cluster) if (item.lane < open) placed.push({ ...item, lanes });
		if (hidden.length)
			folds.push({ top: hidden[0].top, hidden: hidden.map(({ entry }) => entry), lanes });
		cluster = [];
		laneEnds = [];
	};

	for (const entry of entries.toSorted((a, b) => a.minutes - b.minutes)) {
		// The last minutes of a day would hang below the grid.
		const top = Math.min((entry.minutes / 60) * hourHeight, 24 * hourHeight - height);
		if (laneEnds.length && laneEnds.every((end) => end <= top)) close();
		const free = laneEnds.findIndex((end) => end <= top);
		// Folded lanes share one end. With equal heights the newest entry always ends last.
		const lane = free === -1 ? Math.min(laneEnds.length, maxLanes) : free;
		laneEnds[lane] = top + height;
		cluster.push({ entry, top, lane });
	}
	close();
	return { placed, folds };
}
