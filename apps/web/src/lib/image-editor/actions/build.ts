/* Turns the plain words of an action into authored layers. Add commands and design.compose share it. */
import { z } from 'zod';
import { openPostDesignFonts } from '#lib/design-fonts.ts';
import { IMAGE_COLOR_GRADE_VERSION } from '#lib/editor-color-grade/model.ts';
import { m } from '#lib/paraglide/messages.js';
import { parseHexColor } from '@openpost/ui/color';
import { brandFontChoices, contrast, imageEditorBrandPalette } from '../brand-apply';
import { defaultImageAdjustments, imageEditorID, imageEditorPageBackground } from '../document';
import {
	DEFAULT_SHADOW_EFFECT,
	DEFAULT_STROKE_EFFECT,
	defaultLayerEffects,
	defaultTextCurve,
	imageEditorMaskRadiusLimit
} from '../effects';
import { orientImageEditorGradient } from '../gradient';
import { styleTextRange, textGraphemeOffset, textGraphemes } from '../text-runs';
import type {
	ImageEditorGradientValue,
	ImageEditorLayer,
	ImageEditorLayerEffects,
	ImageEditorPage,
	ImageEditorTextValue
} from '../types';
import {
	anchorShares,
	boxTransform,
	containSize,
	fitTextToBox,
	growTextToBox,
	focusCrop,
	isVideoThumbnail,
	readableFontSize,
	placeLayer,
	resolveLength,
	thumbnailHeadlineSize,
	type Box,
	type Size
} from './layout';
import {
	colorArg,
	focusArg,
	invalidAction,
	ImageActionError,
	mediaArg,
	placementArgs,
	type ImageActionContext,
	type ImageActionMedia
} from './types';

const NAMED_COLORS = new Map([
	['white', '#ffffff'],
	['black', '#000000'],
	['transparent', '#00000000']
]);

