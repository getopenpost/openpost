<script lang="ts">
	import { goto } from '$app/navigation';
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import * as Collapsible from '@openpost/ui/components/collapsible';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SettingGroup from '#lib/components/setting-group.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { endedAccessLines } from '#lib/auth/ended-access.ts';
	import { formatCount } from '#lib/format-number.ts';
	import DeleteAccountDialog from '#lib/components/delete-account-dialog.svelte';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { client, type AccountDeletionImpact } from '#lib/api/client.ts';
	import { acquireReauthGrant } from '#lib/auth/reauth.ts';
	import { invalidatePasswordChangeDependencies } from '#lib/query/auth.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';

	interface Props {
		email: string;
		hasPassword: boolean;
		reauthProviderID?: string;
		hasPasskey?: boolean;
		apiTokens?: number;
		connectedApps?: number;
		onPasswordChanged?: () => void | Promise<void>;
	}

	let {
		email,
		hasPassword,
		reauthProviderID = '',
		hasPasskey = false,
		apiTokens = 0,
		connectedApps = 0,
		onPasswordChanged = () => undefined
	}: Props = $props();
	let currentPassword = $state('');
	let newPassword = $state('');
	let confirmPassword = $state('');
	let endApps = $state(false);
	let passwordBusy = $state(false);
	let exportPassword = $state('');
	const unsavedChanges = getOptionalUnsavedChanges();
	const dirty = $derived(
		Boolean(currentPassword || newPassword || confirmPassword || exportPassword)
	);

	$effect(() => {
		unsavedChanges?.set('account-data-settings', dirty, m.settings_unsaved_changes());
		return () => unsavedChanges?.clear('account-data-settings');
	});
	let exportBusy = $state(false);
	let deletionBusy = $state(false);
	let deletionOpen = $state(false);
	let deletionImpact = $state<AccountDeletionImpact | null>(null);
	let notice = $state('');
	let noticeLines = $state.raw<string[]>([]);
	let noticeTone = $state<'success' | 'error'>('success');
	let passwordOpen = $state(false);
	let exportOpen = $state(false);
	let passwordRequestSequence = 0;
	let exportRequestSequence = 0;
	let deletionReviewRequestSequence = 0;
	let deletionActorID = '';
	let active = true;

	onDestroy(() => {
		active = false;
		passwordRequestSequence += 1;
		exportRequestSequence += 1;
		deletionReviewRequestSequence += 1;
	});

	function showError(message: string) {
		noticeTone = 'error';
		noticeLines = [];
		notice = message;
	}

	function showSuccess(message: string, lines: string[] = []) {
		noticeTone = 'success';
		noticeLines = lines;
		notice = message;
	}

	/** What failed, in the order acquireReauthGrant tries its methods. */
	function reauthFailure() {
		if (hasPasskey) return m.reauth_passkey_failed();
		if (reauthProviderID) return m.reauth_identity_start_failed();
		return m.reauth_no_method();
	}

	async function changePassword(event: SubmitEvent) {
		event.preventDefault();
		notice = '';
		if (newPassword.length < 12) {
			showError(m.auth_register_password_short());
			return;
		}
		if (newPassword !== confirmPassword) {
			showError(m.auth_register_password_mismatch());
			return;
		}

		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return;
		const requestSequence = ++passwordRequestSequence;
		const isCurrentRequest = () =>
			active && requestSequence === passwordRequestSequence && get(auth).user?.id === actorID;
		passwordBusy = true;
		const grant = hasPassword
			? ''
			: await acquireReauthGrant('security.password.change', {
					providerID: reauthProviderID,
					hasPasskey,
					isCurrent: isCurrentRequest
				}).catch((error: Error) => {
					if (isCurrentRequest()) showError(toUserMessage(error, reauthFailure()));
					return undefined;
				});
		if (!isCurrentRequest()) return;
		if (grant === null || grant === undefined) {
			passwordBusy = false;
			return;
		}
		const { data, error } = await client.POST('/auth/password', {
			body: {
				current_password: currentPassword,
				new_password: newPassword,
				reauth_grant: grant || undefined,
				end_apps: endApps
			}
		});
		if (error || !data) {
			if (isCurrentRequest()) {
				passwordBusy = false;
				showError(error?.detail ?? m.auth_login_failed());
			}
			return;
		}
		if (get(auth).user?.id === actorID) {
			await invalidatePasswordChangeDependencies(queryClient);
			const preferredWorkspaceID = workspaceCtx.currentWorkspace?.id;
			try {
				const projection = auth.captureUserProjection(actorID);
				if (projection) {
					const bootstrap = await workspaceCtx.loadWorkspaces(preferredWorkspaceID);
					if (get(auth).user?.id === actorID) auth.projectBootstrap(bootstrap, projection);
				}
			} catch {
				// The password changed successfully. Invalidated queries will retry on the next load.
			}
		}
		if (isCurrentRequest()) await onPasswordChanged();
		if (!isCurrentRequest()) return;
		passwordBusy = false;
		currentPassword = '';
		newPassword = '';
		confirmPassword = '';
		passwordOpen = false;
		endApps = false;
		const lines = endedAccessLines(data.ended, {
			tokens: data.api_tokens,
			apps: data.connected_apps
		});
		if (data.ended.sessions) {
			lines.unshift(m.settings_password_signed_out({ count: formatCount(data.ended.sessions) }));
		}
		showSuccess(m.settings_password_changed(), lines);
	}

	async function exportData(event: SubmitEvent) {
		event.preventDefault();
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return;
		const requestSequence = ++exportRequestSequence;
		const isCurrentRequest = () =>
			active && requestSequence === exportRequestSequence && get(auth).user?.id === actorID;
		notice = '';
		exportBusy = true;
		const grant = hasPassword
			? ''
			: await acquireReauthGrant('account.export', {
					providerID: reauthProviderID,
					hasPasskey,
					isCurrent: isCurrentRequest
				}).catch((error: Error) => {
					if (isCurrentRequest()) showError(toUserMessage(error, reauthFailure()));
					return undefined;
				});
		if (!isCurrentRequest()) return;
		if (grant === null || grant === undefined) {
			exportBusy = false;
			return;
		}
		const { data, error } = await client.POST('/auth/account/export', {
			body: {
				current_password: exportPassword,
				reauth_grant: grant || undefined
			}
		});
		if (!isCurrentRequest()) return;
		exportBusy = false;
		if (error || !data) {
			showError(error?.detail ?? m.auth_login_failed());
			return;
		}

		const blob = new Blob([JSON.stringify(data, null, 2)], {
			type: 'application/json'
		});
		const url = URL.createObjectURL(blob);
		try {
			if (!isCurrentRequest()) return;
			const anchor = document.createElement('a');
			anchor.href = url;
			anchor.download = `openpost-account-export-${data.generated_at.slice(0, 10)}.json`;
			anchor.click();
		} finally {
			URL.revokeObjectURL(url);
		}
		if (!isCurrentRequest()) return;
		exportPassword = '';
		exportOpen = false;
		showSuccess(m.settings_export_success());
	}

	async function reviewDeletion() {
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return;
		const requestSequence = ++deletionReviewRequestSequence;
		const isCurrentRequest = () =>
			active && requestSequence === deletionReviewRequestSequence && get(auth).user?.id === actorID;
		notice = '';
		deletionBusy = true;
		const { data, error } = await client.GET('/auth/account/deletion-impact');
		if (!isCurrentRequest()) return;
		deletionBusy = false;
		if (error || !data) {
			showError(error?.detail ?? m.auth_login_failed());
			return;
		}
		deletionActorID = actorID;
		deletionImpact = data;
		deletionOpen = true;
	}

	async function deleted() {
		if (!active || !deletionActorID || get(auth).user?.id !== deletionActorID) return;
		await goto(resolveAppPath('/account-deleted'));
		workspaceCtx.reset();
	}
