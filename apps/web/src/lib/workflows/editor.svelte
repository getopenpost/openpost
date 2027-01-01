<script lang="ts">
	import { z } from 'zod';
	import { beforeNavigate, goto } from '$app/navigation';
	import { onDestroy, onMount, tick, untrack, type Snippet } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		workflowRunQueryOptions,
		workflowRunSummariesQueryOptions
	} from '@openpost/query-catalog';
	import type { SocialAccount } from '@openpost/query-catalog';
	import { workflowQueryAPI } from '#lib/query/workflows.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ApiProblem, isAbortError, toUserMessage, UserFacingError } from '#lib/errors.ts';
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
	import Canvas from './canvas.svelte';
	import { duplicateStep, locateStep } from './operations';
	import { recipeSteps } from './recipes';
	import SourceFields from './source-fields.svelte';
	import StepFields from './step-fields.svelte';
	import RunInspector from './run-inspector.svelte';
	import NodePicker from './node-picker.svelte';
	import DataView, { type DataGroup } from './data-view.svelte';
	import StepWorkspace, { type StepPane } from './step-workspace.svelte';
	import TestData from './test-data.svelte';
	import { formatDuration, formatStepTime } from './run-facts';
	import { lastSource, readLastRuns } from './last-results';
	import { provideVariableFields, VariableFields } from './variable-fields.svelte.ts';
	import { referenceParts, referenceTokens } from './reference-path';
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
	import { connectionWouldLoop, neighbours, type Port } from './graph';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { ownPath } from '#lib/leave-app.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Tip } from '@openpost/ui/components/tooltip';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Tabs from '@openpost/ui/components/tabs';
	import { Input } from '@openpost/ui/components/input';
	import { Switch } from '@openpost/ui/components/switch';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { readCanvasPositions, writeCanvasPositions, type CanvasPositions } from './view-storage';
	import { DraftSaveSession } from './draft-save-session.svelte.ts';
	import { formatDateTime } from '#lib/relative-time.ts';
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
	type AuthoredDraft = ReturnType<typeof authoredDraft>;
	type HistoryEntry = {
		doc: AuthoredDraft;
		positions: CanvasPositions;
		selectedID: string;
	};
	function isPlainObject(value: unknown): value is object {
		return typeof value === 'object' && value !== null && !Array.isArray(value);
	}
	function isEqualArray(a: readonly unknown[], b: readonly unknown[]): boolean {
		if (a.length !== b.length) return false;
		return a.every((item, index) => isEqualValue(item, b[index]));
	}
	function isEqualObject(a: unknown, b: unknown): boolean {
		if (!isPlainObject(a) || !isPlainObject(b)) return false;
		const aEntries = Object.entries(a).filter(([, value]) => value !== undefined);
		const bMap = new Map(Object.entries(b).filter(([, value]) => value !== undefined));
		if (aEntries.length !== bMap.size) return false;
		return aEntries.every(([key, value]) => bMap.has(key) && isEqualValue(value, bMap.get(key)));
	}
	function isEqualValue(a: unknown, b: unknown): boolean {
		if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
		if (Array.isArray(a) || Array.isArray(b)) {
			return Array.isArray(a) && Array.isArray(b) && isEqualArray(a, b);
		}
		return isEqualObject(a, b);
	}
	function clonePositions(value: CanvasPositions): CanvasPositions {
		const copy: CanvasPositions = {};
		for (const [id, point] of Object.entries(value)) {
			copy[id] = { x: point.x, y: point.y };
		}
		return copy;
	}
	function positionsEqual(a: CanvasPositions, b: CanvasPositions): boolean {
		if (a === b) return true;
		const aKeys = Object.keys(a);
		const bKeys = Object.keys(b);
		if (aKeys.length !== bKeys.length) return false;
		for (const key of aKeys) {
			const aPos = a[key];
			const bPos = b[key];
			if (!bPos || aPos.x !== bPos.x || aPos.y !== bPos.y) return false;
		}
		return true;
	}
	const initialDoc = untrack(() => authoredDraft(initial));
	let doc = $state.raw<AuthoredDraft>(initialDoc);
	let savedDoc = $state.raw<AuthoredDraft>(initialDoc);
	let savedToken = '0';
	let docTokenSeq = 0;
	const tokenByDoc = new WeakMap<AuthoredDraft, string>();
	tokenByDoc.set(initialDoc, savedToken);
	let cachedTokenDoc: AuthoredDraft | undefined;
	let cachedTokenBaseline: AuthoredDraft | undefined;
	let cachedTokenSaved = '';
	let cachedTokenValue = '';
	let lastPersisted: { token: string; draft: AuthoredDraft } | undefined;
	function readDraftToken(): string {
		const current = doc;
		const baseline = savedDoc;
		if (
			current === cachedTokenDoc &&
			baseline === cachedTokenBaseline &&
			savedToken === cachedTokenSaved
		) {
			return cachedTokenValue;
		}
		let token: string;
		if (current === baseline || isEqualValue(current, baseline)) {
			token = savedToken;
		} else {
			let existing = tokenByDoc.get(current);
			if (!existing) {
				existing = String(++docTokenSeq);
				tokenByDoc.set(current, existing);
			}
			token = existing;
		}
		cachedTokenDoc = current;
		cachedTokenBaseline = baseline;
		cachedTokenSaved = savedToken;
		cachedTokenValue = token;
		return token;
	}
	const draftSave = new DraftSaveSession<Workflow>({
		initial: savedToken,
		read: readDraftToken,
		persist: (snapshot) => {
			const draft = doc;
			lastPersisted = { token: snapshot, draft };
			return saveWorkflow(initial.workspace_id, initial.id, {
				...draft,
				expected_revision: record.revision
			});
		},
		onSaved: (next, snapshot) => {
			if (lastPersisted?.token === snapshot) savedDoc = lastPersisted.draft;
			savedToken = snapshot;
			record = next;
			error = '';
		},
		onFailed: (cause) => {
			if (!isAbortError(cause)) error = toUserMessage(cause, m.workflows_operation_failed());
		}
	});
	const lifetime = new AbortController();
	onDestroy(() => {
		lifetime.abort();
		draftSave.dispose();
	});
	let picker = $state(false),
		inspector = $state(false),
		addPort = $state<Port>('after');
	let pane = $state<StepPane>('settings');
	let selectedID = $state('source'),
		panel = $state<'configure' | 'runs'>(untrack(() => (startInRuns ? 'runs' : 'configure')));
	/** The earlier step an error asks to test first. */
	let untested = $state('');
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
	let history = $state.raw<HistoryEntry[]>([]),
		future = $state.raw<HistoryEntry[]>([]);
	const sourceKind = $derived(doc.definition.source.kind);
	let sample = $derived(JSON.stringify(exampleSource(sourceKind), null, 2));
	let sampleRejected = $state(false);
	let selectedRun = $state('');
	let canvas = $state<Canvas>();
	let workspaceElement = $state<HTMLElement | null>(null);
	/** Where the focus goes when a step opens. */
	let landing: 'step' | 'field' | 'sample' = 'step';
	let returnTo: HTMLElement | null = null;
	let awaited = $state.raw<{ run: string; step: string }>();
	let runContexts = $state.raw<Record<string, { definition: Definition; data: WorkflowData }>>({});
	/** Values and settings are never side by side to drag between here. */
	const tapping = new MediaQuery('(max-width: 639px), (pointer: coarse)');
	const variables = new VariableFields();
	variables.reveal = () => (pane = 'settings');
	provideVariableFields(variables);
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
				? // Someone is looking at the step they just ran.
					awaited?.run === selectedRun
					? 600
					: 3000
				: false
	}));
	const inspectedRun = $derived(runQuery.data);
	const inspectedDefinition = $derived(
		panel === 'runs' && inspectedRun ? inspectedRun.definition : doc.definition
	);
	const inspectedStep = $derived(findStep(inspectedDefinition.steps, selectedID));
	const inspectorTitle = $derived(
		selectedID === 'source'
			? sourceLabel(inspectedDefinition.source.kind)
			: inspectedStep && stepDisplayName(inspectedStep)
	);
	type StepResult = { run: Run; result: NonNullable<Run['steps']>[number] };
	/** The last result of every step, so testing one step keeps what the others gave. */
	type StepResults = Record<string, StepResult>;
	let results = $state.raw<StepResults>({});
	function withResults(run: Run, known: StepResults): StepResults {
		// A test covers one step. A preview or live run replaces the whole picture.
		const next = new Map(run.mode === 'test' ? Object.entries(known) : []);
		for (const result of run.steps ?? []) next.set(result.step_id, { run, result });
		return Object.fromEntries(next);
	}
	$effect(() => {
		const run = inspectedRun;
		if (run) untrack(() => (results = withResults(run, results)));
	});
	// Steps open with what they gave last time, so there are real values to work with at once.
	onMount(async () => {
		const example = sample;
		const runs = await readLastRuns(initial.workspace_id, initial.id).catch(() => []);
		// Whatever was run or typed in the meantime is newer.
		if (lifetime.signal.aborted || selectedRun || sample !== example) return;
		results = runs.reduce((known, run) => withResults(run, known), results);
		const source = lastSource(runs.toReversed(), sourceKind);
		if (source) sample = JSON.stringify(source, null, 2);
	});
	const shownResult = $derived.by((): StepResult | undefined => {
		if (panel !== 'runs') return results[selectedID];
		const result = inspectedRun?.steps?.find((item) => item.step_id === selectedID);
		return inspectedRun && result && { run: inspectedRun, result };
	});
	const selectedResult = $derived(shownResult?.result);
	const resultRun = $derived(shownResult?.run);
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
	/** The trigger and earlier steps whose values this step may use, in order. */
	const upstream = $derived([
		...new Set(
			availableReferences(inspectedDefinition.steps ?? [], selectedID).map(
				(reference) => referenceParts(reference.value)?.[0] ?? reference.value
			)
		)
	]);
	const inputData = $derived.by(() => {
		const data: WorkflowData = {
			source: panel === 'runs' ? (inspectedRun?.source ?? parsedSample.value) : parsedSample.value
		};
		for (const id of upstream) {
			const earlier =
				panel === 'runs'
					? inspectedRun?.steps?.find((item) => item.step_id === id)
					: results[id]?.result;
			if (earlier?.state === 'succeeded') data[id] = earlier.output;
		}
		return data;
	});
	/** The step was just run and its result is on the way. */
	const resultPending = $derived(
		panel !== 'runs' &&
			awaited?.step === selectedID &&
			awaited.run === selectedRun &&
			['queued', 'running'].includes(
				(inspectedRun?.steps?.find((item) => item.step_id === selectedID) ?? inspectedRun)?.state ??
					'queued'
			)
	);
	const outputOutdated = $derived.by(() => {
		if (panel === 'runs' || !selectedResult || !resultRun) return false;
		const context = runContexts[resultRun.id];
		if (resultRun.mode === 'test') {
			// Node tests snapshot one step and omit its branches; its output proves only the supplied inputs.
			const testedStep = findStep(resultRun.definition.steps, selectedID);
			if (!step || !testedStep) return true;
			const current = testConfiguration(step);
			const tested = testConfiguration(testedStep);

			return (
				!isEqualValue(current, tested) || Boolean(context && !isEqualValue(inputData, context.data))
			);
		}

		return (
			!isEqualValue(doc.definition, context?.definition ?? resultRun.definition) ||
			!isEqualValue(parsedSample.value, context?.data.source ?? resultRun.source)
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
	const untestedNotice = $derived(
		untested !== '' && error === m.workflows_test_first({ step: nodeName(untested) })
	);
	const selectedError = $derived(
		selectedResult?.error ? describeRunError(selectedResult.error) : undefined
	);
	const buildTestOutput = $derived(
		inspectedStep?.kind === 'build_draft' && selectedResult?.output?.test === true
			? selectedResult.output
			: undefined
	);
	const canTestNode = $derived(
		step &&
			!['create_draft', 'approval', 'schedule', 'reply', 'wait', 'metrics'].includes(step.kind)
	);
	/** Why there is nothing to show yet. */
	const outputEmpty = $derived.by(() => {
		if (resultPending) return '';
		if (panel === 'runs' || awaited?.step !== selectedID || inspectedRun?.mode !== 'preview')
			return canTestNode || panel === 'runs'
				? m.workflows_no_output()
				: m.workflows_no_preview_output();
		const stopped = inspectedRun.steps?.find((item) => item.state === 'failed');
		const stoppedAt = stopped && nodeName(stopped.step_id);
		return stoppedAt
			? m.workflows_stopped_at({ step: stoppedAt })
			: m.workflows_preview_not_reached();
	});
	const outputCaption = $derived(
		selectedResult && resultRun && !resultPending
			? [
					formatStepTime(selectedResult.completed_at),
					formatDuration(selectedResult),
					m.workflows_run_revision({ revision: resultRun.workflow_revision })
				]
					.filter(Boolean)
					.join(' · ')
			: ''
	);
	const output = $derived({
		label: m.workflows_output(),
		caption: outputCaption,
		notice: outputOutdated && !resultPending ? m.workflows_output_outdated() : '',
		empty: outputEmpty,
		value:
			selectedID === 'source'
				? inputData.source
				: selectedResult?.state === 'running' || selectedResult?.state === 'failed'
					? undefined
					: selectedResult?.output,
		status: resultPending
			? m.workflows_running()
			: selectedResult
				? runStateLabel(selectedResult.state)
				: '',
		error: resultPending ? '' : (selectedError?.message ?? ''),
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
	const stepIcon = $derived.by(() => {
		if (inspectedStep)
			return {
				role: actions[inspectedStep.kind].icon,
				category: actions[inspectedStep.kind].category
			};
		return { role: sources[inspectedDefinition.source.kind].icon, category: 'triggers' as const };
	});
	const stepKind = $derived.by(() => {
		if (!inspectedStep) return m.workflows_trigger();
		const kind = actions[inspectedStep.kind].label();
		return kind === stepDisplayName(inspectedStep) ? '' : kind;
	});
	const beside = $derived(neighbours(inspectedDefinition, selectedID));
	const references = $derived(
		availableReferences(
			doc.definition.steps ?? [],
			selectedID,
			sourceKind === 'interval' ? { id: '', published_at: '' } : inputData.source
		)
	);
	const inputGroups = $derived(
		upstream.map((id): DataGroup => {
			const earlier = findStep(inspectedDefinition.steps, id);
			const { icon, category } = earlier
				? actions[earlier.kind]
				: { icon: sources[inspectedDefinition.source.kind].icon, category: 'triggers' as const };
			return {
				id,
				label: earlier ? stepDisplayName(earlier) : sourceLabel(inspectedDefinition.source.kind),
				icon,
				category,
				value: inputData[id],
				fields: references
					.filter((reference) => referenceParts(reference.value)?.[0] === id)
					.map((reference) => ({
						reference: reference.value,
						name: reference.value.slice(id.length + 1)
					}))
			};
		})
	);
	const runsQuery = createQuery(() => ({
		...workflowRunSummariesQueryOptions(workflowQueryAPI, initial.workspace_id, initial.id),
		enabled: Boolean(initial.workspace_id && panel === 'runs')
	}));
	function snapshot(): HistoryEntry {
		return { doc, positions: clonePositions(positions), selectedID };
	}
	function restore(entry: HistoryEntry) {
		doc = entry.doc;
		positions = clonePositions(entry.positions);
		selectedID = entry.selectedID;
		if (selectedID !== 'source' && !findStep(doc.definition.steps, selectedID)) {
			selectedID = 'source';
			inspector = false;
		}
	}
	function remember(previous: HistoryEntry) {
		history = [...history.slice(-49), previous];
		future = [];
	}
	function change(edit: (next: typeof doc) => void) {
		if (!canAdmin) return;
		const previousSelectedID = selectedID;
		const next = structuredClone(doc);
		edit(next);
		if (isEqualValue(next, doc)) return;
		remember({ doc, positions: clonePositions(positions), selectedID: previousSelectedID });
		doc = next;
	}
	function moveNodes(next: typeof positions) {
		if (
			!canAdmin ||
			workspaceCtx.currentWorkspace?.id !== initial.workspace_id ||
			positionsEqual(next, positions)
		)
			return;
		remember(snapshot());
		positions = clonePositions(next);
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
	function openStep(id: string, start: typeof landing = 'step') {
		selectedID = id;
		landing = start;
		pane = start === 'sample' || panel === 'runs' ? 'output' : 'settings';
		picker = false;
		inspector = true;
	}
	function configure(id: string) {
		panel = 'configure';
		openStep(id);
	}
	/** The settings themselves take the focus, so the step's own shortcuts work before a field does. */
	function placeFocus() {
		const settings = workspaceElement?.querySelector<HTMLElement>('[data-step-settings]');
		const target =
			landing === 'sample'
				? document.getElementById('workflow-sample-json')
				: landing === 'field'
					? settings?.querySelector<HTMLElement>(
							':is(input, textarea, button, [contenteditable="true"]):not(:disabled)'
						)
					: undefined;
		landing = 'step';
		(target ?? (settings?.offsetParent ? settings : workspaceElement))?.focus({
			preventScroll: true
		});
	}
	function moveTo(id: string) {
		selectedID = id;
		error = '';
		if (panel !== 'runs') canvas?.reveal(id);
	}
	function nodeElement() {
		return document.querySelector<HTMLElement>(
			`.svelte-flow__node[data-id="${CSS.escape(selectedID)}"]`
		);
	}
	function returnFocus() {
		if (picker) return;
		const target = returnTo?.isConnected ? returnTo : nodeElement()?.querySelector('button');
		returnTo = null;
		(target ?? document.getElementById('workflow-name'))?.focus({ preventScroll: true });
	}
	function openPicker(id: string, port: Port) {
		selectedID = id;
		addPort = port;
		picker = true;
		inspector = false;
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
		panel = 'configure';
		openStep(added.id, 'field');
	}
	function remove(id: string) {
		change((next) => {
			const target = locateStep(next.definition.steps, id);
			if (target) target.siblings.splice(target.index, 1);
		});
		selectedID = 'source';
		inspector = false;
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
					if (!dirty) void goto(ownPath(target));
				})
				.catch(() => {});
		}
	});
	async function reloadSaved() {
		if (busy || saving) return;
		const previous = doc;
		busy = true;
		try {
			const latest = await workflowQueryAPI.get(initial.workspace_id, initial.id, lifetime.signal);
			if (
				previous !== doc ||
				lifetime.signal.aborted ||
				workspaceCtx.currentWorkspace?.id !== initial.workspace_id
			)
				return;
			const nextDoc = authoredDraft(latest);
			const nextToken = String(++docTokenSeq);
			tokenByDoc.set(nextDoc, nextToken);
			record = latest;
			doc = nextDoc;
			savedDoc = nextDoc;
			savedToken = nextToken;
			draftSave.reset(nextToken);
			history = [];
			future = [];
			error = '';
		} catch (cause) {
			if (!isAbortError(cause)) error = toUserMessage(cause, m.workflows_operation_failed());
		} finally {
			busy = false;
		}
	}
	async function showSampleError(message: string) {
		sampleRejected = true;
		error = message;
		panel = 'configure';
		openStep('source', 'sample');
		await tick();
		if (workspaceElement) placeFocus();
	}
	/** An earlier step whose values this one uses but that has not given any yet. */
	function missingStep(target: Step): string | undefined {
		const used = [...JSON.stringify(Object.values(target.inputs ?? {})).matchAll(referenceTokens())]
			.map((match) => match[1])
			.concat(Object.values(target.inputs ?? {}).map((value) => value.reference ?? ''));
		return used
			.map((reference) => referenceParts(reference)?.[0])
			.find((id) => id && upstream.includes(id) && inputData[id] === undefined);
	}
	async function executeNode() {
		if (!step || busy || resultPending) return;
		if (parsedSample.error) return showSampleError(parsedSample.error);
		const issue = issues.find((issue) => issue.node === step.id);
		if (issue) {
			const field = stepFields(step.kind, step.inputs).find((field) => field.key === issue.field);
			const origin = document.activeElement;
			const stepID = step.id;
			error = field ? `${field.label}: ${issue.message}` : issue.message;
			pane = 'settings';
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
		const missing = missingStep(step);
		if (missing) {
			error = m.workflows_test_first({ step: nodeName(missing) });
			untested = missing;
			return;
		}
		sampleRejected = false;
		const stepID = step.id;
		const data = inputData;
		const draft = doc;
		busy = true;
		error = '';
		try {
			await save();
			if (lifetime.signal.aborted || draft !== doc) return;
			const definition = structuredClone($state.snapshot(doc.definition));
			const run = await testNode(initial.workspace_id, initial.id, record.revision, stepID, data);
			if (lifetime.signal.aborted || panel === 'runs') return;
			runContexts = { ...runContexts, [run.id]: { definition, data } };
			selectedRun = run.id;
			awaited = { run: run.id, step: stepID };
			if (inspector && selectedID === stepID) pane = 'output';
		} catch (cause) {
			if (!isAbortError(cause)) error = toUserMessage(cause, m.workflows_operation_failed());
		} finally {
			busy = false;
		}
	}
	async function action(
		kind: 'publish' | 'pause' | 'stop' | 'preview' | 'live' | 'sample',
		confirmed = false
	) {
		if (busy) return;
		const draft = doc;
		const fromSample = sample;
		const fromStep = selectedID;
		const fromInspector = inspector;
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
			if (lifetime.signal.aborted || draft !== doc || fromSample !== sample) return;
			if ((kind === 'publish' || kind === 'preview' || kind === 'live') && issues.length) {
				configure(issues[0].node);
				throw new UserFacingError(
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
				if (lifetime.signal.aborted || fromSample !== sample || draft !== doc) return;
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
				if (lifetime.signal.aborted || panel === 'runs') return;
				runContexts = { ...runContexts, [run.id]: { definition, data: { source: parsed.data } } };
				selectedRun = run.id;
				if (fromInspector !== inspector || fromStep !== selectedID) return;
				if (kind === 'preview' && inspector && selectedID !== 'source') {
					awaited = { run: run.id, step: selectedID };
					pane = 'output';
					return;
				}
				inspector = false;
				panel = 'runs';
			}
		} catch (cause) {
			if (isAbortError(cause)) return;
			error =
				cause instanceof ApiProblem && cause.status === 400
					? describeRunError(cause.detail).message
					: toUserMessage(cause, m.workflows_operation_failed());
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
		<InlineNotice tone="error" message={error}>
			{#snippet actions()}
				{#if draftSave.failed}
					<Button size="sm" variant="outline" onclick={() => void save().catch(() => {})}>
						{m.workflows_retry_save()}
					</Button><Button size="sm" variant="ghost" onclick={reloadSaved}>
						{m.workflows_reload_saved()}
					</Button>
				{:else if untestedNotice}
					<Button
						size="sm"
						variant="outline"
						onclick={() => {
							moveTo(untested);
							void tick().then(placeFocus);
						}}
					>
						{m.workflows_open_step({ step: nodeName(untested) })}
					</Button>
				{/if}
			{/snippet}
		</InlineNotice>
	</div>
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
		aria-label={label}
	>
		<ThemeIcon role={icon} class="size-4" />
	</Button>
{/snippet}

<svelte:window onkeydown={shortcut} />
<div
	class="flex h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground"
	data-workflow-editor
>
	<header
		class="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b bg-card px-3 py-2 sm:flex sm:flex-wrap"
	>
		<Button variant="ghost" size="icon-sm" href="/workflows" aria-label={m.workflows_back()}>
			<ThemeIcon role="arrow-left" class="size-4" />
		</Button>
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
		{#if !inspector}
			<span class="shrink-0 text-xs text-muted-foreground" aria-live="polite">{saveStatus}</span>
		{/if}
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
								<span class={record.enabled ? '' : 'text-muted-foreground'} aria-hidden="true">
									{record.enabled ? m.workflows_active() : m.workflows_paused()}
								</span>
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
	{#if record.source_error}
		<div class="border-b p-2">
			<InlineNotice tone="error" message={record.source_error} />
		</div>
	{/if}
	{#if error && !inspector}{@render errorNotice()}{/if}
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
						{#if runsQuery.error}
							<InlineNotice
								tone="error"
								message={readQueryErrorMessage(runsQuery.error) || m.workflows_load_failed()}
							>
								{#snippet actions()}
									<Button variant="outline" size="sm" onclick={() => runsQuery.refetch()}>
										{m.common_retry()}
									</Button>
								{/snippet}
							</InlineNotice>
						{:else if runsQuery.isPending}
							<PageLoading layout="list" items={3} label={m.common_loading()} />
						{/if}
						{#each runsQuery.data ?? [] as run}
							<button
								type="button"
								class="mb-2 w-full rounded-lg border p-3 text-start hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring {selectedRun ===
								run.id
									? 'border-ring'
									: ''}"
								onclick={() => (selectedRun = run.id)}
							>
								<GraphPreview definition={run.definition} {run} /><span
									class="mt-2 block text-sm font-medium"
								>
									{runStateLabel(run.state)}
								</span><span class="mt-1 flex flex-wrap gap-x-1 text-xs text-muted-foreground">
									<span>{runModeLabel(run.mode)}</span>
									<span>·</span>
									<span>{m.workflows_run_revision({ revision: run.workflow_revision })}</span>
								</span><span class="block text-xs text-muted-foreground">
									{formatDateTime(run.created_at)}
								</span>{#if run.state === 'failed' && run.error}
									<span class="mt-1 line-clamp-2 block text-xs text-destructive">
										{describeRunError(run.error).message}
									</span>
								{/if}
							</button>
						{/each}
						{#if !runsQuery.data?.length && runsQuery.isSuccess}
							<p class="text-sm leading-6 text-muted-foreground">
								{noRunsHelp}
							</p>
						{/if}
					</aside>
					<div class="min-h-0 overflow-auto p-4">
						{#if selectedRun}
							<Button variant="ghost" size="sm" onclick={() => (selectedRun = '')}>
								{m.workflows_runs()}
							</Button>

							<div class="h-60 overflow-hidden rounded-lg border" hidden={!inspectedRun}>
								<!-- Keep the immutable run alive while its canvas is torn down after query selection changes. -->
								{#each inspectedRun ? [inspectedRun] : [] as run (run.id)}
									<Canvas
										definition={run.definition}
										{selectedID}
										{run}
										readonly
										onselect={openStep}
									/>
								{/each}
							</div>
							<div class="mt-4">
								<RunInspector
									workspaceID={initial.workspace_id}
									runID={selectedRun}
									{accounts}
									onrun={(id) => (selectedRun = id)}
								/>
							</div>
						{/if}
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
					onadd={openPicker}
					onconnect={connect}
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
						>
							{layoutStored ? m.version_saved_in_browser() : m.workflows_layout_session_only()}
						</span>
					{/if}
					{#if canvasIssues.length}
						<Button
							variant="outline"
							size="sm"
							class="text-destructive"
							onclick={() => configure(canvasIssues[0].node)}
						>
							<ProtectedIcon icon="warning" class="size-4" />{m.common_needs_attention()} ·
							{canvasIssues.length}
						</Button>
					{/if}
				</div>
				<Tip label={adminOnlyReason}>
					{#snippet trigger(tipProps)}
						<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<span {...tipProps} tabindex={!canAdmin ? 0 : undefined} class="inline-flex">
							<Button
								class="absolute end-3 top-3"
								variant="outline"
								size="icon"
								disabled={!canAdmin}
								aria-label={m.workflows_add_step()}
								onclick={() => openPicker(selectedID, 'after')}
							>
								<ThemeIcon role="add" class="size-5" />
							</Button>
						</span>
					{/snippet}
				</Tip>
				<div
					class="absolute end-3 bottom-3 flex items-center gap-2 rounded-lg border bg-card p-2 shadow-sm"
				>
					<Button
						variant="ghost"
						size="sm"
						onclick={(event) => {
							returnTo = event.currentTarget;
							openStep('source', 'sample');
						}}
					>
						{m.workflows_test_data()}
					</Button><Button
						size="sm"
						variant="outline"
						disabled={busy || saving || !canAdmin}
						onclick={() => action('preview')}
					>
						<ThemeIcon role="eye" class="size-4" />{m.workflows_run_preview()}
					</Button>
				</div>
				{#if !doc.definition.steps?.length}
					<div
						class="pointer-events-none absolute inset-x-0 bottom-20 text-center text-sm text-muted-foreground"
					>
						{m.workflows_connect_help()}
					</div>
				{/if}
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
			/>
		{/if}
		<StepWorkspace
			bind:element={workspaceElement}
			bind:pane
			open={inspector}
			stepID={selectedID}
			origin={nodeElement}
			title={inspectorTitle ?? ''}
			icon={stepIcon}
			kind={stepKind}
			status={panel === 'runs' ? '' : saveStatus}
			previous={beside.previous}
			next={beside.next}
			run={panel === 'runs'
				? undefined
				: {
						label: canTestNode ? m.workflows_test_node() : m.workflows_run_preview(),
						reason: adminOnlyReason,
						busy: busy || resultPending,
						start: () => void (canTestNode ? executeNode() : action('preview'))
					}}
			outputLabel={selectedID === 'source' && panel !== 'runs'
				? m.workflows_test_data()
				: m.workflows_output()}
			flush={panel === 'runs'}
			onmove={moveTo}
			onadd={panel === 'configure' && canAdmin ? (port) => openPicker(selectedID, port) : undefined}
			onrename={panel === 'configure' && step && canAdmin
				? (name) => editStep((target) => (target.name = name))
				: undefined}
			onclose={() => (inspector = false)}
			onstart={placeFocus}
			onclosed={returnFocus}
			menu={panel === 'configure' && step && canAdmin ? stepMenu : undefined}
			notice={error ? errorNotice : undefined}
			input={selectedID === 'source' ? undefined : stepInput}
			settings={stepSettings}
			output={selectedID === 'source' && panel !== 'runs' ? testData : stepOutput}
		/>
		<Dialog.Root
			open={readinessConfirm !== null}
			onOpenChange={(open) => {
				if (!open) readinessConfirm = null;
			}}
		>
			<Dialog.Content class="sm:max-w-md">
				<Dialog.Header>
					<Dialog.Title>
						{readinessConfirm === 'live'
							? m.workflows_ready_live_title()
							: m.workflows_ready_publish_title()}
					</Dialog.Title>
					<Dialog.Description>{m.workflows_ready_description()}</Dialog.Description>
				</Dialog.Header>
				<ul class="space-y-3">
					{#each readiness as item (`${item.node}:${item.message}`)}
						<li class="flex flex-wrap items-center justify-between gap-2 text-sm">
							<span class="min-w-0">
								<span class="block font-medium">{nodeName(item.node)}</span><span
									class="block text-muted-foreground"
								>
									{item.message}
								</span>
							</span><Button
								size="sm"
								variant="outline"
								href={item.fix.href}
								target={item.fix.external ? '_blank' : undefined}
								rel={item.fix.external ? 'noopener noreferrer' : undefined}
							>
								{item.fix.label}
							</Button>
						</li>
					{/each}
				</ul>
				<Dialog.Footer>
					<Button variant="outline" onclick={() => (readinessConfirm = null)}>
						{m.common_cancel()}
					</Button><Button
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
	{#if selectedResult}
		<RouterResult
			step={resultRun && findStep(resultRun.definition.steps, selectedID)}
			output={selectedResult.output}
		/>
	{/if}
{/snippet}
{#snippet buildTestPreview()}
	<BuildTestPreview output={buildTestOutput} {accounts} />
{/snippet}

{#snippet inspectBuildAction()}
	{#key `${initial.workspace_id}:${selectedBuildID}`}
		<BuildInspection workspaceID={initial.workspace_id} buildID={selectedBuildID} />
	{/key}
{/snippet}

{#snippet stepInput(heading?: Snippet)}
	<DataView
		label={m.workflows_input()}
		value={inputData}
		groups={inputGroups}
		references={panel === 'configure' && canAdmin && variables.current ? references : undefined}
		hint={panel !== 'configure' || !canAdmin || !variables.current
			? ''
			: tapping.current
				? m.workflows_insert_hint_touch({ field: variables.current.label })
				: m.workflows_insert_hint({ field: variables.current.label })}
		{heading}
	/>
{/snippet}

{#snippet stepOutput(heading?: Snippet)}
	<DataView {...output} {heading} />
{/snippet}

{#snippet testData()}
	<TestData
		bind:value={sample}
		rejected={sampleRejected}
		invalid={Boolean(parsedSample.error)}
		disabled={busy || saving}
		readonly={!canAdmin}
		onedit={() => {
			error = '';
			sampleRejected = false;
		}}
		onfetch={doc.definition.source.kind === 'manual' ? undefined : () => void action('sample')}
		onlive={() => void action('live')}
	/>
{/snippet}

{#snippet stepSettings()}
	{#if panel === 'runs'}
		<DataView
			label={m.common_settings()}
			value={selectedID === 'source' ? inspectedRun?.definition.source : selectedResult?.inputs}
		/>
	{:else}
		<fieldset disabled={!canAdmin} class="min-w-0 space-y-5">
			{#if selectedID === 'source'}
				<SourceFields
					source={doc.definition.source}
					{connections}
					{accounts}
					onchange={(source) => change((next) => (next.definition.source = source))}
				/>
			{:else if step}
				{#each stepReadiness as item (item.message)}
					<InlineNotice tone="warning" message={item.message}>
						{#snippet actions()}
							<Button
								size="sm"
								variant="outline"
								href={item.fix.href}
								target={item.fix.external ? '_blank' : undefined}
								rel={item.fix.external ? 'noopener noreferrer' : undefined}
							>
								{item.fix.label}
							</Button>
						{/snippet}
					</InlineNotice>
				{/each}{#key step.id}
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
					{#if step.kind === 'ai_router'}
						<RouterFields
							{step}
							comment={doc.definition.source.kind === 'comment_received'}
							onchange={editStep}
						/>
					{/if}
				{/key}
			{/if}
		</fieldset>
	{/if}
{/snippet}

{#snippet stepMenu()}
	<DropdownMenu.Item onSelect={() => openPicker(selectedID, 'after')}>
		<ThemeIcon role="add" class="size-4" />{m.workflows_add_after()}
	</DropdownMenu.Item>
	<DropdownMenu.Item onSelect={() => duplicate(selectedID)}>
		<ThemeIcon role="copy" class="size-4" />{m.common_duplicate()}
	</DropdownMenu.Item>
	<DropdownMenu.Separator />
	<DropdownMenu.Item variant="destructive" onSelect={() => remove(selectedID)}>
		<ThemeIcon role="delete" class="size-4" />{m.workflows_remove_step()}
	</DropdownMenu.Item>
{/snippet}
