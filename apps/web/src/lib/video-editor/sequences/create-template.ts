/*
 * Builds a reusable block from a list of layers: one nested sequence with a
 * track per layer, keyframes, and the fields every placed copy can change.
 */
import { COMPOSITION_CONTROLS_VERSION } from '../project/types';
import type {
	CompositionControlDefinition,
	CompositionControlProperty,
	ItemKeyframes,
	KeyframeProperty,
	NamedEasing,
	ShapeType,
	SubComposition,
	TimelineItem,
	TimelineTrack
} from '../project/types';
import { createDefaultTracks } from '../project/defaults';
import { mediaPool } from '../media/pool.svelte';
import { execute } from '../timeline/commands/command-store.svelte';
import { splitTimelineItem } from '../timeline/split-item';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { layoutTextBlock } from '../typography/text-block-layout';
import { createCanvasTextMeasurer } from '../typography/text-measurer';
import { resolveTextStyle } from '../typography/text-style';
import { getCompositionControlCandidates } from './composition-controls';
import { reusableBlockHold } from './reusable-block';
import { sequenceStore } from './sequence-store.svelte';
import { templateLine } from './template-lines';

/** Places and sizes are shares of the block, times are seconds from its start. */
export interface TemplateLayerKeyframe {
	at: number;
	x?: number;
	y?: number;
	scale?: number;
	rotation?: number;
	opacity?: number;
	/** How much of the outline or line is drawn, from 0 to 1. */
	drawn?: number;
	easing?: NamedEasing;
}

export type TemplatePoint = [x: number, y: number];

interface TemplateLayerBase {
	name: string;
	start?: number;
	end?: number;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	rotation?: number;
	opacity?: number;
	/** Pixels. */
	cornerRadius?: number;
	keyframes?: TemplateLayerKeyframe[];
}

interface TemplateTextStyle {
	fontFamily?: string;
	/** Share of the block's height. */
	fontSize?: number;
	fontWeight?: number;
	color?: string;
}

type BoxLayer = TemplateLayerBase &
	(
		| (TemplateTextStyle & { type: 'text'; text: string; align?: 'left' | 'center' | 'right' })
		| (TemplateTextStyle & {
				type: 'shape';
				shape: ShapeType;
				/** Written in the middle of the shape, and animated with it. */
				text?: string;
				fill?: string | null;
				stroke?: string;
				strokeWidth?: number;
		  })
		| { type: 'image'; mediaId: string }
	);

type LineLayer = Omit<TemplateLayerBase, 'x' | 'y' | 'width' | 'height' | 'cornerRadius'> & {
	type: 'line';
	/** The name of a layer, or a point. */
	from: string | TemplatePoint;
	to: string | TemplatePoint;
	via?: TemplatePoint[];
	curved?: boolean;
	bend?: number;
	arrow?: 'start' | 'end' | 'both';
	stroke?: string;
	strokeWidth?: number;
};

export type TemplateLayer = BoxLayer | LineLayer;

export type TemplateFieldProperty = 'text' | 'color' | 'fill' | 'stroke' | 'image';

export interface TemplateInput {
	name: string;
	width: number;
	height: number;
	durationSeconds: number;
	/** Back to front. */
	layers: TemplateLayer[];
	fields: { name: string; layer: string; property: TemplateFieldProperty }[];
}

type CreatedTemplate =
	| {
			ok: true;
			compositionId: string;
			fields: { name: string; controlId: string }[];
	  }
	| { ok: false; reason: 'layer-names' | 'field' | 'media' | 'line'; detail: string };

const FIELD_PROPERTIES = {
	text: 'text.text',
	color: 'text.color',
	fill: 'shape.fillColor',
	stroke: 'shape.strokeColor',
	image: 'image.mediaId'
} satisfies Record<TemplateFieldProperty, CompositionControlProperty>;

function layerTracks(count: number): TimelineTrack[] {
	const [video] = createDefaultTracks();
	// A lower order lies in front, so the last layer gets 0.
	return Array.from({ length: count }, (_, index) => ({
		...video!,
		id: crypto.randomUUID(),
		name: `V${index + 1}`,
		order: count - 1 - index
	}));
}

