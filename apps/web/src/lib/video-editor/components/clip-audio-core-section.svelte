<script lang="ts">
	import PropertyKeyframeButton from './property-keyframe-button.svelte';
	import ClipSourceTrackRow from './clip-source-track-row.svelte';
	import { NumberControl, Section } from '$lib/components/editor-density';
	import { m } from '$lib/paraglide/messages';
	import {
		clampAudioPitchCents,
		clampAudioPitchSemitones
	} from '$lib/video-editor/audio/audio-pitch';
	import { dbToLinearGain, linearGainToDb } from '$lib/video-editor/media/clip-fades';
	import type { TimelineItem } from '$lib/video-editor/project/types';
	import { resolveAnimatedItemLocalAt } from '$lib/video-editor/timeline/animated-properties';
	import { updateAnimatedPropertiesLive } from '$lib/video-editor/timeline/actions/keyframes';
	import { createPropertyGesture } from '$lib/video-editor/timeline/actions/property-gesture';
	import { autoKeyframeStore } from '$lib/video-editor/timeline/stores/auto-keyframe-store.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';

	let { audioItems, onedit }: { audioItems: TimelineItem[]; onedit: () => void } = $props();

	type StaticAudioField =
		| 'audioFadeIn'
		| 'audioFadeOut'
		| 'audioPitchSemitones'
		| 'audioPitchCents';

	// Pitch changes rebuild the preview audio graph; preview at most every 50 ms.
	const PITCH_PREVIEW_INTERVAL_MS = 50;

	const selectedIds = $derived(audioItems.map((item) => item.id));
	let lastPitchPreview = 0;

	function resolvedVolume(item: TimelineItem): number {
		return (
			resolveAnimatedItemLocalAt(item, timelineStore.currentFrame, {
				fps: timelineStore.fps,
				frameWidth: 1920,
				frameHeight: 1080,
				items: timelineStore.items
			}).volume ?? 1
		);
	}

	function mixedValue(valueFor: (item: TimelineItem) => number): number | null {
		if (audioItems.length === 0) return null;
		const values = audioItems.map(valueFor);
		const first = values[0] ?? 0;
		return values.every((value) => Math.abs(value - first) < 0.01) ? first : null;
	}

	const fadeLimit = $derived(
		audioItems.length === 0
			? 0
			: Math.max(
					0,
					Math.min(...audioItems.map((item) => item.durationInFrames / timelineStore.fps))
				)
	);

	function clampStatic(field: StaticAudioField, value: number): number {
		if (field === 'audioPitchSemitones') return clampAudioPitchSemitones(value);
		if (field === 'audioPitchCents') return clampAudioPitchCents(value);
		return Math.max(0, Math.min(fadeLimit, value));
	}

	const gainGesture = createPropertyGesture({
		enabled: () => audioItems.length > 0,
		command: () => ({
			type: 'SET_ANIMATED_PROPERTIES',
			payload: { ids: selectedIds, properties: ['volume'] }
		}),
		write: (db) => {
			const volume = dbToLinearGain(Math.max(-60, Math.min(12, db)));
			for (const item of audioItems) {
				updateAnimatedPropertiesLive(item.id, timelineStore.currentFrame, { volume }, (property) =>
					autoKeyframeStore.isEnabled(item.id, property)
				);
			}
		},
		onedit: () => onedit()
	});

	/** One undo entry and one autosave per gesture on a non-animated audio field. */
	function staticGesture(field: StaticAudioField) {
		return createPropertyGesture({
			enabled: () => audioItems.length > 0,
			command: () => ({
				type: 'SET_CLIP_AUDIO_PROPERTIES',
				payload: { ids: selectedIds, property: field }
			}),
			write: (value, phase) => {
				if (field.startsWith('audioPitch') && phase === 'input') {
					const now = performance.now();
					if (now - lastPitchPreview < PITCH_PREVIEW_INTERVAL_MS) return;
					lastPitchPreview = now;
				}
				const safe = clampStatic(field, value);
				const updates = audioItems
					.filter((item) => Math.abs((item[field] ?? 0) - safe) >= 0.001)
					.map((item) => ({ id: item.id, patch: { [field]: safe } }));
				if (updates.length > 0) timelineStore._updateItems(updates);
			},
			onedit: () => onedit()
		});
	}

	const fadeInGesture = staticGesture('audioFadeIn');
	const fadeOutGesture = staticGesture('audioFadeOut');
	const semitoneGesture = staticGesture('audioPitchSemitones');
	const centGesture = staticGesture('audioPitchCents');

	const semitones = $derived(mixedValue((item) => item.audioPitchSemitones ?? 0));
	const cents = $derived(mixedValue((item) => item.audioPitchCents ?? 0));
	const pitchSummary = $derived(
		semitones === 0 && cents === 0
			? undefined
			: [
					semitones === null
						? m.video_editor_property_mixed()
						: `${semitones > 0 ? '+' : ''}${semitones} st`,
					cents ? `${cents > 0 ? '+' : ''}${cents} ct` : ''
				]
					.filter(Boolean)
					.join(', ')
	);
</script>

{#if audioItems.length > 0}
	<div class="flex flex-col" data-testid="clip-audio-core-section">
		<Section id="inspector.audio" label={m.video_editor_property_audio()}>
			<div class="flex flex-col px-2.5">
				<ClipSourceTrackRow items={audioItems} />
				<NumberControl
					label={m.video_editor_clip_volume()}
					value={mixedValue((item) => linearGainToDb(resolvedVolume(item)))}
					defaultValue={0}
					min={-60}
					max={12}
					step={0.1}
					unit="dB"
					{...gainGesture}
				>
					{#snippet keyframe()}
						<PropertyKeyframeButton
							items={audioItems}
							property="volume"
							label={m.video_editor_clip_volume()}
							{onedit}
						/>
					{/snippet}
				</NumberControl>
				<NumberControl
					label={m.video_editor_fade_in()}
					value={mixedValue((item) => item.audioFadeIn ?? 0)}
					defaultValue={0}
					min={0}
					max={fadeLimit}
					step={0.05}
					unit="s"
					{...fadeInGesture}
				/>
				<NumberControl
					label={m.video_editor_fade_out()}
					value={mixedValue((item) => item.audioFadeOut ?? 0)}
					defaultValue={0}
					min={0}
					max={fadeLimit}
					step={0.05}
					unit="s"
					{...fadeOutGesture}
				/>
			</div>
		</Section>
		<Section
			id="inspector.audio.pitch"
			label={m.video_editor_audio_pitch()}
			summary={pitchSummary}
			defaultOpen={false}
		>
			<div class="flex flex-col px-2.5">
				<NumberControl
					label={m.video_editor_audio_semitones()}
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
	</div>
{/if}
