<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { deliveryOutcomeBucket } from '#lib/delivery-outcome.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import InlineNotice from './inline-notice.svelte';
	import DestinationNoticeList from './destination-notice-list.svelte';
	import type { DestinationNotice } from './compose/setting-rules';
	import PublicationDeliveryCard from './publication-delivery-card.svelte';

	type Rendition = components['schemas']['RenditionActionOutcome'];

	let {
		publicationID,
		scheduledAt = '',
		timeZone,
		platforms,
		renditions,
		notices = [],
		accountLabels = {},
		accountAvatars = {},
		workspaceActivated = false,
		retryingRenditionID = '',
		onRetry,
		onManualResolution,
		onCreateAnother
	}: {
		publicationID: string;
		/** When the post goes out; empty when it was sent right away. */
		scheduledAt?: string;
		timeZone: string;
		/** Where it goes, for a server answer that lists no destinations. */
		platforms: string[];
		renditions: Rendition[];
		/** Provider notices for the destinations that were just published. */
		notices?: DestinationNotice[];
		accountLabels?: Record<string, string>;
		accountAvatars?: Record<string, string | null | undefined>;
		workspaceActivated?: boolean;
		retryingRenditionID?: string;
		onRetry: (renditionID: string) => void | Promise<void>;
		onManualResolution: (renditionID: string) => void | Promise<void>;
		onCreateAnother: () => void | Promise<void>;
	} = $props();

	const stuck = $derived(
		renditions.filter((rendition) =>
			['failed', 'manual'].includes(deliveryOutcomeBucket(rendition))
		)
	);
	const sentence = $derived.by(() => {
		const going = renditions.length
			? renditions.filter((rendition) => !stuck.includes(rendition)).map((item) => item.platform)
			: platforms;
		const list = (keys: string[]) =>
			new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(
				new Set(keys.map(getPlatformName))
			);
		if (!going.length) {
			return m.composer_result_not_sent({ networks: list(stuck.map((item) => item.platform)) });
		}
		if (!scheduledAt) return m.composer_result_publishing({ networks: list(going) });
		const at = new Date(scheduledAt);
		return m.composer_result_scheduled({
			networks: list(going),
			time: at.toLocaleString(getLocaleTag(), {
				weekday: 'long',
				month: 'long',
				day: 'numeric',
				year: at.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
				hour: 'numeric',
				minute: '2-digit',
				timeZone
			})
		});
	});

	// The button that was pressed is gone, so the focus moves to what happened.
	const focus = (heading: HTMLElement) => heading.focus();
</script>

<section
	class="mx-auto w-full max-w-2xl space-y-4 px-3 py-8 md:px-6 md:py-12"
	aria-labelledby="composer-result"
	data-testid="composer-delivery-feedback"
>
	<div class="flex items-start gap-3">
		<ProtectedIcon
			icon={stuck.length ? 'warning' : 'success'}
			class={[
				'mt-1 size-5 shrink-0',
				stuck.length ? 'text-warning-foreground' : 'text-success-foreground'
			].join(' ')}
		/>
		<h2
			id="composer-result"
			tabindex="-1"
			class="min-w-0 text-lg font-semibold text-balance outline-none"
			{@attach focus}
		>
			{sentence}
		</h2>
	</div>
	<div class="flex flex-wrap gap-2 ps-8">
		<Button
			variant="outline"
			class="pointer-coarse:h-11"
			href={resolveAppPath(`/publications/${encodeURIComponent(publicationID)}`)}
		>
			{m.workspace_activation_view_publication()}
		</Button>
		<Button class="pointer-coarse:h-11" onclick={onCreateAnother}>{m.common_new_post()}</Button>
	</div>
	<DestinationNoticeList {notices} {accountLabels} />
	{#if workspaceActivated}
		<InlineNotice tone="success" message={m.workspace_activation_heading()}>
			<p class="mt-0.5">{m.workspace_activation_description()}</p>
		</InlineNotice>
	{/if}
	{#if stuck.length}
		<div class="grid gap-3 sm:grid-cols-2">
			{#each stuck as rendition (rendition.id)}
				<PublicationDeliveryCard
					{rendition}
					destinationLabel={accountLabels[rendition.social_account_id]}
					accountAvatarUrl={accountAvatars[rendition.social_account_id] ?? ''}
					retrying={retryingRenditionID === rendition.id}
					{onRetry}
					{onManualResolution}
				/>
			{/each}
		</div>
	{/if}
</section>
