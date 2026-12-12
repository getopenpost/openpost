<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import TemplatePreview from './template-preview.svelte';
	import { imageEditorTemplateName } from '../template-name';
	import type { ImageEditorTemplate } from '../types';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';

	let {
		template,
		creating,
		onselect
	}: {
		template: ImageEditorTemplate;
		/** The preset key or template ID being created, or empty. */
		creating: string;
		onselect: () => void;
	} = $props();

	let name = $derived(imageEditorTemplateName(template));
	let truncated = $state(false);

	function measureName(node: HTMLElement): () => void {
		const measure = () => (truncated = node.scrollWidth > node.clientWidth);
		measure();
		if (!('ResizeObserver' in globalThis)) return () => undefined;
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		return () => observer.disconnect();
	}
</script>

<!-- The full name only adds anything when the one-line name is cut off. -->
<Tip label={name} disabled={!truncated}>
	{#snippet trigger(props)}
		<button
			{...props}
			type="button"
			class="min-w-0 overflow-hidden rounded-xl border bg-card text-start transition-colors hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
			onclick={onselect}
			aria-label={name}
			disabled={Boolean(creating)}
		>
			<div class="aspect-square overflow-hidden border-b">
				<TemplatePreview document={template.document} label={name} compact cached />
			</div>
			<div class="flex items-center gap-2 p-3">
				<span {@attach measureName} class="min-w-0 flex-1 truncate text-sm font-medium">{name}</span
				>
				{#if creating === template.id}<ProtectedIcon
						icon="loading"
						class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
					/>{/if}
			</div>
		</button>
	{/snippet}
</Tip>
