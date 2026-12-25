/* Colour grading, brush, eraser, area fill and baking layers into pixels. */
import { z } from 'zod';
import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import {
	defaultEditorColorGradeAdjustments,
	defaultEditorColorWheels,
	IMAGE_COLOR_GRADE_VERSION,
	validEditorColorTools,
	type EditorColorCurves,
	type EditorColorGrade
} from '#lib/editor-color-grade/model.ts';
import { m } from '#lib/paraglide/messages.js';
import { defaultImageAdjustments } from '../document';
import { computeImageGeometry } from '../image-geometry';
import { ImageEditorMagicScan } from '../magic-scan';
import { bakeImageEditorLayers } from '../raster-bake';
import { prepareRasterOperation, rasterPlanIsCurrent } from '../raster-operations';
import {
	ellipsePixelMask,
	polygonPixelMask,
	rectanglePixelMask,
	type SelectionPoint
} from '../selection';
import type { ImageEditorImageAdjustments, ImageEditorLayer } from '../types';
import { resolveColor } from './build';
import { resolveLength, type Size } from './layout';
import {
	changeLayer,
	editableLayers,
	findPage,
	openDocument,
	pageSize,
	samePage,
	withSelection
} from './targets';
import {
	colorArg,
	imageAction,
	ImageActionError,
	invalidAction,
	layerIDArg,
	layerIDsArg,
	lengthArg,
	pageIDArg,
	type ImageActionContext
} from './types';

const level = z.number().min(-1).max(1).optional();
const amount = z.number().min(0).max(1).optional();
const hue = z.number().min(0).max(360).optional();
const wheel = z.number().min(-2).max(2).optional();
const curvePoints = z
	.array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]))
	.min(2)
	.max(16)
	.nullable()
	.optional();

const gradeArgs = {
	brightness: level,
	exposure: level,
	contrast: level,
	highlights: level,
	shadows: level,
	temperature: level,
	tint: level,
	vibrance: level,
	saturation: level,
	hue: level,
	blur: z.number().min(0).max(1).optional().describe('Pictures only.'),
	wheels: z
		.strictObject({
			shadowsHue: hue,
			shadowsAmount: amount,
			midtonesHue: hue,
			midtonesAmount: amount,
			highlightsHue: hue,
			highlightsAmount: amount,
			offsetHue: hue,
			offsetAmount: amount,
			lift: wheel,
			gamma: z.number().min(0).max(4).optional(),
			gain: z.number().min(0).max(16).optional(),
			offset: wheel
		})
		.optional()
		.describe('Colour wheels: hues in degrees, amounts from 0 to 1.'),
	curves: z
		.strictObject({
			master: curvePoints,
			red: curvePoints,
			green: curvePoints,
			blue: curvePoints
		})
		.optional()
		.describe('Points [input, output] from 0 to 1, starting at 0 and ending at 1; null resets one.')
} as const;
const gradeSchema = z.strictObject(gradeArgs);

function changedGrade<T extends EditorColorGrade>(
	grade: T,
	change: Omit<z.output<typeof gradeSchema>, 'blur'>
): T {
	const { wheels, curves, ...levels } = change;
	const next: T = {
		...grade,
		...Object.fromEntries(Object.entries(levels).filter(([, value]) => value !== undefined))
	};
	if (wheels)
		next.wheels = {
			...defaultEditorColorWheels(),
			...grade.wheels,
			...Object.fromEntries(Object.entries(wheels).filter(([, value]) => value !== undefined))
		};
	if (curves) {
		const points: EditorColorCurves = { ...grade.curves };
		for (const channel of ['master', 'red', 'green', 'blue'] as const) {
			const value = curves[channel];
			if (value === null) delete points[`${channel}Points`];
			else if (value) points[`${channel}Points`] = JSON.stringify(value);
		}
		next.curves = points;
	}
	if (!validEditorColorTools(next))
		invalidAction(
			'Curves need 2 to 16 points from input 0 to input 1, in order and at least 0.04 apart'
		);
	return next;
}

