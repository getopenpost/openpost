<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import BrandKitEditor from '#lib/image-editor/components/brand-kit-editor.svelte';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { imageEditorBrandKitQueryOptions, imageEditorQueryKeys } from '@openpost/query-catalog';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';

	let { workspaceID, active }: { workspaceID: string; active: boolean } = $props();
	const brandQuery = createQuery(() => ({
		...imageEditorBrandKitQueryOptions<WebImageEditorQueryData>(imageEditorQueryAPI, workspaceID),
		enabled: active && Boolean(workspaceID)
	}));
	const kit = $derived(brandQuery.data ?? null);
	const loading = $derived(active && brandQuery.isPending && !brandQuery.data);
	const error = $derived(
		brandQuery.isError ? toUserMessage(brandQuery.error, m.media_hub_load_failed()) : ''
	);
	const reportInitialLoad = registerSettingsInitialLoad(SETTINGS_INITIAL_LOAD_PARTICIPANT.brand);
	$effect(() => reportInitialLoad(loading));
</script>

{#if error}
	<InlineNotice tone={kit ? 'warning' : 'error'} message={error}>
		{#snippet actions()}
			<Button variant="outline" size="sm" onclick={() => void brandQuery.refetch()}
				>{m.common_retry()}</Button
			>
		{/snippet}
	</InlineNotice>
{/if}
{#if loading}
	<PageLoading layout="sections" label={m.media_loading_brand()} />
{:else if kit}
	{#if kit.can_edit}
		<BrandKitEditor
			{kit}
			onSaved={(saved) =>
				queryClient.setQueryData(imageEditorQueryKeys.brandKit(workspaceID), saved)}
		/>
	{:else}
		<div class="space-y-8">
			<p class="text-sm text-muted-foreground">{m.brand_read_only()}</p>
			<div class="grid gap-8 lg:grid-cols-2">
				<section class="space-y-4">
					<div class="flex items-center gap-2">
						<ThemeIcon role="appearance" class="size-4 text-primary" />
						<h2 class="font-semibold">{m.brand_colors_backgrounds()}</h2>
					</div>
					<div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
						{#each kit.colors as color (color.id || color.name)}
							<div class="overflow-hidden rounded-xl border">
								<div class="h-16" style:background={color.value}></div>
								<div class="px-3 py-2 text-xs">
									<p class="font-medium">{color.name}</p>
									<p class="text-muted-foreground">{color.value}</p>
								</div>
							</div>
						{/each}
					</div>
					{#if kit.logos.length > 0}
						<div>
							<h3 class="mb-2 text-sm font-medium">{m.brand_logos()}</h3>
							<div class="flex flex-wrap gap-2">
								{#each kit.logos as logo (logo.id)}
									<Tip label={logo.name}>
										{#snippet trigger(tipProps)}
											<span
												{...tipProps}
												tabindex="-1"
												class="grid size-16 place-items-center overflow-hidden rounded-lg border bg-muted/50 p-1"
											>
												<MediaPreviewImage
													mediaId={logo.media_id}
													alt={logo.name || m.brand_logo()}
													thumbnailSize="sm"
													class="max-h-full max-w-full object-contain"
												/>
											</span>
										{/snippet}
									</Tip>
								{/each}
							</div>
						</div>
					{/if}
					<div>
						<h3 class="mb-2 text-sm font-medium">{m.brand_page_backgrounds()}</h3>
						<div class="flex flex-wrap gap-2">
							{#each kit.backgrounds as background (background)}
								<Tip label={background}>
									{#snippet trigger(tipProps)}
										<span
											{...tipProps}
											tabindex="-1"
											class="size-11 rounded-lg border"
											style:background
										></span>
									{/snippet}
								</Tip>
							{/each}
						</div>
					</div>
				</section>
				<section class="space-y-4">
					<h2 class="font-semibold">{m.brand_fonts()}</h2>
					<div class="divide-y rounded-xl border">
						{#each kit.fonts as font (font.id)}
							<div class="px-3 py-3">
								<p class="text-sm font-medium">{font.family}</p>
								<p class="text-xs text-muted-foreground">{font.weight} · {font.style}</p>
							</div>
						{/each}
					</div>
					{#if kit.fonts.length === 0}
						<p class="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
							{m.brand_no_fonts()}
						</p>
					{/if}
				</section>
			</div>
		</div>
	{/if}
{/if}
