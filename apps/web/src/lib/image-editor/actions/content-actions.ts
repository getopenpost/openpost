/* Commands that add and change text, shapes, gradients and pictures. */
import { z } from 'zod';
import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { queryMediaMetadata } from '#lib/query/media.ts';
import { createImageGeneration, imageGenerationConfigQuery } from '#lib/query/image-generation.ts';
import { queryClient } from '#lib/query/client.ts';
import { prepareImageAIRequest } from '../ai-images';
import {
	IMAGE_EDITOR_ANIMATION_LIMITS,
	imageEditorAnimationDuration,
	validImageEditorAnimation
} from '../animation';
import { cutOutImageSubject } from '../cutout';
import { availableImageEditorFonts } from '../fonts';
import { orientImageEditorGradient } from '../gradient';
import { DEFAULT_LENS_EFFECT } from '../lens-effects';
import { readImageEditorGif } from '../gif-client';
import { imageEditorPageBackground } from '../document';
import type { ImageEditorPage } from '../types';
import {
	backgroundTone,
	buildGradient,
	buildImage,
	buildFigure,
	buildText,
	cornerArgs,
	emphasisArg,
	emphasizedText,
	gradientColorsArg,
	gradientLayerSchema,
	imageLayerSchema,
	layerMask,
	readableInk,
	resolveColor,
	resolveMedia,
	figureLayerSchema,
	figureStyleArgs,
	styledText,
	textLayerArgs,
	textStyleArgs,
	type BuildTarget,
	type BuiltLayer
} from './build';
import { describeLayer, describeLayers, pageBoxes } from './compose';
import {
	fitTextToBox,
	focusCrop,
	growTextToBox,
	readableFontSize,
	resolveLength,
	type Size
} from './layout';
import { changeLayer, editableLayers, findPage, pageSize, withSelection } from './targets';
import {
	colorArg,
	focusArg,
	imageAction,
	ImageActionError,
	invalidAction,
	layerIDArg,
	layerIDsArg,
	lengthArg,
	mediaArg,
	pageIDArg,
	type ActionLayer,
	type ImageActionContext
} from './types';

function buildTarget(context: ImageActionContext, page: ImageEditorPage): BuildTarget {
	const covered = page.layers.find((layer) => layer.image && layer.visible);
	const solid = imageEditorPageBackground(page).type === 'solid' && !covered;
	return {
		page,
		size: pageSize(context, page),
		ink: solid ? readableInk(context, backgroundTone(page)) : '#ffffff',
		boxOf: pageBoxes(page, context.measure)
	};
}

function addBuilt(context: ImageActionContext, page: ImageEditorPage, built: BuiltLayer) {
	withSelection(context, page, [], () => context.editor.addLayer(built.layer, page.id));
	return describeLayer(built, context.measure);
}

function imageTarget(context: ImageActionContext, id: string) {
	const [target] = editableLayers(context, [id]);
	const image = target?.layer.image;
	if (!target || !image) return invalidAction(`Layer ${id} is not a picture`);
	return { target, image };
}

function textTargets(context: ImageActionContext, ids: string[]): ActionLayer[] {
	const targets = editableLayers(context, ids);
	const other = targets.find(({ layer }) => !layer.text);
	if (other) invalidAction(`${other.layer.id} "${other.layer.name}" is not a text layer`);
	return targets;
}

/** Gives a text box the height its words take, so alignment and checks see the truth. */
function fitTextHeight(context: ImageActionContext, target: ActionLayer): void {
	const text = target.layer.text;
	if (!text || (text.curve && text.curve.type !== 'none')) return;
	const { width, x } = target.layer.transform;
	const measured = context.measure(text, width);
	const extra = Math.max(0, Math.ceil(measured.width - width));
	const share = text.align === 'center' ? 0.5 : text.align === 'right' ? 1 : 0;
	const height = Math.ceil(measured.height);
	if (!extra && Math.abs(height - target.layer.transform.height) < 1) return;
	withSelection(context, target.page, [target.layer.id], () =>
		context.editor.updateTransform(target.layer.id, {
			x: x - extra * share,
			width: width + extra,
			height
		})
	);
}

