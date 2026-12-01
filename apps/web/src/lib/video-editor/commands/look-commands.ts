/*
 * Picture, color, audio and motion commands with explicit arguments: color
 * basics, LUTs and looks, EQ presets, ducking, noise reduction, crop and
 * motion presets. Each calls the action its inspector section,
 * the Color page or the Effects gallery uses.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { normalizeAudioDucking } from '../audio/audio-ducking';
import { AUDIO_EQ_PRESETS, type AudioEqPresetId } from '../audio/audio-eq';
import {
	NOISE_REDUCTION_AMOUNT_MAX,
	NOISE_REDUCTION_AMOUNT_MIN,
	NOISE_REDUCTION_DEFAULT_AMOUNT
} from '../audio/audio-noise-reduction';
import { createEqTargetGesture, type EqTarget } from '../audio/eq-target';
import { BUILT_IN_EFFECT_PRESETS } from '../effects/effect-presets';
import { getGpuEffect } from '../effects/gpu/registry';
import type { GpuParamValue } from '../effects/gpu/types';
import { inspectorAudioTarget } from '../inspector/inspector-sections';
import { mediaPool } from '../media/pool.svelte';
import type { AudioDuckingSettings, CropSettings, TimelineItem } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { executeAtomic } from '../timeline/commands/command-store.svelte';
import { MOTION_PRESETS, type MotionPresetId } from '../timeline/motion-presets';
import {
	addEffect,
	addEffectTemplates,
	setGpuEffectData,
	updateEffect
} from '../timeline/actions/effects';
import { updateItemProperties } from '../timeline/actions/items';
import { applyMotionPreset } from '../timeline/actions/motion-presets';
import {
	animationKeyframeApplications,
	retimeAnimationApplication
} from '../timeline/actions/keyframes';
import { NAMED_EASINGS } from '../timeline/easing';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { commandFailure, defineEditorCommand } from './types';

const itemIds = z.array(z.string().min(1)).min(1).max(200);
const frame = z.number().int().nonnegative();

function editableItems(ids: readonly string[], accept: (item: TimelineItem) => boolean) {
	for (const id of ids) {
		const item = timelineStore.itemById.get(id);
		if (!item || !accept(item)) return m.video_editor_command_reason_select_clip();
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
			return m.video_editor_inspector_locked();
	}
	return true;
}

const visual = (item: TimelineItem) => item.type !== 'audio';
const audible = (item: TimelineItem) => item.type === 'audio' || item.type === 'video';

function rejected() {
	return commandFailure('rejected', m.video_editor_command_reason_unavailable());
}

// Color ---------------------------------------------------------------------------

/** Color controls and the GPU effect parameter each one writes. */
const COLOR_CONTROLS = {
	exposure: ['gpu-exposure', 'exposure'],
	contrast: ['gpu-contrast', 'amount'],
	saturation: ['gpu-saturation', 'amount'],
	temperature: ['gpu-temperature', 'temperature'],
	tint: ['gpu-temperature', 'tint']
} as const;

type ColorControl = keyof typeof COLOR_CONTROLS;
const COLOR_CONTROL_NAMES: readonly ColorControl[] = [
	'exposure',
	'contrast',
	'saturation',
	'temperature',
	'tint'
];

function colorControlSchema(control: ColorControl) {
	const [effectId, name] = COLOR_CONTROLS[control];
	const param = getGpuEffect(effectId)?.schema.find((entry) => entry.name === name);
	const min = param && 'min' in param ? param.min : -10;
	const max = param && 'max' in param ? param.max : 10;
	return z.number().min(min).max(max).optional();
}

/** Writes params on the item's first effect of a kind, adding the effect when missing. */
function writeEffectParams(
	item: TimelineItem,
	effectId: string,
	params: Record<string, GpuParamValue>
): boolean {
	const existing = item.effects?.find((effect) => effect.effectId === effectId);
	if (existing) return updateEffect(item.id, existing.id, { params, enabled: true });
	return addEffect(item.id, effectId, params) !== null;
}