</script>

<SettingGroup title={m.settings_account_data()}>
	{#if notice}
		<div class="py-3">
			<InlineNotice tone={noticeTone} message={notice}>
				{#if noticeLines.length}
					<ul class="mt-1">
						{#each noticeLines as line (line)}<li>{line}</li>{/each}
					</ul>
				{/if}
			</InlineNotice>
		</div>
	{/if}
	<Collapsible.Root bind:open={passwordOpen}>
		<Collapsible.Trigger
			id="account-password"
			class="group flex min-h-14 w-full items-center gap-3 rounded-md py-3 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
		>
			<span class="min-w-0 flex-1">
				<span class="block text-sm font-medium">
					{hasPassword ? m.settings_change_password() : m.settings_set_password()}
				</span>
			</span>
			<ThemeIcon
				role="chevron-down"
				class="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
			/>
		</Collapsible.Trigger>
		<Collapsible.Content>
			<form onsubmit={changePassword} class="grid gap-3 pt-1 pb-5 sm:grid-cols-2">
				{#if hasPassword}
					<div class="space-y-2">
						<Label for="account-current-password">{m.settings_current_password()}</Label>
						<Input
							id="account-current-password"
							type="password"
							bind:value={currentPassword}
							autocomplete="current-password"
							required
						/>
					</div>
				{:else}
					<p class="self-end text-sm text-muted-foreground">
						{m.settings_step_up_body()}
					</p>
				{/if}
				<div class="space-y-2">
					<Label for="account-new-password">{m.settings_new_password()}</Label>
					<Input
						id="account-new-password"
						type="password"
						bind:value={newPassword}
						autocomplete="new-password"
						minlength={12}
						required
					/>
				</div>
				<div class="space-y-2">
					<Label for="account-confirm-password">{m.settings_confirm_new_password()}</Label>
					<Input
						id="account-confirm-password"
						type="password"
						bind:value={confirmPassword}
						autocomplete="new-password"
						minlength={12}
						required
					/>
				</div>
				{#if apiTokens || connectedApps}
					<label class="flex min-h-11 items-start gap-3 py-1 text-sm sm:col-span-2">
						<Checkbox
							bind:checked={endApps}
							disabled={passwordBusy}
							aria-describedby="account-password-apps"
							class="mt-0.5"
						/>
						<span>
							<span class="block">{m.settings_password_end_apps()}</span>
							<span id="account-password-apps" class="block text-muted-foreground">
								{[
									apiTokens && m.settings_password_tokens({ count: formatCount(apiTokens) }),
									connectedApps && m.settings_password_apps({ count: formatCount(connectedApps) })
								]
									.filter(Boolean)
									.join(' · ')}
							</span>
						</span>
					</label>
				{/if}
				<div class="sm:col-span-2">
					<Button type="submit" disabled={passwordBusy}>
						{#if passwordBusy}<ProtectedIcon
								icon="loading"
								class="size-4 animate-spin motion-reduce:animate-none"
							/>{/if}
						{passwordBusy ? m.settings_change_password_loading() : m.settings_change_password()}
					</Button>
				</div>
			</form>
		</Collapsible.Content>
	</Collapsible.Root>

	<Collapsible.Root bind:open={exportOpen}>
		<Collapsible.Trigger
			id="account-export"
			class="group flex min-h-14 w-full items-center gap-3 rounded-md py-3 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
		>
			<span class="min-w-0 flex-1">
				<span class="block text-sm font-medium">{m.settings_export_data()}</span>
			</span>
			<ThemeIcon
				role="chevron-down"
				class="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
			/>
		</Collapsible.Trigger>
		<Collapsible.Content>
			<form
				onsubmit={exportData}
				class="grid gap-3 pt-1 pb-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end"
			>
				{#if hasPassword}
					<div class="space-y-2">
						<Label for="export-password">{m.settings_export_password()}</Label>
						<Input
							id="export-password"
							type="password"
							bind:value={exportPassword}
							autocomplete="current-password"
							required
						/>
					</div>
				{:else}
					<p class="self-end text-sm text-muted-foreground">
						{m.settings_step_up_body()}
					</p>
				{/if}
				<Button type="submit" variant="outline" disabled={exportBusy}>
					{#if exportBusy}<ProtectedIcon
							icon="loading"
							class="size-4 animate-spin motion-reduce:animate-none"
						/>{/if}
					{exportBusy ? m.settings_export_loading() : m.settings_export_submit()}
				</Button>
			</form>
		</Collapsible.Content>
	</Collapsible.Root>

	<div
		id="account-delete"
		data-slot="setting-row"
		class="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
	>
		<div class="min-w-0">
			<h3 class="text-sm font-medium">{m.settings_delete_account()}</h3>
			<p class="mt-1 max-w-prose text-sm text-muted-foreground">
				{m.settings_delete_account_body()}
			</p>
		</div>
		<Button
			type="button"
			variant="destructive"
			class="shrink-0"
			disabled={deletionBusy}
			onclick={reviewDeletion}
		>
			{#if deletionBusy}<ProtectedIcon
					icon="loading"
					class="size-4 animate-spin motion-reduce:animate-none"
				/>{/if}
			{deletionBusy ? m.settings_delete_loading() : m.settings_delete_review()}
		</Button>
	</div>
</SettingGroup>

{#if deletionImpact}
	<DeleteAccountDialog
		bind:open={deletionOpen}
		{email}
		impact={deletionImpact}
		{hasPassword}
		{reauthProviderID}
		{hasPasskey}
		onDeleted={deleted}
	/>
{/if}
