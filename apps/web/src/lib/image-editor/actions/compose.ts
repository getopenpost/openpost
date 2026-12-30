/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Action results are open JSON records for the MCP reply; arguments are parsed by each action's schema. */
/* design.compose: whole pages from plain words, laid out, fitted and coloured in one step. */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { imageEditorBrandPaletteVariations } from '../brand-apply';
import { blankImageEditorPage } from '../document';
import { IMAGE_EDITOR_LIMITS, type ImageEditorDocument, type ImageEditorPage } from '../types';
import {
	backgroundArg,
	backgroundTone,
	buildGradient,
	buildGradientValue,
	buildImage,
	buildFigure,
	buildText,
	gradientLayerSchema,
	imageLayerSchema,
	readableInk,
	resolveColor,
	figureLayerSchema,
	textLayerSchema,
	type BuildTarget,
	type BuiltLayer
} from './build';
import {
	contentArea,
	readableFontSize,
	resolveLength,
	transformBounds,
	visibleBox,
	type Box,
	type Size
} from './layout';
import { findLayer, findPage, openDocument, pageSize } from './targets';
import {
	formatArg,
	imageAction,
	invalidAction,
	lengthArg,
	type ImageActionContext,
	type ImageActionResult,
	type TextMeasurer
} from './types';

export const newLayerSchema = z.union([
	textLayerSchema,
	imageLayerSchema,
	gradientLayerSchema,
	figureLayerSchema
]);
type NewLayer = z.output<typeof newLayerSchema>;

const sizeArgs = {
	format: formatArg.optional(),
	width: z.number().int().min(64).max(4096).optional().describe('Pixels, instead of format.'),
	height: z.number().int().min(64).max(4096).optional()
} as const;

export const pageLayoutArgs = {
	background: backgroundArg
		.optional()
		.describe(
			'A colour, {"gradient":{...}} or {"image":"photo.jpg","focus":"top","overlay":{...}}.'
		),
	margin: lengthArg.optional().describe('Page margins. Default 8% of the shorter side.'),
	stack: z
		.enum(['top', 'middle', 'bottom'])
		.optional()
		.describe('Where layers without a position go; they are stacked in order. Default middle.'),
	align: z
		.enum(['left', 'center', 'right'])
		.optional()
		.describe('Side of the stacked layers and their text. Default left.'),
	gap: lengthArg
		.optional()
		.describe('Space between stacked layers. Default 3% of the shorter side.')
} as const;

const composePage = z.strictObject({
	name: z.string().min(1).max(120).optional(),
	...pageLayoutArgs,
	layers: z
		.array(newLayerSchema)
		.max(60)
		.default([])
		.describe(
			'Back to front. Text {"text","role"}, picture {"media"}, shape {"kind","fill"} or {"gradient"}. A layer without at, x, y, grid, below, above or fill_page joins the stack.'
		)
});
const composeSchema = z.strictObject({
	...sizeArgs,
	mode: z
		.enum(['replace', 'add'])
		.optional()
		.describe(
			'replace removes the pages that are there; default add, or replace while the design is blank.'
		),
	title: z.string().trim().min(1).max(160).optional().describe('New name of the design.'),
	palette: z
		.enum(['light', 'dark', 'bold'])
		.optional()
		.describe('Page colours from the brand kit, for pages without a background.'),
	...pageLayoutArgs,
	pages: z.array(composePage).min(1).max(IMAGE_EDITOR_LIMITS.maxPages)
});

export function resolveSize(
	context: ImageActionContext,
	args: { format?: string; width?: number; height?: number }
): (Size & { key: string }) | null {
	if (args.format !== undefined) {
		if (args.width !== undefined || args.height !== undefined)
			invalidAction('Use format, or width and height, not both');
		const wanted = args.format.toLowerCase();
		const preset = context.resources.formats.find(
			(entry) => entry.key === wanted || entry.name.toLowerCase() === wanted
		);
		if (!preset)
			return invalidAction(
				`Format "${args.format}" does not exist; formats: ${context.resources.formats
					.map((entry) => entry.key)
					.join(', ')}`
			);
		return { width: preset.width_px, height: preset.height_px, key: preset.key };
	}
	if (args.width === undefined && args.height === undefined) return null;
	if (args.width === undefined || args.height === undefined)
		return invalidAction('width and height go together');
	if (args.width * args.height > IMAGE_EDITOR_LIMITS.maxPixels)
		return invalidAction('The page is larger than 25 megapixels');
	return { width: args.width, height: args.height, key: 'custom' };
}

