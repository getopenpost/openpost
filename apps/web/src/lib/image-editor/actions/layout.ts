/* Places layers from words such as "bottom-left" or "row 2 of 3" instead of coordinates. */
import type {
	ImageEditorCrop,
	ImageEditorLayer,
	ImageEditorTextValue,
	ImageEditorTransform
} from '../types';
import { rotateImageEditorTransformAroundCenter } from '../crop';
import type { Anchor, TextMeasurer } from './types';

export interface Size {
	width: number;
	height: number;
}

export interface Box extends Size {
	x: number;
	y: number;
}

type Length = number | string;

export interface Placement {
	at?: Anchor;
	margin?: Length;
	x?: Length;
	y?: Length;
	width?: Length;
	height?: Length;
	grid?: {
		columns: number;
		rows: number;
		column: number;
		row: number;
		column_span: number;
		row_span: number;
		gap?: Length;
	};
	below?: string;
	above?: string;
	right_of?: string;
	left_of?: string;
	gap?: Length;
	fill_page?: boolean;
	rotation?: number;
}

export function resolveLength(value: Length, whole: number): number {
	if (Number.isFinite(value)) return Number(value);
	return (Number.parseFloat(String(value)) / 100) * whole;
}

/** 0 for left or top, 0.5 for the middle, 1 for right or bottom. */
export function anchorShares(at: Anchor) {
	return {
		x: at.endsWith('left') ? 0 : at.endsWith('right') ? 1 : 0.5,
		y: at.startsWith('top') ? 0 : at.startsWith('bottom') ? 1 : 0.5
	};
}

export function contentArea(page: Size, margin: Length = '8%'): Box {
	const distance = Math.max(0, resolveLength(margin, Math.min(page.width, page.height)));
	return {
		x: Math.min(distance, page.width / 2),
		y: Math.min(distance, page.height / 2),
		width: Math.max(1, page.width - distance * 2),
		height: Math.max(1, page.height - distance * 2)
	};
}

function gridCell(area: Box, grid: NonNullable<Placement['grid']>, shortSide: number): Box {
	const gap = resolveLength(grid.gap ?? '3%', shortSide);
	const columnWidth = (area.width - gap * (grid.columns - 1)) / grid.columns;
	const rowHeight = (area.height - gap * (grid.rows - 1)) / grid.rows;
	return {
		x: area.x + (grid.column - 1) * (columnWidth + gap),
		y: area.y + (grid.row - 1) * (rowHeight + gap),
		width: Math.max(1, columnWidth * grid.column_span + gap * (grid.column_span - 1)),
		height: Math.max(1, rowHeight * grid.row_span + gap * (grid.row_span - 1))
	};
}

/**
 * Finds the box of a layer. `natural` receives the room there is, with the sizes
 * the caller asked for already applied, and returns the size the layer takes.
 */
export function placeLayer(
	page: Size,
	placement: Placement,
	natural: (room: Size, asked: { width: boolean; height: boolean }) => Size,
	boxOf: (reference: string) => Box
): Box {
	if (placement.fill_page) return { x: 0, y: 0, width: page.width, height: page.height };
	const shortSide = Math.min(page.width, page.height);
	let area = contentArea(page, placement.margin);
	if (placement.grid) area = gridCell(area, placement.grid, shortSide);
	const gap = resolveLength(placement.gap ?? '3%', shortSide);
	const at = anchorShares(placement.at ?? 'center');
	const right = area.x + area.width;
	const bottom = area.y + area.height;

	let left = placement.x === undefined ? undefined : resolveLength(placement.x, page.width);
	let top = placement.y === undefined ? undefined : resolveLength(placement.y, page.height);
	let endX: number | undefined;
	let endY: number | undefined;
	if (placement.below !== undefined) {
		const box = boxOf(placement.below);
		top = box.y + box.height + gap;
	}
	if (placement.above !== undefined) endY = boxOf(placement.above).y - gap;
	if (placement.right_of !== undefined) {
		const box = boxOf(placement.right_of);
		left = box.x + box.width + gap;
		if (top === undefined && placement.at === undefined) top = box.y;
	}
	if (placement.left_of !== undefined) {
		const box = boxOf(placement.left_of);
		endX = box.x - gap;
		if (top === undefined && placement.at === undefined) top = box.y;
	}
	const asked = { width: placement.width !== undefined, height: placement.height !== undefined };
	const room = {
		width: Math.max(
			1,
			placement.width !== undefined
				? resolveLength(placement.width, page.width)
				: (endX ?? right) - (left ?? area.x)
		),
		height: Math.max(
			1,
			placement.height !== undefined
				? resolveLength(placement.height, page.height)
				: (endY ?? bottom) - (top ?? area.y)
		)
	};
	const size = natural(room, asked);
	return {
		x: left ?? (endX === undefined ? area.x + (area.width - size.width) * at.x : endX - size.width),
		y:
			top ??
			(endY === undefined ? area.y + (area.height - size.height) * at.y : endY - size.height),
		width: size.width,
		height: size.height
	};
}