const pointArg = z.union([
	z.tuple([z.number(), z.number()]),
	z.strictObject({ x: z.number(), y: z.number(), pressure: z.number().min(0).max(1).optional() })
]);
const pointsArg = z.array(pointArg).min(1).max(5000).describe('Page pixels: [[x, y], ...].');
const areaArg = z
	.strictObject({
		shape: z.enum(['rectangle', 'ellipse', 'polygon']).default('rectangle'),
		x: lengthArg.optional(),
		y: lengthArg.optional(),
		width: lengthArg.optional(),
		height: lengthArg.optional(),
		points: z.array(pointArg).min(3).max(2000).optional()
	})
	.describe(
		'Page pixels or percent. rectangle and ellipse use x, y, width and height; polygon uses points.'
	);
type Area = z.output<typeof areaArg>;

function selectionPoint(point: z.output<typeof pointArg>): SelectionPoint {
	return Array.isArray(point) ? { x: point[0], y: point[1] } : point;
}

/** The outline of an area on the page, for masks in the pixels of a layer. */
function areaOutline(area: Area, page: Size): SelectionPoint[] {
	if (area.shape === 'polygon') {
		if (!area.points) return invalidAction('A polygon needs points');
		return area.points.map(selectionPoint);
	}
	const x = resolveLength(area.x ?? 0, page.width);
	const y = resolveLength(area.y ?? 0, page.height);
	const width = resolveLength(area.width ?? '100%', page.width);
	const height = resolveLength(area.height ?? '100%', page.height);
	if (area.shape === 'rectangle')
		return [
			{ x, y },
			{ x: x + width, y },
			{ x: x + width, y: y + height },
			{ x, y: y + height }
		];
	return Array.from({ length: 96 }, (_, index) => {
		const angle = (index / 96) * Math.PI * 2;
		return {
			x: x + (width / 2) * (1 + Math.cos(angle)),
			y: y + (height / 2) * (1 + Math.sin(angle))
		};
	});
}

function areaMask(area: Area, page: Size): Uint8Array {
	if (area.shape === 'polygon')
		return polygonPixelMask(page.width, page.height, areaOutline(area, page));
	const bounds = {
		x: resolveLength(area.x ?? 0, page.width),
		y: resolveLength(area.y ?? 0, page.height),
		width: resolveLength(area.width ?? '100%', page.width),
		height: resolveLength(area.height ?? '100%', page.height)
	};
	const mask = area.shape === 'ellipse' ? ellipsePixelMask : rectanglePixelMask;
	return mask(page.width, page.height, bounds);
}

/** The pixels the eraser of a layer counts in, and how page points reach them. */
function layerPixels(layer: ImageEditorLayer): Size & {
	scale: number;
	toLocal: (point: SelectionPoint) => SelectionPoint;
} {
	const geometry = layer.image
		? computeImageGeometry(layer, layer.image.source_width, layer.image.source_height)
		: {
				left: layer.transform.x,
				top: layer.transform.y,
				width: layer.paint!.source_width,
				height: layer.paint!.source_height,
				scaleX: layer.transform.width / layer.paint!.source_width,
				scaleY: layer.transform.height / layer.paint!.source_height
			};
	const angle = (-layer.transform.rotation * Math.PI) / 180;
	return {
		width: geometry.width,
		height: geometry.height,
		scale: Math.sqrt(Math.abs(geometry.scaleX * geometry.scaleY)),
		toLocal: (point) => {
			const dx = point.x - geometry.left;
			const dy = point.y - geometry.top;
			const x = (dx * Math.cos(angle) - dy * Math.sin(angle)) / geometry.scaleX;
			const y = (dx * Math.sin(angle) + dy * Math.cos(angle)) / geometry.scaleY;
			return {
				...point,
				x: layer.transform.flip_x ? geometry.width - x : x,
				y: layer.transform.flip_y ? geometry.height - y : y
			};
		}
	};
}

