/*
 * Picture, color, audio and motion commands with explicit arguments: color
 * basics, LUTs and looks, EQ presets, ducking, noise reduction, crop and
 * motion presets. Each calls the action its inspector section,
 * the Color page or the Effects gallery uses.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { normalizeAudioDucking } from '../audio/audio-ducking';
import { isSpeechClip } from '../audio/is-speech';
import { AUDIO_EQ_PRESETS, type AudioEqPresetId } from '../audio/audio-eq';
import {
	NOISE_REDUCTION_AMOUNT_MAX,
	NOISE_REDUCTION_AMOUNT_MIN,
	NOISE_REDUCTION_DEFAULT_AMOUNT
} from '../audio/audio-noise-reduction';
import { createEqTargetGesture, type EqTarget } from '../audio/eq-target';
import { BUILT_IN_EFFECT_PRESETS } from '../effects/effect-presets';
import { ALL_BLEND_MODES, type BlendMode } from '../effects/gpu/blend-modes';
import { getGpuEffect } from '../effects/gpu/registry';
import type { GpuParamValue } from '../effects/gpu/types';
import { inspectorAudioTarget } from '../inspector/inspector-sections';
import { mediaPool } from '../media/pool.svelte';
import type { AudioDuckingSettings, CropSettings, TimelineItem } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { execute } from '../timeline/commands/command-store.svelte';
import { MOTION_PRESETS, type MotionPresetId } from '../timeline/motion-presets';
import {
	addEffect,
	addEffectTemplates,
	setGpuEffectData,
	updateEffect
} from '../timeline/actions/effects';
import { applyShapeMask } from '../shapes/mask-actions';
import { clippedItemIdsForMask } from '../shapes/masks';
import { setItemsBlendMode } from '../timeline/actions/item-attributes';
import { updateItemProperties } from '../timeline/actions/items';
import { lowerUnder, soundsOver } from '../timeline/actions/lower-under';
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
		'Basic color correction on visual clips: exposure (stops), contrast and saturation (1 neutral), temperature and tint (0 neutral). Adds the GPU effect if missing; later clips do not move.',
	keywords: ['colour', 'grade', 'grading', 'brightness', 'warmth', 'white balance', 'vibrance'],
	args: z
		.object({
			itemIds,
			exposure: colorControlSchema('exposure').describe('Exposure in stops; 0 is neutral'),
			contrast: colorControlSchema('contrast').describe('Contrast multiplier; 1 is neutral'),
			saturation: colorControlSchema('saturation').describe('Saturation multiplier; 1 is neutral'),
			temperature: colorControlSchema('temperature').describe('Warm/cool shift; 0 is neutral'),
			tint: colorControlSchema('tint').describe('Green/magenta tint; 0 is neutral')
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
		const ok = execute('ADJUST_COLOR', () =>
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
		'Apply a 3D LUT from .cube file text to visual clips at intensity 0 to 1 (default 1). Large LUTs resample to 33 points; later clips do not move.',
	keywords: ['colour', 'grade', 'grading', 'cinematic', 'cube', 'filter', 'film'],
	args: z.object({
		itemIds,
		cube: z.string().min(20).max(4_000_000).describe('Raw text contents of a .cube 3D LUT file'),
		name: z.string().max(200).optional().describe('Display name; defaults to LUT title'),
		intensity: z.number().min(0).max(1).optional().describe('Blend strength 0 to 1; default 1')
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
		const ok = execute('APPLY_LUT', () =>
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
		'Apply a built-in look preset (such as vintage, noir, cold, warm, dramatic or faded) to visual clips. Later clips do not move.',
	keywords: ['colour', 'grade', 'grading', 'filter', 'preset', 'cinematic', 'vintage'],
	args: z.object({
		itemIds,
		lookId: z.enum(LOOK_IDS).describe('Built-in look preset id')
	}),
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
		'Apply an audio EQ preset (voice-clarity, podcast, dialog-lift, rumble-cut, flat and more) to itemIds, a trackId or the master bus (pass exactly one). Later clips do not move.',
	keywords: ['equalizer', 'tone', 'bass', 'treble', 'voice', 'sound'],
	args: z
		.object({
			preset: z.enum(EQ_PRESET_IDS).describe('EQ preset name; flat disables EQ'),
			itemIds: itemIds.optional().describe('Audio or video clip ids'),
			trackId: z.string().min(1).optional().describe('Apply EQ to one track'),
			master: z.literal(true).optional().describe('Set true to apply EQ to the master bus')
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
		'Lower other tracks while these clips play (voice over music). amountDb -60 to -1 (default -9), attackSeconds (default 0.08), releaseSeconds (default 0.25), targetTrackIds defaults to all other tracks.',
	keywords: ['music', 'voiceover', 'lower volume', 'duck', 'auto duck', 'sidechain'],
	args: z.object({
		itemIds,
		enabled: z.boolean(),
		amountDb: z.number().min(-60).max(-1).optional().describe('Attenuation in dB; default -9'),
		attackSeconds: z
			.number()
			.min(0)
			.max(5)
			.optional()
			.describe('Duck fade-down time in seconds; default 0.08'),
		releaseSeconds: z
			.number()
			.min(0)
			.max(5)
			.optional()
			.describe('Recovery time in seconds; default 0.25'),
		targetTrackIds: z
			.array(z.string().min(1))
			.optional()
			.describe('Tracks to duck; omit to duck all other tracks')
	}),
	enabled: (_ctx, args) => editableItems(args.itemIds, audible),
	run: (_ctx, args) => {
		const targets = audioTargets(args.itemIds);
		if (targets.length === 0) return rejected();
		execute('UPDATE_CLIP_AUDIO_DUCKING', () => {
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

const lowerUnderCommand = defineEditorCommand({
	id: 'audio.lowerUnder',
	label: m.video_editor_lower_under,
	scope: 'timeline',
	description:
		'From the music clip: lower itemIds while clips on other tracks play over them. overItemIds defaults to overlapping speech, or every overlapping sound. Stored on those clips, as audio.ducking does. Returns overItemIds it changed.',
	keywords: ['music', 'background', 'duck', 'voice over', 'quieter', 'sidechain'],
	args: z.object({
		itemIds: itemIds.describe('Music clips to lower'),
		enabled: z.boolean(),
		overItemIds: z
			.array(z.string().min(1))
			.min(1)
			.max(5000)
			.optional()
			.describe('Clips that lower the music while they play'),
		amountDb: z.number().min(-60).max(-1).optional().describe('Attenuation in dB; default -9')
	}),
	run: (_ctx, args) => {
		const music = audioTargets(args.itemIds);
		const over = soundsOver(music);
		const speech = over.filter(isSpeechClip);
		const likely = args.enabled && speech.length > 0 ? speech : over;
		const changed = lowerUnder(
			music.map(({ id }) => id),
			args.overItemIds ?? likely.map(({ id }) => id),
			args
		);
		if (changed.length === 0) return rejected();
		return { ok: true as const, changed: true, overItemIds: changed };
	}
});

const noiseReductionCommand = defineEditorCommand({
	id: 'audio.noiseReduction',
	label: m.video_editor_audio_noise_title,
	scope: 'timeline',
	description:
		'Turn noise reduction on or off for clip audio (including linked audio companions) at amount 0 to 100 (default 50). Returns itemIds; later clips do not move.',
	keywords: ['denoise', 'hiss', 'hum', 'background noise', 'clean audio', 'remove noise'],
	args: z.object({
		itemIds,
		enabled: z.boolean(),
		amount: z
			.number()
			.min(NOISE_REDUCTION_AMOUNT_MIN)
			.max(NOISE_REDUCTION_AMOUNT_MAX)
			.optional()
			.describe('Reduction strength 0 to 100; default 50')
	}),
	enabled: (_ctx, args) => editableItems(args.itemIds, audible),
	run: (_ctx, args) => {
		const targets = audioTargets(args.itemIds);
		if (targets.length === 0) return rejected();
		execute('UPDATE_NOISE_REDUCTION', () => {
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
		'Crop a visual clip by source fractions on each edge (0 to 0.99; opposite edges < 1). refit scales the cropped area back to the clip box. For animated crops use keyframes.add with cropLeft/Right/Top/Bottom.',
	keywords: ['reframe', 'zoom', 'trim edges', 'aspect ratio', 'frame'],
	args: z.object({
		itemId: z.string().min(1),
		left: cropEdge.describe('Fraction cropped from left edge (0 to 0.99)'),
		right: cropEdge.describe('Fraction cropped from right edge (0 to 0.99)'),
		top: cropEdge.describe('Fraction cropped from top edge (0 to 0.99)'),
		bottom: cropEdge.describe('Fraction cropped from bottom edge (0 to 0.99)'),
		refit: z.boolean().optional().describe('Scale the cropped region to fill the clip box')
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
		'Animate visual clips with a motion preset (fade-in, slide-in-left, pop-in, zoom-in, fade-out, pulse and more). mode defaults to replace (swaps prior preset); add layers it. Returns appliedKeyframes.',
	keywords: ['animate', 'animation', 'zoom', 'pan', 'slide', 'pop', 'fade'],
	args: z.object({
		itemIds,
		presetId: z.enum(MOTION_PRESET_IDS),
		mode: z
			.enum(['replace', 'add'])
			.optional()
			.describe('replace (default) swaps prior preset; add layers')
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
		'Change the easing curve or durationSeconds of a motion preset already applied to visual clips, identified by applicationId (from item_inspect) or presetId. Later clips do not move.',
	keywords: ['animation', 'easing', 'speed', 'duration', 'curve', 'spring'],
	args: z
		.object({
			itemIds,
			applicationId: z.string().min(1).optional().describe('Applied preset id from item_inspect'),
			presetId: z
				.enum(MOTION_PRESET_IDS)
				.optional()
				.describe('Preset id to match if applicationId is omitted'),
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
				.optional()
				.describe('Control points when easing is cubic-bezier'),
			durationSeconds: z
				.number()
				.positive()
				.max(60)
				.optional()
				.describe('New animation length in seconds')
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

// Masks and blending --------------------------------------------------------------

const maskSetCommand = defineEditorCommand({
	id: 'mask.set',
	label: m.video_editor_shape_use_as_mask,
	scope: 'timeline',
	description:
		'Turn a shape into a mask or edit its settings. enabled defaults to true; appliesTo is "next_layer" (next picture track only) or "everything_below". edge is "clip" or "alpha"; feather (0 to 100 px) implies alpha. Returns clippedItemIds.',
	keywords: [
		'mask',
		'clipping',
		'matte',
		'feather',
		'invert',
		'single layer',
		'next layer',
		'cutout'
	],
	args: z.object({
		itemId: z.string().min(1).describe('Shape item id'),
		enabled: z
			.boolean()
			.optional()
			.describe('true (default) enables or updates the mask; false turns it off and clears scope'),
		appliesTo: z
			.enum(['next_layer', 'everything_below'])
			.optional()
			.describe(
				'next_layer clips only the next picture track below; everything_below clips all lower tracks'
			),
		edge: z
			.enum(['clip', 'alpha'])
			.optional()
			.describe('clip for hard edge, alpha for feathered edge'),
		feather: z
			.number()
			.finite()
			.min(0)
			.max(100)
			.optional()
			.describe('Blur radius in pixels (0 to 100); implies alpha edge'),
		opacity: z
			.number()
			.finite()
			.min(0)
			.max(100)
			.optional()
			.describe('Mask opacity percentage (0 to 100)'),
		invert: z.boolean().optional().describe('Invert the mask silhouette')
	}),
	run: (_ctx, args) => {
		const result = applyShapeMask([args.itemId], {
			enabled: args.enabled ?? true,
			appliesTo: args.appliesTo,
			edge: args.edge,
			feather: args.feather,
			opacity: args.opacity,
			invert: args.invert
		});
		if (!result.ok) {
			const failure = commandFailure(result.code, result.message);
			if (result.itemId) failure.itemId = result.itemId;
			return failure;
		}
		const updated = timelineStore.itemById.get(args.itemId);
		const clippedItemIds = updated
			? clippedItemIdsForMask(updated, timelineStore.items, timelineStore.tracks)
			: [];
		return {
			ok: true as const,
			changed: result.changed,
			itemId: args.itemId,
			clippedItemIds
		};
	}
});

// SAFETY: the built-in blend mode list is a non-empty constant.
const BLEND_MODE_IDS = ALL_BLEND_MODES as readonly [BlendMode, ...BlendMode[]];

const clipBlendCommand = defineEditorCommand({
	id: 'clip.blend',
	label: m.common_blend_mode,
	scope: 'timeline',
	description:
		'Set the compositing blend mode on visual itemId or itemIds (normal, multiply, screen, overlay, soft-light, difference and 19 more). Refuses masks and locked clips; later clips do not move.',
	keywords: [
		'blend',
		'blending',
		'composite',
		'multiply',
		'screen',
		'overlay',
		'darken',
		'lighten'
	],
	args: z
		.object({
			itemId: z.string().min(1).optional().describe('Single visual clip id (or pass itemIds)'),
			itemIds: itemIds.optional().describe('Multiple visual clip ids'),
			mode: z.enum(BLEND_MODE_IDS).describe('Blend mode (normal clears custom blending)')
		})
		.refine((args) => Boolean(args.itemId) || Boolean(args.itemIds?.length), {
			message: 'pass itemId or itemIds'
		}),
	run: (_ctx, args) => {
		const targetIds = [
			...new Set([...(args.itemId ? [args.itemId] : []), ...(args.itemIds ?? [])])
		];
		const result = setItemsBlendMode(targetIds, args.mode);
		if (result.status === 'missing') {
			return {
				...commandFailure(
					'missing',
					`Timeline item ${result.itemId} does not exist in the active sequence.`
				),
				itemId: result.itemId
			};
		}
		if (result.status === 'locked') {
			return {
				...commandFailure('locked', `Timeline item ${result.itemId} is on a locked track.`),
				itemId: result.itemId
			};
		}
		if (result.status === 'mask') {
			return {
				...commandFailure(
					'invalid',
					`Timeline item ${result.itemId} is a mask; masks always blend normally.`
				),
				itemId: result.itemId
			};
		}
		if (result.status === 'unsupported') {
			const item = timelineStore.itemById.get(result.itemId);
			return {
				...commandFailure(
					'invalid',
					`Timeline item ${result.itemId} is a ${item?.type ?? 'non-visual'} item and cannot use a blend mode.`
				),
				itemId: result.itemId
			};
		}
		return {
			ok: true as const,
			changed: result.status === 'changed',
			itemIds: targetIds,
			mode: args.mode
		};
	}
});

export const lookCommands = [
	adjustColorCommand,
	lutCommand,
	lookCommand,
	eqPresetCommand,
	duckingCommand,
	lowerUnderCommand,
	noiseReductionCommand,
	cropCommand,
	motionPresetCommand,
	motionRetimeCommand,
	maskSetCommand,
	clipBlendCommand
];
