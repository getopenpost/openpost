<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { client } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { priorities } from './issues.ts';
	let { id, enabled }: { id: string; enabled: boolean } = $props();
	let busy = $state(false);
	let failed = $state(false);
	let suggestion = $state<{ priority: string; reason: string }>();
	async function assess() {
		if (busy || !enabled) return;
		busy = true;
		failed = false;
		try {
			const { data } = await client.POST('/admin/owner/issues/{id}/suggest', {
				params: { path: { id } }
			});
			if (data) suggestion = data;
			else failed = true;
		} catch {
			failed = true;
		} finally {
			busy = false;
		}
	}
	function reason(choice: string) {
		switch (choice) {
			case 'blocked':
				return m.owner_blocked();
			case 'risk':
				return m.owner_risk();
			case 'workaround':
				return m.owner_workaround();
			case 'reach':
				return m.owner_reach();
			default:
				return m.owner_limited();
		}
	}
</script>

<div class="w-full space-y-2 text-sm">
	{#if enabled}
		{#if suggestion}
			<p role="status">
				{m.owner_review()} ·
				<strong>{priorities().find((p) => p.value === suggestion?.priority)?.label}</strong>
				· {reason(suggestion.reason)}
			</p>
		{:else}
			<Button size="sm" variant="outline" type="button" disabled={busy} onclick={assess}
				>{busy ? m.common_loading() : m.owner_ai()}</Button
			>
			{#if failed}<p class="text-destructive" role="alert">{m.owner_ai_error()}</p>{/if}
		{/if}
		<p class="text-xs text-muted-foreground">{m.owner_ai_hint()}</p>
	{:else}<p class="text-xs text-muted-foreground">{m.owner_ai_off()}</p>{/if}
</div>
