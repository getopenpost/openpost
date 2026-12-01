<!--
	Brand section of the Image Editor Add panel: apply the workspace brand kit to the design,
	place a brand logo, or add text in a brand text style. Links to Settings > Brand.
-->
<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { useImageEditor } from '../editor.svelte';
	import { imageEditorBrandKitCanApply } from '../brand-apply';
	import BrandApplyButton from './brand-apply-button.svelte';
	import BrandKitEditor from './brand-kit-editor.svelte';

	const editor = useImageEditor();
	const kit = $derived(editor.brandKit);
	const logos = $derived(kit?.logos ?? []);
	const textStyles = $derived(kit?.text_styles ?? []);
	const hasBrand = $derived(imageEditorBrandKitCanApply(kit) || logos.length > 0);
	let brandKitOpen = $state(false);

	function addStyledText(styleID: string): void {
		const style = textStyles.find((item) => item.id === styleID);
		if (!style) return;
		editor.addText(style.name);
		editor.applyBrandTextStyle(style);
	}
</script>

<section class="mb-3 space-y-2" aria-labelledby="image-editor-brand-heading">
	<div class="flex items-center justify-between gap-2">
		<h3 id="image-editor-brand-heading" class="text-xs font-semibold">
			{m.image_editor_brand()}
		</h3>
		{#if kit?.can_edit}
			<button
				type="button"
				class="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-ring"
				onclick={() => (brandKitOpen = true)}
			>
				{hasBrand ? m.image_editor_edit_brand_kit() : m.image_editor_set_up_brand_kit()}
			</button>
		{/if}
	</div>
	{#if hasBrand}
		{#if imageEditorBrandKitCanApply(kit)}
			<BrandApplyButton class="w-full" />
		{/if}
		{#if logos.length > 0}
			<div class="grid grid-cols-4 gap-1" role="list" aria-label={m.brand_logos()}>
				{#each logos as logo (logo.id)}
					<div role="listitem">
						<Tip label={logo.name || m.brand_logo()}>
							{#snippet trigger(props)}
								<button
									{...props}
									type="button"
									class="grid aspect-square w-full place-items-center overflow-hidden rounded-md border bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:10px_10px] p-1 hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
									aria-label={m.image_editor_add_logo({ name: logo.name || m.brand_logo() })}
									disabled={!editor.canEdit}
									onclick={() =>
										editor.addImage({ id: logo.media_id, name: logo.name || m.brand_logo() })}
								>
									<MediaPreviewImage
										mediaId={logo.media_id}
										alt=""
										thumbnailSize="sm"
										class="max-h-full max-w-full object-contain"
									/>
								</button>
							{/snippet}
						</Tip>
					</div>
				{/each}
			</div>
		{/if}
		{#if textStyles.length > 0}
			<div class="grid gap-1">
				{#each textStyles as style (style.id)}
					<Tip label={m.image_editor_add_text_in_style({ name: style.name })}>
						{#snippet trigger(props)}
							<Button
								{...props}
								variant="outline"
								size="xs"
								class="h-auto min-h-8 justify-start truncate px-2 py-1"
								disabled={!editor.canEdit}
								aria-label={m.image_editor_add_text_in_style({ name: style.name })}
								onclick={() => addStyledText(style.id)}
							>
								<span
									class="truncate"
									style:font-family={style.font_family}
									style:font-weight={style.font_weight}
									style:font-style={style.font_style}>{style.name}</span
								>
							</Button>
						{/snippet}
					</Tip>
				{/each}
			</div>
		{/if}
	{/if}
</section>

{#if kit?.can_edit}
	<Dialog.Root bind:open={brandKitOpen}>
		<Dialog.Content class="flex max-h-[min(85dvh,46rem)] flex-col overflow-hidden sm:max-w-2xl">
			<Dialog.Header class="shrink-0">
				<Dialog.Title>
					{hasBrand ? m.image_editor_edit_brand_kit() : m.image_editor_set_up_brand_kit()}
				</Dialog.Title>
			</Dialog.Header>
			<div class="min-h-0 flex-1 overflow-y-auto pe-1">
				<BrandKitEditor
					{kit}
					onSaved={(next) => {
						editor.brandKit = next;
					}}
				/>
			</div>
		</Dialog.Content>
	</Dialog.Root>
{/if}
