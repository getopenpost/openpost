/**
 * Inspector header actions: copy and paste attributes, reset all, and the
 * enable switch. Each write is one undo entry over the whole selection and
 * returns a typed result, so agent operations can call the same actions.
 *
 * Attributes are the values the inspector edits (appearance, crop, corner
 * pin, effects, fades, audio chain, text style), never content, timing or
 * size: pasting onto a clip of another length or kind keeps it in place.
 */
import type { KeyframeProperty, TimelineItem } from '../../project/types';
import { AUDIO_EQ_FIELD_KEYS } from '../../audio/audio-eq-ui';
import type { BlendMode } from '../../effects/gpu/blend-modes';
import { isOpenAnimatedMaskPath } from '../../shapes/mask-actions';
import { timelineStore } from '../stores/timeline-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import { expandSelectionWithLinkedItems } from '../utils/linked-items';

export type ItemAttributesResult =
	| { status: 'changed'; itemIds: string[] }
	| { status: 'unchanged' | 'locked' | 'empty' | 'incompatible'; itemIds: [] };

export type SetItemsBlendModeResult =
	| { status: 'changed'; itemIds: string[] }
	| { status: 'unchanged'; itemIds: [] }
	| { status: 'missing' | 'locked' | 'mask' | 'unsupported'; itemId: string; itemIds: [] };

type AttributeKey = keyof TimelineItem;

const MASK_KEYS = [
	'isMask',
	'maskType',
	'maskScope',
	'maskFeather',
	'maskOpacity',
	'maskInvert'
] as const satisfies readonly AttributeKey[];

const VISUAL_KEYS = [
	'crop',
	'cornerPin',
	'blendMode',
	'effects',
	'fadeIn',
	'fadeOut'
] as const satisfies readonly AttributeKey[];

const AUDIO_KEYS = [
	'volume',
	'audioFadeIn',
	'audioFadeOut',
	'audioFadeInCurve',
	'audioFadeOutCurve',
	'audioFadeInCurveX',
	'audioFadeOutCurveX',
	'audioDucking',
	'audioEffects',
	'audioNoiseReductionEnabled',
	'audioNoiseReductionAmount',
	'audioPitchSemitones',
	'audioPitchCents',
	'audioEnhanceVoice',
	'audioLoudness',
	...AUDIO_EQ_FIELD_KEYS
] as const satisfies readonly AttributeKey[];

const TEXT_KEYS = [
	'fontFamily',
	'fontAssetId',
	'fontSize',
	'fontWeight',
	'fontStyle',
	'underline',
	'color',
	'backgroundColor',
	'backgroundFit',
	'textAlign',
	'verticalAlign',
	'lineHeight',
	'letterSpacing',
	'textShadow',
	'strokeWidth',
	'strokeColor',
	'paddingX',
	'paddingY',
	'borderRadius'
] as const satisfies readonly AttributeKey[];

/** Transform fields that describe appearance rather than placement or size. */
const TRANSFORM_KEYS = [
	'rotation',
	'opacity',
	'cornerRadius',
	'scaleX',
	'scaleY',
	'flipHorizontal',
	'flipVertical'
] as const;

const RESET_KEYFRAMES: readonly KeyframeProperty[] = [
	'x',
	'y',
	'rotation',
	'opacity',
	'cornerRadius',
	'anchorX',
	'anchorY',
	'scaleX',
	'scaleY',
	'cropLeft',
	'cropRight',
	'cropTop',
	'cropBottom',
	'cropSoftness',
	'volume'
];

interface AttributeClipboard {
	sourceType: TimelineItem['type'];
	values: Partial<TimelineItem>;
	transform: Partial<NonNullable<TimelineItem['transform']>>;
}

let clipboard: AttributeClipboard | null = null;

function isVisual(item: TimelineItem): boolean {
	return item.type !== 'audio';
}

function hasAudio(item: TimelineItem): boolean {
	return item.type === 'audio' || item.type === 'video';
}

