/*
 * Content, caption and effect commands for timeline items. Both the editor
 * registry and the agent executor run these directly; legacy `{kind, target_id, value}`
 * actions in `video-executor` stay as an unlisted alias using the same actions.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { mediaPool } from '../media/pool.svelte';
import type { TextStyleFields, TimelineItem } from '../project/types';
import { projectFontAssets } from '../typography/project-font-assets';
import { GPU_EFFECT_CATALOG, getGpuEffect } from '../effects/gpu/registry';
import type { GpuParamSchema, GpuParamValue, GpuParamValues } from '../effects/gpu/types';
import {
	LEGACY_CSS_DEFAULT_AMOUNTS,
	isLegacyCssEffectType,
	legacyCssEffectToGpu
} from '../effects/legacy-css-effects';
import { addBackgroundItem } from '../timeline/actions/backgrounds';
import { addEffect, removeEffect, updateEffect } from '../timeline/actions/effects';
import { insertMediaAtFrame } from '../timeline/actions/insert-media';
import { addShapeItem, updateItemProperties } from '../timeline/actions/items';
import { setItemProperties } from '../timeline/actions/keyframes';
import { setTextContent } from '../timeline/actions/text-layout';
import { ensureOpenTrackForRange } from '../timeline/actions/track-placement';
import { execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { trackRangeIsOpen } from '../timeline/track-occupancy';
import { effectiveMediaTracks, isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { importCaptionFile } from '../transcript/caption-files';
import { detachedCaptionPatch } from '../transcript/caption-source-mapping';
import { validateStyleFont } from '#lib/editor-agent/style.ts';
import { commandFailure, defineEditorCommand, type EditorCommandContext } from './types';

const frame = z.number().int().nonnegative();
const HEX_COLOR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;

const effectParamValue = z.union([z.number().finite(), z.boolean(), z.string()]);
export const effectParamsSchema = z.record(z.string(), effectParamValue);

function updateSelection(ctx: EditorCommandContext, apply: () => void): void {
	if (ctx.source !== 'agent') apply();
}

function editableItem(
	itemId: string
): { ok: true; item: TimelineItem } | { ok: false; code: 'missing' | 'locked'; message: string } {
	const current = timelineStore.itemById.get(itemId);
	if (!current) {
		return {
			ok: false,
			code: 'missing',
			message: `Timeline item ${itemId} does not exist in the active sequence`
		};
	}
	if (isTrackEffectivelyLocked(current.trackId, timelineStore.tracks)) {
		return {
			ok: false,
			code: 'locked',
			message: `Timeline item ${itemId} is locked`
		};
	}
	return { ok: true, item: current };
}

/** What one effect parameter accepts, with the message an agent can act on. */
function gpuParamValue(param: GpuParamSchema): z.ZodType<GpuParamValue> {
	switch (param.type) {
		case 'boolean':
			return z.boolean('must be boolean');
		case 'select':
			return z.string().refine((value) => param.options.some((option) => option.value === value), {
				error: `must be one of ${param.options.map((option) => option.value).join(', ')}`
			});
		case 'color':
			return z.string('must be a string').regex(HEX_COLOR, 'must be a #rrggbb or #rrggbbaa color');
		case 'text': {
			const limit = param.maxLength ?? Infinity;
			return z
				.string('must be a string')
				.refine((value) => [...value].length <= limit, `is limited to ${limit} characters`);
		}
		default: {
			const range = `must be a number from ${param.min} to ${param.max}`;
			return z.number(range).min(param.min, range).max(param.max, range);
		}
	}
}

/** Validate effect params against the GPU effect registry definition; unknown keys are rejected. */
export function validateEffectParams(
	effectId: string,
	raw: GpuParamValues | undefined,
	base: GpuParamValues
): { ok: true; params: GpuParamValues } | { ok: false; message: string } {
	if (raw === undefined) return { ok: true, params: base };
	const schema = getGpuEffect(effectId)?.schema ?? [];
	const params = { ...base };
	for (const [name, value] of Object.entries(raw)) {
		const param = schema.find((entry) => entry.name === name);
		if (!param) {
			return {
				ok: false,
				message: `${effectId} has no param ${name}; params are ${schema.map((entry) => entry.name).join(', ') || 'none'}`
			};
		}
		const checked = gpuParamValue(param).safeParse(value);
		if (!checked.success) {
			return {
				ok: false,
				message: `${effectId} param ${name} ${checked.error.issues[0]!.message}`
			};
		}
		params[name] = checked.data;
	}
	return { ok: true, params };
}

