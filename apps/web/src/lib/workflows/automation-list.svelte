<script lang="ts">
	import type { CrosspostRule, SocialAccount } from '@openpost/query-catalog';
	import type { components } from '#lib/api/types.js';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { goto } from '$app/navigation';
	import { SvelteMap } from 'svelte/reactivity';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { formatRelativeTime } from '#lib/relative-time.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { showToast } from '#lib/toast.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import {
		deleteWorkflow,
		pauseWorkflow,
		publishWorkflow,
		setRepostPolicyEnabled,
		type Workflow
	} from './api';
	import CopyRuleRows from '#lib/copies/copy-rule-rows.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import AutomationRow, { type AutomationStatus } from './automation-row.svelte';
	import GraphPreview from './graph-preview.svelte';
	import { workflowSentence } from './sentence';
	import { workflowIssues } from './validation';

	type RepostSettings = components['schemas']['SettingsResponse'];
	type RepostPolicy = components['schemas']['PolicyResponse'];

	let {
		workspaceID,
		workflows,
		reposts,
		copies = [],
		accounts,
		canManage,
		runHref
	}: {
		workspaceID: string;
		workflows: Workflow[];
		reposts?: RepostSettings;
		copies?: CrosspostRule[];
		accounts: SocialAccount[];
		canManage: boolean;
		runHref: (id: string) => string;
	} = $props();

	// The switch moves at once. `wanted` holds the latest choice while requests catch up,
	// and `confirmed` the newest server answer until the list has it too.
	const wanted = new SvelteMap<string, boolean>();
	const confirmed = new SvelteMap<string, Workflow>();
	const switching = new Set<string>();
	function latest(workflow: Workflow): Workflow {
		const answer = confirmed.get(workflow.id);
		return answer && answer.revision >= workflow.revision ? answer : workflow;
	}

	function openToast(message: string, workflow: Workflow) {
		showToast(message, 'warning', {
			actionLabel: m.common_edit(),
			onAction: () => void goto(`/workflows/${workflow.id}`)
		});
	}

	async function toggle(listed: Workflow, enabled: boolean) {
		const workflow = latest(listed);
		if (enabled && !switching.has(listed.id)) {
			// Turning on publishes the saved draft, so edits nobody published must be seen first.
			// Pausing itself counts as one revision.
			if (workflow.revision - (workflow.published_revision ?? 0) > 1)
				return openToast(m.workflows_unpublished_edits(), listed);
			if (workflowIssues(workflow.definition).length)
				return openToast(m.workflows_needs_setup(), listed);
		}
		wanted.set(listed.id, enabled);
		if (switching.has(listed.id)) return;
		switching.add(listed.id);
		const ws = workspaceID;
		try {
			let current = workflow;
			while (wanted.get(listed.id) !== current.enabled) {
				current = wanted.get(listed.id)
					? await publishWorkflow(ws, current.id, current.revision)
					: await pauseWorkflow(ws, current.id, current.revision);
				confirmed.set(listed.id, current);
			}
		} catch (cause) {
			if (!isAbortError(cause))
				showToast(toUserMessage(cause, m.workflows_operation_failed()), 'error');
		} finally {
			switching.delete(listed.id);
			wanted.delete(listed.id);
		}
	}

	async function togglePolicy(policy: RepostPolicy, enabled: boolean) {
		if (!reposts || !policy.id || switching.has('reposts')) return;
		const id = policy.id;
		switching.add('reposts');
		wanted.set(id, enabled);
		try {
			await setRepostPolicyEnabled(workspaceID, reposts, id, enabled);
		} catch (cause) {
			if (!isAbortError(cause)) showToast(toUserMessage(cause, m.repost_save_failed()), 'error');
		} finally {
			switching.delete('reposts');
			wanted.delete(id);
		}
	}

	function status(workflow: Workflow): AutomationStatus | undefined {
		const run = workflow.last_run;
		if (workflow.source_error)
			return {
				text: m.workflows_source_error(),
				tone: 'failed',
				href: `/workflows/${workflow.id}`
			};
		if (!run)
			return workflow.published_revision
				? { text: m.workflows_never_ran(), tone: 'quiet' }
				: {
						text: m.workflows_finish_setup(),
						tone: 'attention',
						href: `/workflows/${workflow.id}`
					};
		const time = formatRelativeTime(run.created_at);
		if (run.state === 'awaiting_approval')
			return {
				text: m.workflows_waiting_since({ time }),
				tone: 'attention',
				href: runHref(run.id)
			};
		if (run.state === 'failed')
			return { text: m.workflows_last_failed({ time }), tone: 'failed', href: runHref(run.id) };
		if (run.state === 'running' || run.state === 'queued')
			return { text: m.workflows_running_now(), tone: 'quiet' };
		return { text: m.workflows_last_ran({ time }), tone: 'quiet' };
	}

	let deleting = $state<Workflow | null>(null),
		deleteOpen = $state(false);
	function entries(workflow: Workflow): ObjectMenuEntry[] {
		const on = latest(workflow).enabled;
		const list: ObjectMenuEntry[] = [
			{
				kind: 'item',
				id: 'edit',
				label: m.common_edit(),
				icon: 'edit',
				run: () => void goto(`/workflows/${workflow.id}`)
			},
			{
				kind: 'item',
				id: 'runs',
				label: m.workflows_view_runs(),
				icon: 'history',
				run: () => void goto(`/workflows/${workflow.id}?view=runs`)
			}
		];
		if (canManage)
			list.push(
				{ kind: 'separator', id: 'before-delete' },
				{
					kind: 'item',
					id: 'delete',
					label: m.common_delete(),
					icon: 'delete',
					destructive: true,
					disabled: on,
					reason: on ? m.workflows_pause_to_delete() : undefined,
					run: () => {
						deleting = workflow;
						deleteOpen = true;
					}
				}
			);
		return list;
	}

	function repostSentence(policy: RepostPolicy): string {
		const { rule } = policy;
		const seconds = rule.stages?.[0]?.delay_seconds ?? rule.delay_seconds;
		const hours = Math.round(seconds / 3600);
		const delay = new Intl.NumberFormat(getLocaleTag(), {
			style: 'unit',
			unit: hours >= 24 ? 'day' : 'hour',
			unitDisplay: 'long'
		}).format(hours >= 24 ? Math.round(hours / 24) : hours);
		return rule.min_likes || rule.min_comments || rule.min_reposts || rule.min_views
			? m.workflows_sentence_repost_popular({ delay })
			: m.workflows_sentence_repost({ delay });
	}
