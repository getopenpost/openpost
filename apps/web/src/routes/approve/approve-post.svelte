<!-- One submitted post, as each network will show it, with the time it goes out. -->
<script lang="ts">
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import PublicationReviewPreview from '#lib/components/publication-review-preview.svelte';
	import { getPlatformName } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { outgoingTime, type LinkItem } from './review-link.ts';

	let {
		item,
		workspace,
		changed = false,
		heading = $bindable(null)
	}: {
		item: LinkItem;
		workspace: string;
		/** The last answer was refused because the post changed under the reader. */
		changed?: boolean;
		heading?: HTMLElement | null;
	} = $props();

	const renditions = $derived(item.post?.renditions ?? []);
	const when = $derived.by(() => {
		const time = item.post?.scheduled_at;
		return time ? m.approve_goes_out({ date: outgoingTime(time) }) : m.review_timing_later();
	});
</script>

<article class="grid min-w-0 gap-5 wrap-anywhere">
	{#if item.post}
		<h2 bind:this={heading} tabindex="-1" class="text-base font-medium text-pretty outline-none">
			{when}
		</h2>
		{#if changed}
			<InlineNotice tone="warning" message={m.approve_changed()} />
		{:else if item.resent && item.state === 'pending'}
			<InlineNotice tone="info" message={m.approve_updated()} />
		{/if}
		{#if item.note}
			<p dir="auto" class="border-s-2 ps-3 text-sm whitespace-pre-wrap">{item.note}</p>
		{/if}
		<div class={['grid min-w-0 items-start gap-8', renditions.length > 1 && '@3xl:grid-cols-2']}>
			{#each renditions as rendition (rendition.id)}
				<section class="grid min-w-0 gap-2">
					<h3 class="flex min-w-0 items-center gap-2 text-sm font-medium">
						<PlatformIcon platform={rendition.platform} class="size-4 shrink-0" />
						{getPlatformName(rendition.platform)}
						<bdi class="min-w-0 truncate font-normal text-muted-foreground"
							>{rendition.account?.username || rendition.account?.display_name}</bdi
						>
					</h3>
					{#if rendition.schedule_override && rendition.schedule_override !== item.post.scheduled_at}
						<p class="text-sm text-muted-foreground">
							{m.approve_goes_out({ date: outgoingTime(rendition.schedule_override) })}
						</p>
					{/if}
					<PublicationReviewPreview
						publication={item.post}
						accounts={[]}
						only={rendition.id}
						link={item}
					/>
				</section>
			{/each}
		</div>
	{:else}
		<h2 bind:this={heading} tabindex="-1" class="text-base font-medium outline-none">
			{m.approve_updating({ workspace })}
		</h2>
	{/if}
</article>
