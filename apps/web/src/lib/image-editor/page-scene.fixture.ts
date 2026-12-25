import { defaultImageAdjustments, defaultTransform } from './document';
import { registerLocalImageEditorMedia } from './local-media-url';
import type {
	ImageEditorDocument,
	ImageEditorGradientValue,
	ImageEditorLayer,
	ImageEditorPage
} from './types';

const PHOTO_ID = 'local_media_scene_photo';
const LARGE_PHOTO_ID = 'local_media_scene_large';

function photoBlob(width: number, height: number): Promise<Blob> {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d')!;
	const sky = context.createLinearGradient(0, 0, width, height);
	sky.addColorStop(0, '#0f172a');
	sky.addColorStop(0.5, '#e07a3f');
	sky.addColorStop(1, '#fde68a');
	context.fillStyle = sky;
	context.fillRect(0, 0, width, height);
	context.fillStyle = '#ffffff';
	context.beginPath();
	context.arc(width * 0.7, height * 0.3, height * 0.12, 0, Math.PI * 2);
	context.fill();
	context.fillStyle = '#166534cc';
	context.fillRect(width * 0.1, height * 0.6, width * 0.35, height * 0.3);
	context.clearRect(width * 0.8, height * 0.8, width * 0.2, height * 0.2);
	return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob!), 'image/png'));
}

/** Registers a 600 x 400 photo and a 3000 x 2000 one, which is large enough to load reduced. */
export async function registerScenePhotos(): Promise<void> {
	registerLocalImageEditorMedia(PHOTO_ID, await photoBlob(600, 400));
	registerLocalImageEditorMedia(LARGE_PHOTO_ID, await photoBlob(3000, 2000));
}

export interface Scene {
	document: ImageEditorDocument;
	page: ImageEditorPage;
}

export function sceneLayer(
	id: string,
	layer: Partial<ImageEditorLayer> & Pick<ImageEditorLayer, 'type'>,
	box: [x: number, y: number, width: number, height: number] = [40, 40, 200, 140]
): ImageEditorLayer {
	const [x, y, width, height] = box;
	return {
		id,
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		transform: defaultTransform(width, height, x, y),
		...layer
	};
}

export function vectorValue(
	shape: Partial<NonNullable<ImageEditorLayer['shape']>> = {}
): NonNullable<ImageEditorLayer['shape']> {
	return {
		kind: 'rounded_rectangle',
		fill: '#38bdf8',
		stroke: '#0369a1',
		stroke_width: 2,
		radius: 18,
		...shape
	};
}

export function photoValue(
	image: Partial<NonNullable<ImageEditorLayer['image']>> = {},
	large = false
): NonNullable<ImageEditorLayer['image']> {
	return {
		media_id: large ? LARGE_PHOTO_ID : PHOTO_ID,
		source_width: large ? 3000 : 600,
		source_height: large ? 2000 : 400,
		fit: 'cover',
		crop: { x: 0, y: 0, width: 1, height: 1 },
		adjustments: defaultImageAdjustments(),
		...image
	};
}

export function textValue(
	text: Partial<NonNullable<ImageEditorLayer['text']>> = {}
): NonNullable<ImageEditorLayer['text']> {
	return {
		text: 'Launch day',
		font_family: 'sans-serif',
		font_weight: 700,
		font_style: 'normal',
		font_size: 34,
		color: '#111827',
		align: 'left',
		line_height: 1.2,
		letter_spacing: 0,
		stroke_color: '#00000000',
		stroke_width: 0,
		highlight_color: '#00000000',
		shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 },
		...text
	};
}

function gradient(type: ImageEditorGradientValue['type']): ImageEditorGradientValue {
	return {
		type,
		start: { x: 20, y: 10 },
		end: { x: 170, y: 120 },
		reverse: false,
		stops: [
			{ offset: 0, color: '#f97316' },
			{ offset: 0.6, color: '#a855f7' },
			{ offset: 1, color: '#0ea5e9' }
		]
	};
}

