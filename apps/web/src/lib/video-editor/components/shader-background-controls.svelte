<script lang="ts">
	import PaperBackgroundControls from './paper-background-controls.svelte';
	import { ColorRow, NumberControl } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { ShaderBackground } from '../project/types';
	import { shaderColorCount } from '../backgrounds/shaders';

	let {
		background,
		onchange
	}: {
		background: ShaderBackground;
		onchange: (patch: Partial<ShaderBackground>) => void;
	} = $props();
	let detailLabel = $derived(
		background.shader === 'mesh'
			? m.video_editor_gpu_param_distortion()
			: background.shader === 'swirl'
				? m.video_editor_shader_twist()
				: background.shader === 'clouds'
					? m.video_editor_property_softness()
					: m.video_editor_effects_brightness()
	);
</script>

{#if background.shader.startsWith('paper:')}
	<PaperBackgroundControls {background} {onchange} />
{:else}
	{#each background.colors.slice(0, shaderColorCount(background.shader)) as color, index (index)}
		<ColorRow
			label={m.video_editor_background_color_label({ index: index + 1 })}
			value={color}
			oncommit={(value) => {
				const colors: ShaderBackground['colors'] = [...background.colors];
				colors[index] = value;
				onchange({ colors });
			}}
		/>
	{/each}
	{#each [{ key: 'speed', label: m.video_editor_lottie_speed(), value: background.speed, max: 3, step: 0.05 }, { key: 'phase', label: m.video_editor_shader_phase(), value: background.phase, max: 60, step: 0.1 }, { key: 'detail', label: detailLabel, value: background.detail, max: 1, step: 0.01 }] as control (control.key)}
		<NumberControl
			label={control.label}
			value={control.value}
			min={0}
			max={control.max}
			step={control.step}
			oncommit={(value) => onchange({ [control.key]: value })}
		/>
	{/each}
{/if}