/** Resolve an effect id, its name without the `gpu-` prefix, or a retired CSS effect name. */
export function resolveVideoEffectKind(
	kind: string
):
	| { ok: true; effectId: string; params: GpuParamValues; enabled: boolean }
	| { ok: false; message: string } {
	if (getGpuEffect(kind)) return { ok: true, effectId: kind, params: {}, enabled: true };
	if (isLegacyCssEffectType(kind)) {
		return { ok: true, ...legacyCssEffectToGpu(kind, LEGACY_CSS_DEFAULT_AMOUNTS[kind]) };
	}
	const shortName = `gpu-${kind}`;
	if (getGpuEffect(shortName)) {
		return { ok: true, effectId: shortName, params: {}, enabled: true };
	}
	return {
		ok: false,
		message: `Unsupported effect ${kind}; use one of ${GPU_EFFECT_CATALOG.map((effect) => effect.id).join(', ')}`
	};
}

const insertMediaCommand = defineEditorCommand({
	id: 'media.insert',
	label: m.video_editor_command_place,
	scope: 'timeline',
	description:
		'Insert one project media item (mediaId) onto the timeline at sequence frame (default playhead) and optional exact trackId. Returns itemId; later clips do not move. Use timeline.place for batch placement or source in/out ranges.',
	keywords: ['add clip', 'put on timeline', 'place media', 'drop video', 'add audio', 'add image'],
	args: z.object({
		mediaId: z
			.string()
			.min(1)
			.describe('Project media id from media_inspect or media.importWorkspace'),
		frame: frame.optional().describe('Start position in sequence frames; defaults to playhead'),
		trackId: z.string().min(1).optional().describe('Exact destination track id')
	}),
	run: (ctx, args) => {
		const media = mediaPool.get(args.mediaId);
		if (!media) {
			return commandFailure('missing', `Media ${args.mediaId} is unavailable`);
		}
		const itemId = insertMediaAtFrame(
			media,
			args.frame ?? timelineStore.currentFrame,
			args.trackId ? { exactTrackId: args.trackId } : {}
		);
		updateSelection(ctx, () => editorSelection.selectItem(itemId));
		return { ok: true, changed: true, itemId };
	}
});

const setTextCommand = defineEditorCommand({
	id: 'text.set',
	label: m.common_edit,
	scope: 'timeline',
	description:
		'Replace the text content of an existing text item (itemId) while keeping its position, duration and style. Later clips do not move.',
	keywords: ['edit text', 'change title', 'rewrite', 'copy', 'heading', 'words'],
	args: z.object({
		itemId: z.string().min(1).describe('Target text item id'),
		text: z.string().min(1).describe('New text content')
	}),
	run: (_ctx, args) => {
		const checked = editableItem(args.itemId);
		if (!checked.ok)
			return { ...commandFailure(checked.code, checked.message), itemId: args.itemId };
		if (checked.item.type !== 'text') {
			return {
				...commandFailure('invalid', `${args.itemId} is not a text item`),
				itemId: args.itemId
			};
		}
		if (!setTextContent(args.itemId, args.text)) {
			return {
				...commandFailure('rejected', `Could not update ${args.itemId}`),
				itemId: args.itemId
			};
		}
		return { ok: true, changed: true, itemId: args.itemId };
	}
});

