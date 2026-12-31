/*
 * Project, range, marker and template commands with explicit arguments. They
 * call the same actions as Project settings, the ruler and the template
 * inspector; agents use them through the command registry.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { mediaPool } from '../media/pool.svelte';
import { updateProjectCanvas } from '../project/canvas-settings';
import {
	MAX_PROJECT_HEIGHT,
	MAX_PROJECT_WIDTH,
	MIN_PROJECT_HEIGHT,
	MIN_PROJECT_WIDTH
} from '../project/project-presets';
import type { CompositionControlOverrides, TimelineItem } from '../project/types';
import { nestSequence } from '../sequences/sequence-actions';
import {
	addCompositionControl,
	removeCompositionControl
} from '../sequences/composition-control-actions';
import {
	compositionControlKey,
	getCompositionControlCandidates
} from '../sequences/composition-controls';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { execute } from '../timeline/commands/command-store.svelte';
import {
	addMarker,
	removeMarker,
	setInPoint,
	setOutPoint,
	updateItemProperties,
	updateMarker
} from '../timeline/actions/items';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { loadNumberedWords, spokenFrames } from '../transcript/speech-workflow.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { shortcutCommandLabels as labels } from './shortcut-labels';
import { commandFailure, defineEditorCommand } from './types';

const frame = z.number().int().nonnegative();
const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i, 'expected a #rrggbb color');

function unavailable(code: string) {
	return commandFailure(code, m.video_editor_command_reason_unavailable());
}

const canvasCommand = defineEditorCommand({
	id: 'project.canvas',
	label: m.video_editor_menu_project_settings,
	scope: 'global',
	description:
		'Set the project canvas size in pixels (for example 1080x1920 for vertical) and backgroundColor (#rrggbb). Frame rate is fixed at project creation; clips do not move.',
	keywords: ['resize', 'resolution', 'aspect ratio', 'vertical', '1080x1920', 'dimensions'],
	args: z
		.object({
			width: z
				.number()
				.int()
				.min(MIN_PROJECT_WIDTH)
				.max(MAX_PROJECT_WIDTH)
				.optional()
				.describe('Canvas width in pixels'),
			height: z
				.number()
				.int()
				.min(MIN_PROJECT_HEIGHT)
				.max(MAX_PROJECT_HEIGHT)
				.optional()
				.describe('Canvas height in pixels'),
			backgroundColor: hexColor.optional().describe('Canvas background #rrggbb color')
		})
		.refine((args) => Object.values(args).some((value) => value !== undefined), {
			message: 'pass width, height or backgroundColor'
		}),
	run: (_ctx, args) =>
		updateProjectCanvas(args)
			? { ok: true as const, changed: true, ...sequenceStore.rootResolution }
			: unavailable('rejected')
});

const setRangeCommand = defineEditorCommand({
	id: 'range.set',
	palette: false,
	label: labels.MARK_IN,
	scope: 'timeline',
	description:
		'Set the timeline In and Out range markers in sequence frames (outFrame is exclusive). Pass null to clear a point or omit it to keep it; does not move clips.',
	keywords: ['in point', 'out point', 'mark', 'selection', 'loop', 'extract'],
	args: z.object({
		inFrame: frame
			.nullable()
			.optional()
			.describe('Inclusive start sequence frame, or null to clear'),
		outFrame: frame.nullable().optional().describe('Exclusive end sequence frame, or null to clear')
	}),
	enabled: (_ctx, args) => {
		const start = args.inFrame === undefined ? timelineStore.inPoint : args.inFrame;
		const end = args.outFrame === undefined ? timelineStore.outPoint : args.outFrame;
		return start === null || end === null || start < end || m.video_editor_source_marks_needed();
	},
	run: (_ctx, args) => {
		execute('SET_IN_OUT', () => {
			if (args.inFrame !== undefined) setInPoint(args.inFrame);
			if (args.outFrame !== undefined) setOutPoint(args.outFrame);
		});
		return {
			ok: true as const,
			changed: true,
			inFrame: timelineStore.inPoint,
			outFrame: timelineStore.outPoint
		};
	}
});

type MarkerPatch = Parameters<typeof updateMarker>[1];

const setMarkerCommand = defineEditorCommand({
	id: 'marker.set',
	palette: false,
	label: labels.ADD_MARKER,
	scope: 'timeline',
	description:
		'Add a timeline marker (omit markerId, pass frame in sequence frames) or update an existing markerId. Markers export as chapters; returns markerId without moving clips.',
	keywords: ['bookmark', 'chapter', 'label', 'note', 'add marker'],
	args: z.object({
		markerId: z
			.string()
			.min(1)
			.optional()
			.describe('Existing marker id to update; omit to create one'),
		frame: frame.optional().describe('Position in sequence frames (required when adding)'),
		label: z.string().max(200).optional().describe('Chapter or marker label'),
		color: hexColor.optional().describe('Marker #rrggbb color')
	}),
	enabled: (_ctx, args) => {
		if (args.markerId)
			return (
				timelineStore.markers.some((marker) => marker.id === args.markerId) ||
				m.video_editor_command_reason_select_marker()
			);
		return args.frame !== undefined || m.video_editor_command_reason_unavailable();
	},
	run: (_ctx, args) => {
		const patch: MarkerPatch = {};
		if (args.frame !== undefined) patch.frame = args.frame;
		if (args.label !== undefined) patch.label = args.label;
		if (args.color !== undefined) patch.color = args.color;
		const markerId = execute('SET_MARKER', () => {
			const id = args.markerId ?? addMarker(args.frame ?? 0);
			updateMarker(id, patch);
			return id;
		});
		return { ok: true as const, changed: true, markerId };
	}
});

const deleteMarkersCommand = defineEditorCommand({
	id: 'marker.delete',
	label: labels.REMOVE_MARKER,
	scope: 'timeline',
	description:
		'Remove one or more timeline markers by markerIds. Does not move clips; returns removed markerIds.',
	keywords: ['remove', 'bookmark', 'chapter', 'clear'],
	args: z.object({ markerIds: z.array(z.string().min(1)).min(1) }),
	enabled: (_ctx, args) =>
		args.markerIds.every((id) => timelineStore.markers.some((marker) => marker.id === id)) ||
		m.video_editor_command_reason_select_marker(),
	run: (_ctx, args) => {
		execute('REMOVE_MARKERS', () => {
			for (const id of args.markerIds) removeMarker(id);
		});
		return { ok: true as const, changed: true, markerIds: args.markerIds };
	}
});

/** Resolves template field values keyed by control id or name; null when a key is unknown. */
export function controlOverrides(
	compositionId: string,
	fields: Record<string, string>,
	current: CompositionControlOverrides | undefined
): { overrides: CompositionControlOverrides } | { error: string } {
	const controls =
		sequenceStore.compositionById.get(compositionId)?.compositionControls?.controls ?? [];
	const overrides = { ...current };
	for (const [key, value] of Object.entries(fields)) {
		const control = controls.find((entry) => entry.id === key || entry.name === key);
		if (!control)
			return {
				error: `unknown template field ${key}; fields are ${controls.map((entry) => entry.name).join(', ') || 'none'}`
			};
		if (control.kind === 'color' && !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value))
			return {
				error: `template field ${control.name} expects a #rrggbb color`
			};
		if (control.kind === 'image' && !mediaPool.get(value)?.tags.includes('image'))
			return {
				error: `template field ${control.name} expects the id of an image in this project`
			};
		overrides[control.id] = value;
	}
	return { overrides };
}

