<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import OpenNetworkButton from '#lib/components/open-network-button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatClockTime } from '#lib/relative-time.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import type { PostCommands } from './post-commands.svelte.ts';
	import PostDays from './post-days.svelte';
	import { failureGroups, postFix } from './post-failures.ts';
	import {
		destinationState,
		failureRetryAt,
		postNetworks,
		type Destination,
		type FailureFix,
		type PostItem
	} from './post-item.ts';
	import PostNetworks from './post-networks.svelte';
	import PostRow from './post-row.svelte';
	import { pastTimeline, postMoment } from './post-timeline.ts';
	import { listNames, momentLabel, timeUntil } from './post-time.ts';

	let {
		posts,
		accounts,
		commands,
		now
	}: { posts: PostItem[]; accounts: SocialAccount[]; commands: PostCommands; now: number } =
		$props();

	const days = $derived(pastTimeline(posts, commands.timeZone, now));
	const groups = $derived(commands.canEdit ? failureGroups(posts, now) : []);

	function retryLabel(destination: Destination) {
		const at = failureRetryAt(destination, now);
		return at
			? m.posts_next_try({
					time: momentLabel(at, commands.timeZone, now),
					when: timeUntil(at, now)
				})
			: '';
	}
</script>

{#snippet fixButton(
	fix: FailureFix,
	items: { post: PostItem; destinations: Destination[] }[],
	name: string
)}
	{@const busy = items.some(({ post }) => commands.retrying.has(post.id))}
	{@const first = items[0]?.destinations[0]}
	{@const account = first?.social_account_id ?? ''}
	{#if fix === 'review'}
		{#if first}<OpenNetworkButton destination={first} {name} />{/if}
	{:else if fix === 'reconnect'}
		{@const label = m.common_reconnect_account()}
		<Button
			variant="outline"
			size="sm"
			href={resolveAppPath(`/settings?tab=accounts&account_id=${encodeURIComponent(account)}`)}
			aria-label={`${label}: ${name}`}
		>
			{label}
		</Button>
	{:else if fix === 'retry' || fix === 'edit'}
		{@const label =
			fix === 'retry' ? m.publication_delivery_retry() : m.publication_delivery_edit_retry()}
		<Button
			variant="outline"
			size="sm"
			disabled={busy}
			aria-label={`${label}: ${name}`}
			onclick={() => {
				if (fix === 'edit') return void commands.editCopy(items[0].post);
				for (const item of items) void commands.retry(item.post, item.destinations);
			}}
		>
			{label}
		</Button>
	{/if}
{/snippet}

{#each groups as group (group.key)}
	{@const summary = m.posts_failed_together({
		count: group.items.length,
		network: getPlatformName(group.platform)
	})}
	<div class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b py-3 text-sm">
		<div class="min-w-0 flex-1 basis-60">
			<p class="font-medium">{summary}</p>
			{#if group.reason}<p class="wrap-anywhere text-muted-foreground">{group.reason}</p>{/if}
		</div>
		{@render fixButton(group.fix, group.items, summary)}
	</div>
{/each}

<PostDays {days} {now}>
	{#snippet row(post)}
		{@const networks = postNetworks(post.destinations, accounts)}
		{@const fix = commands.canEdit ? postFix(post, now) : null}
		{@const live = networks.filter((network) =>
			network.destinations.every((destination) => destinationState(destination) === 'live')
		)}
		<PostRow
			{post}
			top
			time={formatClockTime(postMoment(post), commands.timeZone)}
			entries={() => commands.menu(post)}
		>
			{#snippet detail()}
				<span class="flex flex-col gap-1.5 py-1 whitespace-normal">
					{#each networks as network (network.key)}
						{#each network.destinations.filter((item) => destinationState(item) === 'failed') as destination (destination.id)}
							{@const retry = retryLabel(destination)}
							<span class="flex items-start gap-2">
								<PostNetworks networks={[{ ...network, destinations: [destination] }]} />
								<span class="line-clamp-8 min-w-0 pt-0.5 [overflow-wrap:anywhere] sm:line-clamp-2">
									<!-- OpenPost sends this one again by itself, so red would ask for a fix nobody owes. -->
									<span class={retry ? 'text-warning-foreground' : 'text-destructive'}>
										{#if retry}
											<ThemeIcon role="time" class="me-1 inline size-3.5 align-[-0.15em]" />
										{/if}{destination.error_message || m.activity_unknown_failure()}
									</span>
									{#if network.destinations.length > 1 && destination.target_key}
										<span>· {destination.target_key}</span>
									{/if}
									{#if retry}<span class="text-foreground">{retry}</span>{/if}
								</span>
							</span>
						{/each}
					{/each}
					{#if live.length}
						<span class="relative z-1 flex max-w-full flex-wrap items-center gap-2 wrap-anywhere">
							<PostNetworks networks={live} links />
							<span>
								{m.posts_live_on({
									networks: listNames(live.map(({ platform }) => getPlatformName(platform)))
								})}
							</span>
						</span>
					{/if}
					{#if fix}
						<span class="relative z-1 mt-1 flex sm:hidden">
							{@render fixButton(fix.fix, [{ post, destinations: fix.destinations }], post.words)}
						</span>
					{/if}
				</span>
			{/snippet}
			{#snippet trailing()}
				{#if fix}
					<span class="relative z-1 hidden sm:flex">
						{@render fixButton(fix.fix, [{ post, destinations: fix.destinations }], post.words)}
					</span>
				{/if}
			{/snippet}
		</PostRow>
	{/snippet}
</PostDays>
