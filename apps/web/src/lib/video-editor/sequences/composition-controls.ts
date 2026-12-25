import {
	COMPOSITION_CONTROLS_VERSION,
	type CompositionControlDefinition,
	type CompositionControlKind,
	type CompositionControlOverrides,
	type CompositionControlProperty,
	type CompositionControlSchema,
	type TimelineItem
} from '../project/types';
import { mediaPool } from '../media/pool.svelte';
import type { JsonValue } from '@openpost/editor-shared/project-bundle';
import { z } from 'zod';

export interface CompositionControlCandidate {
	targetItemId: string;
	targetLabel: string;
	property: CompositionControlProperty;
	kind: CompositionControlKind;
	defaultValue: string;
	/** The template line this field edits, for multi-line text. */
	spanIndex?: number;
	/** How many lines the text has, so labels can say Title or Subtitle. */
	spanCount?: number;
}

/** One key per field target: a layer property, or one line of a text template. */
export function compositionControlKey(
	control: Pick<CompositionControlCandidate, 'targetItemId' | 'property' | 'spanIndex'>
): string {
	return `${control.targetItemId}:${control.property}:${control.spanIndex ?? ''}`;
}

function storedItems(items: readonly TimelineItem[]): TimelineItem[] {
	return Array.isArray(items) ? items : Array.from(items);
}

function readControlValue(
	item: TimelineItem,
	property: CompositionControlProperty,
	spanIndex?: number
): string | null {
	if (spanIndex !== undefined) {
		const span = item.type === 'text' ? item.textSpans?.[spanIndex] : undefined;
		if (!span) return null;
		if (property === 'text.text') return span.text;
		if (property === 'text.color') return span.color ?? item.color ?? '#ffffff';
		return null;
	}
	switch (property) {
		case 'text.text':
			return item.type === 'text' && !item.textSpans?.length ? (item.text ?? '') : null;
		case 'text.color':
			return item.type === 'text' && !item.textSpans?.length ? (item.color ?? '#ffffff') : null;
		case 'shape.fillColor':
			return item.type === 'shape' && item.fillType !== 'linear'
				? (item.fillColor ?? '#f97316')
				: null;
		case 'shape.strokeColor':
			return item.type === 'shape' && item.strokeEnabled ? (item.strokeColor ?? '#ffffff') : null;
		case 'image.mediaId':
			return item.type === 'image' ? (item.mediaId ?? null) : null;
	}
}

export function getCompositionControlSourceValue(
	items: readonly TimelineItem[],
	control: Pick<
		CompositionControlDefinition,
		'targetItemId' | 'property' | 'defaultValue' | 'spanIndex'
	>
): string {
	const target = items.find((item) => item.id === control.targetItemId);
	return (
		(target && readControlValue(target, control.property, control.spanIndex)) ??
		control.defaultValue
	);
}

export function getCompositionControlCandidates(
	items: readonly TimelineItem[]
): CompositionControlCandidate[] {
	return items.flatMap((item) => {
		const spans = item.type === 'text' ? (item.textSpans ?? []) : [];
		// Multi-line templates (Lower Third, Speaker) publish each line on its own.
		const targets: Array<[CompositionControlProperty, CompositionControlKind, number?]> =
			item.type === 'text'
				? spans.length
					? spans.flatMap(
							(_, index): Array<[CompositionControlProperty, CompositionControlKind, number]> => [
								['text.text', 'text', index],
								['text.color', 'color', index]
							]
						)
					: [
							['text.text', 'text'],
							['text.color', 'color']
						]
				: item.type === 'shape'
					? [
							['shape.fillColor', 'color'],
							['shape.strokeColor', 'color']
						]
					: item.type === 'image'
						? [['image.mediaId', 'image']]
						: [];
		return targets.flatMap(([property, kind, spanIndex]) => {
			const defaultValue = readControlValue(item, property, spanIndex);
			return defaultValue === null
				? []
				: [
						{
							targetItemId: item.id,
							targetLabel: item.label,
							property,
							kind,
							defaultValue,
							...(spanIndex !== undefined && { spanIndex, spanCount: spans.length })
						}
					];
		});
	});
}

/** Why a layer offers no template fields, or null when it does. */
export function compositionControlUnavailableReason(
	item: TimelineItem
): 'layer-type' | 'gradient' | null {
	if (getCompositionControlCandidates([item]).length > 0) return null;
	return item.type === 'shape' ? 'gradient' : 'layer-type';
}

/** Another picture in the same place, fitted inside the box of the first. */
function withPicture(item: TimelineItem, mediaId: string): TimelineItem {
	const media = item.type === 'image' && item.mediaId !== mediaId && mediaPool.get(mediaId);
	if (!media || !media.width || !media.height) return item;
	const { transform = {} } = item;
	const fit =
		transform.width && transform.height
			? Math.min(transform.width / media.width, transform.height / media.height)
			: 1;
	return {
		...item,
		mediaId,
		sourceWidth: media.width,
		sourceHeight: media.height,
		transform: {
			...transform,
			width: media.width * fit,
			height: media.height * fit
		}
	};
}

