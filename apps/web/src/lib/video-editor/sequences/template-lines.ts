/*
 * Lines and arrows of a reusable block. A line names the layers it connects, or points, and this
 * works out where it meets their edges and where its arrowheads sit. Pure: all lengths are pixels
 * of the block, measured from its top left corner.
 */
import type { ShapePathVertex } from '../project/types';

type Point = { x: number; y: number };

/** Something a line can end at: the centre and size of a layer. */
export interface LineTarget extends Point {
	width: number;
	height: number;
	round?: boolean;
}

export interface TemplateLine {
	from: LineTarget | Point;
	to: LineTarget | Point;
	via: readonly Point[];
	/** How far a line without `via` bows out, as a share of its length. */
	bend: number;
	/** Whether a line through points curves smoothly. */
	curved: boolean;
	strokeWidth: number;
	arrow?: 'start' | 'end' | 'both';
	/** Room between the line and the layers it connects. */
	gap: number;
}

export interface LineShape extends Point {
	width: number;
	height: number;
	line: ShapePathVertex[];
	heads: { at: 'start' | 'end'; vertices: ShapePathVertex[] }[];
}

const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const along = (from: Point, direction: Point, distance: number): Point => ({
	x: from.x + direction.x * distance,
	y: from.y + direction.y * distance
});
function unit(vector: Point): Point {
	const length = Math.hypot(vector.x, vector.y) || 1;
	return { x: vector.x / length, y: vector.y / length };
}

/** Where a line leaves a layer on its way to `towards`. A bare point is used as it is. */
function edge(target: LineTarget | Point, towards: Point, gap: number): Point {
	if (!('width' in target)) return target;
	const direction = unit(minus(towards, target));
	const across = Math.abs(direction.x) / Math.max(1, target.width / 2);
	const down = Math.abs(direction.y) / Math.max(1, target.height / 2);
	const inside = target.round ? Math.hypot(across, down) : Math.max(across, down);
	return along(target, direction, 1 / Math.max(inside, 1e-6) + gap);
}

/** One curve per pair of points: the handles leave each point towards its neighbours. */
function handles(points: readonly Point[], line: TemplateLine, bow: Point | null) {
	return points.map((point, index) => {
		const previous = points[index - 1];
		const next = points[index + 1];
		const none = { x: 0, y: 0 };
		if (bow)
			return {
				in: previous ? { x: ((bow.x - point.x) * 2) / 3, y: ((bow.y - point.y) * 2) / 3 } : none,
				out: next ? { x: ((bow.x - point.x) * 2) / 3, y: ((bow.y - point.y) * 2) / 3 } : none
			};
		if (!line.curved || !previous || !next) return { in: none, out: none };
		const slope = minus(next, previous);
		return {
			in: { x: -slope.x / 6, y: -slope.y / 6 },
			out: { x: slope.x / 6, y: slope.y / 6 }
		};
	});
}

export function templateLine(line: TemplateLine): LineShape {
	const span = minus(line.to, line.from);
	const middle = { x: (line.from.x + line.to.x) / 2, y: (line.from.y + line.to.y) / 2 };
	const bowed = line.via.length === 0 && line.bend !== 0;
	const bow = bowed
		? { x: middle.x + span.y * line.bend * 2, y: middle.y - span.x * line.bend * 2 }
		: null;
	const first = bow ?? line.via[0] ?? line.to;
	const last = bow ?? line.via.at(-1) ?? line.from;
	const points = [edge(line.from, first, line.gap), ...line.via, edge(line.to, last, line.gap)];
	const curves = handles(points, line, bow);

	const headLength = Math.max(line.strokeWidth * 4.5, 12);
	const heads: { at: 'start' | 'end'; corners: Point[] }[] = [];
	for (const at of ['start', 'end'] as const) {
		if (line.arrow !== at && line.arrow !== 'both') continue;
		const index = at === 'start' ? 0 : points.length - 1;
		const tip = points[index]!;
		const neighbour = points[at === 'start' ? 1 : index - 1]!;
		const handle = at === 'start' ? curves[index]!.out : curves[index]!.in;
		const other = at === 'start' ? curves[index + 1]!.in : curves[index - 1]!.out;
		const towards =
			handle.x || handle.y
				? { x: tip.x + handle.x, y: tip.y + handle.y }
				: { x: neighbour.x + other.x, y: neighbour.y + other.y };
		const back = unit(minus(towards, tip));
		const base = along(tip, back, headLength);
		const side = { x: -back.y, y: back.x };
		heads.push({
			at,
			corners: [tip, along(base, side, headLength * 0.45), along(base, side, -headLength * 0.45)]
		});
		// The stroke stops inside the head, or its blunt end would show beside the tip.
		points[index] = along(tip, back, headLength * 0.7);
	}

	const reach = [
		...points,
		...points.flatMap((point, index) => [
			{ x: point.x + curves[index]!.in.x, y: point.y + curves[index]!.in.y },
			{ x: point.x + curves[index]!.out.x, y: point.y + curves[index]!.out.y }
		]),
		...heads.flatMap((head) => head.corners)
	];
	const margin = line.strokeWidth;
	const left = Math.floor(Math.min(...reach.map((point) => point.x)) - margin);
	const top = Math.floor(Math.min(...reach.map((point) => point.y)) - margin);
	const width = Math.ceil(Math.max(...reach.map((point) => point.x)) + margin) - left;
	const height = Math.ceil(Math.max(...reach.map((point) => point.y)) + margin) - top;
	const vertex = (point: Point, own = { in: { x: 0, y: 0 }, out: { x: 0, y: 0 } }) => ({
		position: [(point.x - left) / width, (point.y - top) / height] as [number, number],
		inHandle: [own.in.x / width, own.in.y / height] as [number, number],
		outHandle: [own.out.x / width, own.out.y / height] as [number, number]
	});
	return {
		x: left + width / 2,
		y: top + height / 2,
		width,
		height,
		line: points.map((point, index) => vertex(point, curves[index])),
		heads: heads.map(({ at, corners }) => ({ at, vertices: corners.map((point) => vertex(point)) }))
	};
}
