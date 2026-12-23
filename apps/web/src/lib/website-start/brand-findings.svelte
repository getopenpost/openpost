<!-- What the site looks and sounds like. Every part keeps its place while it is still being read. -->
<script lang="ts">
	import FileUploadButton from '#lib/components/file-upload-button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { arrive } from './arrive.ts';
	import { designFont, VOICE_LIMIT } from './save.ts';
	import type { WebsiteStart } from './start.svelte.ts';
	import TypedLine from './typed-line.svelte';

	let { start }: { start: WebsiteStart } = $props();

	const found = $derived(start.found);
	const reading = $derived(start.phase === 'reading');
	const still = $derived(start.restored);
	const otherFonts = $derived(found.fonts.filter((family) => !designFont(family)));

	function replaceLogo(file: File) {
		const reader = new FileReader();
		reader.onload = () => {
			found.logo = { data_url: String(reader.result), filename: file.name };
		};
		reader.readAsDataURL(file);
	}

	function addColor() {
		found.colors.push({
			id: crypto.randomUUID(),
			name: m.website_start_color_accent(),
			value: '#808080',
			role: 'accent'
		});
	}
</script>

<section aria-label={m.website_start_brand()} class="grid content-start gap-6">
	<div class="flex items-start gap-4">
		{#if found.logo}
			<div
				class="flex size-20 shrink-0 items-center justify-center rounded-lg border bg-white p-2.5"
				{@attach arrive({ still })}
			>
				<img
					src={found.logo.data_url}
					alt={m.brand_logo()}
					class="max-h-full max-w-full object-contain"
				/>
			</div>
		{:else if reading && !start.has('logo')}
			<Skeleton class="size-20 shrink-0 rounded-lg" />
		{:else}
			<div
				class="flex size-20 shrink-0 items-center justify-center rounded-lg border border-dashed text-muted-foreground"
				aria-hidden="true"
			>
				<ThemeIcon role="image-add" class="size-6" />
			</div>
		{/if}
		<div class="min-w-0 flex-1">
			{#if found.page}
				<p class="line-clamp-2 text-ui-start text-base/6 font-semibold wrap-anywhere" dir="auto">
					{found.page.name}
				</p>
			{:else}
				<Skeleton class="my-1 h-4 w-32 max-w-full" />
			{/if}
			<p class="truncate text-sm text-muted-foreground"><bdi dir="ltr">{start.host}</bdi></p>
			{#if start.has('logo') || !reading}
				<div class="mt-1.5 flex flex-wrap items-center gap-1">
					<FileUploadButton
						label={found.logo ? m.website_start_replace_logo() : m.website_start_add_logo()}
						accept="image/png,image/jpeg,image/webp,image/svg+xml"
						class="h-8 px-2.5 text-xs [@media(pointer:coarse)]:min-h-11"
						onfile={replaceLogo}
					/>
					{#if found.logo}
						<Button
							variant="ghost"
							size="icon-sm"
							class="[@media(pointer:coarse)]:size-11"
							aria-label={m.brand_remove_logo()}
							onclick={() => (found.logo = null)}
						>
							<ThemeIcon role="close" class="size-4" />
						</Button>
					{/if}
				</div>
			{/if}
		</div>
	</div>

	{#if found.page?.headline}
		<p
			class="text-ui-start text-xl/7 font-semibold tracking-tight text-pretty wrap-anywhere"
			dir="auto"
		>
			<TypedLine text={found.page.headline} {still} />
		</p>
	{:else if reading && !found.page}
		<div class="grid gap-2" aria-hidden="true">
			<Skeleton class="h-5 w-full" />
			<Skeleton class="h-5 w-2/3" />
		</div>
	{/if}

	<div>
		<h2 class="mb-2 text-sm font-medium">{m.common_colors()}</h2>
		{#if start.has('colors') || !reading}
			<ul class="grid grid-cols-[repeat(auto-fill,minmax(4.75rem,1fr))] gap-2">
				{#each found.colors as color, index (color.id)}
					<li
						class={['group/color relative min-w-0', color.role === 'main' && 'col-span-2']}
						{@attach arrive({ index, still })}
					>
						<ColorPicker
							label={m.brand_choose_color({ name: color.name })}
							value={color.value}
							variant="swatch"
							triggerClass="h-14! w-full! rounded-lg p-0! *:rounded-none"
							onChange={(value) => (color.value = value)}
						/>
						<p class="mt-1 truncate text-ui-start text-xs" dir="auto">{color.name}</p>
						<Button
							variant="outline"
							size="icon-sm"
							class="absolute -end-1.5 -top-1.5 size-6 rounded-full opacity-0 group-focus-within/color:opacity-100 group-hover/color:opacity-100 [@media(pointer:coarse)]:opacity-100"
							aria-label={`${m.brand_remove_color()}: ${color.name}`}
							onclick={() => (found.colors = found.colors.filter(({ id }) => id !== color.id))}
						>
							<ThemeIcon role="close" class="size-3" />
						</Button>
					</li>
				{/each}
				{#if !reading}
					<li>
						<Button
							variant="outline"
							class="h-14! w-full border-dashed"
							aria-label={m.brand_add_color()}
							onclick={addColor}
						>
							<ThemeIcon role="add" class="size-4" />
						</Button>
					</li>
				{/if}
			</ul>
			{#if !found.colors.length}
				<p class="mt-1.5 text-xs text-muted-foreground">{m.website_start_no_colors()}</p>
			{/if}
		{:else}
			<div class="grid grid-cols-4 gap-2" aria-hidden="true">
				<Skeleton class="col-span-2 h-14 rounded-lg" />
				<Skeleton class="h-14 rounded-lg" />
				<Skeleton class="h-14 rounded-lg" />
			</div>
		{/if}
	</div>

	{#if found.fonts.length}
		<div {@attach arrive({ still })}>
			<h2 class="mb-2 text-sm font-medium">{m.image_editor_fonts()}</h2>
			<ul class="flex flex-wrap gap-2">
				{#each found.fonts as family (family)}
					<li class="flex max-w-full items-center rounded-md border ps-2.5 text-sm">
						<bdi class="truncate" style:font-family={designFont(family)?.family}>{family}</bdi>
						<Button
							variant="ghost"
							size="icon-sm"
							class="[@media(pointer:coarse)]:size-11"
							aria-label={m.media_upload_remove({ name: family })}
							onclick={() => (found.fonts = found.fonts.filter((name) => name !== family))}
						>
							<ThemeIcon role="close" class="size-3.5" />
						</Button>
					</li>
				{/each}
			</ul>
			{#if otherFonts.length}
				<p class="mt-1.5 text-xs leading-5 text-muted-foreground">
					{m.website_start_fonts_upload({ fonts: otherFonts.join(', ') })}
				</p>
			{/if}
		</div>
	{/if}

	{#if found.voice || found.examples.length}
		<div {@attach arrive({ still })}>
			<div class="mb-1 flex items-center justify-between gap-2">
				<h2 class="text-sm font-medium">{m.website_start_voice()}</h2>
				<Button
					variant="ghost"
					size="icon-sm"
					class="[@media(pointer:coarse)]:size-11"
					aria-label={m.media_upload_remove({ name: m.website_start_voice() })}
					onclick={() => {
						found.voice = '';
						found.examples = [];
					}}
				>
					<ThemeIcon role="close" class="size-3.5" />
				</Button>
			</div>
			<Textarea
				bind:value={found.voice}
				aria-label={m.website_start_voice()}
				maxlength={VOICE_LIMIT}
				rows={1}
				dir="auto"
				class="min-h-0 text-base/6 md:text-sm/6"
			/>
			{#if found.examples.length}
				<ul class="mt-3 grid gap-2">
					{#each found.examples as example (example)}
						<li
							class="line-clamp-2 border-s-2 ps-3 text-sm/5 wrap-anywhere text-muted-foreground"
							dir="auto"
						>
							{example}
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{:else if reading && !start.has('voice')}
		<div class="grid gap-2" aria-hidden="true">
			<Skeleton class="h-4 w-28" />
			<Skeleton class="h-4 w-full" />
			<Skeleton class="h-4 w-3/4" />
		</div>
	{/if}
</section>
