<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { client } from '#lib/api/client.ts';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import type { components } from '#lib/api/types.js';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import { formatSocialAccountName } from '#lib/utils.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Label } from '@openpost/ui/components/label';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import { getPlatformName } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		accountManagementReturnHref,
		clearAccountManagementContinuation,
		accountConnectionHref
	} from '#lib/account-management-route.ts';
	import { resolveAppPath } from '#lib/app-path.ts';

	type Selection = components['schemas']['AccountSelectionResponse'];
	type SelectionOption = components['schemas']['AccountSelectionOption'];
	type CallbackState = 'loading' | 'selection' | 'error';

	let { navigate = goto }: { navigate?: typeof goto } = $props();

	let platform = $state('');
	let connectionId = $state('');
	let viewState = $state<CallbackState>('loading');
	let selection = $state.raw<Selection | null>(null);
	let selectedId = $state('');
	let selectedIds = $state<string[]>([]);
	let loadingSelection = $state(false);
	let submitting = $state(false);
	let error = $state('');
	let canRetry = $state(false);

	let platformName = $derived(
		platform ? getPlatformName(platform) : m.accounts_callback_social_account()
	);
	let options = $derived(selection?.options ?? []);
	let allowsMultiple = $derived(platform === 'linkedin');
	let selectedCount = $derived(allowsMultiple ? selectedIds.length : selectedId ? 1 : 0);
	let shellTitle = $derived.by(() => {
		if (viewState === 'error') return m.accounts_callback_attention_heading();
		if (viewState === 'loading') {
			return loadingSelection
				? m.accounts_callback_loading_choices()
				: m.accounts_callback_finishing();
		}
		return allowsMultiple
			? m.accounts_callback_choose_many_heading({ platform: platformName })
			: m.accounts_callback_choose_heading({ platform: platformName });
	});

	onMount(() => {
		const params = new URLSearchParams(window.location.search);
		const status = params.get('status') ?? 'success';
		platform = params.get('platform') ?? '';
		connectionId = params.get('connection_id') ?? '';

		if (status === 'selection_required') {
			if (!connectionId) {
				showError(m.accounts_callback_missing_token());
			} else {
				void loadSelection(connectionId);
			}
		} else {
			showError(m.accounts_callback_failed_restart());
		}

		return undefined;
	});

	function showError(message: string, retry = false) {
		error = message;
		canRetry = retry;
		viewState = 'error';
	}

	async function loadSelection(id: string) {
		loadingSelection = true;
		error = '';
		viewState = 'loading';

		try {
			const result = await client.GET('/accounts/selections/{connection_id}', {
				params: { path: { connection_id: id } }
			});

			const { data } = result;
			if (result.error) {
				if (result.response.status >= 500 || [424, 429].includes(result.response.status)) {
					throw apiProblem(result);
				}
				showError(m.accounts_callback_selection_expired());
				return;
			}

			if (!data || !data.options?.length) {
				showError(m.accounts_callback_no_options());
				return;
			}

			platform = data.platform || platform;
			selection = data;
			const only = data.options.length === 1 ? data.options[0].id : '';
			selectedId = only;
			selectedIds = only ? [only] : [];
			if (only) {
				// The person just approved this one account on the network, so there is nothing to choose.
				loadingSelection = false;
				await completeSelection();
			} else {
				viewState = 'selection';
			}
		} catch (requestError) {
			showError(toUserMessage(requestError, m.accounts_callback_selection_load_failed()), true);
		} finally {
			loadingSelection = false;
		}
	}

	async function completeSelection() {
		if (selectedCount === 0) {
			error = m.accounts_callback_choose_required();
			return;
		}

		submitting = true;
		error = '';

		try {
			const { data, error: apiError } = await client.POST(
				'/accounts/selections/{connection_id}/complete',
				{
					params: { path: { connection_id: connectionId } },
					body: allowsMultiple ? { selection_ids: selectedIds } : { selection_id: selectedId }
				}
			);

			if (apiError) {
				returnToAccounts(selection?.workspace_id ?? '');
				return;
			}
			if (!data?.workspace_id || !data.account_ids?.length) {
				error = m.accounts_callback_selection_save_failed();
				viewState = 'selection';
				return;
			}

			viewState = 'loading';
			await navigate(resolveAppPath(accountConnectionHref(data)));
			clearAccountManagementContinuation();
		} catch (requestError) {
			returnToAccounts(selection?.workspace_id ?? '');
		} finally {
			submitting = false;
		}
	}

	function goToAccounts() {
		navigate(resolveAppPath(accountManagementReturnHref()));
		clearAccountManagementContinuation();
	}

	function returnToAccounts(workspaceID: string) {
		void navigate(resolveAppPath(accountManagementReturnHref('failed', workspaceID)));
		clearAccountManagementContinuation();
	}

	function optionTitle(option: SelectionOption) {
		return option.display_name || option.username || option.id;
	}

	function optionSubtitle(option: SelectionOption) {
		const username = formatSocialAccountName(option.username, platform).trim();
		return username === optionTitle(option) ? '' : username;
	}

	// LinkedIn is the only network that offers a person and their Pages in one list.
	function optionKind(option: SelectionOption) {
		if (option.kind === 'Personal profile') return m.accounts_callback_linkedin_profile();
		if (option.kind === 'Organization Page') return m.accounts_callback_linkedin_page();
		return platformName;
	}

	function isSelected(optionId: string) {
		return allowsMultiple ? selectedIds.includes(optionId) : selectedId === optionId;
	}

	function toggleSelection(optionId: string) {
		selectedIds = selectedIds.includes(optionId)
			? selectedIds.filter((id) => id !== optionId)
			: [...selectedIds, optionId];
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.accounts_page_title())}</title>
</svelte:head>