/** The layer as it is now; a controller call replaces the object. */
function current(context: ImageActionContext, target: ActionLayer): ActionLayer {
	const page = context.editor.document!.pages.find((entry) => entry.id === target.page.id)!;
	return { page, layer: page.layers.find((entry) => entry.id === target.layer.id)! };
}

function buildBox(
	target: ActionLayer,
	page: Size,
	width?: number | string,
	height?: number | string
) {
	return {
		width: width === undefined ? target.layer.transform.width : resolveLength(width, page.width),
		height:
			height === undefined ? target.layer.transform.height : resolveLength(height, page.height)
	};
}

/** Shows another picture in the same box; a contained picture keeps its proportions inside it. */
export function replacePicture(
	context: ImageActionContext,
	target: ActionLayer,
	reference: string,
	focus?: z.output<typeof focusArg>
): void {
	const media = resolveMedia(context, reference);
	const { layer } = target;
	if (layer.image!.media_id === media.id && focus === undefined) return;
	withSelection(context, target.page, [layer.id], () =>
		context.editor.replaceImage(
			layer.id,
			{ id: media.id, width: media.width, height: media.height },
			focus
		)
	);
}

function closestSize(aspect: number) {
	const sizes = [
		['portrait_16_9', 9 / 16],
		['portrait_4_3', 3 / 4],
		['square_hd', 1],
		['landscape_4_3', 4 / 3],
		['landscape_16_9', 16 / 9]
	] as const;
	const distance = (ratio: number) => Math.abs(Math.log(ratio / aspect));
	return sizes.reduce((best, entry) => (distance(entry[1]) < distance(best[1]) ? entry : best))[0];
}

const IMAGE_MODELS = ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'] as const;

