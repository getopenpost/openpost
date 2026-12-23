<!--
	Who this is to the workspace, read before answering: what they wrote, when they were last
	answered, and a note. It leaves when there is nothing to say.
-->
<script lang="ts">
	import type { Person } from '@openpost/query-catalog';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { formatShortcut } from '#lib/shortcuts.ts';
	import PersonNote from './person-note.svelte';
	import type { PersonNotes } from './person-notes.svelte.ts';
	import { facts, hasHistory } from './person-text.ts';

	let {
		person,
		pending = false,
		notes,
		canEdit,
		now,
		shown = false,
		onhistory
	}: {
		person: Person | undefined;
		/** Keeps the line's place, so the conversation does not jump when it arrives. */
		pending?: boolean;
		notes: PersonNotes;
		canEdit: boolean;
		now: number;
		/** The history is open. */
		shown?: boolean;
		/** Absent where the history is on the page already. */
		onhistory?: () => void;
	} = $props();

	const line = $derived(person ? facts(person, now) : '');
	const writing = $derived(Boolean(person && canEdit && notes.draft(person.id) !== undefined));
</script>

{#if person && (line || person.note || writing)}
	<div
		class={[
			'@container flex min-h-10 shrink-0 items-center gap-x-3 border-b px-3 md:px-4',
			writing || person.note ? 'flex-wrap py-1' : 'py-0.5'
		]}
		data-testid="person-strip"
	>
		{#if line}
			{#if onhistory && hasHistory(person)}
				<Tip label={m.preview_history()} shortcut={formatShortcut('h')}>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							data-person-facts
							aria-keyshortcuts="h"
							aria-expanded={shown}
							class="flex min-h-7 min-w-0 items-center gap-1 rounded-sm text-start text-[0.8125rem] leading-5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
							onclick={onhistory}
						>
							<span class="min-w-0">{line}</span>
							<ThemeIcon role="chevron-right" class="size-3.5 shrink-0" />
						</button>
					{/snippet}
				</Tip>
			{:else}
				<p class="min-w-0 text-[0.8125rem] leading-5 text-muted-foreground">{line}</p>
			{/if}
		{/if}
		<PersonNote {person} {notes} {canEdit} />
	</div>
{:else if pending}
	<div
		class="h-10 shrink-0 border-b [@media(pointer:coarse)]:h-[3.0625rem]"
		aria-hidden="true"
	></div>
{/if}
