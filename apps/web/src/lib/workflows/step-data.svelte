<script lang="ts">
	import type { ComponentProps, Snippet } from 'svelte';
	import * as Tabs from '@openpost/ui/components/tabs';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { WorkflowData } from './api';
	import DataView from './data-view.svelte';
	import { readStepDataOpen, writeStepDataOpen } from './view-storage';

	/** The values around a step: one quiet row until someone wants them or a result arrives. */
	let {
		input,
		output,
		failed = false,
		arrived = '',
		action
	}: {
		/** Values the step receives. Left out for a trigger, which has none. */
		input?: WorkflowData;
		output: ComponentProps<typeof DataView>;
		failed?: boolean;
		/** Identifies a result that opens the row by itself; closing the row dismisses it. */
		arrived?: string;
		action?: Snippet;
	} = $props();
	const id = $props.id();
	let preferred = $state(readStepDataOpen());
	let dismissed = $state('');
	const open = $derived(preferred || (arrived !== '' && arrived !== dismissed));
	let tab = $derived<'input' | 'output'>(!input || arrived || output.status ? 'output' : 'input');

	function toggle() {
		const next = !open;
		if (!next) dismissed = arrived;
		preferred = next;
		writeStepDataOpen(next);
	}
</script>

{#snippet views()}
	<Tabs.Root value={tab} onValueChange={(next) => (tab = next === 'input' ? 'input' : 'output')}>
		<Tabs.List aria-label={m.workflows_details()}>
			<Tabs.Trigger value="input">{m.workflows_input()}</Tabs.Trigger>
			<Tabs.Trigger value="output">{m.workflows_output()}</Tabs.Trigger>
		</Tabs.List>
	</Tabs.Root>
{/snippet}

<div class="flex min-h-0 shrink-0 flex-col border-t">
	{#if open}
		<div {id} class="flex h-[min(45dvh,26rem)] min-h-0 flex-col border-b bg-muted/20">
			{#if input && tab === 'input'}
				<DataView
					label={m.workflows_input()}
					value={input}
					draggable
					empty={m.workflows_input_help()}
					heading={views}
				/>
			{:else}
				<DataView {...output} heading={input ? views : undefined} />
			{/if}
		</div>
	{/if}
	<div
		class="flex items-center gap-2 px-2 py-2 max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))]"
	>
		<button
			type="button"
			class="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-start text-sm hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11"
			aria-expanded={open}
			aria-controls={open ? id : undefined}
			onclick={toggle}
		>
			<ThemeIcon
				role="chevron-up"
				class="size-3.5 shrink-0 text-muted-foreground {open ? 'rotate-180' : ''}"
			/>
			<span class="font-medium">{m.workflows_data()}</span>
			{#if output.status && !open}<span
					class="truncate text-xs {failed ? 'text-destructive' : 'text-muted-foreground'}"
					>{output.status}</span
				>{/if}
		</button>
		{@render action?.()}
	</div>
</div>
