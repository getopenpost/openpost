import { imageEditorPageDimensions } from './page-dimensions';
import { LayerTree } from './layer-tree';
import type { ImageEditorDocument, ImageEditorLayer, ImageEditorPage } from './types';

/**
 * Gives pages the look of another page and keeps their words, pictures and layout. Layers have no
 * roles, so the largest text takes the look of the largest text, the next one the next, and shapes
 * pair up by size in the same way. `source` is the saved document, because its values are shared.
 */
export function copyImageEditorPageStyle(
	source: ImageEditorDocument,
	draft: ImageEditorDocument,
	fromID: string,
	toIDs: readonly string[]
): void {
	const from = source.pages.find((page) => page.id === fromID);
	if (!from) return;
	const fromWidth = imageEditorPageDimensions(source, from).width;
	const texts = byTextSize(from);
	const figures = byArea(from);
	for (const page of draft.pages) {
		if (page.id === fromID || !toIDs.includes(page.id)) continue;
		page.background_color = from.background_color;
		page.background = from.background;
		page.color_grade = from.color_grade;
		page.color_grade_version = from.color_grade_version;
		const scale = imageEditorPageDimensions(draft, page).width / Math.max(1, fromWidth);
		const tree = new LayerTree(page.layers);
		const open = (layer: ImageEditorLayer) => !tree.isLocked(layer);
		for (const [rank, layer] of byTextSize(page).entries())
			if (open(layer)) styleText(layer, texts[Math.min(rank, texts.length - 1)], scale);
		for (const [rank, layer] of byArea(page).entries())
			if (open(layer)) styleFigure(layer, figures[Math.min(rank, figures.length - 1)], scale);
	}
}

function styleText(layer: ImageEditorLayer, from: ImageEditorLayer | undefined, scale: number) {
	if (!layer.text || !from?.text) return;
	const { text: _words, runs, curve: _curve, ...look } = from.text;
	const emphasis = runs?.find((run) => run.color)?.color;
	layer.text = {
		...layer.text,
		...look,
		font_asset_id: look.font_asset_id,
		highlight_color: look.highlight_color,
		stroke_color: look.stroke_color,
		font_size: look.font_size * scale,
		letter_spacing: look.letter_spacing * scale,
		stroke_width: look.stroke_width * scale,
		// A word that stood out still stands out, in the colour the other page uses for that.
		runs: layer.text.runs?.map((run) => ({ ...run, color: run.color && emphasis }))
	};
	copyLook(layer, from);
}

function styleFigure(layer: ImageEditorLayer, from: ImageEditorLayer | undefined, scale: number) {
	if (!layer.shape || !from?.shape) return;
	const { kind: _kind, radius, stroke_width, ...look } = from.shape;
	layer.shape = { ...layer.shape, ...look, stroke_width: stroke_width * scale };
	if (layer.shape.kind === from.shape.kind) layer.shape.radius = radius * scale;
	copyLook(layer, from);
}

function copyLook(layer: ImageEditorLayer, from: ImageEditorLayer): void {
	layer.opacity = from.opacity;
	layer.effects = from.effects;
}

function byTextSize(page: ImageEditorPage): ImageEditorLayer[] {
	return page.layers
		.filter((layer) => layer.text && layer.visible)
		.sort((left, right) => right.text!.font_size - left.text!.font_size);
}

function byArea(page: ImageEditorPage): ImageEditorLayer[] {
	const area = ({ transform }: ImageEditorLayer) => transform.width * transform.height;
	return page.layers
		.filter((layer) => layer.shape && layer.visible)
		.sort((left, right) => area(right) - area(left));
}