</script>

<ItemList aria-label={m.workflows_title()}>
	{#each workflows as listed (listed.id)}
		{@const workflow = latest(listed)}
		<AutomationRow
			name={listed.name}
			sentence={workflowSentence(listed.definition, accounts)}
			href={`/workflows/${listed.id}`}
			status={status(listed)}
			enabled={wanted.get(listed.id) ?? workflow.enabled}
			draft={!workflow.published_revision}
			{canManage}
			entries={entries(listed)}
			ontoggle={(enabled) => void toggle(listed, enabled)}
		>
			{#snippet flow()}<GraphPreview definition={listed.definition} compact />{/snippet}
		</AutomationRow>
	{/each}
	{#each reposts?.policies ?? [] as policy (policy.id)}
		<AutomationRow
			name={policy.name}
			sentence={repostSentence(policy)}
			href={`/workflows/reposts?policy=${policy.id}`}
			enabled={wanted.get(policy.id ?? '') ?? policy.enabled}
			canManage={reposts?.can_manage ?? false}
			ontoggle={(enabled) => void togglePolicy(policy, enabled)}
		>
			{#snippet flow()}<span
					class="flex size-8 items-center justify-center rounded-lg border bg-muted"
					><ThemeIcon role="repeat" class="size-4" /></span
				>{/snippet}
		</AutomationRow>
	{/each}
	<CopyRuleRows {workspaceID} rules={copies} {accounts} {canManage} canCheck={canManage} />
</ItemList>

<DestructiveConfirmDialog
	bind:open={deleteOpen}
	title={m.theme_library_delete_title({ name: deleting?.name ?? '' })}
	description={m.workflows_delete_help()}
	onConfirm={async () => {
		if (!deleting) return { ok: false };
		await deleteWorkflow(workspaceID, deleting.id);
		return { ok: true };
	}}
/>
