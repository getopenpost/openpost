<!-- Applies the workspace brand kit to every page as one undoable step, with previewable palette variations. -->
<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { showToast } from '#lib/toast.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		imageEditorBrandPaletteVariations,
		type ImageEditorBrandPalette,
		type ImageEditorBrandPaletteVariation
	} from '../brand-apply';
	import { useImageEditor } from '../editor.svelte';

	let { class: className = '' }: { class?: string } = $props();
	const editor = useImageEditor();
	const pageCount = $derived(editor.document?.pages.length ?? 0);
	const sourceBackground = $derived(
		editor.activePage?.background?.type === 'solid' && editor.activePage.background.color
			? editor.activePage.background.color
			: editor.activePage?.background_color || '#ffffff'
	);
	const variations = $derived(
		editor.brandKit ? imageEditorBrandPaletteVariations(editor.brandKit, sourceBackground) : []
	);

	function variationLabel(id: ImageEditorBrandPaletteVariation['id']): string {
		if (id === 'light') return m.image_editor_brand_variation_light();
		if (id === 'dark') return m.image_editor_brand_variation_dark();
		return m.image_editor_brand_variation_bold();
	}

	function apply(palette?: ImageEditorBrandPalette): void {
		const changes = editor.applyBrand('all', palette);
		if (changes === 0) {
			showToast(m.image_editor_brand_already_applied(), 'info');
			return;
		}
		showToast(
			pageCount > 1
				? m.image_editor_brand_applied_pages({ count: pageCount })
				: m.image_editor_brand_applied(),
			'success',
			{ actionLabel: m.image_editor_undo(), onAction: () => editor.undo() }
		);
	}
</script>

<div class={['space-y-1.5', className]}>
	<Tip label={m.image_editor_apply_brand_help()}>
		{#snippet trigger(props)}
			<Button
				{...props}
				variant="outline"
				size="sm"
				class="h-8 w-full [@media(pointer:coarse)]:h-11"
				disabled={!editor.canEdit}
				onclick={() => apply()}
			>
				<ThemeIcon role="appearance" />
				{pageCount > 1 ? m.image_editor_apply_brand_all_pages() : m.image_editor_apply_brand()}
			</Button>
		{/snippet}
	</Tip>
	{#if variations.length > 1}
		<div
			class="grid gap-1"
			style:grid-template-columns={`repeat(${variations.length}, minmax(0, 1fr))`}
			role="group"
			aria-label={m.image_editor_brand_variations()}
		>
			{#each variations as variation (variation.id)}
				<Tip label={variationLabel(variation.id)} hint={m.image_editor_apply_brand_help()}>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							disabled={!editor.canEdit}
							class="flex h-7 items-center gap-1 rounded-md border border-border bg-card px-1.5 transition-colors hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
							aria-label={variationLabel(variation.id)}
							onclick={() => apply(variation.palette)}
						>
							<span
								class="flex h-4 w-full overflow-hidden rounded-xs border border-border/60"
								aria-hidden="true"
							>
								<span class="h-full flex-[2]" style:background={variation.palette.background}
								></span>
								<span class="h-full flex-1" style:background={variation.palette.text}></span>
								<span
									class="h-full flex-1"
									style:background={variation.palette.accents[0] ?? variation.palette.text}
								></span>
							</span>
						</button>
					{/snippet}
				</Tip>
			{/each}
		</div>
	{/if}
</div>