const adjustColorCommand = defineEditorCommand({
	id: 'color.adjust',
	label: m.video_editor_command_color_adjust,
	scope: 'timeline',
	description:
		'Basic color correction on clips, as on the Color page: exposure (stops), contrast and saturation (1 is neutral), temperature and tint (0 is neutral). Adds the effect when missing.',
	args: z
		.object({
			itemIds,
			exposure: colorControlSchema('exposure'),
			contrast: colorControlSchema('contrast'),
			saturation: colorControlSchema('saturation'),
			temperature: colorControlSchema('temperature'),
			tint: colorControlSchema('tint')
		})
		.refine(({ itemIds: _ids, ...values }) => Object.values(values).some((v) => v !== undefined), {
			message: 'pass exposure, contrast, saturation, temperature or tint'
		}),
	enabled: (_ctx, args) => editableItems(args.itemIds, visual),
	run: (_ctx, { itemIds: ids, ...values }) => {
		const byEffect = new Map<string, Record<string, GpuParamValue>>();
		for (const control of COLOR_CONTROL_NAMES) {
			const value = values[control];
			if (value === undefined) continue;
			const [effectId, name] = COLOR_CONTROLS[control];
			byEffect.set(effectId, { ...byEffect.get(effectId), [name]: value });
		}
		const ok = executeAtomic('ADJUST_COLOR', () =>
			ids.every((id) =>
				[...byEffect].every(([effectId, params]) =>
					writeEffectParams(timelineStore.itemById.get(id)!, effectId, params)
				)
			)
		);
		return ok ? { ok: true as const, changed: true, itemIds: ids } : rejected();
	}
});

const lutCommand = defineEditorCommand({
	id: 'color.lut',
	label: m['video_editor_gpu_effect_gpu-lut'],
	scope: 'timeline',
	description:
		'Apply a 3D LUT to clips from the text of a .cube file, at intensity 0 to 1 (default 1). Large LUTs are resampled to 33 points, as on import.',
	args: z.object({
		itemIds,
		cube: z.string().min(20).max(4_000_000),
		name: z.string().max(200).optional(),
		intensity: z.number().min(0).max(1).optional()
	}),
	enabled: (_ctx, args) => editableItems(args.itemIds, visual),
	run: async (_ctx, args) => {
		const { packCubeLutForStorage, parseCubeLut } = await import('../effects/gpu/lut');
		let parsed;
		try {
			parsed = parseCubeLut(args.cube);
		} catch {
			return commandFailure('invalid-lut', m.video_editor_effects_lut_import_failed());
		}
		const stored = packCubeLutForStorage(parsed);
		const data = {
			lutName: args.name ?? parsed.title ?? 'LUT',
			lutSize: stored.size,
			lutData: stored.data,
			intensity: args.intensity ?? 1
		};
		const ok = executeAtomic('APPLY_LUT', () =>
			args.itemIds.every((id) => {
				const item = timelineStore.itemById.get(id)!;
				const existing = item.effects?.find((effect) => effect.effectId === 'gpu-lut');
				const effectId = existing?.id ?? addEffect(id, 'gpu-lut', { intensity: data.intensity });
				return effectId !== null && setGpuEffectData(id, effectId, data);
			})
		);
		return ok ? { ok: true as const, changed: true, itemIds: args.itemIds } : rejected();
	},
	exclusive: true
});

// SAFETY: the built-in preset list is a non-empty constant.
const LOOK_IDS = BUILT_IN_EFFECT_PRESETS.map((preset) => preset.id) as [string, ...string[]];

