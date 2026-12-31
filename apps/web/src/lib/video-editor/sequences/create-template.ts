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
	TimelineItem,
	TimelineTrack
} from '../project/types';
import { createDefaultTracks } from '../project/defaults';
import { mediaPool } from '../media/pool.svelte';
import { execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { layoutTextBlock } from '../typography/text-block-layout';
import { createCanvasTextMeasurer } from '../typography/text-measurer';
import { resolveTextStyle } from '../typography/text-style';
import { getCompositionControlCandidates } from './composition-controls';
import { reusableBlockHold } from './reusable-block';
import { sequenceStore } from './sequence-store.svelte';

/** Places and sizes are shares of the block, times are seconds from its start. */
export interface TemplateLayerKeyframe {
	at: number;
	x?: number;
	y?: number;
	scale?: number;
	rotation?: number;
	opacity?: number;
	easing?: NamedEasing;
}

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
	cornerRadius?: number;
	keyframes?: TemplateLayerKeyframe[];
}

export type TemplateLayer = TemplateLayerBase &
	(
		| {
				type: 'text';
				text: string;
				fontFamily?: string;
				/** Share of the block's height. */
				fontSize?: number;
				fontWeight?: number;
				color?: string;
				align?: 'left' | 'center' | 'right';
		  }
		| {
				type: 'shape';
				shape: ShapeType;
				fill?: string | null;
				stroke?: string;
				strokeWidth?: number;
		  }
		| { type: 'image'; mediaId: string }
	);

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
	| { ok: false; reason: 'layer-names' | 'field' | 'media'; detail: string };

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
		['opacity', track(({ opacity }) => opacity)]
	];
	return Object.fromEntries(tracks.filter(([, entry]) => entry));
}

/** How tall the words are at this width. */
function textHeight(item: Parameters<typeof layoutTextBlock>[0], width: number): number {
	const context = new OffscreenCanvas(1, 1).getContext('2d');
	if (!context) return 0;
	const measured = layoutTextBlock(item, width, 0, createCanvasTextMeasurer(context));
	return Math.ceil(measured.totalHeight + resolveTextStyle(item).paddingY * 2);
}

function layerContent(layer: TemplateLayer, input: TemplateInput) {
	const box = {
		width: (layer.width ?? (layer.type === 'text' ? 0.9 : 0.3)) * input.width,
		height: (layer.height ?? (layer.type === 'text' ? 0 : 0.3)) * input.height
	};
	if (layer.type === 'text') {
		const content = {
			type: 'text' as const,
			text: layer.text,
			fontSize: Math.max(1, Math.round((layer.fontSize ?? 0.1) * input.height)),
			color: layer.color ?? '#ffffff',
			textAlign: layer.align ?? ('center' as const),
			...(layer.fontFamily && { fontFamily: layer.fontFamily }),
			...(layer.fontWeight && { fontWeight: layer.fontWeight })
		};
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

function layerItem(
	layer: TemplateLayer,
	input: TemplateInput,
	fps: number,
	total: number,
	trackId: string
): TimelineItem {
	const from = Math.min(total - 1, Math.round((layer.start ?? 0) * fps));
	const end = layer.end === undefined ? total : Math.min(total, Math.round(layer.end * fps));
	const durationInFrames = Math.max(1, end - from);
	const { box, content } = layerContent(layer, input);
	return {
		id: crypto.randomUUID(),
		trackId,
		from,
		durationInFrames,
		label: layer.name,
		...content,
		transform: {
			x: ((layer.x ?? 0.5) - 0.5) * input.width,
			y: ((layer.y ?? 0.5) - 0.5) * input.height,
			width: Math.round(box.width),
			height: Math.round(box.height),
			rotation: layer.rotation ?? 0,
			opacity: layer.opacity ?? 1,
			...(layer.type !== 'shape' &&
				layer.cornerRadius !== undefined && { cornerRadius: layer.cornerRadius })
		},
		keyframes: layerKeyframes(layer, input, fps, durationInFrames)
	};
}

/** Adds the block to the project without placing it. */
export function createTemplate(input: TemplateInput): CreatedTemplate {
	const names = new Set(input.layers.map(({ name }) => name));
	if (names.size !== input.layers.length)
		return { ok: false, reason: 'layer-names', detail: input.name };
	for (const layer of input.layers)
		if (layer.type === 'image' && !mediaPool.get(layer.mediaId)?.tags.includes('image'))
			return { ok: false, reason: 'media', detail: layer.mediaId };
	const { fps } = timelineStore;
	const durationInFrames = Math.max(1, Math.round(input.durationSeconds * fps));
	const tracks = layerTracks(input.layers.length);
	const items = input.layers.map((layer, index) =>
		layerItem(layer, input, fps, durationInFrames, tracks[index]!.id)
	);
	const candidates = getCompositionControlCandidates(items);
	const controls: CompositionControlDefinition[] = [];
	for (const field of input.fields) {
		const candidate = candidates.find(
			({ targetLabel, property }) =>
				targetLabel === field.layer && property === FIELD_PROPERTIES[field.property]
		);
		if (!candidate) return { ok: false, reason: 'field', detail: field.name };
		const { targetLabel: _label, spanCount: _count, ...target } = candidate;
		controls.push({ ...target, id: crypto.randomUUID(), name: field.name });
	}
	const id = crypto.randomUUID();
	execute('CREATE_TEMPLATE', () =>
		sequenceStore.addComposition({
			id,
			name: input.name,
			width: input.width,
			height: input.height,
			fps,
			durationInFrames,
			reusableHold: reusableBlockHold(items, durationInFrames),
			items,
			tracks,
			transitions: [],
			...(controls.length > 0 && {
				compositionControls: {
					version: COMPOSITION_CONTROLS_VERSION,
					controls
				}
			})
		})
	);
	return {
		ok: true,
		compositionId: id,
		fields: controls.map(({ id: controlId, name }) => ({ name, controlId }))
	};
}