/** Rounded, because half pixels blur edges, and turned around its middle. */
export function boxTransform(box: Box, rotation = 0): ImageEditorTransform {
	const transform: ImageEditorTransform = {
		x: Math.round(box.x),
		y: Math.round(box.y),
		width: Math.max(1, Math.round(box.width)),
		height: Math.max(1, Math.round(box.height)),
		rotation: 0,
		flip_x: false,
		flip_y: false
	};
	return rotation ? rotateImageEditorTransformAroundCenter(transform, rotation) : transform;
}

/** The straight box around a turned layer. */
export function transformBounds(transform: ImageEditorTransform): Box {
	const radians = (transform.rotation * Math.PI) / 180;
	const cosine = Math.cos(radians);
	const sine = Math.sin(radians);
	const corners = [
		[0, 0],
		[transform.width, 0],
		[transform.width, transform.height],
		[0, transform.height]
	].map(([x, y]) => ({
		x: transform.x + x! * cosine - y! * sine,
		y: transform.y + x! * sine + y! * cosine
	}));
	const x = Math.min(...corners.map((corner) => corner.x));
	const y = Math.min(...corners.map((corner) => corner.y));
	return {
		x,
		y,
		width: Math.max(...corners.map((corner) => corner.x)) - x,
		height: Math.max(...corners.map((corner) => corner.y)) - y
	};
}

/**
 * What people see of a layer. A text box is wider and taller than its letters, so
 * distances to the box look uneven; a turned or curved text keeps its box.
 */
export function visibleBox(
	layer: Pick<ImageEditorLayer, 'transform' | 'text'>,
	measure: TextMeasurer
): Box {
	const { text, transform } = layer;
	if (!text?.text.trim() || transform.rotation || (text.curve && text.curve.type !== 'none'))
		return transformBounds(transform);
	const measured = measure(text, transform.width);
	const share = text.align === 'left' ? 0 : text.align === 'right' ? 1 : 0.5;
	const { top, bottom } = measured.letters();
	return {
		x: transform.x + (measured.width - measured.ink) * share,
		y: transform.y + top,
		width: measured.ink,
		height: bottom - top
	};
}

export function unionBox(boxes: Box[]): Box {
	const x = Math.min(...boxes.map((box) => box.x));
	const y = Math.min(...boxes.map((box) => box.y));
	return {
		x,
		y,
		width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
		height: Math.max(...boxes.map((box) => box.y + box.height)) - y
	};
}

export function containSize(source: Size, room: Size): Size {
	const scale = Math.min(room.width / source.width, room.height / source.height);
	return { width: source.width * scale, height: source.height * scale };
}

/** The largest window of the box's shape around the focus point. */
export function focusCrop(
	source: Size,
	box: Size,
	focus: Anchor | { x: number; y: number } = 'center'
): ImageEditorCrop {
	const point = focus instanceof Object ? focus : anchorShares(focus);
	const sourceAspect = source.width / Math.max(1, source.height);
	const boxAspect = box.width / Math.max(1, box.height);
	const width = Math.min(1, boxAspect / sourceAspect);
	const height = Math.min(1, sourceAspect / boxAspect);
	return {
		x: Math.min(Math.max(point.x - width / 2, 0), 1 - width),
		y: Math.min(Math.max(point.y - height / 2, 0), 1 - height),
		width,
		height
	};
}

