<script lang="ts">
	import { resolveAppPath } from '#lib/app-path.ts';
	import { websiteStartPath } from '#lib/website-start/address.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import SectionHeader from '#lib/components/section-header.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { Button } from '@openpost/ui/components/button';
	import BrandKitEditor from '#lib/image-editor/components/brand-kit-editor.svelte';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { imageEditorBrandKitQueryOptions, imageEditorQueryKeys } from '@openpost/query-catalog';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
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
		brandQuery.isError ? toUserMessage(brandQuery.error, m.settings_workspace_load_failed()) : ''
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
	<div class="max-w-3xl space-y-6 wrap-anywhere">
		{#if kit.can_edit}
			<Button variant="outline" href={resolveAppPath(websiteStartPath('', 'brand'))}>
				<ThemeIcon role="link" class="size-4" />
				{m.website_start_settings_action()}
			</Button>
			{#key kit.workspace_id}
				<BrandKitEditor
					{kit}
					onSaved={(saved) =>
						queryClient.setQueryData(imageEditorQueryKeys.brandKit(saved.workspace_id), saved)}
				/>
			{/key}
		{:else}
			<p class="text-sm text-muted-foreground">{m.brand_read_only()}</p>
			{#if kit.colors.length || kit.backgrounds.length}
				<section class="space-y-3">
					{#if kit.colors.length}
						<SectionHeader
							title={kit.backgrounds.length ? m.brand_colors_backgrounds() : m.common_colors()}
						/>
						<ul class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,8rem),1fr))] gap-3">
							{#each kit.colors as color}
								<li class="space-y-1">
									<div class="h-12 rounded-lg border" style:background-color={color.value}></div>
									<p class="text-sm font-medium">{color.name}</p>
									<p class="text-xs text-muted-foreground"><bdi dir="ltr">{color.value}</bdi></p>
								</li>
							{/each}
						</ul>
					{/if}
					{#if kit.backgrounds.length}
						{#if kit.colors.length}
							<h3 class="pt-1 text-sm font-medium">{m.brand_page_backgrounds()}</h3>
						{:else}
							<SectionHeader title={m.brand_page_backgrounds()} />
						{/if}
						<ul class="flex flex-wrap gap-x-4 gap-y-2">
							{#each kit.backgrounds as background}
								<li class="flex items-center gap-2 text-xs">
									<span class="size-8 rounded-md border" style:background-color={background}></span>
									<bdi dir="ltr">{background}</bdi>
								</li>
							{/each}
						</ul>
					{/if}
				</section>
			{/if}
			{#if kit.logos.length}
				<section class="space-y-3">
					<SectionHeader title={m.brand_logos()} />
					<ul class="grid gap-3 sm:grid-cols-2">
						{#each kit.logos as logo (logo.id)}
							<li class="flex items-center gap-3 text-sm">
								<MediaPreviewImage
									mediaId={logo.media_id}
									alt=""
									thumbnailSize="sm"
									class="size-14 shrink-0 rounded-lg border bg-muted/50 object-contain p-1"
								/>
								{logo.name || m.brand_logo()}
							</li>
						{/each}
					</ul>
				</section>
			{/if}
			<section class="space-y-3">
				<SectionHeader title={m.brand_fonts()} />
				{#if kit.fonts.length}
					<ul class="divide-y">
						{#each kit.fonts as font (font.id)}
							<li class="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0">
								<span class="text-sm font-medium">{font.family}</span>
								<span class="text-xs text-muted-foreground">
									{font.weight} · {font.style === 'italic'
										? m.common_italic()
										: m.image_editor_normal()}
								</span>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="text-sm text-muted-foreground">{m.brand_no_fonts()}</p>
				{/if}
			</section>
		{/if}
	</div>
{/if}
