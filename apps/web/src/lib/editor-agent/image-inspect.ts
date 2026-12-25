/* What an agent reads about an open design: one line per layer, or full layers. */
import { imageEditorPageBackground } from '#lib/image-editor/document.ts';
import { imageEditorPageDimensions } from '#lib/image-editor/page-dimensions.ts';
import type {
	ImageEditorDocument,
	ImageEditorLayer,
	ImageEditorPage
} from '#lib/image-editor/types.ts';
import { transformBounds, type Box } from '#lib/image-editor/actions/layout.ts';
import { effectivelyLocked } from '#lib/image-editor/actions/targets.ts';

const LONGEST_TEXT = 120;

function backgroundText(page: ImageEditorPage): string {
	const background = imageEditorPageBackground(page);
	if (background.type === 'solid') return background.color ?? page.background_color;
	if (background.type === 'gradient')
		return `gradient ${background.gradient?.stops.map((stop) => stop.color).join(' to ')}`;
	return background.type === 'image' ? `picture ${background.image?.media_id}` : 'transparent';
}

function look(layer: ImageEditorLayer): string[] {
	const { text, shape, image, paint } = layer;
	if (text) {
		const words = text.text.replaceAll(/\s+/g, ' ').trim();
		return [
			JSON.stringify(words.length > LONGEST_TEXT ? `${words.slice(0, LONGEST_TEXT)}…` : words),
			`${text.font_family} ${text.font_weight} ${Math.round(text.font_size)}px`,
			text.color,
			text.align
		];
	}
	if (shape)
		return [
			shape.kind,
			shape.fill,
			...(shape.stroke_width ? [`outline ${shape.stroke} ${shape.stroke_width}px`] : [])
		];
	if (image)
		return [
			`media ${image.media_id}`,
			image.fit,
			...(image.crop.width < 1 || image.crop.height < 1 ? ['cropped'] : []),
			...(image.animation ? ['animated'] : [])
		];
	if (!paint) return [];
	return [
		paint.gradient?.stops.map((stop) => stop.color).join(' to ') ?? `${paint.kind} ${paint.color}`
	];
}

function covers(upper: Box, lower: Box): boolean {
	const width = Math.min(upper.x + upper.width, lower.x + lower.width) - Math.max(upper.x, lower.x);
	const height =
		Math.min(upper.y + upper.height, lower.y + lower.height) - Math.max(upper.y, lower.y);
	return width > 1 && height > 1;
}

function layerLine(page: ImageEditorPage, layer: ImageEditorLayer, index: number): string {
	const box = transformBounds(layer.transform);
	// Layers are stored from back to front, so whatever comes earlier is underneath.
	const under = page.layers
		.slice(0, index)
		.filter(
			(other) =>
				other.type !== 'group' && other.visible && covers(box, transformBounds(other.transform))
		)
		.map((other) => other.name);
	const parent = page.layers.find((other) => other.id === layer.parent_id);
	return [
		`${layer.id} "${layer.name}" ${layer.type}`,
		`at ${Math.round(box.x)},${Math.round(box.y)} size ${Math.round(box.width)}x${Math.round(box.height)}`,
		...(layer.transform.rotation ? [`rotated ${Math.round(layer.transform.rotation)}`] : []),
		...look(layer),
		...(layer.opacity < 1 ? [`opacity ${Number(layer.opacity.toFixed(2))}`] : []),
		...(layer.visible ? [] : ['hidden']),
		...(effectivelyLocked(layer.id, page.layers) ? ['locked'] : []),
		...(parent ? [`in "${parent.name}"`] : []),
		...(under.length && layer.type !== 'group'
			? [`over ${under.map((name) => `"${name}"`).join(', ')}`]
			: [])
	].join(' | ');
}

interface CompactImagePage {
	id: string;
	name: string;
	size: string;
	background: string;
	/** Back to front. */
	layers: string[];
}

export function compactImagePages(
	document: ImageEditorDocument,
	pages: readonly ImageEditorPage[]
): CompactImagePage[] {
	return pages.map((page) => {
		const { width, height } = imageEditorPageDimensions(document, page);
		return {
			id: page.id,
			name: page.name,
			size: `${width}x${height}`,
			background: backgroundText(page),
			layers: page.layers.map((layer, index) => layerLine(page, layer, index))
		};
	});
}
