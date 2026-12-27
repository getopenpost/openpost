<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import {
		accountFeaturesQueryOptions,
		externalCommentSettingsQueryKeys,
		externalCommentSettingsQueryOptions,
		featureQueryKeys,
		openPostQueryKeys,
		workspaceAccountsQueryOptions
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { client, type SocialAccount } from '#lib/api/client.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { featureQueryAPI } from '#lib/query/features.ts';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName } from '#lib/utils.ts';
	import AccountFeaturePresentation from '#lib/components/account-feature-presentation.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import {
		initialAccountFeatureChoices,
		initialExternalCommentChoices,
		markAccountFeatureSetupHandled,
		needsAccountFeatureSetup,
		offeredFeaturesByAccount,
		unhandledAccountFeatureSetupIDs,
		type AccountFeatureState,
		type ExternalCommentSetting
	} from '#lib/account-feature-setup.ts';

	let {
		workspaceId,
		accountIds,
		accounts = [],
		onDone
	}: {
		workspaceId: string;
		accountIds: string[];
		accounts?: SocialAccount[];
		onDone: () => void;
	} = $props();

	let open = $state(false);
	let saving = $state(false);
	let error = $state('');
	let loadedFeatures = $state.raw<AccountFeatureState[]>([]);
	let resolvedAccounts = $state.raw<SocialAccount[]>([]);
	let selections = $state<Record<string, Record<string, boolean>>>({});
	let externalSettingsByAccount = $state.raw<Map<string, ExternalCommentSetting>>(new Map());
	let externalCommentSelections = $state.raw<Map<string, boolean>>(new Map());
	let savedFeaturesSignature = $state<string | null>(null);
	let savedExternalByAccount = $state.raw<Record<string, boolean>>({});
	let featuresSavedInSession = $state(false);
	let activeKey = '';
	let loadSequence = 0;
	let alive = true;

	const accountMap = $derived.by(() => {
		const map = new Map<string, SocialAccount>();
		for (const account of resolvedAccounts) map.set(account.id, account);
		for (const account of accounts) map.set(account.id, account);
		return map;
	});

	const groups = $derived(offeredFeaturesByAccount(loadedFeatures, accountIds));
	const manyAccounts = $derived(groups.length > 1);

	onDestroy(() => {
		alive = false;
		loadSequence += 1;
	});

	function resetSessionTracking() {
		savedFeaturesSignature = null;
		savedExternalByAccount = {};
		featuresSavedInSession = false;
	}

	function serializeFeatureChoices(
		choices: readonly { account_id: string; feature: string; enabled: boolean }[]
	): string {
		return JSON.stringify(
			[...choices]
				.map((choice) => [choice.account_id, choice.feature, choice.enabled] as const)
				.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
		);
	}

	$effect(() => {
		const targetWorkspace = workspaceId;
		const ids = unhandledAccountFeatureSetupIDs(targetWorkspace, accountIds);
		const key = targetWorkspace && ids.length > 0 ? `${targetWorkspace}:${ids.join(',')}` : '';
		if (!key) {
			if (activeKey) {
				activeKey = '';
				loadSequence += 1;
				untrack(() => {
					resetSessionTracking();
					saving = false;
					error = '';
					open = false;
				});
			}
			if (targetWorkspace && accountIds.length > 0 && !open) {
				untrack(() => onDone());
			}
			return;
		}
		if (key === activeKey) return;
		activeKey = key;
		const sequence = ++loadSequence;
		untrack(() => void loadFeatures(targetWorkspace, ids, sequence));
	});

	async function loadFeatures(targetWorkspace: string, ids: string[], sequence: number) {
		error = '';
		saving = false;
		resetSessionTracking();
		try {
			const [features, externalSettings] = await Promise.all([
				queryClient.fetchQuery(accountFeaturesQueryOptions(featureQueryAPI, targetWorkspace, ids)),
				queryClient
					.fetchQuery(externalCommentSettingsQueryOptions(featureQueryAPI, targetWorkspace, ids))
					.catch((): ExternalCommentSetting[] => [])
			]);
			if (!alive || sequence !== loadSequence) return;
			const list = Array.isArray(features) ? features : [];
			if (!needsAccountFeatureSetup(list)) {
				markAccountFeatureSetupHandled(targetWorkspace, ids);
				onDone();
				return;
			}
			loadedFeatures = list;
			const nextSelections: Record<string, Record<string, boolean>> = {};
			for (const choice of initialAccountFeatureChoices(list)) {
				const accountSelections = nextSelections[choice.accountId] ?? {};
				accountSelections[choice.feature] = choice.enabled;
				nextSelections[choice.accountId] = accountSelections;
			}
			selections = nextSelections;
			const settingsList = Array.isArray(externalSettings) ? externalSettings : [];
			externalSettingsByAccount = new Map(
				settingsList.map((setting) => [setting.social_account_id, setting])
			);
			externalCommentSelections = initialExternalCommentChoices(settingsList, list);
			const missingAccountMeta = ids.some((id) => !accounts.some((account) => account.id === id));
			if (missingAccountMeta) {
				try {
					const fetched = await queryClient.fetchQuery(
						workspaceAccountsQueryOptions(queryAPI, targetWorkspace)
					);
					if (alive && sequence === loadSequence && Array.isArray(fetched)) {
						resolvedAccounts = fetched;
					}
				} catch {
					// Account identity details are supplemental; feature toggles still work without them.
				}
			}
			if (!alive || sequence !== loadSequence) return;
			open = true;
		} catch {
			// Connecting worked, so a failed read never holds it up. Account details has the same choices.
			if (alive && sequence === loadSequence) onDone();
		}
	}

	function toggleFeature(accountId: string, feature: string, checked: boolean) {
		selections = {
			...selections,
			[accountId]: {
				...(selections[accountId] ?? {}),
				[feature]: checked
			}
		};
	}

	function toggleExternalComments(accountId: string, checked: boolean) {
		const next = new Map(externalCommentSelections);
		next.set(accountId, checked);
		externalCommentSelections = next;
	}

	function finish(targetWorkspace = workspaceId, targetAccountIds = accountIds) {
		markAccountFeatureSetupHandled(targetWorkspace, targetAccountIds);
		resetSessionTracking();
		open = false;
		onDone();
	}

	function handleOpenChange(nextOpen: boolean) {
		if (!nextOpen && !saving) {
			finish();
		}
	}

	function formatExternalSaveError(
		failedExternal: readonly { accountId: string; reason: unknown }[]
	): string {
		const firstReason = failedExternal[0]?.reason;
		if (groups.length > 1) {
			const failedNames = failedExternal
				.map(({ accountId }) => {
					const account = accountMap.get(accountId);
					return account ? accountDisplayName(account) : accountId;
				})
				.filter(Boolean);
			if (failedNames.length > 0) {
				return toUserMessage(
					firstReason,
					m.account_setup_dialog_external_comments_save_failed_for({
						accounts: failedNames.join(', ')
					})
				);
			}
		}
		return toUserMessage(firstReason, m.account_setup_dialog_external_comments_save_failed());
	}

	async function saveChoices(event: SubmitEvent) {
		event.preventDefault();
		const targetWorkspace = workspaceId;
		const targetAccountIds = [...accountIds];
		if (saving || !targetWorkspace) return;
		const choices = groups.flatMap((group) =>
			group.features
				.filter((feature) => feature.availability === 'available')
				.map((feature) => ({
					account_id: group.accountId,
					feature: feature.feature,
					enabled: Boolean(selections[group.accountId]?.[feature.feature]),
					source: 'user_save' as const
				}))
		);
		if (choices.length === 0) {
			finish(targetWorkspace, targetAccountIds);
			return;
		}
		const signature = serializeFeatureChoices(choices);
		const isSameSession = () => alive && workspaceId === targetWorkspace;
		saving = true;
		error = '';
		try {
			let featuresChangedOnServer = false;
			if (savedFeaturesSignature !== signature) {
				const featureResult = await client.POST('/account-features', {
					body: { workspace_id: targetWorkspace, choices }
				});
				if (featureResult.error) throw apiProblem(featureResult);
				featuresChangedOnServer = true;
				if (isSameSession()) {
					savedFeaturesSignature = signature;
					featuresSavedInSession = true;
				}
			}

			const externalTargets = groups.filter((group) => {
				const engagementFeature = group.features.find(
					(feature) => feature.feature === 'engagement'
				);
				if (!engagementFeature || engagementFeature.availability !== 'available') return false;
				if (!selections[group.accountId]?.engagement) return false;
				if (!externalSettingsByAccount.get(group.accountId)?.supported) return false;
				const desired = Boolean(externalCommentSelections.get(group.accountId));
				if (
					Object.prototype.hasOwnProperty.call(savedExternalByAccount, group.accountId) &&
					savedExternalByAccount[group.accountId] === desired
				) {
					return false;
				}
				return true;
			});

			const failedExternal: { accountId: string; reason: unknown }[] = [];
			const succeededExternal: Record<string, boolean> = {};
			if (externalTargets.length > 0) {
				const results = await Promise.allSettled(
					externalTargets.map(async (group) => {
						const desired = Boolean(externalCommentSelections.get(group.accountId));
						const putResult = await client.PUT('/accounts/{account_id}/external-comments', {
							params: { path: { account_id: group.accountId } },
							body: { enabled: desired }
						});
						if (putResult.error) throw apiProblem(putResult);
						return { accountId: group.accountId, enabled: desired };
					})
				);
				for (let index = 0; index < results.length; index += 1) {
					const result = results[index];
					const group = externalTargets[index];
					if (!result || !group) continue;
					if (result.status === 'fulfilled') {
						succeededExternal[result.value.accountId] = result.value.enabled;
					} else {
						failedExternal.push({ accountId: group.accountId, reason: result.reason });
					}
				}
				if (isSameSession() && Object.keys(succeededExternal).length > 0) {
					savedExternalByAccount = {
						...savedExternalByAccount,
						...succeededExternal
					};
				}
			}

			if (featuresChangedOnServer) {
				await queryClient.invalidateQueries({ queryKey: featureQueryKeys.all(targetWorkspace) });
				await queryClient.invalidateQueries({
					queryKey: openPostQueryKeys.accounts(targetWorkspace),
					exact: true
				});
			}
			if (featuresChangedOnServer || Object.keys(succeededExternal).length > 0) {
				await queryClient.invalidateQueries({
					queryKey: externalCommentSettingsQueryKeys.all(targetWorkspace)
				});
			}

			if (!isSameSession()) return;
			if (failedExternal.length > 0) {
				error = formatExternalSaveError(failedExternal);
				return;
			}
			finish(targetWorkspace, targetAccountIds);
		} catch (cause) {
			if (!isSameSession()) return;
			error = toUserMessage(cause, m.account_setup_dialog_save_failed());
		} finally {
			if (isSameSession()) saving = false;
		}
	}

	function accountDisplayName(account: SocialAccount): string {
		return (
			account.alias?.trim() ||
			formatSocialAccountName(account.account_username, account.platform).trim() ||
			account.slug
		);
	}
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
	<Dialog.Content data-testid="account-feature-setup-dialog">
		<Dialog.Header>
			<Dialog.Title>{m.account_setup_dialog_title()}</Dialog.Title>
			<Dialog.Description>
				{manyAccounts
					? m.account_setup_dialog_description_many()
					: m.account_setup_dialog_description()}
			</Dialog.Description>
		</Dialog.Header>

		<form class="flex min-w-0 flex-col gap-4" onsubmit={saveChoices}>
			<div class="max-h-[max(16rem,calc(100dvh-15rem))] space-y-4 overflow-y-auto">
				{#each groups as group (group.accountId)}
					{@const account = accountMap.get(group.accountId)}
					<div class="space-y-3">
						{#if account}
							<SocialAccountIdentity
								name={accountDisplayName(account)}
								platform={account.platform}
								avatarUrl={account.account_avatar_url}
								size="sm"
							/>
						{/if}
						<AccountFeaturePresentation
							accountId={group.accountId}
							features={group.features}
							selections={selections[group.accountId] ?? {}}
							mode="setup"
							busy={saving}
							externalComments={externalSettingsByAccount.get(group.accountId) ?? null}
							externalCommentsChecked={Boolean(externalCommentSelections.get(group.accountId))}
							externalCommentsBusy={saving}
							onToggle={(feature, checked) => toggleFeature(group.accountId, feature, checked)}
							onToggleExternalComments={(checked) =>
								toggleExternalComments(group.accountId, checked)}
						/>
					</div>
				{/each}
			</div>

			{#if error}
				<InlineNotice
					tone="error"
					message={error}
					dismissLabel={m.common_dismiss()}
					onDismiss={() => (error = '')}
				/>
			{/if}

			<Dialog.Footer>
				<Button variant="outline" type="button" disabled={saving} onclick={() => finish()}>
					{featuresSavedInSession ? m.common_close() : m.account_setup_dialog_skip()}
				</Button>
				<Button type="submit" disabled={saving}>
					{saving ? m.common_saving() : m.common_save()}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