function spans(width: number, from: number, to: number) {
	return Array.from({ length: to - from }, (_, index) => ({
		x: 10 + (index % 7),
		y: from + index,
		width: width - 30
	}));
}

const paintBox = { source_width: 200, source_height: 140 };
const rotated = (degrees: number) => ({ ...defaultTransform(180, 110, 60, 50), rotation: degrees });
const shadow = { color: '#0f172a', opacity: 0.6, blur: 14, angle: 45, distance: 12 };
const stroke = { color: '#dc2626', opacity: 0.9, width: 6 };

function eraseMask(width: number, height: number): NonNullable<ImageEditorLayer['erase_mask']> {
	return {
		source_width: width,
		source_height: height,
		spans: spans(width / 2, 10, 40),
		strokes: [
			{
				size: 24,
				points: [
					{ x: width * 0.6, y: height * 0.2 },
					{ x: width * 0.8, y: height * 0.7 }
				]
			},
			{ size: 30, points: [{ x: width * 0.3, y: height * 0.8 }] }
		]
	};
}

/** One small page for every kind of thing a page can draw. */
export function sceneLayers() {
	const legacy = {
		...defaultImageAdjustments(),
		brightness: 0.1,
		contrast: 0.2,
		saturation: 0.3,
		temperature: 0.4,
		highlights: -0.2,
		vibrance: 0.2,
		hue: 0.05
	};
	const graded = { ...legacy, exposure: 0.1, shadows: 0.3, tint: -0.2 };
	const wideCrop = { x: 0.2, y: 0.1, width: 0.7, height: 0.8 };
	const photo = (image: Parameters<typeof photoValue>[0], rest: Partial<ImageEditorLayer> = {}) => [
		sceneLayer('photo', { type: 'image', image: photoValue(image), ...rest })
	];
	return {
		'shapes and lines': [
			sceneLayer(
				'a',
				{ type: 'shape', shape: vectorValue({ kind: 'rectangle' }) },
				[10, 10, 90, 60]
			),
			sceneLayer('b', { type: 'shape', shape: vectorValue({ kind: 'ellipse' }), opacity: 0.6 }),
			sceneLayer(
				'c',
				{ type: 'shape', shape: vectorValue({ kind: 'line', stroke_width: 5 }) },
				[20, 180, 240, 1]
			),
			sceneLayer('d', { type: 'shape', shape: vectorValue(), transform: rotated(27) })
		],
		'shadow and strokes': (['inside', 'center', 'outside'] as const).map((position, index) =>
			sceneLayer(
				position,
				{
					type: 'shape',
					shape: vectorValue(),
					opacity: 0.8,
					transform: { ...defaultTransform(80, 70, 20 + index * 90, 60), rotation: index * 20 },
					effects: {
						blend_mode: 'normal',
						drop_shadow: shadow,
						inner_shadow: { ...shadow, blur: 8, distance: 4 },
						stroke: { ...stroke, position }
					}
				},
				[0, 0, 1, 1]
			)
		),
		'blend modes': (
			['multiply', 'screen', 'overlay', 'darken', 'lighten', 'soft_light'] as const
		).flatMap((blend_mode, index) => [
			sceneLayer(`base-${index}`, { type: 'image', image: photoValue() }, [
				(index % 3) * 90,
				Math.floor(index / 3) * 100,
				80,
				90
			]),
			sceneLayer(
				blend_mode,
				{
					type: 'shape',
					shape: vectorValue({ kind: 'ellipse', fill: '#f97316' }),
					opacity: 0.7,
					effects: { blend_mode, drop_shadow: shadow }
				},
				[(index % 3) * 90 + 10, Math.floor(index / 3) * 100 + 10, 60, 60]
			)
		]),
		masks: (['rectangle', 'rounded_rectangle', 'circle', 'ellipse', 'diamond'] as const).map(
			(shape, index) =>
				sceneLayer(
					shape,
					{
						type: 'image',
						image: photoValue(),
						mask: { shape, inset: 4, radius: 16 },
						effects: { blend_mode: 'normal', inner_shadow: shadow, drop_shadow: shadow }
					},
					[(index % 3) * 92 + 8, Math.floor(index / 3) * 100 + 8, 80, 80]
				)
		),
		'erased photo': photo(
			{},
			{
				erase_mask: eraseMask(600, 400),
				mask: { shape: 'rounded_rectangle', inset: 6, radius: 20 },
				effects: {
					blend_mode: 'normal',
					stroke: { ...stroke, position: 'outside' },
					drop_shadow: shadow
				}
			}
		),
		'cropped and turned photo': photo(
			{ crop: { x: 0.1, y: 0.2, width: 0.6, height: 0.5 } },
			{ transform: { ...rotated(-18), flip_x: true }, opacity: 0.85 }
		),
		'contained photo': photo({ fit: 'contain' }),
		'legacy adjustments': photo({ adjustments: legacy }),
		'legacy blur': photo({ adjustments: { ...legacy, blur: 0.15 } }),
		'color grade': photo({ adjustments: graded, color_grade_version: 1 }),
		'color grade, crop and blur': photo({
			adjustments: { ...graded, blur: 0.1 },
			color_grade_version: 1,
			crop: wideCrop
		}),
		'lens effect': photo({
			lens_effect: { kind: 'flare', amount: 0.7, threshold: 0.6, size: 0.5, angle: 30, blades: 6 }
		}),
		'large photo': [
			sceneLayer('large', {
				type: 'image',
				image: photoValue({ adjustments: graded, color_grade_version: 1 }, true),
				effects: { blend_mode: 'normal', drop_shadow: shadow }
			})
		],
		'large photo, strong blur': [
			sceneLayer('large', {
				type: 'image',
				image: photoValue(
					{
						adjustments: { ...graded, blur: 0.9 },
						color_grade_version: 1,
						crop: wideCrop
					},
					true
				)
			})
		],
		painting: [
			sceneLayer('brush', {
				type: 'paint',
				transform: rotated(-12),
				paint: {
					kind: 'stroke',
					color: '#a855f7',
					size: 22,
					opacity: 0.7,
					...paintBox,
					points: [
						{ x: 20, y: 30 },
						{ x: 90, y: 100 },
						{ x: 170, y: 40 }
					],
					spans: []
				},
				effects: { blend_mode: 'normal', drop_shadow: shadow }
			}),
			sceneLayer(
				'fill',
				{
					type: 'paint',
					paint: {
						kind: 'fill',
						color: '#16a34a',
						size: 1,
						opacity: 0.8,
						...paintBox,
						points: [],
						spans: spans(200, 10, 120)
					},
					erase_mask: eraseMask(200, 140)
				},
				[120, 100, 150, 90]
			)
		],
		'gradient fills': (['linear', 'radial', 'angle', 'reflected', 'diamond'] as const).map(
			(type, index) =>
				sceneLayer(
					type,
					{
						type: 'paint',
						paint: {
							kind: 'gradient',
							color: '#000000',
							size: 1,
							opacity: 0.9,
							...paintBox,
							points: [],
							spans: spans(200, 5, 130),
							gradient: gradient(type)
						}
					},
					[(index % 3) * 90 + 5, Math.floor(index / 3) * 100 + 5, 85, 90]
				)
		),
		'styled text': [
			sceneLayer('runs', {
				type: 'text',
				text: textValue({
					text: 'Big launch today',
					align: 'center',
					underline: true,
					stroke_color: '#f97316',
					stroke_width: 1,
					highlight_color: '#fde68a',
					shadow: { color: '#00000088', blur: 4, offset_x: 3, offset_y: 3 },
					runs: [{ start: 4, end: 10, color: '#dc2626', font_style: 'italic' }]
				}),
				effects: { blend_mode: 'normal', stroke: { ...stroke, width: 3, position: 'outside' } }
			}),
			sceneLayer(
				'rtl',
				{
					type: 'text',
					text: textValue({ text: 'مرحبا بالعالم 2026', align: 'right', font_size: 26 }),
					opacity: 0.8
				},
				[60, 150, 200, 40]
			)
		],
		'curved text': [
			sceneLayer('curve', {
				type: 'text',
				text: textValue({
					text: 'Around the bend',
					font_size: 22,
					curve: { type: 'arc_up', strength: 60, offset: 0, reverse: false }
				}),
				effects: { blend_mode: 'normal', drop_shadow: shadow }
			})
		]
	};
}

