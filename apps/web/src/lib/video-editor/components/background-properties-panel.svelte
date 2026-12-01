<!-- Background: preset, colours and pattern or shader parameters. Backgrounds fill the frame and have no transform. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		ColorRow,
		HintButton,
		NumberControl,
		Section,
		SegmentedRow,
		SelectRow
	} from '#lib/components/editor-density/index.ts';
	import type { KeyframeProperty, TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		setBackground,
		updateBackground,
		updateBackgroundBackgroundColor,
		updateBackgroundColors,
		updateBackgroundForeground,
		updateBackgroundPatternKind
	} from '#lib/video-editor/timeline/actions/backgrounds.ts';
	import ShaderBackgroundControls from './shader-background-controls.svelte';
	import { backgroundPresetLabel as presetLabel } from '../backgrounds/labels';
	import { BACKGROUND_PRESETS } from '#lib/video-editor/backgrounds/presets.ts';
	import { clampBackground } from '../backgrounds/types';
	import { shaderBackgroundSupport } from '../backgrounds/shader-support.svelte';
	import { animatedPropertyGesture } from '#lib/video-editor/inspector/inspector-gestures.ts';
	import { resolveKeyframedItemAt } from '../timeline/animated-properties';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	let {
		item: sourceItem,
		defaultOpen = true,
		onedit
	}: { item: TimelineItem; defaultOpen?: boolean; onedit: () => void } = $props();
	const item = $derived(
		resolveKeyframedItemAt(
			timelineStore.itemById.get(sourceItem.id) ?? sourceItem,
			timelineStore.currentFrame
		)
	);
	const bg = $derived(item.background!);
	const preset = $derived(
		BACKGROUND_PRESETS.find(
			(candidate) =>
				JSON.stringify(clampBackground(candidate.background)) ===
				JSON.stringify(clampBackground(bg))
		)?.id ?? null
	);

	onMount(() => {
		shaderBackgroundSupport.check();
	});

	function edited(changed: boolean): void {
		if (changed) onedit();
	}

	function applyPreset(id: string): void {
		const next = BACKGROUND_PRESETS.find((candidate) => candidate.id === id);
		if (!next) return;
		if (
			next.background.kind === 'shader' &&
			(!shaderBackgroundSupport.check() ||
				!shaderBackgroundSupport.isAvailable(next.background.shader))
		)
			return;
		edited(setBackground(item.id, next.background));
	}

	const targets = { items: () => [sourceItem], onedit: () => onedit() };
	// SAFETY: the entries below cover every background keyframe property listed in the type.
	const gestures = Object.fromEntries(
		(
			[
				'backgroundSmoothness',
				'backgroundDensity',
				'backgroundForegroundOpacity',
				'backgroundRotation',
				'backgroundScale',
				'backgroundOffsetX',
				'backgroundOffsetY'
			] as const
		).map((property) => [
			property,
			animatedPropertyGesture(targets, (value) => ({ [property]: value }))
		])
	) as Record<KeyframeProperty & `background${string}`, ReturnType<typeof animatedPropertyGesture>>;

	function setMeshColor(index: number, value: string): void {
		if (bg.kind !== 'mesh-gradient') return;
		const next: [string, string, string, string] = [
			bg.colors[0] ?? '#000000',
			bg.colors[1] ?? '#000000',
			bg.colors[2] ?? '#000000',
			bg.colors[3] ?? '#000000'
		];
		next[index] = value;
		edited(updateBackgroundColors(item.id, next));
	}

	const offsetRange = $derived(bg.kind === 'shader' ? 1 : 0.5);
</script>

<Section id="inspector.background" label={m.video_editor_backgrounds_title()} {defaultOpen}>
	{#snippet actions()}
		<HintButton label={m.video_editor_background_hint()} hint={m.video_editor_background_hint()} />
	{/snippet}
	<div class="flex flex-col px-2.5" aria-label={m.video_editor_background_inspector()} role="group">
		<SelectRow
			label={m.video_editor_background_preset()}
			value={preset}
			options={BACKGROUND_PRESETS.map((candidate) => ({
				value: candidate.id,
				label: presetLabel(candidate.id),
				disabled:
					candidate.background.kind === 'shader' &&
					!shaderBackgroundSupport.isAvailable(candidate.background.shader)
			}))}
			onchange={applyPreset}
		/>
		{#if bg.kind === 'shader'}
			<ShaderBackgroundControls
				background={bg}
				onchange={(patch) => edited(updateBackground(item.id, patch))}
			/>
		{:else if bg.kind === 'mesh-gradient'}
			{#each [0, 1, 2, 3] as index (index)}
				<ColorRow
					label={m.video_editor_background_color_label({ index: index + 1 })}
					value={bg.colors[index] ?? '#000000'}
					oncommit={(next) => setMeshColor(index, next)}
				/>
			{/each}
			<NumberControl
				label={m.video_editor_background_smoothness()}
				value={bg.smoothness}
				min={0}
				max={1}
				step={0.01}
				displayScale={100}
				unit="%"
				{...gestures.backgroundSmoothness}
			/>
		{:else}
			<SegmentedRow
				label={m.video_editor_background_pattern_kind()}
				value={bg.pattern}
				options={[
					{ value: 'dots', label: m.video_editor_background_pattern_dots() },
					{ value: 'grid', label: m.video_editor_background_pattern_grid() },
					{ value: 'stripes', label: m.video_editor_background_pattern_stripes() },
					{ value: 'checker', label: m.video_editor_background_pattern_checker() }
				]}
				onchange={(next) => edited(updateBackgroundPatternKind(item.id, next))}
			/>
			<ColorRow
				label={m.video_editor_background_foreground()}
				value={bg.foreground}
				oncommit={(next) => edited(updateBackgroundForeground(item.id, next))}
			/>
			<ColorRow
				label={m.video_editor_background_background_color()}
				value={bg.background}
				oncommit={(next) => edited(updateBackgroundBackgroundColor(item.id, next))}
			/>
			<NumberControl
				label={m.video_editor_background_density()}
				value={bg.density}
				min={0.05}
				max={1}
				step={0.01}
				displayScale={100}
				unit="%"
				{...gestures.backgroundDensity}
			/>
			<NumberControl
				label={m.video_editor_background_fg_opacity()}
				value={bg.foregroundOpacity}
				defaultValue={1}
				min={0}
				max={1}
				step={0.01}
				displayScale={100}
				unit="%"
				{...gestures.backgroundForegroundOpacity}
			/>
		{/if}
		<NumberControl
			label={m.video_editor_background_rotation()}
			value={bg.rotation}
			defaultValue={0}
			min={-360}
			max={360}
			step={1}
			unit="°"
			{...gestures.backgroundRotation}
		/>
		<NumberControl
			label={m.video_editor_background_scale()}
			value={bg.scale}
			defaultValue={1}
			min={0.25}
			max={4}
			step={0.01}
			unit="×"
			{...gestures.backgroundScale}
		/>
		<NumberControl
			label={m.video_editor_background_offset_x()}
			value={bg.offsetX}
			defaultValue={0}
			min={-offsetRange}
			max={offsetRange}
			step={0.01}
			displayScale={100}
			unit="%"
			{...gestures.backgroundOffsetX}
		/>
		<NumberControl
			label={m.video_editor_background_offset_y()}
			value={bg.offsetY}
			defaultValue={0}
			min={-offsetRange}
			max={offsetRange}
			step={0.01}
			displayScale={100}
			unit="%"
			{...gestures.backgroundOffsetY}
		/>
	</div>
</Section>
