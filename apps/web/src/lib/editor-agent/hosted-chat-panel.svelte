<script lang="ts">
	/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion -- These fetches target Huma-generated responses from OpenPost's own authenticated editor assistant endpoints. */
	import { onDestroy } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import PreferencesPanel from './preferences-panel.svelte';
	import { client } from '#lib/api/client.ts';
	import { showToast } from '#lib/toast.ts';
	import {
		queryEditorPreferences,
		removeEditorPreference,
		type EditorPreference,
		type EditorPreferences,
		type EditorStyle,
		saveEditorPreference
	} from './preferences';
	import { editorAssistantStatusOptions } from '#lib/query/editor-agent.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { assistantUnavailable } from './assistant-availability';
	import { readAssistantStream } from './assistant-stream';
	import { queryClient } from '#lib/query/client.ts';
	import { editorPreferencesQueryKeys } from '@openpost/query-catalog';
	import EmptyState from '#lib/components/empty-state.svelte';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

	let {
		workspaceId,
		projectId,
		sessionId,
		kind = 'video'
	}: {
		workspaceId: string;
		projectId: string;
		sessionId: string | null;
		kind?: 'video' | 'image';
	} = $props();

	interface ChatMessage {
		role: 'user' | 'assistant';
		content: string;
		preferences?: Array<{
			saved: EditorPreference;
			previous?: EditorPreference;
			deleted?: boolean;
		}>;
	}

	const assistantStatus = createQuery(
		() => editorAssistantStatusOptions(workspaceId, m.editor_agent_unavailable()),
		() => queryClient
	);
	let available = $derived(
		!workspaceId
			? false
			: (assistantStatus.data?.available ?? (assistantStatus.isError ? false : null))
	);
	let unavailable = $derived(
		assistantUnavailable(assistantStatus.data?.reason, assistantStatus.isError)
	);
	// Instance admins can fix a missing model themselves; everyone else is told who can.
	const adminCanConfigure = $derived(
		assistantStatus.data?.reason === 'not_configured' && Boolean($auth.user?.is_admin)
	);
	// Only Organization owners and admins can open Plan & usage.
	const canOpenPlan = $derived(
		workspaceCtx.currentWorkspace?.organization_role === 'owner' ||
			workspaceCtx.currentWorkspace?.organization_role === 'admin'
	);
	let messages = $state<ChatMessage[]>([]);
	let input = $state('');
	let busy = $state(false);
	let status = $state('');
	let preferences = $state<EditorPreferences | null>(null);
	let styleChoice = $state('match');
	let pinnedStyle = $state<EditorStyle | null>(null);
	let preferencesOpen = $state(false);
	let preferencesRevision = $state(0);
	let undoneRules = $state<string[]>([]);
	const builtinLabels = $derived<Record<string, string>>({
		'builtin:clean-demo': m.editor_agent_clean_demo(),
		'builtin:talking-head': m.editor_agent_talking_head(),
		'builtin:fast-short': m.editor_agent_fast_short(),
		'builtin:calm-explainer': m.editor_agent_calm_explainer(),
		'builtin:announcement': m.editor_agent_announcement()
	});
	const visibleStyles = $derived(
		pinnedStyle &&
			!(preferences?.styles ?? []).some(
				(style) => style.id === pinnedStyle?.id && style.version === pinnedStyle?.version
			)
			? [...(preferences?.styles ?? []), pinnedStyle]
			: (preferences?.styles ?? [])
	);
	const styleOptions = $derived([
		{ value: 'match', label: m.editor_agent_match() },
		{ value: 'auto', label: m.editor_agent_auto() },
		...visibleStyles.map((style) => ({
			value: `${style.id}@${style.version}`,
			label: builtinLabels[style.id!] ?? `${style.name} (v${style.version})`
		}))
	]);
	$effect(() => {
		const workspace = workspaceId,
			project = projectId,
			editorKind = kind;
		let active = true;
		if (workspace)
			void queryEditorPreferences(workspace, project, editorKind, '*')
				.then((result) => {
					if (active) preferences = result;
				})
				.catch((error) => {
					if (active) status = error instanceof Error ? error.message : String(error);
				});
		return () => {
			active = false;
		};
	});
	async function undoRule(rule: EditorPreference, previous?: EditorPreference, deleted = false) {
		try {
			if (deleted) await saveEditorPreference(workspaceId, rule);
			else if (previous) await saveEditorPreference(workspaceId, previous, rule.revision);
			else await removeEditorPreference(workspaceId, rule);
			undoneRules = [...undoneRules, rule.id!];
			preferencesRevision++;
		} catch (error) {
			showToast(error instanceof Error ? error.message : String(error), 'error');
		}
	}
	/* oxlint-disable anti-slop/no-runtime-typeof -- Assistant steps cross the HTTP boundary as raw tool JSON. Validate the receipt before offering a rule undo action. */
	function savedRules(
		steps: Array<{ operation: string; result: unknown }>
	): Array<{ saved: EditorPreference; previous?: EditorPreference; deleted?: boolean }> {
		return steps
			.filter(
				(step) => step.operation === 'preferences_set' || step.operation === 'preferences_remove'
			)
			.flatMap((step) => {
				if (!step.result || typeof step.result !== 'object' || !('result' in step.result))
					return [];
				const receipt = step.result.result;
				if (!receipt || typeof receipt !== 'object') return [];
				const deleted = step.operation === 'preferences_remove';
				const record =
					deleted && 'previous' in receipt
						? receipt.previous
						: 'saved' in receipt
							? receipt.saved
							: null;
				if (
					!record ||
					typeof record !== 'object' ||
					!('id' in record) ||
					!('revision' in record) ||
					!('rule' in record) ||
					typeof record.id !== 'string' ||
					typeof record.revision !== 'number'
				)
					return [];
				// SAFETY: This is the typed preference record returned by the authenticated preferences_set operation.
				return [
					{
						saved: record as EditorPreference,
						deleted,
						previous:
							'previous' in receipt && receipt.previous
								? (receipt.previous as EditorPreference)
								: undefined
					}
				];
			});
	}

	/* oxlint-enable anti-slop/no-runtime-typeof */
	let requestAbort: AbortController | null = null;
	onDestroy(() => requestAbort?.abort());
	let conversationProject = '';
	$effect(() => {
		const key = `${workspaceId}:${projectId}:${kind}`;
		if (conversationProject === key) return;
		conversationProject = key;
		requestAbort?.abort();
		requestAbort = null;
		busy = false;
		messages = [];
		input = '';
		status = '';
		pinnedStyle = null;
		styleChoice = 'match';
		undoneRules = [];
		preferencesOpen = false;
		preferences = null;
	});

	async function send(): Promise<void> {
		const prompt = input.trim();
		if (!prompt || busy || !sessionId || !workspaceId || !available) return;
		const history = messages.slice(-10).map(({ role, content }) => ({ role, content }));
		messages = [...messages, { role: 'user', content: prompt }];
		input = '';
		busy = true;
		status = m.video_editor_agent_running();
		const controller = new AbortController();
		const workspace = workspaceId;
		const project = projectId;
		const editorKind = kind;
		requestAbort = controller;
		try {
			const selectedStyle = pinnedStyle;
			const { data: stream, error } = await client.POST('/editor-agent/assistant', {
				parseAs: 'stream',
				body: {
					workspace_id: workspace,
					project_id: project,
					session_id: sessionId,
					prompt,
					history,
					style_id: selectedStyle?.id ?? styleChoice,
					style_version: selectedStyle?.version ?? 0
				},
				signal: controller.signal
			});
			if (requestAbort !== controller) return;
			if (error || !stream) throw new Error(error?.detail || m.editor_agent_unavailable());
			const result = await readAssistantStream(stream, {
				onStep: (_step, count) => {
					if (requestAbort === controller) status = m.editor_agent_steps_completed({ count });
				}
			});
			if (requestAbort !== controller) return;
			messages = [
				...messages,
				{ role: 'assistant', content: result.reply, preferences: savedRules(result.steps ?? []) }
			];
			busy = false;
			status = (result.steps ?? []).length
				? m.editor_agent_steps_completed({ count: (result.steps ?? []).length })
				: '';
			await queryClient.invalidateQueries({
				queryKey: editorPreferencesQueryKeys.workspace(workspace)
			});
			if (requestAbort !== controller) return;
			const refreshed = await queryEditorPreferences(workspace, project, editorKind, '*');
			if (requestAbort !== controller) return;
			preferences = refreshed;
			preferencesRevision++;
		} catch (error) {
			if (requestAbort !== controller) return;
			status = controller.signal.aborted
				? m.editor_agent_stopped()
				: error instanceof Error
					? error.message
					: m.editor_agent_unavailable();
		} finally {
			if (requestAbort === controller) {
				busy = false;
				requestAbort = null;
			}
		}
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
		event.preventDefault();
		void send();
	}
