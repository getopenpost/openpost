<script lang="ts">
	import { issueOptions } from '#lib/query/owner-issues.ts';
	import { onDestroy } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import * as Panel from '@openpost/ui/components/panel';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { client } from '#lib/api/client.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatCount } from '#lib/format-number.ts';
	import {
		captureQueryMutationSession,
		settleQueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { formatFullTimestamp } from '#lib/relative-time.ts';
	import { showToast } from '#lib/toast.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { priorities, sourceLabel, states } from './issues.ts';

	let {
		open = $bindable(false),
		feedback,
		id,
		userId,
		onCustomer
	}: {
		open: boolean;
		feedback: boolean;
		id: string;
		userId?: string;
		onCustomer: (id: string) => void;
	} = $props();

	const newLabel = $derived(feedback ? m.owner_inbox_feedback() : m.owner_issues_new());
	const cache = useQueryClient();
	const changes = getOptionalUnsavedChanges();
	const key = $props.id();
	const detail = createQuery(() => ({ ...issueOptions(id, open), refetchInterval: 30_000 }));
	const issue = $derived(detail.data?.issue);
	let title = $state('');
	let text = $state('');
	let priority = $state('');
	let status = $state('');
	let saving = $state(false);
	let error = $state('');
	const changedPriority = $derived(priority && priority !== (issue?.priority ?? 'automatic'));
	const changedState = $derived(status && status !== issue?.state);
	const dirty = $derived(
		Boolean(open && (title.trim() || text.trim() || changedPriority || changedState))
	);

	$effect(() => {
		changes?.set(key, dirty, m.owner_issues_unsaved());
	});
	onDestroy(() => changes?.clear(key));
	$effect(() => {
		if (!open) title = text = priority = status = error = '';
	});

	function reason(choice: string) {
		switch (choice) {
			case 'blocked':
				return m.owner_blocked();
			case 'risk':
				return m.owner_risk();
			case 'workaround':
				return m.owner_workaround();
			case 'reach':
				return m.owner_reach();
			default:
				return m.owner_limited();
		}
	}

	function mayClose() {
		if (saving) return false;
		return dirty && changes ? changes.confirmDiscard('navigation', key) : true;
	}

	async function customer(user: string) {
		if (await mayClose()) {
			open = false;
			onCustomer(user);
		}
	}

	async function save() {
		if (saving || (id && !issue)) return;
		if (!id && !title.trim()) {
			error = m.owner_issues_enter_title();
			return;
		}
		if (!dirty) {
			error = m.owner_issues_nothing_changed();
			return;
		}
		const session = captureQueryMutationSession();
		saving = true;
		error = '';
		const level = priorities().find((item) => item.value === priority)?.value;
		try {
			const result = id
				? await client.PATCH('/admin/owner/issues/{id}', {
						params: { path: { id } },
						body: {
							state: changedState
								? states().find((item) => item.value === status)?.value
								: undefined,
							priority: changedPriority
								? priority === 'automatic'
									? 'automatic'
									: level
								: undefined,
							note: text.trim() || undefined
						}
					})
				: await client.POST('/admin/owner/issues', {
						body: {
							feedback,
							title: title.trim(),
							summary: text.trim(),
							priority: level,
							user_id: userId || undefined
						}
					});
			if (!settleQueryMutationSession(session, result.response)) return;
			if (result.error || !result.data) {
				error = m.owner_issues_save_error();
				return;
			}
			open = false;
			showToast(
				id
					? m.owner_issues_saved()
					: feedback
						? m.owner_issues_feedback_created()
						: m.owner_issues_created(),
				'success'
			);
			void cache.invalidateQueries({ queryKey: ['owner', 'issues'] });
		} catch {
			error = m.owner_issues_save_error();
		} finally {
			saving = false;
		}
	}
</script>

{#snippet metric(label: string, value: string)}
	<div class="min-w-0">
		<dt class="text-xs text-muted-foreground">{label}</dt>
		<dd class="mt-1 wrap-anywhere tabular-nums">{value}</dd>
	</div>
{/snippet}

<Panel.Root bind:open onBeforeClose={mayClose}>
	<Panel.Content>
		<Panel.Header
			title={!id
				? newLabel
				: issue?.source === 'feedback'
					? m.review_feedback()
					: m.owner_issues_edit()}
			description={!id && userId ? m.owner_issues_linked() : undefined}
		/>
		<Panel.Body>
			<div class="@container grid min-w-0 gap-5 text-sm">
				{#if id && detail.isError}
					<InlineNotice tone="error" message={m.owner_issues_detail_error()}>
						{#snippet actions()}
							<Button variant="outline" onclick={() => void detail.refetch()}
								>{m.common_retry()}</Button
							>
						{/snippet}
					</InlineNotice>
				{/if}
				{#if id && !issue && !detail.isError}
					<PageLoading label={m.owner_issues_loading()} />
				{:else if issue}
					<div class="min-w-0 space-y-2">
						<div class="flex flex-wrap gap-2 text-xs wrap-anywhere text-muted-foreground">
							<span>{sourceLabel(issue)}</span>
							{#if issue.category && issue.source !== 'feedback'}<bdi>{issue.category}</bdi>{/if}
							{#if issue.version}<bdi>{issue.version}</bdi>{/if}
							{#if issue.user_name}<bdi>{issue.user_name}</bdi>{/if}
						</div>
						{#if issue.source !== 'feedback' || issue.category === 'manual'}
							<h3 dir="auto" class="text-ui-start font-medium wrap-anywhere">{issue.title}</h3>
						{/if}
						{#if issue.summary}
							<p
								dir="auto"
								class="text-ui-start wrap-anywhere whitespace-pre-wrap"
								aria-label={m.owner_issues_original_report()}
							>
								{issue.summary}
							</p>
						{/if}
					</div>
					<dl class="grid min-w-0 gap-3 @xs:grid-cols-2">
						{#if issue.source !== 'feedback'}
							{@render metric(m.owner_issues_occurrences(), formatCount(issue.occurrences))}
							{@render metric(
								issue.source === 'diagnostic'
									? m.owner_issues_installations()
									: m.owner_issues_impact(),
								issue.impact ? formatCount(issue.impact) : '-'
							)}
						{/if}
						{@render metric(m.owner_issues_first(), formatFullTimestamp(issue.first_seen))}
						{#if issue.first_seen !== issue.last_seen}
							{@render metric(m.owner_issues_last(), formatFullTimestamp(issue.last_seen))}
						{/if}
					</dl>
					{#if (detail.data?.versions?.length ?? 0) > 1}
						<details class="min-w-0">
							<summary class="cursor-pointer font-medium">{m.owner_issues_versions()}</summary>
							{#each detail.data?.versions ?? [] as release (release.version)}
								<div
									class="flex min-w-0 flex-wrap gap-x-3 gap-y-1 border-b py-2 text-xs wrap-anywhere tabular-nums"
								>
									<bdi>{release.version || m.owner_issues_unknown()}</bdi>
									<span>{m.owner_issues_installations()} {formatCount(release.impact)}</span>
									<span>{m.owner_issues_occurrences()} {formatCount(release.occurrences)}</span>
								</div>
							{/each}
						</details>
					{/if}
					{#if issue.external_url || issue.user_id}
						<div class="flex min-w-0 flex-wrap gap-2">
							{#if issue.external_url}
								<Button
									variant="outline"
									href={issue.external_url}
									target="_blank"
									rel="noopener noreferrer">{m.owner_issues_external()}</Button
								>
							{/if}
							{#if issue.user_id}
								<Button variant="outline" onclick={() => void customer(issue.user_id)}
									>{m.owner_inbox_profile()}</Button
								>
							{/if}
						</div>
					{/if}
				{/if}
				{#if !id || issue}
					<fieldset disabled={saving} class="grid min-w-0 gap-4">
						{#if !id}
							<FormField
								id={key + '-title'}
								label={feedback ? m.owner_issues_feedback_title() : m.owner_issues_title()}
								required
							>
								{#snippet children(field)}
									<Input id={field.id} bind:value={title} maxlength={240} dir="auto" required />
								{/snippet}
							</FormField>
						{/if}
						<div class="grid min-w-0 gap-3 @xs:grid-cols-2">
							<FormField id={key + '-priority'} label={m.owner_inbox_priority()} class="min-w-0">
								{#snippet children(field)}
									<AppSelect
										id={field.id}
										options={issue && !issue.priority_override
											? priorities()
											: [
													{ value: 'automatic', label: m.image_ai_automatic(), icon: 'sparkles' },
													...priorities()
												]}
										value={priority || issue?.priority || 'automatic'}
										onValueChange={(value) => (priority = value)}
									/>
								{/snippet}
							</FormField>
							{#if issue}
								<FormField id={key + '-status'} label={m.common_status()} class="min-w-0">
									{#snippet children(field)}
										<AppSelect
											id={field.id}
											options={[...states()]}
											value={status || issue.state}
											onValueChange={(value) => (status = value)}
										/>
									{/snippet}
								</FormField>
							{/if}
						</div>
						{#if issue && !changedPriority && (issue.priority_override || issue.priority_reason)}
							<p class="flex items-start gap-1.5 text-xs text-muted-foreground">
								<ThemeIcon
									role={issue.priority_override ? 'edit' : 'sparkles'}
									class="mt-0.5 size-3.5 shrink-0"
								/>
								{#if issue.priority_override}{m.owner_manual_priority()}{:else if issue.priority_reason}
									{m.owner_auto_priority()} · {reason(issue.priority_reason)}
								{/if}
							</p>
						{/if}
						<FormField id={key + '-text'} label={id ? m.owner_inbox_note() : m.common_details()}>
							{#snippet children(field)}
								<Textarea id={field.id} bind:value={text} maxlength={4000} rows={3} dir="auto" />
							{/snippet}
						</FormField>
					</fieldset>
					{#if detail.data?.notes?.length}
						<section class="min-w-0 space-y-3">
							<h3 class="font-medium">{m.owner_issues_history()}</h3>
							{#each detail.data.notes as entry (entry.id)}
								<div class="min-w-0 space-y-1 border-t pt-3">
									<p class="text-xs text-muted-foreground">
										{priorities().find((item) => item.value === entry.priority)?.label} ·
										{states().find((item) => item.value === entry.state)?.label} ·
										<time datetime={entry.created_at}>{formatFullTimestamp(entry.created_at)}</time>
									</p>
									{#if entry.body}<p
											dir="auto"
											class="text-ui-start wrap-anywhere whitespace-pre-wrap"
										>
											{entry.body}
										</p>{/if}
								</div>
							{/each}
						</section>
					{/if}
				{/if}
			</div>
		</Panel.Body>
		{#if !id || issue}
			<Panel.Footer>
				{#if error}<InlineNotice tone="error" class="basis-full" message={error} />{/if}
				<Panel.Close>
					{#snippet child({ props })}<Button {...props} variant="outline" disabled={saving}
							>{m.common_cancel()}</Button
						>{/snippet}
				</Panel.Close>
				<AsyncActionButton
					state={saving ? 'pending' : 'idle'}
					label={id ? m.common_save() : newLabel}
					pendingLabel={m.common_saving()}
					onclick={save}
				/>
			</Panel.Footer>
		{/if}
	</Panel.Content>
</Panel.Root>
