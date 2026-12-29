<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { queryClient } from '#lib/query/client.ts';
	import { instanceBackupQueryOptions } from '@openpost/query-catalog';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import HeadlineInput from '#lib/components/headline-input.svelte';
	import RemoveMark from '#lib/components/remove-mark.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import {
		BACKUP_EXPORT_URL,
		InstanceBackupError,
		RESTORE_CONFIRMATION_WORD,
		cancelRestore,
		confirmRestore,
		deleteRestorePoint,
		fetchBackupStatus,
		uploadBackup,
		waitForRestart,
		type BackupErrorCode,
		type BackupStatus,
		type BackupSummary
	} from '#lib/instance-backup.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { formatBytes as formatByteSize } from '#lib/byte-size.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { formatRecordTime } from '#lib/relative-time.ts';
	import { NO_VALUE } from '#lib/format-number.ts';

	type Phase =
		| 'idle'
		| 'uploading'
		| 'discarding'
		| 'confirming'
		| 'restarting'
		| 'restarted'
		| 'timeout';

	let { active, userID }: { active: boolean; userID: string } = $props();
	const backupOptions = instanceBackupQueryOptions({ getInstanceBackup: fetchBackupStatus });
	const backupQuery = createQuery(() => ({
		...backupOptions,
		enabled: active && Boolean(userID)
	}));
	const status = $derived(backupQuery.data ?? null);
	const loadError = $derived(backupQuery.error ? m.settings_backup_load_failed() : '');
	const reportInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.instanceBackup
	);
	$effect(() => reportInitialLoad(active && backupQuery.isPending && !status));
	let actionError = $state('');
	let phase = $state<Phase>('idle');
	let progress = $state(0);
	let confirmOpen = $state(false);
	let confirmText = $state('');
	let deleteConfirmOpen = $state(false);
	let pendingRestorePoint = $state('');
	let fileInput = $state<HTMLInputElement | null>(null);
	let uploadAbort: AbortController | null = null;
	let restartAbort: AbortController | null = null;

	const pending = $derived<BackupSummary | null>(status?.pending ?? null);
	const busy = $derived(
		phase === 'uploading' ||
			phase === 'discarding' ||
			phase === 'confirming' ||
			phase === 'restarting'
	);
	const confirmMatches = $derived(confirmText.trim().toLowerCase() === RESTORE_CONFIRMATION_WORD);

	async function refresh() {
		await backupQuery.refetch();
	}

	$effect(() => {
		if (!confirmOpen) confirmText = '';
	});

	onDestroy(() => {
		uploadAbort?.abort();
		restartAbort?.abort();
	});

	function formatBytes(value: number) {
		return formatByteSize(value, { locale: getLocaleTag(), base: 'iec' }) ?? NO_VALUE;
	}

	function failureMessage(code: BackupErrorCode) {
		switch (code) {
			case 'invalid_backup':
				return m.settings_backup_error_invalid();
			case 'incompatible_backup':
				return m.settings_backup_error_incompatible();
			case 'backup_too_new':
				return m.settings_backup_error_too_new();
			case 'key_mismatch':
				return m.settings_backup_error_key_mismatch();
			case 'busy':
				return m.settings_backup_error_busy();
			case 'restart_unavailable':
				return m.settings_backup_error_restart_unavailable();
			default:
				return m.settings_backup_error_generic();
		}
	}

	function unsupportedMessage(reason: BackupStatus['unsupported_reason']) {
		if (reason === 'storage') return m.settings_backup_unsupported_storage();
		if (reason === 'process_role') return m.settings_backup_unsupported_process_role();
		return m.settings_backup_unsupported_database();
	}

	function chooseFile() {
		fileInput?.click();
	}

	async function onFileChosen() {
		const file = fileInput?.files?.[0];
		if (fileInput) fileInput.value = '';
		if (!file) return;
		actionError = '';
		phase = 'uploading';
		progress = 0;
		uploadAbort = new AbortController();
		try {
			await uploadBackup(file, (fraction) => (progress = fraction), uploadAbort.signal);
			await refresh();
			phase = 'idle';
		} catch (cause) {
			phase = 'idle';
			if (cause instanceof DOMException && cause.name === 'AbortError') return;
			actionError = failureMessage(cause instanceof InstanceBackupError ? cause.code : 'unknown');
			await refresh();
		} finally {
			uploadAbort = null;
		}
	}

	async function discardPending() {
		if (busy || !pending) return;
		actionError = '';
		phase = 'discarding';
		try {
			await cancelRestore();
			await refresh();
		} catch (cause) {
			actionError = failureMessage(cause instanceof InstanceBackupError ? cause.code : 'unknown');
		} finally {
			phase = 'idle';
		}
	}

	async function startRestore() {
		if (!confirmOpen || !confirmMatches || busy) return;
		actionError = '';
		phase = 'confirming';
		try {
			await confirmRestore();
		} catch (cause) {
			phase = 'idle';
			confirmOpen = false;
			actionError = failureMessage(cause instanceof InstanceBackupError ? cause.code : 'unknown');
			return;
		}
		confirmOpen = false;
		phase = 'restarting';
		restartAbort = new AbortController();
		const ready = await waitForRestart(restartAbort.signal);
		phase = ready && (await restoreWasApplied(restartAbort.signal)) ? 'restarted' : 'timeout';
	}

	async function restoreWasApplied(signal: AbortSignal) {
		try {
			const current = await fetchBackupStatus(signal);
			queryClient.setQueryData(backupOptions.queryKey, current);
			return current.pending === undefined;
		} catch (cause) {
			return cause instanceof InstanceBackupError && cause.status === 401;
		}
	}

	function requestRestorePointDelete(name: string) {
		pendingRestorePoint = name;
		deleteConfirmOpen = true;
	}

	async function confirmRestorePointDelete(): Promise<DestructiveActionOutcome> {
		const name = pendingRestorePoint;
		if (!name) return { ok: false };
		try {
			await deleteRestorePoint(name);
			await refresh();
			return { ok: true };
		} catch (cause) {
			return {
				ok: false,
				message: failureMessage(cause instanceof InstanceBackupError ? cause.code : 'unknown')
			};
		}
	}

	function reloadApp() {
		window.location.reload();
	}
