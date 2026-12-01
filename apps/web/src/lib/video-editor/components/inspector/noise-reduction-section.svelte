<!-- Noise reduction: enable switch in the header, amount applied on release. -->
<script lang="ts">
	import {
		EditorSwitch,
		HintButton,
		NumberControl,
		Section
	} from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		clampNoiseReductionAmount,
		NOISE_REDUCTION_DEFAULT_AMOUNT,
		resolveNoiseReductionSettings
	} from '#lib/video-editor/audio/audio-noise-reduction.ts';
	import {
		staticFieldGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import { sharedNumber, sharedValue } from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { executeAtomic } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const locked = $derived(targetsLocked(items));
	const enabled = $derived(
		sharedValue(items, (item) => resolveNoiseReductionSettings(item).enabled)
	);
	const amount = $derived(
		sharedNumber(items, (item) => resolveNoiseReductionSettings(item).amount)
	);

	function setEnabled(next: boolean): void {
		if (locked) return;
		const updates = items
			.filter((item) => resolveNoiseReductionSettings(item).enabled !== next)
			.map((item) => ({
				id: item.id,
				patch: {
					audioNoiseReductionEnabled: next,
					audioNoiseReductionAmount: resolveNoiseReductionSettings(item).amount
				}
			}));
		if (updates.length === 0) return;
		executeAtomic('UPDATE_CLIP_AUDIO', () => timelineStore._updateItems(updates));
		onedit();
	}

	// Each amount change reprocesses the preview audio, so it applies on release.
	const amountGesture = staticFieldGesture(
		{ items: () => items, onedit: () => onedit() },
		'UPDATE_CLIP_AUDIO',
		(value, item) => {
			const next = clampNoiseReductionAmount(value);
			const current = resolveNoiseReductionSettings(item);
			return current.amount === next && current.enabled
				? null
				: { audioNoiseReductionAmount: next, audioNoiseReductionEnabled: true };
		}
	);
	const commitOnly = {
		...amountGesture,
		oninput: undefined
	};

	const summary = $derived(
		enabled === null || amount === null
			? m.video_editor_property_mixed()
			: enabled
				? m.video_editor_audio_noise_applied({ amount: String(amount) })
				: undefined
	);
</script>

<Section
	id="inspector.noise-reduction"
	label={m.video_editor_audio_noise_title()}
	{summary}
	{defaultOpen}
>
	{#snippet actions()}
		<HintButton
			label={m.video_editor_audio_noise_description()}
			hint={m.video_editor_audio_noise_description()}
		/>
		<EditorSwitch
			label={m.video_editor_audio_noise_enable()}
			checked={enabled}
			disabled={locked}
			onchange={setEnabled}
		/>
	{/snippet}
	<div class="flex flex-col px-2.5" data-testid="noise-reduction-panel">
		<NumberControl
			label={m.video_editor_audio_noise_amount()}
			disabled={locked || enabled === false}
			value={amount}
			defaultValue={NOISE_REDUCTION_DEFAULT_AMOUNT}
			min={0}
			max={100}
			step={1}
			unit="%"
			{...commitOnly}
		/>
	</div>
</Section>