function layerKeyframes(
	layer: TemplateLayer,
	{ width, height }: TemplateInput,
	fps: number,
	length: number
): ItemKeyframes | undefined {
	if (!layer.keyframes?.length) return undefined;
	const byFrame = new Map(
		layer.keyframes.map((key) => [
			Math.min(length - 1, Math.max(0, Math.round((key.at - (layer.start ?? 0)) * fps))),
			key
		])
	);
	const keys = [...byFrame].toSorted(([left], [right]) => left - right);
	const track = (value: (key: TemplateLayerKeyframe) => number | undefined) => {
		const used = keys.flatMap(([frame, key]) => {
			const found = value(key);
			return found === undefined ? [] : [{ frame, found, easing: key.easing ?? 'linear' }];
		});
		return used.length === 0
			? undefined
			: {
					frames: used.map(({ frame }) => frame),
					values: used.map(({ found }) => found),
					ids: used.map(() => crypto.randomUUID()),
					easings: used.map(({ easing }) => easing)
				};
	};
	const tracks: [KeyframeProperty, ReturnType<typeof track>][] = [
		['x', track(({ x }) => (x === undefined ? undefined : (x - 0.5) * width))],
		['y', track(({ y }) => (y === undefined ? undefined : (y - 0.5) * height))],
		['scaleX', track(({ scale }) => scale)],
		['scaleY', track(({ scale }) => scale)],
		['rotation', track(({ rotation }) => rotation)],
		['opacity', track(({ opacity }) => opacity)],
		['trimPathEnd', track(({ drawn }) => (drawn === undefined ? undefined : drawn * 100))]
	];
	return Object.fromEntries(tracks.filter(([, entry]) => entry));
}

/** Height the words need at this width, so a box that is too low never cuts them off. */
function textHeight(item: Parameters<typeof layoutTextBlock>[0], width: number): number {
	const context =
		typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1).getContext('2d') : null;
	const style = resolveTextStyle(item);
	const height = context
		? layoutTextBlock(item, width, 0, createCanvasTextMeasurer(context)).totalHeight
		: (item.text ?? '').split('\n').length * (item.fontSize ?? 0) * style.lineHeight;
	return Math.ceil(height + style.paddingY * 2);
}

function textContent(
	layer: TemplateTextStyle & { text: string; align?: 'left' | 'center' | 'right' },
	input: TemplateInput,
	fallbackSize: number
) {
	return {
		type: 'text' as const,
		text: layer.text,
		fontSize: Math.max(1, Math.round((layer.fontSize ?? fallbackSize) * input.height)),
		color: layer.color ?? '#ffffff',
		textAlign: layer.align ?? ('center' as const),
		...(layer.fontFamily && { fontFamily: layer.fontFamily }),
		...(layer.fontWeight && { fontWeight: layer.fontWeight })
	};
}

function layerContent(layer: BoxLayer, input: TemplateInput) {
	const box = {
		width: (layer.width ?? (layer.type === 'text' ? 0.9 : 0.3)) * input.width,
		height: (layer.height ?? (layer.type === 'text' ? 0 : 0.3)) * input.height
	};
	if (layer.type === 'text') {
		const content = textContent(layer, input, 0.1);
		return {
			box: { width: box.width, height: Math.max(box.height, textHeight(content, box.width)) },
			content
		};
	}
	if (layer.type === 'shape')
		return {
			box,
			content: {
				type: 'shape' as const,
				shapeType: layer.shape,
				fillEnabled: layer.fill !== null,
				fillColor: layer.fill ?? '#f97316',
				strokeEnabled: layer.stroke !== undefined,
				strokeColor: layer.stroke ?? '#ffffff',
				strokeWidth: layer.strokeWidth ?? 8,
				...(layer.cornerRadius !== undefined && { shapeCornerRadius: layer.cornerRadius }),
				...(layer.shape === 'star' && {
					shapePoints: 5,
					shapeInnerRadius: 0.5
				}),
				...(layer.shape === 'polygon' && { shapePoints: 6 })
			}
		};
	const media = mediaPool.get(layer.mediaId)!;
	const fit = Math.min(box.width / media.width, box.height / media.height);
	return {
		box: { width: media.width * fit, height: media.height * fit },
		content: {
			type: 'image' as const,
			mediaId: media.id,
			sourceWidth: media.width,
			sourceHeight: media.height
		}
	};
}

interface LayerTiming {
	from: number;
	durationInFrames: number;
}

function layerTiming(layer: TemplateLayer, fps: number, total: number): LayerTiming {
	const from = Math.min(total - 1, Math.round((layer.start ?? 0) * fps));
	const end = layer.end === undefined ? total : Math.min(total, Math.round(layer.end * fps));
	return { from, durationInFrames: Math.max(1, end - from) };
}

