<!-- Effects stack as an inspector section; the stack editor loads when the section opens. -->
<script lang="ts">
	import { LazyPanel, Section } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { gpuEffectLabel } from '#lib/video-editor/effects/gpu/i18n.ts';
	import { getGpuEffect } from '#lib/video-editor/effects/gpu/registry.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';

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

	const primary = $derived(items.find((item) => item.id === primaryId) ?? items[0]);
	const gradable = $derived(primary !== undefined && primary.type !== 'audio');
	const summary = $derived.by(() => {
		const effects = primary?.effects ?? [];
		if (effects.length === 0) return undefined;
		const names = effects.slice(0, 3).map((effect) => {
			const definition = getGpuEffect(effect.effectId);
			return definition ? gpuEffectLabel(definition) : effect.effectId;
		});
		return effects.length > 3 ? `${names.join(', ')} +${effects.length - 3}` : names.join(', ');
	});
</script>

<Section id="inspector.effects" label={m.video_editor_effects()} {summary} {defaultOpen}>
	<div class="px-1">
		{#if gradable}
			<button
				type="button"
				class="mb-1 flex h-7 w-full items-center justify-center rounded border border-[var(--video-editor-border)] text-[12px] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
				onclick={() => void editorCommands.invoke('workspace.color')}
				data-open-color-page
			>
				{m.video_editor_open_color_page()}
			</button>
		{/if}
		<LazyPanel load={() => import('../effects-panel.svelte')} rows={2}>
			{#snippet children({ default: EffectsPanel })}
				<EffectsPanel
					itemId={primary?.id ?? null}
					itemIds={items.map((item) => item.id)}
					{onedit}
					scrollWithParent
				/>
			{/snippet}
		</LazyPanel>
	</div>
</Section>
