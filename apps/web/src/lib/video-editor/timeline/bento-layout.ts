/**
 * Pure layout geometry for split screens, grids, PiP corners, vertical-beside-wide,
 * and single-clip side fills. Uses existing `transform` and `crop` (`refit: true`)
 * fields so preview, canvas export, and the planar memory compositor agree.
 */
import type {
	CropSettings,
	ItemTransform,
	TimelineItem,
	TimelineTransition
} from '../project/types';

export const BENTO_LAYOUT_PRESETS = [
	'side-by-side',
	'stacked',
	'three-row',
	'one-big-two-small',
	'grid-4',
	'pip-tl',
	'pip-tr',
	'pip-bl',
	'pip-br',
	'vertical-beside-wide',
	'two-vertical',
	'three-vertical',
	'side-fill-blur',
	'side-fill-color',
	'side-fill-clip',
	// Legacy aliases retained for saved custom presets and existing callers.
	'auto',
	'row',
	'column',
	'pip',
	'focus-sidebar',
	'grid'
] as const;

export type BentoLayoutPreset = (typeof BENTO_LAYOUT_PRESETS)[number];
export type LayoutFitMode = 'fill' | 'fit';

export interface LayoutFocusPoint {
	/** 0 = left edge, 0.5 = center, 1 = right edge. */
	x: number;
	/** 0 = top edge, 0.5 = center, 1 = bottom edge. */
	y: number;
}

export interface LayoutCellOption {
	fit?: LayoutFitMode;
	focus?: LayoutFocusPoint;
}

export interface BentoLayoutConfig {
	preset: BentoLayoutPreset;
	cols?: number;
	rows?: number;
	gap?: number;
	padding?: number;
	cornerRadius?: number;
	/** Default cell sizing mode: 'fill' crops to fill the cell; 'fit' letterboxes inside it. */
	fit?: LayoutFitMode;
	/** Per-cell overrides for fill/fit and focus point, indexed by cell order. */
	cells?: readonly LayoutCellOption[];
}

export interface BentoLayoutItem {
	id: string;
	sourceWidth: number;
	sourceHeight: number;
}

export interface BentoGridDimensions {
	cols: number;
	rows: number;
}

export interface BentoSourceSize {
	sourceWidth: number;
	sourceHeight: number;
}

export interface LayoutCellRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface LayoutCellResult {
	cell: LayoutCellRect;
	transform: ItemTransform;
	crop?: CropSettings;
	fit: LayoutFitMode;
	focus: LayoutFocusPoint;
}

interface BentoFittedSize {
	width: number;
	height: number;
}

interface LayoutFrame {
	width: number;
	height: number;
	gap: number;
	padding: number;
	availableWidth: number;
	availableHeight: number;
	canvasCenterX: number;
	canvasCenterY: number;
}

const ASPECT_EPSILON = 1e-4;
const PORTRAIT_ASPECT_THRESHOLD = 0.95;

