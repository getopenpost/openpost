/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Action results are open JSON records for the MCP reply; arguments are parsed by each action's schema. */
/*
 * design.check: what a careful person would notice before posting. The rules read
 * the document; only contrast on pictures and pictures over words need pixels, which
 * the caller draws small.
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
import {
	contentArea,
	isVideoThumbnail,
	readableFontSize,
	sharedArea,
	THUMBNAIL_CAPITALS,
	THUMBNAIL_COVERS,
	transformBounds,
	visibleBox,
	type Box,
	type Size
} from './layout';
import { effectivelyLocked } from './targets';
import type { TextMeasurer } from './types';

type DesignCheckCode =
	| 'outside_page'
	| 'outside_safe_area'
	| 'small_text'
	| 'small_headline'
	| 'many_words'
	| 'low_contrast'
	| 'overlapping_text'
	| 'covered_text'
	| 'under_video_length'
	| 'under_hover_buttons'
	| 'cut_off_picture'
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

/** A drawn page at any scale. */
export interface PagePixels extends Size {
	data: Uint8ClampedArray;
}

interface DesignCheckOptions {
	pageIDs?: string[];
	signal?: AbortSignal;
	measure: TextMeasurer;
	fontMissing: (text: ImageEditorTextValue) => boolean;
	/** Draws a page with some of its layers. Null means the pixels are not available. */
	draw: (
		document: ImageEditorDocument,
		page: ImageEditorPage,
		signal?: AbortSignal
	) => Promise<PagePixels | null>;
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
const THUMBNAIL_WORDS = 5;
/** A layer this large is scenery: parts of it may leave the page or lie under a corner. */
const SCENERY_SHARE = 0.25;
/** An outline thinner than this share of the letters does not separate them from what is behind. */
const OUTLINE_SHARE = 0.02;
/** Hiding the feet of two letters is little of a long word, and still looks like a mistake. */
const COVERED_SHARE = 0.01;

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
	// The letters count, not the box: it may reach past the margins while its words do not.
	return { layer, text: layer.text!, box: visibleBox(layer, measure), locked };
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
			(other) => other !== entry && sharedArea(other.box, moved) > sharedArea(other.box, entry.box)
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
	const bottom = story
		? page.height * STORY_BOTTOM
		: isVideoThumbnail(page)
			? THUMBNAIL_COVERS.bar.height
			: side;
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

/** Larger letters, when they fit their box and the page and touch no other text. */
function growFix(
	entry: TextBox,
	size: number,
	page: Size,
	others: TextBox[],
	measure: TextMeasurer
) {
	if (entry.locked) return undefined;
	const { layer, text, box } = entry;
	const grown = { ...text, font_size: size };
	const measured = measure(grown, layer.transform.width);
	if (
		measured.width > layer.transform.width + 0.5 ||
		measured.height > layer.transform.height + 0.5
	)
		return undefined;
	const next = visibleBox({ ...layer, text: grown }, measure);
	const move = moveInside(next, contentArea(page, 0));
	const safe =
		move?.x === 0 &&
		move.y === 0 &&
		others.every(
			(other) => other === entry || sharedArea(other.box, next) <= sharedArea(other.box, box)
		);
	return safe ? { kind: 'text.style', args: { layer_ids: [layer.id], size } } : undefined;
}

function checkSize(entry: TextBox, page: Size, others: TextBox[], measure: TextMeasurer) {
	const minimum = readableFontSize(page);
	const { layer, text } = entry;
	if (text.font_size >= minimum) return null;
	const { name } = layer;
	return {
		code: 'small_text' as const,
		layer_ids: [layer.id],
		message: isVideoThumbnail(page)
			? m.image_editor_check_small_thumbnail_text({ name })
			: m.image_editor_check_small_text({ name }),
		fix: growFix(entry, minimum, page, others, measure)
	};
}

/** Two rules of thumb for the words on a video thumbnail: few of them, and one line that is large. */
function checkThumbnailWords(
	texts: TextBox[],
	page: Size,
	measure: TextMeasurer
): Omit<DesignCheck, 'page_id'>[] {
	if (!isVideoThumbnail(page) || !texts.length) return [];
	const found: Omit<DesignCheck, 'page_id'>[] = [];
	const count = texts.reduce(
		(sum, { text }) =>
			sum + text.text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length,
		0
	);
	if (count > THUMBNAIL_WORDS)
		found.push({
			code: 'many_words',
			layer_ids: texts.map(({ layer }) => layer.id),
			message: m.image_editor_check_many_words({ count })
		});
	const headline = texts.reduce((largest, entry) =>
		entry.text.font_size > largest.text.font_size ? entry : largest
	);
	const { layer, text } = headline;
	const capital = measure({ ...text, text: 'H', runs: undefined }, layer.transform.width).letters();
	const height = capital.bottom - capital.top;
	const wanted = page.height * THUMBNAIL_CAPITALS;
	if (height < wanted * 0.98 && text.font_size >= readableFontSize(page))
		found.push({
			code: 'small_headline',
			layer_ids: [layer.id],
			message: m.image_editor_check_small_headline({ name: layer.name }),
			fix: growFix(headline, Math.ceil((text.font_size * wanted) / height), page, texts, measure)
		});
	return found;
}

/** The shortest way out from under something YouTube draws over a corner. */
function leaveCorner(box: Box, corner: Box): { x: number; y: number }[] {
	const gap = 8;
	return [
		{ x: Math.floor(corner.x - gap - (box.x + box.width)), y: 0 },
		{
			x: 0,
			y: corner.y
				? Math.floor(corner.y - gap - (box.y + box.height))
				: Math.ceil(corner.height + gap - box.y)
		}
	].toSorted((left, right) => Math.abs(left.x + left.y) - Math.abs(right.x + right.y));
}

function checkCorners(
	page: Size,
	texts: TextBox[],
	layers: ImageEditorLayer[],
	locked: (layer: ImageEditorLayer) => boolean
): Omit<DesignCheck, 'page_id'>[] {
	if (!isVideoThumbnail(page)) return [];
	const { length, buttons } = THUMBNAIL_COVERS;
	const area = safeArea(page);
	const report = (
		code: 'under_video_length' | 'under_hover_buttons',
		{ layer, box, locked: fixed }: Pick<TextBox, 'layer' | 'box' | 'locked'>,
		corner: Box
	) => {
		const move = leaveCorner(box, corner).find((step) => {
			const moved = { ...box, x: box.x + step.x, y: box.y + step.y };
			const inside = moveInside(moved, area);
			return (
				inside?.x === 0 &&
				inside.y === 0 &&
				texts.every(
					(other) =>
						other.layer === layer || sharedArea(other.box, moved) <= sharedArea(other.box, box)
				)
			);
		});
		const { name } = layer;
		return {
			code,
			layer_ids: [layer.id],
			message:
				code === 'under_video_length'
					? m.image_editor_check_under_length({ name })
					: m.image_editor_check_under_buttons({ name }),
			fix:
				move && !fixed
					? {
							kind: 'layer.transform',
							args: {
								layer_ids: [layer.id],
								...(move.x && { move_x: move.x }),
								...(move.y && { move_y: move.y })
							}
						}
					: undefined
		};
	};
	const size = (box: Box) => Math.max(1, box.width * box.height);
	return [
		...texts.flatMap((entry) => [
			...(sharedArea(entry.box, length) > size(entry.box) * 0.01
				? [report('under_video_length', entry, length)]
				: []),
			...(sharedArea(entry.box, buttons) > size(entry.box) * 0.05
				? [report('under_hover_buttons', entry, buttons)]
				: [])
		]),
		...layers.flatMap((layer) => {
			if (layer.text) return [];
			const box = transformBounds(layer.transform);
			// Scenery may lie there; a badge or a small picture is lost.
			if (sharedArea(box, length) < size(box) * 0.12) return [];
			return [report('under_video_length', { layer, box, locked: locked(layer) }, length)];
		})
	];
}

/** Pictures and shapes that the edge of the page cuts, unless they are large enough to be scenery. */
function checkEdges(
	page: Size,
	layers: ImageEditorLayer[],
	locked: (layer: ImageEditorLayer) => boolean
): Omit<DesignCheck, 'page_id'>[] {
	const whole = contentArea(page, 0);
	return layers.flatMap((layer) => {
		if (!layer.image) return [];
		const box = transformBounds(layer.transform);
		const area = box.width * box.height;
		if (!area || area > page.width * page.height * SCENERY_SHARE) return [];
		const cut = 1 - sharedArea(box, whole) / area;
		// People stand on the lower edge on purpose, and a sliver is not missed.
		const stands = box.x >= 0 && box.y >= 0 && box.x + box.width <= page.width;
		if (cut < 0.04 || stands) return [];
		const move = moveInside(box, safeArea(page));
		return [
			{
				code: 'cut_off_picture' as const,
				layer_ids: [layer.id],
				message: m.image_editor_check_cut_off({ name: layer.name }),
				fix:
					move && !locked(layer)
						? {
								kind: 'layer.transform',
								args: {
									layer_ids: [layer.id],
									...(move.x && { move_x: move.x }),
									...(move.y && { move_y: move.y })
								}
							}
						: undefined
			}
		];
	});
}

/** The contrast that a fifth of the background behind the text falls under. */
function contrastBehind(
	color: string,
	box: Box,
	page: Size,
	backdrop: PagePixels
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

/** Letters with an outline that stands out from them read on anything. */
function outlined({ layer, text }: TextBox, required: number): boolean {
	const border = layer.effects?.stroke;
	return [
		{ width: text.stroke_width, color: text.stroke_color },
		{ width: border?.position === 'inside' ? 0 : (border?.width ?? 0), color: border?.color }
	].some(
		({ width, color }) =>
			color !== undefined &&
			width >= text.font_size * OUTLINE_SHARE &&
			contrast(text.color.slice(0, 7), color.slice(0, 7)) >= required
	);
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
	const drawn = new Map<number, PagePixels | null>();
	const found: Omit<DesignCheck, 'page_id'>[] = [];
	for (const entry of texts) {
		const { layer, text, box } = entry;
		const headline = text.font_size >= size.width * HEADLINE_SHARE;
		const required = headline ? 3 : 4.5;
		if (outlined(entry, required)) continue;
		const position = page.layers.indexOf(layer);
		const under = layers.filter(
			(other) =>
				!other.text &&
				page.layers.indexOf(other) < position &&
				sharedArea(transformBounds(other.transform), box) > 0
		);
		let behind: ReturnType<typeof contrastBehind>;
		if (text.highlight_color || (plain && !under.length)) {
			const solid = (text.highlight_color ?? background.color ?? '#ffffff').slice(0, 7);
			behind = {
				ratio: contrast(text.color.slice(0, 7), solid),
				light: contrast('#ffffff', solid),
				dark: contrast('#111827', solid)
			};
		} else {
			const top = Math.max(-1, ...under.map((other) => page.layers.indexOf(other)));
			if (!drawn.has(top)) {
				if (options.signal?.aborted) return [];
				drawn.set(
					top,
					await options.draw(
						document,
						{ ...page, layers: page.layers.slice(0, top + 1).filter((other) => !other.text) },
						options.signal
					)
				);
			}
			const pixels = drawn.get(top);
			behind = pixels ? contrastBehind(text.color, box, size, pixels) : null;
		}
		if (!behind || behind.ratio >= required) continue;
		const color = behind.light >= behind.dark ? '#ffffff' : '#111827';
		const readable = Math.max(behind.light, behind.dark) >= required;
		// No single colour reads on a busy picture. Large letters take an outline, small ones a plate.
		const look = readable
			? { color }
			: headline
				? {
						border: {
							color: outlineColor(text.color),
							width: Math.round(text.font_size * 0.06),
							position: 'outside'
						}
					}
				: { color: '#ffffff', highlight: '#111827' };
		found.push({
			code: 'low_contrast',
			layer_ids: [layer.id],
			message: m.image_editor_check_low_contrast({ name: layer.name }),
			fix: entry.locked
				? undefined
				: {
						// A border goes around the letters; the outline of a text would cover their edges.
						kind: 'border' in look ? 'layer.effects' : 'text.style',
						args: { layer_ids: [layer.id], ...look }
					}
		});
	}
	return found;
}

function outlineColor(letters: string): string {
	const color = letters.slice(0, 7);
	return contrast(color, '#111827') >= contrast(color, '#ffffff') ? '#111827' : '#ffffff';
}

/** Words behind a picture, a shape or paint. Boxes touch often; only covered letters count. */
async function checkCovered(
	document: ImageEditorDocument,
	page: ImageEditorPage,
	texts: TextBox[],
	layers: ImageEditorLayer[],
	options: DesignCheckOptions
): Promise<Omit<DesignCheck, 'page_id'>[]> {
	const found: Omit<DesignCheck, 'page_id'>[] = [];
	const bare = (shown: ImageEditorLayer[]): ImageEditorPage => ({
		...page,
		background: { type: 'transparent', opacity: 0 },
		color_grade: undefined,
		layers: page.layers.flatMap(
			(layer) => shown.find(({ id }) => id === layer.id) ?? (layer.type === 'group' ? [layer] : [])
		)
	});
	for (const { layer, box, locked } of texts) {
		const position = page.layers.indexOf(layer);
		const over = layers.filter(
			(other) =>
				!other.text &&
				page.layers.indexOf(other) > position &&
				sharedArea(transformBounds(other.transform), box) > 0
		);
		if (!over.length) continue;
		if (options.signal?.aborted) return [];
		// Effects would count as letters: a shadow under a picture is no problem.
		const letters = await options.draw(
			document,
			bare([{ ...layer, effects: undefined, text: withoutShadow(layer.text!) }]),
			options.signal
		);
		const cover = await options.draw(document, bare(over), options.signal);
		if (!letters || !cover) continue;
		let all = 0;
		let hidden = 0;
		for (let offset = 3; offset < letters.data.length; offset += 4) {
			if (letters.data[offset]! < 128) continue;
			all += 1;
			if (cover.data[offset]! >= 128) hidden += 1;
		}
		if (!all || hidden / all < COVERED_SHARE) continue;
		found.push({
			code: 'covered_text',
			layer_ids: [layer.id, ...over.map((other) => other.id)],
			message: m.image_editor_check_covered({ name: layer.name, other: over[0]!.name }),
			fix:
				locked || layer.parent_id
					? undefined
					: { kind: 'layer.order', args: { layer_ids: [layer.id], to: 'front' } }
		});
	}
	return found;
}

function withoutShadow(text: ImageEditorTextValue): ImageEditorTextValue {
	return { ...text, shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 } };
}

function checkOverlaps(texts: TextBox[], page: Size): Omit<DesignCheck, 'page_id'>[] {
	const found: Omit<DesignCheck, 'page_id'>[] = [];
	for (const [index, first] of texts.entries())
		for (const second of texts.slice(index + 1)) {
			const shared = sharedArea(first.box, second.box);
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
	const enlarged = Math.min(geometry.scaleX, geometry.scaleY);
	if (enlarged > 1.6)
		found.push({
			code: 'low_resolution',
			layer_ids: [layer.id],
			message: m.image_editor_check_low_resolution({
				name: layer.name,
				width: Math.round(image.source_width * enlarged),
				height: Math.round(image.source_height * enlarged)
			})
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
			...(await checkCovered(document, page, texts, layers, options)),
			...checkCorners(size, texts, layers, locked),
			...checkEdges(size, layers, locked),
			...(await checkContrast(document, page, size, texts, layers, options)),
			...texts.map((entry) => checkSize(entry, size, texts, options.measure)),
			...checkThumbnailWords(texts, size, options.measure),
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