export function resolveColor(context: ImageActionContext, value: string): string {
	const text = value.trim();
	if (/^#[0-9a-f]{8}$/i.test(text)) return text.toLowerCase();
	const parsed = parseHexColor(text) ?? NAMED_COLORS.get(text.toLowerCase());
	if (parsed) return parsed;
	const brand = context.editor.brandKit?.colors ?? [];
	const named = brand.find((color) => color.name.toLowerCase() === text.toLowerCase());
	if (named) return named.value;
	return invalidAction(
		`"${value}" is not a colour. Use hex such as "#1d4ed8"${
			brand.length ? ` or a brand colour: ${brand.map((color) => color.name).join(', ')}` : ''
		}`
	);
}

/** Black or white ink, or the brand's own ink, whichever reads on the background. */
export function readableInk(context: ImageActionContext, background: string): string {
	const solid = background.slice(0, 7);
	const kit = context.editor.brandKit;
	const palette = kit ? imageEditorBrandPalette(kit, solid) : null;
	if (palette && contrast(palette.text, solid) >= 7) return palette.text;
	return contrast('#ffffff', solid) >= contrast('#111827', solid) ? '#ffffff' : '#111827';
}

type FontChoice = Pick<ImageEditorTextValue, 'font_family' | 'font_asset_id'>;

export function resolveFont(
	context: ImageActionContext,
	name: string,
	weight = 400,
	style = 'normal'
): FontChoice {
	const wanted = name.trim().toLowerCase();
	const brand = (context.editor.brandKit?.fonts ?? []).filter(
		(font) => font.family.toLowerCase() === wanted || font.media_id === name || font.id === name
	);
	if (brand.length) {
		const [closest] = [...brand].sort(
			(left, right) =>
				Number(left.style !== style) - Number(right.style !== style) ||
				Math.abs(left.weight - weight) - Math.abs(right.weight - weight)
		);
		return { font_family: closest!.family, font_asset_id: closest!.media_id };
	}
	const builtIn = openPostDesignFonts.find(
		(font) => font.family.toLowerCase() === wanted || font.label.toLowerCase() === wanted
	);
	if (builtIn) return { font_family: builtIn.family, font_asset_id: undefined };
	for (const page of context.editor.document?.pages ?? []) {
		const text = page.layers.find(
			(layer) =>
				layer.text?.font_family.toLowerCase() === wanted || layer.text?.font_asset_id === name
		)?.text;
		if (text) return { font_family: text.font_family, font_asset_id: text.font_asset_id };
	}
	const names = [
		...(context.editor.brandKit?.fonts ?? []).map((font) => font.family),
		...openPostDesignFonts.map((font) => font.label)
	];
	throw new ImageActionError(
		'missing_font',
		`Font "${name}" is not available. Fonts: ${[...new Set(names)].join(', ')}`
	);
}

export function resolveMedia(context: ImageActionContext, reference: string): ImageActionMedia {
	const media = context.resources.media.get(reference);
	if (media instanceof ImageActionError) throw media;
	if (!media)
		throw new ImageActionError(
			'missing_source',
			`Picture "${reference}" is not in this Workspace's media library`
		);
	return media;
}

export const TEXT_ROLES = ['title', 'subtitle', 'body', 'small'] as const;
type TextRole = (typeof TEXT_ROLES)[number];

/** Shares of the design's reading width: a 1080 pixel page gets a 92 pixel title. */
const ROLE_STYLE = {
	title: { share: 0.085, weight: 800, line: 1.05 },
	subtitle: { share: 0.052, weight: 600, line: 1.15 },
	body: { share: 0.037, weight: 400, line: 1.35 },
	small: { share: 0.026, weight: 500, line: 1.3 }
} satisfies Record<TextRole, { share: number; weight: number; line: number }>;

function roleFontSize(role: TextRole, page: Size): number {
	if (role === 'title' && isVideoThumbnail(page)) return thumbnailHeadlineSize(page);
	// A wide page is shown as wide as a tall one on a phone, so width decides, held back by height.
	const reading = Math.min(page.width, page.height * 1.25);
	return Math.max(Math.round(reading * ROLE_STYLE[role].share), readableFontSize(page));
}

const curveArg = z.strictObject({
	type: z.enum(['none', 'arc_up', 'arc_down', 'wave', 'circle', 'ellipse']),
	strength: z.number().min(0.05).max(1).optional(),
	offset: z.number().min(-1).max(1).optional(),
	reverse: z.boolean().optional()
});

export const emphasisArg = z
	.array(
		z.strictObject({
			text: z.string().min(1).describe('Words inside the text; every match changes.'),
			color: colorArg.optional(),
			weight: z.number().int().min(100).max(900).optional(),
			italic: z.boolean().optional(),
			underline: z.boolean().optional()
		})
	)
	.min(1)
	.max(50)
	.describe('Styles some words differently, for example [{"text":"free","color":"#f97316"}].');

export const textStyleArgs = {
	role: z
		.enum(TEXT_ROLES)
		.optional()
		.describe('Sets size, weight and font for the page and the brand kit.'),
	font: z
		.string()
		.min(1)
		.max(200)
		.optional()
		.describe('Font name, such as "Manrope" or a brand font.'),
	size: z.number().min(1).max(1000).optional().describe('Font size in pixels.'),
	weight: z.number().int().min(100).max(900).optional(),
	italic: z.boolean().optional(),
	underline: z.boolean().optional(),
	strike: z.boolean().optional(),
	color: colorArg.optional(),
	align: z.enum(['left', 'center', 'right']).optional(),
	line_height: z.number().min(0.5).max(4).optional(),
	letter_spacing: z.number().min(-20).max(100).optional(),
	wrap: z.enum(['word', 'character']).optional(),
	highlight: colorArg.nullable().optional().describe('Colour behind the letters; null removes it.'),
	outline: z
		.strictObject({ color: colorArg, width: z.number().min(0).max(100) })
		.nullable()
		.optional()
		.describe('Covers the edges of the letters and thins them. border goes around them.'),
	shadow: z
		.strictObject({
			color: colorArg,
			blur: z.number().min(0).max(100).default(12),
			x: z.number().min(-500).max(500).default(0),
			y: z.number().min(-500).max(500).default(4)
		})
		.nullable()
		.optional(),
	curve: curveArg.nullable().optional().describe('Bends the line of text; null makes it straight.')
} as const;
const textStyleSchema = z.strictObject(textStyleArgs);
type TextStyleArgs = z.output<typeof textStyleSchema>;

/** Applies the named style fields to a text value and leaves the others. */
export function styledText(
	context: ImageActionContext,
	text: ImageEditorTextValue,
	style: TextStyleArgs,
	page: Size
): ImageEditorTextValue {
	const next = { ...text };
	if (style.role) {
		const role = ROLE_STYLE[style.role];
		next.font_size = roleFontSize(style.role, page);
		next.font_weight = role.weight;
		next.line_height = role.line;
		const kit = context.editor.brandKit;
		const choices = kit ? brandFontChoices(kit) : {};
		const font =
			style.role === 'title' || style.role === 'subtitle' ? choices.heading : choices.body;
		if (font) Object.assign(next, font);
	}
	if (style.weight !== undefined) next.font_weight = style.weight;
	if (style.italic !== undefined) next.font_style = style.italic ? 'italic' : 'normal';
	if (style.font !== undefined)
		Object.assign(next, resolveFont(context, style.font, next.font_weight, next.font_style));
	if (style.size !== undefined) next.font_size = style.size;
	if (style.underline !== undefined) next.underline = style.underline;
	if (style.strike !== undefined) next.strike = style.strike;
	if (style.color !== undefined) {
		next.color = resolveColor(context, style.color);
		// One colour for the text means all of it, as in the inspector.
		if (next.runs)
			next.runs = next.runs.map((run) => (run.color ? { ...run, color: next.color } : run));
	}
	if (style.align !== undefined) next.align = style.align;
	if (style.line_height !== undefined) next.line_height = style.line_height;
	if (style.letter_spacing !== undefined) next.letter_spacing = style.letter_spacing;
	if (style.wrap !== undefined) next.wrap = style.wrap;
	if (style.highlight !== undefined)
		next.highlight_color =
			style.highlight === null ? undefined : resolveColor(context, style.highlight);
	if (style.outline !== undefined) {
		next.stroke_color = style.outline ? resolveColor(context, style.outline.color) : undefined;
		next.stroke_width = style.outline?.width ?? 0;
	}
	if (style.shadow !== undefined)
		next.shadow = style.shadow
			? {
					color: resolveColor(context, style.shadow.color),
					blur: style.shadow.blur,
					offset_x: style.shadow.x,
					offset_y: style.shadow.y
				}
			: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 };
	if (style.curve !== undefined)
		next.curve = style.curve
			? { ...defaultTextCurve(), ...next.curve, ...definedOnly(style.curve) }
			: defaultTextCurve();
	return next;
}

