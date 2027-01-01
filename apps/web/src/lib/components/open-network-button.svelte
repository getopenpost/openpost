<!-- Opens the post, or its account, on the network, for an outcome only the person can see there. -->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { networkUrl, type NetworkDestination } from '#lib/publications/network-url.ts';
	import { getPlatformName } from '#lib/utils.ts';

	let {
		destination,
		name,
		class: className
	}: {
		destination: NetworkDestination;
		/** Tells buttons for the same network apart. */
		name?: string;
		class?: string;
	} = $props();

	const url = $derived(externalHref(networkUrl(destination)));
	const label = $derived(
		m.publication_delivery_open_network({ platform: getPlatformName(destination.platform) })
	);
</script>

{#if url}
	<Button
		href={url}
		target="_blank"
		rel="noopener noreferrer"
		variant="outline"
		size="sm"
		class={className}
		aria-label={name ? `${label}: ${name}` : undefined}
	>
		{label}
		<ThemeIcon role="external-link" class="size-3.5" />
	</Button>
{/if}
