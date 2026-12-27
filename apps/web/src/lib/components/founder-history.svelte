<script lang="ts">
	import { tick } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { createFounderChat } from '#lib/query/founder-chat.svelte.ts';
	import { formatDateTime } from '#lib/relative-time.ts';

	type Chat = ReturnType<typeof createFounderChat>;
	let {
		chat,
		onRestore
	}: {
		chat: Chat;
		onRestore?: (item: Chat['messages'][number]) => void;
	} = $props();

	let log = $state<HTMLDivElement>();
	let loadingOlder = $state(false);
	let latestID = '';
	let latestStatus = '';

	// Keep the reader's place when they're catching up on earlier messages.
	$effect.pre(() => {
		const latest = chat.messages.at(-1);
		if (!log || !latest || (latest.id === latestID && latest.status === latestStatus)) return;
		const follow =
			!latestID || (latest.id !== latestID && !latest.from_founder) || -log.scrollTop < 48;
		latestID = latest.id;
		latestStatus = latest.status;
		if (follow) void tick().then(() => log?.scrollTo({ top: 0 }));
	});

	// A reply is read only after it comes into view in a visible tab.
	$effect(() => {
		const reply = chat.messages.findLast((item) => item.from_founder);
		if (!log || !reply) return;
		const container = log;
		const observer = new IntersectionObserver(
			([entry]) => {
				visible = entry.isIntersecting;
				if (visible) read();
			},
			{ root: container }
		);
		let visible = false;
		function read() {
			if (visible && reply) void chat.markRead(reply.id);
		}
		void tick().then(() => {
			const row = container.querySelector('[data-reply="' + reply.id + '"]');
			if (row && row.isConnected) observer.observe(row);
		});
		document.addEventListener('visibilitychange', read);
		return () => {
			observer.disconnect();
			document.removeEventListener('visibilitychange', read);
		};
	});

	async function loadOlder() {
		if (!log || loadingOlder) return;
		const first = log.querySelector('li');
		const top = first?.getBoundingClientRect().top;
		loadingOlder = true;
		try {
			await chat.loadOlder();
		} finally {
			loadingOlder = false;
			await tick();
			if (log && first?.isConnected && top !== undefined) {
				log.scrollTop += first.getBoundingClientRect().top - top;
			}
		}
	}
</script>

{#if chat.error}
	<InlineNotice tone="warning" message={chat.error}>
		{#snippet actions()}
			<Button variant="outline" type="button" size="sm" onclick={() => void chat.refresh()}>
				{m.common_retry()}
			</Button>
		{/snippet}
	</InlineNotice>
{/if}
{#if chat.messages.length}
	<div
		bind:this={log}
		role="log"
		aria-label={m.founder_history()}
		class="flex min-h-0 min-w-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain px-(--panel-padding) py-4 sm:py-5"
	>
		<!-- One chronological list, anchored at the bottom as the composer changes height. -->
		<div class="shrink-0">
			{#if chat.hasOlder}
				<div class="mb-3 text-center">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={loadingOlder}
						onclick={loadOlder}
					>
						{loadingOlder ? m.common_loading() : m.messages_load_older_messages()}
					</Button>
				</div>
			{/if}
			<ol class="flex flex-col gap-5">
				{#each chat.messages as item (item.id)}
					<li
						data-reply={item.from_founder ? item.id : undefined}
						class={[
							'flex max-w-[90%] flex-col gap-1.5 wrap-anywhere sm:max-w-[82%]',
							item.from_founder ? 'self-start' : 'self-end'
						]}
					>
						<div
							class={[
								'flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground',
								!item.from_founder && 'justify-end'
							]}
						>
							<span class="font-medium text-foreground"
								>{item.from_founder ? m.founder_name() : m.preview_you()}</span
							>
							<time datetime={item.created_at}>{formatDateTime(item.created_at)}</time>
						</div>
						<div
							class={[
								'rounded-xl px-3.5 py-2.5 text-sm/relaxed',
								item.from_founder
									? 'rounded-ss-sm bg-muted'
									: 'rounded-se-sm bg-primary text-primary-foreground'
							]}
						>
							<p class="whitespace-pre-wrap" dir="auto">{item.text}</p>
							{#if item.has_screenshot || item.has_diagnostics}
								<div class="mt-1 flex flex-wrap gap-x-2 text-xs">
									{#if item.has_screenshot}<span>{m.founder_screenshot()}</span>{/if}
									{#if item.has_diagnostics}<span>{m.founder_diagnostics()}</span>{/if}
								</div>
							{/if}
						</div>
						{#if !item.from_founder}
							{#if item.status === 'failed'}
								<div class="flex flex-wrap items-center justify-end gap-x-2">
									<span class="text-xs text-destructive">{m.founder_not_delivered()}</span>
									{#if onRestore}
										<Button
											type="button"
											size="sm"
											variant="outline"
											onclick={() => onRestore?.(item)}
										>
											{m.founder_resend()}
										</Button>
									{/if}
								</div>
							{:else}
								<span class="text-end text-xs text-muted-foreground">
									{item.status === 'queued' ? m.common_queued() : m.messages_sent_status()}
								</span>
							{/if}
						{/if}
					</li>
				{/each}
			</ol>
		</div>
	</div>
{:else if chat.loading}
	<p class="text-sm text-muted-foreground" role="status">{m.common_loading()}</p>
{/if}
