<script lang="ts">
	import { Panel, useSvelteFlow } from '@xyflow/svelte';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';

	const flow = useSvelteFlow();
</script>

<!-- On phones the run bar takes the bottom edge, so zoom sits above it. -->
<Panel position="bottom-left" class="max-sm:mb-20!">
	<div
		class="inline-flex items-center gap-0.5 rounded-lg border bg-card/95 p-0.5 shadow-xs backdrop-blur-sm"
		role="group"
		aria-label={m.common_zoom()}
	>
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="size-7 [@media(pointer:coarse)]:size-11"
			aria-label={m.common_zoom_in()}
			onclick={() => void flow.zoomIn()}
		>
			<ThemeIcon role="add" class="size-3.5" />
		</Button>
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="size-7 [@media(pointer:coarse)]:size-11"
			aria-label={m.common_zoom_out()}
			onclick={() => void flow.zoomOut()}
		>
			<ThemeIcon role="remove" class="size-3.5" />
		</Button>
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="size-7 [@media(pointer:coarse)]:size-11"
			aria-label={m.image_editor_fit_canvas()}
			onclick={() => void flow.fitView({ padding: 0.2 })}
		>
			<ProtectedIcon icon="editor-zoom-fit" class="size-3.5" />
		</Button>
	</div>
</Panel>
