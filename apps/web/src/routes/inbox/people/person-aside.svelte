<!-- The history as a column beside the conversation. -->
<script lang="ts">
	import type { Person, PersonMoment } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import PersonHistory from './person-history.svelte';

	let {
		workspaceId,
		person,
		current,
		leaving,
		now,
		onopen,
		onclose
	}: {
		workspaceId: string;
		person: Person;
		current?: string;
		leaving: boolean;
		now: number;
		onopen: (moment: PersonMoment) => void;
		onclose: () => void;
	} = $props();

	function keys(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		event.preventDefault();
		onclose();
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -- Escape closes the column from anything inside it. -->
<div class="contents" onkeydown={keys}>
	<div class="flex h-16 shrink-0 items-center justify-between border-b ps-4 pe-2">
		<h2 class="text-sm font-semibold">{m.preview_history()}</h2>
		<Button variant="ghost" size="icon-sm" aria-label={m.common_close()} onclick={onclose}>
			<ThemeIcon role="close" class="size-4" />
		</Button>
	</div>
	<div
		class={[
			'min-h-0 flex-1 overflow-y-auto overscroll-contain transition-opacity duration-150',
			leaving && 'opacity-60'
		]}
	>
		{#key person.id}
			<PersonHistory {workspaceId} {person} {current} {now} {onopen} />
		{/key}
	</div>
</div>
