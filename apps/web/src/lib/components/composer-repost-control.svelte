<!-- How this post is reposted: a section of the post settings panel. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import type { components } from '#lib/api/types.js';
	import { createQuery } from '@tanstack/svelte-query';
	import { repostAutomationQueryOptions } from '@openpost/query-catalog';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { QueryProjectionTracker } from '#lib/query/projection.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import AccountPickerList from '#lib/components/account-picker/list.svelte';
	import AccountPickerRow from '#lib/components/account-picker/row.svelte';
	import AccountPickerSelectAll from '#lib/components/account-picker/select-all.svelte';
	import RepostStageEditor from '#lib/components/repost-stage-editor.svelte';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import * as Select from '@openpost/ui/components/select';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import SettingSwitch from '#lib/components/setting-switch.svelte';

	type RepostOverride = components['schemas']['Override'];
	type RepostRule = components['schemas']['Rule'];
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
	const settingsProjection = new QueryProjectionTracker();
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
	/** Minimums already in use are never hidden; after that the reader decides. */
	let gatesOpen = $state(untrack(() => hasGates(value.rule)));

	const windowOptions = [
		{ value: 3600, label: m.repost_delay_hours({ count: 1 }) },
		{ value: 21600, label: m.repost_delay_hours({ count: 6 }) },
		{ value: 86400, label: m.repost_delay_days({ count: 1 }) },
		{ value: 259200, label: m.repost_delay_days({ count: 3 }) },
		{ value: 604800, label: m.repost_delay_days({ count: 7 }) },
		{ value: 1209600, label: m.repost_delay_days({ count: 14 }) },
		{ value: 2592000, label: m.repost_delay_days({ count: 30 }) }
	];

	$effect(() => {
		if (value.mode !== 'custom' || !settingsQuery.data || loading) return;
		const validIDs = new Set(targetAccounts.map((account) => account.id));
		const selected = value.target_account_ids ?? [];
		const compatible = selected.filter((id) => validIDs.has(id));
		if (compatible.length === selected.length) return;
		value.target_account_ids = compatible;
		onChange?.();
	});

	$effect(() => {
		if (!settingsProjection.shouldProject(settingsQuery.data, workspaceID)) return;
		if (value.mode !== 'custom' || (value.target_account_ids?.length ?? 0) > 0) return;
		const firstTarget = targetAccounts[0];
		if (!firstTarget) return;
		value.target_account_ids = [firstTarget.id];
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
		const firstTarget = targetAccounts[0];
		value = {
			mode: 'custom',
			target_account_ids: value.target_account_ids?.length
				? [...value.target_account_ids]
				: firstTarget
					? [firstTarget.id]
					: [],
			rule: value.rule ? { ...value.rule } : defaultRule()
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

	function setThreshold(
		field: 'min_likes' | 'min_comments' | 'min_reposts' | 'min_views',
		raw: string
	) {
		if (value.mode !== 'custom' || !value.rule) return;
		const parsed = Number.parseInt(raw, 10);
		value.rule[field] = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
		onChange?.();
	}

	function updateRule(mutator: (rule: RepostRule) => void) {
		if (value.mode !== 'custom' || !value.rule) return;
		mutator(value.rule);
		onChange?.();
	}

	function delayLabel(value: number, options: Array<{ value: number; label: string }>) {
		return options.find((option) => option.value === value)?.label ?? m.repost_custom_delay();
	}

	function accountLabel(account: RepostAccount) {
		return formatSocialAccountName(account.username, account.platform) || account.platform;
	}

	function platformKey(platform: string) {
		return platform.toLowerCase().split(':', 1)[0];
	}

	function hasGates(rule: RepostRule | undefined) {
		return Boolean(
			rule &&
			(rule.min_likes ||
				rule.min_comments ||
				rule.min_reposts ||
				rule.min_views ||
				rule.require_plateau)
		);
	}

	function defaultRule(): RepostRule {
		return {
			delay_seconds: 86400,
			evaluation_window_seconds: 604800,
			threshold_mode: 'all',
			min_likes: 0,
			min_comments: 0,
			min_reposts: 0,
			min_views: 0,
			require_plateau: false,
			plateau_checks: 2,
			stages: [{ delay_seconds: 86400, unrepost_previous: false }]
		};
	}

	function defaultOverride(): RepostOverride {
		return { mode: 'inherit' };
	}
</script>

<section class="grid min-w-0 gap-2" aria-labelledby="{uid}-title">
	<div class="flex min-h-8 items-center justify-between gap-2">
		<h3 id="{uid}-title" class="text-sm font-medium">{m.common_reposts()}</h3>
		<Button href="/workflows/reposts" variant="link" size="sm" class="-me-3">
			{m.nav_automations()}<ThemeIcon role="arrow-right" class="size-4" />
		</Button>
	</div>

	<RadioGroup.Root
		class="grid gap-0"
		value={value.mode}
		onValueChange={(mode) => setMode(mode as RepostOverride['mode'])}
		aria-labelledby="{uid}-title"
	>
		{#each [['inherit', m.composer_repost_default()], ['off', m.composer_repost_never()], ['custom', m.composer_repost_custom()]] as [mode, label] (mode)}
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
			<fieldset class="space-y-2">
				<legend class="text-sm font-medium">{m.repost_target_accounts()}</legend>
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
					{#if targetAccounts.length > 0}
						<!-- Custom repost targets: any subset including none is an authored choice. -->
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
								name={accountLabel(account)}
								platform={account.platform}
								avatarUrl={account.avatar_url}
								selected={(value.target_account_ids ?? []).includes(account.id)}
								onToggle={() => toggleTarget(account.id)}
								class="-mx-2 rounded-md px-2 hover:bg-muted"
							/>
						{/snippet}
					</AccountPickerList>
				{/if}
			</fieldset>

			<div class="grid gap-4">
				<RepostStageEditor
					bind:rule={value.rule}
					idPrefix="composer-repost"
					{disabled}
					{onChange}
				/>
				<div class="space-y-2">
					<Label>{m.repost_evaluation_window()}</Label>
					<Select.Root
						type="single"
						value={String(value.rule.evaluation_window_seconds)}
						onValueChange={(raw) =>
							updateRule((rule) => (rule.evaluation_window_seconds = Number(raw)))}
					>
						<Select.Trigger class="w-full" aria-label={m.repost_evaluation_window()}
							>{delayLabel(value.rule.evaluation_window_seconds, windowOptions)}</Select.Trigger
						>
						<Select.Content>
							{#each windowOptions as option (option.value)}
								<Select.Item
									value={String(option.value)}
									disabled={option.value <=
										(value.rule.stages?.at(-1)?.delay_seconds ?? value.rule.delay_seconds)}
									>{option.label}</Select.Item
								>
							{/each}
						</Select.Content>
					</Select.Root>
				</div>
			</div>

			<Disclosure bind:open={gatesOpen} summary={m.repost_engagement_gates()} class="border-t pt-2">
				<div class="grid gap-3">
					<div class="grid grid-cols-2 gap-3">
						{#each [['min_likes', m.repost_min_likes()], ['min_comments', m.repost_min_comments()], ['min_reposts', m.repost_min_reposts()], ['min_views', m.repost_min_views()]] as threshold (threshold[0])}
							<div class="space-y-1.5">
								<Label for={`composer-repost-${threshold[0]}`}>{threshold[1]}</Label>
								<Input
									id={`composer-repost-${threshold[0]}`}
									type="number"
									min="0"
									value={String(value.rule[threshold[0] as keyof RepostRule])}
									oninput={(event) =>
										setThreshold(
											threshold[0] as 'min_likes' | 'min_comments' | 'min_reposts' | 'min_views',
											(event.target as HTMLInputElement).value
										)}
								/>
							</div>
						{/each}
					</div>
					<Select.Root
						type="single"
						value={value.rule.threshold_mode}
						onValueChange={(mode) =>
							updateRule((rule) => (rule.threshold_mode = mode as 'all' | 'any'))}
					>
						<Select.Trigger class="w-full" aria-label={m.repost_threshold_mode()}
							>{value.rule.threshold_mode === 'all'
								? m.repost_require_all()
								: m.repost_require_any()}</Select.Trigger
						>
						<Select.Content>
							<Select.Item value="all">{m.repost_require_all()}</Select.Item>
							<Select.Item value="any">{m.repost_require_any()}</Select.Item>
						</Select.Content>
					</Select.Root>
					<SettingSwitch
						id="composer-repost-plateau"
						label={m.repost_wait_for_plateau()}
						checked={value.rule.require_plateau}
						onCheckedChange={(checked) => updateRule((rule) => (rule.require_plateau = checked))}
					/>
					{#if value.rule.require_plateau}
						<Select.Root
							type="single"
							value={String(value.rule.plateau_checks)}
							onValueChange={(raw) => updateRule((rule) => (rule.plateau_checks = Number(raw)))}
						>
							<Select.Trigger class="w-full" aria-label={m.repost_unchanged_checks()}
								>{m.repost_check_count({ count: value.rule.plateau_checks })}</Select.Trigger
							>
							<Select.Content>
								{#each [2, 3, 4, 6, 8, 12] as count (count)}
									<Select.Item value={String(count)}>{m.repost_check_count({ count })}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
					{/if}
				</div>
			</Disclosure>
		</div>
	{/if}
</section>
