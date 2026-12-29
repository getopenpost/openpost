<script lang="ts">
	import { tick } from 'svelte';
	import { useQueryClient } from '@tanstack/svelte-query';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { client } from '#lib/api/client.ts';
	import { createUUID } from '#lib/crypto-random-uuid.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import type { Recipient } from './OwnerEmail.ts';

	let {
		id,
		recipients,
		subject = $bindable(),
		message = $bindable(),
		queued = $bindable(),
		onChoose,
		onClose
	}: {
		id: string;
		recipients: Recipient[];
		subject: string;
		message: string;
		/** How many were queued, once the email is on its way. */
		queued: number | undefined;
		onChoose: (reset: boolean) => void;
		onClose: () => void;
	} = $props();

	const cache = useQueryClient();

	let heading = $state<HTMLHeadingElement>();
	let operation = $state('');
	let error = $state('');
	let busy = $state(false);
	let retry = $state(false);
	let stale = $state(false);

	function review(active: boolean) {
		operation = active ? createUUID() : '';
		retry = false;
		error = '';
		void tick().then(() => heading?.focus());
	}

	async function send() {
		if (!operation || busy || queued !== undefined || stale) return;
		const session = captureQueryMutationSession();
		busy = true;
		error = '';
		try {
			const { response, data } = await client.POST('/admin/owner/email', {
				body: {
					operation_id: operation,
					recipients: recipients.map(({ id, email }) => ({ user_id: id, email })),
					subject: subject.trim(),
					message: message.trim()
				}
			});
			if (!settleQueryMutationSession(session, response)) return;
			if (data) {
				queued = data.queued;
				void cache.invalidateQueries({ queryKey: ['owner', 'activity'] });
			} else if (response.status === 409) {
				stale = true;
				error = m.owner_email_stale();
				void cache.invalidateQueries({ queryKey: ['owner'] });
			} else if (response.status === 503) {
				retry = true;
				error = m.owner_email_unavailable();
			} else if ([400, 422].includes(response.status)) {
				review(false);
				error = m.owner_email_invalid();
			} else {
				retry = true;
				error = m.owner_email_error();
			}
		} catch {
			if (!queryMutationSessionIsCurrent(session)) return;
			retry = true;
			error = m.owner_email_error();
		} finally {
			busy = false;
		}
	}
</script>

<section class="min-w-0 space-y-4 text-sm wrap-anywhere" aria-labelledby={id}>
	<h3 {id} bind:this={heading} tabindex="-1" class="font-medium outline-none">
		{operation ? m.owner_email_review() : m.owner_email_write()}
	</h3>

	<dl class="space-y-2 border-y py-3">
		<div class="flex flex-wrap gap-x-3 gap-y-1">
			<dt class="basis-24 text-muted-foreground">{m.common_from()}</dt>
			<dd dir="ltr" class="min-w-0 grow basis-48 text-ui-start">
				Rodrigo &lt;rodrigo@openpo.st&gt;
			</dd>
		</div>
		<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
			<dt class="basis-24 text-muted-foreground">{m.owner_email_recipients()}</dt>
			<dd class="min-w-0 grow basis-48">
				<ul class="space-y-1">
					{#each recipients as person (person.id)}
						<li class="flex flex-wrap items-center gap-x-2 gap-y-1">
							<bdi>{person.email}</bdi>
							{#if person.test}<Badge tone="warning">{m.owner_active_test()}</Badge>{/if}
						</li>
					{/each}
				</ul>
			</dd>
			{#if !operation}
				<dd>
					<Button size="sm" variant="ghost" onclick={() => onChoose(false)}
						>{m.common_edit()}</Button
					>
				</dd>
			{/if}
		</div>
	</dl>

	{#if operation}
		<div class="space-y-2">
			<h4 dir="auto" class="text-ui-start font-semibold">{subject.trim()}</h4>
			<p dir="auto" class="text-ui-start whitespace-pre-wrap">{message.trim()}</p>
		</div>
	{:else}
		<div class="space-y-2">
			<Label for={id + '-subject'}>{m.owner_email_subject()}</Label>
			<Input id={id + '-subject'} bind:value={subject} maxlength={180} dir="auto" required />
		</div>
		<div class="space-y-2">
			<Label for={id + '-message'}>{m.feedback_message()}</Label>
			<Textarea
				id={id + '-message'}
				bind:value={message}
				maxlength={6000}
				rows={7}
				dir="auto"
				required
			/>
		</div>
	{/if}
	<p class="text-ui-start text-xs text-muted-foreground" dir="auto">{m.owner_email_footer()}</p>
	{#if error}<InlineNotice tone="error" message={error} />{/if}
	{#if queued !== undefined}
		{#if queued === recipients.length}
			<InlineNotice
				tone="success"
				message={queued === 1
					? m.settings_invitation_delivery_queued()
					: m.owner_email_queued_many({ count: queued })}
			/>
		{:else}
			<InlineNotice
				tone="warning"
				message={m.owner_email_partial({ queued, total: recipients.length })}
			/>
		{/if}
		<Button variant="outline" onclick={onClose}>{m.common_done()}</Button>
	{:else}
		<div class="flex flex-wrap items-center gap-2">
			<Button variant="ghost" disabled={busy} onclick={onClose}>{m.common_cancel()}</Button>
			{#if stale}
				<Button class="ms-auto" variant="focal" onclick={() => onChoose(true)}
					>{m.owner_email_recipients()}</Button
				>
			{:else if operation}
				{#if !retry}<Button
						class="ms-auto"
						variant="outline"
						disabled={busy}
						onclick={() => review(false)}>{m.common_edit()}</Button
					>{/if}
				<Button variant="focal" class={retry ? 'ms-auto' : ''} disabled={busy} onclick={send}>
					<ThemeIcon role="send" />
					{busy
						? m.auth_forgot_loading()
						: retry
							? m.common_retry()
							: recipients.length === 1
								? m.owner_email_send()
								: m.owner_email_send_many({ count: recipients.length })}
				</Button>
			{:else}
				<Button
					variant="focal"
					class="ms-auto"
					disabled={!subject.trim() || !message.trim()}
					onclick={() => review(true)}>{m.owner_email_review()}</Button
				>
			{/if}
		</div>
	{/if}
</section>