/** Text under 9 pixels on a phone, where a design is about 375 pixels wide, cannot be read. */
const PHONE_WIDTH = 375;
const PHONE_MINIMUM = 9;
/** Letters this small on a video thumbnail are 8 pixels high in a list, where nobody reads them. */
const THUMBNAIL_MINIMUM = 60;
/** On a video thumbnail, capitals this share of its height still read clearly at 168 pixels wide (~11 px caps). */
export const THUMBNAIL_CAPITALS = 0.12;

/** Video thumbnails are the one format people see far smaller than it is made. */
export function isVideoThumbnail(page: Size): boolean {
	return page.width === 1280 && page.height === 720;
}

/** Default title font size on a video thumbnail, matching design.check's small_headline bar. */
export function thumbnailHeadlineSize(page: Size): number {
	return Math.ceil((page.height * THUMBNAIL_CAPITALS) / 0.65);
}

/** The width of a video thumbnail on a home page, and in the list beside a video. */
export const THUMBNAIL_VIEWS = [320, 168] as const;

/** What YouTube draws over a thumbnail: the length of the video, the watched bar and the buttons on hover. */
export const THUMBNAIL_COVERS = {
	length: { x: 1060, y: 630, width: 220, height: 90 },
	bar: { x: 0, y: 695, width: 1280, height: 25 },
	buttons: { x: 1100, y: 0, width: 180, height: 90 }
} as const satisfies Record<string, Box>;

/** The smallest font size people can read where they will see the page. */
export function readableFontSize(page: Size): number {
	if (isVideoThumbnail(page)) return THUMBNAIL_MINIMUM;
	return Math.ceil((page.width * PHONE_MINIMUM) / PHONE_WIDTH);
}

const MAXIMUM_FONT_SIZE = 1000;
const UNWRAPPED_WIDTH = 1_000_000;

interface FittedText extends Size {
	fontSize: number;
	fits: boolean;
}

/** Overlap of two boxes in square pixels. */
export function sharedArea(left: Box, right: Box): number {
	const width = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
	const height = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
	return width > 0 && height > 0 ? width * height : 0;
}

/** The largest size, up to the authored one, at which the text stays inside the box. */
export function fitTextToBox(
	text: ImageEditorTextValue,
	room: Size,
	minimum: number,
	measure: TextMeasurer
): FittedText {
	const attempt = (fontSize: number): FittedText => {
		const measured = measure({ ...text, font_size: fontSize }, room.width);
		return {
			fontSize,
			width: Math.max(room.width, measured.width),
			height: measured.height,
			fits: measured.width <= room.width + 0.5 && measured.height <= room.height + 0.5
		};
	};
	const authored = attempt(text.font_size);
	if (authored.fits || text.font_size <= minimum) return authored;
	const smallest = attempt(minimum);
	if (!smallest.fits) return smallest;
	let best = smallest;
	let low = minimum;
	let high = Math.floor(text.font_size);
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		const candidate = attempt(middle);
		if (candidate.fits) {
			best = candidate;
			low = middle;
		} else high = middle - 1;
	}
	return best;
}

/** The largest size at which the text fills the box. Without a height no line wraps to get there. */
export function growTextToBox(
	text: ImageEditorTextValue,
	room: Size,
	keepLines: boolean,
	measure: TextMeasurer
): FittedText {
	let largest = MAXIMUM_FONT_SIZE;
	if (keepLines) {
		// Letters scale evenly, so one measurement of the unwrapped lines gives the size.
		const { ink } = measure({ ...text, font_size: 100 }, UNWRAPPED_WIDTH);
		largest = Math.max(1, Math.min(largest, Math.floor((100 * room.width) / Math.max(1, ink))));
	}
	return fitTextToBox({ ...text, font_size: largest }, room, 1, measure);
}