function definedOnly<T extends object>(value: T): T {
	// SAFETY: removing undefined fields keeps the remaining ones as they are.
	return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

export function emphasizedText(
	context: ImageActionContext,
	text: ImageEditorTextValue,
	emphasis: z.output<typeof emphasisArg>
): ImageEditorTextValue {
	let next = text;
	for (const part of emphasis) {
		const { text: words, color, weight, italic, underline } = part;
		if (
			color === undefined &&
			weight === undefined &&
			italic === undefined &&
			underline === undefined
		)
			invalidAction(`emphasis on "${words}" needs a color, weight, italic or underline`);
		let from = text.text.indexOf(words);
		if (from < 0) invalidAction(`"${words}" is not in the text "${text.text.slice(0, 80)}"`);
		while (from >= 0) {
			const start = textGraphemeOffset(text.text, from);
			next = styleTextRange(next, start, start + textGraphemes(words).length, {
				...(color !== undefined && { color: resolveColor(context, color) }),
				...(weight !== undefined && { font_weight: weight }),
				...(italic !== undefined && { font_style: italic ? 'italic' : 'normal' }),
				...(underline !== undefined && { underline })
			});
			from = text.text.indexOf(words, from + words.length);
		}
	}
	return next;
}

export const lookArgs = {
	name: z
		.string()
		.min(1)
		.max(120)
		.optional()
		.describe('Layer name, used later to find or fill it.'),
	opacity: z.number().min(0).max(1).optional(),
	blend_mode: z
		.enum(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'soft_light'])
		.optional()
} as const;
const shadowEffectArg = z.strictObject({
	color: colorArg.optional(),
	opacity: z.number().min(0).max(1).optional(),
	blur: z.number().min(0).max(100).optional(),
	angle: z.number().min(-360).max(360).optional(),
	distance: z.number().min(0).max(500).optional()
});
export const effectArgs = {
	drop_shadow: shadowEffectArg
		.nullable()
		.optional()
		.describe('Shadow of the whole layer; {} uses a soft default, null removes it.'),
	inner_shadow: shadowEffectArg.nullable().optional(),
	border: z
		.strictObject({
			color: colorArg.optional(),
			width: z.number().min(0).max(500).optional(),
			opacity: z.number().min(0).max(1).optional(),
			position: z.enum(['inside', 'center', 'outside']).optional()
		})
		.nullable()
		.optional()
		.describe(
			'Line that follows the shape of the layer, around the letters of a text; null removes it.'
		)
} as const;
const effectsSchema = z.strictObject({ blend_mode: lookArgs.blend_mode, ...effectArgs });

