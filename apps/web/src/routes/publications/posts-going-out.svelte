<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import ItemList from '#lib/components/item-list.svelte';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import type { PostCommands } from './post-commands.svelte.ts';
	import {
		destinationState,
		destinationUrl,
		postNetworks,
		type PostItem,
		type SendState
	} from './post-item.ts';
	import PostNetworks from './post-networks.svelte';
	import PostRow from './post-row.svelte';
	import PostSection from './post-section.svelte';
	import { postMoment } from './post-timeline.ts';
	import { momentLabel } from './post-time.ts';

	let {
		posts,
		accounts,
		commands,
		now
	}: { posts: PostItem[]; accounts: SocialAccount[]; commands: PostCommands; now: number } =
		$props();

	const labels = {
		draft: m.common_queued,
		queued: m.common_queued,
		sending: m.messages_sending_status,
		live: m.publication_delivery_live,
		failed: m.activity_status_failed
	} satisfies Record<SendState, () => string>;
</script>

<PostSection title={m.posts_going_out()} data-testid="posts-going-out">
	<ItemList>
		{#each posts as post (post.id)}
			<PostRow
				{post}
				top
				time={momentLabel(postMoment(post), commands.timeZone, now)}
				entries={() => commands.menu(post)}
			>
				{#snippet detail()}
					<!-- One word per network, exactly as the server last said. -->
					<span
						class="flex flex-wrap items-center gap-x-4 gap-y-2 py-1 whitespace-normal"
						role="status"
					>
						{#each postNetworks(post.destinations, accounts).flatMap( (network) => network.destinations.map( (destination) => ({ network: { ...network, destinations: [destination] }, destination }) ) ) as { network, destination } (destination.id)}
							{@const state = destinationState(destination)}
							{@const url = externalHref(destinationUrl(destination))}
							<span class="inline-flex items-center gap-1.5">
								<PostNetworks networks={[network]} />
								{#if state === 'live' && url}
									<!-- eslint-disable svelte/no-navigation-without-resolve -- a post on its own network -->
									<a
										href={url}
										target="_blank"
										rel="noreferrer"
										class="relative z-1 rounded-sm font-medium text-foreground underline underline-offset-2 outline-none after:absolute after:inset-[-0.75rem_-0.25rem] focus-visible:ring-2 focus-visible:ring-ring"
										>{m.publication_view_on_platform({
											platform: getPlatformName(destination.platform)
										})}</a
									>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								{:else}
									<span class={state === 'failed' ? 'text-destructive' : ''}>{labels[state]()}</span
									>
								{/if}
							</span>
						{/each}
					</span>
				{/snippet}
			</PostRow>
		{/each}
	</ItemList>
</PostSection>
