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
		empty
	}: {
		testId: string;
		reason?: string | null;
		notice?: string;
		empty?: { title: string; iconRole: ThemeIconRole };
	} = $props();
</script>

{#if notice}
	<div data-testid="{testId}-disabled-notice">
		<InlineNotice
			tone="warning"
			message={notice}
			class="flex-col items-stretch sm:flex-row sm:items-center"
		>
			{#snippet actions()}
				<Button
					href="/settings?tab=accounts"
					variant="outline"
					size="sm"
					data-testid="{testId}-disabled-recovery">{m.feature_disabled_open_details()}</Button
				>
			{/snippet}
			{#if reason}
				<p class="mt-1 text-xs leading-5" data-testid="{testId}-disabled-reason">{reason}</p>
			{/if}
		</InlineNotice>
	</div>
{:else if empty}
	<EmptyState
		themeIconRole={empty.iconRole}
		title={empty.title}
		actionLabel={m.feature_disabled_open_details()}
		actionHref="/settings?tab=accounts"
		variant="muted"
	/>
	{#if reason}
		<p class="mt-3 text-xs leading-5 text-muted-foreground" data-testid="{testId}-disabled-reason">
			{reason}
		</p>
	{/if}
{/if}
