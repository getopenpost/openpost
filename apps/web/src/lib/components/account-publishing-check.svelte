<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { client } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		presentProviderReadiness,
		type ProviderReadinessPresentation
	} from '#lib/provider-readiness.ts';
	import { readinessStateMessage } from './account-presentation';

	let {
		accountId,
		platform,
		reconnect
	}: {
		accountId: string;
		platform: string;
		reconnect?: () => void;
	} = $props();

	let pending = $state(false);
	let failed = $state(false);
	let results = $state<ProviderReadinessPresentation[]>([]);
	const controller = new AbortController();
	onDestroy(() => controller.abort());

	// Ask for the same two decisions as the composer, only on explicit request.
	async function check() {
		if (pending) return;
		pending = true;
		failed = false;
		results = [];
		try {
			const { data } = await client.POST('/capabilities/resolve', {
				signal: controller.signal,
				body: { account_ids: [accountId], creation_preset: 'post', segments: [{ id: 'check' }] }
			});
			const entry = data?.accounts?.find((row) => row.account_id === accountId);
			if (!entry) {
				failed = true;
				return;
			}
			results = [
				presentProviderReadiness(entry.immediate_readiness, 'publish_immediate'),
				presentProviderReadiness(entry.scheduled_readiness, 'publish_scheduled')
			];
		} catch {
			failed = true;
		} finally {
			pending = false;
		}
	}
</script>

<div class="mt-auto flex flex-col items-start gap-1">
	<div role="status" class="text-sm text-muted-foreground">
		{#if failed}
			{m.accounts_access_failed()}
		{:else if results.length}
			{#if results.every((result) => result.quiet)}
				{m.accounts_access_ready()}
			{:else if results[0].state === results[1].state && results[0].canProceed === results[1].canProceed}
				{readinessStateMessage(results[0].state, platform)}
			{:else}
				{#each results as result, i (i)}
					<p>
						<strong>{i === 0 ? m.compose_publish_now() : m.compose_schedule()}</strong> · {result.quiet
							? m.analytics_evidence_available()
							: readinessStateMessage(result.state, platform)}
					</p>
				{/each}
			{/if}
		{/if}
	</div>
	<div class="flex flex-wrap gap-2">
		{#if reconnect && results.some((result) => result.action === 'reconnect')}
			<Button size="sm" onclick={reconnect}>{m.common_reconnect_account()}</Button>
		{/if}
		<Button
			variant="link"
			size="sm"
			class="min-h-11 px-0 sm:min-h-9"
			disabled={pending}
			onclick={check}
		>
			{pending
				? m.common_loading()
				: results.length || failed
					? m.accounts_provider_retry_readiness()
					: m.accounts_check_access()}
		</Button>
	</div>
</div>
