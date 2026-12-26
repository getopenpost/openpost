<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import {
		accountFeaturesQueryOptions,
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
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName } from '#lib/utils.ts';
	import AccountFeaturePresentation from '#lib/components/account-feature-presentation.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import {
		initialAccountFeatureChoices,
		markAccountFeatureSetupHandled,
		needsAccountFeatureSetup,
		offeredFeaturesByAccount,
		unhandledAccountFeatureSetupIDs,
		type AccountFeatureState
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

	$effect(() => {
		const targetWorkspace = workspaceId;
		const ids = unhandledAccountFeatureSetupIDs(targetWorkspace, accountIds);
		const key = targetWorkspace && ids.length > 0 ? `${targetWorkspace}:${ids.join(',')}` : '';
		if (!key) {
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
		try {
			const features = await queryClient.fetchQuery(
				accountFeaturesQueryOptions(featureQueryAPI, targetWorkspace, ids)
			);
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

	function finish() {
		markAccountFeatureSetupHandled(workspaceId, accountIds);
		open = false;
		onDone();
	}

	function handleOpenChange(nextOpen: boolean) {
		if (!nextOpen && !saving) {
			finish();
		}
	}

	async function saveChoices(event: SubmitEvent) {
		event.preventDefault();
		if (saving || !workspaceId) return;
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
			finish();
			return;
		}
		saving = true;
		error = '';
		try {
			const { error: saveError } = await client.POST('/account-features', {
				body: { workspace_id: workspaceId, choices }
			});
			if (saveError) throw saveError;
			await queryClient.invalidateQueries({ queryKey: featureQueryKeys.all(workspaceId) });
			await queryClient.invalidateQueries({
				queryKey: openPostQueryKeys.accounts(workspaceId),
				exact: true
			});
			if (!alive) return;
			finish();
		} catch (cause) {
			if (!alive) return;
			error = toUserMessage(cause, m.account_setup_dialog_save_failed());
		} finally {
			if (alive) saving = false;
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
							onToggle={(feature, checked) => toggleFeature(group.accountId, feature, checked)}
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
				<Button variant="outline" type="button" disabled={saving} onclick={finish}>
					{m.account_setup_dialog_skip()}
				</Button>
				<Button type="submit" disabled={saving}>
					{saving ? m.common_saving() : m.common_save()}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
