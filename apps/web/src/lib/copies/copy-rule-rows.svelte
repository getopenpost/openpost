<!-- The rows of an ItemList that copy new posts: on their own page and among the automations. -->
<script lang="ts">
	import type { CrosspostRule, SocialAccount } from '@openpost/query-catalog';
	import { SvelteMap } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		checkCopyRule,
		deleteCopyRule,
		latestCopyRule,
		updateCopyRule
	} from '#lib/query/crossposts.ts';
	import { showToast } from '#lib/toast.ts';
	import AutomationRow from '#lib/workflows/automation-row.svelte';
	import CopyFlow from './copy-flow.svelte';
	import { copyRuleInput } from './copy-rule-form.ts';
	import { copyRuleAccount, copyRuleName, copyRuleStatus, copySentence } from './copy-text.ts';

	let {
		workspaceID,
		rules,
		accounts,
		canManage,
		canCheck,
		onedit,
		onchecked
	}: {
		workspaceID: string;
		rules: readonly CrosspostRule[];
		accounts: readonly SocialAccount[];
		canManage: boolean;
		canCheck: boolean;
		/** Changes a rule in place. Without it a row leads to the page that does. */
		onedit?: (rule: CrosspostRule) => void;
		onchecked?: () => void;
	} = $props();

	// The switch moves at once. `wanted` holds the latest choice while requests catch up.
	const wanted = new SvelteMap<string, boolean>();
	const switching = new Set<string>();

	async function toggle(listed: CrosspostRule, enabled: boolean) {
		wanted.set(listed.id, enabled);
		if (switching.has(listed.id)) return;
		switching.add(listed.id);
		const ws = workspaceID;
		try {
			let current = listed;
			while (wanted.get(listed.id) !== current.enabled)
				current = await updateCopyRule(ws, current, {
					...copyRuleInput(current),
					enabled: !current.enabled
				});
		} catch (cause) {
			if (!isAbortError(cause) && ws === workspaceID) {
				showToast(toUserMessage(cause, m.common_save_failed()), 'error');
				// Someone else may have changed or deleted it, so show what it is now.
				void latestCopyRule(ws, listed.id).catch(() => {});
			}
		} finally {
			switching.delete(listed.id);
			wanted.delete(listed.id);
		}
	}

	async function check(rule: CrosspostRule) {
		const ws = workspaceID;
		try {
			await checkCopyRule(ws, rule.id);
			if (ws !== workspaceID) return;
			showToast(m.copies_checking(), 'info');
			onchecked?.();
		} catch (cause) {
			if (!isAbortError(cause) && ws === workspaceID)
				showToast(toUserMessage(cause, m.copies_check_failed()), 'error');
		}
	}

	const edit = (rule: CrosspostRule) =>
		onedit
			? onedit(rule)
			: void goto(resolveAppPath(`/workflows/copies?rule=${encodeURIComponent(rule.id)}`));

	let deleting = $state.raw<CrosspostRule | null>(null);
	let deleteOpen = $state(false);

	function entries(rule: CrosspostRule): ObjectMenuEntry[] {
		const list: ObjectMenuEntry[] = [];
		if (canManage)
			list.push({
				kind: 'item',
				id: 'edit',
				label: m.common_edit(),
				icon: 'edit',
				run: () => edit(rule)
			});
		if (canCheck)
			list.push({
				kind: 'item',
				id: 'check',
				label: m.copies_check_now(),
				icon: 'refresh',
				disabled: !rule.enabled,
				reason: rule.enabled ? undefined : m.copies_check_needs_on(),
				run: () => void check(rule)
			});
		if (canManage)
			list.push(
				{ kind: 'separator', id: 'before-delete' },
				{
					kind: 'item',
					id: 'delete',
					label: m.common_delete(),
					icon: 'delete',
					destructive: true,
					run: () => {
						deleting = rule;
						deleteOpen = true;
					}
				}
			);
		return list;
	}
</script>

{#each rules as rule (rule.id)}
	<AutomationRow
		name={copyRuleName(rule, accounts)}
		sentence={copySentence(rule, accounts)}
		href={onedit ? undefined : resolveAppPath('/workflows/copies')}
		onopen={onedit && canManage ? () => onedit(rule) : undefined}
		status={copyRuleStatus(rule)}
		enabled={wanted.get(rule.id) ?? rule.enabled}
		{canManage}
		entries={entries(rule)}
		flowOnPhones
		ontoggle={(enabled) => void toggle(rule, enabled)}
	>
		{#snippet flow()}
			<CopyFlow from={rule.origin_account_id} to={rule.destination_account_ids} {accounts} />
		{/snippet}
	</AutomationRow>
{/each}

<DestructiveConfirmDialog
	bind:open={deleteOpen}
	title={m.copies_delete_title({
		account: deleting ? copyRuleAccount(deleting, accounts) : ''
	})}
	description={m.copies_delete_body()}
	onConfirm={async () => {
		if (!deleting) return { ok: false };
		try {
			await deleteCopyRule(workspaceID, deleting.id);
			return { ok: true };
		} catch (cause) {
			return { ok: false, message: toUserMessage(cause, m.copies_delete_failed()) };
		}
	}}
/>