function applyControlValue(
	item: TimelineItem,
	property: CompositionControlProperty,
	value: string,
	spanIndex?: number
): TimelineItem {
	if (spanIndex !== undefined) {
		const span = item.type === 'text' ? item.textSpans?.[spanIndex] : undefined;
		if (!span) return item;
		const patch =
			property === 'text.text'
				? span.text === value
					? null
					: { text: value }
				: property === 'text.color'
					? span.color === value
						? null
						: { color: value }
					: null;
		if (!patch) return item;
		return {
			...item,
			textSpans: item.textSpans!.map((entry, index) =>
				index === spanIndex ? { ...entry, ...patch } : entry
			)
		};
	}
	switch (property) {
		case 'text.text':
			return item.type === 'text' && !item.textSpans?.length && item.text !== value
				? { ...item, text: value }
				: item;
		case 'text.color':
			return item.type === 'text' && !item.textSpans?.length && item.color !== value
				? { ...item, color: value }
				: item;
		case 'shape.fillColor':
			return item.type === 'shape' && item.fillType !== 'linear' && item.fillColor !== value
				? { ...item, fillColor: value }
				: item;
		case 'shape.strokeColor':
			return item.type === 'shape' && item.strokeColor !== value
				? { ...item, strokeColor: value }
				: item;
		case 'image.mediaId':
			return withPicture(item, value);
	}
}

export function applyCompositionControlOverrides(
	items: readonly TimelineItem[],
	schema: CompositionControlSchema | undefined,
	overrides: CompositionControlOverrides | undefined
): TimelineItem[] {
	if (!schema?.controls.length || !overrides || Object.keys(overrides).length === 0) {
		return storedItems(items);
	}
	const controlsByItemId = new Map<string, CompositionControlDefinition[]>();
	for (const control of schema.controls) {
		if (overrides[control.id] === undefined) continue;
		const controls = controlsByItemId.get(control.targetItemId);
		if (controls) controls.push(control);
		else controlsByItemId.set(control.targetItemId, [control]);
	}
	let changed = false;
	const resolved = items.map((item) => {
		const controls = controlsByItemId.get(item.id);
		if (!controls) return item;
		let next = item;
		for (const control of controls) {
			next = applyControlValue(next, control.property, overrides[control.id], control.spanIndex);
		}
		changed ||= next !== item;
		return next;
	});
	return changed ? resolved : storedItems(items);
}

const compositionControlInputSchema = z.object({
	version: z.literal(COMPOSITION_CONTROLS_VERSION),
	controls: z
		.array(
			z.object({
				id: z.string().trim().min(1).max(100),
				name: z.string().trim().min(1).max(120),
				targetItemId: z.string().trim().min(1).max(100),
				property: z.enum([
					'text.text',
					'text.color',
					'shape.fillColor',
					'shape.strokeColor',
					'image.mediaId'
				]),
				kind: z.enum(['text', 'color', 'image']),
				defaultValue: z.string().max(100_000).optional(),
				spanIndex: z.number().int().min(0).max(31).optional()
			})
		)
		.max(1_000)
});

export function sanitizeCompositionControlSchema(
	value: JsonValue | CompositionControlSchema | undefined,
	items: readonly TimelineItem[]
): CompositionControlSchema | undefined {
	const parsed = compositionControlInputSchema.safeParse(value);
	if (!parsed.success) return undefined;
	const itemById = new Map(items.map((item) => [item.id, item]));
	const seenIds = new Set<string>();
	const seenTargets = new Set<string>();
	const controls: CompositionControlDefinition[] = [];
	for (const entry of parsed.data.controls) {
		const { id, name, targetItemId, spanIndex } = entry;
		const target = itemById.get(targetItemId);
		if (!target) continue;
		const sourceValue = readControlValue(target, entry.property, spanIndex);
		const kind: CompositionControlKind =
			entry.property === 'text.text'
				? 'text'
				: entry.property === 'image.mediaId'
					? 'image'
					: 'color';
		const targetKey = compositionControlKey({
			targetItemId,
			property: entry.property,
			spanIndex
		});
		if (
			sourceValue === null ||
			entry.kind !== kind ||
			seenIds.has(id) ||
			seenTargets.has(targetKey)
		) {
			continue;
		}
		seenIds.add(id);
		seenTargets.add(targetKey);
		controls.push({
			id,
			name,
			targetItemId,
			property: entry.property,
			kind,
			defaultValue: entry.defaultValue ?? sourceValue,
			...(spanIndex !== undefined && { spanIndex })
		});
	}
	return controls.length > 0 ? { version: COMPOSITION_CONTROLS_VERSION, controls } : undefined;
}
