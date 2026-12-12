<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { client } from '#lib/api/client.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import AccountPickerList from './account-picker/list.svelte';
	import AccountPickerRow from './account-picker/row.svelte';
	import DestructiveConfirmDialog from './destructive-confirm-dialog.svelte';
	import FormField from './form-field.svelte';
	import InlineNotice from './inline-notice.svelte';
	import ZernioMark from './zernio-mark.svelte';

	let {
		workspaceID,
		serverKey,
		configured,
		isCurrent,
		onClose,
		onChange,
		onRefresh
	}: {
		workspaceID: string;
		serverKey: boolean;
		configured: boolean;
		isCurrent: () => boolean;
		onClose: () => void;
		onChange: (importedIDs?: string[]) => Promise<void>;
		onRefresh: () => Promise<void>;
	} = $props();

	// Keep the credential inside this dialog. Discovery is a direct POST so the
	// request and candidate list never enter either of the query caches.
	let key = $state('');
	let replacing = $state(false);
	const useSaved = $derived(configured && !replacing && !serverKey);
	const controller = new AbortController();
	type Discovery = NonNullable<Awaited<ReturnType<typeof discover>>['data']>;
	let candidates = $state.raw<Discovery['accounts'] | null>(null);
	const hasChoices = $derived(candidates?.some((account) => !account.connected || !useSaved));
	let selected = $state<string[]>([]);
	let pending = $state(false);
	let error = $state('');
	let confirmRemoval = $state(false);
	let step: HTMLDivElement;
	onDestroy(() => controller.abort());

	function credentials() {
		return serverKey || useSaved
			? { workspace_id: workspaceID }
			: { workspace_id: workspaceID, api_key: key.trim() };
	}

	function discover() {
		return client.POST('/accounts/zernio/discover', {
			body: credentials(),
			signal: controller.signal,
			cache: 'no-store'
		});
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (pending || !isCurrent()) return;
		error = '';
		if (!serverKey && !useSaved && !key.trim()) {
			error = m.accounts_field_required();
			return;
		}
		pending = true;
		try {
			if (!candidates) {
				const { data, response } = await discover();
				if ((useSaved || serverKey) && (data || response.status === 400)) await onRefresh();
				if (!isCurrent() || controller.signal.aborted) return;
				if (!data) {
					error =
						response.status === 409
							? m.accounts_zernio_conflict()
							: m.accounts_zernio_discover_failed();
					return;
				}
				candidates = data.accounts;
				await tick();
				step.focus();
				return;
			}
			if (!selected.length) {
				error = m.accounts_zernio_select();
				return;
			}
			const {
				data,
				response,
				error: problem
			} = await client.POST('/accounts/zernio/import', {
				body: { ...credentials(), account_ids: selected },
				cache: 'no-store'
			});
			if (!data) {
				if ((useSaved || serverKey) && response.status === 400) await onRefresh();
				if (problem?.code === 'social_account_limit') error = m.accounts_zernio_limit();
				else if (response.status === 409) error = m.accounts_zernio_conflict();
				else error = m.accounts_zernio_import_failed();
				return;
			}
			key = '';
			await onChange(
				data.accounts.flatMap((account) =>
					account.platform !== 'whatsapp' &&
					selected.includes(account.id) &&
					account.social_account_id
						? [account.social_account_id]
						: []
				)
			);
		} catch {
			// A provider or proxy error can echo credentials.
			error = candidates ? m.accounts_zernio_import_failed() : m.accounts_zernio_discover_failed();
		} finally {
			pending = false;
		}
	}

	async function removeKey() {
		if (!isCurrent()) return { ok: false };
		try {
			const result = await client.DELETE('/accounts/zernio', {
				params: { query: { workspace_id: workspaceID } }
			});
			if (result.error) return { ok: false, message: m.accounts_zernio_remove_failed() };
			await onChange();
			return { ok: true, successMessage: m.accounts_zernio_removed() };
		} catch {
			return { ok: false, message: m.accounts_zernio_remove_failed() };
		}
	}

	async function back() {
		if (candidates) {
			candidates = null;
			selected = [];
		} else {
			replacing = false;
			key = '';
		}
		error = '';
		await tick();
		step.focus();
	}
</script>

