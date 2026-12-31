<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { ChatPlace, ChatTurn, ChatUndo } from './types';

	let {
		turn,
		canRetry,
		busy,
		onreveal,
		onundo,
		onretry
	}: {
		turn: ChatTurn;
		canRetry: boolean;
		busy: boolean;
		onreveal: (place: ChatPlace) => void;
		onundo: () => Promise<ChatUndo>;
		onretry: () => void;
	} = $props();

	let undoing = $state(false);
	let blocked = $state('');

	async function undo(): Promise<void> {
		if (undoing || busy) return;
		undoing = true;
		blocked = '';
		try {
			const outcome = await onundo();
			if (outcome === 'changed') blocked = m.editor_chat_undo_changed();
			if (outcome === 'gone') blocked = m.editor_chat_undo_gone();
		} catch {
			blocked = m.editor_chat_undo_gone();
		} finally {
			undoing = false;
		}
	}

	const problem = $derived.by(() => {
		switch (turn.problem) {
			case 'offline':
				return m.editor_chat_offline();
			case 'too_long':
				return m.editor_chat_too_long();
			case 'unavailable':
				return m.editor_chat_not_available();
			case 'failed':
				return m.editor_chat_failed();
		}
		return '';
	});
</script>

<div class="flex flex-col gap-2" data-testid="editor-chat-turn">
	<div class="ms-6 max-w-[calc(100%-1.5rem)] self-end rounded-lg bg-muted px-3 py-2">
		<p class="text-sm break-words whitespace-pre-wrap" dir="auto">{turn.request}</p>
		{#if turn.files.length}
			<p class="mt-1 text-xs break-all text-muted-foreground" dir="auto">{turn.files.join(', ')}</p>
		{/if}
	</div>

	{#if turn.steps.length}
		<ul class="flex flex-col">
			{#each turn.steps as step (step.id)}
				<li>
					<button
						type="button"
						class="flex min-h-7 w-full items-start gap-2 rounded-md px-1 py-1 text-start text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring enabled:hover:bg-muted enabled:hover:text-foreground [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center"
						disabled={!step.place}
						onclick={() => step.place && onreveal(step.place)}
					>
						<span class="mt-px shrink-0">
							{#if step.state === 'running'}
								<ProtectedIcon
									icon="loading"
									class="size-3.5 animate-spin motion-reduce:animate-none"
								/>
							{:else if step.state === 'done'}
								<ThemeIcon role="check" class="size-3.5" />
							{:else}
								<ProtectedIcon icon="warning" class="size-3.5" />
							{/if}
						</span>
						<span class="min-w-0 flex-1 break-words" dir="auto">
							{step.label}
							{#if step.state === 'failed'}
								<span class="block text-destructive"
									>{step.problem || m.editor_chat_step_failed()}</span
								>
							{:else if step.making && step.state === 'running'}
								<span class="block" role="status">{m.editor_chat_making()}</span>
							{/if}
						</span>
					</button>
					{#if step.after}
						<div class="flex gap-2 ps-6.5 pb-1">
							{#each [{ src: step.before, name: m.video_editor_color_before() }, { src: step.after, name: m.video_editor_color_after() }] as picture (picture.name)}
								{#if picture.src}
									<figure class="min-w-0">
										<img
											src={picture.src}
											alt=""
											class="h-16 max-w-full rounded-sm border border-border object-contain"
										/>
										<figcaption class="text-[11px] text-muted-foreground">
											{picture.name}
										</figcaption>
									</figure>
								{/if}
							{/each}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}

	{#if turn.reply}
		<p class="text-sm break-words whitespace-pre-wrap" dir="auto">{turn.reply}</p>
	{/if}
	{#if turn.state === 'stopped'}
		<p class="text-xs text-muted-foreground">{m.editor_chat_stopped()}</p>
	{/if}
	{#if problem}
		<div class="flex flex-wrap items-center gap-2">
			<p class="min-w-0 flex-1 text-xs text-destructive" role="alert">{problem}</p>
			{#if canRetry && turn.problem !== 'too_long' && turn.problem !== 'unavailable'}
				<Button size="sm" variant="outline" onclick={onretry}>{m.common_retry()}</Button>
			{/if}
		</div>
	{/if}
	{#if turn.edits.length && turn.state !== 'working'}
		<div class="flex flex-wrap items-center gap-2">
			{#if turn.undone}
				<p class="text-xs text-muted-foreground">{m.editor_chat_undone()}</p>
			{:else}
				<Button size="sm" variant="ghost" disabled={busy || undoing} onclick={() => void undo()}>
					<ThemeIcon role="undo" />
					{m.common_undo()}
				</Button>
			{/if}
			{#if blocked}
				<p class="min-w-0 flex-1 text-xs text-muted-foreground" role="status">{blocked}</p>
			{/if}
		</div>
	{/if}
</div>