export function isBlankDesign(document: ImageEditorDocument): boolean {
	return document.pages.length === 1 && document.pages[0]!.layers.length === 0;
}

/** Sets the background and returns the ink that reads on it. A picture becomes a layer, so it can be cropped and replaced. */
export function applyBackground(
	context: ImageActionContext,
	target: { page: ImageEditorPage; size: Size },
	value: z.output<typeof backgroundArg>
): string {
	const { page, size } = target;
	if (!(value instanceof Object) || 'color' in value) {
		const color = resolveColor(context, value instanceof Object ? value.color : value);
		page.background = { type: 'solid', color, opacity: 1 };
		page.background_color = color;
		return readableInk(context, color);
	}
	if ('gradient' in value) {
		page.background = {
			type: 'gradient',
			opacity: 1,
			gradient: buildGradientValue(context, size, value.gradient)
		};
		return readableInk(context, backgroundTone(page));
	}
	const build: BuildTarget = { page, size, ink: '#ffffff', boxOf: () => ({ x: 0, y: 0, ...size }) };
	const background = buildImage(context, build, {
		media: value.image,
		focus: value.focus,
		fill_page: true,
		name: m.common_background()
	});
	const layers = [background.layer];
	const overlay = value.overlay ?? { color: '#000000', opacity: 0.45, side: 'all' as const };
	let ink = '#ffffff';
	if (overlay) {
		const color = resolveColor(context, overlay.color).slice(0, 7);
		ink = readableInk(context, color);
		const alpha = Math.round(overlay.opacity * 255)
			.toString(16)
			.padStart(2, '0');
		const name = m.image_editor_blend_overlay();
		if (overlay.side === 'all')
			layers.push(
				buildFigure(context, build, {
					kind: 'rectangle',
					fill: color,
					opacity: overlay.opacity,
					fill_page: true,
					name
				}).layer
			);
		else
			layers.push(
				buildGradient(context, build, {
					gradient: {
						type: 'linear',
						colors: [`${color}${alpha}`, `${color}00`],
						angle: { left: 0, top: 90, right: 180, bottom: 270 }[overlay.side]
					},
					fill_page: true,
					name
				}).layer
			);
	}
	page.layers.unshift(...layers);
	return ink;
}

function isPlaced(layer: NewLayer): boolean {
	return Boolean(
		layer.at !== undefined ||
		layer.x !== undefined ||
		layer.y !== undefined ||
		layer.grid ||
		layer.below !== undefined ||
		layer.above !== undefined ||
		layer.right_of !== undefined ||
		layer.left_of !== undefined ||
		layer.fill_page
	);
}

function buildLayer(context: ImageActionContext, target: BuildTarget, args: NewLayer): BuiltLayer {
	if ('text' in args) return buildText(context, target, args);
	if ('media' in args) return buildImage(context, target, args);
	if ('gradient' in args) return buildGradient(context, target, args);
	return buildFigure(context, target, args);
}

export function pageBoxes(
	page: ImageEditorPage,
	measure: TextMeasurer
): (reference: string) => Box {
	return (reference) => {
		const layer = page.layers.find(
			(candidate) =>
				candidate.id === reference || candidate.name.toLowerCase() === reference.toLowerCase()
		);
		if (!layer)
			return invalidAction(
				`Layer "${reference}" is not on this page yet; layers so far: ${page.layers.map((entry) => entry.name).join(', ') || 'none'}`
			);
		return visibleBox(layer, measure);
	};
}

interface StackLayout {
	margin?: string | number;
	stack: 'top' | 'middle' | 'bottom';
	align: 'left' | 'center' | 'right';
	gap?: string | number;
}

