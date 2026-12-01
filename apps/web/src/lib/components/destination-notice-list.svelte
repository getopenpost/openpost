<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import SettingNoticeText from './setting-notice-text.svelte';
	import { noticesSpanAccounts, type DestinationNotice } from './compose/setting-rules';

	let {
		notices,
		accountLabels = {},
		class: className
	}: {
		notices: DestinationNotice[];
		accountLabels?: Record<string, string>;
		class?: string;
	} = $props();

	const prefixed = $derived(noticesSpanAccounts(notices));
</script>

{#if notices.length > 0}
	<div class={['space-y-0.5 text-xs text-muted-foreground', className]}>
		{#each notices as item (item.id)}
			<p>
				{#if prefixed}
					<span class="font-medium text-foreground"
						>{m.compose_notice_for_account({
							account: accountLabels[item.accountId] ?? item.accountId
						})}</span
					>
				{/if}
				<SettingNoticeText notice={item.notice} />
			</p>
		{/each}
	</div>
{/if}