const lookCommand = defineEditorCommand({
	id: 'color.look',
	label: m.video_editor_command_apply_look,
	scope: 'timeline',
	description:
		'Add a built-in look (an effect preset from the Effects gallery, such as vintage, noir, cold, warm, dramatic or faded) to clips.',
	args: z.object({ itemIds, lookId: z.enum(LOOK_IDS) }),
	enabled: (_ctx, args) => editableItems(args.itemIds, visual),
	run: (_ctx, args) => {
		const preset = BUILT_IN_EFFECT_PRESETS.find((entry) => entry.id === args.lookId)!;
		return addEffectTemplates(args.itemIds, preset.effects)
			? { ok: true as const, changed: true, itemIds: args.itemIds }
			: rejected();
	}
});

// Audio ---------------------------------------------------------------------------

// SAFETY: the EQ preset list is a non-empty constant.
const EQ_PRESET_IDS = AUDIO_EQ_PRESETS.map((preset) => preset.id) as [
	AudioEqPresetId,
	...AudioEqPresetId[]
];

const eqPresetCommand = defineEditorCommand({
	id: 'audio.eq',
	label: m.video_editor_audio_eq_short,
	scope: 'timeline',
	description:
		'Apply an EQ preset (voice-clarity, podcast, dialog-lift, rumble-cut, flat and more) to clips, a track (trackId) or the master bus (master: true).',
	args: z
		.object({
			preset: z.enum(EQ_PRESET_IDS),
			itemIds: itemIds.optional(),
			trackId: z.string().min(1).optional(),
			master: z.literal(true).optional()
		})
		.refine((args) => [args.itemIds, args.trackId, args.master].filter(Boolean).length === 1, {
			message: 'pass exactly one of itemIds, trackId or master'
		}),
	enabled: (_ctx, args) => {
		if (args.itemIds) return editableItems(args.itemIds, audible);
		if (args.trackId)
			return (
				timelineStore.tracks.some((track) => track.id === args.trackId) ||
				m.video_editor_command_reason_unavailable()
			);
		return true;
	},
	run: (_ctx, args) => {
		const target: EqTarget = args.itemIds
			? { kind: 'clip', itemIds: args.itemIds }
			: args.trackId
				? { kind: 'track', trackId: args.trackId }
				: { kind: 'master' };
		const gesture = createEqTargetGesture(
			() => target,
			() => {}
		);
		gesture.begin();
		gesture.commit({
			...AUDIO_EQ_PRESETS.find((preset) => preset.id === args.preset)!.settings,
			enabled: args.preset !== 'flat'
		});
		return { ok: true as const, changed: true };
	}
});

/** The audio that plays for each clip: itself or its linked audio companion. */
function audioTargets(ids: readonly string[]): TimelineItem[] {
	const targets = new Map<string, TimelineItem>();
	for (const id of ids) {
		const item = timelineStore.itemById.get(id);
		if (!item) continue;
		const target = inspectorAudioTarget(item, {
			sequenceItems: timelineStore.items,
			hasAudio: (candidate) =>
				!candidate.mediaId || mediaPool.get(candidate.mediaId)?.hasAudio !== false
		});
		if (target) targets.set(target.id, target);
	}
	return [...targets.values()];
}

const duckingCommand = defineEditorCommand({
	id: 'audio.ducking',
	label: m.video_editor_duck_title,
	scope: 'timeline',
	description:
		'Lower other tracks while these clips play (voice over music). amountDb -60 to -1 (default -9), attack and release in seconds, targetTrackIds limits which tracks duck (default: all others).',
	args: z.object({
		itemIds,
		enabled: z.boolean(),
		amountDb: z.number().min(-60).max(-1).optional(),
		attackSeconds: z.number().min(0).max(5).optional(),
		releaseSeconds: z.number().min(0).max(5).optional(),
		targetTrackIds: z.array(z.string().min(1)).optional()
	}),
	enabled: (_ctx, args) => editableItems(args.itemIds, audible),
	run: (_ctx, args) => {
		const targets = audioTargets(args.itemIds);
		if (targets.length === 0) return rejected();
		executeAtomic('UPDATE_CLIP_AUDIO_DUCKING', () => {
			for (const item of targets) {
				const current = normalizeAudioDucking(item.audioDucking);
				let ducking: AudioDuckingSettings | undefined;
				if (args.enabled) {
					ducking = {
						duckOthersDb: args.amountDb ?? current?.duckOthersDb ?? -9,
						attackSec: args.attackSeconds ?? current?.attackSec ?? 0.08,
						releaseSec: args.releaseSeconds ?? current?.releaseSec ?? 0.25
					};
					const targets = args.targetTrackIds ?? current?.targetTrackIds;
					if (targets) ducking.targetTrackIds = targets;
				}
				updateItemProperties(item.id, { audioDucking: ducking }, 'UPDATE_CLIP_AUDIO_DUCKING');
			}
		});
		return { ok: true as const, changed: true, itemIds: targets.map((item) => item.id) };
	}
});

