/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Action results are open JSON records for the MCP reply; arguments are parsed by each action's schema. */
/*
 * design.check: what a careful person would notice before posting. The rules read
 * the document; only contrast on pictures needs pixels, which the caller renders.
 */
import { m } from '#lib/paraglide/messages.js';
import { contrast } from '../brand-apply';
import { imageEditorPageBackground } from '../document';
import { computeImageGeometry } from '../image-geometry';
import { imageEditorPageDimensions } from '../page-dimensions';
import type {
	ImageEditorDocument,
	ImageEditorLayer,
	ImageEditorPage,
	ImageEditorTextValue
} from '../types';
import { contentArea, phoneMinimumFontSize, transformBounds, type Box, type Size } from './layout';
import { effectivelyLocked } from './targets';
import type { TextMeasurer } from './types';

type DesignCheckCode =
	| 'outside_page'
	| 'outside_safe_area'
	| 'small_text'
	| 'low_contrast'
	| 'overlapping_text'
	| 'missing_font'
	| 'stretched_picture'
	| 'low_resolution'
	| 'uneven_margins';

export interface DesignCheck {
	code: DesignCheckCode;
	page_id: string;
	layer_ids: string[];
	message: string;
	/** An action that repairs this without side effects, when there is one. */
	fix?: { kind: string; args: Record<string, unknown> };
}

/** A page without its text, at any scale. */
export interface Backdrop extends Size {
	data: Uint8ClampedArray;
}

interface DesignCheckOptions {
	pageIDs?: string[];
	signal?: AbortSignal;
	measure: TextMeasurer;
	fontMissing: (text: ImageEditorTextValue) => boolean;
	/** Draws a page that has no text left. Null means the pixels are not available. */
	backdrop: (
		document: ImageEditorDocument,
		page: ImageEditorPage,
		signal?: AbortSignal
	) => Promise<Backdrop | null>;
}

interface TextBox {
	layer: ImageEditorLayer;
	text: ImageEditorTextValue;
	box: Box;
	locked: boolean;
}

/** Stories and Reels keep their name bar and buttons over these parts of a tall page. */
const STORY_TOP = 0.13;
const STORY_BOTTOM = 0.17;
const EDGE_SHARE = 0.025;
/** Text at least this share of the page width is a headline, which needs less contrast. */
const HEADLINE_SHARE = 0.05;

function visibleLayers(page: ImageEditorPage): ImageEditorLayer[] {
	const byID = new Map(page.layers.map((layer) => [layer.id, layer]));
	return page.layers.filter((layer) => {
		let current: ImageEditorLayer | undefined = layer;
		const visited = new Set<string>();
		while (current && !visited.has(current.id)) {
			if (!current.visible || current.opacity === 0) return false;
			visited.add(current.id);
			current = current.parent_id ? byID.get(current.parent_id) : undefined;
		}
		return layer.type !== 'group';
	});
}

function textBox(layer: ImageEditorLayer, measure: TextMeasurer, locked: boolean): TextBox {
	const text = layer.text!;
	const curved = text.curve && text.curve.type !== 'none';
	const measured = curved ? null : measure(text, layer.transform.width);
	// The words count, not the box: a wide centred box may reach past the margins while its text does not.
	const share = text.align === 'left' ? 0 : text.align === 'right' ? 1 : 0.5;
	const transform = measured
		? {
				...layer.transform,
				...(layer.transform.rotation === 0 && {
					x: layer.transform.x + (measured.width - measured.ink) * share
				}),
				width: layer.transform.rotation === 0 ? measured.ink : measured.width,
				height: measured.height
			}
		: layer.transform;
	return { layer, text, box: transformBounds(transform), locked };
}

function overlap(left: Box, right: Box): number {
	const width = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
	const height = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
	return width > 0 && height > 0 ? width * height : 0;
}

/** How far a box must move to be inside an area, or null when it is larger. */
function moveInside(box: Box, area: Box): { x: number; y: number } | null {
	if (box.width > area.width + 1 || box.height > area.height + 1) return null;
	const right = area.x + area.width - box.width;
	const bottom = area.y + area.height - box.height;
	return {
		x: Math.round(Math.min(Math.max(box.x, area.x), Math.max(area.x, right)) - box.x),
		y: Math.round(Math.min(Math.max(box.y, area.y), Math.max(area.y, bottom)) - box.y)
	};
}