/** Items share a track per layer, so each gets its own when the block is put together. */
type LooseItem = Omit<TimelineItem, 'trackId'>;

function boxItems(layer: BoxLayer, input: TemplateInput, fps: number, total: number): LooseItem[] {
	const timing = layerTiming(layer, fps, total);
	const { box, content } = layerContent(layer, input);
	const transform = {
		x: ((layer.x ?? 0.5) - 0.5) * input.width,
		y: ((layer.y ?? 0.5) - 0.5) * input.height,
		width: Math.round(box.width),
		height: Math.round(box.height),
		rotation: layer.rotation ?? 0,
		opacity: layer.opacity ?? 1
	};
	const keyframes = layerKeyframes(layer, input, fps, timing.durationInFrames);
	const item: LooseItem = {
		id: crypto.randomUUID(),
		...timing,
		label: layer.name,
		...content,
		transform: {
			...transform,
			...(layer.type !== 'shape' &&
				layer.cornerRadius !== undefined && { cornerRadius: layer.cornerRadius })
		},
		keyframes
	};
	if (layer.type !== 'shape' || layer.text === undefined) return [item];
	const words = textContent({ ...layer, text: layer.text }, input, 0.045);
	const { trimPathEnd: _outline, ...shared } = keyframes ?? {};
	return [
		item,
		{
			id: crypto.randomUUID(),
			...timing,
			label: layer.name,
			...words,
			transform: {
				...transform,
				height: Math.max(transform.height, textHeight(words, transform.width))
			},
			keyframes: Object.keys(shared).length > 0 ? shared : undefined
		}
	];
}

/** The centre and size a line meets, or null when `end` names no layer with a box. */
function lineTarget(end: string | TemplatePoint, input: TemplateInput) {
	if (typeof end !== 'string') return { x: end[0] * input.width, y: end[1] * input.height };
	const layer = input.layers.find(
		(candidate): candidate is BoxLayer => candidate.name === end && candidate.type !== 'line'
	);
	if (!layer) return null;
	return {
		x: (layer.x ?? 0.5) * input.width,
		y: (layer.y ?? 0.5) * input.height,
		...layerContent(layer, input).box,
		round: layer.type === 'shape' && (layer.shape === 'circle' || layer.shape === 'ellipse')
	};
}

/** Part of an item that starts later, or null when nothing of it is left. */
function startingAt(item: LooseItem, frame: number, fps: number): LooseItem | null {
	if (frame <= 0) return item;
	// SAFETY: a cut carries the track along, and this item gets its own afterwards.
	return splitTimelineItem(item as TimelineItem, frame, fps)?.right ?? null;
}

function lineItems(
	layer: LineLayer,
	input: TemplateInput,
	fps: number,
	total: number
): LooseItem[] {
	const timing = layerTiming(layer, fps, total);
	const strokeWidth = layer.strokeWidth ?? Math.max(2, Math.round(input.height * 0.005));
	const point = ([x, y]: TemplatePoint) => ({ x: x * input.width, y: y * input.height });
	const shape = templateLine({
		from: lineTarget(layer.from, input)!,
		to: lineTarget(layer.to, input)!,
		via: (layer.via ?? []).map(point),
		bend: layer.bend ?? 0,
		curved: layer.curved ?? false,
		strokeWidth,
		arrow: layer.arrow,
		gap: Math.round(input.height * 0.012)
	});
	const keyframes = layerKeyframes(layer, input, fps, timing.durationInFrames);
	const stroke = layer.stroke ?? '#ffffff';
	const item = (content: Partial<TimelineItem>): LooseItem => ({
		id: crypto.randomUUID(),
		...timing,
		label: layer.name,
		type: 'shape',
		shapeType: 'path',
		...content,
		transform: {
			x: shape.x - input.width / 2,
			y: shape.y - input.height / 2,
			width: shape.width,
			height: shape.height,
			rotation: layer.rotation ?? 0,
			opacity: layer.opacity ?? 1
		},
		keyframes
	});
	const drawn = keyframes?.trimPathEnd;
	/** An arrowhead shows once the line gets to it. */
	const reached = (at: 'start' | 'end') => {
		if (!drawn) return 0;
		const index = drawn.values.findIndex((value) => value >= (at === 'end' ? 99.9 : 0.1));
		return index < 0 ? null : drawn.frames[at === 'end' ? index : Math.max(0, index - 1)]!;
	};
	const heads = shape.heads.flatMap(({ at, vertices }) => {
		const frame = reached(at);
		if (frame === null) return [];
		const { trimPathEnd: _outline, ...shared } = keyframes ?? {};
		const head = startingAt(
			{
				...item({
					pathVertices: vertices,
					pathClosed: true,
					fillEnabled: true,
					fillColor: stroke,
					strokeEnabled: false
				}),
				label: `${layer.name} ${at === 'end' ? 'tip' : 'tail'}`,
				keyframes: Object.keys(shared).length > 0 ? shared : undefined
			},
			frame,
			fps
		);
		return head ? [head] : [];
	});
	return [
		item({
			pathVertices: shape.line,
			pathClosed: false,
			fillEnabled: false,
			strokeEnabled: true,
			strokeColor: stroke,
			strokeWidth,
			strokeLineCap: 'round',
			strokeLineJoin: 'round'
		}),
		...heads
	];
}