const styleTextCommand = defineEditorCommand({
	id: 'text.style',
	label: m.video_editor_text_effect_style,
	scope: 'timeline',
	description:
		'Style a text or subtitle item (itemId) with fontFamily, fontAssetId, hex color, fontSize (1 to 1000 px) or align (left, center, right). Keyed properties write at sequence frame (default playhead); later clips do not move.',
	keywords: ['font', 'typography', 'color', 'size', 'align', 'title style', 'caption font'],
	args: z.object({
		itemId: z.string().min(1).describe('Target text or subtitle item id'),
		frame: frame.optional().describe('Sequence frame for keyed properties; defaults to playhead'),
		fontFamily: z.string().trim().min(1).optional().describe('Font family name'),
		fontAssetId: z.string().min(1).optional().describe('Project uploaded font asset id'),
		color: z
			.string()
			.regex(HEX_COLOR, 'color must be a #rrggbb or #rrggbbaa hex color')
			.optional()
			.describe('Text color as #rrggbb or #rrggbbaa'),
		fontSize: z
			.number()
			.finite()
			.min(1)
			.max(1000)
			.optional()
			.describe('Font size in pixels (1 to 1000)'),
		align: z.enum(['left', 'center', 'right']).optional().describe('Horizontal text alignment')
	}),
	run: (_ctx, args) => {
		const checked = editableItem(args.itemId);
		if (!checked.ok)
			return { ...commandFailure(checked.code, checked.message), itemId: args.itemId };
		const current = checked.item;
		if (current.type !== 'text' && current.type !== 'subtitle') {
			return {
				...commandFailure('invalid', `${args.itemId} is not a text or caption item`),
				itemId: args.itemId
			};
		}
		const targetFrame = args.frame ?? timelineStore.currentFrame;
		const patch: TextStyleFields & { textSpans?: TimelineItem['textSpans'] } = {};
		if (args.fontFamily !== undefined || args.fontAssetId !== undefined) {
			const font = {
				font_family: args.fontFamily ?? current.fontFamily,
				font_asset_id: args.fontAssetId
			};
			if (editorSession.project) {
				try {
					validateStyleFont(font, projectFontAssets(editorSession.project));
				} catch (error) {
					return {
						...commandFailure(
							'invalid',
							error instanceof Error ? error.message : 'Invalid font selection'
						),
						itemId: args.itemId
					};
				}
			}
			patch.fontFamily = font.font_family;
			patch.fontAssetId = font.font_asset_id;
		}
		if (args.color !== undefined) patch.color = args.color;
		if (args.fontSize !== undefined) patch.fontSize = args.fontSize;
		if (args.align !== undefined) patch.textAlign = args.align;
		if (Object.keys(patch).length === 0) {
			return commandFailure('empty', 'No text style fields were provided');
		}
		const spanPatch = { ...patch };
		if (current.textSpans) {
			patch.textSpans = current.textSpans.map((span) => ({ ...span, ...spanPatch }));
		}
		if (!setItemProperties(args.itemId, patch, targetFrame, () => false)) {
			return {
				...commandFailure('rejected', `Could not style ${args.itemId} at frame ${targetFrame}`),
				itemId: args.itemId
			};
		}
		return { ok: true, changed: true, itemId: args.itemId };
	}
});

const ADDABLE_SHAPE_KINDS = [
	'rectangle',
	'circle',
	'triangle',
	'ellipse',
	'star',
	'polygon',
	'heart'
] as const;

type AddableShapeKind = (typeof ADDABLE_SHAPE_KINDS)[number];

function addableShapeLabel(kind: AddableShapeKind): string {
	switch (kind) {
		case 'rectangle':
			return m.common_rectangle();
		case 'circle':
			return m.common_circle();
		case 'triangle':
			return m.video_editor_shape_primitive_triangle();
		case 'ellipse':
			return m.common_ellipse();
		case 'star':
			return m.video_editor_shape_primitive_star();
		case 'polygon':
			return m.video_editor_shape_primitive_polygon();
		case 'heart':
			return m.video_editor_shape_primitive_heart();
	}
}

