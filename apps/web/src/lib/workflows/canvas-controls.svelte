<script lang="ts">
	import { Panel, useSvelteFlow } from '@xyflow/svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';

	const flow = useSvelteFlow();
</script>

<Panel position="bottom-left">
	<div
		class="inline-flex items-center gap-0.5 rounded-lg border bg-card/95 p-0.5 shadow-xs backdrop-blur-sm"
		role="group"
		aria-label={m.image_editor_zoom()}
	>
		<Tip label={m.image_editor_zoom_in()}>
			{#snippet trigger(tipProps)}
				<Button
					{...tipProps}
					type="button"
					variant="ghost"
					size="icon-sm"
					class="size-7 [@media(pointer:coarse)]:size-11"
					aria-label={m.image_editor_zoom_in()}
					onclick={() => void flow.zoomIn()}
				>
					<ThemeIcon role="add" class="size-3.5" />
				</Button>
			{/snippet}
		</Tip>
		<Tip label={m.image_editor_zoom_out()}>
			{#snippet trigger(tipProps)}
				<Button
					{...tipProps}
					type="button"
					variant="ghost"
					size="icon-sm"
					class="size-7 [@media(pointer:coarse)]:size-11"
					aria-label={m.image_editor_zoom_out()}
					onclick={() => void flow.zoomOut()}
				>
					<ThemeIcon role="remove" class="size-3.5" />
				</Button>
			{/snippet}
		</Tip>
		<Tip label={m.image_editor_fit_canvas()}>
			{#snippet trigger(tipProps)}
				<Button
					{...tipProps}
					type="button"
					variant="ghost"
					size="icon-sm"
					class="size-7 [@media(pointer:coarse)]:size-11"
					aria-label={m.image_editor_fit_canvas()}
					onclick={() => void flow.fitView({ padding: 0.2 })}
				>
					<ProtectedIcon icon="editor-zoom-fit" class="size-3.5" />
				</Button>
			{/snippet}
		</Tip>
	</div>
</Panel>
