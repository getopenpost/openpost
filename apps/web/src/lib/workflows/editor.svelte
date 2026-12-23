<script lang="ts">
	import { z } from 'zod';
	import { stringify } from 'safe-stable-stringify';
	import { beforeNavigate, goto } from '$app/navigation';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';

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
		actions,
		availableReferences,
		exampleSource,
		findStep,
		newStep,
		runModeLabel,
		runStateLabel,
		sourceLabel,
		sources,
		stepDisplayName
	} from './catalog';
	import Disclosure from '#lib/components/disclosure.svelte';
	import Canvas from './canvas.svelte';
	import { duplicateStep, locateStep } from './operations';
	import { recipeSteps } from './recipes';
	import SourceFields from './source-fields.svelte';
	import StepFields from './step-fields.svelte';
	import RunInspector from './run-inspector.svelte';
	import NodePicker from './node-picker.svelte';
	import DataView from './data-view.svelte';
	import StepData from './step-data.svelte';
	import StepPanel from './step-panel.svelte';
	import type { OpenedStep } from './reveal-step.svelte';
	import BuildInspection from './build-inspection.svelte';
	import GraphPreview from './graph-preview.svelte';
	import { workflowIssues } from './validation';
	import { workflowReadiness, describeRunError } from './readiness';
	import BuildTestPreview from './build-test-preview.svelte';
	import { publicationBuilderConfigQuery } from '#lib/query/publication-builds.ts';
	import { branchSteps, testConfiguration } from './operations';
	import RouterFields from './router-fields.svelte';
	import RouterResult from './router-result.svelte';
	import { stepFields } from './fields';
	import { connectionWouldLoop, type Port } from './graph';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Tip } from '@openpost/ui/components/tooltip';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Tabs from '@openpost/ui/components/tabs';
	import { Input } from '@openpost/ui/components/input';
	import { Switch } from '@openpost/ui/components/switch';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Label } from '@openpost/ui/components/label';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { readCanvasPositions, writeCanvasPositions, type CanvasPositions } from './view-storage';
	import { DraftSaveSession } from './draft-save-session.svelte.ts';
	let {
		initial,
		accounts,
		connections,
		startInRuns = false
	}: {
		initial: Workflow;
		accounts: SocialAccount[];
		connections: Connection[];
		/** Opens on the run history, for links that ask for it. */
		startInRuns?: boolean;
	} = $props();

	type ParsedSample = { value: WorkflowData[string]; error: string };
	let record = $state.raw(untrack(() => initial));
	function authoredDraft({ name, description, definition }: Workflow) {
		return { name, description, definition: structuredClone(definition) };
	}
	let doc = $state.raw(untrack(() => authoredDraft(initial)));
	const draftSave = new DraftSaveSession<Workflow>({
		initial: untrack(() => JSON.stringify(doc)),
		read: () => JSON.stringify(doc),
		persist: (snapshot) =>
			saveWorkflow(initial.workspace_id, initial.id, {
				...JSON.parse(snapshot),
				expected_revision: record.revision
			}),
		onSaved: (next) => {
			record = next;
			error = '';
		},
		onFailed: (cause) => {
			error = cause instanceof Error ? cause.message : m.workflows_operation_failed();
		}
	});
	onDestroy(() => draftSave.dispose());
	let picker = $state(false),
		inspector = $state(false),
		addPort = $state<Port>('after');
	let dataTab = $state<'input' | 'configure' | 'output'>('configure');
	let selectedID = $state('source'),
		panel = $state<'configure' | 'test' | 'runs'>(
			untrack(() => (startInRuns ? 'runs' : 'configure'))
		);
	let error = $state(''),
		busy = $state(false);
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
	const sourceKind = $derived(doc.definition.source.kind);
	let sample = $derived(JSON.stringify(exampleSource(sourceKind), null, 2));
	let sampleRejected = $state(false);
	let selectedRun = $state('');
	let canvas = $state<Canvas>();
	let inspectorOrigin: HTMLElement | null = null;
	let inspectorElement = $state<HTMLDivElement | null>(null);
	// Settings sit beside the canvas. Run history and steps that need room use the wide layout.
	const drawer = new MediaQuery('(max-width: 639px)');
	let expanded = $state(false);
	const wide = $derived(panel === 'runs' || expanded);
	let stepPanel = $state<HTMLElement | null>(null);
	let testDataButton = $state<HTMLElement | null>(null);
	let instantPanel = $state(false);
	let opened = $state.raw<OpenedStep>();
	let awaited = $state.raw<{ run: string; step: string }>();
	let runContexts = $state.raw<Record<string, { definition: Definition; data: WorkflowData }>>({});
	const canAdmin = $derived(workspaceCtx.currentWorkspace?.role === 'admin');
	const dirty = $derived(draftSave.dirty);
	const saving = $derived(draftSave.saving);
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
	const step = $derived(findStep(doc.definition.steps, selectedID));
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
	const inspectedStep = $derived(findStep(inspectedDefinition.steps, selectedID));
	const inspectorTitle = $derived(
		panel === 'test'
			? m.workflows_test_data()
			: selectedID === 'source'
				? sourceLabel(inspectedDefinition.source.kind)
				: inspectedStep && stepDisplayName(inspectedStep)
	);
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
		const data: WorkflowData = {
			...Object.fromEntries(Object.entries(priorInputs ?? {}).filter(([id]) => upstream.has(id))),
			source: panel === 'runs' ? (inspectedRun?.source ?? parsedSample.value) : parsedSample.value
		};
		for (const result of inspectedRun?.steps ?? []) {
			if (result.step_id === selectedID) break;
			if (result.state === 'succeeded') data[result.step_id] = result.output;
		}
		return data;
	});
	// A failed result, or the one this step was just run for, opens the data under its settings.
	const arrivedResult = $derived.by(() => {
		if (panel === 'runs' || !inspectedRun) return '';
		const key = `${inspectedRun.id}:${selectedID}`;
		if (selectedResult?.state === 'failed') return key;
		if (awaited?.run !== inspectedRun.id || awaited.step !== selectedID) return '';
		return ['queued', 'running'].includes(selectedResult?.state ?? inspectedRun.state) ? '' : key;
	});
	const outputOutdated = $derived.by(() => {
		if (panel === 'runs' || !selectedResult || !inspectedRun) return false;
		const context = runContexts[inspectedRun.id];
		if (inspectedRun.mode === 'test') {
			// Node tests snapshot one step and omit its branches; its output proves only the supplied inputs.
			const testedStep = findStep(inspectedRun.definition.steps, selectedID);
			if (!step || !testedStep) return true;
			const current = testConfiguration(step);
			const tested = testConfiguration(testedStep);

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
	// Pausing counts as one revision of its own, so only a larger gap holds unpublished edits.
	const unpublishedEdits = $derived(
		dirty || saving || record.revision - (record.published_revision ?? 0) > (record.enabled ? 0 : 1)
	);
	const adminOnlyReason = $derived(canAdmin ? '' : m.tip_admins_only());
	// Why Publish is off, for its tooltip. Busy and saving are momentary, so they stay silent.
	const publishBlockedReason = $derived(
		!canAdmin ? m.tip_admins_only() : !doc.name.trim() ? m.tip_workflow_name_first() : ''
	);
	let readinessConfirm = $state<'publish' | 'live' | null>(null);
	function nodeName(id: string) {
		const found = findStep(doc.definition.steps, id);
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
	const output = $derived({
		label: m.workflows_output(),
		caption:
			selectedResult && inspectedRun
				? m.workflows_run_revision({ revision: inspectedRun.workflow_revision })
				: '',
		notice: outputOutdated ? m.workflows_output_outdated() : '',
		empty:
			inspectedStep?.kind === 'wait' && !selectedResult
				? m.workflows_no_preview_output()
				: m.workflows_no_output(),
		value:
			selectedID === 'source'
				? inputData.source
				: selectedResult?.state === 'running'
					? undefined
					: selectedResult?.output,
		status: selectedResult ? runStateLabel(selectedResult.state) : '',
		error: selectedError?.message ?? '',
		fix: selectedError?.fix,
		actions: selectedBuildID && !buildTestOutput ? inspectBuildAction : undefined,
		preview: buildTestOutput
			? buildTestPreview
			: selectedResult?.kind === 'ai_router' && selectedResult.state === 'succeeded'
				? routerPreview
				: undefined
	});
	const saveStatus = $derived(
		saving
			? m.common_saving()
			: dirty
				? m.common_unsaved_changes()
				: record.published_revision && unpublishedEdits
					? m.workflows_saved_unpublished()
					: m.image_editor_saved()
	);
	const panelIcon = $derived.by(() => {
		if (panel === 'test') return undefined;
		if (step) return { role: actions[step.kind].icon, category: actions[step.kind].category };
		return { role: sources[sourceKind].icon, category: 'triggers' as const };
	});
	const panelKind = $derived.by(() => {
		if (panel === 'test') return '';
		if (!step) return m.workflows_trigger();
		const kind = actions[step.kind].label();
		return kind === stepDisplayName(step) ? '' : kind;
	});
	const canTestNode = $derived(
		step &&
			!['create_draft', 'approval', 'schedule', 'reply', 'wait', 'metrics'].includes(step.kind)
	);
	const needsRoom = $derived(
		step && ['code', 'http_request', 'ai_text', 'ai_decision', 'ai_router'].includes(step.kind)
	);
	const panelWidth = $derived(
		panel === 'test' ||
			(step &&
				(['create_draft', 'build_draft'].includes(step.kind) ||
					stepFields(step.kind, step.inputs).some((field) => field.multiline || field.json)))
			? 520
			: 420
	);
	const covered = $derived(inspector && !wide && !drawer.current ? panelWidth : 0);
	// The panel then carries this action itself, next to where its result appears.
	const panelRunsPreview = $derived(covered > 0 && (panel === 'test' || !canTestNode));
	const references = $derived(
		availableReferences(
			doc.definition.steps ?? [],
			selectedID,
			sourceKind === 'interval' ? { id: '', published_at: '' } : inputData.source
		)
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
		if (selectedID !== 'source' && !findStep(doc.definition.steps, selectedID)) {
			selectedID = 'source';
			leaveInspector();
		}
	}
	function remember(previous: string) {
		history = [...history.slice(-49), previous];
		future = [];
	}
	function change(edit: (next: typeof doc) => void) {
		if (!canAdmin) return;
		const previous = snapshot();
		const next = structuredClone(doc);
		edit(next);
		if (JSON.stringify(next) === JSON.stringify(doc)) return;
		remember(previous);
		doc = next;
	}
	function moveNodes(next: typeof positions) {
		if (
			!canAdmin ||
			workspaceCtx.currentWorkspace?.id !== initial.workspace_id ||
			JSON.stringify(next) === JSON.stringify(positions)
		)
			return;
		remember(snapshot());
		positions = next;
	}
	function undo() {
		if (!canAdmin || !history.length) return;
		future = [...future, snapshot()];
		restore(history.at(-1)!);
		history = history.slice(0, -1);
	}
	function redo() {
		if (!canAdmin || !future.length) return;
		history = [...history, snapshot()];
		restore(future.at(-1)!);
		future = future.slice(0, -1);
	}
	function shortcut(event: KeyboardEvent) {
		if (event.defaultPrevented || event.isComposing || event.altKey || !canAdmin || picker) return;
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
			panel === 'runs' ||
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
	function editStep(edit: (step: Step) => void) {
		change((next) => {
			const target = findStep(next.definition.steps, selectedID);
			if (target) edit(target);
		});
	}
	function configure(id: string, focus = true) {
		if (!inspector) instantPanel = focus;
		selectedID = id;
		picker = false;
		expanded = false;
		inspector = true;
		if (panel !== 'configure') panel = 'configure';
		opened = { id, animate: !focus };
		if (focus) void focusPanel();
	}
	/** A drawer takes focus by itself. */
	async function focusPanel() {
		await tick();
		if (drawer.current || !stepPanel) return;
		(
			stepPanel.querySelector<HTMLElement>(
				'[data-slot="panel-body"] :is(input, textarea, select, button, [contenteditable="true"]):not(:disabled)'
			) ?? stepPanel
		).focus({ preventScroll: true });
	}
	function openTestData() {
		instantPanel = false;
		panel = 'test';
		expanded = false;
		inspector = true;
		void focusPanel();
	}
	function returnFocus() {
		const origin =
			panel === 'test'
				? testDataButton
				: document.querySelector<HTMLElement>(
						`.svelte-flow__node[data-id="${CSS.escape(selectedID)}"] button`
					);
		(origin ?? document.getElementById('workflow-name'))?.focus({ preventScroll: true });
	}
	function closeInspector(instant = false) {
		const active = document.activeElement;
		const held = !active || active === document.body || stepPanel?.contains(active);
		instantPanel = instant;
		inspector = false;
		if (held && !drawer.current) void tick().then(returnFocus);
	}
	/** Its step went away or another surface takes over, so there is nothing to slide out. */
	function leaveInspector() {
		instantPanel = true;
		inspector = false;
	}
	async function collapse() {
		instantPanel = true;
		expanded = false;
		await tick();
		stepPanel?.querySelector<HTMLElement>('[data-expand-step]')?.focus();
	}
	const FLOATING =
		'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-popover-content]';
	let floatingOnEscape = false;
	function escapeFromCanvas(event: KeyboardEvent) {
		if (event.key !== 'Escape') return;
		floatingOnEscape = document.querySelector(FLOATING) !== null;
		if (!covered || floatingOnEscape || event.isComposing) return;
		// The canvas would drop its selection on Escape, and the step should keep it.
		if (event.target instanceof Element && event.target.closest('.workflow-canvas')) {
			event.preventDefault();
			event.stopPropagation();
			closeInspector(true);
		}
	}
	function escapeFromPanel(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
		if (!covered || floatingOnEscape) return;
		if (event.target === document.body || stepPanel?.contains(event.target as Node))
			closeInspector(true);
	}
	function openPicker(id: string, port: Port) {
		selectedID = id;
		addPort = port;
		picker = true;
		leaveInspector();
	}
	function insertSteps(steps: Step[]) {
		const added = steps[0];
		if (!added) return;
		const kind = added.kind;
		change((next) => {
			next.definition.steps ??= [];
			if (selectedID === 'source') next.definition.steps.unshift(...steps);
			else {
				const parent = locateStep(next.definition.steps, selectedID);
				if (!parent) return;
				if (addPort === 'after') parent.siblings.splice(parent.index + 1, 0, ...steps);
				else branchSteps(parent.step, addPort).push(...steps);
			}
			if (kind !== 'approval' && kind !== 'schedule') return;
			const available = availableReferences(next.definition.steps, added.id);
			const previousPost = available
				.filter((item) => item.value.endsWith('.publication_id') || item.value.endsWith('.id'))
				.at(-1)?.value;
			if (previousPost) {
				added.inputs = { ...added.inputs, publication_id: { reference: previousPost } };
				if (kind === 'schedule')
					added.inputs.revision = { reference: previousPost.replace(/\.[^.]+$/, '.revision') };
			}
		});
		configure(added.id);
	}
	function remove(id: string) {
		change((next) => {
			const target = locateStep(next.definition.steps, id);
			if (target) target.siblings.splice(target.index, 1);
		});
		selectedID = 'source';
		leaveInspector();
	}
	function duplicate(id: string) {
		change((next) => {
			const target = locateStep(next.definition.steps, id);
			if (!target) return;
			const copied = duplicateStep(target.step);
			target.siblings.splice(target.index + 1, 0, copied);
			selectedID = copied.id;
		});
	}
	function connect(source: string, target: string, port: Port) {
		if (target === 'source' || connectionWouldLoop(doc.definition, source, target)) return;
		change(({ definition }) => {
			const moving = locateStep(definition.steps, target);
			if (!moving) return;
			moving.siblings.splice(moving.index, 1);
			if (source === 'source') return definition.steps?.unshift(moving.step);
			const parent = locateStep(definition.steps, source);
			if (!parent) {
				moving.siblings.splice(moving.index, 0, moving.step);
				return;
			}
			if (port === 'after') parent.siblings.splice(parent.index + 1, 0, moving.step);
			else branchSteps(parent.step, port).unshift(moving.step);
		});
	}
	async function save(): Promise<void> {
		if (canAdmin) await draftSave.flush();
	}
	$effect(() => {
		if (!canAdmin || !doc.name.trim()) return;
		return draftSave.schedule();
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
			doc = authoredDraft(latest);
			draftSave.reset(JSON.stringify(doc));
			history = [];
			future = [];
			error = '';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.workflows_operation_failed();
		} finally {
			busy = false;
		}
	}
	async function showSampleError(message: string) {
		sampleRejected = true;
		error = message;
		if (!inspector) instantPanel = true;
		panel = 'test';
		expanded = false;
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
			awaited = { run: run.id, step: step.id };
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
				configure(issues[0].node);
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
				if (kind === 'preview' && inspector && panel === 'configure') {
					awaited = { run: run.id, step: selectedID };
					return;
				}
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

{#snippet guardedAction(
	label: string,
	reason: string,
	run: () => void,
	variant: 'default' | 'outline',
	pending: boolean
)}
	<Tip label={reason}>
		{#snippet trigger(tipProps)}
			<!-- Disabled buttons get no pointer events, so the wrapper carries the tooltip. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<span {...tipProps} tabindex={reason ? 0 : undefined} class="inline-flex">
				<Button size="sm" {variant} disabled={!!reason || pending} onclick={run}>{label}</Button>
			</span>
		{/snippet}
	</Tip>
{/snippet}

{#snippet errorNotice()}
	<div id="workflow-inspector-error" class="border-b p-2">
		<InlineNotice tone="error" message={error}
			>{#snippet actions()}{#if draftSave.failed}<Button
						size="sm"
						variant="outline"
						onclick={() => void save().catch(() => {})}>{m.workflows_retry_save()}</Button
					><Button size="sm" variant="ghost" onclick={reloadSaved}
						>{m.workflows_reload_saved()}</Button
					>{/if}{/snippet}</InlineNotice
		>
	</div>
{/snippet}

{#snippet runStep()}
	{@render guardedAction(
		canTestNode ? m.workflows_test_node() : m.workflows_run_preview(),
		adminOnlyReason,
		() => (canTestNode ? executeNode() : action('preview')),
		'outline',
		busy
	)}
{/snippet}

{#snippet historyButton(label: string, disabled: boolean, run: () => void, icon: 'undo' | 'redo')}
	<Button
		variant="ghost"
		size="icon-sm"
		class="[@media(pointer:coarse)]:size-11"
		{disabled}
		onclick={run}
		aria-keyshortcuts={icon === 'undo'
			? 'Control+Z Meta+Z'
			: 'Control+Shift+Z Meta+Shift+Z Control+Y'}
		aria-label={label}><ThemeIcon role={icon} class="size-4" /></Button
	>
{/snippet}

<svelte:window
	onkeydowncapture={escapeFromCanvas}
	onkeydown={(event) => {
		shortcut(event);
		escapeFromPanel(event);
	}}
/>
<div
	class="flex h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground"
	data-workflow-editor
>
	<header
		class="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b bg-card px-3 py-2 sm:flex sm:flex-wrap"
	>
		<Button variant="ghost" size="icon-sm" href="/workflows" aria-label={m.workflows_back()}
			><ThemeIcon role="arrow-left" class="size-4" /></Button
		>
		<h1 class="sr-only">{doc.name || m.workflows_name()}</h1>
		<Input
			id="workflow-name"
			aria-label={m.workflows_name()}
			class="h-8 min-w-24 flex-1 border-transparent bg-transparent font-medium shadow-none sm:max-w-72"
			disabled={!canAdmin}
			value={doc.name}
			maxlength={100}
			oninput={(event) => change((next) => (next.name = event.currentTarget.value))}
		/>
		{#if !inspector}<span class="shrink-0 text-xs text-muted-foreground" aria-live="polite"
				>{saveStatus}</span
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
				{@render historyButton(m.common_undo(), !history.length, undo, 'undo')}
				{@render historyButton(m.common_redo(), !future.length, redo, 'redo')}
			</div>
			<div class="flex flex-wrap items-center gap-2">
				{#if sourceKind === 'comment_received' || record.has_comment_replies}
					{@render guardedAction(
						m.workflows_comment_stop_all(),
						adminOnlyReason,
						() => action('stop'),
						'outline',
						busy
					)}
				{/if}
				{#if record.published_revision}
					<Tip label={adminOnlyReason}>
						{#snippet trigger(tipProps)}
							<label
								{...tipProps}
								class="flex min-h-8 items-center gap-2 px-1 text-sm [@media(pointer:coarse)]:min-h-11"
							>
								<Switch
									disabled={!canAdmin || busy}
									aria-label={m.workflows_active()}
									bind:checked={() => record.enabled, (on) => void action(on ? 'publish' : 'pause')}
								/>
								<span class={record.enabled ? '' : 'text-muted-foreground'} aria-hidden="true"
									>{record.enabled ? m.workflows_active() : m.workflows_paused()}</span
								>
							</label>
						{/snippet}
					</Tip>
				{/if}
				{#if !record.published_revision || unpublishedEdits}
					{@render guardedAction(
						record.published_revision ? m.workflows_publish_changes() : m.workflows_publish(),
						publishBlockedReason,
						() => action('publish'),
						'default',
						busy || saving
					)}
				{/if}
			</div>
		</div>
	</header>
	{#if record.source_error}<div class="border-b p-2">
			<InlineNotice tone="error" message={record.source_error} />
		</div>{/if}
	{#if error && !inspector}{@render errorNotice()}{/if}
	<main class="relative min-h-0 flex-1">
		<div class="contents" inert={inspector && wide}>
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
								><span class="mt-1 flex flex-wrap gap-x-1 text-xs text-muted-foreground">
									<span>{runModeLabel(run.mode)}</span>
									<span>·</span>
									<span>{m.workflows_run_revision({ revision: run.workflow_revision })}</span>
								</span><span class="block text-xs text-muted-foreground"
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
											dataTab = 'output';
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
					readonly={!canAdmin}
					onselect={configure}
					onbackground={() => covered && closeInspector()}
					{covered}
					{opened}
					onadd={openPicker}
					onconnect={connect}
				/>
				<div
					class="absolute start-3 top-3 flex max-w-[calc(100%-76px-var(--covered))] flex-wrap items-center gap-2"
					style:--covered={`${covered}px`}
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
							onclick={() => configure(canvasIssues[0].node)}
							><ProtectedIcon icon="warning" class="size-4" />{m.common_needs_attention()} · {canvasIssues.length}</Button
						>{/if}
				</div>
				<Tip label={adminOnlyReason}>
					{#snippet trigger(tipProps)}
						<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<span {...tipProps} tabindex={!canAdmin ? 0 : undefined} class="inline-flex">
							<Button
								class="absolute end-3 top-3"
								style={`margin-inline-end:${covered}px`}
								variant="outline"
								size="icon"
								disabled={!canAdmin}
								aria-label={m.workflows_add_step()}
								onclick={() => openPicker(selectedID, 'after')}
								><ThemeIcon role="add" class="size-5" /></Button
							>
						</span>
					{/snippet}
				</Tip>
				<div
					class="absolute end-3 bottom-3 flex items-center gap-2 rounded-lg border bg-card p-2 shadow-sm {covered
						? 'max-lg:hidden'
						: ''}"
					style:margin-inline-end={`${covered}px`}
				>
					<Button bind:ref={testDataButton} variant="ghost" size="sm" onclick={openTestData}
						>{m.workflows_test_data()}</Button
					>{#if !panelRunsPreview}<Button
							size="sm"
							variant="outline"
							disabled={busy || saving || !canAdmin}
							onclick={() => action('preview')}
						>
							<ThemeIcon role="eye" class="size-4" />{m.workflows_run_preview()}
						</Button>{/if}
				</div>
				{#if !doc.definition.steps?.length}<div
						class="pointer-events-none absolute inset-x-0 bottom-20 text-center text-sm text-muted-foreground"
					>
						{m.workflows_connect_help()}
					</div>{/if}
				<StepPanel
					bind:element={stepPanel}
					open={inspector && !expanded}
					drawer={drawer.current}
					width={panelWidth}
					instant={instantPanel}
					title={inspectorTitle ?? ''}
					icon={panelIcon}
					kind={panelKind}
					status={saveStatus}
					onrename={panel === 'configure' && step && canAdmin
						? (name) => editStep((target) => (target.name = name))
						: undefined}
					onclose={() => closeInspector()}
					onclosed={() => !picker && !expanded && returnFocus()}
					onexpand={panel === 'configure' && needsRoom && !drawer.current
						? () => (expanded = true)
						: undefined}
					menu={panel === 'configure' && step && canAdmin ? stepMenu : undefined}
					notice={error ? errorNotice : undefined}
					children={stepSettings}
				>
					{#snippet data()}<StepData
							input={selectedID === 'source' ? undefined : inputData}
							{output}
							failed={selectedResult?.state === 'failed'}
							arrived={arrivedResult}
							action={panel === 'configure' || canTestNode ? runStep : undefined}
						/>{/snippet}
				</StepPanel>
			{/if}
		</div>

		{#if picker}
			<NodePicker
				{sourceKind}
				onrecipe={(id) => insertSteps(recipeSteps(id))}
				onclose={() => (picker = false)}
				onadd={(kind) => insertSteps([newStep(kind, sourceKind)])}
				onsource={(kind) => {
					change(
						(next) =>
							(next.definition.source = {
								kind,
								...(kind === 'interval' ? { interval_minutes: 1440 } : {})
							})
					);

					configure('source');
				}}
			/>{/if}
		<Dialog.Root
			open={inspector && wide}
			onOpenChange={(open) => {
				if (open) return;
				if (expanded) void collapse();
				else inspector = false;
			}}
		>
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
					if (panel !== 'runs') return;
					(inspectorOrigin?.isConnected
						? inspectorOrigin
						: document.getElementById('workflow-name')
					)?.focus();
				}}
			>
				<Dialog.Description class="sr-only">{m.workflows_details()}</Dialog.Description>
				<header class="flex items-center gap-2 border-b bg-card px-3 py-2 sm:gap-3">
					<Dialog.Title class="sr-only">{inspectorTitle}</Dialog.Title>

					<div class="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
						{#if panel === 'configure' && step && canAdmin}
							<Input
								aria-label={m.workflows_step_name()}
								value={stepDisplayName(step)}
								maxlength={100}
								class="min-w-0 flex-1 border-transparent bg-transparent px-2 text-sm font-medium shadow-none hover:border-input focus-visible:border-input"
								oninput={(event) => editStep((target) => (target.name = event.currentTarget.value))}
							/>
						{:else}<span class="min-w-0 flex-1 truncate text-sm font-medium"
								>{inspectorTitle}
							</span>
						{/if}

						{#if panel !== 'runs'}<span
								class="shrink-0 px-2 text-xs text-muted-foreground sm:px-0"
								aria-live="polite">{saveStatus}</span
							>{/if}
					</div>
					{#if panel === 'configure'}{@render runStep()}{/if}
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={expanded ? m.workflows_collapse_step() : m.workflows_close_node()}
						onclick={() => (expanded ? void collapse() : (inspector = false))}
						>{#if expanded}<ProtectedIcon
								icon="editor-exit-fullscreen"
								class="size-4"
							/>{:else}<ThemeIcon role="close" class="size-4" />{/if}</Button
					>
				</header>
				{#if error}{@render errorNotice()}{/if}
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
						{#if panel === 'runs'}<DataView
								label={m.workflows_configure()}
								value={selectedID === 'source'
									? inspectedRun?.definition.source
									: selectedResult?.inputs}
							/>{:else}{@render stepSettings()}{/if}
					</div>
					<div
						class="min-h-0 overflow-hidden bg-muted/20 {dataTab === 'output'
							? 'block'
							: 'hidden lg:block'}"
					>
						<DataView {...output} />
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

{#snippet routerPreview()}
	{#if selectedResult}<RouterResult
			step={inspectedRun && findStep(inspectedRun.definition.steps, selectedID)}
			output={selectedResult.output}
		/>{/if}
{/snippet}
{#snippet buildTestPreview()}
	<BuildTestPreview output={buildTestOutput} {accounts} />
{/snippet}

{#snippet inspectBuildAction()}
	{#key `${initial.workspace_id}:${selectedBuildID}`}<BuildInspection
			workspaceID={initial.workspace_id}
			buildID={selectedBuildID}
		/>{/key}
{/snippet}

{#snippet stepSettings()}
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
			/>
			<div class="flex flex-wrap gap-2">
				{#if doc.definition.source.kind !== 'manual'}<Button
						variant="outline"
						disabled={busy}
						onclick={() => action('sample')}>{m.workflows_fetch_sample()}</Button
					>{/if}<Button disabled={!canAdmin || busy || saving} onclick={() => action('preview')}
					>{m.workflows_run_preview()}</Button
				>
			</div>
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
	{:else}<fieldset disabled={!canAdmin} class="min-w-0 space-y-5">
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
								rel={item.fix.external ? 'noopener noreferrer' : undefined}>{item.fix.label}</Button
							>{/snippet}</InlineNotice
					>{/each}{#key step.id}
					<StepFields
						workspaceID={initial.workspace_id}
						{step}
						{references}
						readonly={!canAdmin}
						data={inputData}
						oninputs={(inputs) =>
							editStep((target) => (target.inputs = { ...target.inputs, ...inputs }))}
						{accounts}
						{connections}
					/>
					{#if step.kind === 'ai_router'}<RouterFields
							{step}
							comment={doc.definition.source.kind === 'comment_received'}
							onchange={editStep}
						/>{/if}
				{/key}{/if}
		</fieldset>{/if}
{/snippet}

{#snippet stepMenu()}
	<DropdownMenu.Item onSelect={() => openPicker(selectedID, 'after')}
		><ThemeIcon role="add" class="size-4" />{m.workflows_add_after()}</DropdownMenu.Item
	>
	<DropdownMenu.Item onSelect={() => duplicate(selectedID)}
		><ThemeIcon role="copy" class="size-4" />{m.common_duplicate()}</DropdownMenu.Item
	>
	<DropdownMenu.Separator />
	<DropdownMenu.Item variant="destructive" onSelect={() => remove(selectedID)}
		><ThemeIcon role="delete" class="size-4" />{m.workflows_remove_step()}</DropdownMenu.Item
	>
{/snippet}
