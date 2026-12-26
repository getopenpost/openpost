<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { readinessStateMessage } from './account-presentation';
	import type { AccountPublishingReadiness } from './account-publishing-readiness.ts';

	let {
		readiness,
		platform,
		retry,
		reconnect
	}: {
		readiness?: AccountPublishingReadiness;
		platform: string;
		retry: () => void;
		reconnect?: () => void;
	} = $props();

	// Healthy accounts stay silent; only stored, known problems are shown.
	const results = $derived(readiness ? [readiness.immediate, readiness.scheduled] : []);
</script>

{#if results.length}
	<div class="mt-auto flex flex-col items-start gap-1">
		<div role="status" class="text-sm text-warning-foreground">
			{#if results[0].state === results[1].state && results[0].canProceed === results[1].canProceed}
				{readinessStateMessage(results[0].state, platform)}
			{:else}
				{#each results as result, i (i)}
					{#if !result.quiet}
						<p>
							<strong>{i === 0 ? m.compose_publish_now() : m.compose_schedule()}</strong> · {readinessStateMessage(
								result.state,
								platform
							)}
						</p>
					{/if}
				{/each}
			{/if}
		</div>
		<div class="flex flex-wrap gap-2">
			{#if reconnect && results.some((result) => result.action === 'reconnect')}
				<Button
					type="button"
					class="min-h-9 [@media(pointer:coarse)]:min-h-11"
					size="sm"
					onclick={reconnect}>{m.common_reconnect_account()}</Button
				>
			{/if}
			{#if results.some((result) => result.action === 'retry')}
				<Button
					type="button"
					variant="link"
					size="sm"
					class="min-h-9 px-0 [@media(pointer:coarse)]:min-h-11"
					onclick={retry}
				>
					{m.accounts_provider_retry_readiness()}
				</Button>
			{/if}
		</div>
	</div>
{/if}
