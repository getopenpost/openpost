<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/** The example a trigger hands to the workflow while someone builds it. */
	let {
		value = $bindable(),
		rejected,
		invalid,
		disabled,
		readonly,
		onedit,
		onfetch,
		onlive
	}: {
		value: string;
		/** A run just refused this text; the notice above says why. */
		rejected: boolean;
		invalid: boolean;
		disabled: boolean;
		readonly: boolean;
		onedit: () => void;
		/** Left out for a trigger that has nowhere to read an example from. */
		onfetch?: () => void;
		onlive: () => void;
	} = $props();
</script>

<section class="flex h-full min-h-0 flex-col" aria-labelledby="workflow-test-data">
	<header class="flex min-h-12 shrink-0 items-center justify-between gap-2 px-3 py-1.5">
		<h2 id="workflow-test-data" class="text-sm font-medium">{m.workflows_test_data()}</h2>
		{#if onfetch}<Button size="sm" variant="outline" {disabled} onclick={onfetch}
				>{m.workflows_fetch_sample()}</Button
			>{/if}
	</header>
	<div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-3 pb-3">
		<p class="text-xs leading-5 text-muted-foreground">{m.workflows_preview_help()}</p>
		<Textarea
			id="workflow-sample-json"
			aria-label={m.workflows_sample_json()}
			dir="ltr"
			spellcheck={false}
			{readonly}
			class="min-h-64 flex-1 resize-none bg-background font-mono text-xs leading-5"
			bind:value
			aria-invalid={invalid || rejected}
			aria-describedby={rejected ? 'workflow-inspector-error' : undefined}
			oninput={onedit}
		/>
		<Disclosure summary={m.workflows_live()} class="shrink-0">
			<p class="my-2 text-xs leading-5 text-muted-foreground">{m.workflows_live_help()}</p>
			<Button size="sm" variant="outline" disabled={disabled || readonly} onclick={onlive}
				>{m.workflows_run_live()}</Button
			>
		</Disclosure>
	</div>
</section>