function finitePositive(value: number | undefined, fallback: number): number {
	return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function clampedInteger(value: number | undefined, fallback: number, max: number): number {
	return Math.max(1, Math.min(max, Math.round(finitePositive(value, fallback))));
}

function clamp01(value: number | undefined, fallback = 0.5): number {
	if (value === undefined || !Number.isFinite(value)) return fallback;
	return Math.min(1, Math.max(0, value));
}

export function isPipPreset(preset: BentoLayoutPreset): boolean {
	return (
		preset === 'pip' ||
		preset === 'pip-tl' ||
		preset === 'pip-tr' ||
		preset === 'pip-bl' ||
		preset === 'pip-br'
	);
}

export function isSideFillPreset(preset: BentoLayoutPreset): boolean {
	return preset === 'side-fill-blur' || preset === 'side-fill-color' || preset === 'side-fill-clip';
}

/** Whether a source is vertical (portrait) placed onto a wide (landscape) canvas. */
export function isVerticalOnWideCanvas(
	sourceWidth: number,
	sourceHeight: number,
	canvasWidth: number,
	canvasHeight: number
): boolean {
	const sw = finitePositive(sourceWidth, 1);
	const sh = finitePositive(sourceHeight, 1);
	const cw = finitePositive(canvasWidth, 1920);
	const ch = finitePositive(canvasHeight, 1080);
	return cw > ch && sw / sh < PORTRAIT_ASPECT_THRESHOLD;
}

/** Whether a source leaves visible letterbox or pillarbox bars on the canvas. */
export function hasCanvasAspectMismatch(
	sourceWidth: number,
	sourceHeight: number,
	canvasWidth: number,
	canvasHeight: number
): boolean {
	const sw = finitePositive(sourceWidth, 1);
	const sh = finitePositive(sourceHeight, 1);
	const cw = finitePositive(canvasWidth, 1920);
	const ch = finitePositive(canvasHeight, 1080);
	const sourceAspect = sw / sh;
	const canvasAspect = cw / ch;
	return Math.abs(sourceAspect - canvasAspect) / Math.max(sourceAspect, canvasAspect) >= 0.15;
}

export function computeGridDimensions(count: number): BentoGridDimensions {
	if (count <= 0) return { cols: 0, rows: 0 };
	const cols = Math.ceil(Math.sqrt(count));
	return { cols, rows: Math.ceil(count / cols) };
}

export function fitContain(
	sourceWidth: number,
	sourceHeight: number,
	cellWidth: number,
	cellHeight: number
): BentoFittedSize {
	const safeWidth = finitePositive(sourceWidth, 1);
	const safeHeight = finitePositive(sourceHeight, 1);
	const scale = Math.max(
		1 / Math.max(safeWidth, safeHeight),
		Math.min(cellWidth / safeWidth, cellHeight / safeHeight)
	);
	return {
		width: Math.max(1, Math.round(safeWidth * scale)),
		height: Math.max(1, Math.round(safeHeight * scale))
	};
}

/**
 * Compute a `refit: true` cover crop that fills `cellWidth x cellHeight` from
 * `sourceWidth x sourceHeight` centered on `focus` without distorting aspect ratio.
 * Returns `undefined` when the source already matches the cell aspect ratio.
 */
export function computeCoverCrop(
	sourceWidth: number,
	sourceHeight: number,
	cellWidth: number,
	cellHeight: number,
	focus: LayoutFocusPoint = { x: 0.5, y: 0.5 }
): CropSettings | undefined {
	const sw = finitePositive(sourceWidth, 1);
	const sh = finitePositive(sourceHeight, 1);
	const cw = finitePositive(cellWidth, 1);
	const ch = finitePositive(cellHeight, 1);
	const sourceAspect = sw / sh;
	const cellAspect = cw / ch;
	const fx = clamp01(focus.x, 0.5);
	const fy = clamp01(focus.y, 0.5);

	if (Math.abs(sourceAspect - cellAspect) / Math.max(sourceAspect, cellAspect) < ASPECT_EPSILON) {
		return undefined;
	}

	if (sourceAspect > cellAspect) {
		const visibleWidth = Math.max(0.001, Math.min(1, cellAspect / sourceAspect));
		const excess = 1 - visibleWidth;
		const left = fx * excess;
		const right = Math.max(0, excess - left);
		return { left, right, top: 0, bottom: 0, refit: true };
	}

	const visibleHeight = Math.max(0.001, Math.min(1, sourceAspect / cellAspect));
	const excess = 1 - visibleHeight;
	const top = fy * excess;
	const bottom = Math.max(0, excess - top);
	return { left: 0, right: 0, top, bottom, refit: true };
}

/** Place one source inside a top-left canvas `cell` in either fill or fit mode. */
export function computeCellPlacement(
	sourceWidth: number,
	sourceHeight: number,
	cell: LayoutCellRect,
	canvasWidth: number,
	canvasHeight: number,
	options: {
		fit?: LayoutFitMode;
		focus?: LayoutFocusPoint;
		cornerRadius?: number;
	} = {}
): LayoutCellResult {
	const fit: LayoutFitMode = options.fit ?? 'fill';
	const focus: LayoutFocusPoint = {
		x: clamp01(options.focus?.x, 0.5),
		y: clamp01(options.focus?.y, 0.5)
	};
	const cellWidth = Math.max(1, Math.round(cell.width));
	const cellHeight = Math.max(1, Math.round(cell.height));
	const roundedCell: LayoutCellRect = {
		x: Math.round(cell.x),
		y: Math.round(cell.y),
		width: cellWidth,
		height: cellHeight
	};
	const centerX = roundedCell.x + cellWidth / 2 - canvasWidth / 2;
	const centerY = roundedCell.y + cellHeight / 2 - canvasHeight / 2;
	const radius =
		options.cornerRadius !== undefined && Number.isFinite(options.cornerRadius)
			? Math.max(0, Math.round(options.cornerRadius))
			: undefined;

	if (fit === 'fit') {
		const fitted = fitContain(sourceWidth, sourceHeight, cellWidth, cellHeight);
		return {
			cell: roundedCell,
			fit,
			focus,
			crop: undefined,
			transform: {
				x: centerX,
				y: centerY,
				width: fitted.width,
				height: fitted.height,
				anchorX: fitted.width / 2,
				anchorY: fitted.height / 2,
				rotation: 0,
				...(radius !== undefined && { cornerRadius: radius })
			}
		};
	}

	const crop = computeCoverCrop(sourceWidth, sourceHeight, cellWidth, cellHeight, focus);
	return {
		cell: roundedCell,
		fit,
		focus,
		crop,
		transform: {
			x: centerX,
			y: centerY,
			width: cellWidth,
			height: cellHeight,
			anchorX: cellWidth / 2,
			anchorY: cellHeight / 2,
			rotation: 0,
			...(radius !== undefined && { cornerRadius: radius })
		}
	};
}

function createLayoutFrame(
	items: readonly BentoLayoutItem[],
	canvasWidth: number,
	canvasHeight: number,
	config: BentoLayoutConfig
): LayoutFrame | null {
	if (items.length === 0) return null;
	const width = finitePositive(canvasWidth, 1920);
	const height = finitePositive(canvasHeight, 1080);
	const maxPadding = Math.max(0, Math.min(width, height) / 2 - 1);
	const padding = Math.max(
		0,
		Math.min(maxPadding, Number.isFinite(config.padding) ? (config.padding ?? 0) : 0)
	);
	const gap = Math.max(
		0,
		Math.min(Math.min(width, height), Number.isFinite(config.gap) ? (config.gap ?? 0) : 0)
	);
	return {
		width,
		height,
		gap,
		padding,
		availableWidth: Math.max(1, width - padding * 2),
		availableHeight: Math.max(1, height - padding * 2),
		canvasCenterX: width / 2,
		canvasCenterY: height / 2
	};
}

/** Divide `[start, start + span]` into `count` integer-snapped segments separated by `gap`. */
function partitionAxis(
	start: number,
	span: number,
	count: number,
	rawGap: number
): Array<{ start: number; size: number }> {
	if (count <= 0) return [];
	const gapLimit = count > 1 ? Math.max(0, (span - count) / (count - 1)) : rawGap;
	const gap = Math.min(rawGap, gapLimit);
	const cellSpan = Math.max(1, (span - gap * Math.max(0, count - 1)) / count);
	const endLimit = Math.round(start + span);
	const segments: Array<{ start: number; size: number }> = [];
	for (let i = 0; i < count; i += 1) {
		const left = i === 0 ? Math.round(start) : Math.round(start + i * (cellSpan + gap));
		const right = i === count - 1 ? endLimit : Math.round(start + i * (cellSpan + gap) + cellSpan);
		segments.push({ start: left, size: Math.max(1, right - left) });
	}
	return segments;
}

/** Divide `[start, start + span]` according to proportional weights, separated by `gap`. */
function partitionWeightedAxis(
	start: number,
	span: number,
	weights: readonly number[],
	rawGap: number
): Array<{ start: number; size: number }> {
	const count = weights.length;
	if (count === 0) return [];
	const gapLimit = count > 1 ? Math.max(0, (span - count) / (count - 1)) : rawGap;
	const gap = Math.min(rawGap, gapLimit);
	const usable = Math.max(count, span - gap * Math.max(0, count - 1));
	const totalWeight = weights.reduce((sum, weight) => sum + Math.max(1e-6, weight), 0);
	const endLimit = Math.round(start + span);
	const segments: Array<{ start: number; size: number }> = [];
	let cursor = start;
	for (let i = 0; i < count; i += 1) {
		const share = (Math.max(1e-6, weights[i]!) / totalWeight) * usable;
		const left = i === 0 ? Math.round(start) : Math.round(cursor);
		const right = i === count - 1 ? endLimit : Math.round(cursor + share);
		segments.push({ start: left, size: Math.max(1, right - left) });
		cursor += share + gap;
	}
	return segments;
}

function gridCells(
	items: readonly BentoLayoutItem[],
	config: BentoLayoutConfig,
	frame: LayoutFrame
): Map<string, LayoutCellRect> {
	let cols: number;
	let rows: number;
	if (
		config.preset === 'row' ||
		config.preset === 'side-by-side' ||
		config.preset === 'three-row' ||
		config.preset === 'two-vertical' ||
		config.preset === 'three-vertical'
	) {
		cols = items.length;
		rows = 1;
	} else if (config.preset === 'column' || config.preset === 'stacked') {
		cols = 1;
		rows = items.length;
	} else if (config.preset === 'grid-4') {
		cols = Math.min(2, items.length);
		rows = Math.max(1, Math.ceil(items.length / cols));
	} else if (config.preset === 'grid') {
		cols = clampedInteger(config.cols, 2, items.length);
		rows = Math.max(clampedInteger(config.rows, 2, items.length), Math.ceil(items.length / cols));
	} else {
		({ cols, rows } = computeGridDimensions(items.length));
	}

	const horizontal = partitionAxis(frame.padding, frame.availableWidth, cols, frame.gap);
	const vertical = partitionAxis(frame.padding, frame.availableHeight, rows, frame.gap);
	const cells = new Map<string, LayoutCellRect>();
	for (const [index, item] of items.entries()) {
		const col = horizontal[index % cols]!;
		const row = vertical[Math.floor(index / cols)]!;
		cells.set(item.id, { x: col.start, y: row.start, width: col.size, height: row.size });
	}
	return cells;
}

function pipCells(
	items: readonly BentoLayoutItem[],
	preset: BentoLayoutPreset,
	frame: LayoutFrame
): Map<string, LayoutCellRect> {
	const cells = new Map<string, LayoutCellRect>();
	const main = items[0];
	if (!main) return cells;
	cells.set(main.id, {
		x: frame.padding,
		y: frame.padding,
		width: frame.availableWidth,
		height: frame.availableHeight
	});
	const pipItems = items.slice(1);
	if (pipItems.length === 0) return cells;

	const corner: 'tl' | 'tr' | 'bl' | 'br' =
		preset === 'pip-tl' ? 'tl' : preset === 'pip-tr' ? 'tr' : preset === 'pip-bl' ? 'bl' : 'br';
	const inset =
		frame.gap > 0
			? frame.gap
			: Math.max(8, Math.round(Math.min(frame.availableWidth, frame.availableHeight) * 0.03));
	const baseWidth = Math.round(
		frame.availableWidth * (frame.availableWidth >= frame.availableHeight ? 0.28 : 0.38)
	);
	const nominal = pipItems.map((item) => {
		const rawAspect = finitePositive(item.sourceWidth, 16) / finitePositive(item.sourceHeight, 9);
		const clampedAspect = Math.min(2, Math.max(0.5, rawAspect));
		return { width: baseWidth, height: Math.max(1, Math.round(baseWidth / clampedAspect)) };
	});
	const maxStackHeight = Math.max(1, frame.availableHeight - inset * 2);
	const totalNominalHeight =
		nominal.reduce((sum, entry) => sum + entry.height, 0) +
		inset * Math.max(0, pipItems.length - 1);
	const scale = Math.min(1, maxStackHeight / Math.max(1, totalNominalHeight));
	const scaledInset = Math.round(inset * scale);
	const isLeft = corner === 'tl' || corner === 'bl';
	const isTop = corner === 'tl' || corner === 'tr';

	if (isTop) {
		let y = frame.padding + inset;
		for (let i = 0; i < pipItems.length; i += 1) {
			const item = pipItems[i]!;
			const width = Math.max(1, Math.round(nominal[i]!.width * scale));
			const height = Math.max(1, Math.round(nominal[i]!.height * scale));
			const x = isLeft
				? frame.padding + inset
				: frame.padding + frame.availableWidth - inset - width;
			cells.set(item.id, { x, y, width, height });
			y += height + scaledInset;
		}
	} else {
		let bottom = frame.padding + frame.availableHeight - inset;
		for (let i = pipItems.length - 1; i >= 0; i -= 1) {
			const item = pipItems[i]!;
			const width = Math.max(1, Math.round(nominal[i]!.width * scale));
			const height = Math.max(1, Math.round(nominal[i]!.height * scale));
			const x = isLeft
				? frame.padding + inset
				: frame.padding + frame.availableWidth - inset - width;
			cells.set(item.id, { x, y: bottom - height, width, height });
			bottom -= height + scaledInset;
		}
	}
	return cells;
}

function oneBigTwoSmallCells(
	items: readonly BentoLayoutItem[],
	frame: LayoutFrame
): Map<string, LayoutCellRect> {
	const cells = new Map<string, LayoutCellRect>();
	const main = items[0];
	if (!main) return cells;
	const secondary = items.slice(1);
	if (secondary.length === 0) {
		cells.set(main.id, {
			x: frame.padding,
			y: frame.padding,
			width: frame.availableWidth,
			height: frame.availableHeight
		});
		return cells;
	}

	if (frame.availableWidth >= frame.availableHeight) {
		const [leftCol, rightCol] = partitionWeightedAxis(
			frame.padding,
			frame.availableWidth,
			[2, 1],
			frame.gap
		);
		cells.set(main.id, {
			x: leftCol!.start,
			y: frame.padding,
			width: leftCol!.size,
			height: frame.availableHeight
		});
		const rows = partitionAxis(frame.padding, frame.availableHeight, secondary.length, frame.gap);
		secondary.forEach((item, index) => {
			const row = rows[index]!;
			cells.set(item.id, {
				x: rightCol!.start,
				y: row.start,
				width: rightCol!.size,
				height: row.size
			});
		});
		return cells;
	}

	// On a vertical canvas, put the big clip on top and the smaller clips across the bottom.
	const [topRow, bottomRow] = partitionWeightedAxis(
		frame.padding,
		frame.availableHeight,
		[2, 1],
		frame.gap
	);
	cells.set(main.id, {
		x: frame.padding,
		y: topRow!.start,
		width: frame.availableWidth,
		height: topRow!.size
	});
	const cols = partitionAxis(frame.padding, frame.availableWidth, secondary.length, frame.gap);
	secondary.forEach((item, index) => {
		const col = cols[index]!;
		cells.set(item.id, {
			x: col.start,
			y: bottomRow!.start,
			width: col.size,
			height: bottomRow!.size
		});
	});
	return cells;
}

function verticalBesideWideCells(
	items: readonly BentoLayoutItem[],
	frame: LayoutFrame
): Map<string, LayoutCellRect> {
	const cells = new Map<string, LayoutCellRect>();
	if (items.length === 1) {
		const only = items[0]!;
		const fitted = fitContain(
			only.sourceWidth,
			only.sourceHeight,
			frame.availableWidth,
			frame.availableHeight
		);
		cells.set(only.id, {
			x: frame.padding + (frame.availableWidth - fitted.width) / 2,
			y: frame.padding + (frame.availableHeight - fitted.height) / 2,
			width: fitted.width,
			height: fitted.height
		});
		return cells;
	}

	const aspects = items.map(
		(item) => finitePositive(item.sourceWidth, 16) / finitePositive(item.sourceHeight, 9)
	);

	// Wide or square canvas: portrait clip(s) at their natural full-height width, wide fills the rest.
	if (frame.availableWidth >= frame.availableHeight) {
		const totalGap = frame.gap * Math.max(0, items.length - 1);
		const usableWidth = Math.max(items.length, frame.availableWidth - totalGap);
		const isPortrait = aspects.map((aspect) => aspect < PORTRAIT_ASPECT_THRESHOLD);
		const portraitCount = isPortrait.filter(Boolean).length;
		const wideCount = items.length - portraitCount;

		if (portraitCount === items.length) {
			// Two or three vertical clips side by side on a wide canvas, all full height.
			return gridCells(
				items,
				{ preset: 'side-by-side', gap: frame.gap, padding: frame.padding },
				frame
			);
		}

		let weights: number[];
		if (portraitCount > 0 && wideCount > 0) {
			const rawPortraitWidths = aspects.map((aspect, index) =>
				isPortrait[index] ? Math.max(usableWidth * 0.15, frame.availableHeight * aspect) : 0
			);
			const sumPortrait = rawPortraitWidths.reduce((sum, width) => sum + width, 0);
			const maxPortraitBudget = usableWidth * 0.65;
			const portraitScale = sumPortrait > maxPortraitBudget ? maxPortraitBudget / sumPortrait : 1;
			const actualPortraitTotal = sumPortrait * portraitScale;
			const wideShare = Math.max(1, (usableWidth - actualPortraitTotal) / wideCount);
			weights = items.map((_, index) =>
				isPortrait[index] ? rawPortraitWidths[index]! * portraitScale : wideShare
			);
		} else {
			// No portrait clip detected: give the first clip a 9:16 phone column and fill the rest.
			const phoneWidth = Math.min(usableWidth * 0.4, frame.availableHeight * (9 / 16));
			const restShare = Math.max(1, (usableWidth - phoneWidth) / (items.length - 1));
			weights = items.map((_, index) => (index === 0 ? phoneWidth : restShare));
		}

		const cols = partitionWeightedAxis(frame.padding, frame.availableWidth, weights, frame.gap);
		items.forEach((item, index) => {
			const col = cols[index]!;
			cells.set(item.id, {
				x: col.start,
				y: frame.padding,
				width: col.size,
				height: frame.availableHeight
			});
		});
		return cells;
	}

	// Vertical canvas: landscape clip(s) at their natural full-width height, vertical fills the rest.
	const totalGap = frame.gap * Math.max(0, items.length - 1);
	const usableHeight = Math.max(items.length, frame.availableHeight - totalGap);
	const isWide = aspects.map((aspect) => aspect > 1 / PORTRAIT_ASPECT_THRESHOLD);
	const wideCount = isWide.filter(Boolean).length;
	const tallCount = items.length - wideCount;
	let weights: number[];
	if (wideCount > 0 && tallCount > 0) {
		const rawWideHeights = aspects.map((aspect, index) =>
			isWide[index] ? Math.max(usableHeight * 0.18, frame.availableWidth / aspect) : 0
		);
		const sumWide = rawWideHeights.reduce((sum, height) => sum + height, 0);
		const maxWideBudget = usableHeight * 0.65;
		const wideScale = sumWide > maxWideBudget ? maxWideBudget / sumWide : 1;
		const tallShare = Math.max(1, (usableHeight - sumWide * wideScale) / tallCount);
		weights = items.map((_, index) =>
			isWide[index] ? rawWideHeights[index]! * wideScale : tallShare
		);
	} else {
		const wideHeight = Math.min(usableHeight * 0.4, frame.availableWidth * (9 / 16));
		const restShare = Math.max(1, (usableHeight - wideHeight) / (items.length - 1));
		weights = items.map((_, index) => (index === 0 ? wideHeight : restShare));
	}

	const rows = partitionWeightedAxis(frame.padding, frame.availableHeight, weights, frame.gap);
	items.forEach((item, index) => {
		const row = rows[index]!;
		cells.set(item.id, {
			x: frame.padding,
			y: row.start,
			width: frame.availableWidth,
			height: row.size
		});
	});
	return cells;
}

function sideFillSingleCell(
	items: readonly BentoLayoutItem[],
	frame: LayoutFrame
): Map<string, LayoutCellRect> {
	const cells = new Map<string, LayoutCellRect>();
	const main = items[0];
	if (!main) return cells;
	const fitted = fitContain(
		main.sourceWidth,
		main.sourceHeight,
		frame.availableWidth,
		frame.availableHeight
	);
	cells.set(main.id, {
		x: frame.padding + (frame.availableWidth - fitted.width) / 2,
		y: frame.padding + (frame.availableHeight - fitted.height) / 2,
		width: fitted.width,
		height: fitted.height
	});
	return cells;
}

/**
 * Compute cell boxes, transforms, and fill/fit crops for a set of items.
 * Cells default to `fill` (cropped cleanly with `refit: true`).
 */
export function computeLayoutCells(
	items: readonly BentoLayoutItem[],
	canvasWidth: number,
	canvasHeight: number,
	config: BentoLayoutConfig
): Map<string, LayoutCellResult> {
	const frame = createLayoutFrame(items, canvasWidth, canvasHeight, config);
	if (!frame) return new Map();

	let cellRects: Map<string, LayoutCellRect>;
	if (isPipPreset(config.preset)) {
		cellRects = pipCells(items, config.preset, frame);
	} else if (config.preset === 'one-big-two-small' || config.preset === 'focus-sidebar') {
		cellRects = oneBigTwoSmallCells(items, frame);
	} else if (config.preset === 'vertical-beside-wide' || config.preset === 'side-fill-clip') {
		cellRects = verticalBesideWideCells(items, frame);
	} else if (config.preset === 'side-fill-blur' || config.preset === 'side-fill-color') {
		cellRects = sideFillSingleCell(items, frame);
	} else {
		cellRects = gridCells(items, config, frame);
	}

	const defaultFit: LayoutFitMode = config.fit ?? 'fill';
	const results = new Map<string, LayoutCellResult>();
	items.forEach((item, index) => {
		const rect = cellRects.get(item.id);
		if (!rect) return;
		const cellOption = config.cells?.[index];
		const fit =
			config.preset === 'side-fill-blur' || config.preset === 'side-fill-color'
				? 'fit'
				: (cellOption?.fit ?? defaultFit);
		const focus = cellOption?.focus ?? { x: 0.5, y: 0.5 };
		results.set(
			item.id,
			computeCellPlacement(item.sourceWidth, item.sourceHeight, rect, frame.width, frame.height, {
				fit,
				focus,
				cornerRadius: config.cornerRadius
			})
		);
	});
	return results;
}

/** Legacy transform-only projection retained for callers that only need box transforms. */
export function computeBentoLayout(
	items: readonly BentoLayoutItem[],
	canvasWidth: number,
	canvasHeight: number,
	config: BentoLayoutConfig
): Map<string, ItemTransform> {
	const cells = computeLayoutCells(items, canvasWidth, canvasHeight, config);
	const result = new Map<string, ItemTransform>();
	for (const [id, entry] of cells) result.set(id, entry.transform);
	return result;
}

export function buildBentoTransitionChains(
	itemIds: readonly string[],
	transitions: readonly TimelineTransition[]
): string[][] {
	const selected = new Set(itemIds);
	const incoming = new Map<string, string>();
	const outgoing = new Map<string, string>();
	for (const transition of transitions) {
		if (!selected.has(transition.fromItemId) || !selected.has(transition.toItemId)) continue;
		if (!outgoing.has(transition.fromItemId))
			outgoing.set(transition.fromItemId, transition.toItemId);
		if (!incoming.has(transition.toItemId))
			incoming.set(transition.toItemId, transition.fromItemId);
	}
	const visited = new Set<string>();
	const chains: string[][] = [];
	for (const id of itemIds) {
		if (visited.has(id)) continue;
		let start = id;
		const reverseSeen = new Set([id]);
		while (incoming.has(start)) {
			const previous = incoming.get(start);
			if (!previous || reverseSeen.has(previous) || visited.has(previous)) break;
			reverseSeen.add(previous);
			start = previous;
		}
		const chain: string[] = [];
		let current: string | undefined = start;
		while (current && selected.has(current) && !visited.has(current)) {
			visited.add(current);
			chain.push(current);
			current = outgoing.get(current);
		}
		if (chain.length > 0) chains.push(chain);
	}
	return chains;
}

/**
 * Uncropped intrinsic source size of an item, used so re-applying a layout to a
 * previously fill-cropped clip computes the new cell crop from the full source.
 */
export function bentoSourceSize(
	item: TimelineItem,
	canvasWidth: number,
	canvasHeight: number,
	mediaFallback?: { width?: number; height?: number }
): BentoSourceSize {
	const sourceWidth = finitePositive(
		item.sourceWidth,
		finitePositive(mediaFallback?.width, finitePositive(item.transform?.width, canvasWidth))
	);
	const sourceHeight = finitePositive(
		item.sourceHeight,
		finitePositive(mediaFallback?.height, finitePositive(item.transform?.height, canvasHeight))
	);
	if (item.crop?.refit === true) {
		return { sourceWidth, sourceHeight };
	}
	const cropWidth = Math.max(0.001, 1 - (item.crop?.left ?? 0) - (item.crop?.right ?? 0));
	const cropHeight = Math.max(0.001, 1 - (item.crop?.top ?? 0) - (item.crop?.bottom ?? 0));
	return { sourceWidth: sourceWidth * cropWidth, sourceHeight: sourceHeight * cropHeight };
}
