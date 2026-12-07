<script lang="ts">
	import { z } from 'zod';
	import { stringify } from 'safe-stable-stringify';
	import { beforeNavigate, goto } from '$app/navigation';
	import { onMount, tick, untrack } from 'svelte';

	import { createQuery } from '@tanstack/svelte-query';
	import {
		workflowRunQueryOptions,
		workflowRunSummariesQueryOptions
	} from '@openpost/query-catalog';
	import type { SocialAccount } from '@openpost/query-catalog';
	import { workflowQueryAPI } from '#lib/query/workflows.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		saveWorkflow,
		publishWorkflow,
		pauseWorkflow,
		stopWorkflowReplies,
		startRun,
		testNode,
		sampleSource,
		type Workflow,
		type Definition,
		type Step,
		type Connection,
		type WorkflowData,
		type Run
	} from './api';
	import {
		availableReferences,
		exampleSource,
		editSteps,
		findStep,
		newStep,
		runStateLabel,
		sourceLabel,
		stepDisplayName
	} from './catalog';
	import Disclosure from '#lib/components/disclosure.svelte';
	import Canvas from './canvas.svelte';
	import { duplicateStep } from './operations';
	import { recipeSteps } from './recipes';
	import SourceFields from './source-fields.svelte';
	import StepFields from './step-fields.svelte';
	import RunInspector from './run-inspector.svelte';
	import NodePicker from './node-picker.svelte';
	import DataView from './data-view.svelte';
	import BuildInspection from './build-inspection.svelte';
	import GraphPreview from './graph-preview.svelte';
	import { workflowIssues } from './validation';
	import { workflowReadiness, describeRunError } from './readiness';
	import BuildTestPreview from './build-test-preview.svelte';
	import { publicationBuilderConfigQuery } from '#lib/query/publication-builds.ts';
	import { stepFields } from './fields';
	import { connectionWouldLoop, type Port } from './graph';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { formatShortcut } from '#lib/shortcuts.ts';
	import * as Tabs from '#lib/components/ui/tabs/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { readCanvasPositions, writeCanvasPositions, type CanvasPositions } from './view-storage';
	let {
		initial,
		accounts,
		connections
	}: { initial: Workflow; accounts: SocialAccount[]; connections: Connection[] } = $props();

	type InspectorInputs = WorkflowData;
	type ParsedSample = { value: WorkflowData[string]; error: string };
	let record = $state.raw(untrack(() => initial));
	let doc = $state.raw(
		untrack(() => ({
			name: initial.name,
			description: initial.description,
			definition: structuredClone(initial.definition)
		}))
	);
	let saved = $state(untrack(() => JSON.stringify(doc)));
	let picker = $state(false),
		inspector = $state(false),
		addPort = $state<Port>('after');
	let dataTab = $state<'input' | 'configure' | 'output'>('configure');
	let selectedID = $state('source'),
		panel = $state<'configure' | 'test' | 'runs'>('configure');
	let error = $state(''),
		saveFailed = $state(false),
		busy = $state(false),
		saving = $state(false);
	let positions = $state.raw<CanvasPositions>(
		untrack(() => readCanvasPositions(initial.workspace_id, initial.id))
	);
	let layoutStored = $state(true);
	$effect(() => {
		if (workspaceCtx.currentWorkspace?.id !== initial.workspace_id) return;
		layoutStored = writeCanvasPositions(initial.workspace_id, record.id, positions);
	});
	let history = $state.raw<string[]>([]),
		future = $state.raw<string[]>([]);
	let sample = $state(
		untrack(() => JSON.stringify(exampleSource(initial.definition.source.kind), null, 2))
	);
	let sampleRejected = $state(false);
	const sourceKind = $derived(doc.definition.source.kind);
	$effect(() => {
		const kind = sourceKind;
		untrack(() => {
			sample = JSON.stringify(exampleSource(kind), null, 2);
		});
	});
	let selectedRun = $state('');
	let canvas = $state<Canvas>();
	let inspectorOrigin: HTMLElement | null = null;
	let inspectorElement = $state<HTMLDivElement | null>(null);
	let runContexts = $state.raw<Record<string, { definition: Definition; data: WorkflowData }>>({});
	let pendingSave: Promise<void> | undefined;
	const canEdit = $derived(workspaceCtx.currentWorkspace?.role === 'admin');
	const canAdmin = $derived(workspaceCtx.currentWorkspace?.role === 'admin');
	const dirty = $derived(JSON.stringify(doc) !== saved);
	// Only a matching published revision identifies the live interval; drafts may differ.
	const scheduledInterval = $derived(
		record.revision === record.published_revision && record.definition.source.kind === 'interval'
			? record.definition.source.interval_minutes
			: undefined
	);
	const noRunsHelp = $derived(
		!record.enabled
			? m.workflows_no_runs_help()
			: record.source_error
				? m.workflows_source_error()
				: scheduledInterval
					? m.workflows_no_runs_schedule_help({ minutes: scheduledInterval })
					: m.workflows_no_runs_active_help()
	);
	const step = $derived(findStep(doc.definition.steps ?? [], selectedID));
	const runQuery = createQuery(() => ({
		...workflowRunQueryOptions(workflowQueryAPI, initial.workspace_id, selectedRun),
		refetchInterval: (query) =>
			selectedRun &&
			['queued', 'running', 'waiting', 'awaiting_approval'].includes(
				query.state.data?.state ?? 'queued'
			)
				? 3000
				: false
	}));
	const inspectedRun = $derived(runQuery.data);
	const inspectedDefinition = $derived(
		panel === 'runs' && inspectedRun ? inspectedRun.definition : doc.definition
	);
	const inspectedStep = $derived(findStep(inspectedDefinition.steps ?? [], selectedID));
	const selectedResult = $derived(
		inspectedRun?.steps?.find((result) => result.step_id === selectedID)
	);
	const selectedBuildID = $derived(
		inspectedStep?.kind === 'build_draft'
			? z.string().catch('').parse(selectedResult?.output?.build_id)
			: ''
	);
	const parsedSample = $derived.by((): ParsedSample => {
		try {
			const value = JSON.parse(sample);
			// Keep the decoded value; record-schema clones omit prototype-named data keys.
			z.json().parse(value);
			return { value, error: '' };
		} catch {
			return { value: undefined, error: m.workflows_invalid_json() };
		}
	});
	const inputData = $derived.by(() => {
		const upstream = new Set(
			availableReferences(doc.definition.steps ?? [], selectedID).map(
				(reference) => reference.value.split('.')[0]
			)
		);
		const priorInputs =
			inspectedRun?.mode === 'test' ? runContexts[inspectedRun.id]?.data : undefined;
		const data: InspectorInputs = {
			...Object.fromEntries(Object.entries(priorInputs ?? {}).filter(([id]) => upstream.has(id))),
			source: panel === 'runs' ? (inspectedRun?.source ?? parsedSample.value) : parsedSample.value
		};
		for (const result of inspectedRun?.steps ?? []) {
			if (result.step_id === selectedID) break;
			if (result.state === 'succeeded') data[result.step_id] = result.output;
		}
		return data;
	});
	const outputOutdated = $derived.by(() => {
		if (panel === 'runs' || !selectedResult || !inspectedRun) return false;
		const context = runContexts[inspectedRun.id];
		if (inspectedRun.mode === 'test') {
			// Node tests snapshot one step and omit its branches; its output proves only the supplied inputs.
			const testedStep = findStep(inspectedRun.definition.steps ?? [], selectedID);
			if (!step || !testedStep) return true;
			const current = { kind: step.kind, inputs: step.inputs ?? {} };
			const tested = { kind: testedStep.kind, inputs: testedStep.inputs ?? {} };

			return (
				stringify(current) !== stringify(tested) ||
				Boolean(context && stringify(inputData) !== stringify(context.data))
			);
		}

		return (
			stringify(doc.definition) !== stringify(context?.definition ?? inspectedRun.definition) ||
			stringify(parsedSample.value) !== stringify(context?.data.source ?? inspectedRun.source)
		);
	});
	const issues = $derived(workflowIssues(doc.definition, inputData.source));
	const builderConfig = createQuery(() => publicationBuilderConfigQuery());
	const readiness = $derived(
		workflowReadiness(doc.definition, { aiAvailable: builderConfig.data?.available, accounts })
	);
	const stepReadiness = $derived(readiness.filter((item) => item.node === selectedID));
	// Readiness marks nodes on the canvas without blocking previews, which never need AI or accounts.
	const canvasIssues = $derived([
		...issues,
		...readiness.map((item) => ({ node: item.node, field: '', message: item.message }))
	]);
	const published = $derived(
		record.enabled && record.revision === record.published_revision && !dirty && !saving
	);
	const adminOnlyReason = $derived(canAdmin ? '' : m.tip_admins_only());
	// Why Publish is off, for its tooltip. Busy and saving are momentary, so they stay silent.
	const publishBlockedReason = $derived(
		!canAdmin
			? m.tip_admins_only()
			: !doc.name.trim()
				? m.tip_workflow_name_first()
				: published
					? m.workflows_no_unpublished_changes()
					: ''
	);
	let readinessConfirm = $state<'publish' | 'live' | null>(null);
	function nodeName(id: string) {
		const found = findStep(doc.definition.steps ?? [], id);
		return found ? stepDisplayName(found) : '';
	}
	const selectedError = $derived(
		selectedResult?.error ? describeRunError(selectedResult.error) : undefined
	);
	const buildTestOutput = $derived(
		inspectedStep?.kind === 'build_draft' && selectedResult?.output?.test === true
			? selectedResult.output
			: undefined
	);
	const references = $derived(
		availableReferences(doc.definition.steps ?? [], selectedID, inputData.source)
	);
	const runsQuery = createQuery(() => ({
		...workflowRunSummariesQueryOptions(workflowQueryAPI, initial.workspace_id, initial.id),
		enabled: Boolean(initial.workspace_id && panel === 'runs')
	}));
	function snapshot() {
		return JSON.stringify({ doc, positions, selectedID });
	}
	function restore(value: string) {
		const restored = JSON.parse(value);
		doc = restored.doc;
		positions = restored.positions;
		selectedID = restored.selectedID;
		if (selectedID !== 'source' && !findStep(doc.definition.steps ?? [], selectedID)) {
			selectedID = 'source';
			inspector = false;
		}
	}
	function remember(previous: string) {
		history = [...history.slice(-49), previous];
		future = [];
	}
	function change(edit: (next: typeof doc) => void) {
		if (!canEdit) return;
		const previous = snapshot();
		const next = structuredClone(doc);
		edit(next);
		if (JSON.stringify(next) === JSON.stringify(doc)) return;
		remember(previous);
		doc = next;
	}
	function moveNodes(next: typeof positions) {
		if (
			!canEdit ||
			workspaceCtx.currentWorkspace?.id !== initial.workspace_id ||
			JSON.stringify(next) === JSON.stringify(positions)
		)
			return;
		remember(snapshot());
		positions = next;
	}
	function undo() {
		if (!canEdit || !history.length) return;
		future = [...future, snapshot()];
		restore(history.at(-1)!);
		history = history.slice(0, -1);
	}
	function redo() {
		if (!canEdit || !future.length) return;
		history = [...history, snapshot()];
		restore(future.at(-1)!);
		future = future.slice(0, -1);
	}
	function shortcut(event: KeyboardEvent) {
		if (event.defaultPrevented || event.isComposing || event.altKey || !canEdit || picker) return;
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;
		const overlay = target.closest(
			'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
		);
		if (overlay && !overlay.hasAttribute('data-workflow-inspector')) return;
		if (!(event.metaKey || event.ctrlKey)) return;
		const key = event.key.toLowerCase();
		if (key === 's') {
			event.preventDefault();
			void save().catch(() => {});
			return;
		}
		// Text editors own their history, including an empty undo stack.
		if (
			panel !== 'configure' ||
			target.isContentEditable ||
			target.closest('input, textarea, select, [role="textbox"]')
		)
			return;
		if (key === 'z' || key === 'y') {
			event.preventDefault();
			if (key === 'y' || event.shiftKey) redo();
			else undo();
		}
	}
	function editStep(edit: (value: Step, siblings: Step[], index: number) => void) {
		change((next) => {
			editSteps(next.definition.steps ?? [], selectedID, edit);
		});
	}
	function add(kind: Step['kind'], branch?: 'then' | 'else') {
		insertSteps([newStep(kind)], branch);
	}
	function insertSteps(steps: Step[], branch?: 'then' | 'else') {
		const added = steps[0];
		if (!added) return;
		const kind = added.kind;
		change((next) => {
			next.definition.steps ??= [];

			if (branch)
				editSteps(next.definition.steps, selectedID, (parent) => {
					parent[branch] = [...(parent[branch] ?? []), ...steps];
				});
			else if (selectedID !== 'source')
				editSteps(next.definition.steps, selectedID, (_parent, siblings, index) => {
					siblings.splice(index + 1, 0, ...steps);
				});
			else next.definition.steps.unshift(...steps);
			const available = availableReferences(next.definition.steps, added.id);
			const previousPost = available
				.filter((item) => item.value.endsWith('.publication_id') || item.value.endsWith('.id'))
				.at(-1)?.value;
			if ((kind === 'approval' || kind === 'schedule') && previousPost) {
				added.inputs = { ...added.inputs, publication_id: { reference: previousPost } };
				if (kind === 'schedule')
					added.inputs.revision = { reference: previousPost.replace(/\.[^.]+$/, '.revision') };
			}
		});
		selectedID = added.id;
		picker = false;
		inspector = true;
		panel = 'configure';
	}
	function remove(id: string) {
		change((next) =>
			editSteps(next.definition.steps ?? [], id, (_node, siblings, index) =>
				siblings.splice(index, 1)
			)
		);
		selectedID = 'source';
		inspector = false;
	}
	function duplicate(id: string) {
		change((next) =>
			editSteps(next.definition.steps ?? [], id, (node, siblings, index) => {
				const copied = duplicateStep(node);
				siblings.splice(index + 1, 0, copied);
				selectedID = copied.id;
			})
		);
	}
	async function save(): Promise<void> {
		if (!canEdit) return;
		if (pendingSave) {
			await pendingSave;
			if (dirty) return save();
			return;
		}
		if (!dirty) return;
		const snapshot = JSON.stringify(doc);
		saving = true;
		pendingSave = (async () => {
			const next = await saveWorkflow(initial.workspace_id, initial.id, {
				...JSON.parse(snapshot),
				expected_revision: record.revision
			});
			record = next;
			saved = snapshot;
			error = '';
			saveFailed = false;
		})();
		try {
			await pendingSave;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.workflows_operation_failed();
			saveFailed = true;
			throw cause;
		} finally {
			pendingSave = undefined;
			saving = false;
		}
	}
	$effect(() => {
		if (!canEdit || !dirty || !doc.name.trim() || saveFailed) return;
		const snapshot = JSON.stringify(doc);
		const timer = setTimeout(() => {
			if (snapshot === JSON.stringify(doc)) void save().catch(() => {});
		}, 900);
		return () => clearTimeout(timer);
	});
	onMount(() =>
		workspaceCtx.registerWorkspaceSwitchGuard(async () => {
			try {
				await save();
				return !dirty && !busy;
			} catch {
				return false;
			}
		})
	);
	beforeNavigate((navigation) => {
		if (navigation.shallow && navigation.type === 'goto') return;
		if (!dirty && !saving && !busy) return;
		navigation.cancel();
		if (!navigation.willUnload && navigation.to && !busy) {
			const target = navigation.to.url;
			void save()
				.then(() => {
					if (!dirty) void goto(target);
				})
				.catch(() => {});
		}
	});
	async function reloadSaved() {
		busy = true;
		try {
			const latest = await workflowQueryAPI.get(
				initial.workspace_id,
				initial.id,
				new AbortController().signal
			);
			record = latest;
			doc = {
				name: latest.name,
				description: latest.description,
				definition: structuredClone(latest.definition)
			};
			saved = JSON.stringify(doc);
			history = [];
			future = [];
			error = '';
			saveFailed = false;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.workflows_operation_failed();
		} finally {
			busy = false;
		}
	}
	const canTestNode = $derived(
		step &&
			!['create_draft', 'approval', 'schedule', 'reply', 'wait', 'metrics'].includes(step.kind)
	);
	async function showSampleError(message: string) {
		sampleRejected = true;
		error = message;
		panel = 'test';
		inspector = true;
		await tick();
		document.getElementById('workflow-sample-json')?.focus();
	}
	async function executeNode() {
		if (!step) return;
		if (parsedSample.error) return showSampleError(parsedSample.error);
		const issue = issues.find((issue) => issue.node === step.id);
		if (issue) {
			const field = stepFields(step.kind, step.inputs).find((field) => field.key === issue.field);
			const origin = document.activeElement;
			const stepID = step.id;
			error = field ? `${field.label}: ${issue.message}` : issue.message;
			dataTab = 'configure';
			await tick();
			if (
				inspector &&
				panel === 'configure' &&
				selectedID === stepID &&
				workspaceCtx.currentWorkspace?.id === initial.workspace_id &&
				document.activeElement === origin
			)
				document.getElementById(`workflow-${issue.field}`)?.focus();
			return;
		}
		sampleRejected = false;
		busy = true;
		error = '';
		try {
			await save();
			const data = inputData;
			const definition = structuredClone($state.snapshot(doc.definition));
			const run = await testNode(initial.workspace_id, initial.id, record.revision, step.id, data);
			runContexts = { ...runContexts, [run.id]: { definition, data } };
			selectedRun = run.id;
			dataTab = 'output';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.workflows_operation_failed();
		} finally {
			busy = false;
		}
	}
	async function action(
		kind: 'publish' | 'pause' | 'stop' | 'preview' | 'live' | 'sample',
		confirmed = false
	) {
		// Field problems block first; readiness only asks once the workflow itself is valid.
		if (
			(kind === 'publish' || kind === 'live') &&
			readiness.length &&
			!issues.length &&
			!confirmed
		) {
			readinessConfirm = kind;
			return;
		}
		readinessConfirm = null;
		const parsed = z
			.instanceof(Object)
			.refine((value) => !Array.isArray(value))
			.transform((value) => Object.fromEntries(Object.entries(value)))
			.safeParse(parsedSample.value);
		if (kind === 'preview' || kind === 'live') {
			if (parsedSample.error) return showSampleError(parsedSample.error);
			if (!parsed.success) return showSampleError(m.workflows_sample_object());
			sampleRejected = false;
		}
		busy = true;
		error = '';
		try {
			await save();
			if ((kind === 'publish' || kind === 'preview' || kind === 'live') && issues.length) {
				inspector = true;
				selectedID = issues[0].node;
				panel = 'configure';
				throw new Error(
					issues.length === 1
						? m.workflows_issues_count_one()
						: m.workflows_issues_count({ count: issues.length })
				);
			}
			if (kind === 'publish')
				record = await publishWorkflow(initial.workspace_id, initial.id, record.revision);
			else if (kind === 'pause')
				record = await pauseWorkflow(initial.workspace_id, initial.id, record.revision);
			else if (kind === 'stop')
				record = await stopWorkflowReplies(initial.workspace_id, initial.id, record.revision);
			else if (kind === 'sample') {
				const items = await sampleSource(initial.workspace_id, doc.definition.source);
				if (items?.length) sample = JSON.stringify(items[0], null, 2);
				else error = m.workflows_no_source_items();
			} else if (parsed.success) {
				const definition = structuredClone($state.snapshot(doc.definition));
				const run = await startRun(
					initial.workspace_id,
					initial.id,
					record.revision,
					kind,
					parsed.data
				);
				runContexts = { ...runContexts, [run.id]: { definition, data: { source: parsed.data } } };
				selectedRun = run.id;
				inspector = false;
				panel = 'runs';
			}
		} catch (cause) {
			error =
				cause instanceof Error
					? describeRunError(cause.message).message
					: m.workflows_operation_failed();
		} finally {
			busy = false;
		}
	}
