/*
 * Proportional editor layout. Side panels are stored as fractions of the
 * window width and the timeline as a fraction of the work area height, per
 * width bucket, so a layout tuned on a laptop does not cramp a desktop and a
 * desktop layout does not swallow a laptop. Pixel bounds keep every panel
 * usable, and the program preview always keeps at least 40% of the window.
 */

import { z } from 'zod';

export type LayoutBucket = 'compact' | 'standard' | 'wide';
export type PanelSizeKey = 'assets' | 'inspector' | 'timeline';
export type LayoutPreset = 'balanced' | 'preview' | 'timeline';

// Type aliases, not interfaces, so stored fractions stay assignable to the
// settings store's JSON value type.
export type PanelFractions = {
	assets: number;
	inspector: number;
	timeline: number;
};

export type StoredPanelFractions = {
	compact?: Partial<PanelFractions>;
	standard?: Partial<PanelFractions>;
	wide?: Partial<PanelFractions>;
};

export const LAYOUT_PRESETS = [
	'balanced',
	'preview',
	'timeline'
] as const satisfies readonly LayoutPreset[];
export const PANEL_SIZE_KEYS = [
	'assets',
	'inspector',
	'timeline'
] as const satisfies readonly PanelSizeKey[];

interface PixelBounds {
	min: number;
	max: number;
}

interface PanelPixelBounds {
	assets: PixelBounds;
	inspector: PixelBounds;
}

/** Below 1366, 1366 to 1919, and 1920 or wider. */
export function layoutBucket(viewportWidth: number): LayoutBucket {
	if (viewportWidth < 1366) return 'compact';
	if (viewportWidth < 1920) return 'standard';
	return 'wide';
}

const PRESET_FRACTIONS = {
	balanced: {
		compact: { assets: 0.2, inspector: 0.27, timeline: 0.42 },
		standard: { assets: 0.2, inspector: 0.25, timeline: 0.4 },
		wide: { assets: 0.17, inspector: 0.2, timeline: 0.4 }
	},
	preview: {
		compact: { assets: 0.19, inspector: 0.24, timeline: 0.36 },
		standard: { assets: 0.18, inspector: 0.23, timeline: 0.33 },
		wide: { assets: 0.15, inspector: 0.18, timeline: 0.32 }
	},
	timeline: {
		compact: { assets: 0.2, inspector: 0.27, timeline: 0.55 },
		standard: { assets: 0.2, inspector: 0.25, timeline: 0.55 },
		wide: { assets: 0.17, inspector: 0.2, timeline: 0.55 }
	}
} satisfies Record<LayoutPreset, Record<LayoutBucket, PanelFractions>>;

/** Inspector defaults sit at 340 to 400px so field labels fit; drag the edge for more. */
const PIXEL_BOUNDS = {
	compact: {
		assets: { min: 260, max: 360 },
		inspector: { min: 280, max: 380 }
	},
	standard: {
		assets: { min: 260, max: 420 },
		inspector: { min: 300, max: 440 }
	},
	wide: { assets: { min: 280, max: 520 }, inspector: { min: 300, max: 520 } }
} satisfies Record<LayoutBucket, PanelPixelBounds>;

/** The program preview keeps this share of the window width at every size. */
export const MINIMUM_PREVIEW_FRACTION = 0.4;
const MINIMUM_PREVIEW_PIXELS = 360;
const MINIMUM_TIMELINE_PIXELS = 220;
const MAXIMUM_TIMELINE_FRACTION = 0.65;
const MINIMUM_PROGRAM_HEIGHT = 240;
const FRACTION_LIMITS = {
	assets: { min: 0.05, max: 0.5 },
	inspector: { min: 0.05, max: 0.5 },
	timeline: { min: 0.1, max: 0.9 }
} satisfies Record<PanelSizeKey, PixelBounds>;

export function presetFractions(preset: LayoutPreset, bucket: LayoutBucket): PanelFractions {
	return { ...PRESET_FRACTIONS[preset][bucket] };
}

export function defaultPanelFractions(bucket: LayoutBucket): PanelFractions {
	return presetFractions('balanced', bucket);
}

function fractionSchema(key: PanelSizeKey) {
	const limits = FRACTION_LIMITS[key];
	return z
		.number()
		.finite()
		.transform((value) => Math.min(limits.max, Math.max(limits.min, value)))
		.optional()
		.catch(undefined);
}

const bucketFractionsSchema = z
	.object({
		assets: fractionSchema('assets'),
		inspector: fractionSchema('inspector'),
		timeline: fractionSchema('timeline')
	})
	.transform((fractions): Partial<PanelFractions> => {
		const kept: Partial<PanelFractions> = {};
		for (const key of PANEL_SIZE_KEYS) {
			const value = fractions[key];
			if (value !== undefined) kept[key] = value;
		}
		return kept;
	})
	.optional()
	.catch(undefined);

