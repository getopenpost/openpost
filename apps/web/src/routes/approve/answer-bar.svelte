<!-- The two answers. The first one asks who is answering; a change asks for words. -->
<script lang="ts">
	import { tick } from 'svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { m } from '#lib/paraglide/messages.js';
	import type { LinkAnswer } from './review-link.ts';

	let {
		workspace,
		name = $bindable(),
		note = $bindable(),
		approveLabel = m.cli_authorize_approve(),
		canAsk = true,
		busy = false,
		error = '',
		onAnswer
	}: {
		workspace: string;
		name: string;
		note?: string;
		approveLabel?: string;
		/** A change is about one post, so the overview offers approval alone. */
		canAsk?: boolean;
		busy?: boolean;
		error?: string;
		onAnswer: (decision: LinkAnswer) => void;
	} = $props();

	const uid = $props.id();
	let answering = $state<LinkAnswer | 'name'>();
	let typedName = $state('');
	let nameField = $state<HTMLInputElement | null>(null);
	let noteField = $state<HTMLTextAreaElement | null>(null);
	const needsName = $derived(!name || answering === 'name');
	const ready = $derived(
		(!needsName || Boolean(typedName.trim())) &&
			(answering !== 'changes_requested' || Boolean(note?.trim()))
	);

	async function choose(decision: LinkAnswer) {
		if (busy) return;
		if (decision === 'approved' && name) return onAnswer(decision);
		answering = decision;
		await tick();
		(decision === 'changes_requested' ? noteField : nameField)?.focus();
	}
	async function rename() {
		typedName = name;
		answering = 'name';
		await tick();
		nameField?.select();
	}
	function cancel() {
		answering = undefined;
	}
	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!answering || busy || !ready) return;
		if (needsName) name = typedName.trim();
		if (answering === 'name') cancel();
		else onAnswer(answering);
	}
	function keys(event: KeyboardEvent & { currentTarget: HTMLFormElement }) {
		if (event.key === 'Escape' && !busy) {
			event.preventDefault();
			cancel();
		} else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			event.currentTarget.requestSubmit();
		}
	}
</script>

{#if error}<InlineNotice tone="error" message={error} />{/if}
{#if answering}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<form class="grid gap-3" onsubmit={submit} onkeydown={keys}>
		{#if answering === 'changes_requested'}
			<div class="grid gap-1.5">
				<Label for={`${uid}-note`} class="text-sm">{m.feedback_idea_placeholder()}</Label>
				<Textarea
					id={`${uid}-note`}
					bind:ref={noteField}
					bind:value={note}
					class="max-h-40 min-h-20"
					rows={3}
					dir="auto"
					maxlength={4000}
					disabled={busy}
				/>
			</div>
		{/if}
		{#if needsName}
			<div class="grid gap-1.5">
				<Label for={`${uid}-name`} class="text-sm">{m.settings_your_name()}</Label>
				<Input
					id={`${uid}-name`}
					bind:ref={nameField}
					bind:value={typedName}
					autocomplete="name"
					dir="auto"
					maxlength={80}
					disabled={busy}
					aria-describedby={`${uid}-why`}
				/>
				<p id={`${uid}-why`} class="text-xs text-muted-foreground">
					{m.approve_name_hint({ workspace })}
				</p>
			</div>
		{/if}
		<div class="flex flex-wrap justify-end gap-2">
			<Button type="button" variant="ghost" onclick={cancel} disabled={busy}
				>{m.common_cancel()}</Button
			>
			<Button type="submit" class="min-w-24" disabled={busy || !ready}
				>{answering === 'approved'
					? approveLabel
					: answering === 'name'
						? m.common_save()
						: m.messages_send()}</Button
			>
		</div>
	</form>
{:else}
	<div class="flex flex-wrap gap-2">
		<Button
			multiline
			class="max-w-full flex-1 wrap-anywhere"
			onclick={() => void choose('approved')}
			disabled={busy}>{approveLabel}</Button
		>
		{#if canAsk}
			<Button
				multiline
				class="max-w-full flex-1 wrap-anywhere"
				variant="outline"
				onclick={() => void choose('changes_requested')}
				disabled={busy}>{m.review_ask_change()}</Button
			>
		{/if}
	</div>
	{#if name}
		<p class="flex min-w-0 items-center justify-center gap-2 text-xs text-muted-foreground">
			<bdi class="min-w-0 truncate">{m.approve_answering_as({ name })}</bdi>
			<Button variant="link" size="xs" onclick={() => void rename()} disabled={busy}
				>{m.common_edit()}</Button
			>
		</p>
	{/if}
{/if}
