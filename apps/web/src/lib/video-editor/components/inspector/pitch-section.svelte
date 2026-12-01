<!-- Pitch: semitones and cents, independent of speed. -->
<script lang="ts">
	import { NumberControl, Section } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		clampAudioPitchCents,
		clampAudioPitchSemitones
	} from '#lib/video-editor/audio/audio-pitch.ts';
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

	// Pitch changes rebuild the preview audio graph; preview at most every 50 ms.
	const PREVIEW_INTERVAL_MS = 50;
	let lastPreview = 0;

	const locked = $derived(targetsLocked(items));
	const semitones = $derived(sharedNumber(items, (item) => item.audioPitchSemitones ?? 0));
	const cents = $derived(sharedNumber(items, (item) => item.audioPitchCents ?? 0));
	const targets = { items: () => items, onedit: () => onedit() };

	function throttled(gesture: ReturnType<typeof numberFieldGesture>) {
		return {
			...gesture,
			oninput: (value: number) => {
				const now = performance.now();
				if (now - lastPreview < PREVIEW_INTERVAL_MS) return;
				lastPreview = now;
				gesture.oninput?.(value);
			}
		};
	}

	const semitoneGesture = throttled(
		numberFieldGesture(
			targets,
			'SET_CLIP_AUDIO_PITCH',
			'audioPitchSemitones',
			clampAudioPitchSemitones
		)
	);
	const centGesture = throttled(
		numberFieldGesture(targets, 'SET_CLIP_AUDIO_PITCH', 'audioPitchCents', clampAudioPitchCents)
	);

	const summary = $derived(
		semitones === 0 && cents === 0
			? undefined
			: [
					semitones === null
						? m.video_editor_property_mixed()
						: semitones
							? `${semitones > 0 ? '+' : ''}${semitones} st`
							: '',
					cents ? `${cents > 0 ? '+' : ''}${cents} ct` : ''
				]
					.filter(Boolean)
					.join(', ')
	);
</script>

<Section id="inspector.pitch" label={m.video_editor_audio_pitch()} {summary} {defaultOpen}>
	<div class="flex flex-col px-2.5">
		<NumberControl
			label={m.video_editor_audio_semitones()}
			disabled={locked}
			value={semitones}
			defaultValue={0}
			min={-12}
			max={12}
			step={1}
			unit="st"
			{...semitoneGesture}
		/>
		<NumberControl
			label={m.video_editor_audio_cents()}
			disabled={locked}
			value={cents}
			defaultValue={0}
			min={-100}
			max={100}
			step={1}
			unit="ct"
			{...centGesture}
		/>
	</div>
</Section>