function templateItem(itemId: string): TimelineItem | null {
	const item = timelineStore.itemById.get(itemId);
	return item?.type === 'composition' && item.compositionId ? item : null;
}

const placeTemplateCommand = defineEditorCommand({
	id: 'template.place',
	label: m.video_editor_command_template_place,
	scope: 'timeline',
	description:
		'Insert a nested sequence or template (compositionId) at a sequence frame, or when numbered words are spoken, and optionally fill published fields by name or control id. Returns itemIds (first is visual); later clips do not move.',
	keywords: ['insert', 'composition', 'motion graphic', 'lower third', 'title'],
	args: z.object({
		compositionId: z.string().min(1).describe('Sequence or template id from editor_context'),
		frame: frame.optional().describe('Start position in sequence frames'),
		words: z
			.string()
			.min(1)
			.optional()
			.describe('Start when these numbered words do, such as "40", instead of at frame'),
		trackId: z.string().min(1).optional().describe('Target track id; omit for automatic placement'),
		fields: z
			.record(z.string(), z.string().max(2000))
			.optional()
			.describe('Field overrides keyed by field name or control id')
	}),
	enabled: (_ctx, args) =>
		(sequenceStore.compositionById.has(args.compositionId) &&
			args.compositionId !== sequenceStore.activeSequenceId) ||
		m.video_editor_command_reason_unavailable(),
	prepare: async ({ words }) => {
		if (words) await loadNumberedWords();
	},
	run: (_ctx, args) => {
		const resolved = controlOverrides(args.compositionId, args.fields ?? {}, undefined);
		if ('error' in resolved) return commandFailure('invalid-field', resolved.error);
		const spoken = args.words ? spokenFrames(args.words) : undefined;
		if (spoken && !spoken.ok) return commandFailure('invalid-words', spoken.message);
		const start = args.frame ?? spoken?.start;
		if (start === undefined || (spoken && args.frame !== undefined))
			return commandFailure('invalid-start', 'give either frame or words');
		const itemIds = execute('INSERT_TEMPLATE', () => {
			const ids = nestSequence(args.compositionId, start, args.trackId);
			const visual = ids.find((id) => templateItem(id));
			if (visual && Object.keys(resolved.overrides).length > 0)
				updateItemProperties(visual, { compositionControlOverrides: resolved.overrides });
			return ids;
		});
		return itemIds.length > 0
			? { ok: true as const, changed: true, itemIds }
			: unavailable('rejected');
	}
});