const addShapeCommand = defineEditorCommand({
	id: 'shape.add',
	label: m.video_editor_shapes,
	scope: 'timeline',
	description:
		'Add a vector shape (rectangle, circle, triangle, ellipse, star, polygon or heart) at sequence frame (default playhead), optional durationFrames, exact visual trackId, and optional x, y, width, height. Returns itemId; later clips do not move.',
	keywords: ['box', 'rectangle', 'circle', 'star', 'graphic', 'overlay', 'vector'],
	args: z.object({
		kind: z.enum(ADDABLE_SHAPE_KINDS).describe('Shape geometry'),
		frame: frame.optional().describe('Start position in sequence frames; defaults to playhead'),
		durationFrames: z
			.number()
			.int()
			.positive()
			.max(1_000_000)
			.optional()
			.describe('Length in sequence frames; defaults to 3 seconds'),
		trackId: z.string().min(1).optional().describe('Exact visual track id'),
		x: z.number().finite().optional().describe('Horizontal offset from center in canvas pixels'),
		y: z.number().finite().optional().describe('Vertical offset from center in canvas pixels'),
		width: z.number().finite().positive().optional().describe('Shape width in canvas pixels'),
		height: z.number().finite().positive().optional().describe('Shape height in canvas pixels')
	}),
	run: (ctx, args) => {
		const from = args.frame ?? timelineStore.currentFrame;
		const hasPlacementOverrides =
			args.trackId !== undefined ||
			args.durationFrames !== undefined ||
			args.x !== undefined ||
			args.y !== undefined ||
			args.width !== undefined ||
			args.height !== undefined;

		if (!hasPlacementOverrides) {
			if (
				!effectiveMediaTracks(timelineStore.tracks).some(
					(track) => track.kind !== 'audio' && !track.locked
				)
			) {
				return commandFailure('locked', 'An unlocked visual track is required to add a shape.');
			}
			const itemId = addShapeItem(args.kind, undefined, {}, { frame: from });
			updateSelection(ctx, () => editorSelection.selectItem(itemId));
			return { ok: true, changed: true, itemId };
		}

		const durationInFrames = args.durationFrames ?? timelineStore.fps * 3;
		if (args.trackId !== undefined) {
			const targetTrack = timelineStore.tracks.find((candidate) => candidate.id === args.trackId);
			if (!targetTrack) {
				return commandFailure('missing', `Track ${args.trackId} does not exist.`);
			}
			if (targetTrack.isGroup === true || targetTrack.kind === 'audio') {
				return commandFailure('invalid', `Track ${args.trackId} is not a visual track.`);
			}
			if (isTrackEffectivelyLocked(targetTrack.id, timelineStore.tracks)) {
				return commandFailure('locked', `Track ${args.trackId} is locked.`);
			}
			if (!trackRangeIsOpen(timelineStore.items, targetTrack.id, from, durationInFrames, 'shape')) {
				return commandFailure(
					'collision',
					`Track ${args.trackId} is already occupied between frames ${from} and ${from + durationInFrames}.`
				);
			}
		} else if (
			!effectiveMediaTracks(timelineStore.tracks).some(
				(track) => track.kind !== 'audio' && !track.locked
			)
		) {
			return commandFailure('locked', 'An unlocked visual track is required to add a shape.');
		}

		const itemId = execute('ADD_SHAPE_ITEM', () => {
			const trackId =
				args.trackId ??
				ensureOpenTrackForRange({
					kind: 'video',
					itemType: 'shape',
					stacking: 'top',
					from,
					durationInFrames
				}).id;
			const projectWidth = sequenceStore.activeWidth;
			const projectHeight = sequenceStore.activeHeight;
			const size = Math.max(80, Math.round(Math.min(projectWidth, projectHeight) * 0.28));
			const defaultWidth =
				args.kind === 'rectangle' || args.kind === 'ellipse' ? Math.round(size * 1.35) : size;
			const width = args.width ?? defaultWidth;
			const height = args.height ?? size;
			const transform: NonNullable<TimelineItem['transform']> = {
				width,
				height,
				aspectRatioLocked:
					args.width === undefined &&
					args.height === undefined &&
					args.kind !== 'rectangle' &&
					args.kind !== 'ellipse'
			};
			if (args.x !== undefined) transform.x = args.x;
			if (args.y !== undefined) transform.y = args.y;
			const id = crypto.randomUUID();
			timelineStore._addItem({
				id,
				trackId,
				from,
				durationInFrames,
				label: addableShapeLabel(args.kind),
				type: 'shape',
				shapeType: args.kind,
				fillColor: '#f97316',
				fillEnabled: true,
				strokeColor: '#ffffff',
				strokeEnabled: false,
				strokeWidth: 8,
				shapePoints: args.kind === 'star' ? 5 : args.kind === 'polygon' ? 6 : undefined,
				shapeInnerRadius: args.kind === 'star' ? 0.5 : undefined,
				transform
			});
			return id;
		});
		updateSelection(ctx, () => editorSelection.selectItem(itemId));
		return { ok: true, changed: true, itemId };
	}
});

