<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import type { Step, Run } from './api';
	let { step, output }: { step?: Step; output: NonNullable<Run['steps']>[number]['output'] } =
		$props();
	const names = $derived(new Map(step?.routes?.map((r) => [r.id, r.label])));
	const reason = $derived(
		new Map([
			['low_probability', m.workflows_route_low_probability()],
			['low_margin', m.workflows_route_low_margin()],
			['missing_distribution', m.workflows_route_missing_distribution()],
			['refused', m.workflows_route_refused()]
		]).get(String(output?.uncertainty_reason))
	);
	const percent = $derived(
		new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: 2 })
	);
	const route = $derived(String(output?.route ?? ''));
</script>

<div class="min-w-0 space-y-2 py-2 text-sm">
	{#if output?.preview}<p class="text-xs text-muted-foreground">
			{m.workflows_route_preview()}
		</p>{/if}
	<p class="font-medium wrap-anywhere">{names.get(route) || route || m.workflows_route_none()}</p>
	<dl class="space-y-1 text-xs">
		{#each [{ label: m.workflows_route_probability_label(), value: output?.probability }, { label: m.workflows_route_lead(), value: output?.margin }] as metric}
			<div class="flex flex-wrap justify-between gap-2">
				<dt class="text-muted-foreground">{metric.label}</dt>
				<dd class="font-medium tabular-nums">
					{metric.value == null ? '-' : percent.format(Number(metric.value))}
				</dd>
			</div>
		{/each}
	</dl>
	{#if reason}<p class="text-xs text-muted-foreground">{reason}</p>{/if}
	{#if output?.status === 'skipped'}<p>{m.workflows_skipped()}</p>
	{:else if output?.status === 'needs_attention'}<p>{m.workflows_comment_review()}</p>
	{:else if output?.status === 'fallback_branch'}<p>{m.workflows_route_fallback()}</p>{/if}
</div>