function moveFix(entry: TextBox, move: { x: number; y: number } | null, others: TextBox[]) {
	if (!move || entry.locked) return undefined;
	const moved = { ...entry.box, x: entry.box.x + move.x, y: entry.box.y + move.y };
	// Moving one text onto another only trades one problem for the next.
	if (
		others.some(
			(other) => other !== entry && overlap(other.box, moved) > overlap(other.box, entry.box)
		)
	)
		return undefined;
	return {
		kind: 'layer.transform',
		args: {
			layer_ids: [entry.layer.id],
			...(move.x && { move_x: move.x }),
			...(move.y && { move_y: move.y })
		}
	};
}

function safeArea(page: Size): Box {
	const side = Math.round(Math.min(page.width, page.height) * EDGE_SHARE);
	const story = page.height / page.width > 1.6;
	const top = story ? page.height * STORY_TOP : side;
	const bottom = story ? page.height * STORY_BOTTOM : side;
	return { x: side, y: top, width: page.width - side * 2, height: page.height - top - bottom };
}

function checkPlace(entry: TextBox, page: Size, others: TextBox[]) {
	const { box, layer } = entry;
	const outside =
		box.x < -2 ||
		box.y < -2 ||
		box.x + box.width > page.width + 2 ||
		box.y + box.height > page.height + 2;
	if (outside)
		return {
			code: 'outside_page' as const,
			layer_ids: [layer.id],
			message: m.image_editor_check_outside_page({ name: layer.name }),
			fix: moveFix(
				entry,
				moveInside(box, safeArea(page)) ?? moveInside(box, contentArea(page, 0)),
				others
			)
		};
	const move = moveInside(box, safeArea(page));
	if (move && Math.abs(move.x) < 2 && Math.abs(move.y) < 2) return null;
	return {
		code: 'outside_safe_area' as const,
		layer_ids: [layer.id],
		message: m.image_editor_check_safe_area({ name: layer.name }),
		fix: moveFix(entry, move, others)
	};
}

function checkSize(entry: TextBox, page: Size, others: TextBox[], measure: TextMeasurer) {
	const minimum = phoneMinimumFontSize(page);
	const { layer, text, box } = entry;
	if (text.font_size >= minimum) return null;
	const grown = { ...text, font_size: minimum };
	const measured = measure(grown, layer.transform.width);
	const next = { ...box, width: Math.max(box.width, measured.ink), height: measured.height };
	const area = contentArea(page, 0);
	const safe =
		!entry.locked &&
		moveInside(next, area)?.x === 0 &&
		moveInside(next, area)?.y === 0 &&
		others.every((other) => other === entry || overlap(other.box, next) <= overlap(other.box, box));
	return {
		code: 'small_text' as const,
		layer_ids: [layer.id],
		message: m.image_editor_check_small_text({ name: layer.name }),
		fix: safe ? { kind: 'text.style', args: { layer_ids: [layer.id], size: minimum } } : undefined
	};
}

/** The contrast that a fifth of the background behind the text falls under. */
function contrastBehind(
	color: string,
	box: Box,
	page: Size,
	backdrop: Backdrop
): { ratio: number; light: number; dark: number } | null {
	const scaleX = backdrop.width / page.width;
	const scaleY = backdrop.height / page.height;
	const left = Math.max(0, Math.floor(box.x * scaleX));
	const top = Math.max(0, Math.floor(box.y * scaleY));
	const right = Math.min(backdrop.width, Math.ceil((box.x + box.width) * scaleX));
	const bottom = Math.min(backdrop.height, Math.ceil((box.y + box.height) * scaleY));
	if (right <= left || bottom <= top) return null;
	const stepX = Math.max(1, Math.floor((right - left) / 24));
	const stepY = Math.max(1, Math.floor((bottom - top) / 16));
	const pixels: string[] = [];
	for (let y = top; y < bottom; y += stepY)
		for (let x = left; x < right; x += stepX) {
			const offset = (y * backdrop.width + x) * 4;
			const alpha = (backdrop.data[offset + 3] ?? 255) / 255;
			pixels.push(
				`#${[0, 1, 2]
					.map((channel) =>
						// A transparent page is shown on white.
						Math.round((backdrop.data[offset + channel] ?? 255) * alpha + 255 * (1 - alpha))
							.toString(16)
							.padStart(2, '0')
					)
					.join('')}`
			);
		}
	const low = (ink: string) => {
		const ratios = pixels.map((pixel) => contrast(ink, pixel)).toSorted((a, b) => a - b);
		return ratios[Math.floor(ratios.length * 0.2)] ?? 21;
	};
	return { ratio: low(color.slice(0, 7)), light: low('#ffffff'), dark: low('#111827') };
}

