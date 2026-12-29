<script lang="ts">
	import { untrack } from 'svelte';
	import type { SocialAccount as ConnectedAccount } from '#lib/api/client.ts';
	import { loadWorkspaceSocialSets } from '#lib/api/performance-cache.ts';
	import { openPostQueryKeys } from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import type { components } from '#lib/api/types.js';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import InlineNotice from './inline-notice.svelte';
	import SocialAccountAvatar from './social-account-avatar.svelte';
	import AccountPickerRow from './account-picker/row.svelte';
	import {
		connectionPlatformName,
		destinationAccountLabel,
		destinationPlatformName
	} from './account-presentation';
	import AccountPickerList from './account-picker/list.svelte';
	import { matchesAccountSearch } from './account-picker/search';
	import AccountPickerSelectAll from './account-picker/select-all.svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Popover from '@openpost/ui/components/popover';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { accountCountLabel } from '#lib/calendar/account-count.ts';
	import SectionLoading from '#lib/components/section-loading.svelte';

	type SocialAccount = Pick<
		ConnectedAccount,
		| 'id'
		| 'platform'
		| 'publishing_backend'
		| 'account_id'
		| 'account_username'
		| 'account_avatar_url'
		| 'slug'
		| 'alias'
	>;
	type SocialSet = components['schemas']['SocialSetResponse'];
	type Capability = components['schemas']['Capability'];

	interface Props {
		mode?: 'destinations' | 'filter';
		workspaceId: string;
		accounts: SocialAccount[];
		capabilities?: Capability[];
		selectedAccountIds?: string[];
		customAccountIds?: string[];
		accountIssues?: Record<string, string[]>;
		/** Muted format notes per account, such as "Needs a video". */
		accountConstraints?: Record<string, string>;
		selectedSetId?: string;
		disabled?: boolean;
		autoApplyDefault?: boolean;
		onApply: (set: SocialSet | null, options?: { automatic?: boolean }) => void;
		onToggle?: (account: SocialAccount) => void;
		onSelectAll?: () => void;
		onClearAll?: () => void;
	}

	let {
		mode = 'destinations',
		workspaceId,
		accounts: providedAccounts,
		capabilities = [],
		selectedAccountIds = [],
		customAccountIds = [],
		accountIssues = {},
		accountConstraints = {},
		selectedSetId = $bindable(''),
		disabled = false,
		autoApplyDefault = false,
		onApply,
		onToggle,
		onSelectAll,
		onClearAll
	}: Props = $props();

	const accounts = $derived(providedAccounts.filter((account) => account.platform !== 'whatsapp'));
	let sets = $state<SocialSet[]>([]);
	let loading = $state(false);
	let loadError = $state('');
	let manageOpen = $state(false);
	const panelPart = new OnDemand(
		() => import('./social-set-panel.svelte'),
		() => manageOpen,
		() => (manageOpen = false)
	);
	let loadedWorkspaceId = '';
	let pickerOpen = $state(false);
	let pickerSearch = $state('');
	let explicitDestinationChoice = false;
	const searchable = $derived(accounts.length + sets.length >= 8 || pickerSearch !== '');
	const visibleSets = $derived(sets.filter((set) => matchesAccountSearch(set.name, pickerSearch)));
	$effect(() => {
		if (!pickerOpen) pickerSearch = '';
	});
	let pendingCustomAccount = $state<SocialAccount | null>(null);
	let customAccountConfirmOpen = $state(false);
	const customAccountConfirmPart = new OnDemand(
		() => import('./destructive-confirm-dialog.svelte'),
		() => customAccountConfirmOpen,
		() => {
			customAccountConfirmOpen = false;
			pendingCustomAccount = null;
		}
	);
	let loadSequence = 0;

	const selectedAccounts = $derived(
		selectedAccountIds
			.map((id) => accounts.find((account) => account.id === id))
			.filter((account): account is SocialAccount => Boolean(account))
	);
	const selectedSet = $derived(sets.find((set) => set.id === selectedSetId) ?? null);
	// The connection is named only when two accounts would otherwise read the same.
	function pickerPlatformName(account: SocialAccount) {
		const twin = accounts.some(
			(other) =>
				other.id !== account.id &&
				other.platform === account.platform &&
				accountLabel(other) === accountLabel(account)
		);
		return twin ? connectionPlatformName(account) : destinationPlatformName(account);
	}
	const destinationLabel = $derived.by(() => {
		if (selectedSet) return selectedSet.name;
		if (selectedAccountIds.length === 0)
			return mode === 'filter' ? m.common_all_accounts() : m.social_set_select();
		if (selectedAccountIds.length === 1 && selectedAccounts[0])
			return accountLabel(selectedAccounts[0]);
		return accountCountLabel(selectedAccountIds.length);
	});
	// On phones the avatars already say how many accounts, so the count makes room for them.
	const showsAccountCount = $derived(!selectedSet && selectedAccounts.length > 1);
	const destinationAccessibleValue = $derived.by(() => {
		if (selectedSet) return selectedSet.name;
		if (selectedAccounts.length === 0) return m.social_set_select();
		return selectedAccounts
			.map((account) => `${accountLabel(account)}, ${pickerPlatformName(account)}`)
			.join('; ');
	});

	// Filter mode shows "All accounts" until opened, so defer fetching sets until needed.
	const needsSets = $derived(
		Boolean(workspaceId) &&
			(mode !== 'filter' || pickerOpen || autoApplyDefault || Boolean(selectedSetId))
	);

	$effect(() => {
		const requestedWorkspace = workspaceId;
		const shouldLoad = needsSets;
		untrack(() => {
			if (requestedWorkspace !== loadedWorkspaceId) {
				sets = [];
				loadError = '';
				explicitDestinationChoice = false;
				if (!shouldLoad) loadedWorkspaceId = '';
			}
			if (shouldLoad && requestedWorkspace && requestedWorkspace !== loadedWorkspaceId) {
				void loadSets();
			}
		});
	});

	export function showNewSets() {
		const cached = queryClient.getQueryData<SocialSet[]>(openPostQueryKeys.socialSets(workspaceId));
		if (cached && loadedWorkspaceId === workspaceId) sets = cached;
	}

	async function loadSets(force = false) {
		const requestedWorkspace = workspaceId;
		if (!requestedWorkspace) return;
		const requestSequence = ++loadSequence;
		if (loadedWorkspaceId !== requestedWorkspace) {
			sets = [];
			explicitDestinationChoice = false;
		}
		loadedWorkspaceId = requestedWorkspace;
		loading = true;
		loadError = '';
		try {
			const loadedSets = await loadWorkspaceSocialSets(requestedWorkspace, force);
			if (requestSequence !== loadSequence || workspaceId !== requestedWorkspace) return;
			sets = loadedSets;
		} catch (cause) {
			if (requestSequence !== loadSequence || workspaceId !== requestedWorkspace) return;
			loadError = toUserMessage(cause, m.social_set_load_failed());
			return;
		} finally {
			if (requestSequence === loadSequence && workspaceId === requestedWorkspace) loading = false;
		}
		if (requestSequence !== loadSequence || workspaceId !== requestedWorkspace) return;
		if (selectedSetId) {
			// The publication already owns a destination snapshot. Loading the
			// reusable set must never replace that snapshot with current membership.
			return;
		}
		// A delayed default must not replace an account or bulk choice made while loading.
		if (autoApplyDefault && !explicitDestinationChoice) {
			const defaultSet = sets.find((set) => set.is_default) ?? null;
			if (defaultSet) {
				selectedSetId = defaultSet.id;
				onApply(defaultSet, { automatic: true });
			}
		}
	}

	function selectSet(id: string) {
		explicitDestinationChoice = true;
		selectedSetId = id;
		onApply(sets.find((set) => set.id === id) ?? null);
		pickerOpen = false;
	}

	function accountLabel(account: SocialAccount) {
		return (
			formatSocialAccountName(account.account_username, account.platform, account.alias) ||
			account.slug ||
			account.account_id ||
			getPlatformName(account.platform)
		);
	}

	// On touch, focusing the search would raise the keyboard over the accounts.
	function keepKeyboardClosed(event: Event) {
		if (window.matchMedia('(pointer: coarse)').matches) event.preventDefault();
	}

	function openManager() {
		// The composer can save a set's default format, so edit the latest cached sets.
		showNewSets();
		pickerOpen = false;
		manageOpen = true;
	}

	function requestAccountToggle(account: SocialAccount) {
		explicitDestinationChoice = true;
		if (selectedAccountIds.includes(account.id) && customAccountIds.includes(account.id)) {
			pendingCustomAccount = account;
			pickerOpen = false;
			customAccountConfirmOpen = true;
			return;
		}
		onToggle?.(account);
	}

	function confirmCustomAccountRemoval(): DestructiveActionOutcome {
		if (!pendingCustomAccount) return { ok: false };
		onToggle?.(pendingCustomAccount);
		pendingCustomAccount = null;
		return { ok: true };
	}
