<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { publicationDetailQueryOptions } from '@openpost/query-catalog';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { deliveryOutcomeBucket } from '#lib/delivery-outcome.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { queryAPI } from '#lib/query/api.ts';
	import { getPlatformName } from '#lib/utils.ts';

	/** Why the post this draft corrects failed, and where it is live and stays untouched. */
	let {
		workspaceId,
		publicationId,
		accountIds
	}: { workspaceId: string; publicationId: string; accountIds: string[] } = $props();

	const query = createQuery(() => ({
		...publicationDetailQueryOptions(queryAPI, workspaceId, publicationId),
		enabled: Boolean(workspaceId && publicationId)
	}));
	const destinations = $derived(query.data?.renditions ?? []);
	const failed = $derived(
		destinations.filter(
			(item) =>
				deliveryOutcomeBucket(item) === 'failed' && accountIds.includes(item.social_account_id)
		)
	);
	const live = $derived(destinations.filter((item) => deliveryOutcomeBucket(item) === 'succeeded'));
	const links = $derived(
		live.flatMap((item) => {
			const url = item.remote_unavailable_at
				? ''
				: item.delivery?.external_url || item.external_url;
			return url ? [{ id: item.id, url, platform: getPlatformName(item.platform) }] : [];
		})
	);
	const liveNames = $derived(
		new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(
			new Set(live.map((item) => getPlatformName(item.platform)))
		)
	);
</script>

{#if failed.length || live.length}
	<InlineNotice tone="warning" class="mb-3">
		<div class="space-y-1 [overflow-wrap:anywhere]" data-testid="composer-correction">
			{#each failed as item (item.id)}
				{@const name = getPlatformName(item.platform)}
				{@const reason = item.error_message || m.activity_unknown_failure()}
				<p class="font-medium">
					<!-- Most reasons open with the network's name already. -->
					{#if !reason.startsWith(name)}{name}:{/if}
					{reason}
				</p>
			{/each}
			{#if live.length}
				<p>{m.composer_correction_live({ networks: liveNames })}</p>
				{#if links.length}
					<p class="flex flex-wrap gap-x-4">
						{#each links as link (link.id)}
							<a
								class="font-medium underline underline-offset-4 pointer-coarse:py-2.5"
								href={externalHref(link.url)}
								target="_blank"
								rel="noopener noreferrer"
								>{m.publication_view_on_platform({ platform: link.platform })}</a
							>
						{/each}
					</p>
				{/if}
			{/if}
		</div>
	</InlineNotice>
{/if}
