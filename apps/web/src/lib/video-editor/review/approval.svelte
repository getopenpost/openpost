<script lang="ts">
	import { tick } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { m } from '#lib/paraglide/messages.js';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';
	import { stageLabel } from './review-actions';
	import { MAX_NOTE_LENGTH, reviewStore } from './review-store.svelte';
	import type { ReviewRequest } from './types';

	let { request }: { request: ReviewRequest } = $props();
	let asking = $state(false);
	let changes = $state('');
	let field = $state<HTMLTextAreaElement | null>(null);

	async function ask(): Promise<void> {
		if (!asking) {
			asking = true;
			await tick();
			field?.focus();
			return;
		}
		const text = changes.trim();
		if (text) reviewStore.addNote({ text, author: 'person', frame: timelineStore.currentFrame });
		reviewStore.answer(request.id, 'changes');
	}
</script>

<section
	class="space-y-2 border-b border-[var(--video-editor-border)] bg-[var(--video-editor-accent-faint)] p-2.5"
>
	<h3 class="font-semibold">{stageLabel(request.stage)}</h3>
	{#if request.message}
		<p dir="auto" class="whitespace-pre-wrap">{request.message}</p>
	{/if}
	{#if asking}
		<Textarea
			size="xs"
			rows={2}
			dir="auto"
			bind:ref={field}
			bind:value={changes}
			aria-label={m.video_editor_review_optional()}
			placeholder={m.video_editor_review_optional()}
			maxlength={MAX_NOTE_LENGTH}
			onkeydown={(event) => {
				if (event.isComposing) return;
				if (event.key === 'Escape') {
					event.stopPropagation();
					asking = false;
				} else if (event.key === 'Enter' && !event.shiftKey) {
					event.preventDefault();
					void ask();
				}
			}}
		/>
	{/if}
	<div class="flex flex-wrap items-center gap-1">
		{#if asking}
			<Button size="xs" variant="outline" onclick={ask}>{m.messages_send()}</Button>
			<Button size="xs" variant="ghost" onclick={() => (asking = false)}>{m.common_cancel()}</Button
			>
		{:else}
			<Button size="xs" variant="outline" onclick={() => reviewStore.answer(request.id, 'approved')}
				>{m.cli_authorize_approve()}</Button
			>
			<Button size="xs" variant="ghost" onclick={ask}>{m.video_editor_review_changes()}</Button>
		{/if}
	</div>
</section>
