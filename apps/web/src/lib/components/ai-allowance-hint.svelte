<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { billingStatusQueryOptions } from '@openpost/query-catalog';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { isHostedEdition } from '#lib/edition.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { billingQueryAPI } from '#lib/query/billing.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatCount } from '#lib/format-number.ts';

	let { clips = false, stopped = false }: { clips?: boolean; stopped?: boolean } = $props();
	const workspace = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const billing = createQuery(
		() => ({
			...billingStatusQueryOptions(billingQueryAPI, workspace),
			enabled: isHostedEdition() && !!workspace
		}),
		() => queryClient
	);
	const status = $derived(
		billing.data?.workspace_id === workspace && !billing.isError ? billing.data : undefined
	);
	const allowance = $derived(status?.ai_allowance);
	const percent = $derived(
		allowance?.limit_usd
			? Math.floor((allowance.used_microusd ?? 0) / 10_000 / allowance.limit_usd)
			: 0
	);
	const compare = $derived(
		status?.can_manage_billing &&
			status.provider === 'paddle' &&
			!status.cancel_at_period_end &&
			!allowance?.trial &&
			status.plan_id !== 'agency'
	);
</script>

{#if isHostedEdition() && (stopped ? compare : (clips && allowance?.available !== false) || (status?.can_manage_billing && percent >= 80))}
	<p dir="auto" class="text-ui-start text-xs text-pretty text-muted-foreground">
		{#if clips && !stopped && allowance?.available !== false}{m.ai_allowance_clip_estimate()}{/if}
		{#if !stopped && percent >= 80}{m.ai_allowance_warning({
				percent: formatCount(Math.min(100, percent))
			})}{/if}
		{#if compare && (stopped || percent >= 80)}
			<a
				class="inline-block underline underline-offset-2"
				href={resolveAppPath('/settings?tab=plan')}>{m.ai_allowance_plans()}</a
			>
		{/if}
	</p>
{/if}
