<!-- Effects stack as an inspector section; the stack editor loads when the section opens. -->
<script lang="ts">
	import { Section } from '$lib/components/editor-density';
	import { m } from '$lib/paraglide/messages';
	import { gpuEffectLabel } from '$lib/video-editor/effects/gpu/i18n';
	import { getGpuEffect } from '$lib/video-editor/effects/gpu/registry';
	import type { TimelineItem } from '$lib/video-editor/project/types';

	let {
		items,
		primaryId,
		defaultOpen,
		onedit
	}: {
		items: TimelineItem[];
		primaryId: string;
		defaultOpen: boolean;
		onedit: () => void;
	} = $props();

	const CSS_LABELS = {
		brightness: m.video_editor_effects_brightness,
		contrast: m.video_editor_effects_contrast,
		saturation: m.video_editor_effects_saturation,
		'hue-rotate': m.video_editor_effects_hue_rotate,
		sepia: m.video_editor_effects_sepia,
		grayscale: m.video_editor_effects_grayscale,
		invert: m.video_editor_effects_invert,
		blur: m.video_editor_effects_blur
	} as const;

	const primary = $derived(items.find((item) => item.id === primaryId) ?? items[0]);
	const summary = $derived.by(() => {
		const effects = primary?.effects ?? [];
		if (effects.length === 0) return undefined;
		const names = effects.slice(0, 3).map((effect) => {
			if (effect.type !== 'gpu') return CSS_LABELS[effect.type]();
			const definition = getGpuEffect(effect.effectId);
			return definition ? gpuEffectLabel(definition) : effect.effectId;
		});
		return effects.length > 3 ? `${names.join(', ')} +${effects.length - 3}` : names.join(', ');
	});
</script>

<Section id="inspector.effects" label={m.video_editor_effects()} {summary} {defaultOpen}>
	<div class="px-1">
		{#await import('../effects-panel.svelte') then { default: EffectsPanel }}
			<EffectsPanel
				itemId={primary?.id ?? null}
				itemIds={items.map((item) => item.id)}
				{onedit}
				scrollWithParent
			/>
		{/await}
	</div>
</Section>