const addBackgroundCommand = defineEditorCommand({
	id: 'background.add',
	label: m.common_background,
	scope: 'timeline',
	description:
		'Add a default solid or gradient background layer at sequence frame (default playhead) on optional visual trackId. Returns itemId; later clips do not move.',
	keywords: ['backdrop', 'solid color', 'gradient', 'wallpaper', 'canvas fill', 'matte'],
	args: z.object({
		frame: frame.optional().describe('Start position in sequence frames; defaults to playhead'),
		trackId: z.string().min(1).optional().describe('Preferred visual track id')
	}),
	run: (ctx, args) => {
		const itemId = addBackgroundItem(undefined, {
			frame: args.frame ?? timelineStore.currentFrame,
			preferredTrackId: args.trackId
		});
		updateSelection(ctx, () => editorSelection.selectItem(itemId));
		return { ok: true, changed: true, itemId };
	}
});

const importSrtCaptionsCommand = defineEditorCommand({
	id: 'captions.import_srt',
	label: m.video_editor_import_captions,
	scope: 'timeline',
	description:
		'Import SRT subtitle text (up to 16000 characters) as a new subtitle layer on the timeline. Returns itemId; later clips do not move. Edit cues with caption.set or style with captions.style.',
	keywords: ['subtitles', 'srt', 'upload captions', 'import subtitles', 'closed captions'],
	args: z.object({
		srt: z.string().trim().min(1).max(16_000).describe('SRT subtitle content (max 16000 chars)')
	}),
	run: (ctx, args) => {
		try {
			const itemId = importCaptionFile(args.srt);
			updateSelection(ctx, () => editorSelection.selectItem(itemId));
			return { ok: true, changed: true, itemId };
		} catch (error) {
			return commandFailure(
				'invalid',
				error instanceof Error ? error.message : 'Could not import captions'
			);
		}
	}
});

const setCaptionCueCommand = defineEditorCommand({
	id: 'caption.set',
	label: m.video_editor_caption_preview,
	scope: 'timeline',
	description:
		'Update the text of one subtitle cue (cueId) inside subtitle item itemId without changing cue timings or moving clips. Detaches synced transcript link on that subtitle layer.',
	keywords: ['edit subtitle', 'fix caption', 'cue', 'typo', 'subtitle text'],
	args: z.object({
		itemId: z.string().min(1).describe('Subtitle item id'),
		cueId: z.string().min(1).describe('Cue id inside the subtitle item'),
		text: z.string().min(1).describe('Replacement text for the cue')
	}),
	run: (_ctx, args) => {
		const checked = editableItem(args.itemId);
		if (!checked.ok)
			return { ...commandFailure(checked.code, checked.message), itemId: args.itemId };
		const current = checked.item;
		if (current.type !== 'subtitle' || !current.cues) {
			return {
				...commandFailure('invalid', `${args.itemId} is not a subtitle item`),
				itemId: args.itemId
			};
		}
		const cue = current.cues.find((entry) => entry.id === args.cueId);
		if (!cue) {
			return {
				...commandFailure('missing', `Subtitle cue ${args.cueId} does not exist`),
				itemId: args.itemId
			};
		}
		if (cue.text === args.text) {
			return { ok: true, changed: false, itemId: args.itemId, cueId: args.cueId };
		}
		if (
			!updateItemProperties(args.itemId, {
				...detachedCaptionPatch(current),
				cues: current.cues.map((entry) =>
					entry.id === args.cueId ? { ...entry, text: args.text } : entry
				)
			})
		) {
			return {
				...commandFailure('rejected', `Could not update subtitle ${args.itemId}`),
				itemId: args.itemId
			};
		}
		return { ok: true, changed: true, itemId: args.itemId, cueId: args.cueId };
	}
});

const addEffectCommand = defineEditorCommand({
	id: 'effect.add',
	label: m.video_editor_effects_add,
	scope: 'timeline',
	description:
		'Add a GPU visual effect (kind such as gaussian-blur, vignette, grain, vhs, chroma-key, crt or a custom effect id) with optional params to visual itemId. Returns itemId and effectId; later clips do not move.',
	keywords: ['filter', 'blur', 'vignette', 'grain', 'glitch', 'chroma key', 'green screen', 'fx'],
	args: z.object({
		itemId: z.string().min(1).describe('Visual clip id'),
		kind: z.string().min(1).describe('Effect id, with or without the gpu- prefix'),
		params: effectParamsSchema.optional().describe('Effect parameter overrides')
	}),
	run: (_ctx, args) => {
		const checked = editableItem(args.itemId);
		if (!checked.ok)
			return { ...commandFailure(checked.code, checked.message), itemId: args.itemId };
		const resolved = resolveVideoEffectKind(args.kind);
		if (!resolved.ok) return commandFailure('invalid', resolved.message);
		const checkedParams = validateEffectParams(resolved.effectId, args.params, resolved.params);
		if (!checkedParams.ok) return commandFailure('invalid', checkedParams.message);
		const effectId = addEffect(args.itemId, resolved.effectId, checkedParams.params);
		if (!effectId) {
			return {
				...commandFailure('rejected', `Could not add effect to ${args.itemId}`),
				itemId: args.itemId
			};
		}
		if (!resolved.enabled && !updateEffect(args.itemId, effectId, { enabled: false })) {
			return {
				...commandFailure('rejected', `Could not add effect to ${args.itemId}`),
				itemId: args.itemId
			};
		}
		return { ok: true, changed: true, itemId: args.itemId, effectId };
	}
});