export function scenePage(layers: ImageEditorLayer[], page: Partial<ImageEditorPage> = {}): Scene {
	const drawn: ImageEditorPage = {
		id: 'scene',
		name: 'Scene',
		background_color: '#f8fafc',
		background: { type: 'solid', color: '#f8fafc', opacity: 1 },
		layers,
		...page
	};
	return {
		page: drawn,
		document: {
			schema_version: 2,
			title: 'Scene',
			preset_key: 'custom',
			width_px: 280,
			height_px: 210,
			brand_kit_revision: 0,
			export_defaults: { format: 'png', quality: 0.92, matte_color: '#ffffff' },
			pages: [drawn]
		}
	};
}

/** Every scene by name: the layers above, and one shape on every kind of page background. */
export function allScenes(): Map<string, Scene> {
	const scenes = new Map<string, Scene>();
	for (const [name, layers] of Object.entries(sceneLayers())) scenes.set(name, scenePage(layers));
	const addPage = (name: string, page: Partial<ImageEditorPage>) => {
		const layers = [sceneLayer('front', { type: 'shape', shape: vectorValue() })];
		scenes.set(`${name} page`, scenePage(layers, page));
	};
	for (const type of ['linear', 'radial', 'angle', 'reflected', 'diamond'] as const)
		addPage(type, { background: { type: 'gradient', opacity: 0.9, gradient: gradient(type) } });
	addPage('photo', {
		background: { type: 'image', opacity: 0.8, image: { media_id: PHOTO_ID, fit: 'cover' } }
	});
	addPage('transparent', { background: { type: 'transparent', opacity: 1 } });
	addPage('graded', {
		color_grade_version: 1,
		color_grade: { ...defaultImageAdjustments(), contrast: 0.3, temperature: 0.5 }
	});
	return scenes;
}

