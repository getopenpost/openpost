<!-- One generation: its progress, then the files it made. -->
<script lang="ts">
	import type { MediaGenerationRun } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { formatMicrousd, isActive } from '#lib/media-generation/form.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		run,
		compact = false,
		useLabel,
		busy = false,
		onuse,
		onreuse
	}: {
		run: MediaGenerationRun;
		compact?: boolean;
		useLabel?: string;
		busy?: boolean;
		onuse?: (mediaIds: string[]) => void;
		onreuse: () => void;
	} = $props();

	const active = $derived(isActive(run));
	const status = $derived(
		run.state === 'queued'
			? m.common_queued()
			: run.state === 'saving'
				? m.generation_saving()
				: m.generation_running()
	);
	const details = $derived(
		[
			run.model_name,
			run.cost_microusd !== null ? formatMicrousd(run.cost_microusd, getLocaleTag()) : ''
		]
			.filter(Boolean)
			.join(' · ')
	);
</script>

<article class="space-y-2" aria-label={run.prompt || run.model_name}>
	{#if active}
		<div class="relative overflow-hidden rounded-lg">
			<Skeleton class={compact ? 'h-24 w-full' : 'aspect-video w-full'} />
			<p
				class="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground"
				role="status"
			>
				<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{status}
			</p>
		</div>
	{:else}
		{#each run.result_media_ids as id (id)}
			{@const source = getAuthenticatedMediaURL(`/media/${id}`)}
			{#if run.type === 'audio'}
				<audio class="h-9 w-full" controls preload="metadata" src={source}></audio>
			{:else if run.type === 'video'}
				<!-- svelte-ignore a11y_media_has_caption -->
				<video
					class="max-h-72 w-full rounded-lg bg-black"
					controls
					playsinline
					preload="metadata"
					src={source}
				></video>
			{:else}
				<img
					class="max-h-72 w-full rounded-lg bg-muted object-contain"
					src={source}
					alt={run.prompt}
					loading="lazy"
				/>
			{/if}
		{/each}
	{/if}
	{#if run.error_message}
		<p
			class={['text-sm', run.state === 'failed' ? 'text-destructive' : 'text-muted-foreground']}
			role={run.state === 'failed' ? 'alert' : undefined}
		>
			{run.error_message}
		</p>
	{/if}
	<div class="flex items-start gap-2">
		<div class="min-w-0 flex-1">
			{#if run.prompt}<p class={['line-clamp-2', compact ? 'text-xs' : 'text-sm']} dir="auto">
					{run.prompt}
				</p>{/if}
			<p class="truncate text-xs text-muted-foreground">{details}</p>
		</div>
		<Button
			variant="ghost"
			size={compact ? 'icon-xs' : 'icon-sm'}
			aria-label={m.generation_reuse()}
			onclick={onreuse}
		>
			<ThemeIcon role="repeat" />
		</Button>
		{#if onuse && run.result_media_ids.length > 0}
			<Button
				variant="outline"
				size={compact ? 'xs' : 'sm'}
				disabled={busy}
				onclick={() => onuse(run.result_media_ids)}
			>
				<ThemeIcon role="add" />
				{useLabel ?? m.common_add()}
			</Button>
		{/if}
	</div>
</article>