async function checkContrast(
	document: ImageEditorDocument,
	page: ImageEditorPage,
	size: Size,
	texts: TextBox[],
	layers: ImageEditorLayer[],
	options: DesignCheckOptions
): Promise<Omit<DesignCheck, 'page_id'>[]> {
	const background = imageEditorPageBackground(page);
	const plain = background.type === 'solid' && background.opacity === 1 && !page.color_grade;
	const needsPixels =
		!plain ||
		texts.some(({ box }) =>
			layers.some((layer) => !layer.text && overlap(transformBounds(layer.transform), box) > 0)
		);
	let backdrop: Backdrop | null = null;
	if (needsPixels) {
		if (options.signal?.aborted) return [];
		const bare: ImageEditorPage = {
			...page,
			layers: page.layers.filter((layer) => !layer.text)
		};
		const copy: ImageEditorDocument = {
			...document,
			pages: document.pages.map((entry) => (entry.id === page.id ? bare : entry))
		};
		backdrop = await options.backdrop(copy, bare, options.signal);
		if (options.signal?.aborted || !backdrop) return [];
	}
	return texts.flatMap((entry) => {
		const { layer, text, box } = entry;
		// Words over their own highlight or outline are readable by design.
		if (text.stroke_width > 0) return [];
		const required = text.font_size >= size.width * HEADLINE_SHARE ? 3 : 4.5;
		const solid = text.highlight_color ?? (backdrop ? null : (background.color ?? '#ffffff'));
		const found = solid
			? {
					ratio: contrast(text.color.slice(0, 7), solid.slice(0, 7)),
					light: contrast('#ffffff', solid.slice(0, 7)),
					dark: contrast('#111827', solid.slice(0, 7))
				}
			: contrastBehind(text.color, box, size, backdrop!);
		if (!found || found.ratio >= required) return [];
		const better = found.light >= found.dark ? '#ffffff' : '#111827';
		const best = Math.max(found.light, found.dark);
		return [
			{
				code: 'low_contrast' as const,
				layer_ids: [layer.id],
				message: m.image_editor_check_low_contrast({ name: layer.name }),
				fix: entry.locked
					? undefined
					: best >= required
						? { kind: 'text.style', args: { layer_ids: [layer.id], color: better } }
						: {
								kind: 'text.style',
								args: { layer_ids: [layer.id], color: '#ffffff', highlight: '#111827' }
							}
			}
		];
	});
}

function checkOverlaps(texts: TextBox[], page: Size): Omit<DesignCheck, 'page_id'>[] {
	const found: Omit<DesignCheck, 'page_id'>[] = [];
	for (const [index, first] of texts.entries())
		for (const second of texts.slice(index + 1)) {
			const shared = overlap(first.box, second.box);
			const smaller = Math.min(
				first.box.width * first.box.height,
				second.box.width * second.box.height
			);
			if (shared < smaller * 0.06) continue;
			const [upper, lower] = first.box.y <= second.box.y ? [first, second] : [second, first];
			const down = {
				x: 0,
				y: Math.ceil(upper.box.y + upper.box.height + page.height * 0.015 - lower.box.y)
			};
			const moved = { ...lower.box, y: lower.box.y + down.y };
			const room = moveInside(moved, safeArea(page));
			found.push({
				code: 'overlapping_text',
				layer_ids: [upper.layer.id, lower.layer.id],
				message: m.image_editor_check_overlap({
					first: upper.layer.name,
					second: lower.layer.name
				}),
				fix: room?.x === 0 && room.y === 0 ? moveFix(lower, down, texts) : undefined
			});
		}
	return found;
}

