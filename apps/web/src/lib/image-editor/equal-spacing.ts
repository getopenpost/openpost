/** A box along one axis, with where it sits on the other one. */
export interface SpacingBox {
	start: number;
	end: number;
	crossStart: number;
	crossEnd: number;
}

export interface SpacingGap {
	from: number;
	to: number;
	/** Where the hint line crosses the gap. */
	cross: number;
}

export interface EqualSpacing {
	start: number;
	gaps: [SpacingGap, SpacingGap];
}

/**
 * Where a moving box leaves the same gap as its neighbours: centred between two,
 * or continuing a row. Only boxes that share a row or column with it count.
 */
export function equalSpacing(
	moving: SpacingBox,
	boxes: readonly SpacingBox[],
	limit: number
): EqualSpacing | null {
	const size = moving.end - moving.start;
	const row = boxes.filter(
		(box) => box.crossStart < moving.crossEnd && box.crossEnd > moving.crossStart
	);
	const before = nearestFirst(row, (box) => moving.start + limit - box.end);
	const after = nearestFirst(row, (box) => box.start - moving.end + limit);
	const [left, right] = [before[0], after[0]];
	const leftOfLeft = left && nearestFirst(row, (box) => left.start - box.end)[0];
	const rightOfRight = right && nearestFirst(row, (box) => box.start - right.end)[0];

	const found: EqualSpacing[] = [];
	if (left && right) {
		const start = (left.end + right.start - size) / 2;
		if (start > left.end) {
			found.push({
				start,
				gaps: [gap(left.end, start, left, moving), gap(start + size, right.start, moving, right)]
			});
		}
	}
	if (left && leftOfLeft) {
		const start = left.end + left.start - leftOfLeft.end;
		found.push({
			start,
			gaps: [gap(leftOfLeft.end, left.start, leftOfLeft, left), gap(left.end, start, left, moving)]
		});
	}
	if (right && rightOfRight) {
		const start = right.start - (rightOfRight.start - right.end) - size;
		found.push({
			start,
			gaps: [
				gap(start + size, right.start, moving, right),
				gap(right.end, rightOfRight.start, right, rightOfRight)
			]
		});
	}
	const distance = (spacing: EqualSpacing) => Math.abs(spacing.start - moving.start);
	return (
		found
			.filter((spacing) => distance(spacing) <= limit)
			.sort((first, second) => distance(first) - distance(second))[0] ?? null
	);
}

function nearestFirst(boxes: readonly SpacingBox[], room: (box: SpacingBox) => number) {
	return boxes.filter((box) => room(box) > 0).sort((first, second) => room(first) - room(second));
}

function gap(from: number, to: number, first: SpacingBox, second: SpacingBox): SpacingGap {
	const start = Math.max(first.crossStart, second.crossStart);
	const end = Math.min(first.crossEnd, second.crossEnd);
	return { from, to, cross: (start + end) / 2 };
}
