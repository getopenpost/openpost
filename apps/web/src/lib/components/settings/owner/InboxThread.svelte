<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { threadOptions } from '#lib/query/owner-inbox.ts';
	import { tick, untrack } from 'svelte';
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import AppSelect from '#lib/components/app-select.svelte';
	import * as Tabs from '@openpost/ui/components/tabs';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { createUUID } from '#lib/crypto-random-uuid.ts';
	import { client } from '#lib/api/client.ts';
	import { formatDateTime } from '#lib/relative-time.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { KeptMap, keptText } from '#lib/kept-map.svelte.ts';
	import EmptyState from '#lib/components/empty-state.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import {
		priorities,
		priorityOptions,
		statusOption,
		statuses,
		timeline,
		type Change
	} from './inbox.ts';

	let {
		userId,
		draft,
		onBack,
		onCustomer,
		onFeedback
	}: {
		userId: string;
		draft: string;
		onBack: () => void;
		onCustomer: (userId: string) => void;
		onFeedback: (userId: string) => void;
	} = $props();

	const thread = createInfiniteQuery(() => threadOptions(userId));
	const person = $derived(thread.data?.pages[0]?.person);
	const events = $derived(timeline(thread.data?.pages ?? []));
	let log = $state<HTMLDivElement>();
	let latest = '';
	let busy = $state(false);
	let error = $state('');
	let reminder = $state('');
	let showReminder = $state(false);
	let tab = $state('reply');
	const privateNote = $derived(tab === 'note');
	// Unsent words stay when someone looks at another customer or reloads. The owner console
	// belongs to no workspace, so its words are kept under its own name.
	const kept = new KeptMap('owner', 'drafts', keptText, Boolean);
	const words = (kind: 'reply' | 'note') => kept.get(`${kind}:${userId}`) ?? '';
	const keep = (kind: 'reply' | 'note', text: string) => kept.set(`${kind}:${userId}`, text);
	untrack(() => {
		const unsent = words('reply');
		if (draft && !unsent.includes(draft))
			keep('reply', [unsent, draft].filter(Boolean).join('\n\n'));
	});
	// Each editor owns its retry key. Switching tabs cannot turn a note into a message.
	type Pending = Partial<
		Record<'reply' | 'note', components['schemas']['OwnerInboxWriteInputBody']>
	>;
	const pending: Pending = {};

	$effect.pre(() => {
		const last = events.at(-1);
		if (!log || !last) return;
		const key = last.kind + last.item.id;
		if (key === latest) return;
		const follow =
			!latest ||
			last.kind === 'note' ||
			last.item.from_founder ||
			log.scrollHeight - log.scrollTop - log.clientHeight < 48;
		latest = key;
		if (follow) void tick().then(() => log?.scrollTo({ top: log.scrollHeight }));
	});

	async function older() {
		if (!log || thread.isFetching) return;
		const first = log.querySelector('li');
		const top = first?.getBoundingClientRect().top;
		await thread.fetchNextPage();
		await tick();
		if (log && first?.isConnected && top !== undefined)
			log.scrollTop += first.getBoundingClientRect().top - top;
	}

	async function update(body: Change) {
		if (busy || !person) return;
		busy = true;
		error = '';
		try {
			const { response } = await client.PATCH('/admin/owner/inbox/{user_id}', {
				params: { path: { user_id: userId } },
				body
			});
			if (response.status === 409) {
				error = m.owner_inbox_changed();
				await thread.refetch();
				return;
			}
			if (!response.ok) throw new Error();
			if (body.follow_up_at || body.clear_follow_up) {
				showReminder = false;
				reminder = '';
			}
			await thread.refetch();
		} catch {
			error = m.owner_inbox_save_failed();
		} finally {
			busy = false;
		}
	}

	function setReminder() {
		const date = new Date(reminder);
		if (!(date.getTime() > Date.now())) {
			error = m.compose_schedule_future();
			return;
		}
		void update({ follow_up_at: date.toISOString() });
	}

	async function submit() {
		if (busy || !person || (!privateNote && !person.can_message)) return;
		const kind = privateNote ? 'note' : 'reply';
		const text = words(kind).trim();
		if (!text) {
			error = m.owner_inbox_required();
			return;
		}
		if (Array.from(text).length > 4000) {
			error = m.owner_inbox_length();
			return;
		}
		const previous = pending[kind];
		const body = previous?.text === text ? previous : { request_id: createUUID(), text };
		pending[kind] = body;
		const params = { path: { user_id: userId } };
		busy = true;
		error = '';
		try {
			const result =
				kind === 'note'
					? await client.POST('/admin/owner/inbox/{user_id}/notes', { params, body })
					: await client.POST('/admin/owner/inbox/{user_id}/messages', { params, body });
			if (result.response.status === 409) {
				error = m.owner_inbox_changed();
				await thread.refetch();
				return;
			}
			if (!result.response.ok) throw new Error();
			delete pending[kind];
			keep(kind, '');
			await thread.refetch();
		} catch {
			error = kind === 'note' ? m.owner_inbox_save_failed() : m.owner_inbox_send_failed();
		} finally {
			busy = false;
		}
	}