function checkPicture(layer: ImageEditorLayer, locked: boolean): Omit<DesignCheck, 'page_id'>[] {
	const image = layer.image!;
	if (image.intrinsic_pending) return [];
	const geometry = computeImageGeometry(layer, image.source_width, image.source_height);
	const stretch = geometry.scaleX / geometry.scaleY;
	const found: Omit<DesignCheck, 'page_id'>[] = [];
	if (stretch > 1.04 || stretch < 1 / 1.04)
		found.push({
			code: 'stretched_picture',
			layer_ids: [layer.id],
			message: m.image_editor_check_stretched({ name: layer.name }),
			fix: locked ? undefined : { kind: 'image.fit', args: { layer_ids: [layer.id], fit: 'fill' } }
		});
	if (Math.min(geometry.scaleX, geometry.scaleY) > 1.6)
		found.push({
			code: 'low_resolution',
			layer_ids: [layer.id],
			message: m.image_editor_check_low_resolution({ name: layer.name })
		});
	return found;
}

/** Left edges that were meant to line up but miss by a few pixels. */
function checkMargins(texts: TextBox[], page: Size): Omit<DesignCheck, 'page_id'>[] {
	const near = page.width * 0.015;
	const straight = texts.filter(
		({ layer, text }) => layer.transform.rotation === 0 && text.align === 'left' && !layer.parent_id
	);
	const edges = new Map<number, number>();
	for (const { box } of straight) {
		const edge = Math.round(box.x);
		edges.set(edge, (edges.get(edge) ?? 0) + 1);
	}
	const reported = new Set<string>();
	return straight.flatMap((entry) => {
		const edge = Math.round(entry.box.x);
		const [target] = [...edges]
			.filter(([other, count]) => {
				const distance = Math.abs(other - edge);
				return (
					distance >= 2 &&
					distance <= near &&
					(count > edges.get(edge)! || (count === edges.get(edge) && other < edge))
				);
			})
			.toSorted((left, right) => right[1] - left[1]);
		if (!target || reported.has(entry.layer.id)) return [];
		reported.add(entry.layer.id);
		return [
			{
				code: 'uneven_margins' as const,
				layer_ids: [entry.layer.id],
				message: m.image_editor_check_uneven({ name: entry.layer.name }),
				fix: moveFix(entry, { x: target[0] - edge, y: 0 }, texts)
			}
		];
	});
}

export async function checkImageDesign(
	document: ImageEditorDocument,
	options: DesignCheckOptions
): Promise<DesignCheck[]> {
	const checks: DesignCheck[] = [];
	for (const page of document.pages) {
		if (options.signal?.aborted) break;
		if (options.pageIDs && !options.pageIDs.includes(page.id)) continue;
		const size = imageEditorPageDimensions(document, page);
		const layers = visibleLayers(page);
		const locked = (layer: ImageEditorLayer) => effectivelyLocked(layer.id, page.layers);
		const texts = layers
			.filter((layer) => layer.text?.text.trim())
			.map((layer) => textBox(layer, options.measure, locked(layer)));
		const found: (Omit<DesignCheck, 'page_id'> | null)[] = [
			...texts.map((entry) => checkPlace(entry, size, texts)),
			...checkOverlaps(texts, size),
			...(await checkContrast(document, page, size, texts, layers, options)),
			...texts.map((entry) => checkSize(entry, size, texts, options.measure)),
			...texts.flatMap(({ layer, text }) =>
				options.fontMissing(text)
					? [
							{
								code: 'missing_font' as const,
								layer_ids: [layer.id],
								message: m.image_editor_check_missing_font({
									name: layer.name,
									font: text.font_family
								})
							}
						]
					: []
			),
			...layers.flatMap((layer) => (layer.image ? checkPicture(layer, locked(layer)) : [])),
			...checkMargins(texts, size)
		];
		for (const entry of found) if (entry) checks.push({ ...entry, page_id: page.id });
	}
	return checks;
}
