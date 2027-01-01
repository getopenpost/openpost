<script lang="ts">
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		formatAccountPlatformLabel,
		getPlatformColor,
		getPlatformKey,
		getPlatformName
	} from '#lib/utils.ts';
	import { destinationUrl, type PostNetwork } from './post-item.ts';

	let {
		networks,
		links = false,
		limit = 5
	}: { networks: PostNetwork[]; links?: boolean; limit?: number } = $props();

	function label({ platform, account, destinations }: PostNetwork) {
		const network = getPlatformName(platform);
		const name = account ? formatAccountPlatformLabel(account.name, network) : network;
		return destinations.length > 1
			? m.posts_network_targets({ network: name, count: destinations.length })
			: name;
	}
</script>

{#snippet mark(network: PostNetwork)}
	{#if network.account}
		<SocialAccountAvatar
			name={network.account.name}
			platform={network.platform}
			avatarUrl={network.account.avatarUrl}
			size="sm"
		/>
	{:else if getPlatformKey(network.platform) === 'youtube'}
		<!-- YouTube's brand rules do not allow its mark this small. -->
		<span class="text-xs text-muted-foreground" aria-hidden="true">YouTube</span>
	{:else}
		<span
			class={[
				'flex size-5 items-center justify-center rounded-full text-white [&_svg]:size-3',
				getPlatformColor(network.platform),
				'dark:ring-1 dark:ring-white/25'
			]}
			aria-hidden="true"
		>
			<PlatformIcon platform={network.platform} />
		</span>
	{/if}
{/snippet}

<span class="flex shrink-0 items-center gap-1">
	{#each networks.slice(0, limit) as network (network.key)}
		{@const url = externalHref(
			links ? network.destinations.map(destinationUrl).find(Boolean) : undefined
		)}
		{#if url}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- a post on its own network -->
			<a
				href={url}
				target="_blank"
				rel="noreferrer"
				aria-label={m.publication_view_on_platform({ platform: label(network) })}
				class="post-network-link rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
				>{@render mark(network)}</a
			>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{:else}
			<span class="flex items-center">
				{@render mark(network)}
				<span class="sr-only">{label(network)}</span>
			</span>
		{/if}
	{/each}
	{#if networks.length > limit}
		<span class="text-xs tabular-nums">+{networks.length - limit}</span>
	{/if}
</span>

<style>
	/* The mark stays small; the place to press reaches the gap and the row's height. */
	.post-network-link {
		position: relative;
		/* The area below is the touch target, so the mark keeps its size. */
		min-width: 0;
		min-height: 0;
	}
	.post-network-link::after {
		position: absolute;
		inset: -0.75rem -0.125rem;
		content: '';
	}
	@media (hover: hover) and (pointer: fine) {
		.post-network-link:hover {
			box-shadow:
				0 0 0 2px var(--background),
				0 0 0 3px var(--foreground);
		}
	}
</style>
