<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { onDestroy } from 'svelte';
	import type { Snippet } from 'svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import HeadlineInput from './headline-input.svelte';
	import RemoveMark from './remove-mark.svelte';
	import { Label } from '@openpost/ui/components/label';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import DialogLoadingStatus from '#lib/components/dialog-loading-status.svelte';
	import {
		oidcIdentitiesQueryOptions,
		OpenPostQueryError,
		securityStatusQueryOptions
	} from '@openpost/query-catalog';
	import { authQueryAPI } from '#lib/query/auth.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { acquireReauthGrant } from '#lib/auth/reauth.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { components } from '#lib/api/types.js';

	export interface ReauthDeleteBlocker {
		key: string;
		message: string;
		/** Where the person clears it, when that is another screen. */
		link?: { href: string; label: string };
	}

	export interface ReauthDeletePreviewSummary {
		blockers: ReauthDeleteBlocker[];
		expectedConfirm: string;
	}

	export interface ReauthDeletePayload {
		confirmText: string;
		currentPassword: string;
		reauthGrant?: string;
	}

	export interface ReauthDeleteDialogActions {
		reloadPreview: () => Promise<void>;
		busy: boolean;
		reportError: (message: string) => void;
	}

	type Security = components['schemas']['SecurityStatusOutputBody'];
	type Identity = components['schemas']['OIDCIdentitySummary'];

	interface Props {
		open?: boolean;
		entityID: string;
		title: string;
		description: string;
		confirmInputID: string;
		confirmLabelFor: (expected: string) => string;
		confirmMode?: 'name' | 'email';
		passwordInputID: string;
		hasPassword: boolean;
		reauthAction: string;
		manageReauthCapabilities?: boolean;
		reauthProviderID?: string;
		hasPasskey?: boolean;
		previewLoader?: (
			entityID: string,
			isCurrent: () => boolean
		) => Promise<ReauthDeletePreviewSummary>;
		fallbackBlockers?: ReauthDeleteBlocker[];
		fallbackExpectedConfirm?: string;
		blockerTitle: string;
		confirmButtonLabel: string;
		pendingButtonLabel?: string;
		fallbackPreviewError: string;
		fallbackDeleteError: string;
		contentClass?: string;
		externalBusy?: boolean;
		onDelete: (payload: ReauthDeletePayload) => void | boolean | Promise<void | boolean>;
		preview?: Snippet;
		extraBlockerActions?: Snippet<[ReauthDeleteDialogActions]>;
	}

	let {
		open = $bindable(false),
		entityID,
		title,
		description,
		confirmInputID,
		confirmLabelFor,
		confirmMode = 'name',
		passwordInputID,
		hasPassword,
		reauthAction,
		manageReauthCapabilities = true,
		reauthProviderID = '',
		hasPasskey = false,
		previewLoader,
		fallbackBlockers = [],
		fallbackExpectedConfirm = '',
		blockerTitle,
		confirmButtonLabel,
		pendingButtonLabel,
		fallbackPreviewError,
		fallbackDeleteError,
		contentClass = 'sm:max-w-lg',
		externalBusy = false,
		onDelete,
		preview,
		extraBlockerActions
	}: Props = $props();

	const formID = $props.id();
	let confirmText = $state('');
	let currentPassword = $state('');
	let error = $state('');
	let previewError = $state('');
	let capabilityError = $state('');
	let pending = $state(false);
	let loading = $state(false);
	let previewReady = $state(false);
	let loadedEntityID = '';
	let expectedConfirm = $state('');
	let loaderBlockers = $state<ReauthDeleteBlocker[]>([]);
	let internalHasPasskey = $state(false);
	let internalProviderID = $state('');
	let requestSequence = 0;

	const usePreviewLoader = $derived(previewLoader !== undefined);
	const blockers = $derived(usePreviewLoader ? loaderBlockers : fallbackBlockers);
	const expected = $derived(usePreviewLoader ? expectedConfirm : fallbackExpectedConfirm);
	const effectiveHasPasskey = $derived(manageReauthCapabilities ? internalHasPasskey : hasPasskey);
	const effectiveProviderID = $derived(
		manageReauthCapabilities ? internalProviderID : reauthProviderID
	);
	const confirmMatches = $derived(
		expected.trim().length > 0 &&
			(confirmMode === 'email'
				? confirmText.trim().toLowerCase() === expected.trim().toLowerCase()
				: confirmText === expected)
	);
	const busy = $derived(pending || externalBusy);
	// Nothing to type until the deletion can go ahead.
	const askConfirm = $derived(blockers.length === 0 && (!usePreviewLoader || previewReady));
	const canReauth = $derived(hasPassword || effectiveHasPasskey || Boolean(effectiveProviderID));
	const canDelete = $derived(
		!loading &&
			!busy &&
			(!usePreviewLoader || (previewReady && loadedEntityID === entityID)) &&
			blockers.length === 0 &&
			confirmMatches &&
			(hasPassword
				? currentPassword.length > 0
				: Boolean(effectiveHasPasskey || effectiveProviderID))
	);

	function clearDialogState() {
		confirmText = '';
		currentPassword = '';
		error = '';
		previewError = '';
		capabilityError = '';
		expectedConfirm = '';
		loaderBlockers = [];
		previewReady = false;
		internalHasPasskey = false;
		internalProviderID = '';
	}

	async function loadPreview(targetEntityID: string) {
		const loader = previewLoader;
		if (!targetEntityID || !loader) return;
		const sequence = ++requestSequence;
		loading = true;
		previewError = '';
		const capabilityPromise =
			hasPassword || !manageReauthCapabilities
				? Promise.resolve()
				: loadReauthCapabilities(targetEntityID, sequence);
		try {
			const summary = await loader(
				targetEntityID,
				() => sequence === requestSequence && open && entityID === targetEntityID
			);
			await capabilityPromise;
			if (sequence !== requestSequence || !open || entityID !== targetEntityID) return;
			loaderBlockers = summary.blockers;
			expectedConfirm = summary.expectedConfirm;
			previewReady = true;
		} catch (cause) {
			if (sequence === requestSequence && open && entityID === targetEntityID) {
				previewError = toUserMessage(cause, fallbackPreviewError);
				loaderBlockers = [];
				expectedConfirm = '';
				previewReady = false;
			}
		} finally {
			if (sequence === requestSequence && open && entityID === targetEntityID) loading = false;
		}
	}

	async function loadReauthCapabilities(targetEntityID: string, sequence: number) {
		const securityOptions = securityStatusQueryOptions(authQueryAPI);
		const identityOptions = oidcIdentitiesQueryOptions(authQueryAPI);
		const cachedSecurity = queryClient.getQueryData<Security>(securityOptions.queryKey);
		const cachedIdentities = queryClient.getQueryData<Identity[]>(identityOptions.queryKey);
		if (cachedSecurity !== undefined)
			internalHasPasskey = (cachedSecurity.passkeys?.length ?? 0) > 0;
		if (cachedIdentities !== undefined) {
			internalProviderID = cachedIdentities.find((identity) => identity.active)?.provider_id ?? '';
		}
		const [securityResult, identityResult] = await Promise.allSettled([
			queryClient.fetchQuery(securityOptions),
			queryClient.fetchQuery(identityOptions)
		]);
		if (sequence !== requestSequence || !open || entityID !== targetEntityID) return;
		if (securityResult.status === 'fulfilled') {
			internalHasPasskey = (securityResult.value.passkeys?.length ?? 0) > 0;
		} else {
			handleCapabilityFailure(securityResult.reason, securityOptions.queryKey, () => {
				internalHasPasskey = false;
			});
		}
		if (identityResult.status === 'fulfilled') {
			internalProviderID =
				identityResult.value.find((identity) => identity.active)?.provider_id ?? '';
		} else {
			handleCapabilityFailure(identityResult.reason, identityOptions.queryKey, () => {
				internalProviderID = '';
			});
		}
	}

	function handleCapabilityFailure(
		cause: unknown,
		queryKey: readonly unknown[],
		clear: () => void
	) {
		if (cause instanceof OpenPostQueryError && (cause.status === 401 || cause.status === 403)) {
			queryClient.removeQueries({ queryKey, exact: true });
			clear();
		}
		capabilityError = toUserMessage(cause, m.settings_action_failed());
	}

	function retryCapabilities() {
		capabilityError = '';
		void loadReauthCapabilities(entityID, requestSequence);
	}

	async function reloadPreview() {
		if (!previewLoader || !entityID) return;
		await loadPreview(entityID);
	}

	function close() {
		if (busy) return;
		requestSequence += 1;
		open = false;
		loading = false;
		clearDialogState();
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		void deleteEntity();
	}

	async function deleteEntity() {
		if (!canDelete) return;
		const targetEntityID = usePreviewLoader ? loadedEntityID : entityID;
		const sequence = requestSequence;
		const confirmation = {
			confirmText,
			currentPassword
		};
		const targetHasPassword = hasPassword;
		const targetHasPasskey = effectiveHasPasskey;
		const targetProviderID = effectiveProviderID;
		const isCurrentRequest = () =>
			sequence === requestSequence &&
			open &&
			entityID === targetEntityID &&
			(!usePreviewLoader || loadedEntityID === targetEntityID);
		pending = true;
		error = '';
		const grant = targetHasPassword
			? ''
			: await acquireReauthGrant(reauthAction, {
					providerID: targetProviderID,
					hasPasskey: targetHasPasskey,
					isCurrent: isCurrentRequest
				}).catch((cause: Error) => {
					if (isCurrentRequest()) error = cause.message;
					return undefined;
				});
		if (grant === null || grant === undefined) {
			pending = false;
			return;
		}
		if (!isCurrentRequest()) {
			pending = false;
			return;
		}
		try {
			const confirmed = await onDelete({
				...confirmation,
				reauthGrant: grant || undefined
			});
			if (confirmed === false) return;
			if (entityID === targetEntityID) open = false;
		} catch (cause) {
			if (entityID === targetEntityID) {
				error = toUserMessage(cause, fallbackDeleteError);
			}
		} finally {
			pending = false;
		}
	}

	$effect(() => {
		if (!open) {
			requestSequence += 1;
			loadedEntityID = '';
			loading = false;
			clearDialogState();
			return;
		}
		if (!entityID || loadedEntityID === entityID) return;
		requestSequence += 1;
		loadedEntityID = entityID;
		loading = false;
		clearDialogState();
		if (previewLoader) void loadPreview(entityID);
	});

	onDestroy(() => {
		requestSequence += 1;
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		aria-busy={loading || busy}
		escapeKeydownBehavior={busy ? 'ignore' : 'close'}
		interactOutsideBehavior={busy ? 'ignore' : 'close'}
		showCloseButton={false}
		class={contentClass}
	>
		<div class="flex gap-4">
			<RemoveMark armed={canDelete} pending={busy} />
			<Dialog.Header class="min-w-0 flex-1">
				<Dialog.Title>{title}</Dialog.Title>
				<Dialog.Description>{description}</Dialog.Description>
			</Dialog.Header>
		</div>

		{#if loading && !previewReady}
			<DialogLoadingStatus />
		{:else}
			<form id={formID} class="space-y-4" onsubmit={submit}>
				{#if blockers.length > 0}
					<InlineNotice tone="warning">
						<p class="font-medium">{blockerTitle}</p>
						<ul class="mt-1 list-disc space-y-1 ps-5">
							{#each blockers as blocker (blocker.key)}<li>
									{blocker.message}
									{#if blocker.link}
										<a
											href={blocker.link.href}
											class="font-medium whitespace-nowrap underline underline-offset-4"
											onclick={close}>{blocker.link.label}</a
										>
									{/if}
								</li>{/each}
						</ul>
						{#if extraBlockerActions || usePreviewLoader}
							<div class="mt-3 flex flex-wrap gap-2">
								{@render extraBlockerActions?.({
									reloadPreview,
									busy,
									reportError: (message: string) => {
										error = message;
									}
								})}
								{#if usePreviewLoader}
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={busy || loading}
										onclick={() => void reloadPreview()}>{m.deletion_check_again()}</Button
									>
								{/if}
							</div>
						{/if}
					</InlineNotice>
				{/if}

				{@render preview?.()}

				{#if previewError}
					<InlineNotice tone="error" message={previewError}>
						{#snippet actions()}
							<Button variant="outline" size="sm" onclick={() => void reloadPreview()}
								>{m.common_retry()}</Button
							>
						{/snippet}
					</InlineNotice>
				{/if}
				{#if error}
					<InlineNotice tone="error" message={error} />
				{/if}
				{#if capabilityError && !hasPassword && manageReauthCapabilities}
					<InlineNotice tone="warning" message={capabilityError}>
						{#snippet actions()}
							<Button variant="outline" size="sm" onclick={retryCapabilities}>
								{m.common_retry()}
							</Button>
						{/snippet}
					</InlineNotice>
				{/if}

				{#if askConfirm}
					<div class="space-y-2">
						<Label for={confirmInputID} class="wrap-anywhere">{confirmLabelFor(expected)}</Label>
						<HeadlineInput
							id={confirmInputID}
							type={confirmMode === 'email' ? 'email' : 'text'}
							bind:value={confirmText}
							ghost={expected}
							autocomplete="off"
							spellcheck={false}
							disabled={busy}
						/>
					</div>

					{#if hasPassword}
						<div class="space-y-2">
							<Label for={passwordInputID}>{m.settings_current_password()}</Label>
							<Input
								id={passwordInputID}
								type="password"
								bind:value={currentPassword}
								autocomplete="current-password"
								disabled={busy}
							/>
						</div>
					{:else if canReauth}
						<p class="text-sm text-muted-foreground">
							{effectiveHasPasskey
								? m.deletion_confirm_passkey()
								: m.deletion_confirm_linked_account()}
						</p>
					{:else if !capabilityError}
						<InlineNotice tone="warning" message={m.deletion_no_reauth()} />
					{/if}
				{/if}
			</form>
		{/if}

		<Dialog.Footer>
			<Button variant="outline" disabled={busy} onclick={close}>
				{askConfirm || loading ? m.common_cancel() : m.common_close()}
			</Button>
			{#if askConfirm || (loading && !previewReady)}<Button
					type="submit"
					form={formID}
					variant="destructive"
					class="w-full gap-2 sm:w-auto"
					disabled={!canDelete}
				>
					{#if busy}<ProtectedIcon
							icon="loading"
							class="size-4 animate-spin motion-reduce:animate-none"
						/>{/if}
					{busy && pendingButtonLabel ? pendingButtonLabel : confirmButtonLabel}
				</Button>{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