export function changedEffects(
	context: ImageActionContext,
	type: ImageEditorLayer['type'],
	current: ImageEditorLayerEffects | undefined,
	change: z.output<typeof effectsSchema>
): ImageEditorLayerEffects {
	const next: ImageEditorLayerEffects = { ...(current ?? defaultLayerEffects()) };
	if (change.blend_mode) next.blend_mode = change.blend_mode;
	for (const key of ['drop_shadow', 'inner_shadow'] as const) {
		const value = change[key];
		if (value === undefined) continue;
		if (value === null) delete next[key];
		else {
			const effect = { ...DEFAULT_SHADOW_EFFECT, ...next[key], ...definedOnly(value) };
			next[key] = { ...effect, color: resolveColor(context, effect.color).slice(0, 7) };
		}
	}
	if (change.border === null) delete next.stroke;
	else if (change.border) {
		const effect = {
			...DEFAULT_STROKE_EFFECT,
			// Inside the letters it would leave thin, ragged words.
			...(type === 'text' && { position: 'outside' as const }),
			...next.stroke,
			...definedOnly(change.border)
		};
		next.stroke = { ...effect, color: resolveColor(context, effect.color).slice(0, 7) };
	}
	return next;
}

function hasEffects(value: z.output<typeof effectsSchema>): boolean {
	return Boolean(
		value.blend_mode ||
		value.drop_shadow !== undefined ||
		value.inner_shadow !== undefined ||
		value.border !== undefined
	);
}

/** Fields every new layer starts with. */
function baseLayer(
	context: ImageActionContext,
	type: ImageEditorLayer['type'],
	fallbackName: string,
	box: Box,
	args: z.output<typeof commonSchema>
): ImageEditorLayer {
	const layer: ImageEditorLayer = {
		id: imageEditorID('layer'),
		type,
		name: args.name ?? fallbackName,
		visible: true,
		locked: false,
		opacity: args.opacity ?? 1,
		transform: boxTransform(box, args.rotation),
		effects: hasEffects(args)
			? changedEffects(context, type, undefined, {
					blend_mode: args.blend_mode,
					drop_shadow: args.drop_shadow,
					inner_shadow: args.inner_shadow,
					border: args.border
				})
			: defaultLayerEffects()
	};
	return layer;
}
const commonSchema = z.strictObject({ ...lookArgs, ...effectArgs, ...placementArgs });

export const textLayerArgs = {
	text: z.string().min(1).max(5000).describe('The words. Use \\n for a new line.'),
	...textStyleArgs,
	emphasis: emphasisArg.optional(),
	fit: z
		.enum(['shrink', 'fill', 'none'])
		.optional()
		.describe(
			'shrink (default) makes the text smaller until it fits its box or the page margins; fill makes it as large as the box allows, on one line unless height is given.'
		),
	min_size: z
		.number()
		.min(1)
		.max(1000)
		.optional()
		.describe('Smallest size shrink may use. Default: the smallest that a phone can show.'),
	...lookArgs,
	...effectArgs,
	...placementArgs
} as const;
export const textLayerSchema = z.strictObject(textLayerArgs);

