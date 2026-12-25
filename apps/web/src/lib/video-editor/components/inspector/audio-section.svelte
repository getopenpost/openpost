<!-- Audio essentials: volume, Enhance voice with strength, and audio fades. -->
<script lang="ts">
	import {
		ControlRow,
		NumberControl,
		Section,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { loudnessAnalysis } from '#lib/video-editor/audio/loudness-analysis.svelte.ts';
	import { ENHANCE_VOICE_DEFAULT_STRENGTH } from '#lib/video-editor/audio/voice-enhance.ts';
	import {
		animatedPropertyGesture,
		numberFieldGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import {
		resolveInActiveSequence,
		sharedNumber,
		sharedValue
	} from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import { dbToLinearGain, linearGainToDb } from '#lib/video-editor/media/clip-fades.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { createPropertyGesture } from '#lib/video-editor/timeline/actions/property-gesture.ts';
	import {
		enhanceVoiceUpdates,
		refreshEnhanceVoiceLoudness
	} from '#lib/video-editor/timeline/actions/voice-enhance.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import PropertyKeyframeButton from '../property-keyframe-button.svelte';
	import ClipSourceTrackRow from '../clip-source-track-row.svelte';

	let {
		items,
		defaultOpen,
		offerEnhanceVoice,
		onedit
	}: {
		items: TimelineItem[];
		defaultOpen: boolean;
		/** Speech audio offers Enhance voice. */
		offerEnhanceVoice: boolean;
		onedit: () => void;
	} = $props();

	const locked = $derived(targetsLocked(items));
	const resolved = $derived(resolveInActiveSequence(items));
	const volumeDb = $derived(
		sharedNumber(items, (item) => linearGainToDb((resolved.get(item.id) ?? item).volume ?? 1), 0.01)
	);
	const fadeLimit = $derived(
		Math.max(0, Math.min(...items.map((item) => item.durationInFrames / timelineStore.fps)))
	);
	const fadeIn = $derived(sharedNumber(items, (item) => item.audioFadeIn ?? 0, 0.001));
	const fadeOut = $derived(sharedNumber(items, (item) => item.audioFadeOut ?? 0, 0.001));
	const enhanced = $derived(sharedValue(items, (item) => item.audioEnhanceVoice !== undefined));
	const strength = $derived(
		sharedNumber(
			items.filter((item) => item.audioEnhanceVoice),
			(item) => item.audioEnhanceVoice!.strength,
			0.001
		)
	);

	const targets = { items: () => items, onedit: () => onedit() };
	const volumeGesture = animatedPropertyGesture(targets, (db) => ({
		volume: dbToLinearGain(Math.max(-60, Math.min(12, db)))
	}));
	const clampFade = (value: number) => Math.max(0, Math.min(fadeLimit, value));
	const fadeInGesture = numberFieldGesture(
		targets,
		'SET_CLIP_AUDIO_FADES',
		'audioFadeIn',
		clampFade
	);
	const fadeOutGesture = numberFieldGesture(
		targets,
		'SET_CLIP_AUDIO_FADES',
		'audioFadeOut',
		clampFade
	);
	const strengthGesture = createPropertyGesture({
		enabled: () => !locked && items.some((item) => item.audioEnhanceVoice),
		command: () => ({
			type: 'ENHANCE_VOICE',
			payload: { ids: items.map((item) => item.id) }
		}),
		write: (value, phase) => {
			// The chain rebuilds preview noise reduction; apply it once, on release.
			if (phase === 'input') return;
			const enhancedItems = items.filter((item) => item.audioEnhanceVoice);
			const updates = enhanceVoiceUpdates(enhancedItems, { enabled: true, strength: value });
			if (updates.length > 0) timelineStore._updateItems(updates);
			refreshEnhanceVoiceLoudness(enhancedItems.map((item) => item.id));
		},
		onedit: () => onedit()
	});

	function toggleEnhance(next: boolean): void {
		void editorCommands.invoke('audio.enhanceVoice', {
			itemIds: items.map((item) => item.id),
			enabled: next
		});
	}

	const soundIds = $derived(items.filter((item) => item.type === 'audio').map((item) => item.id));

	function shiftSound(milliseconds: number): void {
		void editorCommands.invoke('audio.nudge', { itemIds: soundIds, milliseconds });
	}

	const summary = $derived(
		[
			volumeDb === null
				? m.common_mixed()
				: Math.abs(volumeDb) >= 0.05
					? `${volumeDb > 0 ? '+' : ''}${volumeDb.toFixed(1)} dB`
					: '',
			enhanced ? m.video_editor_enhance_voice() : ''
		]
			.filter(Boolean)
			.join(', ') || undefined
	);
</script>

<Section id="inspector.audio" label={m.common_audio()} {summary} {defaultOpen}>
	<div class="flex flex-col px-2.5" data-testid="clip-audio-core-section">
		<ClipSourceTrackRow {items} />
		<NumberControl
			label={m.video_editor_clip_volume()}
			disabled={locked}
			value={volumeDb}
			defaultValue={0}
			min={-60}
			max={12}
			step={0.1}
			unit="dB"
			{...volumeGesture}
		>
			{#snippet keyframe()}
				<PropertyKeyframeButton
					{items}
					property="volume"
					label={m.video_editor_clip_volume()}
					{onedit}
				/>
			{/snippet}
		</NumberControl>
		{#if offerEnhanceVoice}
			<SwitchRow
				label={m.video_editor_enhance_voice()}
				tooltip={m.video_editor_enhance_voice_hint()}
				checked={enhanced}
				disabled={locked}
				onchange={toggleEnhance}
			/>
			{#if enhanced !== false}
				<NumberControl
					label={m.common_strength()}
					disabled={locked}
					value={strength}
					defaultValue={ENHANCE_VOICE_DEFAULT_STRENGTH}
					min={0}
					max={1}
					step={0.01}
					displayScale={100}
					unit="%"
					{...strengthGesture}
				/>
				{#if loudnessAnalysis.busy}
					<p class="py-0.5 text-xs text-[var(--video-editor-muted)]" role="status">
						{m.video_editor_enhance_voice_measuring()}
					</p>
				{/if}
			{/if}
		{/if}
		<NumberControl
			label={m.video_editor_audio_fade_in()}
			disabled={locked}
			value={fadeIn}
			defaultValue={0}
			min={0}
			max={fadeLimit}
			step={0.05}
			unit="s"
			{...fadeInGesture}
		/>
		<NumberControl
			label={m.video_editor_audio_fade_out()}
			disabled={locked}
			value={fadeOut}
			defaultValue={0}
			min={0}
			max={fadeLimit}
			step={0.05}
			unit="s"
			{...fadeOutGesture}
		/>
		{#if soundIds.length > 0}
			<ControlRow label={m.video_editor_audio_nudge()} disabled={locked}>
				<div class="flex gap-0.5" dir="ltr">
					{#each [-10, -1, 1, 10] as step (step)}
						{@const amount = `${step > 0 ? '+' : '−'}${Math.abs(step)}`}
						<Button
							type="button"
							variant="ghost"
							size="xs"
							class="h-[22px]! px-1.5! tabular-nums [@media(pointer:coarse)]:h-11!"
							disabled={locked}
							aria-label="{m.video_editor_audio_nudge()} {amount}"
							onclick={() => shiftSound(step)}
						>
							{amount}
						</Button>
					{/each}
				</div>
			</ControlRow>
		{/if}
	</div>
</Section>