/** How far apart two canvases of one size are, on a scale of 255. */
export function canvasDifference(a: HTMLCanvasElement, b: HTMLCanvasElement) {
	if (a.width !== b.width || a.height !== b.height)
		throw new Error(`Sizes differ: ${a.width}x${a.height} and ${b.width}x${b.height}.`);
	const left = a.getContext('2d')!.getImageData(0, 0, a.width, a.height).data;
	const right = b.getContext('2d')!.getImageData(0, 0, b.width, b.height).data;
	let max = 0;
	let total = 0;
	let changed = 0;
	for (let index = 0; index < left.length; index++) {
		const difference = Math.abs(left[index] - right[index]);
		max = Math.max(max, difference);
		total += difference;
		if (difference) changed += 1;
	}
	return { max, mean: total / left.length, changed };
}

/**
 * Channels of `a` that no pixel of `b` right there or next to it explains. Smoothing an edge moves
 * it by up to a pixel, so those do not count.
 */
export function strayChannels(a: HTMLCanvasElement, b: HTMLCanvasElement, tolerance = 6): number {
	const { width, height } = a;
	const left = a.getContext('2d')!.getImageData(0, 0, width, height).data;
	const right = b.getContext('2d')!.getImageData(0, 0, width, height).data;
	let strays = 0;
	for (let index = 0; index < left.length; index++) {
		if (Math.abs(left[index] - right[index]) <= tolerance) continue;
		const x = (index >> 2) % width;
		const y = Math.floor((index >> 2) / width);
		let low = 255;
		let high = 0;
		for (let nearY = Math.max(0, y - 1); nearY <= Math.min(height - 1, y + 1); nearY++)
			for (let nearX = Math.max(0, x - 1); nearX <= Math.min(width - 1, x + 1); nearX++) {
				const value = right[(nearY * width + nearX) * 4 + (index & 3)];
				low = Math.min(low, value);
				high = Math.max(high, value);
			}
		if (left[index] < low - tolerance || left[index] > high + tolerance) strays += 1;
	}
	return strays;
}
