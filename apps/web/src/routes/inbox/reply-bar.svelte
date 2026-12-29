<script lang="ts">
	import type { Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { isSubmitShortcut } from '#lib/inbox-triage.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		value = $bindable(),
		placeholder,
		sendLabel,
		replyingAs,
		note,
		count,
		over = false,
		canSend,
		sending,
		error,
		blocked,
		blockedAction,
		enterSends = false,
		notice,
		onsend,
		onescape
	}: {
		value: string;
		placeholder: string;
		sendLabel: string;
		replyingAs?: string;
		note?: string;
		/** Shown once there is a draft to measure. */
		count?: string;
		over?: boolean;
		canSend: boolean;
		/** Nothing can be typed meanwhile, so a refused text always has room to come back. */
		sending: boolean;
		/** The draft stays in the field. */
		error?: string;
		/** Why this one cannot be answered, in place of the field. */
		blocked?: string;
		blockedAction?: Snippet;
		/** Chats send on Enter where a real keyboard makes Shift+Enter easy. */
		enterSends?: boolean;
		notice?: Snippet;
		onsend: () => void;
		onescape: () => void;
	} = $props();

	const formId = $props.id();

	function keydown(event: KeyboardEvent) {
		if (event.defaultPrevented || event.isComposing) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			onescape();
			return;
		}
		if (event.altKey || event.shiftKey || event.repeat) return;
		const plainEnter =
			enterSends && event.key === 'Enter' && window.matchMedia('(pointer: fine)').matches;
		if (!plainEnter && !isSubmitShortcut(event)) return;
		event.preventDefault();
		if (canSend && !sending) onsend();
	}
</script>

<div
	class="relative shrink-0 border-t bg-background px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-4"
	data-testid="conversation-reply-composer"
>
	{@render notice?.()}
	{#if blocked}
		<div class="flex min-h-11 flex-wrap items-center justify-between gap-2">
			<p class="min-w-0 flex-1 text-sm text-muted-foreground">{blocked}</p>
			{@render blockedAction?.()}
		</div>
	{:else}
		{#if error}<InlineNotice tone="error" size="compact" message={error} class="mb-2" />{/if}
		<form
			class="flex items-end gap-2"
			onsubmit={(event) => {
				event.preventDefault();
				if (canSend && !sending) {
					event.currentTarget.querySelector('textarea')?.focus({ preventScroll: true });
					onsend();
				}
			}}
		>
			<Textarea
				bind:value
				readonly={sending}
				data-inbox-reply
				class="max-h-[min(40dvh,16rem)] min-h-11 overflow-y-auto py-2.5"
				{placeholder}
				aria-label={placeholder}
				aria-describedby="{formId}-meta"
				aria-keyshortcuts="r"
				rows={1}
				dir="auto"
				enterkeyhint={enterSends ? undefined : 'enter'}
				onkeydown={keydown}
			/>
			<Button
				type="submit"
				size="icon"
				class="shrink-0 [@media(pointer:coarse)]:size-11"
				aria-label={sendLabel}
				aria-keyshortcuts="Meta+Enter Control+Enter"
				disabled={!canSend || sending}
			>
				<ThemeIcon role="send" class="size-4" />
			</Button>
		</form>
		<p
			id="{formId}-meta"
			class="mt-1.5 flex min-h-4 flex-wrap items-center gap-x-3 text-xs leading-4 text-muted-foreground"
		>
			{#if sending}
				<span role="status">{m.messages_sending_status()}</span>
			{:else}
				{#if replyingAs}
					<span class="min-w-0 truncate">{m.engagement_replying_as({ account: replyingAs })}</span>
				{/if}
				{#if note}<span>{note}</span>{/if}
			{/if}
			{#if count && value.trim()}
				<span class={['ms-auto tabular-nums', over && 'font-medium text-destructive']}>
					{count}
				</span>
			{/if}
		</p>
	{/if}
</div>