const noiseReductionCommand = defineEditorCommand({
	id: 'audio.noiseReduction',
	label: m.video_editor_audio_noise_title,
	scope: 'timeline',
	description:
		'Turn noise reduction on or off for the audio of clips, at amount 0 to 100 (default 50).',
	args: z.object({
		itemIds,
		enabled: z.boolean(),
		amount: z.number().min(NOISE_REDUCTION_AMOUNT_MIN).max(NOISE_REDUCTION_AMOUNT_MAX).optional()
	}),
	enabled: (_ctx, args) => editableItems(args.itemIds, audible),
	run: (_ctx, args) => {
		const targets = audioTargets(args.itemIds);
		if (targets.length === 0) return rejected();
		executeAtomic('UPDATE_NOISE_REDUCTION', () => {
			for (const item of targets)
				updateItemProperties(item.id, {
					audioNoiseReductionEnabled: args.enabled,
					audioNoiseReductionAmount:
						args.amount ?? item.audioNoiseReductionAmount ?? NOISE_REDUCTION_DEFAULT_AMOUNT
				});
		});
		return { ok: true as const, changed: true, itemIds: targets.map((item) => item.id) };
	}
});

// Picture and motion --------------------------------------------------------------

const cropEdge = z.number().min(0).max(0.99).optional();

const cropCommand = defineEditorCommand({
	id: 'item.crop',
	label: m.video_editor_crop,
	scope: 'timeline',
	description:
		'Crop a visual clip by fractions of its source on each edge (0 to 0.99; left + right and top + bottom stay below 1). refit scales the cropped region back to the clip box. Animated crops use keyframes.add with cropLeft and friends.',
	args: z.object({
		itemId: z.string().min(1),
		left: cropEdge,
		right: cropEdge,
		top: cropEdge,
		bottom: cropEdge,
		refit: z.boolean().optional()
	}),
	enabled: (_ctx, args) => {
		const allowed = editableItems([args.itemId], visual);
		if (allowed !== true) return allowed;
		const keyframes = timelineStore.itemById.get(args.itemId)?.keyframes ?? {};
		return (
			!(['cropLeft', 'cropRight', 'cropTop', 'cropBottom'] as const).some(
				(property) => keyframes[property]?.frames.length
			) || m.video_editor_command_reason_unavailable()
		);
	},
	run: (_ctx, args) => {
		const item = timelineStore.itemById.get(args.itemId)!;
		const crop: CropSettings = {
			top: args.top ?? item.crop?.top ?? 0,
			right: args.right ?? item.crop?.right ?? 0,
			bottom: args.bottom ?? item.crop?.bottom ?? 0,
			left: args.left ?? item.crop?.left ?? 0
		};
		if (item.crop?.softness !== undefined) crop.softness = item.crop.softness;
		if (args.refit ?? item.crop?.refit) crop.refit = true;
		if (crop.left + crop.right >= 1 || crop.top + crop.bottom >= 1)
			return commandFailure('invalid-crop', 'left + right and top + bottom must stay below 1');
		return updateItemProperties(item.id, { crop }, 'UPDATE_CROP')
			? { ok: true as const, changed: true, itemId: item.id }
			: rejected();
	}
});