</script>

{#snippet everyAccount()}
	{#if mode === 'filter'}
		<label class="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
			<Checkbox
				checked={selectedAccountIds.length === 0}
				aria-label={m.common_all_accounts()}
				onCheckedChange={() => {
					selectedSetId = '';
					onClearAll?.();
				}}
				{disabled}
			/>
			{m.common_all_accounts()}
		</label>
	{:else if onSelectAll && onClearAll}
		<!-- Composer destination list: all, subset, and none are distinct authored states. -->
		<AccountPickerSelectAll
			selectedCount={selectedAccounts.length}
			totalCount={accounts.length}
			onSelectAll={() => {
				explicitDestinationChoice = true;
				onSelectAll?.();
			}}
			onClearAll={() => {
				explicitDestinationChoice = true;
				onClearAll?.();
			}}
			{disabled}
		/>
	{/if}
{/snippet}

<div class="min-w-0" data-testid="social-set-control">
	<Popover.Root bind:open={pickerOpen}>
		<Popover.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					type="button"
					variant="outline"
					size="sm"
					class="max-w-[min(22rem,70vw,100%)] gap-2 px-2.5 max-md:justify-start max-md:overflow-hidden [@media(pointer:coarse)]:h-11"
					aria-label={`${mode === 'filter' ? m.analytics_account_filter() : m.common_accounts()}: ${mode === 'filter' ? destinationLabel : destinationAccessibleValue}`}
					disabled={disabled || (loading && accounts.length === 0 && sets.length === 0)}
					data-testid="composer-account-control"
				>
					{#if selectedAccounts.length > 0}
						<span
							class={[
								'isolate flex shrink-0 items-center -space-x-1',
								!showsAccountCount && 'max-sm:[&>*:not(:first-child)]:hidden'
							]}
							aria-hidden="true"
						>
							{#each selectedAccounts.slice(0, 3) as account (account.id)}
								<SocialAccountAvatar
									name={accountLabel(account)}
									platform={account.platform}
									avatarUrl={account.account_avatar_url}
									size="sm"
									class="ring-1 ring-background"
									data-testid="composer-account-icon"
								/>
							{/each}
							{#if selectedAccounts.length > 3}
								<span class="z-10 ms-2 text-xs font-medium text-muted-foreground"
									>+{selectedAccounts.length - 3}</span
								>
							{/if}
						</span>
					{/if}
					<span class={['min-w-0 truncate', showsAccountCount && 'max-sm:sr-only']}
						>{destinationLabel}</span
					>
					{#if selectedSet?.is_default}
						<span
							class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground max-sm:hidden"
							>{m.social_set_default()}</span
						>
					{/if}
					<ThemeIcon role="chevron-down" class="size-3.5 shrink-0 text-muted-foreground" />
				</Button>
			{/snippet}
		</Popover.Trigger>
		<Popover.Content
			class="social-set-picker flex max-h-[min(40rem,var(--bits-popover-content-available-height,85dvh))] w-[36rem] max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-1.5"
			align="start"
			onOpenAutoFocus={keepKeyboardClosed}
		>
			<div class="shrink-0 space-y-2 px-2 py-1">
				<div class="flex items-center gap-3">
					<p class="text-sm font-medium">
						{mode === 'filter' ? m.analytics_account_filter() : m.common_accounts()}
					</p>
					<p class="text-xs text-muted-foreground" role="status">
						{m.media_picker_selected_count({
							selected:
								mode === 'filter'
									? selectedAccountIds.length || accounts.length
									: selectedAccounts.length,
							maximum: accounts.length
						})}
					</p>
					{#if !searchable}
						<div class="ms-auto">{@render everyAccount()}</div>
					{/if}
				</div>
				{#if loading}<SectionLoading rows={2} />{/if}
				{#if searchable}
					<div class="flex flex-wrap items-center gap-x-3">
						<Input
							type="search"
							class="min-w-36 flex-1"
							bind:value={pickerSearch}
							aria-label={m.account_picker_search_sets()}
							placeholder={m.account_picker_search_sets()}
						/>
						<div class="shrink-0">{@render everyAccount()}</div>
					</div>
				{/if}
			</div>

			<div
				class="social-set-picker-body min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
			>
				{#if loadError}
					<InlineNotice tone="error" size="compact" message={loadError} class="mx-2 my-1">
						{#snippet actions()}<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={loading}
								onclick={() => void loadSets(true)}>{m.common_retry()}</Button
							>{/snippet}
					</InlineNotice>
				{/if}

				{#if visibleSets.length > 0}
					<div class="border-t py-1" role="group" aria-label={m.social_set_select()}>
						{#each visibleSets as set (set.id)}
							<button
								type="button"
								class="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-start text-sm hover:bg-accent"
								onclick={() => selectSet(set.id)}
								aria-pressed={selectedSetId === set.id}
								{disabled}
							>
								<span class="min-w-0 flex-1 truncate">{set.name}</span>
								{#if set.is_default}
									<span
										class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
										>{m.social_set_default()}</span
									>
								{/if}
								<span
									class="isolate flex shrink-0 items-center -space-x-1 max-sm:[&>*:not(:first-child)]:hidden"
									aria-hidden="true"
								>
									{#each (set.accounts ?? []).slice(0, 4) as membership (membership.social_account_id)}
										{@const account = accounts.find(
											(candidate) => candidate.id === membership.social_account_id
										)}
										{#if account}
											<SocialAccountAvatar
												name={accountLabel(account)}
												platform={account.platform}
												avatarUrl={account.account_avatar_url}
												size="sm"
												class="ring-1 ring-popover"
											/>
										{/if}
									{/each}
									{#if (set.accounts ?? []).length > 4}
										<span class="z-10 ms-2 text-xs font-medium text-muted-foreground"
											>+{(set.accounts ?? []).length - 4}</span
										>
									{/if}
								</span>
								{#if selectedSetId === set.id}<ThemeIcon role="check" class="size-4" />{/if}
							</button>
						{/each}
					</div>
				{/if}

				<div class="border-t py-1" role="group" aria-label={m.common_accounts()}>
					<AccountPickerList
						{accounts}
						query={pickerSearch}
						showSearch={false}
						bounded={false}
						searchText={(account) =>
							`${accountLabel(account)} ${account.account_username} ${pickerPlatformName(account)}`}
					>
						{#snippet children(account)}
							{@const issues = accountIssues[account.id] ?? []}
							<AccountPickerRow
								name={accountLabel(account)}
								platform={account.platform}
								platformLabel={pickerPlatformName(account)}
								avatarUrl={account.account_avatar_url}
								detail={issues.length === 0
									? ''
									: issues.length === 1
										? m.compose_social_set_issue_one()
										: m.compose_social_set_issue_other({ count: issues.length })}
								selected={selectedAccountIds.includes(account.id)}
								disabled={disabled || !onToggle}
								{issues}
								constraint={accountConstraints[account.id]}
								custom={customAccountIds.includes(account.id)}
								customLabel={m.compose_custom_state()}
								onToggle={() => requestAccountToggle(account)}
								checkboxPosition="end"
								class="gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent"
								data-testid="composer-account-row"
							/>
						{/snippet}
					</AccountPickerList>
				</div>
			</div>

			{#if mode !== 'filter'}
				<button
					type="button"
					{disabled}
					class="flex min-h-11 w-full shrink-0 items-center rounded-md border-t px-2 text-start text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
					onclick={openManager}
				>
					{m.social_set_manage()}
				</button>
			{/if}
		</Popover.Content>
	</Popover.Root>
</div>

{#if customAccountConfirmPart.component}
	<customAccountConfirmPart.component
		bind:open={customAccountConfirmOpen}
		title={m.compose_remove_custom_account_title({
			account: pendingCustomAccount ? destinationAccountLabel(pendingCustomAccount) : ''
		})}
		description={m.compose_remove_custom_account_body()}
		confirmLabel={m.compose_remove_custom_account_confirm()}
		onConfirm={confirmCustomAccountRemoval}
	/>
{/if}

{#if mode !== 'filter' && panelPart.component}
	<panelPart.component
		bind:open={manageOpen}
		{workspaceId}
		{accounts}
		{capabilities}
		{sets}
		setId={selectedSetId}
		switcher
		{loadError}
		reload={() => loadSets()}
		onCreated={(id) => (selectedSetId = id)}
		onSaved={(set) => onApply(set)}
		onDeleted={(id) => {
			if (selectedSetId !== id) return;
			selectedSetId = '';
			onApply(null);
		}}
	/>
{/if}

<style>
	@media (max-height: 28rem) {
		:global(.social-set-picker) {
			overflow-y: auto;
		}
		.social-set-picker-body {
			min-height: 3rem;
		}
	}
</style>