const setEffectCommand = defineEditorCommand({
	id: 'effect.set',
	label: m.common_edit,
	scope: 'timeline',
	description:
		'Update params or enabled state on an existing effect instance (effectId) of visual itemId. Omitted fields stay unchanged; later clips do not move.',
	keywords: ['filter', 'adjust effect', 'tweak', 'toggle effect', 'fx', 'parameters'],
	args: z.object({
		itemId: z.string().min(1).describe('Visual clip id'),
		effectId: z.string().min(1).describe('Effect instance id on the clip'),
		params: effectParamsSchema.optional().describe('Effect parameter values to update'),
		enabled: z.boolean().optional().describe('true to enable, false to bypass the effect')
	}),
	run: (_ctx, args) => {
		const checked = editableItem(args.itemId);
		if (!checked.ok)
			return { ...commandFailure(checked.code, checked.message), itemId: args.itemId };
		const effect = checked.item.effects?.find((entry) => entry.id === args.effectId);
		if (!effect) {
			return {
				...commandFailure('missing', `Effect ${args.effectId} does not exist on ${args.itemId}`),
				itemId: args.itemId
			};
		}
		const patch: Parameters<typeof updateEffect>[2] = {};
		if (args.params !== undefined) {
			const checkedParams = validateEffectParams(effect.effectId, args.params, {});
			if (!checkedParams.ok) return commandFailure('invalid', checkedParams.message);
			patch.params = checkedParams.params;
		}
		if (args.enabled !== undefined) patch.enabled = args.enabled;
		if (patch.params === undefined && patch.enabled === undefined) {
			return commandFailure('empty', 'No effect fields were provided');
		}
		const paramsChanged = Object.entries(patch.params ?? {}).some(
			([name, next]) => effect.params[name] !== next
		);
		if (!paramsChanged && (patch.enabled === undefined || patch.enabled === effect.enabled)) {
			return { ok: true, changed: false, itemId: args.itemId, effectId: args.effectId };
		}
		if (!updateEffect(args.itemId, args.effectId, patch)) {
			return {
				...commandFailure('rejected', `Could not update effect ${args.effectId}`),
				itemId: args.itemId
			};
		}
		return { ok: true, changed: true, itemId: args.itemId, effectId: args.effectId };
	}
});

const removeEffectCommand = defineEditorCommand({
	id: 'effect.remove',
	label: m.common_remove,
	scope: 'timeline',
	description:
		'Remove an effect instance (effectId) from visual itemId without affecting other effects or moving clips.',
	keywords: ['delete effect', 'clear filter', 'strip fx', 'remove filter'],
	args: z.object({
		itemId: z.string().min(1).describe('Visual clip id'),
		effectId: z.string().min(1).describe('Effect instance id to remove')
	}),
	run: (_ctx, args) => {
		const checked = editableItem(args.itemId);
		if (!checked.ok)
			return { ...commandFailure(checked.code, checked.message), itemId: args.itemId };
		if (!removeEffect(args.itemId, args.effectId)) {
			return {
				...commandFailure('rejected', `Could not remove effect ${args.effectId}`),
				itemId: args.itemId
			};
		}
		return { ok: true, changed: true, itemId: args.itemId, effectId: args.effectId };
	}
});

export const contentCommands = [
	insertMediaCommand,
	setTextCommand,
	styleTextCommand,
	addShapeCommand,
	addBackgroundCommand,
	importSrtCaptionsCommand,
	setCaptionCueCommand,
	addEffectCommand,
	setEffectCommand,
	removeEffectCommand
];
