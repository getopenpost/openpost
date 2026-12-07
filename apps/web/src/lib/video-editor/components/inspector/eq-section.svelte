<!-- Clip EQ in the inspector: preset, bypass and a curve preview; band editing opens the EQ window. -->
<script lang="ts">
	import { EditorSwitch, Section, SelectRow } from '#lib/components/editor-density/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		AUDIO_EQ_PRESETS,
		findAudioEqPresetId,
		getAudioEqPresetById,
		sampleAudioEqResponseCurve,
		type AudioEqPresetId
	} from '#lib/video-editor/audio/audio-eq.ts';
	import {
		createEqTargetGesture,
		readEqTarget,
		type EqTarget
	} from '#lib/video-editor/audio/eq-target.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { eqWindow } from '#lib/video-editor/audio/eq-window.svelte.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { eqPresetLabel } from '../audio-eq/eq-labels';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const target = $derived<EqTarget>({ kind: 'clip', itemIds: items.map((item) => item.id) });
	const eq = $derived(readEqTarget(target));
	const preset = $derived(eq.mixed ? null : (findAudioEqPresetId(eq.settings) ?? 'custom'));
	const options = $derived([
		...(preset === 'custom'
			? [{ value: 'custom', label: m.video_editor_project_preset_custom() }]
			: []),
		...AUDIO_EQ_PRESETS.map((entry) => ({ value: entry.id, label: eqPresetLabel(entry.id) }))
	]);
	const gesture = createEqTargetGesture(
		() => target,
		() => onedit()
	);

	function commit(patch: Parameters<typeof gesture.commit>[0]): void {
		gesture.begin();
		gesture.commit(patch);
	}

	// Preview curve: 0 dB in the middle, +-20 dB at the edges, log frequency.
	const WIDTH = 240;
	const HEIGHT = 48;
	const path = $derived.by(() => {
		const points = sampleAudioEqResponseCurve(eq.settings, {
			sampleCount: 64,
			minFrequencyHz: 20,
			maxFrequencyHz: 20000
		});
		return points
			.map((point, index) => {
				const x = (index / Math.max(1, points.length - 1)) * WIDTH;
				const y = HEIGHT / 2 - (Math.max(-20, Math.min(20, point.gainDb)) / 20) * (HEIGHT / 2 - 2);
				return `${index === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
			})
			.join(' ');
	});

	const summary = $derived(
		eq.enabled === null || eq.mixed
			? m.common_mixed()
			: !eq.enabled
				? m.video_editor_audio_eq_bypassed()
				: preset === 'custom'
					? m.video_editor_project_preset_custom()
					: preset
						? eqPresetLabel(preset)
						: undefined
	);
</script>

{#snippet bypass()}
	<EditorSwitch
		label={m.video_editor_audio_eq_enabled()}
		checked={eq.enabled}
		disabled={eq.locked}
		onchange={(next) => commit({ enabled: next })}
	/>
{/snippet}

<!-- A flat EQ does nothing, so the bypass switch only appears once there is a curve to bypass. -->
<Section
	id="inspector.eq"
	label={m.video_editor_audio_eq_short()}
	{summary}
	{defaultOpen}
	actions={preset === 'flat' && eq.enabled === true ? undefined : bypass}
>
	<div class="flex flex-col gap-1 px-2.5" data-audio-eq-section>
		<SelectRow
			label={m.video_editor_audio_eq_preset()}
			value={preset}
			{options}
			defaultValue="flat"
			disabled={eq.locked || eq.enabled === false}
			onchange={(id) => {
				const next = getAudioEqPresetById(id as AudioEqPresetId);
				if (next) commit({ enabled: true, ...next.settings });
			}}
		/>
		<Tip label={m.video_editor_audio_eq_open()}>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class="block w-full rounded-md border border-[var(--video-editor-border)] bg-[var(--video-editor-graph-bg)] hover:border-[var(--video-editor-focus-border)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] data-[off=true]:opacity-50"
					data-off={eq.enabled === false}
					aria-label={m.video_editor_audio_eq_open()}
					onclick={() => eqWindow.open(target)}
				>
					<svg
						viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
						preserveAspectRatio="none"
						class="h-12 w-full"
						aria-hidden="true"
					>
						<path
							d={`M 0 ${HEIGHT / 2} H ${WIDTH}`}
							style="stroke: var(--video-editor-grid)"
							stroke-width="1"
						/>
						<path
							d={path}
							fill="none"
							style="stroke: var(--video-editor-curve)"
							stroke-width="1.75"
							vector-effect="non-scaling-stroke"
						/>
					</svg>
				</button>
			{/snippet}
		</Tip>
		<Button
			type="button"
			size="sm"
			variant="outline"
			class="h-7 self-start text-xs [@media(pointer:coarse)]:min-h-11"
			onclick={() => eqWindow.open(target)}>{m.video_editor_audio_eq_open()}</Button
		>
	</div>
</Section>