export const contentActions = [
	imageAction({
		id: 'text.add',
		description:
			'Add text. role sets size and font; at, grid or below place it; it shrinks to fit unless fit is "none". Example args: {"text":"New today","role":"title","at":"bottom-left","width":"70%"}.',
		keywords: ['title', 'heading', 'headline', 'caption', 'words', 'label', 'typography'],
		args: z.strictObject({ page_id: pageIDArg.optional(), ...textLayerArgs }),
		run(context, { page_id, ...args }) {
			const page = findPage(context, page_id);
			return addBuilt(context, page, buildText(context, buildTarget(context, page), args));
		}
	}),
	imageAction({
		id: 'text.set',
		description:
			'Replace the words of a text layer. Styled words keep their style where they remain. fit "shrink" keeps the text inside its box.',
		keywords: ['edit text', 'change words', 'rewrite', 'copy', 'update text'],
		args: z.strictObject({
			layer_id: layerIDArg,
			text: z.string().min(1).max(5000),
			fit: z.enum(['shrink', 'none']).default('none')
		}),
		run(context, { layer_id, text, fit }) {
			const [target] = textTargets(context, [layer_id]);
			const { page, layer } = target!;
			const box = layer.transform;
			withSelection(context, page, [layer.id], () =>
				context.editor.updateTextContent(layer.id, text)
			);
			const next = current(context, target!);
			let fits = true;
			if (fit === 'shrink') {
				const minimum = Math.min(
					readableFontSize(pageSize(context, page)),
					next.layer.text!.font_size
				);
				const fitted = fitTextToBox(next.layer.text!, box, minimum, context.measure);
				fits = fitted.fits;
				changeLayer(context, next, { text: { ...next.layer.text!, font_size: fitted.fontSize } });
			}
			fitTextHeight(context, current(context, target!));
			return describeLayer({ layer: current(context, target!).layer, fits }, context.measure);
		}
	}),
	imageAction({
		id: 'text.style',
		description:
			'Change the look of text layers: role, font, size, weight, italic, underline, colour, align, spacing, highlight, outline, shadow or curve. text_style applies a saved brand text style by name first.',
		keywords: [
			'bold',
			'italic',
			'underline',
			'font',
			'color',
			'colour',
			'size',
			'outline',
			'shadow',
			'curve',
			'typography'
		],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			text_style: z.string().min(1).optional(),
			...textStyleArgs
		}),
		run(context, { layer_ids, text_style, ...style }) {
			if (!text_style && !Object.values(style).some((value) => value !== undefined))
				invalidAction('text.style needs a field to change');
			const styles = context.editor.brandKit?.text_styles ?? [];
			const saved = styles.find((entry) => entry.id === text_style || entry.name === text_style);
			if (text_style && !saved)
				throw new ImageActionError(
					'missing_target',
					`Text style "${text_style}" does not exist; saved styles: ${styles.map((entry) => entry.name).join(', ') || 'none'}`
				);
			const targets = textTargets(context, layer_ids);
			for (const target of targets) {
				if (saved)
					withSelection(context, target.page, [target.layer.id], () =>
						context.editor.applyBrandTextStyle(saved)
					);
				const { page, layer } = current(context, target);
				changeLayer(context, target, {
					text: styledText(context, layer.text!, style, pageSize(context, page))
				});
				fitTextHeight(context, current(context, target));
			}
			const ids = targets.map(({ layer }) => layer.id);
			return { ids, layers: describeLayers(context, ids) };
		}
	}),
	imageAction({
		id: 'text.emphasis',
		description:
			'Style some words of a text layer differently. clear removes earlier emphasis first. Example args: {"layer_id":"Title","words":[{"text":"today","color":"#f97316","weight":900}]}.',
		keywords: ['bold', 'highlight', 'accent', 'italic', 'style words', 'inline style'],
		args: z.strictObject({
			layer_id: layerIDArg,
			words: emphasisArg.optional(),
			clear: z.boolean().optional()
		}),
		run(context, { layer_id, words, clear }) {
			if (!words && !clear) invalidAction('text.emphasis needs words or clear');
			const [target] = textTargets(context, [layer_id]);
			const base = { ...target!.layer.text!, ...(clear && { runs: undefined }) };
			changeLayer(context, target!, {
				text: words ? emphasizedText(context, base, words) : base
			});
			fitTextHeight(context, current(context, target!));
			return { id: target!.layer.id };
		}
	}),
	imageAction({
		id: 'text.fit',
		description:
			'Resize the letters of text layers to fit a box: larger or smaller, up to max_size. Without width and height it uses the box each layer has. Reports fits:false when min_size is still too large.',
		keywords: ['make it bigger', 'make it smaller', 'shrink', 'grow', 'autofit', 'font size'],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			width: lengthArg.optional(),
			height: lengthArg.optional(),
			min_size: z.number().min(1).max(1000).optional(),
			max_size: z.number().min(1).max(1000).optional()
		}),
		run(context, { layer_ids, width, height, min_size, max_size }) {
			const layers = textTargets(context, layer_ids).map((target) => {
				const size = pageSize(context, target.page);
				const box = buildBox(target, size, width, height);
				const text = target.layer.text!;
				// Words on one line stay on one line; a paragraph may break elsewhere.
				const keepLines = context.measure(text, box.width).lines === text.text.split('\n').length;
				const largest = max_size ?? growTextToBox(text, box, keepLines, context.measure).fontSize;
				const fitted = fitTextToBox(
					{ ...text, font_size: largest },
					box,
					Math.min(min_size ?? readableFontSize(size), largest),
					context.measure
				);
				changeLayer(context, target, { text: { ...text, font_size: fitted.fontSize } });
				withSelection(context, target.page, [target.layer.id], () =>
					context.editor.updateTransform(target.layer.id, {
						width: fitted.width,
						height: Math.ceil(fitted.height)
					})
				);
				return describeLayer(
					{ layer: current(context, target).layer, fits: fitted.fits },
					context.measure
				);
			});
			return { ids: layers.map((layer) => String(layer.id)), layers };
		}
	}),
	imageAction({
		id: 'text.fonts',
		description:
			'List fonts usable in this design: bundled fonts plus Workspace brand fonts. Read only; filter by query or category (sans, serif, mono, brand).',
		keywords: ['fonts', 'list fonts', 'typeface', 'font family', 'brand fonts', 'available fonts'],
		args: z.strictObject({
			query: z.string().trim().max(80).optional().describe('Filter by font name or category.'),
			category: z
				.enum(['sans', 'serif', 'mono', 'brand'])
				.optional()
				.describe('Narrow to sans, serif, mono or brand (Workspace fonts).')
		}),
		run(context, { query, category }) {
			const { brand, bundled } = availableImageEditorFonts(context.editor.brandKit?.fonts ?? [], {
				query,
				category
			});
			return { count: brand.length + bundled.length, brand, bundled };
		}
	}),
	imageAction({
		id: 'shape.add',
		description:
			'Add a rectangle, rounded_rectangle, ellipse or line. Use layer.order to put it behind text. Example args: {"kind":"rounded_rectangle","fill":"#111827","opacity":0.8,"at":"bottom","width":"84%","height":300}.',
		keywords: ['box', 'rectangle', 'circle', 'oval', 'line', 'card', 'badge', 'pill', 'divider'],
		args: figureLayerSchema.extend({ page_id: pageIDArg.optional() }),
		run(context, { page_id, ...args }) {
			const page = findPage(context, page_id);
			return addBuilt(context, page, buildFigure(context, buildTarget(context, page), args));
		}
	}),
	imageAction({
		id: 'shape.style',
		description: 'Change the fill, outline or corner radius of shapes, or the kind of shape.',
		keywords: ['fill color', 'stroke', 'border', 'rounded corners', 'corner radius', 'outline'],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			kind: z.enum(['rectangle', 'rounded_rectangle', 'ellipse', 'line']).optional(),
			...figureStyleArgs,
			outline: z
				.strictObject({
					color: colorArg.optional(),
					width: z.number().min(0).max(1000).optional()
				})
				.nullable()
				.optional()
		}),
		run(context, { layer_ids, kind, fill, outline, radius }) {
			if ([kind, fill, outline, radius].every((value) => value === undefined))
				invalidAction('shape.style needs kind, fill, outline or radius');
			const targets = editableLayers(context, layer_ids);
			for (const target of targets) {
				const shape = target.layer.shape;
				if (!shape) return invalidAction(`${target.layer.id} is not a shape`);
				changeLayer(context, target, {
					shape: {
						...shape,
						...(kind && { kind }),
						...(fill !== undefined && { fill: resolveColor(context, fill) }),
						...(outline === null && { stroke_width: 0 }),
						...(outline?.color && { stroke: resolveColor(context, outline.color) }),
						...(outline?.width !== undefined && { stroke_width: outline.width }),
						...(radius !== undefined && { radius })
					}
				});
			}
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'gradient.add',
		description:
			'Add a gradient as a layer, for example a dark fade behind text. Colours may be transparent. Example args: {"gradient":{"colors":["#00000000","#000000cc"],"angle":90},"fill_page":true}. For the page itself use page.background.',
		keywords: ['fade', 'scrim', 'overlay', 'vignette', 'color blend'],
		args: gradientLayerSchema.extend({ page_id: pageIDArg.optional() }),
		run(context, { page_id, ...args }) {
			const page = findPage(context, page_id);
			return addBuilt(context, page, buildGradient(context, buildTarget(context, page), args));
		}
	}),
	imageAction({
		id: 'gradient.style',
		description:
			'Change the colours, type, angle or opacity of gradient layers in place without deleting them. Omitted fields stay unchanged.',
		keywords: ['edit gradient', 'recolor gradient', 'gradient colors', 'gradient angle', 'fade'],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			type: z.enum(['linear', 'radial', 'angle', 'reflected', 'diamond']).optional(),
			colors: gradientColorsArg.optional(),
			angle: z
				.number()
				.min(-360)
				.max(360)
				.optional()
				.describe('Direction in degrees: 0 left to right, 90 top to bottom.'),
			opacity: z.number().min(0).max(1).optional()
		}),
		run(context, { layer_ids, type, colors, angle, opacity }) {
			if ([type, colors, angle, opacity].every((value) => value === undefined))
				invalidAction('gradient.style needs type, colors, angle or opacity');
			const targets = editableLayers(context, layer_ids);
			for (const target of targets) {
				const paint = target.layer.paint;
				if (!paint || paint.kind !== 'gradient' || !paint.gradient)
					return invalidAction(`${target.layer.id} is not a gradient layer`);
				const existing = paint.gradient;
				const nextStops = colors
					? colors.map((entry, index) =>
							entry instanceof Object
								? { offset: entry.at, color: resolveColor(context, entry.color) }
								: { offset: index / (colors.length - 1), color: resolveColor(context, entry) }
						)
					: existing.stops;
				const nextType = type ?? existing.type;
				const currentAngle = Math.atan2(
					existing.end.y - existing.start.y,
					existing.end.x - existing.start.x
				);
				const nextGradient =
					angle !== undefined || type !== undefined
						? orientImageEditorGradient(
								{ ...existing, type: nextType, stops: nextStops },
								paint.source_width,
								paint.source_height,
								angle !== undefined ? (angle * Math.PI) / 180 : currentAngle
							)
						: { ...existing, stops: nextStops };
				changeLayer(context, target, {
					...(opacity !== undefined && { opacity }),
					paint: { ...paint, gradient: nextGradient }
				});
			}
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'image.add',
		description:
			'Add a picture by media id or file name. Place it with at, grid, below or x and y; fit "fill" crops it to the box and focus says what to keep. Example args: {"media":"team.jpg","grid":{"columns":2,"rows":1,"column":2},"focus":"top","rounded":true}.',
		keywords: ['photo', 'picture', 'insert image', 'add photo', 'logo', 'screenshot'],
		args: imageLayerSchema.extend({ page_id: pageIDArg.optional() }),
		run(context, { page_id, ...args }) {
			const page = findPage(context, page_id);
			return addBuilt(context, page, buildImage(context, buildTarget(context, page), args));
		}
	}),
	imageAction({
		id: 'image.replace',
		description:
			'Put another picture in a picture layer. The box, effects and colour stay; the new picture fills the box around focus.',
		keywords: ['swap photo', 'change picture', 'replace photo'],
		args: z.strictObject({ layer_id: layerIDArg, media: mediaArg, focus: focusArg.optional() }),
		run(context, { layer_id, media, focus }) {
			const { target } = imageTarget(context, layer_id);
			replacePicture(context, target, media, focus);
			const { id } = target.layer;
			return { id, layers: describeLayers(context, [id]) };
		}
	}),
	imageAction({
		id: 'image.crop',
		description:
			'Crop a picture to a window of what is visible now, with x, y, width and height from 0 to 1. reset brings the whole picture back.',
		keywords: ['trim photo', 'cut photo', 'frame', 'zoom in'],
		args: z.strictObject({
			layer_id: layerIDArg,
			x: z.number().min(0).max(1).optional(),
			y: z.number().min(0).max(1).optional(),
			width: z.number().min(0.005).max(1).optional(),
			height: z.number().min(0.005).max(1).optional(),
			reset: z.boolean().optional()
		}),
		run(context, { layer_id, reset, x = 0, y = 0, width = 1 - x, height = 1 - y }) {
			const { target } = imageTarget(context, layer_id);
			if (x + width > 1.000001 || y + height > 1.000001)
				invalidAction(
					'Crop window must fit within the current image, using normalized values from 0 to 1'
				);
			withSelection(context, target.page, [target.layer.id], () => {
				if (reset) context.editor.resetImageCrop(target.layer.id);
				else context.editor.applyImageCrop(target.layer.id, { x, y, width, height });
			});
			return { id: target.layer.id };
		}
	}),
	imageAction({
		id: 'image.fit',
		description:
			'How a picture sits in its box: fill covers it and crops around focus, fit shows the whole picture, stretch distorts it. page true makes the picture cover the page.',
		keywords: ['cover', 'contain', 'fill page', 'stretch', 'focal point'],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			fit: z.enum(['fill', 'fit', 'stretch']).default('fill'),
			focus: focusArg.optional(),
			page: z.boolean().optional()
		}),
		run(context, { layer_ids, fit, focus, page: wholePage }) {
			const targets = editableLayers(context, layer_ids);
			for (const target of targets) {
				if (!target.layer.image) return invalidAction(`${target.layer.id} is not a picture`);
				if (wholePage)
					withSelection(context, target.page, [target.layer.id], () =>
						context.editor.fillPageWithSelectedImages()
					);
				const { layer } = current(context, target);
				const image = layer.image!;
				const source = { width: image.source_width, height: image.source_height };
				changeLayer(context, target, {
					image: {
						...image,
						fit: fit === 'fill' ? 'cover' : fit === 'fit' ? 'contain' : 'stretch',
						crop:
							fit === 'fill'
								? focusCrop(source, layer.transform, focus)
								: { x: 0, y: 0, width: 1, height: 1 }
					}
				});
			}
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'image.lens',
		description:
			'Add light to the bright parts of a picture: flare, starburst, mist, prism or bokeh; none removes it. amount, threshold and size go from 0 to 1.',
		keywords: ['flare', 'bokeh', 'glow', 'starburst', 'mist', 'prism', 'light leak'],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			kind: z.enum(['none', 'flare', 'starburst', 'mist', 'prism', 'bokeh']),
			amount: z.number().min(0).max(1).optional(),
			threshold: z.number().min(0).max(1).optional(),
			size: z.number().min(0).max(1).optional(),
			angle: z.number().min(-180).max(180).optional(),
			blades: z.number().int().min(3).max(8).optional()
		}),
		run(context, { layer_ids, kind, ...change }) {
			const values = Object.fromEntries(
				Object.entries(change).filter(([, value]) => value !== undefined)
			);
			const targets = editableLayers(context, layer_ids);
			for (const target of targets) {
				const image = target.layer.image;
				if (!image) return invalidAction(`${target.layer.id} is not a picture`);
				changeLayer(context, target, {
					image: {
						...image,
						lens_effect:
							kind === 'none'
								? undefined
								: { ...DEFAULT_LENS_EFFECT, ...image.lens_effect, ...values, kind }
					}
				});
			}
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'image.animation',
		description:
			'Play a GIF picture as an animation, or stop it with enabled false. repeat: -1 once, 0 forever, or a count. frame_ms (20 to 10000), speed, and 1-based from/to adjust timing. Export as gif to keep the motion.',
		keywords: ['gif', 'animated', 'loop', 'frame rate', 'speed'],
		args: z.strictObject({
			layer_id: layerIDArg,
			enabled: z.boolean().default(true),
			repeat: z.number().int().min(-1).max(65535).optional(),
			frame_ms: z.number().int().min(20).max(10_000).optional(),
			speed: z.number().min(0.1).max(10).optional(),
			from: z.number().int().min(1).max(200).optional(),
			to: z.number().int().min(1).max(200).optional()
		}),
		run(context, { layer_id, enabled, repeat, frame_ms, speed, from, to }) {
			const { target, image } = imageTarget(context, layer_id);
			if (!enabled) {
				changeLayer(context, target, { image: { ...image, animation: undefined } });
				return { id: target.layer.id };
			}
			const source =
				image.animation ??
				context.slow(async () => {
					const response = await fetch(getAuthenticatedMediaURL(`/media/${image.media_id}`), {
						credentials: 'include'
					});
					if (!response.ok)
						throw new ImageActionError('missing_source', 'The GIF could not be downloaded');
					return (await readImageEditorGif(await response.blob(), false)).animation;
				});
			if (!source) return { id: target.layer.id };
			const frames = source.frames.slice((from ?? 1) - 1, to).map((frame) => ({
				...frame,
				duration_ms: Math.min(
					10_000,
					Math.max(20, Math.round((frame_ms ?? frame.duration_ms) / (speed ?? 1) / 10) * 10)
				)
			}));
			const animation = { ...source, frames, repeat: repeat ?? source.repeat };
			if (!validImageEditorAnimation(animation))
				invalidAction(
					`The animation needs 1 to ${IMAGE_EDITOR_ANIMATION_LIMITS.maxFrames} frames and at most ${IMAGE_EDITOR_ANIMATION_LIMITS.maxDurationMs / 1000} seconds`
				);
			changeLayer(context, target, { image: { ...image, animation } });
			return {
				id: target.layer.id,
				frame_count: frames.length,
				duration_ms: imageEditorAnimationDuration(animation)
			};
		}
	}),
	imageAction({
		id: 'image.generate',
		description:
			'Make a picture from a prompt with the instance’s image model and add it, or change a picture layer with layer_id. Uses paid AI credit and can take a minute. Example args: {"prompt":"soft morning light over a quiet harbour, no text","fill_page":true}.',
		keywords: [
			'ai image',
			'create image',
			'text to image',
			'generate photo',
			'ai edit',
			'illustration'
		],
		args: z.strictObject({
			prompt: z.string().trim().min(1).max(4000),
			page_id: pageIDArg.optional(),
			layer_id: layerIDArg.optional(),
			model: z.enum(IMAGE_MODELS).optional(),
			quality: z.enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max']).default('auto'),
			size: z
				.enum(['square_hd', 'portrait_4_3', 'portrait_16_9', 'landscape_4_3', 'landscape_16_9'])
				.optional()
				.describe('Default: the closest to the page.'),
			transparent: z.boolean().optional(),
			...imageLayerSchema.omit({ media: true }).shape
		}),
		run(context, { prompt, page_id, layer_id, model, quality, size, transparent, ...place }) {
			const page = layer_id
				? imageTarget(context, layer_id).target.page
				: findPage(context, page_id);
			const target = layer_id ? imageTarget(context, layer_id).target : null;
			const dimensions = pageSize(context, page);
			const services = context.services;
			if (!services || services.guestMode)
				throw new ImageActionError('unsupported', 'Image generation needs an OpenPost Workspace');
			const document = context.editor.document;
			const result = context.slow(async () => {
				const { editor } = context;
				// The request fingerprints the saved layer, so earlier edits in the list would not match it.
				if (target && editor.document !== document)
					invalidAction('image.generate with layer_id must be the first action of its call');
				const view = { page: editor.activePageID, layers: editor.selectedLayerIDs };
				if (target) withSelection(context, page, [target.layer.id], () => undefined);
				const config = await queryClient.query(imageGenerationConfigQuery(services.actorID()));
				if (!config?.available)
					throw new ImageActionError('unsupported', 'This instance has no image model configured');
				const request = await prepareImageAIRequest(editor, {
					operation: target ? 'edit' : 'generate',
					prompt,
					model:
						model ??
						IMAGE_MODELS.find((id) => config.models?.some((entry) => entry.id === id)) ??
						IMAGE_MODELS[0],
					quality,
					size: size ?? closestSize(dimensions.width / dimensions.height),
					background: transparent ? 'transparent' : 'auto'
				});
				editor.activePageID = view.page;
				editor.selectedLayerIDs = view.layers;
				const run = await createImageGeneration(request, services.actorID(), context.requestKey);
				if (run.state !== 'completed' || !run.result_media_id)
					throw new ImageActionError(
						'generation_failed',
						`The picture was not made (${run.state}); look at the AI image panel before trying again`
					);
				const { media } = await queryMediaMetadata(editor.workspaceID, [run.result_media_id], {
					force: true
				});
				const made = media.find((entry) => entry.id === run.result_media_id);
				if (!made?.width || !made.height)
					throw new ImageActionError('missing_source', 'The generated picture is unavailable');
				editor.refreshMediaLibrary();
				return { id: made.id, width: made.width, height: made.height };
			});
			if (!result) return { pending: true };
			const key = `generated:${result.id}`;
			context.resources.media.set(key, {
				...result,
				name: prompt.slice(0, 40),
				animated: false
			});
			if (target) {
				replacePicture(context, target, key);
				return { id: target.layer.id, media_id: result.id };
			}
			const built = buildImage(context, buildTarget(context, page), { ...place, media: key });
			return { ...addBuilt(context, page, built), media_id: result.id };
		}
	}),
	imageAction({
		id: 'background.remove',
		description:
			'Cut the subject out of a photo, on this computer and free. The photo becomes transparent around it; keep_original true adds the cut-out as a new layer above the untouched photo. Takes about 5 to 60 seconds.',
		keywords: [
			'remove background',
			'cut out',
			'cutout',
			'transparent background',
			'isolate subject',
			'erase background'
		],
		args: z.strictObject({ layer_id: layerIDArg, keep_original: z.boolean().default(false) }),
		run(context, { layer_id, keep_original }) {
			const { target, image } = imageTarget(context, layer_id);
			const { page, layer } = target;
			if (image.animation) invalidAction('Stop the animation of this picture first');
			const { services, editor } = context;
			if (!services) return invalidAction('Background removal is not available here');
			const result = context.slow(() =>
				cutOutImageSubject({
					mediaID: image.media_id,
					name: layer.name,
					workspaceID: editor.workspaceID,
					designID: editor.id,
					guestMode: services.guestMode,
					removal: services.backgroundRemoval,
					modelBaseURL: services.backgroundModelBaseURL,
					shrinkLarge: true
				})
			);
			const mediaID = result ?? image.media_id;
			if (!keep_original) {
				changeLayer(context, target, { image: { ...image, media_id: mediaID } });
				return { id: layer.id, media_id: mediaID };
			}
			const id = withSelection(context, page, [layer.id], () =>
				editor.addCutoutAbove(layer.id, mediaID)
			);
			return { id, media_id: mediaID };
		}
	})
];
