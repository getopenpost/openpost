<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import {
		mediaUsageKindLabel,
		mediaUsageStatusLabel,
		type MediaItem,
		type MediaUsage
	} from '#lib/media-presentation.ts';

	interface Props {
		usages: MediaUsage[];
		usagesLoading: boolean;
		usagesReady: boolean;
		usagesError: string;
		media: MediaItem | null;
		timeZone: string;
		onShowUsage: (media: MediaItem) => void;
	}

	let { usages, usagesLoading, usagesReady, usagesError, media, timeZone, onShowUsage }: Props =
		$props();
</script>

<div class="space-y-1.5">
	<h3 class="text-sm font-semibold">{m.links_used_in()}</h3>
	{#snippet usageErrorNotice()}
		<InlineNotice tone="error" message={usagesError}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => media && onShowUsage(media)}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/snippet}
	{#if usagesLoading && !usagesReady}
		<div role="status">
			<span class="sr-only">{m.common_loading()}</span>
			<Skeleton class="h-10 rounded-lg" />
		</div>
	{:else if usagesError && !usagesReady}
		{@render usageErrorNotice()}
	{:else}
		{#if usagesLoading}
			<span class="sr-only" role="status">{m.common_loading()}</span>
		{/if}
		{#if usagesError}
			{@render usageErrorNotice()}
		{/if}
		{#if usages.length === 0}
			<p class="text-xs text-muted-foreground">
				{m.media_usage_empty()}
			</p>
		{:else}
			{#each usages as usage (`${usage.kind}-${usage.id}`)}
				{@const href =
					usage.kind === 'publication'
						? resolveAppPath(`/publications/${encodeURIComponent(usage.id)}`)
						: undefined}
				<svelte:element
					this={href ? 'a' : 'div'}
					{href}
					class={[
						'-mx-2 block rounded-lg px-2 py-1.5',
						href &&
							'hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
					]}
				>
					<p class="line-clamp-2 text-sm font-medium" dir="auto">{usage.label || usage.content}</p>
					<p class="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
						<span class="inline-block first-letter:uppercase"
							>{mediaUsageKindLabel(usage.kind)}</span
						>
						{#if usage.status}
							<span aria-hidden="true">·</span>
							<span>{mediaUsageStatusLabel(usage.status)}</span>
						{/if}
						{#if usage.scheduled_at}
							<span aria-hidden="true">·</span>
							<time datetime={usage.scheduled_at}
								>{new Date(usage.scheduled_at).toLocaleString(getLocaleTag(), {
									timeZone,
									dateStyle: 'medium',
									timeStyle: 'short'
								})}</time
							>
						{/if}
					</p>
				</svelte:element>
			{/each}
		{/if}
	{/if}
</div>
