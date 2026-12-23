<!-- The history over the conversation: a panel on a small window, a drawer on a phone. -->
<script lang="ts">
	import type { Person, PersonMoment } from '@openpost/query-catalog';
	import * as Panel from '@openpost/ui/components/panel';
	import { m } from '#lib/paraglide/messages.js';
	import PersonHistory from './person-history.svelte';
	import { facts, personName } from './person-text.ts';

	let {
		workspaceId,
		person,
		current,
		now,
		onopen,
		onclose
	}: {
		workspaceId: string;
		person: Person | undefined;
		current?: string;
		now: number;
		onopen: (moment: PersonMoment) => void;
		onclose: () => void;
	} = $props();

	// The words stay while the panel leaves.
	let last = $state.raw<Person>();
	$effect.pre(() => {
		if (person) last = person;
	});
</script>

<Panel.Root bind:open={() => Boolean(person), (open) => !open && onclose()}>
	{#if last}
		<Panel.Content size="sm">
			<Panel.Header
				title={m.people_history_with({ name: personName(last) })}
				description={facts(last, now)}
			/>
			<Panel.Body class="px-0 [--history-inset:var(--panel-padding)]">
				<div class="min-w-0" data-inbox-history>
					<PersonHistory {workspaceId} person={last} {current} {now} {onopen} />
				</div>
			</Panel.Body>
		</Panel.Content>
	{/if}
</Panel.Root>
