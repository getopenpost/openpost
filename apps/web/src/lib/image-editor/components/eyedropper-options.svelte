<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import AppSelect from '#lib/components/app-select.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { segments } from '@openpost/ui/motion';
	import { useImageEditor } from '../editor.svelte';
	import type { ImageEditorEyedropper } from '../eyedropper.svelte';
	import type { ImageEditorColorTarget } from '../types';

	let { eyedropper }: { eyedropper: ImageEditorEyedropper } = $props();

	const editor = useImageEditor();
</script>

<div
	class="absolute bottom-3 left-1/2 z-30 no-scrollbar flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-nowrap items-center justify-start gap-0.5 overflow-x-auto rounded-lg border border-[var(--editor-border)] bg-[color-mix(in_oklch,var(--editor-canvas)_88%,transparent)] p-1 text-[var(--editor-text)] shadow-lg backdrop-blur sm:top-3 sm:bottom-auto [&>*]:shrink-0"
	data-testid="image-editor-eyedropper-options"
>
	<span class="hidden px-1 text-xs font-medium sm:inline">{m.image_editor_eyedropper()}</span>
	<AppSelect
		value={editor.eyedropperTarget}
		ariaLabel={m.image_editor_eyedropper_target()}
		onValueChange={(value) => (editor.eyedropperTarget = value as ImageEditorColorTarget)}
		options={[
			{
				value: 'foreground',
				label: m.image_editor_eyedropper_foreground()
			},
			{
				value: 'selected_fill',
				label: m.image_editor_eyedropper_selected_fill()
			},
			{
				value: 'selected_stroke',
				label: m.image_editor_eyedropper_selected_stroke()
			},
			{
				value: 'page_background',
				label: m.image_editor_page_background()
			}
		]}
		class="h-7 w-40 border-[var(--editor-border)] bg-[var(--editor-control)] text-[var(--editor-text)]"
	/>
	<div
		class="segments flex items-center gap-0.5 [--thumb-fill:var(--secondary)] [--thumb-shadow:none]"
		{@attach segments}
		role="group"
		aria-label={m.image_editor_sample_from()}
	>
		<span class="px-1 text-xs text-[var(--editor-muted)]">
			{m.image_editor_sample_from()}
		</span>
		<Button
			variant="ghost"
			size="sm"
			class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
			aria-pressed={!editor.sampleAllLayers}
			onclick={() => (editor.sampleAllLayers = false)}
		>
			{m.image_editor_sample_active_layer()}
		</Button>
		<Button
			variant="ghost"
			size="sm"
			class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
			aria-pressed={editor.sampleAllLayers}
			onclick={() => (editor.sampleAllLayers = true)}
		>
			{m.image_editor_sample_composite()}
		</Button>
	</div>
	{#if eyedropper.sample}
		<span
			class="size-6 rounded border border-white/30"
			style:background-color={eyedropper.css}
			aria-hidden="true"
		></span>
		<span class="font-mono text-xs">
			{eyedropper.sample.color.toUpperCase()} · {Math.round((eyedropper.sample.alpha / 255) * 100)}%
		</span>
	{/if}
</div>
