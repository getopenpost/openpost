<script lang="ts">
	import { tick } from 'svelte';
	import { defaultRepostRule, repostTimeLabel } from '#lib/components/repost-schedule.ts';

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
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';

	import Disclosure from '#lib/components/disclosure.svelte';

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
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	type RepostSettings = components['schemas']['SettingsResponse'];
	type RepostAccount = components['schemas']['AccountOption'];
	type RepostGrant = components['schemas']['GrantResponse'];
	type RepostPolicy = components['schemas']['PolicyInput'];

	interface Props {
		workspaceID: string;
		selectedPolicyID?: string;
		template?: string;
	}

	let { workspaceID, selectedPolicyID = '', template = '' }: Props = $props();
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
			loadError = toUserMessage(cause, m.repost_load_failed());
		} finally {
			if (id === workspaceID) loading = false;
		}
	}

	function applySettings(data: RepostSettings) {
		settings = data;
		saveError = '';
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
			if (error || !data) throw apiProblem({ error, response });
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
			showToast(m.repost_saved(), 'success');
		} catch (cause) {
			if (!repostMutationViewIsCurrent(view)) return;
			saveError = toUserMessage(cause, m.repost_save_failed());
		} finally {
			if (view.sequence === mutationSequence) saving = false;
		}
	}

	function addPolicy(preset = 'repost') {
		const localTargets = targetAccounts.filter((account) => !account.cross_workspace);
		const id = crypto.randomUUID();
		const rule = defaultRepostRule();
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
			target_account_ids: localTargets.length === 1 ? [localTargets[0].id] : [],
			rule
		});
		void tick().then(() => {
			const field = document.getElementById(`repost-rule-${id}`);
			if (field instanceof HTMLInputElement) {
				field.scrollIntoView({ block: 'center' });
				field.focus();
				field.select();
			}
		});
	}

	function removePolicy(index: number) {
		policies.splice(index, 1);
	}

	// The API treats [] as all compatible sources. Keep an unfinished selection local.
	function toggleSource(policy: RepostPolicy, accountID: string) {
		const selected = policy.source_account_ids ?? [];
		const next = selected.includes(accountID)
			? selected.filter((id) => id !== accountID)
			: [...selected, accountID];
		policy.source_account_ids = next.length ? next : null;
	}

	function toggleTarget(policy: RepostPolicy, accountID: string) {
		const selected = policy.target_account_ids ?? [];
		policy.target_account_ids = selected.includes(accountID)
			? selected.filter((id) => id !== accountID)
			: [...selected, accountID];
	}

	function validatePolicies(): string {
		for (const policy of policies) {
			if (!policy.name.trim()) return m.repost_rule_name_required();
			if (policy.source_account_ids === null)
				return m.repost_source_required({ name: policy.name });
			if (
				policy.source_account_ids?.length &&
				accounts.some(
					(account) =>
						policy.target_account_ids?.includes(account.id) && !targetCompatible(policy, account)
				)
			)
				return m.repost_incompatible({ name: policy.name });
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
				return {
					ok: false,
					message: toUserMessage(apiProblem({ error, response }), m.repost_revoke_failed())
				};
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
				message: toUserMessage(cause, m.repost_revoke_failed())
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

	function policySnapshot(value: RepostPolicy[]): string {
		return JSON.stringify($state.snapshot(value));
	}

	function accountLabel(account: RepostAccount): string {
		return formatSocialAccountName(account.username, account.platform) || account.platform;
	}

	function platformLabel(platform: string): string {
		return getPlatformName(platform);
	}

	function targetAccountDetail(account: RepostAccount): string {
		const details = [account.workspace_name];
		if (account.cross_workspace) {
			details.push(account.grant_required ? m.repost_access_on_save() : m.repost_access_granted());
		}
		return details.filter(Boolean).join(' · ');
	}

	function targetAccountConstraint(policy: RepostPolicy, account: RepostAccount): string {
		if (!account.supports_repost) return m.accounts_provider_unavailable();
		return targetCompatible(policy, account)
			? ''
			: m.repost_target_needs_source({ platform: platformLabel(account.platform) });
	}

	function targetCompatible(policy: RepostPolicy, target: RepostAccount): boolean {
		const selected = policy.source_account_ids ?? [];
		return selected.length === 0
			? sourceAccounts.some((account) => account.platform === target.platform)
			: accounts.some(
					(account) => selected.includes(account.id) && account.platform === target.platform
				);
	}

	function accountSummary(ids: string[] | null | undefined, fallback: string) {
		if (!ids?.length) return fallback;
		const first = accounts.find((account) => account.id === ids[0]);
		const label = first ? accountLabel(first) : m.accounts_provider_unavailable();
		return ids.length > 1 ? `${label} +${ids.length - 1}` : label;
	}

	function ruleSummary(policy: RepostPolicy) {
		const source = accountSummary(
			policy.source_account_ids,
			policy.source_account_ids === null
				? m.repost_source_accounts()
				: m.repost_any_compatible_source()
		);
		const target = accountSummary(policy.target_account_ids, m.repost_target_accounts());
		const times = policy.rule.stages?.length
			? policy.rule.stages.map((stage) => stage.delay_seconds)
			: [policy.rule.delay_seconds];
		const schedule = times.slice(0, 3).map(repostTimeLabel).join(' · ');
		return [m.repost_path({ source, target }), schedule + (times.length > 3 ? ' …' : '')].join(
			' · '
		);
	}
</script>

<div class={['space-y-6', dirty && 'pb-24 sm:pb-6']} data-testid="repost-automation-settings">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<p class="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">
			{m.repost_activation_notice()}
		</p>
		{#if settings?.can_manage && sourceAccounts.length > 0 && policies.length > 0}
			<Button variant="outline" size="sm" onclick={() => addPolicy()} disabled={loading || saving}>
				<ThemeIcon role="add" class="size-4" />
				{m.repost_add_rule()}
			</Button>
		{/if}
	</div>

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

			<div class="space-y-4" inert={saving}>
				{#each policies as policy, index (policy.id)}
					<Disclosure
						summary={policy.name || m.repost_new_rule()}
						description={ruleSummary(policy)}
						summaryClass="wrap-anywhere"
						open={expandedPolicyID === policy.id}
						onToggle={(open) => {
							if (open) expandedPolicyID = policy.id ?? '';
							else if (expandedPolicyID === policy.id) expandedPolicyID = '';
						}}
						boxed
						class="rounded-xl bg-background"
					>
						{#snippet summaryEnd()}
							<span
								class={[
									'inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs font-medium',
									policy.enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
								]}
							>
								<span class="size-1.5 rounded-full bg-current"></span>{policy.enabled
									? m.workflows_active()
									: m.workflows_paused()}</span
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
								<SettingSwitch
									id={`repost-rule-enabled-${policy.id}`}
									class="gap-2"
									label={m.repost_enabled()}
									bind:checked={policy.enabled}
									disabled={!settings.can_manage}
								/>
								{#if settings.can_manage}
									<Button
										variant="ghost"
										size="icon-sm"
										class="text-destructive hover:text-destructive"
										onclick={() => removePolicy(index)}
										aria-label={m.media_upload_remove({ name: policy.name })}
									>
										<ThemeIcon role="delete" class="size-4" />
									</Button>
								{/if}
							</div>
						</div>

						<div class="@container space-y-5 p-3 sm:p-5">
							<div class="grid gap-5 @2xl:grid-cols-2">
								<div
									role="group"
									aria-labelledby={`repost-${policy.id}-source`}
									class="min-w-0 space-y-2"
								>
									<p id={`repost-${policy.id}-source`} class="text-sm font-medium">
										{m.repost_source_accounts()}
									</p>
									<p class="text-sm text-muted-foreground">{m.repost_source_hint()}</p>
									<label
										class="flex min-h-11 items-center gap-3 rounded-md border px-3 py-2 text-sm"
									>
										<Checkbox
											checked={policy.source_account_ids?.length === 0}
											onCheckedChange={(checked) =>
												(policy.source_account_ids = checked ? [] : null)}
											disabled={!settings.can_manage}
										/>
										<span>{m.repost_any_compatible_source()}</span>
									</label>
									{#if policy.source_account_ids?.length !== 0}
										<AccountPickerList
											accounts={accounts.filter(
												(account) =>
													account.workspace_id === workspaceID &&
													(account.supports_repost ||
														policy.source_account_ids?.includes(account.id))
											)}
											columns="single"
											searchText={(account) =>
												`${accountLabel(account)} ${account.username} ${getPlatformName(account.platform)} ${account.workspace_name}`}
										>
											{#snippet children(account)}
												<AccountPickerRow
													name={accountLabel(account)}
													platform={account.platform}
													avatarUrl={account.avatar_url}
													selected={(policy.source_account_ids ?? []).includes(account.id)}
													constraint={account.supports_repost
														? ''
														: m.accounts_provider_unavailable()}
													disabled={!settings?.can_manage}
													onToggle={() => toggleSource(policy, account.id)}
													class="rounded-md border px-3 py-2"
												/>
											{/snippet}
										</AccountPickerList>
									{/if}
								</div>

								<div
									role="group"
									aria-labelledby={`repost-${policy.id}-target`}
									class="min-w-0 space-y-2"
								>
									<p id={`repost-${policy.id}-target`} class="text-sm font-medium">
										{m.repost_target_accounts()}
									</p>
									<p class="text-sm text-muted-foreground">{m.repost_target_hint()}</p>
									<AccountPickerList
										accounts={accounts.filter(
											(account) =>
												account.supports_repost || policy.target_account_ids?.includes(account.id)
										)}
										columns="single"
										searchText={(account) =>
											`${accountLabel(account)} ${account.username} ${getPlatformName(account.platform)} ${account.workspace_name}`}
									>
										{#snippet children(account)}
											<AccountPickerRow
												name={accountLabel(account)}
												platform={account.platform}
												avatarUrl={account.avatar_url}
												detail={targetAccountDetail(account)}
												constraint={targetAccountConstraint(policy, account)}
												selected={(policy.target_account_ids ?? []).includes(account.id)}
												disabled={!settings?.can_manage ||
													(!targetCompatible(policy, account) &&
														!policy.target_account_ids?.includes(account.id))}
												onToggle={() => toggleTarget(policy, account.id)}
												class="rounded-md border px-3 py-2"
											/>
										{/snippet}
									</AccountPickerList>
								</div>
							</div>

							<div class="grid min-w-0 gap-4 border-t pt-5">
								<RepostStageEditor
									bind:rule={policy.rule}
									idPrefix={`repost-${policy.id}`}
									disabled={!settings.can_manage}
								/>
							</div>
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

			{#if policies.length || dirty}
				<p class="text-sm leading-5 text-muted-foreground">{m.repost_saved_schedule()}</p>
			{/if}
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
					onDiscard={() => {
						if (settings) applySettings(settings);
					}}
				/>
			{/if}
		{/if}
	{/if}
</div>

<DestructiveConfirmDialog
	bind:open={revokeDialogOpen}
	mark="stop"
	title={m.repost_revoke_title()}
	description={grantToRevoke
		? m.repost_revoke_body({
				account: formatSocialAccountLabel(grantToRevoke.target_username, grantToRevoke.platform)
			})
		: ''}
	confirmLabel={m.repost_revoke_access()}
	onConfirm={revokeGrant}
/>