</script>

{#if available === false}
	<!-- Unusable: say why and what to do, without a prompt box that cannot run. -->
	<div class="flex flex-col gap-3 p-3" data-testid="hosted-editor-chat-panel" role="status">
		<EmptyState
			themeIconRole="sparkles"
			title={m.editor_agent_unavailable_title()}
			description={adminCanConfigure ? m.editor_agent_not_configured_admin() : unavailable.message}
			actionLabel={adminCanConfigure
				? m.editor_agent_open_configuration()
				: unavailable.action === 'plan' && canOpenPlan
					? m.editor_agent_view_plans()
					: unavailable.action === 'retry'
						? m.common_retry()
						: undefined}
			actionHref={adminCanConfigure
				? resolveAppPath('/settings?tab=configuration')
				: unavailable.action === 'plan' && canOpenPlan
					? resolveAppPath('/settings?tab=plan')
					: undefined}
			onAction={unavailable.action === 'retry' ? () => void assistantStatus.refetch() : undefined}
			variant="muted"
			size="sm"
			headingLevel={3}
		/>
	</div>
{:else}
	<div class="flex h-full min-h-0 flex-col" data-testid="hosted-editor-chat-panel">
		<div class="min-h-0 flex-1 overflow-y-auto">
			<div class="border-b border-border p-3">
				<div class="flex min-w-0 items-center gap-2">
					<AppSelect
						value={styleChoice}
						options={styleOptions}
						ariaLabel={m.editor_agent_style()}
						onValueChange={(value) => {
							styleChoice = value;
							pinnedStyle =
								(preferences?.styles ?? []).find(
									(style) => `${style.id}@${style.version}` === value
								) ?? null;
						}}
						disabled={busy || !workspaceId || !available}
						class="min-w-0 flex-1"
					/>
					<Button
						variant="ghost"
						size="sm"
						disabled={!workspaceId || !available}
						aria-expanded={preferencesOpen}
						onclick={() => (preferencesOpen = !preferencesOpen)}>{m.common_preferences()}</Button
					>
				</div>
				<p class="mt-1 text-xs text-muted-foreground">{m.editor_agent_style_help()}</p>
			</div>
			{#if preferencesOpen}<div>
					<PreferencesPanel
						{workspaceId}
						{projectId}
						{kind}
						revision={preferencesRevision}
						onchange={(data) => {
							preferences = data;
							if (pinnedStyle && !data.styles?.some((style) => style.id === pinnedStyle?.id)) {
								pinnedStyle = null;
								styleChoice = 'match';
							}
						}}
					/>
				</div>{/if}
			<div class="space-y-3 p-3" role="log" aria-label={m.video_editor_agent_assistant()}>
				{#if available === null}
					<p class="text-xs text-muted-foreground">{m.common_loading()}</p>
				{:else}
					<p class="text-xs text-muted-foreground">{m.editor_agent_hosted_intro()}</p>
					{#if !sessionId}<p class="text-xs text-muted-foreground">
							{m.editor_agent_connecting()}
						</p>{/if}
				{/if}
				{#each messages as message, index (index)}
					<div class="flex {message.role === 'user' ? 'justify-end' : 'justify-start'}">
						<p
							class="max-w-[85%] rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs break-words whitespace-pre-wrap"
						>
							{message.content}
						</p>
					</div>
					{#each message.preferences ?? [] as receipt (receipt.saved.id)}
						{@const rule = receipt.saved}
						<div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
							<span class="min-w-0 break-words">{rule.rule}</span>
							<Button
								size="sm"
								variant="ghost"
								disabled={undoneRules.includes(rule.id!)}
								onclick={() => void undoRule(rule, receipt.previous, receipt.deleted)}
								>{m.common_undo()}</Button
							>
						</div>
					{/each}
				{/each}
				{#if status}<p role="status" class="text-xs text-muted-foreground">{status}</p>{/if}
			</div>
		</div>
		<div class="flex shrink-0 items-end gap-2 border-t border-border p-2 sm:block sm:p-3">
			<Textarea
				bind:value={input}
				class="h-11 min-h-11 min-w-0 flex-1 sm:h-auto sm:max-h-32 sm:min-h-16"
				placeholder={m.video_editor_agent_placeholder()}
				aria-label={m.video_editor_agent_placeholder()}
				rows={3}
				disabled={!available || !sessionId || busy}
				onkeydown={handleKeydown}
			/>
			<div class="flex shrink-0 justify-end gap-2 sm:mt-2">
				{#if busy}
					<Button class="h-11 sm:h-9" variant="outline" onclick={() => requestAbort?.abort()}
						>{m.common_cancel()}</Button
					>
				{:else}
					<Button
						class="h-11 sm:h-9"
						disabled={!available || !sessionId || !input.trim()}
						onclick={() => void send()}>{m.video_editor_agent_run()}</Button
					>
				{/if}
			</div>
		</div>
	</div>
{/if}