/**
 * Lays the unplaced layers under each other. Pictures give up room first, down to
 * a third of their size; then the text shrinks together, so its proportions hold.
 */
function buildStack(
	context: ImageActionContext,
	target: BuildTarget,
	layers: NewLayer[],
	layout: StackLayout
): Map<NewLayer, BuiltLayer> {
	const { size } = target;
	const area = contentArea(size, layout.margin);
	const gap = resolveLength(layout.gap ?? '3%', Math.min(size.width, size.height));
	const at = layout.align === 'left' ? 'top-left' : layout.align === 'right' ? 'top-right' : 'top';
	const build = (pictureScale: number, textScale: number): BuiltLayer[] =>
		layers.map((layer) => {
			// SAFETY: every kind of layer accepts at and margin.
			const placed = { ...layer, at, margin: layout.margin } as NewLayer;
			if ('text' in placed) {
				const full = buildText(context, target, {
					...placed,
					fit: placed.fit === 'fill' ? 'fill' : 'none'
				});
				const minimum = placed.min_size ?? readableFontSize(size);
				const authored = full.layer.text!.font_size;
				const scaled = Math.max(Math.min(minimum, authored), Math.floor(authored * textScale));
				if (placed.fit === 'none') return full;
				return buildText(context, target, {
					...placed,
					fit: 'shrink',
					size: scaled,
					min_size: minimum
				});
			}
			if ('media' in placed && placed.height === undefined && pictureScale < 1) {
				const full = buildImage(context, target, placed).layer.transform;
				return buildImage(context, target, { ...placed, height: full.height * pictureScale });
			}
			return buildLayer(context, target, placed);
		});
	const heightOf = (built: BuiltLayer[]): number =>
		built.reduce((sum, { layer }) => sum + transformBounds(layer.transform).height, 0) +
		gap * Math.max(0, built.length - 1);

	let built = build(1, 1);
	const pictures = built.filter(({ layer }) => layer.image);
	if (heightOf(built) > area.height && pictures.length) {
		const pictureHeight = pictures.reduce((sum, { layer }) => sum + layer.transform.height, 0);
		const room = area.height - (heightOf(built) - pictureHeight);
		built = build(Math.max(1 / 3, Math.min(1, room / pictureHeight)), 1);
	}
	if (heightOf(built) > area.height) {
		const pictureScale = pictures.length ? 1 / 3 : 1;
		for (let scale = 0.95; scale >= 0.2; scale -= 0.05) {
			built = build(pictureScale, scale);
			if (heightOf(built) <= area.height) break;
		}
	}
	const total = heightOf(built);
	const fits = total <= area.height + 1;
	const share = layout.stack === 'top' ? 0 : layout.stack === 'bottom' ? 1 : 0.5;
	let y = area.y + Math.max(0, area.height - total) * share;
	const result = new Map<NewLayer, BuiltLayer>();
	for (const [index, entry] of built.entries()) {
		const bounds = transformBounds(entry.layer.transform);
		entry.layer.transform.y = Math.round(entry.layer.transform.y + y - bounds.y);
		y += bounds.height + gap;
		if (entry.layer.text) entry.fits = (entry.fits ?? true) && fits;
		result.set(layers[index]!, entry);
	}
	return result;
}

export function describeLayer(built: BuiltLayer, measure: TextMeasurer) {
	const { layer, fits } = built;
	const { x, y, width, height } = layer.transform;
	const letters = layer.text && visibleBox(layer, measure);
	return {
		id: layer.id,
		name: layer.name,
		box: [x, y, width, height],
		...(letters && {
			letters: [letters.x, letters.y, letters.width, letters.height].map(Math.round),
			size: layer.text!.font_size
		}),
		...(fits === false && { fits: false })
	};
}

/** Where layers ended up, so the next edit needs no look at the design. */
export function describeLayers(context: ImageActionContext, ids: string[]) {
	return ids.map((id) => describeLayer({ layer: findLayer(context, id).layer }, context.measure));
}

