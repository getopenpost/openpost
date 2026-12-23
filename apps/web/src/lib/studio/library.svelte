<!-- What Studio keeps for you, recognisable by its content: templates, a voice, a prompt, the brand. -->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import {
		imageEditorBrandKitQueryOptions,
		promptsQueryOptions,
		voiceProfilesQueryOptions
	} from '@openpost/query-catalog';
	import type { Snippet } from 'svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import type { ImageEditorTemplate } from '#lib/image-editor/types.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { promptQueryAPI } from '#lib/query/prompts.ts';
	import { voiceProfileQueryAPI } from '#lib/query/voice-profiles.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		workspaceId,
		templates,
		thumbnail
	}: {
		workspaceId: string;
		templates: ImageEditorTemplate[];
		thumbnail: Snippet<[ImageEditorTemplate]>;
	} = $props();

	const voices = createQuery(() => voiceProfilesQueryOptions(voiceProfileQueryAPI, workspaceId));
	const prompts = createQuery(() => promptsQueryOptions(promptQueryAPI, workspaceId));
	const brand = createQuery(() =>
		imageEditorBrandKitQueryOptions<WebImageEditorQueryData>(imageEditorQueryAPI, workspaceId)
	);
	const voice = $derived(voices.data?.find((profile) => profile.is_default) ?? voices.data?.[0]);
	const voiceLine = $derived(
		voice?.definition.examples?.[0]?.text || voice?.definition.identity_summary || ''
	);
	const prompt = $derived(prompts.data?.find((item) => !item.is_built_in) ?? prompts.data?.[0]);
	const colors = $derived((brand.data?.colors ?? []).slice(0, 6));
	const logo = $derived(brand.data?.logos?.[0]);
</script>

{#snippet entry(
	href: '/templates' | '/voice-profiles' | '/prompts' | '/settings?tab=brand',
	title: string,
	content: Snippet
)}
	<li class="min-w-0 border-t">
		<a
			href={resolveAppPath(href)}
			class="group -mx-2 flex h-full flex-col gap-2 rounded-lg px-2 py-3 hover:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-safe:transition-colors"
		>
			<span class="flex items-center gap-1 text-sm font-semibold">
				{title}
				<ThemeIcon
					role="chevron-right"
					class="size-4 text-muted-foreground group-hover:text-foreground"
				/>
			</span>
			<span class="flex min-h-14 items-start text-sm leading-5 text-muted-foreground">
				{@render content()}
			</span>
		</a>
	</li>
{/snippet}

{#snippet templateContent()}
	<span class="grid w-full max-w-62 grid-cols-4 gap-1.5" aria-hidden="true">
		{#each templates.slice(0, 4) as template (template.id)}
			<span class="block aspect-square overflow-hidden rounded-md"
				>{@render thumbnail(template)}</span
			>
		{/each}
	</span>
{/snippet}
{#snippet voiceContent()}
	{#if voice}
		<span class="min-w-0">
			<span class="block truncate font-medium text-foreground"><bdi>{voice.name}</bdi></span>
			<span class="line-clamp-2 wrap-anywhere"
				><bdi>{voiceLine || m.create_voice_no_examples()}</bdi></span
			>
		</span>
	{:else if voices.isSuccess}{m.ideate_voice_empty()}{/if}
{/snippet}
{#snippet promptContent()}
	{#if prompt}<span class="line-clamp-3 wrap-anywhere"><bdi>{prompt.text}</bdi></span>{/if}
{/snippet}
{#snippet brandContent()}
	{#if logo || colors.length > 0}
		<span class="flex items-center gap-3" aria-hidden="true">
			{#if logo}
				<img
					src={getAuthenticatedMediaURL(`/media/${logo.media_id}`)}
					alt=""
					class="h-12 max-w-24 object-contain"
					loading="lazy"
				/>
			{/if}
			<span class="flex">
				{#each colors as color (color.id)}
					<span
						class="-me-2 size-9 rounded-full ring-2 ring-background"
						style:background-color={color.value}
					></span>
				{/each}
			</span>
		</span>
	{:else if brand.isSuccess}{m.studio_brand_empty()}{/if}
{/snippet}

<ul class="grid gap-x-8 @xl:grid-cols-2 @4xl:grid-cols-4">
	{@render entry('/templates', m.common_templates(), templateContent)}
	{@render entry('/voice-profiles', m.ideate_voice_profiles(), voiceContent)}
	{@render entry('/prompts', m.sidebar_prompts(), promptContent)}
	{@render entry('/settings?tab=brand', m.brand_kit_title(), brandContent)}
</ul>
