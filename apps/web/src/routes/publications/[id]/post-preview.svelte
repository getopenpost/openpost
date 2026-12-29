<!-- The post as people see it, one account at a time. -->
<script lang="ts">
	import { Tabs, TabsList, TabsTrigger } from '@openpost/ui/components/tabs';
	import type { SocialAccount } from '#lib/api/client.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import PublicationReviewPreview from '#lib/components/publication-review-preview.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import type { Destination, Publication } from '../post-item.ts';

	interface Props {
		publication: Publication;
		accounts: SocialAccount[];
		label: (destination: Destination) => string | undefined;
		/** When it went out, printed where the network prints it. */
		time: string;
	}

	let { publication, accounts, label, time }: Props = $props();

	const uid = $props.id();
	const destinations = $derived(publication.renditions ?? []);
	let picked = $state('');
	const shown = $derived(destinations.find((item) => item.id === picked) ?? destinations[0]);
	const platforms = $derived(Map.groupBy(destinations, (item) => item.platform));
	const name = (destination: Destination) => {
		const platform = getPlatformName(destination.platform);
		return (platforms.get(destination.platform)?.length ?? 0) > 1
			? label(destination) || platform
			: platform;
	};
</script>

<section aria-label={m.compose_preview()} class="min-w-0">
	{#if destinations.length > 1}
		<Tabs value={shown?.id} onValueChange={(value) => (picked = value)}>
			<TabsList class="mb-4 no-scrollbar max-w-full justify-start overflow-x-auto">
				{#each destinations as destination (destination.id)}
					<TabsTrigger
						value={destination.id}
						class="max-w-44 flex-none"
						aria-controls={`${uid}-preview`}
					>
						<PlatformIcon platform={destination.platform} class="size-3.5" />
						<span class="truncate">{name(destination)}</span>
					</TabsTrigger>
				{/each}
			</TabsList>
		</Tabs>
	{/if}
	{#if shown}
		<div
			id={`${uid}-preview`}
			role={destinations.length > 1 ? 'tabpanel' : undefined}
			aria-label={destinations.length > 1 ? name(shown) : undefined}
		>
			<PublicationReviewPreview {publication} {accounts} only={shown.id} {time} />
		</div>
	{/if}
</section>
