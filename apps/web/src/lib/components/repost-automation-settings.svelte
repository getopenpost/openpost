<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import type { components } from '#lib/api/types.js';
	import { client } from '#lib/api/client.ts';
	import { repostAutomationQueryOptions, schedulingQueryKeys } from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import * as RadioGroup from '#lib/components/ui/radio-group/index.ts';
	import Disclosure from '#lib/components/disclosure.svelte';
	import * as Select from '#lib/components/ui/select/index.ts';
	import * as Tooltip from '#lib/components/ui/tooltip/index.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import SettingsSaveBar from '#lib/components/settings-save-bar.svelte';
	import AccountPickerList from '#lib/components/account-picker/list.svelte';
	import AccountPickerRow from '#lib/components/account-picker/row.svelte';
	import RepostStageEditor from '#lib/components/repost-stage-editor.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		formatSocialAccountLabel,
		formatSocialAccountName,
		getPlatformName
	} from '#lib/utils.ts';
	import { showToast } from '#lib/toast.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';

	type RepostSettings = components['schemas']['SettingsResponse'];
	type RepostAccount = components['schemas']['AccountOption'];
	type RepostGrant = components['schemas']['GrantResponse'];
	type RepostPolicy = components['schemas']['PolicyInput'];
	type RepostRule = components['schemas']['Rule'];

	interface Props {
		workspaceID: string;
		selectedPolicyID?: string;
		template?: string;
		hideHeading?: boolean;
	}

	let { workspaceID, selectedPolicyID = '', template = '', hideHeading = false }: Props = $props();
	const unsavedChanges = getOptionalUnsavedChanges();
	let expandedPolicyID = $state('');
	let appliedTemplate = false;
	let settings = $state.raw<RepostSettings | null>(null);
	let policies = $state<RepostPolicy[]>([]);
	let loading = $state(true);
	let saving = $state(false);
	let loadError = $state('');
	let saveError = $state('');
	let savedSnapshot = $state('[]');
	let loadedWorkspaceID = $state('');
	const reportInitialLoad = registerSettingsInitialLoad(SETTINGS_INITIAL_LOAD_PARTICIPANT.reposts);
	$effect(() => reportInitialLoad(loading && !settings));
	let grantToRevoke = $state.raw<RepostGrant | null>(null);
	let revokeDialogOpen = $state(false);
	let mutationWorkspaceID = '';
	let mutationSequence = 0;

	interface RepostMutationView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceID: string;
	}

	const dirty = $derived(policySnapshot(policies) !== savedSnapshot);
	const accounts = $derived(settings?.accounts ?? []);
	const sourceAccounts = $derived(
		accounts.filter((account) => account.workspace_id === workspaceID && account.supports_repost)
	);
	const targetAccounts = $derived(accounts.filter((account) => account.supports_repost));
	const activeGrants = $derived(settings?.grants ?? []);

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
		unsavedChanges?.set('repost-automation', dirty, m.repost_unsaved_changes());
		return () => unsavedChanges?.clear('repost-automation');
	});

	$effect(() => {
		if (mutationWorkspaceID !== workspaceID) {
			mutationWorkspaceID = workspaceID;
			mutationSequence += 1;
			saving = false;
			saveError = '';
			grantToRevoke = null;
			revokeDialogOpen = false;
		}
		if (!workspaceID || loadedWorkspaceID === workspaceID) return;
		loadedWorkspaceID = workspaceID;
		void loadSettings(workspaceID);
	});

	function captureRepostMutationView(): RepostMutationView {
		return {
			session: captureQueryMutationSession(),
			sequence: ++mutationSequence,
			workspaceID
		};
	}

	function repostMutationViewIsCurrent(view: RepostMutationView): boolean {
		return (
			view.sequence === mutationSequence &&
			view.workspaceID === workspaceID &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	async function loadSettings(id = workspaceID, force = false) {
		if (!id || id !== workspaceID) return;
		loading = true;
		loadError = '';
		if (settings?.workspace_id !== id) settings = null;
		try {
			const options = repostAutomationQueryOptions(schedulingQueryAPI, id);
			const preserveLocalEdits = settings?.workspace_id === id && dirty;
			const cached = queryClient.getQueryData<RepostSettings>(options.queryKey);
			const appliedCached = Boolean(cached && id === workspaceID && !preserveLocalEdits);
			if (cached && id === workspaceID && !preserveLocalEdits) applySettings(cached);
			if (force) {
				await queryClient.invalidateQueries({
					queryKey: options.queryKey,
					exact: true,
					refetchType: 'none'
				});
			}
			const data = await queryClient.query(options);
			if (id !== workspaceID) return;
			if (preserveLocalEdits || (appliedCached && dirty)) return;
			applySettings(data);
		} catch (cause) {
			if (id !== workspaceID) return;
			loadError = cause instanceof Error ? cause.message : m.repost_load_failed();
		} finally {
			if (id === workspaceID) loading = false;
		}
	}

	function applySettings(data: RepostSettings) {
		settings = data;
		policies = (data.policies ?? []).map(normalizePolicy);
		savedSnapshot = policySnapshot(policies);
		if (!policies.some((policy) => policy.id === expandedPolicyID)) {
			expandedPolicyID =
				policies.find((policy) => policy.id === selectedPolicyID)?.id || policies[0]?.id || '';
		}
		if (template && !appliedTemplate && data.can_manage) {
			appliedTemplate = true;
			addPolicy(template);
			const url = new URL(page.url.href);
			url.searchParams.delete('template');
			goto(url, { shallow: true, replace: true, state: page.state });
		}
	}

	async function saveSettings() {
		if (!settings?.can_manage || saving) return;
		const validation = validatePolicies();
		if (validation) {
			saveError = validation;
			return;
		}
		const view = captureRepostMutationView();
		const nextPolicies = $state.snapshot(policies);
		saving = true;
		saveError = '';
		try {
			const { data, error, response } = await client.PUT('/repost-automation', {
				body: {
					workspace_id: view.workspaceID,
					policies: nextPolicies,
					expected_revision: settings.revision
				}
			});
			settleQueryMutationSession(view.session, response);
			if (error || !data) throw new Error(error?.detail || m.repost_save_failed());
			if (data.workspace_id !== view.workspaceID) throw new Error(m.repost_save_failed());
			await reconcileQueryMutation(queryClient, view.session, {
				cancel: [
					{
						queryKey: schedulingQueryKeys.repostAutomation(view.workspaceID),
						exact: true
					}
				],
				reconcile: () => {
					queryClient.setQueryData(schedulingQueryKeys.repostAutomation(view.workspaceID), data);
				}
			});
			if (!repostMutationViewIsCurrent(view)) return;
			applySettings(data);
			showToast(m.repost_saved());
		} catch (cause) {
			if (!repostMutationViewIsCurrent(view)) return;
			saveError = cause instanceof Error ? cause.message : m.repost_save_failed();
		} finally {
			if (view.sequence === mutationSequence) saving = false;
		}
	}

	function addPolicy(preset = 'repost') {
		const firstTarget = targetAccounts.find((account) => !account.grant_required);
		const id = crypto.randomUUID();
		const rule = defaultRule();
		if (preset === 'cycle') rule.stages?.push({ delay_seconds: 259200, unrepost_previous: true });
		if (preset === 'popular') rule.min_likes = 10;
		expandedPolicyID = id;
		policies.push({
			id,
			name:
				preset === 'cycle'
					? m.workflows_repost_cycle()
					: preset === 'popular'
						? m.workflows_repost_popular()
						: m.repost_new_rule(),
			enabled: false,
			source_account_ids: [],
			target_account_ids: firstTarget ? [firstTarget.id] : [],
			rule
		});
	}

	function removePolicy(index: number) {
		policies.splice(index, 1);
	}

	function setSourceScope(policy: RepostPolicy, checked: boolean) {
		if (checked) {
			policy.source_account_ids = [];
			return;
		}
		const first = sourceAccounts[0];
		policy.source_account_ids = first ? [first.id] : [];
	}

	function toggleSource(policy: RepostPolicy, accountID: string) {
		const selected = policy.source_account_ids ?? [];
		policy.source_account_ids = selected.includes(accountID)
			? selected.filter((id) => id !== accountID)
			: [...selected, accountID];
		if (policy.source_account_ids.length > 0) {
			policy.target_account_ids = (policy.target_account_ids ?? []).filter((targetID) => {
				const target = accounts.find((account) => account.id === targetID);
				return Boolean(target && targetCompatible(policy, target));
			});
		}
	}

	function toggleTarget(policy: RepostPolicy, accountID: string) {
		const selected = policy.target_account_ids ?? [];
		policy.target_account_ids = selected.includes(accountID)
			? selected.filter((id) => id !== accountID)
			: [...selected, accountID];
	}

	function setThreshold(rule: RepostRule, field: keyof RepostRule, value: string) {
		const parsed = Number.parseInt(value, 10);
		if (
			field === 'min_likes' ||
			field === 'min_comments' ||
			field === 'min_reposts' ||
			field === 'min_views'
		) {
			rule[field] = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
		}
	}

	function validatePolicies(): string {
		for (const policy of policies) {
			if (!policy.name.trim()) return m.repost_rule_name_required();
			if ((policy.target_account_ids ?? []).length === 0) {
				return m.repost_target_required({ name: policy.name });
			}
			const lastDelay = policy.rule.stages?.at(-1)?.delay_seconds ?? policy.rule.delay_seconds;
			const legacyMaximumBoundary =
				!policy.rule.stages?.length &&
				lastDelay === 2592000 &&
				policy.rule.evaluation_window_seconds === 2592000;
			if (policy.rule.evaluation_window_seconds <= lastDelay && !legacyMaximumBoundary) {
				return m.repost_window_after_delay({ name: policy.name });
			}
		}
		return '';
	}

	function requestGrantRevocation(grant: RepostGrant) {
		grantToRevoke = grant;
		revokeDialogOpen = true;
	}

	async function revokeGrant(): Promise<DestructiveActionOutcome> {
		const grant = grantToRevoke;
		if (!grant) return { ok: false };
		const view = captureRepostMutationView();
		try {
			const { error, response } = await client.DELETE('/repost-account-grants/{grant_id}', {
				params: {
					path: { grant_id: grant.id },
					query: { workspace_id: view.workspaceID }
				}
			});
			settleQueryMutationSession(view.session, response);
			if (error) {
				if (!repostMutationViewIsCurrent(view)) return { ok: false };
				return { ok: false, message: error.detail || m.repost_revoke_failed() };
			}
			const queryKey = schedulingQueryKeys.repostAutomation(view.workspaceID);
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey, exact: true }],
				invalidate: [{ queryKey, exact: true, refetchType: 'none' }]
			});
			if (!reconciled || !repostMutationViewIsCurrent(view)) return { ok: false };
			await loadSettings(view.workspaceID);
			if (!repostMutationViewIsCurrent(view)) return { ok: false };
			grantToRevoke = null;
			return { ok: true, successMessage: m.repost_access_revoked() };
		} catch (cause) {
			if (!repostMutationViewIsCurrent(view)) return { ok: false };
			return {
				ok: false,
				message: cause instanceof Error ? cause.message : m.repost_revoke_failed()
			};
		}
	}

	function normalizePolicy(policy: components['schemas']['PolicyResponse']): RepostPolicy {
		return {
			id: policy.id,
			name: policy.name,
			enabled: policy.enabled,
			source_account_ids: [...(policy.source_account_ids ?? [])],
			target_account_ids: [...(policy.target_account_ids ?? [])],
			rule: {
				...policy.rule,
				stages: policy.rule.stages?.map((stage) => ({ ...stage }))
			}
		};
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

	function policySnapshot(value: RepostPolicy[]): string {
		return JSON.stringify($state.snapshot(value));
	}

	function accountLabel(account: RepostAccount): string {
		return formatSocialAccountName(account.username, account.platform) || account.platform;
	}

	function platformLabel(platform: string): string {
		return getPlatformName(platform);
	}

	function targetAccountDetail(policy: RepostPolicy, account: RepostAccount): string {
		const details = [account.workspace_name];
		if (account.cross_workspace) {
			details.push(account.grant_required ? m.repost_access_on_save() : m.repost_access_granted());
		}
		return details.filter(Boolean).join(' · ');
	}

	function targetAccountConstraint(policy: RepostPolicy, account: RepostAccount): string {
		return targetCompatible(policy, account)
			? ''
			: m.repost_target_needs_source({ platform: platformLabel(account.platform) });
	}

	function targetCompatible(policy: RepostPolicy, target: RepostAccount): boolean {
		const selected = policy.source_account_ids ?? [];
		const candidates =
			selected.length === 0
				? sourceAccounts
				: sourceAccounts.filter((account) => selected.includes(account.id));
		return candidates.some((account) => account.platform === target.platform);
	}

	function delayLabel(value: number, options: Array<{ value: number; label: string }>): string {
		return options.find((option) => option.value === value)?.label ?? m.repost_custom_delay();
	}
</script>

<div class={['space-y-6', dirty && 'pb-24 sm:pb-6']} data-testid="repost-automation-settings">
	{#if !hideHeading}
		<SectionHeader title={m.repost_heading()} themeIconRole="repeat">
			{#snippet actions()}
				<Tooltip.Root>
					<Tooltip.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								variant="ghost"
								size="icon-sm"
								class="min-h-11 min-w-11 text-muted-foreground sm:min-h-9 sm:min-w-9"
								aria-label={m.repost_native_notice()}
							>
								<ThemeIcon role="help" class="size-4" />
							</Button>
						{/snippet}
					</Tooltip.Trigger>
					<Tooltip.Content class="max-w-72">
						<p class="text-sm">{m.repost_native_notice()}</p>
					</Tooltip.Content>
				</Tooltip.Root>
				{#if settings?.can_manage && sourceAccounts.length > 0}
					<Button variant="outline" size="sm" onclick={() => addPolicy()} disabled={loading}>
						<ThemeIcon role="add" class="size-4" />
						{m.repost_add_rule()}
					</Button>
				{/if}
			{/snippet}
		</SectionHeader>
	{:else if settings?.can_manage && sourceAccounts.length > 0}
		<div class="flex items-center justify-end gap-2">
			<Tip label={m.repost_native_notice()}>
				{#snippet trigger(tipProps)}
					<Button
						{...tipProps}
						variant="ghost"
						size="icon-sm"
						class="min-h-11 min-w-11 text-muted-foreground sm:min-h-9 sm:min-w-9"
						aria-label={m.repost_native_notice()}
					>
						<ThemeIcon role="help" class="size-4" />
					</Button>
				{/snippet}
			</Tip>
			<Button variant="outline" size="sm" onclick={() => addPolicy()} disabled={loading}>
				<ThemeIcon role="add" class="size-4" />
				{m.repost_add_rule()}
			</Button>
		</div>
	{/if}

	{#if loadError && settings}
		<InlineNotice tone="error" message={loadError}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => void loadSettings(workspaceID, true)}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}

	{#if loading && !settings}
		<PageLoading layout="list" label={m.common_loading()} items={4} />
	{:else if loadError && !settings}
		<InlineNotice tone="error" message={loadError}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => void loadSettings(workspaceID, true)}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else if settings}
		{#if !settings.can_manage}
			<InlineNotice tone="warning" message={m.repost_admin_only()} />
		{/if}

		{#if sourceAccounts.length === 0 && (settings.policies?.length ?? 0) === 0}
			<EmptyState
				themeIconRole="repeat"
				title={m.repost_no_supported_accounts()}
				actionLabel={m.common_connect_an_account()}
				actionHref="/settings?tab=accounts"
				size="lg"
			/>
		{:else}
			{#if sourceAccounts.length === 0}
				<InlineNotice tone="warning" message={m.repost_no_supported_accounts()}>
					{#snippet actions()}
						<Button href="/settings?tab=accounts" variant="outline" size="sm">
							{m.common_connect_an_account()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}

			<div class="space-y-4">
				{#each policies as policy, index (policy.id)}
					<Disclosure
						summary={policy.name}
						open={expandedPolicyID === policy.id}
						onToggle={(open) => {
							if (open) expandedPolicyID = policy.id ?? '';
							else if (expandedPolicyID === policy.id) expandedPolicyID = '';
						}}
						boxed
						class="rounded-xl bg-background"
					>
						{#snippet summaryEnd()}
							<span class="text-xs font-normal text-muted-foreground"
								>{policy.enabled ? m.workflows_active() : m.workflows_paused()}</span
							>
						{/snippet}
						<div class="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center">
							<div class="min-w-0 flex-1">
								<Label for={`repost-rule-${policy.id}`} class="sr-only"
									>{m.repost_rule_name()}</Label
								>
								<Input
									id={`repost-rule-${policy.id}`}
									bind:value={policy.name}
									maxlength={80}
									disabled={!settings.can_manage}
									aria-label={m.repost_rule_name()}
									class="max-w-md font-medium"
								/>
							</div>
							<div class="flex items-center justify-between gap-3 sm:justify-end">
								<label class="flex min-h-11 items-center gap-2 text-sm">
									<Checkbox bind:checked={policy.enabled} disabled={!settings.can_manage} />
									<span>{m.repost_enabled()}</span>
								</label>
								{#if settings.can_manage}
									<Tip label={m.common_remove()}>
										{#snippet trigger(tipProps)}
											<Button
												{...tipProps}
												variant="ghost"
												size="icon-sm"
												class="text-destructive hover:text-destructive"
												onclick={() => removePolicy(index)}
												aria-label={m.media_upload_remove({ name: policy.name })}
											>
												<ThemeIcon role="delete" class="size-4" />
											</Button>
										{/snippet}
									</Tip>
								{/if}
							</div>
						</div>

						<div class="space-y-6 p-4 sm:p-5">
							<div class="grid gap-6 xl:grid-cols-2">
								<fieldset class="space-y-3">
									<legend class="text-sm font-medium">{m.repost_source_accounts()}</legend>
									<label
										class="flex min-h-11 items-center gap-3 rounded-md border px-3 py-2 text-sm"
									>
										<Checkbox
											checked={(policy.source_account_ids ?? []).length === 0}
											indeterminate={(() => {
												const count = (policy.source_account_ids ?? []).length;
												return count > 0 && count < sourceAccounts.length;
											})()}
											onCheckedChange={(checked) => setSourceScope(policy, checked === true)}
											disabled={!settings.can_manage}
										/>
										<span>{m.repost_any_compatible_source()}</span>
									</label>
									<AccountPickerList
										accounts={sourceAccounts}
										searchText={(account) =>
											`${accountLabel(account)} ${account.username} ${getPlatformName(account.platform)} ${account.workspace_name}`}
									>
										{#snippet children(account)}
											<AccountPickerRow
												name={accountLabel(account)}
												platform={account.platform}
												avatarUrl={account.avatar_url}
												selected={(policy.source_account_ids ?? []).includes(account.id)}
												disabled={!settings?.can_manage}
												onToggle={() => toggleSource(policy, account.id)}
												class="rounded-md border px-3 py-2"
											/>
										{/snippet}
									</AccountPickerList>
								</fieldset>

								<fieldset class="space-y-3">
									<legend class="text-sm font-medium">{m.repost_target_accounts()}</legend>
									<AccountPickerList
										accounts={targetAccounts}
										searchText={(account) =>
											`${accountLabel(account)} ${account.username} ${getPlatformName(account.platform)} ${account.workspace_name}`}
									>
										{#snippet children(account)}
											<AccountPickerRow
												name={accountLabel(account)}
												platform={account.platform}
												avatarUrl={account.avatar_url}
												detail={targetAccountDetail(policy, account)}
												constraint={targetAccountConstraint(policy, account)}
												selected={(policy.target_account_ids ?? []).includes(account.id)}
												disabled={!settings?.can_manage || !targetCompatible(policy, account)}
												onToggle={() => toggleTarget(policy, account.id)}
												class="rounded-md border px-3 py-2"
											/>
										{/snippet}
									</AccountPickerList>
								</fieldset>
							</div>

							<div
								class="grid gap-4 border-t pt-5 lg:grid-cols-[minmax(0,1fr)_minmax(14rem,0.6fr)]"
							>
								<RepostStageEditor
									bind:rule={policy.rule}
									idPrefix={`repost-${policy.id}`}
									disabled={!settings.can_manage}
								/>
								<div class="space-y-2">
									<Label for={`repost-window-${policy.id}`}>{m.repost_evaluation_window()}</Label>
									<Select.Root
										type="single"
										value={String(policy.rule.evaluation_window_seconds)}
										onValueChange={(value) =>
											(policy.rule.evaluation_window_seconds = Number(value))}
										disabled={!settings.can_manage}
									>
										<Select.Trigger
											id={`repost-window-${policy.id}`}
											class="w-full"
											aria-label={m.repost_evaluation_window()}
										>
											{delayLabel(policy.rule.evaluation_window_seconds, windowOptions)}
										</Select.Trigger>
										<Select.Content>
											{#each windowOptions as option (option.value)}
												<Select.Item
													value={String(option.value)}
													disabled={option.value <=
														(policy.rule.stages?.at(-1)?.delay_seconds ??
															policy.rule.delay_seconds)}>{option.label}</Select.Item
												>
											{/each}
										</Select.Content>
									</Select.Root>
								</div>
							</div>

							<Disclosure
								summary={m.repost_engagement_gates()}
								class="border-t pt-5"
								open={policy.rule.min_likes > 0 ||
									policy.rule.min_comments > 0 ||
									policy.rule.min_reposts > 0 ||
									policy.rule.min_views > 0 ||
									policy.rule.require_plateau}
							>
								<div class="space-y-3">
									<div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
										{#each [['min_likes', m.repost_min_likes()], ['min_comments', m.repost_min_comments()], ['min_reposts', m.repost_min_reposts()], ['min_views', m.repost_min_views()]] as threshold (threshold[0])}
											<div class="space-y-2">
												<Label for={`${threshold[0]}-${policy.id}`}>{threshold[1]}</Label>
												<Input
													id={`${threshold[0]}-${policy.id}`}
													type="number"
													min="0"
													step="1"
													value={String(policy.rule[threshold[0] as keyof RepostRule])}
													oninput={(event) =>
														setThreshold(
															policy.rule,
															threshold[0] as keyof RepostRule,
															(event.target as HTMLInputElement).value
														)}
													disabled={!settings.can_manage}
												/>
											</div>
										{/each}
									</div>

									<RadioGroup.Root
										class="grid gap-2 sm:grid-cols-2"
										value={policy.rule.threshold_mode}
										onValueChange={(value) => (policy.rule.threshold_mode = value as 'all' | 'any')}
										disabled={!settings.can_manage}
										aria-label={m.repost_threshold_mode()}
									>
										{#each [['all', m.repost_require_all(), m.repost_require_all_body()], ['any', m.repost_require_any(), m.repost_require_any_body()]] as option (option[0])}
											<label
												class={[
													'flex min-h-11 cursor-pointer items-start gap-3 rounded-md border p-3',
													policy.rule.threshold_mode === option[0] && 'border-primary bg-primary/5'
												]}
											>
												<RadioGroup.Item value={option[0]} class="mt-0.5" />
												<span>
													<span class="block text-sm font-medium">{option[1]}</span>
													<span class="block text-xs leading-5 text-muted-foreground"
														>{option[2]}</span
													>
												</span>
											</label>
										{/each}
									</RadioGroup.Root>

									<div
										class="flex flex-col gap-3 rounded-md border bg-muted/20 p-3 sm:flex-row sm:items-center sm:justify-between"
									>
										<label class="flex min-h-11 items-center gap-3 text-sm">
											<Checkbox
												bind:checked={policy.rule.require_plateau}
												disabled={!settings.can_manage}
											/>
											<span>
												<span class="block font-medium">{m.repost_wait_for_plateau()}</span>
											</span>
										</label>
										{#if policy.rule.require_plateau}
											<Select.Root
												type="single"
												value={String(policy.rule.plateau_checks)}
												onValueChange={(value) => (policy.rule.plateau_checks = Number(value))}
												disabled={!settings.can_manage}
											>
												<Select.Trigger
													class="w-full sm:w-48"
													aria-label={m.repost_unchanged_checks()}
												>
													{m.repost_check_count({ count: policy.rule.plateau_checks })}
												</Select.Trigger>
												<Select.Content>
													{#each [2, 3, 4, 6, 8, 12] as count (count)}
														<Select.Item value={String(count)}
															>{m.repost_check_count({ count })}</Select.Item
														>
													{/each}
												</Select.Content>
											</Select.Root>
										{/if}
									</div>
								</div>
							</Disclosure>
						</div>
					</Disclosure>
				{:else}
					<div class="rounded-xl border border-dashed px-5 py-12 text-center">
						<ThemeIcon role="repeat" class="mx-auto size-6 text-muted-foreground" />
						<h3 class="mt-3 font-medium">{m.repost_empty_heading()}</h3>
						{#if settings.can_manage}
							<Button
								class="mt-4"
								onclick={() => addPolicy()}
								disabled={targetAccounts.length === 0}
							>
								<ThemeIcon role="add" class="size-4" />
								{m.repost_add_first_rule()}
							</Button>
						{/if}
					</div>
				{/each}
			</div>

			{#if activeGrants.length > 0}
				<section class="space-y-3 border-t pt-6">
					<SectionHeader title={m.repost_account_access()} themeIconRole="analytics" />
					<div class="divide-y rounded-xl border">
						{#each activeGrants as grant (grant.id)}
							<div class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
								<div class="min-w-0">
									<p class="truncate text-sm font-medium">
										{formatSocialAccountLabel(grant.target_username, grant.platform)}
									</p>
									<p class="text-sm text-muted-foreground">
										{grant.direction === 'inbound'
											? m.repost_grant_inbound({ source: grant.source_workspace_name })
											: m.repost_grant_outbound({ target: grant.target_workspace_name })}
									</p>
								</div>
								{#if settings.can_manage}
									<Button
										variant="ghost"
										size="sm"
										class="text-destructive hover:text-destructive"
										onclick={() => requestGrantRevocation(grant)}
									>
										{m.repost_revoke_access()}
									</Button>
								{/if}
							</div>
						{/each}
					</div>
				</section>
			{/if}

			{#if saveError}
				<InlineNotice tone="error" message={saveError} />
			{/if}
			{#if settings.can_manage}
				<SettingsSaveBar
					{dirty}
					{saving}
					invalidReason={dirty ? validatePolicies() : ''}
					onSave={saveSettings}
				/>
			{/if}
		{/if}
	{/if}
</div>

<DestructiveConfirmDialog
	bind:open={revokeDialogOpen}
	title={m.repost_revoke_title()}
	description={grantToRevoke
		? m.repost_revoke_body({
				account: formatSocialAccountLabel(grantToRevoke.target_username, grantToRevoke.platform)
			})
		: ''}
	confirmLabel={m.repost_revoke_access()}
	onConfirm={revokeGrant}
/>
