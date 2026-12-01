<!-- Advanced audio: the curve of the fade-in and fade-out. The timeline fade handles edit the same values. -->
<script lang="ts">
	import { NumberControl, Section } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		numberFieldGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import { sharedNumber } from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const locked = $derived(targetsLocked(items));
	const targets = { items: () => items, onedit: () => onedit() };
	const clampCurve = (value: number) => Math.max(-1, Math.min(1, value));
	const clampBias = (value: number) => Math.max(0.04, Math.min(0.96, value));

	const controls = [
		{
			field: 'audioFadeInCurve',
			label: m.video_editor_audio_fade_in_curve(),
			fallback: 0,
			min: -1,
			max: 1,
			gesture: numberFieldGesture(
				targets,
				'SET_CLIP_AUDIO_FADE_SHAPE',
				'audioFadeInCurve',
				clampCurve
			)
		},
		{
			field: 'audioFadeInCurveX',
			label: m.video_editor_audio_fade_in_bias(),
			fallback: 0.52,
			min: 0.04,
			max: 0.96,
			gesture: numberFieldGesture(
				targets,
				'SET_CLIP_AUDIO_FADE_SHAPE',
				'audioFadeInCurveX',
				clampBias,
				0.52
			)
		},
		{
			field: 'audioFadeOutCurve',
			label: m.video_editor_audio_fade_out_curve(),
			fallback: 0,
			min: -1,
			max: 1,
			gesture: numberFieldGesture(
				targets,
				'SET_CLIP_AUDIO_FADE_SHAPE',
				'audioFadeOutCurve',
				clampCurve
			)
		},
		{
			field: 'audioFadeOutCurveX',
			label: m.video_editor_audio_fade_out_bias(),
			fallback: 0.52,
			min: 0.04,
			max: 0.96,
			gesture: numberFieldGesture(
				targets,
				'SET_CLIP_AUDIO_FADE_SHAPE',
				'audioFadeOutCurveX',
				clampBias,
				0.52
			)
		}
	] as const;
</script>

<Section id="inspector.fade-shapes" label={m.video_editor_audio_fade_shape()} {defaultOpen}>
	<div class="flex flex-col px-2.5">
		{#each controls as control (control.field)}
			<NumberControl
				label={control.label}
				disabled={locked}
				value={sharedNumber(items, (item) => item[control.field] ?? control.fallback, 0.001)}
				defaultValue={control.fallback}
				min={control.min}
				max={control.max}
				step={0.01}
				{...control.gesture}
			/>
		{/each}
	</div>
</Section>
