/** One known place on the line: a minute of the day and its distance from the start in pixels. */
export interface Anchor {
	minutes: number;
	at: number;
}

export const STEP = 15;
const MORNING = 6 * 60;
export const DAY = 24 * 60;

/** The line runs from morning to midnight and only starts earlier for something that is there. */
export function dayStart(moments: readonly number[]): number {
	return Math.min(MORNING, ...moments.map((minutes) => Math.floor(minutes / 60) * 60));
}

/** Where a minute sits between the known places, straight from one to the next. */
export function placeOf(anchors: readonly Anchor[], minutes: number): number {
	return between(anchors, minutes, 'minutes', 'at');
}

export function minutesAt(anchors: readonly Anchor[], at: number): number {
	return between(anchors, at, 'at', 'minutes');
}

function between(
	anchors: readonly Anchor[],
	value: number,
	from: keyof Anchor,
	to: keyof Anchor
): number {
	const first = anchors[0];
	const last = anchors.at(-1);
	if (!first || !last) return 0;
	if (value <= first[from]) return first[to];
	for (let index = 1; index < anchors.length; index++) {
		const a = anchors[index - 1];
		const b = anchors[index];
		if (value > b[from]) continue;
		const span = b[from] - a[from];
		return span ? a[to] + ((value - a[from]) / span) * (b[to] - a[to]) : b[to];
	}
	return last[to];
}

/** The time a drop means: a free time when it is close enough, otherwise the nearest quarter. */
export function snap(minutes: number, free: readonly number[], reach: number): number {
	const near = free
		.map((time) => ({ time, distance: Math.abs(time - minutes) }))
		.filter(({ distance }) => distance <= reach)
		.sort((a, b) => a.distance - b.distance)[0];
	return near?.time ?? Math.min(DAY - STEP, Math.max(0, Math.round(minutes / STEP) * STEP));
}

/**
 * Puts each card on the highest row where it touches none of the ones before it, so whatever
 * comes first in the list stays closest to the line.
 */
export function rows(cards: readonly { left: number; width: number }[], gap = 8): number[] {
	const taken: { left: number; width: number }[][] = [];
	return cards.map((card) => {
		let row = taken.findIndex((others) =>
			others.every(
				({ left, width }) => left + width + gap <= card.left || card.left + card.width + gap <= left
			)
		);
		if (row < 0) row = taken.push([]) - 1;
		taken[row].push(card);
		return row;
	});
}