function freshIds<T extends { id: string }>(entries: T[] | undefined): T[] | undefined {
	return entries?.map((entry) => ({
		...structuredClone(entry),
		id: crypto.randomUUID()
	}));
}

function pick(item: TimelineItem, keys: readonly AttributeKey[]): Partial<TimelineItem> {
	const values: Partial<TimelineItem> = {};
	for (const key of keys) {
		if (item[key] !== undefined) Object.assign(values, { [key]: structuredClone(item[key]) });
	}
	return values;
}

function editableItems(ids: readonly string[]): TimelineItem[] | 'locked' {
	const items = [...new Set(ids)]
		.map((id) => timelineStore.itemById.get(id))
		.filter((item): item is TimelineItem => item !== undefined);
	if (items.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))) {
		return 'locked';
	}
	return items;
}

function writeAll(
	commandType: string,
	updates: Array<{ id: string; patch: Partial<TimelineItem> }>
): ItemAttributesResult {
	if (updates.length === 0) return { status: 'unchanged', itemIds: [] };
	execute(commandType, () => timelineStore._updateItems(updates), {
		ids: updates.map((update) => update.id)
	});
	return { status: 'changed', itemIds: updates.map((update) => update.id) };
}

export function hasCopiedItemAttributes(): boolean {
	return clipboard !== null;
}

/** Remembers the attributes of one item for `pasteItemAttributes`. */
export function copyItemAttributes(id: string): boolean {
	const item = timelineStore.itemById.get(id);
	if (!item) return false;
	const transform: AttributeClipboard['transform'] = {};
	for (const key of TRANSFORM_KEYS) {
		const value = item.transform?.[key];
		if (value !== undefined) Object.assign(transform, { [key]: value });
	}
	const keys: AttributeKey[] = [];
	if (isVisual(item)) keys.push(...VISUAL_KEYS);
	if (hasAudio(item)) keys.push(...AUDIO_KEYS);
	if (item.type === 'text') keys.push(...TEXT_KEYS);
	if (item.type === 'shape') keys.push(...MASK_KEYS);
	clipboard = { sourceType: item.type, values: pick(item, keys), transform };
	return true;
}

/** Writes the copied attributes to every compatible item in one undo entry. */
export function pasteItemAttributes(ids: readonly string[]): ItemAttributesResult {
	const copied = clipboard;
	if (!copied) return { status: 'empty', itemIds: [] };
	const items = editableItems(ids);
	if (items === 'locked') return { status: 'locked', itemIds: [] };
	const updates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	for (const item of items) {
		const patch: Partial<TimelineItem> = {};
		const pasteMask =
			item.type === 'shape' &&
			copied.sourceType === 'shape' &&
			!(copied.values.isMask === true && isOpenAnimatedMaskPath(item));
		const keys: AttributeKey[] = [
			...(isVisual(item) ? VISUAL_KEYS : []),
			...(hasAudio(item) ? AUDIO_KEYS : []),
			...(item.type === 'text' && copied.sourceType === 'text' ? TEXT_KEYS : []),
			...(pasteMask ? MASK_KEYS : [])
		];
		for (const key of keys) {
			if (key in copied.values)
				Object.assign(patch, { [key]: structuredClone(copied.values[key]) });
		}
		if (pasteMask && copied.values.isMask === true) {
			patch.maskScope = copied.values.maskScope;
			patch.blendMode = 'normal';
			patch.pathClosed = true;
		} else if (pasteMask && copied.values.isMask === false) {
			patch.maskType = undefined;
			patch.maskScope = undefined;
			patch.maskFeather = undefined;
			patch.maskOpacity = undefined;
			patch.maskInvert = undefined;
		}
		if (item.type === 'shape' && (patch.isMask ?? item.isMask) === true) {
			if (patch.blendMode && patch.blendMode !== 'normal') delete patch.blendMode;
		}
		if (patch.effects) patch.effects = freshIds(patch.effects);
		if (patch.audioEffects) patch.audioEffects = freshIds(patch.audioEffects);
		if (isVisual(item) && Object.keys(copied.transform).length > 0) {
			patch.transform = { ...item.transform, ...copied.transform };
		}
		if (Object.keys(patch).length > 0) updates.push({ id: item.id, patch });
	}
	if (updates.length === 0) return { status: 'incompatible', itemIds: [] };
	return writeAll('PASTE_ITEM_ATTRIBUTES', updates);
}