<Dialog.Root
	open
	onOpenChange={(open) => {
		if (!open) onClose();
	}}
>
	<Dialog.Content
		class="sm:max-w-md"
		aria-busy={pending}
		showCloseButton={!pending}
		escapeKeydownBehavior={pending ? 'ignore' : 'close'}
		interactOutsideBehavior={pending ? 'ignore' : 'close'}
	>
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2 pe-9">
				<ZernioMark />
				{m.accounts_zernio_available()}
			</Dialog.Title>
			<Dialog.Description>
				{#if candidates}
					{#if hasChoices}
						{m.accounts_zernio_select()}
					{:else if candidates.length}
						{m.accounts_zernio_all_connected()}
					{:else}
						{m.accounts_zernio_empty()}
					{/if}
				{:else if serverKey}
					{m.accounts_zernio_server_key()}
				{:else if useSaved}
					{m.accounts_zernio_saved()}
				{:else}
					{m.accounts_zernio_description()}
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={submit} class="min-w-0 space-y-4" autocomplete="off" data-feedback-redact>
			<div bind:this={step} tabindex="-1" class="space-y-3">
				{#if candidates}
					{#if candidates.length}
						<AccountPickerList
							accounts={candidates}
							columns="single"
							searchText={(item) => `${item.username} ${getPlatformName(item.platform)}`}
						>
							{#snippet children(account)}
								<AccountPickerRow
									name={formatSocialAccountName(account.username, account.platform)}
									platform={account.platform}
									detail={account.connected
										? m.accounts_zernio_connected()
										: account.platform === 'whatsapp'
											? m.accounts_messages_only()
											: ''}
									selected={selected.includes(account.id)}
									disabled={pending || (account.connected && useSaved)}
									onToggle={() => {
										error = '';
										selected = selected.includes(account.id)
											? selected.filter((id) => id !== account.id)
											: [...selected, account.id];
									}}
									class="rounded-md px-2 py-1 hover:bg-accent"
								/>
							{/snippet}
						</AccountPickerList>
					{/if}
					{#if replacing}
						<p class="text-sm text-muted-foreground">{m.accounts_zernio_replace_hint()}</p>
					{/if}
				{:else if useSaved}
					<div class="flex flex-wrap gap-2">
						<Button
							variant="outline"
							type="button"
							disabled={pending}
							onclick={async () => {
								error = '';
								replacing = true;
								await tick();
								step.querySelector('input')?.focus();
							}}>{m.accounts_zernio_replace()}</Button
						>
						<Button
							variant="destructive"
							type="button"
							disabled={pending}
							onclick={() => (confirmRemoval = true)}>{m.accounts_zernio_remove()}</Button
						>
					</div>
				{:else if !serverKey}
					<FormField
						id="zernio-api-key"
						label={m.accounts_zernio_key()}
						description={replacing
							? m.accounts_zernio_replace_hint()
							: m.accounts_zernio_key_hint()}
					>
						{#snippet children({ id, describedBy })}
							<Input
								{id}
								aria-describedby={describedBy}
								type="password"
								autocomplete="off"
								autocapitalize="none"
								spellcheck="false"
								required
								disabled={pending}
								bind:value={key}
							/>
						{/snippet}
					</FormField>
				{/if}
			</div>
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			<Dialog.Footer>
				{#if candidates || replacing}
					<Button type="button" variant="outline" disabled={pending} onclick={back}
						>{m.common_back()}</Button
					>
				{:else}
					<Button type="button" variant="outline" disabled={pending} onclick={onClose}
						>{m.common_cancel()}</Button
					>
				{/if}
				{#if !candidates || hasChoices}
					<Button type="submit" disabled={pending}>
						{pending
							? m.common_loading()
							: candidates
								? m.accounts_zernio_import()
								: m.accounts_zernio_discover()}
					</Button>
				{/if}
			</Dialog.Footer>
		</form>

		<DestructiveConfirmDialog
			bind:open={confirmRemoval}
			title={m.accounts_zernio_remove_title()}
			description={m.accounts_zernio_remove_body()}
			confirmLabel={m.accounts_zernio_remove()}
			onConfirm={removeKey}
		/>
	</Dialog.Content>
</Dialog.Root>
