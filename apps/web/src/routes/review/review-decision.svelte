<!-- One post's answer: approve it, or ask for a change in a few words. -->
<script lang="ts">
	import { tick } from 'svelte';
	import type { PublicationReview } from '@openpost/query-catalog';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { ReviewAnswer } from './review-inbox.ts';

	interface Props {
		review: PublicationReview;
		answer?: ReviewAnswer;
		error?: string;
		disabled?: boolean;
		onDecide: (decision: ReviewAnswer['decision'], feedback: string) => void;
	}

	let { review, answer, error, disabled = false, onDecide }: Props = $props();

	const uid = $props.id();
	let asking = $state(false);
	let feedback = $state('');
	let field = $state<HTMLTextAreaElement | null>(null);
	let askButton = $state<HTMLButtonElement | null>(null);
	let result = $state<HTMLElement | null>(null);
	let deciding = false;

	// The pressed button is gone once the answer is in, so keyboard focus moves to the answer.
	$effect(() => {
		if (!answer || !deciding) return;
		deciding = false;
		result?.focus({ preventScroll: true });
	});
	function decide(decision: ReviewAnswer['decision'], text = '') {
		deciding = true;
		onDecide(decision, text);
	}

	async function ask() {
		asking = true;
		await tick();
		field?.focus();
	}
	async function cancel() {
		asking = false;
		await tick();
		askButton?.focus();
	}
	function send() {
		if (!disabled && feedback.trim()) decide('changes_requested', feedback);
	}
</script>

<div class="grid min-w-0 content-start gap-3">
	{#if answer}
		<div
			bind:this={result}
			tabindex="-1"
			class="flex min-h-11 min-w-0 items-start gap-2.5 py-2.5 text-sm outline-none"
			role="status"
		>
			<ThemeIcon
				role={answer.decision === 'approved' ? 'check' : 'edit'}
				class={['mt-0.5 size-4 shrink-0', answer.decision === 'approved' && 'text-primary']}
			/>
			<div class="grid min-w-0 gap-1">
				<p class="font-medium">
					{answer.decision === 'approved'
						? m.engagement_review_approved()
						: m.review_asked_change()}
				</p>
				{#if answer.feedback}
					<p dir="auto" class="wrap-anywhere whitespace-pre-wrap text-muted-foreground">
						{answer.feedback}
					</p>
				{/if}
			</div>
		</div>
	{:else if asking}
		<form
			class="grid gap-2"
			onsubmit={(event) => {
				event.preventDefault();
				send();
			}}
		>
			<label for={`${uid}-change`} class="text-sm font-medium"
				>{m.feedback_idea_placeholder()}</label
			>
			<Textarea
				id={`${uid}-change`}
				bind:ref={field}
				bind:value={feedback}
				class="max-h-60 min-h-24"
				rows={3}
				dir="auto"
				maxlength={4000}
				{disabled}
				onkeydown={(event) => {
					if (event.key === 'Escape') {
						event.preventDefault();
						void cancel();
					} else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
						event.preventDefault();
						send();
					}
				}}
			/>
			<div class="flex justify-end gap-2">
				<Button
					type="button"
					variant="ghost"
					class="min-h-9 [@media(pointer:coarse)]:min-h-11"
					onclick={() => void cancel()}
					{disabled}>{m.common_cancel()}</Button
				>
				<Button
					type="submit"
					class="min-h-9 [@media(pointer:coarse)]:min-h-11"
					disabled={disabled || !feedback.trim()}>{m.messages_send()}</Button
				>
			</div>
		</form>
	{:else}
		<div class="flex flex-wrap gap-2" role="group" aria-label={review.snapshot.title || undefined}>
			<Button
				class="min-h-9 flex-1 [@media(pointer:coarse)]:min-h-11"
				onclick={() => decide('approved')}
				{disabled}>{m.cli_authorize_approve()}</Button
			>
			<Button
				bind:ref={askButton}
				class="min-h-9 flex-1 [@media(pointer:coarse)]:min-h-11"
				variant="outline"
				onclick={() => void ask()}
				{disabled}>{m.review_ask_change()}</Button
			>
		</div>
	{/if}
	{#if error}<InlineNotice tone="error" message={error} />{/if}
</div>