export interface BuiltLayer {
	layer: ImageEditorLayer;
	/** Text only: false when the smallest size still does not fit. */
	fits?: boolean;
}

/** Where new layers go: a page that may not be in the document yet. */
export interface BuildTarget {
	page: ImageEditorPage;
	size: Size;
	/** Ink for text without a colour. */
	ink: string;
	boxOf: (reference: string) => Box;
}

export function buildText(
	context: ImageActionContext,
	target: BuildTarget,
	args: z.output<typeof textLayerSchema>
): BuiltLayer {
	const at = args.at ?? 'center';
	const across = anchorShares(at).x;
	const base: ImageEditorTextValue = {
		text: args.text,
		font_family: 'Geist Variable',
		font_weight: 400,
		font_style: 'normal',
		underline: false,
		strike: false,
		wrap: 'word',
		font_size: 40,
		color: target.ink,
		align: across === 0 || args.x !== undefined ? 'left' : across === 1 ? 'right' : 'center',
		line_height: 1.35,
		letter_spacing: 0,
		stroke_width: 0,
		shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 },
		curve: defaultTextCurve()
	};
	let text = styledText(context, base, { ...args, role: args.role ?? 'body' }, target.size);
	if (args.emphasis) text = emphasizedText(context, text, args.emphasis);
	const curved = Boolean(text.curve && text.curve.type !== 'none');
	let fits = true;
	const minimum = Math.min(args.min_size ?? readableFontSize(target.size), text.font_size);
	const box = placeLayer(
		target.size,
		args,
		(room, asked) => {
			if (curved)
				return { width: room.width, height: asked.height ? room.height : text.font_size * 3 };
			const fitted =
				args.fit === 'fill'
					? growTextToBox(text, room, !asked.height, context.measure)
					: fitTextToBox(
							text,
							room,
							args.fit === 'none' ? text.font_size : minimum,
							context.measure
						);
			text = { ...text, font_size: fitted.fontSize };
			fits = fitted.fits;
			return { width: fitted.width, height: fitted.height };
		},
		target.boxOf
	);
	// A box with its own height keeps the text where the anchor puts it inside that box.
	if (args.height !== undefined && !curved && !args.fill_page) {
		const room = resolveLength(args.height, target.size.height);
		if (args.y !== undefined || args.below !== undefined)
			box.y += Math.max(0, room - box.height) * (args.at ? anchorShares(at).y : 0);
	}
	// The gap to another layer counts from the letters, not from the empty top of their line.
	if (!curved && (args.below !== undefined || args.above !== undefined)) {
		const { top, bottom } = context.measure(text, box.width).letters();
		if (args.below !== undefined) box.y -= top;
		else box.y += box.height - bottom;
	}
	const firstLine =
		args.text
			.split('\n')
			.find((line) => line.trim())
			?.trim() ?? args.text;
	const layer = baseLayer(
		context,
		'text',
		textGraphemes(firstLine).slice(0, 40).join(''),
		box,
		args
	);
	layer.text = text;
	return { layer, fits };
}

export const cornerArgs = {
	rounded: z
		.union([z.boolean(), z.number().min(0).max(2000)])
		.optional()
		.describe('Round the corners: true, or a radius in pixels.'),
	shape: z
		.enum(['rectangle', 'rounded_rectangle', 'circle', 'ellipse', 'diamond'])
		.optional()
		.describe('Cut the picture to this shape.')
} as const;

export const imageLayerSchema = z.strictObject({
	media: mediaArg,
	fit: z
		.enum(['fill', 'fit', 'stretch'])
		.optional()
		.describe(
			'fill (default when both width and height are known) covers the box and crops; fit shows the whole picture; stretch distorts it.'
		),
	focus: focusArg.optional(),
	...cornerArgs,
	...lookArgs,
	...effectArgs,
	...placementArgs
});

