<script lang="ts">
	import { onDestroy } from 'svelte';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { m } from '#lib/paraglide/messages.js';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import ConnectStage from './connect-stage.svelte';
	import CopyButton from './copy-button.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { formatClockTime } from '#lib/relative-time.ts';

	let {
		workspaceID,
		onClose,
		onRefresh
	}: {
		workspaceID: string;
		onClose: () => void;
		onRefresh: () => Promise<void>;
	} = $props();
	let chatID = $state('');
	let pending = $state(false);
	let refreshing = $state(false);
	let error = $state('');
	let command = $state<components['schemas']['IssueTelegramConnectionCodeResponse'] | null>(null);
	let disposed = false;
	onDestroy(() => {
		disposed = true;
	});

	async function refresh() {
		if (refreshing) return;
		refreshing = true;
		try {
			await onRefresh();
			if (!disposed) onClose();
		} finally {
			if (!disposed) refreshing = false;
		}
	}

	async function issueCommand() {
		if (pending) return;
		pending = true;
		error = '';
		try {
			const { data, error: failure } = await client.POST('/accounts/telegram/connection-code', {
				body: { workspace_id: workspaceID, expected_chat_id: chatID.trim() }
			});
			if (disposed) return;
			if (failure || !data) {
				error = failure?.detail || m.accounts_connect_failed();
				return;
			}
			command = data;
		} catch {
			if (!disposed) error = m.accounts_connect_failed();
		} finally {
			if (!disposed) pending = false;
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
		<ConnectStage
			platform="telegram"
			progress={command ? 0.75 : chatID.trim() ? 0.5 : 0}
			busy={pending}
			broken={Boolean(error)}
		/>
		<Dialog.Header>
			<Dialog.Title>{m.accounts_telegram_title()}</Dialog.Title>
			<Dialog.Description>{m.accounts_telegram_description()}</Dialog.Description>
		</Dialog.Header>
		{#if command}
			<div class="min-w-0 space-y-4" aria-live="polite">
				<p class="text-sm">
					{m.accounts_telegram_add_bot() + ' '}
					<a
						class="underline"
						href={`https://t.me/${encodeURIComponent(command.bot_username)}`}
						target="_blank"
						rel="noopener noreferrer">@{command.bot_username}</a
					>
				</p>
				<p class="text-sm">{m.accounts_telegram_send_command()}</p>
				<div
					class="ph-no-capture flex min-w-0 items-center justify-between gap-2 rounded-md border p-3"
				>
					<div class="min-w-0 space-y-1 text-sm">
						<code
							class="font-medium break-all select-all"
							dir="ltr"
							aria-label={m.accounts_telegram_command()}
							data-feedback-redact>{command.code}</code
						>
						<p class="text-xs text-muted-foreground">
							{m.accounts_telegram_expires()}
							<time datetime={command.expires_at}>{formatClockTime(command.expires_at)}</time>
						</p>
					</div>
					<CopyButton
						value={command.code}
						scopeKey={workspaceID}
						variant="outline"
						errorMessage={m.interaction_copy_failed()}
					/>
				</div>
			</div>
			<Dialog.Footer>
				<Button variant="outline" disabled={refreshing} onclick={onClose}
					>{m.common_cancel()}</Button
				>
				<Button disabled={refreshing} onclick={() => void refresh()}
					>{refreshing ? m.common_loading() : m.accounts_telegram_reload()}</Button
				>
			</Dialog.Footer>
		{:else}
			<form
				class="space-y-4"
				onsubmit={(event) => {
					event.preventDefault();
					void issueCommand();
				}}
			>
				<div class="space-y-2">
					<Label for="telegram-chat-id">{m.accounts_telegram_chat_id()}</Label>
					<Input
						id="telegram-chat-id"
						aria-describedby="telegram-chat-id-help"
						bind:value={chatID}
						pattern="-?[1-9][0-9]*"
						maxlength={20}
						required
						autocomplete="off"
						spellcheck="false"
						placeholder="-1001234567890"
					/>
					<p id="telegram-chat-id-help" class="text-sm text-muted-foreground">
						{m.accounts_telegram_chat_id_help() + ' '}
						<a
							class="underline"
							href="https://web.telegram.org/a/"
							target="_blank"
							rel="noopener noreferrer">Telegram Web A</a
						>
					</p>
				</div>
				{#if error}<InlineNotice tone="error" message={error} />{/if}
				<Dialog.Footer>
					<Button variant="outline" type="button" onclick={onClose}>{m.common_cancel()}</Button>
					<Button type="submit" disabled={pending}
						>{pending ? m.common_loading() : m.accounts_telegram_generate()}</Button
					>
				</Dialog.Footer>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