<StandaloneShell
	title={shellTitle}
	maxWidth="lg"
	loading={viewState === 'loading'}
	loadingLabel={shellTitle}
>
	{#if viewState === 'selection'}
		<form class="space-y-5" onsubmit={(event) => event.preventDefault()}>
			{#snippet optionRow(option: SelectionOption, multiple: boolean)}
				<Label
					class={[
						'min-w-0 cursor-pointer items-start gap-3 rounded-md px-2 py-3 text-sm/5 font-normal transition-colors duration-[160ms] ease-out focus-within:bg-muted motion-reduce:transition-none',
						isSelected(option.id) ? 'bg-primary/10' : 'hover:bg-muted/60'
					]}
				>
					{#if multiple}
						<Checkbox
							class="mt-1"
							checked={isSelected(option.id)}
							onCheckedChange={() => toggleSelection(option.id)}
						/>
					{:else}
						<RadioGroup.Item class="mt-1" value={option.id} aria-label={optionTitle(option)} />
					{/if}
					<span class="min-w-0 flex-1 space-y-1">
						<SocialAccountIdentity
							name={optionTitle(option)}
							{platform}
							platformLabel={optionKind(option)}
							avatarUrl={option.avatar_url}
							detail={optionSubtitle(option)}
							size="lg"
						/>
						{#if option.description}
							<span class="block ps-[3.25rem] text-xs wrap-anywhere text-muted-foreground"
								>{option.description}</span
							>
						{/if}
					</span>
				</Label>
			{/snippet}

			<fieldset class="min-w-0 space-y-1" disabled={submitting}>
				<legend class="sr-only">{m.accounts_callback_available({ platform: platformName })}</legend>
				{#if allowsMultiple}
					{#each options as option (option.id)}
						{@render optionRow(option, true)}
					{/each}
				{:else}
					<RadioGroup.Root
						class="grid-cols-[minmax(0,1fr)] gap-1"
						bind:value={selectedId}
						name="selection_id"
						required
						disabled={submitting}
					>
						{#each options as option (option.id)}
							{@render optionRow(option, false)}
						{/each}
					</RadioGroup.Root>
				{/if}
			</fieldset>

			{#if error}
				<InlineNotice tone="error" message={error} />
			{/if}

			<div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
				<Button variant="outline" onclick={goToAccounts} disabled={submitting}
					>{m.common_cancel()}</Button
				>
				<Button
					variant="focal"
					multiline
					onclick={completeSelection}
					disabled={submitting || selectedCount === 0}
				>
					{submitting
						? m.accounts_callback_saving()
						: selectedCount > 1
							? m.accounts_callback_connect_selected_many({ count: selectedCount })
							: m.accounts_callback_connect_selected()}
				</Button>
			</div>
		</form>
	{:else}
		<div class="grid gap-2">
			<InlineNotice tone="error" message={error} class="mb-2" />
			{#if canRetry}
				<Button variant="focal" onclick={() => void loadSelection(connectionId)}
					>{m.common_retry()}</Button
				>
			{/if}
			<Button variant={canRetry ? 'outline' : 'focal'} onclick={goToAccounts}
				>{m.accounts_callback_back()}</Button
			>
		</div>
	{/if}
</StandaloneShell>