export function buildImage(
	context: ImageActionContext,
	target: BuildTarget,
	args: z.output<typeof imageLayerSchema>
): BuiltLayer {
	const media = resolveMedia(context, args.media);
	const boxed =
		args.fill_page ||
		args.grid !== undefined ||
		(args.width !== undefined && args.height !== undefined);
	const fit = args.fit ?? (boxed ? 'fill' : 'fit');
	const box = placeLayer(
		target.size,
		args,
		(room, asked) => {
			if (fit !== 'fit') {
				if (boxed) return room;
				const natural = containSize(media, room);
				return {
					width: asked.width ? room.width : natural.width,
					height: asked.height ? room.height : natural.height
				};
			}
			if (boxed || (!asked.width && !asked.height)) {
				const natural = containSize(media, room);
				// A logo keeps its own size instead of being blown up to the margins.
				const scale = boxed ? 1 : Math.min(1, media.width / natural.width);
				return { width: natural.width * scale, height: natural.height * scale };
			}
			return containSize(
				media,
				asked.width
					? { width: room.width, height: Infinity }
					: { width: Infinity, height: room.height }
			);
		},
		target.boxOf
	);
	const layer = baseLayer(context, 'image', args.name ?? media.name, box, args);
	layer.image = {
		media_id: media.id,
		source_width: media.width,
		source_height: media.height,
		intrinsic_pending: false,
		fit: fit === 'stretch' ? 'stretch' : fit === 'fill' ? 'cover' : 'contain',
		crop: fit === 'fill' ? focusCrop(media, box, args.focus) : { x: 0, y: 0, width: 1, height: 1 },
		adjustments: defaultImageAdjustments(),
		color_grade_version: IMAGE_COLOR_GRADE_VERSION
	};
	const mask = layerMask(layer, args);
	if (mask) layer.mask = mask;
	return { layer };
}

export function layerMask(
	layer: Pick<ImageEditorLayer, 'transform'>,
	args: { rounded?: boolean | number; shape?: NonNullable<ImageEditorLayer['mask']>['shape'] }
): ImageEditorLayer['mask'] {
	if (args.shape === undefined && !args.rounded) return undefined;
	const limit = imageEditorMaskRadiusLimit(layer.transform);
	const radius = Number.isFinite(args.rounded) ? Number(args.rounded) : limit * 0.12;
	return {
		shape: args.shape ?? 'rounded_rectangle',
		inset: 0,
		radius: Math.min(radius, limit)
	};
}

export const figureStyleArgs = {
	fill: colorArg.optional(),
	outline: z
		.strictObject({ color: colorArg, width: z.number().min(0).max(1000) })
		.nullable()
		.optional(),
	radius: z.number().min(0).max(2048).optional().describe('Corner radius in pixels.')
} as const;
export const figureLayerSchema = z.strictObject({
	kind: z.enum(['rectangle', 'rounded_rectangle', 'ellipse', 'line']).default('rectangle'),
	...figureStyleArgs,
	thickness: z.number().min(1).max(1000).optional().describe('Line only, in pixels.'),
	...lookArgs,
	...effectArgs,
	...placementArgs
});

function figureName(kind: NonNullable<ImageEditorLayer['shape']>['kind']): string {
	if (kind === 'ellipse') return m.common_ellipse();
	if (kind === 'line') return m.image_editor_line();
	return kind === 'rounded_rectangle' ? m.image_editor_rounded_rectangle() : m.common_rectangle();
}