/** Placed copies that showed a whole block show the whole new one, up to the next clip. */
function refitCopies(before: SubComposition, frames: number): void {
	const items = timelineStore.items;
	timelineStore._updateItems(
		items
			.filter((item) => item.compositionId === before.id)
			.map((copy) => {
				const whole =
					(copy.sourceStart ?? 0) === 0 && copy.durationInFrames >= before.durationInFrames;
				const next = Math.min(
					...items
						.filter((item) => item.trackId === copy.trackId && item.from > copy.from)
						.map((item) => item.from - copy.from)
				);
				const duration = Math.min(whole ? frames : copy.durationInFrames, frames, next);
				return {
					id: copy.id,
					patch: {
						durationInFrames: duration,
						sourceDuration: frames,
						sourceEnd: (copy.sourceStart ?? 0) + duration
					}
				};
			})
	);
}

/**
 * Adds the block to the project without placing it. With `replaces`, that block gets this content
 * instead: its placed copies show it, and fields with the same name keep what each copy filled in.
 */
export function createTemplate(input: TemplateInput, replaces?: SubComposition): CreatedTemplate {
	const names = new Set(input.layers.map(({ name }) => name));
	if (names.size !== input.layers.length)
		return { ok: false, reason: 'layer-names', detail: input.name };
	for (const layer of input.layers)
		if (layer.type === 'image' && !mediaPool.get(layer.mediaId)?.tags.includes('image'))
			return { ok: false, reason: 'media', detail: layer.mediaId };
	for (const layer of input.layers)
		if (layer.type === 'line')
			for (const end of [layer.from, layer.to])
				if (!lineTarget(end, input))
					return { ok: false, reason: 'line', detail: `${layer.name}: ${String(end)}` };
	const { fps } = timelineStore;
	const durationInFrames = Math.max(1, Math.round(input.durationSeconds * fps));
	const loose = input.layers.flatMap((layer) =>
		layer.type === 'line'
			? lineItems(layer, input, fps, durationInFrames)
			: boxItems(layer, input, fps, durationInFrames)
	);
	const tracks = layerTracks(loose.length);
	const items = loose.map((item, index): TimelineItem => ({ ...item, trackId: tracks[index]!.id }));
	const candidates = getCompositionControlCandidates(items);
	const controls: CompositionControlDefinition[] = [];
	for (const field of input.fields) {
		const candidate = candidates.find(
			({ targetLabel, property }) =>
				targetLabel === field.layer && property === FIELD_PROPERTIES[field.property]
		);
		if (!candidate) return { ok: false, reason: 'field', detail: field.name };
		const { targetLabel: _label, spanCount: _count, ...target } = candidate;
		const known = replaces?.compositionControls?.controls.find(
			({ name, property }) => name === field.name && property === target.property
		);
		controls.push({ ...target, id: known?.id ?? crypto.randomUUID(), name: field.name });
	}
	const id = replaces?.id ?? crypto.randomUUID();
	const content = {
		name: input.name,
		width: input.width,
		height: input.height,
		fps,
		durationInFrames,
		reusableHold: reusableBlockHold(items, durationInFrames),
		items,
		tracks,
		transitions: [],
		compositionControls:
			controls.length > 0 ? { version: COMPOSITION_CONTROLS_VERSION, controls } : undefined
	};
	execute('CREATE_TEMPLATE', () => {
		if (!replaces) sequenceStore.addComposition({ id, ...content });
		else {
			sequenceStore.updateComposition(id, content);
			refitCopies(replaces, durationInFrames);
		}
	});
	return {
		ok: true,
		compositionId: id,
		fields: controls.map(({ id: controlId, name }) => ({ name, controlId }))
	};
}
