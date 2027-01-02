<!-- Someone who waits for an answer, and the place to answer them. -->
<script lang="ts">
	import { tick } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { client } from '#lib/api/client.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { inboxSendOperation } from '#lib/inbox-send-operation.ts';
	import { isSubmitShortcut } from '#lib/inbox-triage.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { authorName } from '#lib/person-name.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { formatRelativeTime } from '#lib/relative-time.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import type { WaitingPerson } from './needs-you.ts';

	let {
		person,
		canReply,
		text = $bindable(),
		problem,
		now,
		onsent
	}: {
		person: WaitingPerson;
		canReply: boolean;
		/** What is written so far. It outlives this row and a reload. */
		text: string;
		problem: string;
		now: number;
		onsent: (jobId: string, text: string) => void;
	} = $props();

	let opened = $state(false);
	let sending = $state(false);
	let failure = $state('');
	let field = $state<HTMLTextAreaElement | null>(null);
	let opener = $state<HTMLElement | null>(null);
	// Words from before a reload, or a reply that did not go out, are shown again at once.
	const open = $derived(opened || Boolean(text) || Boolean(problem));
	const name = $derived(authorName(person));
	const about = $derived((person.publication_title || person.publication_excerpt || '').trim());

	async function start() {
		opened = true;
		await tick();
		field?.focus();
	}

	async function cancel() {
		text = '';
		opened = false;
		await tick();
		opener?.focus();
	}

	async function send() {
		const message = text.trim();
		const identity = auth.captureIdentity();
		if (!message || sending || !identity) return;
		const session = captureQueryMutationSession();
		sending = true;
		failure = '';
		try {
			const operation = await inboxSendOperation(
				identity.userID,
				person.workspace_id,
				`engagement:${person.id}:reply`,
				message
			);
			const { data, error } = await client.POST('/engagement/{item_id}/actions', {
				params: { path: { item_id: person.id } },
				body: {
					workspace_id: person.workspace_id,
					action: 'reply',
					client_operation_id: operation.id,
					message
				}
			});
			if (error) throw error;
			operation.complete();
			if (queryMutationSessionIsCurrent(session)) onsent(data?.job_id ?? '', message);
		} catch (cause) {
			failure = toUserMessage(
				cause,
				m.engagement_action_failed_on({ platform: getPlatformName(person.platform) })
			);
		} finally {
			sending = false;
		}
	}

	function keys(event: KeyboardEvent) {
		if (isSubmitShortcut(event)) {
			event.preventDefault();
			void send();
		} else if (event.key === 'Escape' && !text.trim() && !problem) {
			event.preventDefault();
			void cancel();
		}
	}
</script>

<div class="flex items-start gap-3">
	<SocialAccountAvatar
		{name}
		platform={person.platform}
		avatarUrl={person.author_avatar_url}
		handle={person.author_handle}
	/>
	<div class="min-w-0 flex-1">
		<p class="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
			<a
				href={resolveAppPath(
					`/inbox/engagement${person.publication_id ? `?post=${encodeURIComponent(person.publication_id)}` : ''}`
				)}
				class="max-w-full truncate font-medium hover:underline"
				dir="auto"
			>
				{name}
			</a>
			<span class="shrink-0 text-xs text-muted-foreground">
				{formatRelativeTime(person.remote_created_at || person.created_at, now)}
			</span>
			{#if person.follow_up_at}
				<span class="shrink-0 text-xs text-muted-foreground">
					· {m.engagement_follow_up_filter()}
				</span>
			{/if}
		</p>
		<p class="line-clamp-3 text-ui-start text-sm [overflow-wrap:anywhere]" dir="auto">
			{person.body}
		</p>
		{#if about}
			<p class="truncate text-xs text-muted-foreground">
				{m.today_on_post({ post: about })}
			</p>
		{/if}
		{#if open && canReply}
			<div class="mt-2">
				<Textarea
					bind:ref={field}
					bind:value={text}
					readonly={sending}
					rows={2}
					class="min-h-16"
					dir="auto"
					aria-label={m.today_reply_to({ name })}
					aria-invalid={Boolean(failure || problem) || undefined}
					onkeydown={keys}
				/>
				{#if failure || problem}
					<p class="mt-1 text-xs text-destructive" role="alert">{failure || problem}</p>
				{/if}
				<div class="mt-2 flex gap-2">
					<Button variant="outline" size="sm" disabled={!text.trim() || sending} onclick={send}>
						{sending ? m.messages_sending_status() : m.messages_send()}
					</Button>
					{#if !text.trim() && !problem}
						<Button variant="ghost" size="sm" onclick={cancel}>{m.common_cancel()}</Button>
					{/if}
				</div>
			</div>
		{/if}
	</div>
	{#if canReply && !open}
		<Button
			bind:ref={opener}
			variant="outline"
			size="sm"
			aria-label={m.today_reply_to({ name })}
			onclick={start}
		>
			{m.engagement_reply()}
		</Button>
	{/if}
</div>