async function similarPixels(
	layer: ImageEditorLayer,
	point: SelectionPoint,
	tolerance: number,
	contiguous: boolean
): Promise<Uint8Array> {
	const image = layer.image!;
	const response = await fetch(getAuthenticatedMediaURL(`/media/${image.media_id}`), {
		credentials: 'include'
	});
	if (!response.ok)
		throw new ImageActionError('missing_source', 'The picture could not be downloaded');
	const bitmap = await createImageBitmap(await response.blob());
	const geometry = computeImageGeometry(layer, bitmap.width, bitmap.height);
	const width = Math.round(geometry.width);
	const height = Math.round(geometry.height);
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context) throw new Error(m.image_editor_page_render_failed());
	context.drawImage(bitmap, -geometry.cropX, -geometry.cropY);
	bitmap.close();
	return await new ImageEditorMagicScan().scan({
		width,
		height,
		data: context.getImageData(0, 0, width, height).data,
		point,
		tolerance,
		contiguous
	});
}

function erasable(context: ImageActionContext, id: string) {
	const [target] = editableLayers(context, [id]);
	if (!target?.layer.image && !target?.layer.paint)
		return invalidAction(`Layer ${id} is not a picture or a painted layer`);
	return target;
}

/** Paints with the given brush and gives the person's own brush back. */
function withBrush<T>(
	context: ImageActionContext,
	brush: {
		color?: string;
		opacity?: number;
		size?: number;
		roughness?: number;
		smoothing?: number;
	},
	run: () => T
): T {
	const { editor } = context;
	const saved = {
		paintColor: editor.paintColor,
		paintOpacity: editor.paintOpacity,
		pencilSize: editor.pencilSize,
		pencilRoughness: editor.pencilRoughness,
		pencilSmoothing: editor.pencilSmoothing,
		pixelSelection: editor.pixelSelection
	};
	Object.assign(editor, {
		paintColor: brush.color === undefined ? saved.paintColor : resolveColor(context, brush.color),
		paintOpacity: brush.opacity ?? 1,
		pencilSize: brush.size ?? saved.pencilSize,
		pencilRoughness: brush.roughness ?? 0,
		pencilSmoothing: brush.smoothing ?? 0,
		pixelSelection: null
	});
	try {
		return run();
	} finally {
		Object.assign(editor, saved);
	}
}