</script>

<div class="min-w-0 space-y-3 [overflow-wrap:anywhere]">
	<div class="flex flex-wrap items-center gap-2">
		<Button variant="ghost" size="sm" onclick={onBack}
			><ThemeIcon role="arrow-left" />{m.common_back()}</Button
		>
		{#if person}
			<div class="min-w-0 grow basis-48">
				<h3 dir="auto" class="text-ui-start font-medium">{person.name}</h3>
				{#if person.test}<Badge tone="warning">{m.owner_active_test()}</Badge>{/if}
				{#if person.name !== person.email}<p
						dir="auto"
						class="text-ui-start text-xs text-muted-foreground"
					>
						{person.email}
					</p>{/if}
			</div>
			<Button variant="outline" size="sm" onclick={() => onCustomer(userId)}
				>{m.owner_inbox_profile()}</Button
			>
		{/if}
	</div>
	{#if thread.isError}
		<InlineNotice tone="error" message={m.owner_inbox_thread_failed()}>
			{#snippet actions()}<Button variant="outline" onclick={() => void thread.refetch()}
					>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{/if}
	{#if thread.isPending}<PageLoading label={m.common_loading()} />
	{:else if person}
		<div class="flex flex-wrap items-end gap-2">
			{#if person.status !== 'none'}
				<label class="grid min-w-0 grow basis-36 gap-1 text-xs text-muted-foreground"
					>{m.common_status()}
					<AppSelect
						ariaLabel={m.common_status()}
						class="text-foreground"
						disabled={busy}
						bind:value={
							() => person?.status ?? '',
							(next) => {
								const status = statuses.find((value) => value === next);
								if (person && status)
									void update({ status, last_message_id: person.last_message_id });
							}
						}
						options={statuses.map(statusOption)}
					/>
				</label>
			{/if}
			<label class="grid min-w-0 grow basis-32 gap-1 text-xs text-muted-foreground"
				>{m.owner_inbox_priority()}
				<AppSelect
					ariaLabel={m.owner_inbox_priority()}
					class="text-foreground"
					disabled={busy}
					bind:value={
						() => person?.priority ?? '',
						(next) => {
							const priority = priorities.find((value) => value === next);
							if (person && priority) void update({ priority });
						}
					}
					options={priorityOptions()}
				/>
			</label>
			<Button
				variant="outline"
				aria-expanded={showReminder}
				onclick={() => {
					showReminder = !showReminder;
					error = '';
				}}><ThemeIcon role="calendar" />{m.owner_inbox_follow_up()}</Button
			>
		</div>
		{#if person.follow_up_at}
			<div class="flex flex-wrap items-center gap-2 text-sm">
				<span>{m.owner_inbox_follow_up()} · {formatDateTime(person.follow_up_at)}</span>
				<Button
					size="sm"
					variant="ghost"
					disabled={busy}
					onclick={() => void update({ clear_follow_up: true })}>{m.owner_inbox_remove()}</Button
				>
			</div>
		{/if}
		{#if showReminder}
			<form
				class="flex flex-wrap items-end gap-2"
				onsubmit={(event) => {
					event.preventDefault();
					setReminder();
				}}
			>
				<label class="grid min-w-0 grow basis-52 gap-1 text-xs text-muted-foreground"
					>{m.owner_inbox_reminder_hint()}
					<Input
						class="max-w-full text-foreground"
						type="datetime-local"
						bind:value={reminder}
						required
						aria-label={m.owner_inbox_follow_up()}
					/>
				</label>
				<Button variant="outline" type="submit" disabled={busy}>{m.common_save()}</Button>
			</form>
		{/if}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users need to scroll the conversation) -->
		<div
			bind:this={log}
			class="max-h-[min(42dvh,28rem)] min-h-24 overflow-y-auto overscroll-contain border-y py-3"
			role="log"
			tabindex="0"
			aria-label={m.owner_inbox_conversation()}
		>
			{#if thread.hasNextPage}
				<div class="mb-3 text-center">
					<Button size="sm" variant="ghost" disabled={thread.isFetchingNextPage} onclick={older}
						>{m.owner_inbox_older()}</Button
					>
				</div>
			{/if}
			{#if events.length}
				<ol class="flex flex-col gap-3">
					{#each events as event (event.kind + event.item.id)}
						{@const isNote = event.kind === 'note'}
						{@const mine = event.kind === 'message' && event.item.from_founder}
						<li
							class={[
								'grid max-w-[92%] min-w-0 gap-1',
								isNote ? 'w-full max-w-full' : mine ? 'self-end' : 'self-start'
							]}
						>
							<div
								class={[
									'flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground',
									mine && 'justify-end'
								]}
							>
								{#if isNote}<ThemeIcon role="lock" class="size-3.5" />{/if}
								<bdi class="font-medium text-foreground"
									>{isNote ? m.owner_inbox_note() : mine ? m.preview_you() : person.name}</bdi
								>
								<time datetime={event.item.created_at}>{formatDateTime(event.item.created_at)}</time
								>
							</div>
							<p
								dir="auto"
								class={[
									'rounded-xl px-3 py-2 text-sm whitespace-pre-wrap',
									isNote
										? 'border border-dashed'
										: mine
											? 'bg-primary text-primary-foreground'
											: 'bg-muted'
								]}
							>
								{event.item.text}
							</p>
							{#if event.kind === 'message'}
								{@const item = event.item}
								{#if item.has_screenshot || item.has_diagnostics || item.mirror === 'queued' || item.mirror === 'failed' || item.mirror === 'discord'}
									<div
										class={[
											'flex flex-wrap gap-x-2 text-xs text-muted-foreground',
											mine && 'justify-end'
										]}
									>
										{#if item.has_screenshot}<span>{m.founder_screenshot()}</span>{/if}
										{#if item.has_diagnostics}<span>{m.founder_diagnostics()}</span>{/if}
										{#if item.mirror === 'failed'}<span class="text-destructive"
												>{m.owner_inbox_mirror_failed()}</span
											>
										{:else if item.mirror === 'queued'}<span>{m.owner_inbox_mirror_queued()}</span>
										{:else if item.mirror === 'discord'}<span>{m.owner_inbox_via_discord()}</span
											>{/if}
									</div>
								{/if}
							{/if}
						</li>
					{/each}
				</ol>
			{:else}
				<EmptyState size="sm" themeIconRole="inbox" title={m.owner_inbox_none()} />
			{/if}
		</div>

		<Tabs.Root bind:value={tab} onValueChange={() => (error = '')}>
			<Tabs.List aria-label={m.owner_inbox_conversation()}>
				<Tabs.Trigger value="reply">{m.engagement_reply()}</Tabs.Trigger>
				<Tabs.Trigger value="note"
					><ThemeIcon role="lock" class="size-3.5" />{m.owner_inbox_note()}</Tabs.Trigger
				>
			</Tabs.List>
		</Tabs.Root>
		{#if privateNote}
			<Textarea
				rows={3}
				dir="auto"
				bind:value={() => words('note'), (text) => keep('note', text)}
				disabled={busy}
				aria-label={m.owner_inbox_note()}
				placeholder={m.owner_inbox_note()}
			/>
		{:else if person.can_message}
			<Textarea
				rows={3}
				dir="auto"
				bind:value={() => words('reply'), (text) => keep('reply', text)}
				disabled={busy}
				aria-label={m.owner_inbox_write()}
				placeholder={m.owner_inbox_write()}
			/>
		{:else}
			<p class="text-sm text-muted-foreground">{m.owner_inbox_unavailable()}</p>
		{/if}
		{#if error}<InlineNotice tone="error" message={error} />{/if}
		<div class="flex flex-wrap items-center gap-2">
			<Button variant="ghost" size="sm" onclick={() => onFeedback(userId)}
				>{m.owner_inbox_feedback()}</Button
			>
			{#if privateNote || person.can_message}
				<span class="min-w-0 grow basis-40 text-xs text-muted-foreground"
					>{privateNote
						? m.owner_inbox_note_hint()
						: m.owner_inbox_to({ email: person.email })}</span
				>
				<Button variant={privateNote ? 'primary' : 'focal'} disabled={busy} onclick={submit}>
					{#if privateNote}<ThemeIcon role="lock" />{m.scratchpad_save_note()}
					{:else}<ThemeIcon role="send" />{person.last_message_id
							? m.engagement_send_reply()
							: m.founder_send()}{/if}
				</Button>
			{/if}
		</div>
	{/if}
</div>
