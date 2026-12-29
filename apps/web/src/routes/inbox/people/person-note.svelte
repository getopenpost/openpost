<!-- One line about a person: read by everyone here, written by editors. -->
<script lang="ts">
	import { tick } from 'svelte';
	import type { Person } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { PersonNotes } from './person-notes.svelte.ts';
	import { personName } from './person-text.ts';

	let { person, notes, canEdit }: { person: Person; notes: PersonNotes; canEdit: boolean } =
		$props();

	const id = $props.id();
	const draft = $derived(canEdit ? notes.draft(person.id) : undefined);
	const saving = $derived(notes.saving(person.id));
	const problem = $derived(notes.problem(person.id));
	let row = $state<HTMLElement>();
	let field = $state<HTMLInputElement | null>(null);
	let clamped = $state(false);

	async function done() {
		await tick();
		row?.querySelector<HTMLElement>('[data-note-open]')?.focus();
	}
	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (saving) return;
		const editing = person.id;
		const form = row;
		const saved = await notes.save(person, () => person);
		if (
			editing !== person.id ||
			!form ||
			(document.activeElement !== document.body && !form.contains(document.activeElement))
		)
			return;
		if (saved) await done();
		else field?.focus();
	}
	function cancel() {
		notes.cancel(person.id);
		void done();
	}
	function keys(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.isComposing) return;
		event.preventDefault();
		event.stopPropagation();
		if (!saving) cancel();
	}
</script>

{#if draft !== undefined}
	<form bind:this={row} class="w-full py-1.5" onsubmit={save} data-testid="person-note-form">
		<div class="flex items-center gap-1.5">
			<Input
				bind:ref={field}
				bind:value={() => draft, (text) => notes.write(person.id, text)}
				maxlength={280}
				dir="auto"
				autocomplete="off"
				readonly={saving}
				aria-label={m.people_note_about({ name: personName(person) })}
				aria-describedby="{id}-help"
				aria-invalid={Boolean(problem) || undefined}
				onkeydown={keys}
				{@attach (input) => input.focus()}
			/>
			<Button type="submit" variant="outline" size="sm" disabled={saving}>
				{saving ? m.common_saving() : m.common_save()}
			</Button>
			<Button variant="ghost" size="sm" disabled={saving} onclick={cancel}>
				{m.common_cancel()}
			</Button>
		</div>
		<p
			id="{id}-help"
			class={['mt-1 text-xs wrap-anywhere', problem ? 'text-destructive' : 'text-muted-foreground']}
			role={problem ? 'alert' : undefined}
		>
			{problem || m.people_note_hint()}
		</p>
	</form>
{:else if person.note}
	<div bind:this={row} class="w-full min-w-0">
		{#if canEdit}
			<button
				type="button"
				data-note-open
				class="flex w-full min-w-0 items-start gap-2 rounded-sm py-1 text-start text-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center"
				onclick={() => notes.begin(person)}
			>
				{@render words(person.note.text)}
			</button>
		{:else}
			<p class="flex items-start gap-2 py-1 text-sm">{@render words(person.note.text)}</p>
		{/if}
	</div>
{:else if canEdit}
	<div bind:this={row} class="ms-auto shrink-0">
		<Button
			variant="ghost"
			size="sm"
			data-note-open
			class="-me-2 text-muted-foreground"
			onclick={() => notes.begin(person)}
		>
			<ThemeIcon role="edit" class="size-3.5" /><span class="@max-[32rem]:sr-only">
				{m.people_note_add()}
			</span>
		</Button>
	</div>
{/if}

{#snippet words(text: string)}
	<ThemeIcon role="edit" class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
	<Tip label={text} disabled={!clamped}>
		{#snippet trigger(props)}
			<span
				{...props}
				tabindex="-1"
				class="line-clamp-2 min-w-0 flex-1 text-ui-start wrap-anywhere"
				dir="auto"
				onpointerover={({ currentTarget }) =>
					(clamped = currentTarget.scrollHeight > currentTarget.clientHeight)}
			>
				{text}
			</span>
		{/snippet}
	</Tip>
{/snippet}