/**
 * Parses stored fractions: finite values are clamped to their range, and
 * anything malformed falls back to the defaults for that bucket.
 */
export const storedPanelFractionsSchema = z
	.object({
		compact: bucketFractionsSchema,
		standard: bucketFractionsSchema,
		wide: bucketFractionsSchema
	})
	.transform((buckets): StoredPanelFractions => {
		const kept: StoredPanelFractions = {};
		for (const bucket of ['compact', 'standard', 'wide'] as const) {
			const fractions = buckets[bucket];
			if (fractions && Object.keys(fractions).length > 0) kept[bucket] = fractions;
		}
		return kept;
	})
	.catch({});

export function resolvePanelFractions(
	stored: StoredPanelFractions,
	bucket: LayoutBucket
): PanelFractions {
	return { ...defaultPanelFractions(bucket), ...stored[bucket] };
}

export interface PanelLayoutInput {
	viewportWidth: number;
	/** Height below the header, shared by the program and the timeline. */
	workAreaHeight: number;
	fractions: PanelFractions;
	/** The rail beside the media panel, always shown; a collapsed inspector takes this width too. */
	railWidth: number;
	assetsCollapsed: boolean;
	inspectorCollapsed: boolean;
	/** Extra width the center column needs, such as an open source monitor. */
	centerReserve?: number;
}

export interface PanelLayout {
	bucket: LayoutBucket;
	/** Media panel width without the rail; 0 when collapsed. */
	assets: number;
	inspector: number;
	timeline: number;
	assetsBounds: PixelBounds;
	inspectorBounds: PixelBounds;
	timelineBounds: PixelBounds;
}

function clamp(value: number, bounds: PixelBounds): number {
	return Math.round(Math.min(bounds.max, Math.max(bounds.min, value)));
}

/**
 * Resolves pixel sizes for the current window. Side panels shrink toward
 * their minimums, assets first, until the preview has its minimum share; the
 * maximum each panel may be dragged to leaves the preview that same share.
 */
export function resolvePanelLayout(input: PanelLayoutInput): PanelLayout {
	const bucket = layoutBucket(input.viewportWidth);
	const pixelBounds = PIXEL_BOUNDS[bucket];
	const centerMinimum =
		Math.max(MINIMUM_PREVIEW_PIXELS, input.viewportWidth * MINIMUM_PREVIEW_FRACTION) +
		(input.centerReserve ?? 0);
	const sideBudget = Math.max(0, input.viewportWidth - centerMinimum - input.railWidth);

	let assets = input.assetsCollapsed
		? 0
		: clamp(input.fractions.assets * input.viewportWidth, pixelBounds.assets);
	let inspector = input.inspectorCollapsed
		? input.railWidth
		: clamp(input.fractions.inspector * input.viewportWidth, pixelBounds.inspector);
	let overflow = assets + inspector - sideBudget;
	if (overflow > 0 && !input.assetsCollapsed) {
		const reduction = Math.min(assets - pixelBounds.assets.min, overflow);
		assets -= reduction;
		overflow -= reduction;
	}
	if (overflow > 0 && !input.inspectorCollapsed) {
		inspector -= Math.min(inspector - pixelBounds.inspector.min, overflow);
	}

	const assetsBounds = {
		min: pixelBounds.assets.min,
		max: Math.max(pixelBounds.assets.min, Math.min(pixelBounds.assets.max, sideBudget - inspector))
	};
	const inspectorBounds = {
		min: pixelBounds.inspector.min,
		max: Math.max(
			pixelBounds.inspector.min,
			Math.min(pixelBounds.inspector.max, sideBudget - assets)
		)
	};

	const timelineMaximum = Math.max(
		MINIMUM_TIMELINE_PIXELS,
		Math.min(
			input.workAreaHeight * MAXIMUM_TIMELINE_FRACTION,
			input.workAreaHeight - MINIMUM_PROGRAM_HEIGHT
		)
	);
	const timelineBounds = {
		min: MINIMUM_TIMELINE_PIXELS,
		max: Math.round(timelineMaximum)
	};
	const timeline = clamp(input.fractions.timeline * input.workAreaHeight, timelineBounds);

	return {
		bucket,
		assets: Math.round(assets),
		inspector: Math.round(inspector),
		timeline,
		assetsBounds,
		inspectorBounds,
		timelineBounds
	};
}

/** Converts a dragged pixel size back to the fraction stored for the bucket. */
export function fractionFromPixels(key: PanelSizeKey, pixels: number, total: number): number {
	if (total <= 0) return defaultPanelFractions('standard')[key];
	const limits = FRACTION_LIMITS[key];
	return Math.min(limits.max, Math.max(limits.min, pixels / total));
}