export const paintActions = [
	imageAction({
		id: 'grade.set',
		description:
			'Adjust colour of pictures (layer_ids) or the finished page (page_id): levels (-1 to 1, 0 unchanged), wheels, curves and picture blur. Omitted fields stay; reset starts from neutral. Example args: {"layer_ids":["Photo"],"contrast":0.2,"curves":{"master":[[0,0.05],[1,0.97]]}}.',
		keywords: [
			'color grade',
			'colour grade',
			'brightness',
			'contrast',
			'exposure',
			'saturation',
			'warmth',
			'temperature',
			'blur',
			'curves',
			'filter',
			'adjust color'
		],
		args: z.strictObject({
			layer_ids: layerIDsArg.optional(),
			page_id: pageIDArg.optional(),
			reset: z.boolean().optional(),
			...gradeArgs
		}),
		run(context, { layer_ids, page_id, reset, blur, ...change }) {
			if (
				!reset &&
				blur === undefined &&
				Object.values(change).every((value) => value === undefined)
			)
				invalidAction('grade.set needs a field to change');
			if (!layer_ids) {
				if (blur !== undefined) invalidAction('A page grade has no blur; blur a picture instead');
				const page = findPage(context, page_id);
				const base = {
					...defaultEditorColorGradeAdjustments(),
					...(reset ? undefined : page.color_grade)
				};
				const grade = changedGrade(base, change);
				context.editor.mutate('Set page grade', (document) => {
					const target = document.pages.find((entry) => entry.id === page.id)!;
					target.color_grade_version = IMAGE_COLOR_GRADE_VERSION;
					target.color_grade = grade;
				});
				return { id: page.id };
			}
			const targets = editableLayers(context, layer_ids);
			for (const target of targets) {
				const image = target.layer.image;
				if (!image) return invalidAction(`${target.layer.id} is not a picture`);
				if (image.color_grade_version !== IMAGE_COLOR_GRADE_VERSION && !reset)
					throw new ImageActionError(
						'unsupported',
						'Legacy image grades are not migrated automatically; reset:true starts a new grade'
					);
				const base: ImageEditorImageAdjustments = reset
					? defaultImageAdjustments()
					: image.adjustments;
				const adjustments = changedGrade(base, change);
				if (blur !== undefined) adjustments.blur = blur;
				changeLayer(context, target, {
					image: { ...image, color_grade_version: IMAGE_COLOR_GRADE_VERSION, adjustments }
				});
			}
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'paint.stroke',
		description:
			'Draw with the brush along points in page pixels, as a new layer. texture 0 to 1 makes rough edges, smoothing 0 to 1 rounds the path. Example args: {"points":[[200,900],[880,900]],"size":18,"color":"#f97316"}.',
		keywords: ['draw', 'brush', 'pencil', 'sketch', 'doodle', 'highlight', 'annotate'],
		args: z.strictObject({
			page_id: pageIDArg.optional(),
			points: pointsArg,
			size: z.number().min(1).max(512).default(12),
			color: colorArg.default('#111827'),
			opacity: z.number().min(0).max(1).default(1),
			texture: z.number().min(0).max(1).default(0),
			smoothing: z.number().min(0).max(1).default(0.3)
		}),
		run(context, { page_id, points, size, color, opacity, texture, smoothing }) {
			const page = findPage(context, page_id);
			return withSelection(context, page, [], () =>
				withBrush(context, { color, opacity, size, roughness: texture, smoothing }, () => {
					if (!context.editor.addPencilStroke(points.map(selectionPoint)))
						invalidAction('The stroke is outside the page');
					return { id: context.editor.selectedLayerIDs[0] };
				})
			);
		}
	}),
	imageAction({
		id: 'paint.fill',
		description:
			'Fill an area of the page with a colour, as a new layer: a rectangle, ellipse or polygon.',
		keywords: ['bucket fill', 'paint area', 'color region', 'flood fill'],
		args: z.strictObject({
			page_id: pageIDArg.optional(),
			area: areaArg,
			color: colorArg,
			opacity: z.number().min(0).max(1).default(1)
		}),
		run(context, { page_id, area, color, opacity }) {
			const page = findPage(context, page_id);
			const mask = areaMask(area, pageSize(context, page));
			if (!mask.some(Boolean)) invalidAction('The area is outside the page');
			return withSelection(context, page, [], () =>
				withBrush(context, { color, opacity }, () => {
					context.editor.addPaintFill(mask);
					return { id: context.editor.selectedLayerIDs[0] };
				})
			);
		}
	}),
	imageAction({
		id: 'paint.erase',
		description:
			'Erase part of a picture or painted layer: along points with a brush size, inside an area, or every pixel like the one at similar_to. All in page pixels. The original picture is kept; paint.restore brings it back.',
		keywords: ['eraser', 'magic wand', 'remove area', 'cut out', 'mask out', 'transparent'],
		args: z.strictObject({
			layer_id: layerIDArg,
			points: pointsArg.optional(),
			size: z.number().min(1).max(512).default(40),
			area: areaArg.optional(),
			similar_to: pointArg.optional(),
			tolerance: z.number().min(0).max(255).default(32),
			connected: z.boolean().default(true).describe('Only pixels that touch each other.')
		}),
		run(context, { layer_id, points, size, area, similar_to, tolerance, connected }) {
			if ([points, area, similar_to].filter(Boolean).length !== 1)
				invalidAction('paint.erase needs one of points, area or similar_to');
			const { page, layer } = erasable(context, layer_id);
			const pixels = layerPixels(layer);
			const { editor } = context;
			const width = Math.round(pixels.width);
			const height = Math.round(pixels.height);
			const before = editor.document;
			let mask: Uint8Array | undefined;
			if (area) {
				const outline = areaOutline(area, pageSize(context, page)).map(pixels.toLocal);
				mask = polygonPixelMask(width, height, outline);
			} else if (similar_to) {
				if (!layer.image) return invalidAction('similar_to works on pictures');
				const point = pixels.toLocal(selectionPoint(similar_to));
				if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height)
					invalidAction('similar_to is outside the picture');
				mask = context.slow(() => similarPixels(layer, point, tolerance, connected));
				if (!mask) return { id: layer.id };
			}
			withSelection(context, page, [layer.id], () => {
				if (mask) editor.addMagicErase(layer.id, width, height, mask);
				else
					editor.addEraseStroke(
						layer.id,
						pixels.width,
						pixels.height,
						points!.map((point) => pixels.toLocal(selectionPoint(point))),
						size / Math.max(0.01, pixels.scale)
					);
			});
			if (editor.document === before) invalidAction('Nothing of the layer is in that area');
			return { id: layer.id };
		}
	}),
	imageAction({
		id: 'paint.restore',
		description: 'Bring back everything that was erased from pictures.',
		keywords: ['unerase', 'bring back', 'undo erase', 'restore pixels'],
		args: z.strictObject({ layer_ids: layerIDsArg }),
		run(context, { layer_ids }) {
			const targets = editableLayers(context, layer_ids);
			for (const { page, layer } of targets)
				withSelection(context, page, [layer.id], () =>
					context.editor.restoreImageEraseMask(layer.id)
				);
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'layer.flatten',
		description:
			'Turn layers of one page into a single picture: one layer, several neighbouring layers, or the whole page with page true. The layers are replaced and text stays readable but cannot be edited any more.',
		keywords: ['merge layers', 'rasterize', 'bake', 'combine into image'],
		args: z.strictObject({
			layer_ids: layerIDsArg.optional(),
			page_id: pageIDArg.optional(),
			page: z.boolean().optional()
		}),
		run(context, { layer_ids, page_id, page: whole }) {
			const { editor, services } = context;
			if (!whole && !layer_ids) invalidAction('layer.flatten needs layer_ids or page true');
			const targets = whole ? [] : editableLayers(context, layer_ids!);
			const page = whole ? findPage(context, page_id) : samePage(targets, 'layer.flatten');
			const kind = whole ? 'flatten_page' : targets.length === 1 ? 'rasterize' : 'merge_selected';
			const document = openDocument(context);
			const plan = prepareRasterOperation(
				document,
				page.id,
				targets.map(({ layer }) => layer.id),
				kind,
				editor.id
			);
			if (!plan || !services)
				return invalidAction(
					'These layers cannot be flattened: they must be visible, unlocked, next to each other and use the normal blend mode'
				);
			const baked = context.slow(() =>
				bakeImageEditorLayers(
					plan,
					{
						workspaceID: editor.workspaceID,
						designID: editor.id,
						guestMode: services.guestMode,
						isCurrent: () => true
					},
					new AbortController().signal
				)
			);
			if (!baked) return { id: plan.anchorID };
			const committed =
				rasterPlanIsCurrent(plan, editor.document) &&
				withSelection(context, page, plan.sourceIDs, () =>
					editor.commitRasterOperation(plan, baked.mediaID, 'Flatten layers', baked.bounds)
				);
			if (!committed) invalidAction(m.image_editor_raster_stale());
			return { id: editor.selectedLayerIDs[0], media_id: baked.mediaID };
		}
	})
];