</script>

{#snippet historyButton(
	label: string,
	shortcut: string,
	disabledReason: string,
	run: () => void,
	icon: 'undo' | 'redo'
)}
	<Tip label={disabledReason || label} shortcut={disabledReason ? '' : shortcut}>
		{#snippet trigger(tipProps)}
			<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<span
				{...tipProps}
				tabindex={disabledReason ? 0 : undefined}
				aria-label={disabledReason ? `${label}: ${disabledReason}` : undefined}
				class="inline-flex"
			>
				<Button
					variant="ghost"
					size="icon-sm"
					class="[@media(pointer:coarse)]:size-11"
					disabled={disabledReason !== ''}
					onclick={run}
					aria-keyshortcuts={icon === 'undo'
						? 'Control+Z Meta+Z'
						: 'Control+Shift+Z Meta+Shift+Z Control+Y'}
					aria-label={label}><ThemeIcon role={icon} class="size-4" /></Button
				>
			</span>
		{/snippet}
	</Tip>
{/snippet}

<svelte:window onkeydown={shortcut} />
<div
	class="flex h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground"
	data-workflow-editor
>
	<header
		class="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b bg-card px-3 py-2 sm:flex sm:flex-wrap"
	>
		<Tip label={m.workflows_back()}>
			{#snippet trigger(tipProps)}
				<Button
					{...tipProps}
					variant="ghost"
					size="icon-sm"
					href="/workflows"
					aria-label={m.workflows_back()}><ThemeIcon role="arrow-left" class="size-4" /></Button
				>
			{/snippet}
		</Tip>
		<h1 class="sr-only">{doc.name || m.workflows_name()}</h1>
		<Input
			id="workflow-name"
			aria-label={m.workflows_name()}
			class="h-8 min-w-24 flex-1 border-transparent bg-transparent font-medium shadow-none sm:max-w-72"
			disabled={!canEdit}
			value={doc.name}
			maxlength={100}
			oninput={(event) => change((next) => (next.name = event.currentTarget.value))}
		/>
		{#if !inspector}<span class="shrink-0 text-xs text-muted-foreground" aria-live="polite"
				>{saving
					? m.common_saving()
					: dirty
						? m.common_unsaved_changes()
						: record.enabled && record.revision !== record.published_revision
							? m.workflows_saved_unpublished()
							: m.image_editor_saved()}</span
			>{/if}
		<div class="col-span-3 flex flex-wrap items-center justify-between gap-2 sm:contents">
			<div class="flex items-center gap-1 sm:ms-auto">
				<Tabs.Root
					value={panel === 'runs' ? 'runs' : 'editor'}
					onValueChange={(next) => {
						panel = next === 'runs' ? 'runs' : 'configure';
						inspector = false;
					}}
				>
					<Tabs.List>
						<Tabs.Trigger value="editor">{m.workflows_edit()}</Tabs.Trigger>
						<Tabs.Trigger value="runs">{m.workflows_runs()}</Tabs.Trigger>
					</Tabs.List>
				</Tabs.Root>
				{@render historyButton(
					m.common_undo(),
					formatShortcut('mod+z'),
					!history.length ? m.common_nothing_to_undo() : '',
					undo,
					'undo'
				)}
				{@render historyButton(
					m.common_redo(),
					formatShortcut('mod+shift+z'),
					!future.length ? m.common_nothing_to_redo() : '',
					redo,
					'redo'
				)}
			</div>
			<div class="flex items-center gap-2">
				{#if sourceKind === 'comment_received' || record.has_comment_replies}<Tip
						label={canAdmin ? m.workflows_comment_stop_help() : m.tip_admins_only()}
					>
						{#snippet trigger(tipProps)}
							<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
							<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
							<span {...tipProps} tabindex={!canAdmin ? 0 : undefined} class="inline-flex">
								<Button
									size="sm"
									variant="outline"
									disabled={!canAdmin || busy}
									onclick={() => action('stop')}>{m.workflows_comment_stop_all()}</Button
								>
							</span>
						{/snippet}
					</Tip>{/if}
				{#if record.enabled}<Button
						size="sm"
						variant="outline"
						disabled={!canAdmin || busy}
						onclick={() => action('pause')}>{m.workflows_pause()}</Button
					>{/if}
				<Tip label={publishBlockedReason}>
					{#snippet trigger(tipProps)}
						<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<span {...tipProps} tabindex={publishBlockedReason ? 0 : undefined} class="inline-flex">
							<Button
								size="sm"
								disabled={!!publishBlockedReason || busy || saving}
								onclick={() => action('publish')}
							>
								{record.enabled ? m.workflows_publish_changes() : m.workflows_publish()}
							</Button>
						</span>
					{/snippet}
				</Tip>
			</div>
		</div>
	</header>
	{#if record.source_error}<div class="border-b p-2">
			<InlineNotice tone="error" message={record.source_error} />
		</div>{/if}
	{#if error && !inspector}<div class="border-b p-2">
			<InlineNotice tone="error" message={error}
				>{#snippet actions()}{#if saveFailed}<Button
							size="sm"
							variant="outline"
							onclick={() => void save().catch(() => {})}>{m.workflows_retry_save()}</Button
						><Button size="sm" variant="ghost" onclick={reloadSaved}
							>{m.workflows_reload_saved()}</Button
						>{/if}{/snippet}</InlineNotice
			>
		</div>{/if}
	<main class="relative min-h-0 flex-1">
		<div class="contents" inert={inspector}>
			{#if panel === 'runs'}
				<div class="grid h-full min-h-0 grid-cols-1 md:grid-cols-[280px_minmax(0,1fr)]">
					<aside
						class="min-h-0 overflow-auto border-e bg-card p-3 {selectedRun
							? 'hidden md:block'
							: ''}"
					>
						<h2 class="sr-only">{m.workflows_runs()}</h2>
						{#if runsQuery.error}<InlineNotice
								tone="error"
								message={readQueryErrorMessage(runsQuery.error) || m.workflows_load_failed()}
								>{#snippet actions()}<Button
										variant="outline"
										size="sm"
										onclick={() => runsQuery.refetch()}>{m.common_retry()}</Button
									>{/snippet}</InlineNotice
							>{:else if runsQuery.isPending}<PageLoading
								layout="list"
								items={3}
								label={m.common_loading()}
							/>{/if}
						{#each runsQuery.data ?? [] as run}<button
								type="button"
								class="mb-2 w-full rounded-lg border p-3 text-start hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring {selectedRun ===
								run.id
									? 'border-ring'
									: ''}"
								onclick={() => (selectedRun = run.id)}
							>
								<GraphPreview definition={run.definition} {run} /><span
									class="mt-2 block text-sm font-medium">{runStateLabel(run.state)}</span
								><span class="mt-1 block text-xs text-muted-foreground">
									{run.mode === 'preview'
										? m.compose_preview()
										: run.mode === 'test'
											? m.workflows_test_node()
											: m.workflows_live()}</span
								><span class="block text-xs text-muted-foreground"
									>{m.workflows_run_revision({ revision: run.workflow_revision })}</span
								><span class="block text-xs text-muted-foreground"
									>{new Date(run.created_at).toLocaleString()}</span
								>{#if run.state === 'failed' && run.error}<span
										class="mt-1 line-clamp-2 block text-xs text-destructive"
										>{describeRunError(run.error).message}</span
									>{/if}</button
							>{/each}{#if !runsQuery.data?.length && runsQuery.isSuccess}<p
								class="text-sm leading-6 text-muted-foreground"
							>
								{noRunsHelp}
							</p>{/if}
					</aside>
					<div class="min-h-0 overflow-auto p-4">
						{#if selectedRun}
							<Button variant="ghost" size="sm" onclick={() => (selectedRun = '')}
								>{m.workflows_runs()}</Button
							>

							<div class="h-60 overflow-hidden rounded-lg border" hidden={!inspectedRun}>
								<!-- Keep the immutable run alive while its canvas is torn down after query selection changes. -->
								{#each inspectedRun ? [inspectedRun] : [] as run (run.id)}<Canvas
										definition={run.definition}
										{selectedID}
										{run}
										readonly
										onselect={(id) => {
											selectedID = id;
											inspector = true;
										}}
									/>{/each}
							</div>
							<div class="mt-4">
								<RunInspector
									workspaceID={initial.workspace_id}
									runID={selectedRun}
									{accounts}
									onrun={(id) => (selectedRun = id)}
								/>
							</div>{/if}
					</div>
				</div>
			{:else}
				<Canvas
					bind:this={canvas}
					{positions}
					onlayout={moveNodes}
					onduplicate={duplicate}
					onremove={remove}
					definition={doc.definition}
					issues={canvasIssues}
					{selectedID}
					run={inspectedRun}
					onselection={(id) => (selectedID = id)}
					readonly={!canEdit}
					onselect={(id) => {
						selectedID = id;
						inspector = true;
						picker = false;
						panel = 'configure';
					}}
					onadd={(id, port) => {
						selectedID = id;
						addPort = port;
						picker = true;
						inspector = false;
					}}
					onconnect={(source, target, port) => {
						if (target === 'source' || connectionWouldLoop(doc.definition, source, target)) return;
						const moving = findStep(doc.definition.steps ?? [], target);
						if (!moving) return;
						change((next) => {
							let moved: Step | undefined;
							editSteps(next.definition.steps ?? [], target, (step, siblings, index) => {
								moved = step;
								siblings.splice(index, 1);
							});
							if (!moved) return;
							next.definition.steps ??= [];

							if (source === 'source') next.definition.steps.unshift(moved);
							else
								editSteps(next.definition.steps, source, (step, siblings, index) => {
									if (port === 'then' || port === 'else')
										step[port] = [moved!, ...(step[port] ?? [])];
									else siblings.splice(index + 1, 0, moved!);
								});
						});
					}}
				/>
				<div
					class="absolute start-3 top-3 flex max-w-[calc(100%-76px)] flex-wrap items-center gap-2"
				>
					<Button variant="outline" size="sm" onclick={() => canvas?.organize()}>
						<ThemeIcon role="layout" class="size-4" />{m.workflows_organize()}
					</Button>

					{#if Object.keys(positions).length}
						<span
							class="max-w-sm rounded bg-background/90 px-2 py-1 text-xs text-muted-foreground"
							role="status"
							>{layoutStored
								? m.version_saved_in_browser()
								: m.workflows_layout_session_only()}</span
						>{/if}
					{#if canvasIssues.length}<Button
							variant="outline"
							size="sm"
							class="text-destructive"
							onclick={() => {
								selectedID = canvasIssues[0].node;
								inspector = true;
								panel = 'configure';
							}}
							><ProtectedIcon icon="warning" class="size-4" />{m.common_needs_attention()} · {canvasIssues.length}</Button
						>{/if}
				</div>
				<Tip label={m.workflows_add_step()} hint={adminOnlyReason}>
					{#snippet trigger(tipProps)}
						<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<span {...tipProps} tabindex={!canEdit ? 0 : undefined} class="inline-flex">
							<Button
								class="absolute end-3 top-3"
								variant="outline"
								size="icon"
								disabled={!canEdit}
								aria-label={m.workflows_add_step()}
								onclick={() => {
									picker = true;
									inspector = false;
									addPort = 'after';
								}}><ThemeIcon role="add" class="size-5" /></Button
							>
						</span>
					{/snippet}
				</Tip>
				<div
					class="absolute end-3 bottom-3 flex items-center gap-2 rounded-lg border bg-card p-2 shadow-sm"
				>
					<Button
						variant="ghost"
						size="sm"
						onclick={() => {
							panel = 'test';
							inspector = true;
						}}>{m.workflows_test_data()}</Button
					><Button
						size="sm"
						variant="outline"
						disabled={busy || saving || !canEdit}
						onclick={() => action('preview')}
					>
						<ThemeIcon role="eye" class="size-4" />{m.workflows_run_preview()}
					</Button>
				</div>
				{#if !doc.definition.steps?.length}<div
						class="pointer-events-none absolute inset-x-0 bottom-20 text-center text-sm text-muted-foreground"
					>
						{m.workflows_connect_help()}
					</div>{/if}
			{/if}
		</div>

		{#if picker}
			<NodePicker
				{sourceKind}
				onrecipe={(id) => insertSteps(recipeSteps(id), addPort === 'after' ? undefined : addPort)}
				onclose={() => (picker = false)}
				onadd={(kind) => add(kind, addPort === 'after' ? undefined : addPort)}
				onsource={(kind) => {
					change(
						(next) =>
							(next.definition.source = {
								kind,
								...(kind === 'interval' ? { interval_minutes: 1440 } : {})
							})
					);

					selectedID = 'source';
					picker = false;
					inspector = true;
					panel = 'configure';
				}}
			/>{/if}
		<Dialog.Root bind:open={inspector}>
			<Dialog.Content
				bind:ref={inspectorElement}
				data-workflow-inspector
				showCloseButton={false}
				mobileLayout="sheet"
				class="flex h-[calc(100dvh-0.75rem)] max-h-none flex-col gap-0 overflow-hidden p-0 sm:h-[min(900px,calc(100dvh-3rem))] sm:max-h-none sm:w-[calc(100vw-3rem)] sm:max-w-[1600px]"
				onOpenAutoFocus={(event) => {
					// A delayed initial focus can interrupt typing in a field the user already chose.
					event.preventDefault();
					dataTab = panel === 'runs' ? 'output' : 'configure';
					if (inspectorElement?.contains(document.activeElement)) return;
					inspectorOrigin =
						document.activeElement instanceof HTMLElement ? document.activeElement : null;
					inspectorElement
						?.querySelector<HTMLElement>(
							'input:not([disabled]), textarea:not([disabled]), button:not([disabled]), [contenteditable="true"]'
						)
						?.focus();
				}}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					(inspectorOrigin?.isConnected
						? inspectorOrigin
						: document.getElementById('workflow-name')
					)?.focus();
				}}
			>
				<Dialog.Description class="sr-only">{m.workflows_details()}</Dialog.Description>
				<header class="flex items-center gap-2 border-b bg-card px-3 py-2 sm:gap-3">
					<Dialog.Title class="sr-only"
						>{panel === 'test'
							? m.workflows_test_data()
							: selectedID === 'source'
								? sourceLabel(inspectedDefinition.source.kind)
								: inspectedStep && stepDisplayName(inspectedStep)}
					</Dialog.Title>

					<div class="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
						{#if panel === 'configure' && step && canEdit}
							<Input
								aria-label={m.workflows_step_name()}
								value={stepDisplayName(step)}
								maxlength={100}
								class="min-w-0 flex-1 border-transparent bg-transparent px-2 text-sm font-medium shadow-none hover:border-input focus-visible:border-input"
								oninput={(event) => editStep((target) => (target.name = event.currentTarget.value))}
							/>
						{:else}<span class="min-w-0 flex-1 truncate text-sm font-medium"
								>{panel === 'test'
									? m.workflows_test_data()
									: selectedID === 'source'
										? sourceLabel(inspectedDefinition.source.kind)
										: inspectedStep && stepDisplayName(inspectedStep)}
							</span>
						{/if}

						<span class="shrink-0 px-2 text-xs text-muted-foreground sm:px-0" aria-live="polite">
							{saving
								? m.common_saving()
								: dirty
									? m.common_unsaved_changes()
									: m.image_editor_saved()}
						</span>
					</div>
					<Tip
						label={adminOnlyReason ||
							(step?.kind === 'build_draft' ? m.workflows_build_test_help() : '')}
					>
						{#snippet trigger(tipProps)}
							<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
							<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
							<span {...tipProps} tabindex={adminOnlyReason ? 0 : undefined} class="inline-flex">
								<Button
									size="sm"
									variant="outline"
									disabled={busy || !!adminOnlyReason || panel === 'runs'}
									onclick={() => (canTestNode ? executeNode() : action('preview'))}
								>
									{canTestNode ? m.workflows_test_node() : m.workflows_run_preview()}
								</Button>
							</span>
						{/snippet}
					</Tip>
					<Tip label={m.workflows_close_node()}>
						{#snippet trigger(tipProps)}
							<Button
								{...tipProps}
								variant="ghost"
								size="icon-sm"
								aria-label={m.workflows_close_node()}
								onclick={() => (inspector = false)}
								><ThemeIcon role="close" class="size-4" /></Button
							>
						{/snippet}
					</Tip>
				</header>
				{#if error}<div id="workflow-inspector-error" class="border-b p-3">
						<InlineNotice tone="error" message={error} />
					</div>{/if}
				<Tabs.Root
					value={dataTab}
					onValueChange={(next) => (dataTab = next as typeof dataTab)}
					class="border-b lg:hidden"
				>
					<Tabs.List class="w-full">
						<Tabs.Trigger value="input">{m.workflows_input()}</Tabs.Trigger>
						<Tabs.Trigger value="configure">{m.workflows_configure()}</Tabs.Trigger>
						<Tabs.Trigger value="output">{m.workflows_output()}</Tabs.Trigger>
					</Tabs.List>
				</Tabs.Root>
				<div
					class="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(340px,420px)_minmax(0,1fr)]"
				>
					<div
						class="min-h-0 overflow-hidden bg-muted/20 {dataTab === 'input'
							? 'block'
							: 'hidden lg:block'}"
					>
						<DataView
							label={m.workflows_input()}
							value={inputData}
							draggable
							empty={m.workflows_input_help()}
						/>
					</div>
					<div
						class="min-h-0 overflow-y-auto border-x bg-card p-4 {dataTab === 'configure'
							? 'block'
							: 'hidden lg:block'}"
					>
						{#if panel === 'test'}<div class="space-y-4">
								<p class="text-sm leading-6 text-muted-foreground">{m.workflows_preview_help()}</p>
								<Label for="workflow-sample-json">{m.workflows_sample_json()}</Label><Textarea
									id="workflow-sample-json"
									rows={14}
									bind:value={sample}
									aria-invalid={Boolean(parsedSample.error) || sampleRejected}
									aria-describedby={sampleRejected ? 'workflow-inspector-error' : undefined}
									oninput={() => {
										error = '';
										sampleRejected = false;
									}}
								/>{#if doc.definition.source.kind !== 'manual'}<Button
										variant="outline"
										disabled={busy}
										onclick={() => action('sample')}>{m.workflows_fetch_sample()}</Button
									>{/if}<Button
									disabled={!canEdit || busy || saving}
									onclick={() => action('preview')}>{m.workflows_run_preview()}</Button
								>
								<Disclosure summary={m.workflows_live()} class="border-t pt-4">
									<p class="my-3 text-sm leading-6 text-muted-foreground">
										{m.workflows_live_help()}
									</p>
									<Button
										variant="outline"
										disabled={!canAdmin || busy || saving}
										onclick={() => action('live')}>{m.workflows_run_live()}</Button
									>
								</Disclosure>
							</div>
						{:else if panel === 'runs'}<DataView
								label={m.workflows_configure()}
								value={selectedID === 'source'
									? inspectedRun?.definition.source
									: selectedResult?.inputs}
							/>{:else}<fieldset disabled={!canEdit} class="min-w-0 space-y-5">
								{#if selectedID === 'source'}<SourceFields
										source={doc.definition.source}
										{connections}
										{accounts}
										onchange={(source) => change((next) => (next.definition.source = source))}
									/>
								{:else if step}{#each stepReadiness as item (item.message)}<InlineNotice
											tone="warning"
											message={item.message}
											>{#snippet actions()}<Button
													size="sm"
													variant="outline"
													href={item.fix.href}
													target={item.fix.external ? '_blank' : undefined}
													rel={item.fix.external ? 'noopener noreferrer' : undefined}
													>{item.fix.label}</Button
												>{/snippet}</InlineNotice
										>{/each}{#key step.id}
										<StepFields
											workspaceID={initial.workspace_id}
											{step}
											{references}
											readonly={!canEdit}
											data={inputData}
											oninputs={(inputs) =>
												editStep((target) => (target.inputs = { ...target.inputs, ...inputs }))}
											{accounts}
											{connections}
											oninput={(key, value) =>
												editStep((target) => (target.inputs = { ...target.inputs, [key]: value }))}
										/>
									{/key}

									<div class="flex flex-wrap gap-2 border-t pt-4">
										<Button
											variant="outline"
											size="sm"
											onclick={() => {
												picker = true;
												inspector = false;
												addPort = 'after';
											}}>{m.workflows_add_after()}</Button
										><Button
											variant="ghost"
											size="sm"
											onclick={() => {
												remove(selectedID);
											}}>{m.workflows_remove_step()}</Button
										>
									</div>{/if}
							</fieldset>{/if}
					</div>
					<div
						class="min-h-0 overflow-hidden bg-muted/20 {dataTab === 'output'
							? 'block'
							: 'hidden lg:block'}"
					>
						<DataView
							label={m.workflows_output()}
							caption={selectedResult && inspectedRun
								? m.workflows_run_revision({ revision: inspectedRun.workflow_revision })
								: ''}
							notice={outputOutdated ? m.workflows_output_outdated() : ''}
							empty={inspectedStep?.kind === 'wait' && !selectedResult
								? m.workflows_no_preview_output()
								: m.workflows_no_output()}
							value={selectedID === 'source'
								? inputData.source
								: selectedResult?.state === 'running'
									? undefined
									: selectedResult?.output}
							status={selectedResult ? runStateLabel(selectedResult.state) : ''}
							error={selectedError?.message ?? ''}
							fix={selectedError?.fix}
							actions={selectedBuildID && !buildTestOutput ? inspectBuildAction : undefined}
							preview={buildTestOutput ? buildTestPreview : undefined}
						/>
					</div>
				</div>
			</Dialog.Content>
		</Dialog.Root>
		<Dialog.Root
			open={readinessConfirm !== null}
			onOpenChange={(open) => {
				if (!open) readinessConfirm = null;
			}}
		>
			<Dialog.Content class="sm:max-w-md">
				<Dialog.Header>
					<Dialog.Title
						>{readinessConfirm === 'live'
							? m.workflows_ready_live_title()
							: m.workflows_ready_publish_title()}</Dialog.Title
					>
					<Dialog.Description>{m.workflows_ready_description()}</Dialog.Description>
				</Dialog.Header>
				<ul class="space-y-3">
					{#each readiness as item (`${item.node}:${item.message}`)}<li
							class="flex flex-wrap items-center justify-between gap-2 text-sm"
						>
							<span class="min-w-0"
								><span class="block font-medium">{nodeName(item.node)}</span><span
									class="block text-muted-foreground">{item.message}</span
								></span
							><Button
								size="sm"
								variant="outline"
								href={item.fix.href}
								target={item.fix.external ? '_blank' : undefined}
								rel={item.fix.external ? 'noopener noreferrer' : undefined}>{item.fix.label}</Button
							>
						</li>{/each}
				</ul>
				<Dialog.Footer>
					<Button variant="ghost" onclick={() => (readinessConfirm = null)}
						>{m.common_cancel()}</Button
					><Button
						variant="outline"
						onclick={() => readinessConfirm && action(readinessConfirm, true)}
					>
						{readinessConfirm === 'live'
							? m.workflows_ready_live_anyway()
							: m.workflows_ready_publish_anyway()}
					</Button>
				</Dialog.Footer>
			</Dialog.Content>
		</Dialog.Root>
	</main>
</div>

{#snippet buildTestPreview()}
	<BuildTestPreview output={buildTestOutput} {accounts} />
{/snippet}

{#snippet inspectBuildAction()}
	{#key `${initial.workspace_id}:${selectedBuildID}`}<BuildInspection
			workspaceID={initial.workspace_id}
			buildID={selectedBuildID}
		/>{/key}
{/snippet}