const setTemplateFieldsCommand = defineEditorCommand({
	id: 'template.setFields',
	label: m.video_editor_template_fields,
	scope: 'timeline',
	description:
		'Update template field values on a placed template itemId, keyed by field name or control id. Set reset true to restore defaults before applying fields; later clips do not move.',
	keywords: ['edit', 'text', 'override', 'composition', 'lower third'],
	args: z.object({
		itemId: z.string().min(1).describe('Placed template composition item id'),
		fields: z
			.record(z.string(), z.string().max(2000))
			.describe('Values keyed by field name or control id'),
		reset: z
			.boolean()
			.optional()
			.describe('Reset all fields to template defaults first; default false')
	}),
	enabled: (_ctx, args) => {
		const item = templateItem(args.itemId);
		if (!item) return m.video_editor_command_reason_select_clip();
		return (
			!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks) ||
			m.video_editor_inspector_locked()
		);
	},
	run: (_ctx, args) => {
		const item = templateItem(args.itemId)!;
		const resolved = controlOverrides(
			item.compositionId!,
			args.fields,
			args.reset ? undefined : item.compositionControlOverrides
		);
		if ('error' in resolved) return commandFailure('invalid-field', resolved.error);
		const overrides = Object.keys(resolved.overrides).length > 0 ? resolved.overrides : undefined;
		updateItemProperties(
			item.id,
			{ compositionControlOverrides: overrides },
			'UPDATE_COMPOSITION_CONTROL_OVERRIDE'
		);
		return { ok: true as const, changed: true, itemId: item.id };
	}
});

const fieldTarget = {
	itemId: z
		.string()
		.min(1)
		.describe('Text, shape or image layer id inside the open nested sequence'),
	property: z.enum([
		'text.text',
		'text.color',
		'shape.fillColor',
		'shape.strokeColor',
		'image.mediaId'
	]),
	spanIndex: z
		.number()
		.int()
		.min(0)
		.max(31)
		.optional()
		.describe('0-based line index for multi-line text templates; omit for plain text or shapes')
};

/** Template fields belong to the open nested sequence; the main timeline has none. */
function fieldSequenceReason(itemId: string): true | string {
	if (!sequenceStore.activeSequence) return m.video_editor_template_fields_hint_nested();
	return timelineStore.itemById.has(itemId) || m.video_editor_command_reason_select_clip();
}

const addTemplateFieldCommand = defineEditorCommand({
	id: 'template.addField',
	label: m.video_editor_template_field_add,
	scope: 'timeline',
	description:
		'Publish a layer property of the open nested sequence as a template field that placed copies can override. Returns controlId; name defaults to the layer label.',
	keywords: ['publish', 'expose', 'control', 'composition', 'customizable'],
	args: z.object({
		...fieldTarget,
		name: z
			.string()
			.trim()
			.min(1)
			.max(120)
			.optional()
			.describe('Field display name; defaults to layer label')
	}),
	enabled: (_ctx, args) => fieldSequenceReason(args.itemId),
	run: (_ctx, args) => {
		const sequence = sequenceStore.activeSequence!;
		const key = compositionControlKey({ targetItemId: args.itemId, ...args });
		const candidate = getCompositionControlCandidates(timelineStore.items).find(
			(entry) => compositionControlKey(entry) === key
		);
		if (!candidate) return commandFailure('no-field', m.video_editor_template_field_unavailable());
		const id = addCompositionControl(sequence.id, {
			...candidate,
			name: args.name ?? candidate.targetLabel
		});
		return id ? { ok: true as const, changed: true, controlId: id } : unavailable('exists');
	}
});

const removeTemplateFieldCommand = defineEditorCommand({
	id: 'template.removeField',
	label: m.video_editor_template_field_unpublish,
	scope: 'timeline',
	description:
		'Stop publishing a layer property as a template field in the open nested sequence. Does not delete the layer.',
	keywords: ['unpublish', 'delete', 'control', 'composition'],
	args: z.object(fieldTarget),
	enabled: (_ctx, args) => fieldSequenceReason(args.itemId),
	run: (_ctx, args) => {
		const sequence = sequenceStore.activeSequence!;
		const key = compositionControlKey({ targetItemId: args.itemId, ...args });
		const control = sequence.compositionControls?.controls.find(
			(entry) => compositionControlKey(entry) === key
		);
		return control && removeCompositionControl(sequence.id, control.id)
			? { ok: true as const, changed: true }
			: unavailable('missing');
	}
});

export const projectCommands = [
	canvasCommand,
	setRangeCommand,
	setMarkerCommand,
	deleteMarkersCommand,
	placeTemplateCommand,
	setTemplateFieldsCommand,
	addTemplateFieldCommand,
	removeTemplateFieldCommand
];