// SAFETY: the motion preset list is a non-empty constant.
const MOTION_PRESET_IDS = MOTION_PRESETS.map((preset) => preset.id) as [
	MotionPresetId,
	...MotionPresetId[]
];

const motionPresetCommand = defineEditorCommand({
	id: 'motion.applyPreset',
	label: m.video_editor_command_motion_preset,
	scope: 'timeline',
	description:
		'Animate clips with a motion preset (fade-in, slide-in-left, pop-in, zoom-in, fade-out, pulse and more). mode replace (default) swaps the previous preset, add layers it.',
	args: z.object({
		itemIds,
		presetId: z.enum(MOTION_PRESET_IDS),
		mode: z.enum(['replace', 'add']).optional()
	}),
	enabled: (_ctx, args) => editableItems(args.itemIds, visual),
	run: (_ctx, args) => {
		const result = applyMotionPreset({
			itemIds: [...args.itemIds],
			presetId: args.presetId,
			mode: args.mode ?? 'replace',
			frameWidth: sequenceStore.activeWidth,
			frameHeight: sequenceStore.activeHeight
		});
		return result.ok
			? {
					ok: true as const,
					changed: true,
					itemIds: args.itemIds,
					appliedKeyframes: result.appliedKeyframes
				}
			: commandFailure(result.reason, result.reason);
	}
});

const retimeEasingNames = NAMED_EASINGS.map((entry) => entry.id);

const motionRetimeCommand = defineEditorCommand({
	id: 'motion.retimePreset',
	label: m.video_editor_motion_retime,
	scope: 'timeline',
	description:
		'Change the easing (named curve or cubic-bezier) or the length of a motion preset already applied to clips. Name it by applicationId from item_inspect or by presetId.',
	args: z
		.object({
			itemIds,
			applicationId: z.string().min(1).optional(),
			presetId: z.enum(MOTION_PRESET_IDS).optional(),
			easing: z
				.enum([retimeEasingNames[0]!, ...retimeEasingNames.slice(1), 'cubic-bezier'])
				.optional(),
			bezier: z
				.object({
					x1: z.number().min(0).max(1),
					y1: z.number().min(-2).max(3),
					x2: z.number().min(0).max(1),
					y2: z.number().min(-2).max(3)
				})
				.optional(),
			durationSeconds: z.number().positive().max(60).optional()
		})
		.refine((args) => args.applicationId || args.presetId, 'name applicationId or presetId'),
	enabled: (_ctx, args) => editableItems(args.itemIds, visual),
	run: (_ctx, args) => {
		const items = args.itemIds.flatMap((id) => timelineStore.itemById.get(id) ?? []);
		const application = animationKeyframeApplications(items).find((entry) =>
			args.applicationId
				? entry.applicationId === args.applicationId
				: entry.presetId === args.presetId
		);
		if (!application) return commandFailure('no-preset', m.video_editor_motion_retime_missing());
		const changed = retimeAnimationApplication(args.itemIds, application.applicationId, {
			...(args.easing && {
				easing: {
					type: args.easing,
					config:
						args.easing === 'cubic-bezier' && args.bezier
							? { type: 'cubic-bezier' as const, bezier: args.bezier }
							: null
				}
			}),
			...(args.durationSeconds !== undefined && {
				durationFrames: Math.round(args.durationSeconds * timelineStore.fps)
			})
		});
		return changed
			? { ok: true as const, changed: true, applicationId: application.applicationId }
			: commandFailure('no-change', m.video_editor_motion_retime_no_change());
	}
});

export const lookCommands = [
	adjustColorCommand,
	lutCommand,
	lookCommand,
	eqPresetCommand,
	duckingCommand,
	noiseReductionCommand,
	cropCommand,
	motionPresetCommand,
	motionRetimeCommand
];