/** Returns every inspector value of the items to its default, keeping content and size. */
export function resetItemAttributes(ids: readonly string[]): ItemAttributesResult {
	const items = editableItems(ids);
	if (items === 'locked') return { status: 'locked', itemIds: [] };
	const updates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	for (const item of items) {
		const patch: Partial<TimelineItem> = {};
		const cleared: AttributeKey[] = [
			...(isVisual(item) ? VISUAL_KEYS.filter((key) => key !== 'effects') : []),
			...(hasAudio(item) ? AUDIO_KEYS : []),
			...(item.type === 'shape' ? MASK_KEYS : [])
		];
		for (const key of cleared) {
			if (item[key] !== undefined) Object.assign(patch, { [key]: undefined });
		}
		if (isVisual(item) && item.transform) {
			const transform = { ...item.transform, x: 0, y: 0 };
			for (const key of [...TRANSFORM_KEYS, 'anchorX', 'anchorY'] as const) delete transform[key];
			patch.transform = transform;
		}
		if (item.keyframes && RESET_KEYFRAMES.some((property) => item.keyframes?.[property])) {
			const keyframes = { ...item.keyframes };
			for (const property of RESET_KEYFRAMES) delete keyframes[property];
			patch.keyframes = keyframes;
		}
		if (item.vectorKeyframes) patch.vectorKeyframes = undefined;
		if (Object.keys(patch).length > 0) updates.push({ id: item.id, patch });
	}
	return writeAll('RESET_ITEM_ATTRIBUTES', updates);
}

/** Disabled clips keep their place but are neither seen nor heard. */
export function setItemsEnabled(
	ids: readonly string[],
	enabled: boolean,
	includeLinked = true
): ItemAttributesResult {
	const resolved = includeLinked
		? expandSelectionWithLinkedItems(timelineStore.items, [...ids])
		: ids;
	const items = editableItems(resolved);
	if (items === 'locked') return { status: 'locked', itemIds: [] };
	return writeAll(
		enabled ? 'ENABLE_ITEMS' : 'DISABLE_ITEMS',
		items
			.filter((item) => (item.disabled === true) === enabled)
			.map((item) => ({
				id: item.id,
				patch: { disabled: enabled ? undefined : true }
			}))
	);
}

const NON_BLENDABLE_TYPES = new Set(['audio', 'controller', 'subtitle']);

/** Set compositing blend mode on one or more visual items in a single undo entry. */
export function setItemsBlendMode(
	ids: readonly string[],
	mode: BlendMode
): SetItemsBlendModeResult {
	const uniqueIds = [...new Set(ids)];
	const items: TimelineItem[] = [];
	for (const id of uniqueIds) {
		const item = timelineStore.itemById.get(id);
		if (!item) return { status: 'missing', itemId: id, itemIds: [] };
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) {
			return { status: 'locked', itemId: id, itemIds: [] };
		}
		if (item.type === 'shape' && item.isMask === true) {
			return { status: 'mask', itemId: id, itemIds: [] };
		}
		if (NON_BLENDABLE_TYPES.has(item.type)) {
			return { status: 'unsupported', itemId: id, itemIds: [] };
		}
		items.push(item);
	}
	const updates = items
		.filter((item) => (item.blendMode ?? 'normal') !== mode)
		.map((item) => ({
			id: item.id,
			patch: { blendMode: mode === 'normal' ? undefined : mode }
		}));
	if (updates.length === 0) return { status: 'unchanged', itemIds: [] };
	execute('SET_ITEM_BLEND_MODE', () => timelineStore._updateItems(updates), {
		ids: updates.map((update) => update.id)
	});
	return { status: 'changed', itemIds: updates.map((update) => update.id) };
}
