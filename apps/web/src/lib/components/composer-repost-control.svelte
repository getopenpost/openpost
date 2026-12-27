<!-- How this post is reposted: a section of the post settings panel. -->
<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { createQuery } from '@tanstack/svelte-query';
	import { repostAutomationQueryOptions } from '@openpost/query-catalog';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { Button } from '@openpost/ui/components/button';
	import AccountPickerList from '#lib/components/account-picker/list.svelte';
	import AccountPickerRow from '#lib/components/account-picker/row.svelte';
	import AccountPickerSelectAll from '#lib/components/account-picker/select-all.svelte';
	import { defaultRepostRule } from './repost-schedule.ts';
	import RepostStageEditor from '#lib/components/repost-stage-editor.svelte';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';

	type RepostOverride = components['schemas']['Override'];
	type RepostAccount = components['schemas']['AccountOption'];

	interface Props {
		workspaceID: string;
		sourcePlatforms?: string[];
		value?: RepostOverride;
		disabled?: boolean;
		onChange?: () => void;
	}

	let {
		workspaceID,
		sourcePlatforms = [],
		value = $bindable(defaultOverride()),
		disabled = false,
		onChange
	}: Props = $props();
	const uid = $props.id();
	const settingsQuery = createQuery(() => ({
		...repostAutomationQueryOptions(schedulingQueryAPI, workspaceID),
		enabled: Boolean(workspaceID)
	}));
	const accounts = $derived<RepostAccount[]>(settingsQuery.data?.accounts ?? []);
	const hasAccountData = $derived(settingsQuery.data !== undefined);
	const loading = $derived(settingsQuery.isPending);
	const loadError = $derived(settingsQuery.isError ? m.repost_load_failed() : '');

	const targetAccounts = $derived(
		accounts.filter(
			(account) =>
				account.supports_repost &&
				!account.grant_required &&
				(sourcePlatforms.length === 0 || sourcePlatforms.includes(platformKey(account.platform)))
		)
	);

	$effect(() => {
		if (disabled || value.mode !== 'custom' || !settingsQuery.data || loading) return;
		const validIDs = new Set(targetAccounts.map((account) => account.id));
		const selected = value.target_account_ids ?? [];
		const compatible = selected.filter((id) => validIDs.has(id));
		if (compatible.length === selected.length) return;
		value.target_account_ids = compatible;
		onChange?.();
	});

	function setMode(mode: RepostOverride['mode']) {
		if (mode === 'inherit') {
			value = { mode: 'inherit' };
			onChange?.();
			return;
		}
		if (mode === 'off') {
			value = { mode: 'off' };
			onChange?.();
			return;
		}
		const onlyTarget = targetAccounts.length === 1 ? targetAccounts[0] : undefined;
		value = {
			mode: 'custom',
			target_account_ids: value.target_account_ids?.length
				? [...value.target_account_ids]
				: onlyTarget
					? [onlyTarget.id]
					: [],
			rule: value.rule ? { ...value.rule } : defaultRepostRule()
		};
		onChange?.();
	}

	function toggleTarget(accountID: string) {
		if (value.mode !== 'custom') return;
		const selected = value.target_account_ids ?? [];
		value.target_account_ids = selected.includes(accountID)
			? selected.filter((id) => id !== accountID)
			: [...selected, accountID];
		onChange?.();
	}

	function selectAllTargets() {
		if (value.mode !== 'custom') return;
		value.target_account_ids = targetAccounts.map((account) => account.id);
		onChange?.();
	}

	function clearTargets() {
		if (value.mode !== 'custom') return;
		value.target_account_ids = [];
		onChange?.();
	}

	function accountLabel(account: RepostAccount) {
		return formatSocialAccountName(account.username, account.platform) || account.platform;
	}

	function platformKey(platform: string) {
		return platform.toLowerCase().split(':', 1)[0];
	}

	function defaultOverride(): RepostOverride {
		return { mode: 'inherit' };
	}
</script>

<section class="grid min-w-0 gap-2" aria-labelledby="{uid}-title">
	<div class="flex min-h-8 flex-wrap items-center justify-between gap-2">
		<h3 id="{uid}-title" class="text-sm font-medium">{m.common_reposts()}</h3>
		<Button href="/workflows/reposts" variant="link" size="sm" class="-me-3">
			{m.repost_heading()}<ThemeIcon role="arrow-right" class="size-4" />
		</Button>
	</div>

	<RadioGroup.Root
		class="grid gap-0"
		{disabled}
		value={value.mode}
		onValueChange={(mode) => setMode(mode as RepostOverride['mode'])}
		aria-labelledby="{uid}-title"
	>
		{#each [['inherit', m.composer_repost_default()], ['off', m.composer_repost_never()], ['custom', m.composer_repost_this_post()]] as [mode, label] (mode)}
			<label
				class="-mx-2 flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-2 text-sm hover:bg-muted [@media(pointer:coarse)]:min-h-11"
			>
				<RadioGroup.Item value={mode} />
				{label}
			</label>
		{/each}
	</RadioGroup.Root>

	{#if value.mode === 'custom' && value.rule}
		<div class="mt-2 grid min-w-0 gap-5 border-t pt-4">
			<div role="group" aria-labelledby="{uid}-targets" class="min-w-0 space-y-2">
				<p id="{uid}-targets" class="text-sm font-medium">{m.composer_repost_accounts()}</p>
				<p class="text-sm text-pretty text-muted-foreground">{m.composer_repost_replace_rules()}</p>
				{#if loading && !hasAccountData}
					<SectionLoading rows={2} />
				{:else if loadError && !hasAccountData}
					<InlineNotice tone="error" size="compact" message={loadError}>
						{#snippet actions()}<Button
								type="button"
								variant="outline"
								size="sm"
								onclick={() => void settingsQuery.refetch()}>{m.common_retry()}</Button
							>{/snippet}
					</InlineNotice>
				{:else}
					{#if loading}
						<span class="sr-only" role="status">{m.common_loading()}</span>
					{/if}
					{#if loadError}
						<InlineNotice tone="error" size="compact" message={loadError}>
							{#snippet actions()}<Button
									type="button"
									variant="outline"
									size="sm"
									onclick={() => void settingsQuery.refetch()}>{m.common_retry()}</Button
								>{/snippet}
						</InlineNotice>
					{/if}
					{#if targetAccounts.length > 1}
						<AccountPickerSelectAll
							selectedCount={(value.target_account_ids ?? []).length}
							totalCount={targetAccounts.length}
							onSelectAll={selectAllTargets}
							onClearAll={clearTargets}
							{disabled}
						/>
					{/if}
					<AccountPickerList
						accounts={targetAccounts}
						searchText={(account) =>
							`${accountLabel(account)} ${account.username} ${getPlatformName(account.platform)}`}
						emptyLabel={m.repost_no_supported_accounts()}
					>
						{#snippet children(account)}
							<AccountPickerRow
								{disabled}
								name={accountLabel(account)}
								platform={account.platform}
								avatarUrl={account.avatar_url}
								selected={(value.target_account_ids ?? []).includes(account.id)}
								onToggle={() => toggleTarget(account.id)}
								class="-mx-2 rounded-md px-2 hover:bg-muted"
							/>
						{/snippet}
					</AccountPickerList>
					{#if targetAccounts.length && !value.target_account_ids?.length}
						<p class="text-sm text-muted-foreground" role="status">
							{m.composer_repost_choose_target()}
						</p>
					{/if}
				{/if}
			</div>

			<RepostStageEditor bind:rule={value.rule} idPrefix={uid} {disabled} {onChange} />
		</div>
	{/if}
</section>
