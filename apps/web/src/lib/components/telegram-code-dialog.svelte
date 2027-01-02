<script lang="ts">
	import { onMount } from 'svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { m } from '#lib/paraglide/messages.js';
	import CopyButton from './copy-button.svelte';
	import ConnectStage from './connect-stage.svelte';
	import InlineNotice from './inline-notice.svelte';
	import { formatClockTime } from '#lib/relative-time.ts';
	import { toUserMessage } from '#lib/errors.ts';

	let {
		challenge,
		workspaceID,
		onClose,
		onConnected
	}: {
		challenge: components['schemas']['TelegramChallenge'];
		workspaceID: string;
		onClose: () => void;
		onConnected: (connection: components['schemas']['AccountConnectionResponse']) => Promise<void>;
	} = $props();

	let pending = $state(false);
	let expired = $state(false);
	let notice = $state('');
	let waiting = $state(false);
	let disposed = false;
	const expiry = $derived(new Date(challenge.expires_at));
	onMount(() => {
		const timer = setTimeout(() => (expired = true), Math.max(0, expiry.getTime() - Date.now()));
		return () => {
			disposed = true;
			clearTimeout(timer);
		};
	});

	async function check() {
		if (pending || expired) return;
		pending = true;
		notice = '';
		waiting = false;
		try {
			const { data, error, response } = await client.POST('/accounts/zernio/complete', {
				body: { state: challenge.state },
				cache: 'no-store'
			});
			if (disposed) return;
			if (response.status === 409 && error?.code === 'zernio_pending') {
				waiting = true;
				notice = m.accounts_telegram_pending();
			} else if (response.status === 400) {
				expired = true;
			} else if (error?.code === 'social_account_limit') {
				notice = toUserMessage(error, m.accounts_oauth_account_save_failed());
			} else if (error || data?.workspace_id !== workspaceID || !data.account_ids?.length) {
				notice = m.accounts_zernio_connect_failed();
			} else {
				await onConnected(data);
			}
		} catch {
			notice = m.accounts_zernio_connect_failed();
		} finally {
			pending = false;
		}
	}
</script>

<Dialog.Root
	open
	onOpenChange={(open) => {
		if (!open) onClose();
	}}
>
	<Dialog.Content class="sm:max-w-md">
		<ConnectStage platform="telegram" progress={expired ? 0 : 0.5} broken={expired} />
		<Dialog.Header>
			<Dialog.Title>{m.accounts_telegram_title()}</Dialog.Title>
			<Dialog.Description>{m.accounts_telegram_private_intro()}</Dialog.Description>
		</Dialog.Header>
		{#if expired}
			<InlineNotice tone="warning" message={m.accounts_telegram_code_expired()} />
		{:else}
			<div class="min-w-0 space-y-3 text-sm">
				<a
					class="font-medium underline underline-offset-4"
					href={`https://t.me/${encodeURIComponent(challenge.bot_username)}`}
					target="_blank"
					rel="noopener noreferrer"
					dir="ltr">@{challenge.bot_username}</a
				>
				<p>{m.accounts_telegram_private_bot()}</p>
				<p>{m.accounts_telegram_private_code()}</p>
				<div
					class="ph-no-capture flex min-w-0 items-center justify-between gap-2 rounded-md border p-3"
				>
					<div class="min-w-0 space-y-1">
						<code class="font-medium break-all select-all" dir="ltr" data-feedback-redact
							>{challenge.code}</code
						>
						<p class="text-xs text-muted-foreground">
							{m.accounts_telegram_expires()}
							<time datetime={challenge.expires_at}>{formatClockTime(expiry)}</time>
						</p>
					</div>
					<CopyButton
						value={challenge.code}
						scopeKey={workspaceID}
						variant="outline"
						errorMessage={m.interaction_copy_failed()}
					/>
				</div>
				<p class="text-xs text-muted-foreground">{m.accounts_telegram_private_warning()}</p>
				{#if notice}<InlineNotice tone={waiting ? 'info' : 'error'} message={notice} />{/if}
			</div>
		{/if}
		<Dialog.Footer>
			<Button variant="outline" onclick={onClose}
				>{expired ? m.common_close() : m.common_cancel()}</Button
			>
			{#if !expired}
				<Button disabled={pending} onclick={check}
					>{pending ? m.common_connecting() : m.accounts_telegram_check()}</Button
				>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