export function buildFigure(
	context: ImageActionContext,
	target: BuildTarget,
	args: z.output<typeof figureLayerSchema>
): BuiltLayer {
	const accent =
		context.editor.brandKit?.colors.find((color) => parseHexColor(color.value))?.value ?? '#f97316';
	const thickness = args.thickness ?? Math.max(4, Math.round(target.size.width / 270));
	const box = placeLayer(
		target.size,
		args,
		(room, asked) => {
			if (args.kind === 'line') return { width: room.width, height: thickness };
			const side = Math.min(target.size.width, target.size.height) * 0.28;
			const filled = args.grid !== undefined;
			return {
				width: asked.width || filled ? room.width : side,
				height: asked.height || filled ? room.height : side
			};
		},
		target.boxOf
	);
	const layer = baseLayer(context, 'shape', figureName(args.kind), box, args);
	const fill = args.fill === undefined ? accent : resolveColor(context, args.fill);
	layer.shape = {
		kind: args.kind,
		fill,
		stroke: args.outline ? resolveColor(context, args.outline.color) : fill,
		stroke_width: args.kind === 'line' ? thickness : (args.outline?.width ?? 0),
		radius: args.radius ?? (args.kind === 'rounded_rectangle' ? 32 : 0)
	};
	return { layer };
}

export const gradientColorsArg = z
	.array(z.union([colorArg, z.strictObject({ color: colorArg, at: z.number().min(0).max(1) })]))
	.min(2)
	.max(32)
	.describe('Two or more colours in order, or {"color","at"} with at from 0 to 1.');

const gradientArg = z.strictObject({
	type: z.enum(['linear', 'radial', 'angle', 'reflected', 'diamond']).default('linear'),
	colors: gradientColorsArg,
	angle: z
		.number()
		.min(-360)
		.max(360)
		.default(90)
		.describe('Direction in degrees: 0 left to right, 90 top to bottom.')
});

export function buildGradientValue(
	context: ImageActionContext,
	size: Size,
	args: z.output<typeof gradientArg>
): ImageEditorGradientValue {
	const last = args.colors.length - 1;
	const stops = args.colors.map((entry, index) =>
		entry instanceof Object
			? { offset: entry.at, color: resolveColor(context, entry.color) }
			: { offset: index / last, color: resolveColor(context, entry) }
	);
	return orientImageEditorGradient(
		{ type: args.type, start: { x: 0, y: 0 }, end: { x: 1, y: 0 }, stops, reverse: false },
		size.width,
		size.height,
		(args.angle * Math.PI) / 180
	);
}

export const gradientLayerSchema = z.strictObject({
	gradient: gradientArg,
	...lookArgs,
	...effectArgs,
	...placementArgs
});

export function buildGradient(
	context: ImageActionContext,
	target: BuildTarget,
	args: z.output<typeof gradientLayerSchema>
): BuiltLayer {
	const box = placeLayer(target.size, args, (room) => room, target.boxOf);
	const layer = baseLayer(context, 'paint', m.common_gradient(), box, args);
	const { width, height } = boxTransform(box);
	layer.paint = {
		kind: 'gradient',
		color: '#000000',
		size: 1,
		opacity: 1,
		source_width: width,
		source_height: height,
		points: [],
		spans: Array.from({ length: height }, (_, y) => ({ y, x: 0, width })),
		gradient: buildGradientValue(context, { width, height }, args.gradient)
	};
	return { layer };
}

export const backgroundArg = z.union([
	colorArg,
	z.strictObject({ color: colorArg }),
	z.strictObject({ gradient: gradientArg }),
	z.strictObject({
		image: mediaArg,
		focus: focusArg.optional(),
		overlay: z
			.union([
				z.literal(false),
				z.strictObject({
					color: colorArg.default('#000000'),
					opacity: z.number().min(0).max(1).default(0.45),
					side: z
						.enum(['all', 'top', 'bottom', 'left', 'right'])
						.default('all')
						.describe('all tints the picture evenly; a side fades in from that side.')
				})
			])
			.optional()
			.describe('Tint that keeps text readable. Default: 45% black over the whole picture.')
	})
]);

/** One colour that stands for the page when text has none of its own. */
export function backgroundTone(page: ImageEditorPage): string {
	const background = imageEditorPageBackground(page);
	if (background.type === 'solid') return (background.color ?? '#ffffff').slice(0, 7);
	const stops = background.gradient?.stops ?? [];
	return (stops[Math.floor(stops.length / 2)]?.color ?? '#ffffff').slice(0, 7);
}