/** Fills a page with layers and returns what became of each. */
export function composeLayers(
	context: ImageActionContext,
	target: Omit<BuildTarget, 'boxOf'>,
	layers: NewLayer[],
	layout: StackLayout
): Record<string, unknown>[] {
	const build: BuildTarget = { ...target, boxOf: pageBoxes(target.page, context.measure) };
	const stacked = buildStack(
		context,
		build,
		layers.filter((layer) => !isPlaced(layer)),
		layout
	);
	return layers.map((args) => {
		// SAFETY: every kind of layer accepts margin.
		const placed = { margin: layout.margin, ...args } as NewLayer;
		const built = stacked.get(args) ?? buildLayer(context, build, placed);
		target.page.layers.push(built.layer);
		return describeLayer(built, context.measure);
	});
}

function brandBackground(
	context: ImageActionContext,
	palette: 'light' | 'dark' | 'bold' | undefined
): string | undefined {
	const kit = context.editor.brandKit;
	if (!kit) {
		if (palette) return palette === 'light' ? '#ffffff' : '#111827';
		return undefined;
	}
	const variations = imageEditorBrandPaletteVariations(kit, '#ffffff');
	if (!palette) return variations[0]?.palette.background;
	return (
		variations.find((entry) => entry.id === palette)?.palette.background ??
		(palette === 'light' ? '#ffffff' : '#111827')
	);
}

function runCompose(
	context: ImageActionContext,
	args: z.output<typeof composeSchema>
): ImageActionResult {
	const document = openDocument(context);
	const replace = (args.mode ?? (isBlankDesign(document) ? 'replace' : 'add')) === 'replace';
	const chosen = resolveSize(context, args);
	const size: Size = chosen ?? pageSize(context, findPage(context));
	const before = replace ? 0 : document.pages.length;
	if (before + args.pages.length > IMAGE_EDITOR_LIMITS.maxPages)
		invalidAction(
			`A design holds ${IMAGE_EDITOR_LIMITS.maxPages} pages; it has ${before} and the call adds ${args.pages.length}`
		);
	const created = args.pages.map((entry, index) => {
		const page = blankImageEditorPage(entry.name ?? `Page ${before + index + 1}`);
		page.width_px = size.width;
		page.height_px = size.height;
		const background =
			entry.background ?? args.background ?? brandBackground(context, args.palette);
		const ink = background
			? applyBackground(context, { page, size }, background)
			: readableInk(context, '#ffffff');
		const layers = composeLayers(context, { page, size, ink }, entry.layers, {
			margin: entry.margin ?? args.margin,
			stack: entry.stack ?? args.stack ?? 'middle',
			align: entry.align ?? args.align ?? 'left',
			gap: entry.gap ?? args.gap
		});
		return { page, layers };
	});
	context.editor.mutate('Compose design', (draft) => {
		if (replace) draft.pages = [];
		draft.pages.push(...created.map((entry) => entry.page));
		if (args.title) draft.title = args.title;
		if (replace && chosen) {
			draft.width_px = chosen.width;
			draft.height_px = chosen.height;
			draft.preset_key = chosen.key;
		}
	});
	context.show(created[0]!.page.id);
	const crowded = created.flatMap((entry) =>
		entry.layers.flatMap((layer) => (layer.fits === false ? [layer.id] : []))
	);
	return {
		id: created[0]!.page.id,
		page_ids: created.map((entry) => entry.page.id),
		pages: created.map((entry) => ({
			id: entry.page.id,
			name: entry.page.name,
			layers: entry.layers
		})),
		...(crowded.length && {
			does_not_fit: crowded,
			next: 'Shorten these texts, give them more room or allow a smaller min_size.'
		})
	};
}

export const composeActions = [
	imageAction({
		id: 'design.compose',
		description:
			'Build one or many finished pages in one step: backgrounds, stacked or placed text, pictures and shapes. Text takes brand fonts and a readable colour, shrinks to fit, and reports fits:false when it cannot.',
		keywords: [
			'create design',
			'carousel',
			'post',
			'poster',
			'slide',
			'layout',
			'build page',
			'make graphic'
		],
		args: composeSchema,
		run: runCompose
	})
];
