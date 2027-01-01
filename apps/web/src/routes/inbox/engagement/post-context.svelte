<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		item,
		account,
		linked = true,
		onfilter
	}: {
		item: components['schemas']['EngagementItem'];
		/** The account that received it. */
		account: string;
		/** False when the same link stands where the reply would be. */
		linked?: boolean;
		/** Narrows the list to this post. */
		onfilter?: () => void;
	} = $props();

	const words = $derived(
		item.publication_excerpt ||
			item.publication_title ||
			(item.kind === 'review'
				? m.engagement_review_context()
				: item.kind === 'mention'
					? m.engagement_mention_context()
					: m.common_untitled_post())
	);
	let failedPicture = $state('');
	const picture = $derived(
		item.publication_thumbnail_url === failedPicture ? '' : item.publication_thumbnail_url
	);
</script>

<!-- What they are answering, so a reply never needs a second window. -->
<div class="flex items-center gap-3 border-b pb-4" data-testid="inbox-post-context">
	{#if picture}
		<img
			src={picture}
			alt=""
			loading="lazy"
			decoding="async"
			class="size-16 shrink-0 rounded-md bg-muted object-cover"
			onerror={() => (failedPicture = picture ?? '')}
		/>
	{/if}
	<div class="min-w-0 flex-1">
		<p dir="auto" class="line-clamp-2 text-sm leading-5 wrap-anywhere">{words}</p>
		<p class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
			<bdi class="max-w-full truncate">{account}</bdi>
			{#if onfilter}
				<span aria-hidden="true">·</span>
				<button
					type="button"
					class="rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
					onclick={onfilter}>{m.inbox_post_comments()}</button
				>
			{/if}
		</p>
	</div>
	{#if linked && externalHref(item.provider_post_url)}
		<Button
			href={externalHref(item.provider_post_url)}
			target="_blank"
			rel="noreferrer"
			variant="ghost"
			size="icon-sm"
			class="shrink-0 text-muted-foreground [@media(pointer:coarse)]:size-11"
			aria-label={m.engagement_open_provider({ platform: getPlatformName(item.platform) })}
		>
			<ThemeIcon role="external-link" class="size-4" />
		</Button>
	{/if}
</div>