</script>

<div id="instance-backup" class="@container scroll-mt-24 space-y-4" data-testid="instance-backup">
	<SectionHeader title={m.settings_backup_title()} />

	{#if loadError}
		<InlineNotice tone={status ? 'warning' : 'error'} message={loadError}>
			{#snippet actions()}<Button variant="outline" size="sm" onclick={refresh}
					>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{/if}
	{#if !status && !loadError}
		<PageLoading layout="list" label={m.common_loading()} items={2} />
	{:else if status && !status.supported}
		<InlineNotice tone="info" message={unsupportedMessage(status.unsupported_reason)} />
	{:else if status}
		{#if actionError}
			<InlineNotice tone="error" message={actionError} onDismiss={() => (actionError = '')} />
		{/if}

		<div class="grid gap-4 @2xl:grid-cols-2">
			<section class="flex min-w-0 flex-col items-start gap-3">
				<h3 class="font-medium">{m.settings_backup_export_title()}</h3>
				<p class="text-sm wrap-anywhere text-muted-foreground">{m.settings_backup_key_note()}</p>
				<Button href={BACKUP_EXPORT_URL} download disabled={busy} class="mt-auto w-full @lg:w-auto">
					{m.settings_backup_export_button()}
				</Button>
			</section>

			<section
				class="flex min-w-0 flex-col items-start gap-3 border-t pt-4 @2xl:border-t-0 @2xl:pt-0"
			>
				<h3 class="font-medium">{m.settings_backup_restore_title()}</h3>
				<Input
					bind:ref={fileInput}
					type="file"
					aria-label={m.settings_backup_choose_file()}
					accept=".zip,application/zip"
					class="hidden"
					tabindex={-1}
					onchange={onFileChosen}
				/>
				{#if phase === 'uploading'}
					<div class="w-full space-y-2" role="status" aria-live="polite">
						<p id="backup-upload-status" class="text-sm">
							{m.settings_backup_uploading({ percent: Math.round(progress * 100) })}
						</p>
						<progress
							aria-labelledby="backup-upload-status"
							class="h-2 w-full"
							max="1"
							value={progress}
						></progress>
						<Button variant="outline" size="sm" onclick={() => uploadAbort?.abort()}>
							{m.common_cancel()}
						</Button>
					</div>
				{:else if pending}
					<InlineNotice tone="warning" class="w-full">
						<p class="font-medium">{m.settings_backup_ready_title()}</p>
						<p class="mt-1">
							{m.settings_backup_ready_body({
								date: formatRecordTime(pending.created_at),
								files: pending.media_files,
								size: formatBytes(pending.database_bytes + pending.media_bytes)
							})}
						</p>
					</InlineNotice>
					<div class="mt-auto flex w-full flex-col gap-2 @lg:flex-row @lg:flex-wrap">
						<Button variant="destructive" disabled={busy} onclick={() => (confirmOpen = true)}>
							{m.settings_backup_restore_button()}
						</Button>
						<Button
							variant="outline"
							disabled={busy}
							aria-busy={phase === 'discarding'}
							onclick={discardPending}
						>
							{#if phase === 'discarding'}
								<ProtectedIcon
									icon="loading"
									class="size-4 animate-spin motion-reduce:animate-none"
								/>
							{/if}
							{m.settings_backup_discard()}
						</Button>
					</div>
				{:else}
					<Button
						variant="outline"
						class="mt-auto w-full @lg:w-auto"
						disabled={busy}
						onclick={chooseFile}
					>
						{m.settings_backup_choose_file()}
					</Button>
				{/if}
			</section>
		</div>

		{#if phase === 'restarting'}
			<InlineNotice tone="info" message={m.settings_backup_restarting()} />
		{:else if phase === 'restarted'}
			<InlineNotice tone="success">
				<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<p>{m.settings_backup_restarted()}</p>
					<Button size="sm" onclick={reloadApp}>{m.settings_backup_reload()}</Button>
				</div>
			</InlineNotice>
		{:else if phase === 'timeout'}
			<InlineNotice tone="warning" message={m.settings_backup_restart_timeout()} />
		{/if}

		{#if status.restore_points.length > 0}
			<section class="space-y-1 border-t pt-4">
				<h3 class="font-medium">{m.settings_backup_points_title()}</h3>
				<ul class="divide-y">
					{#each status.restore_points as point (point.name)}
						<li class="flex items-center justify-between gap-3 py-2">
							<span class="min-w-0 text-sm">
								{formatRecordTime(point.created_at)}
								<span class="block text-muted-foreground @lg:inline">
									<span class="me-1 hidden @lg:inline">·</span>{formatBytes(point.bytes)}
								</span>
							</span>
							<Button
								variant="destructive"
								size="sm"
								disabled={busy}
								onclick={() => requestRestorePointDelete(point.name)}
							>
								{m.common_delete()}
							</Button>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
	{/if}
</div>

<Dialog.Root bind:open={confirmOpen}>
	<Dialog.Content
		aria-busy={phase === 'confirming'}
		escapeKeydownBehavior={phase === 'confirming' ? 'ignore' : 'close'}
		interactOutsideBehavior={phase === 'confirming' ? 'ignore' : 'close'}
		showCloseButton={false}
		class="sm:max-w-md"
	>
		<div class="flex gap-4 max-sm:flex-col">
			<RemoveMark kind="stop" armed={confirmMatches} pending={phase === 'confirming'} />
			<Dialog.Header class="min-w-0 flex-1">
				<Dialog.Title>{m.settings_backup_confirm_title()}</Dialog.Title>
				<Dialog.Description>{m.settings_backup_confirm_body()}</Dialog.Description>
			</Dialog.Header>
		</div>
		<div class="space-y-2">
			<Label for="backup-restore-confirmation">
				{m.settings_backup_confirm_prompt({ word: RESTORE_CONFIRMATION_WORD })}
			</Label>
			<HeadlineInput
				id="backup-restore-confirmation"
				bind:value={confirmText}
				ghost={RESTORE_CONFIRMATION_WORD}
				autocomplete="off"
				spellcheck={false}
				onkeydown={(event) => {
					if (event.key === 'Enter') void startRestore();
				}}
			/>
		</div>
		<Dialog.Footer>
			<Button
				variant="outline"
				class="w-full sm:w-auto"
				disabled={phase === 'confirming'}
				onclick={() => (confirmOpen = false)}
			>
				{m.common_cancel()}
			</Button>
			<Button
				variant="destructive"
				class="w-full sm:w-auto"
				disabled={!confirmMatches || phase === 'confirming'}
				onclick={startRestore}
			>
				{#if phase === 'confirming'}<ProtectedIcon
						icon="loading"
						class="size-4 animate-spin motion-reduce:animate-none"
					/>{/if}
				{m.settings_backup_confirm_button()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<DestructiveConfirmDialog
	bind:open={deleteConfirmOpen}
	title={m.settings_backup_points_delete_confirm_title()}
	description={m.settings_backup_points_delete_confirm_body()}
	onConfirm={confirmRestorePointDelete}
/>
