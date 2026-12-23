<!-- Every account has this inbox's feature turned off: a notice above remaining rows, or the empty state. -->
<script lang="ts">
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';

	let {
		testId,
		reason,
		notice,
		empty,
		reconnect
	}: {
		testId: string;
		reason?: string | null;
		notice?: string;
		empty?: { title: string; iconRole: ThemeIconRole };
		/** The account whose lost permission is the reason, instead of someone's choice. */
		reconnect?: { id: string; message: string };
	} = $props();
	const href = $derived(
		reconnect
			? `/settings?tab=accounts&account_id=${encodeURIComponent(reconnect.id)}`
			: '/settings?tab=accounts'
	);
	const action = $derived(
		reconnect ? m.common_reconnect_account() : m.feature_disabled_open_details()
	);
</script>

{#if notice}
	<div data-testid="{testId}-disabled-notice">
		<InlineNotice
			tone="warning"
			message={reconnect ? reconnect.message : notice}
			class="flex-col items-stretch sm:flex-row sm:items-center"
		>
			{#snippet actions()}
				<Button {href} variant="outline" size="sm" data-testid="{testId}-disabled-recovery"
					>{action}</Button
				>
			{/snippet}
			{#if reason && !reconnect}
				<p class="mt-1 text-xs leading-5" data-testid="{testId}-disabled-reason">{reason}</p>
			{/if}
		</InlineNotice>
	</div>
{:else if empty}
	<EmptyState
		themeIconRole={empty.iconRole}
		title={reconnect ? reconnect.message : empty.title}
		actionLabel={action}
		actionHref={href}
		variant="muted"
	/>
	{#if reason && !reconnect}
		<p class="mt-3 text-xs leading-5 text-muted-foreground" data-testid="{testId}-disabled-reason">
			{reason}
		</p>
	{/if}
{/if}
