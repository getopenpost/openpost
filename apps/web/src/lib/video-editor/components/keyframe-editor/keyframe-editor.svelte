<script lang="ts" module>
	export interface KeyframeTimeScale {
		/** Lane x (px from the lanes' leading edge) of an absolute timeline frame. */
		frameToX: (absoluteFrame: number) => number;
		pxPerFrame: number;
	}
</script>

<script lang="ts">
	/**
	 * The keyframe editor shared by the Edit timeline, the Color page and
	 * compositions: a sheet (property column plus lanes), a value graph, or
	 * both. Hosts pass the target clip, its property rows and, when the lanes
	 * must line up with their own ruler, the time mapping. Every edit goes
	 * through `timeline/actions/keyframes.ts`.
	 */
	import { onMount, untrack, type Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { EditorSlider } from '#lib/components/editor-density/index.ts';
	import * as ContextMenu from '#lib/components/ui/context-menu/index.ts';
	import type {
		EasingConfig,
		EasingType,
		KeyframeProperty,
		TimelineItem
	} from '#lib/video-editor/project/types.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { playhead } from '#lib/video-editor/preview/playhead.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { keyframeSelectionStore } from '#lib/video-editor/timeline/stores/keyframe-selection-store.svelte.ts';
	import { autoKeyframeStore } from '#lib/video-editor/timeline/stores/auto-keyframe-store.svelte.ts';
	import {
		editorKeyframes,
		keyframeIdentity,
		type EditorKeyframe
	} from '#lib/video-editor/timeline/keyframe-editor.ts';
	import { buildKeyframePastePlan } from '#lib/video-editor/timeline/keyframe-dopesheet.ts';
	import { keyframeValueAt } from '#lib/video-editor/timeline/keyframe-value.ts';
	import {
		canSetKeyframeAt,
		insertKeyframes,
		keyframeBlockedRanges,
		moveKeyframes,
		removeKeyframe,
		removeKeyframes,
		setKeyframe,
		setKeyframeEasings
	} from '#lib/video-editor/timeline/actions/keyframes.ts';
	import {
		adjacentKeyframe,
		keyframeShortcutScopeActive
	} from '#lib/video-editor/timeline/keyframe-shortcuts.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
	import { shortcutCommandLabels } from '#lib/video-editor/commands/shortcut-labels.ts';
	import { emitEditorSound } from '#lib/video-editor/sounds/editor-sounds.ts';
	import type {
		KeyframeEditorHost,
		KeyframeEditorView
	} from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import KeyframeContextMenuContent from '../keyframe-context-menu-content.svelte';
	import KeyframeGraph from './keyframe-graph.svelte';
	import KeyframeLanes, { type KeyframeLine, type KeyframeSegment } from './keyframe-lanes.svelte';
	import KeyframePropertyRow from './keyframe-property-row.svelte';
	import EasingPopover from './easing-popover.svelte';
	import { KeyframeEditorStore, KEYFRAME_ZOOM_RANGE } from './keyframe-editor-store.svelte';
	import type { KeyframeRow } from './keyframe-rows';

	let {
		host,
		item,
		rows,
		timeScale,
		propertyColumnWidth = 232,
		title,
		onscrub,
		onfit,
		onedit,
		toolbarEnd
	}: {
		host: KeyframeEditorHost;
		item: TimelineItem;
		rows: readonly KeyframeRow[];
		/** The host's time mapping; without one the lanes fit the clip and zoom on their own. */
		timeScale?: KeyframeTimeScale;
		propertyColumnWidth?: number;
		/** Target name shown at the start of the toolbar. */
		title?: string;
		onscrub: (absoluteFrame: number) => void;
		/** Host-owned fit for a host time scale (the Edit timeline zooms to the keys). */
		onfit?: (frames: number[]) => void;
		onedit: () => void;
		/** Host controls at the end of the toolbar (close, resize). */
		toolbarEnd?: Snippet;
	} = $props();

	const ROW_HEIGHT = 24;
	const LANE_PADDING = 10;
	// The host kind is fixed for the editor's lifetime.
	const store = new KeyframeEditorStore(untrack(() => host));

	let lanesWidth = $state(0);
	let root = $state<HTMLElement | null>(null);
	let pointerInside = false;
	let easingMenu = $state.raw<{
		anchor: Element;
		segments: Array<{ property: KeyframeProperty; frame: number }>;
		easing: EasingType;
		config: EasingConfig | null;
		origin: { property: KeyframeProperty; frame: number } | null;
	} | null>(null);

	/** Split needs room for both halves; a short panel shows the graph alone. */
	const SPLIT_MINIMUM_HEIGHT = 280;
	let bodyHeight = $state(0);
	const splitFits = $derived(bodyHeight === 0 || bodyHeight >= SPLIT_MINIMUM_HEIGHT);
	const view = $derived(store.view === 'split' && !splitFits ? 'graph' : store.view);
	const selectedIds = $derived(keyframeSelectionStore.forItem(item.id));
	const keyframesByProperty = $derived(
		new Map(rows.map((row) => [row.property, editorKeyframes(item, row.property)] as const))
	);
	const allKeyframes = $derived([...keyframesByProperty.values()].flat());
	const selectedKeyframes = $derived(
		allKeyframes.filter((key) => selectedIds.has(keyframeIdentity(key)))
	);
	const blockedRanges = $derived(keyframeBlockedRanges(item));
	const relativeFrame = $derived(
		Math.max(0, Math.min(item.durationInFrames - 1, timelineStore.currentFrame - item.from))
	);
	const playheadInside = $derived(
		timelineStore.currentFrame >= item.from &&
			timelineStore.currentFrame < item.from + item.durationInFrames
	);
	const canWrite = $derived(
		playheadInside && canSetKeyframeAt(item.id, timelineStore.currentFrame)
	);
	const animatedOnly = $derived(store.animatedOnly ?? allKeyframes.length > 0);
	const visibleRows = $derived.by(() => {
		const query = store.search.trim().toLocaleLowerCase();
		return rows.filter((row) => {
			if (animatedOnly && (keyframesByProperty.get(row.property)?.length ?? 0) === 0) return false;
			return (
				!query ||
				row.label.toLocaleLowerCase().includes(query) ||
				row.groupLabel.toLocaleLowerCase().includes(query)
			);
		});
	});
	const lines = $derived.by((): KeyframeLine[] => {
		const result: KeyframeLine[] = [];
		const groups = Map.groupBy(visibleRows, (row) => row.group);
		for (const [group, groupRows] of groups) {
			const collapsed = store.collapsedGroups.has(group);
			result.push({
				kind: 'group',
				group,
				label: groupRows[0]?.groupLabel ?? group,
				collapsed,
				properties: groupRows.map((row) => row.property)
			});
			if (!collapsed) for (const row of groupRows) result.push({ kind: 'row', row });
		}
		return result;
	});
	const activeProperty = $derived.by((): KeyframeProperty | null => {
		const chosen = store.activeProperty;
		if (chosen && rows.some((row) => row.property === chosen)) return chosen;
		return (
			visibleRows.find((row) => (keyframesByProperty.get(row.property)?.length ?? 0) > 0)
				?.property ??
			visibleRows[0]?.property ??
			null
		);
	});
	const activeRow = $derived(rows.find((row) => row.property === activeProperty));

	// Lanes either follow the host ruler or fit the clip with their own zoom.
	const fittedPxPerFrame = $derived(
		Math.max(0.01, (lanesWidth - LANE_PADDING * 2) / Math.max(1, item.durationInFrames - 1))
	);
	const ownPxPerFrame = $derived(fittedPxPerFrame * store.zoom);
	const scale = $derived<KeyframeTimeScale>(
		timeScale ?? {
			pxPerFrame: ownPxPerFrame,
			frameToX: (absoluteFrame) =>
				LANE_PADDING + (absoluteFrame - item.from - store.scrollFrame) * ownPxPerFrame
		}
	);
	const fastPlayheadX = $derived(scale.frameToX(playhead.frame));
	const rulerTicks = $derived.by(() => {
		const fps = Math.max(1, timelineStore.fps);
		const steps = [1, 2, 5, 10, 15, 30, 60, 150, 300, 600, 1800];
		const step =
			steps.find((candidate) => candidate * scale.pxPerFrame >= 64) ?? steps[steps.length - 1]!;
		const first = Math.max(0, Math.ceil((xToRelative(0) - 1) / step) * step);
		const ticks: Array<{ frame: number; x: number; label: string }> = [];
		for (let frame = first; frame < item.durationInFrames; frame += step) {
			const tickX = scale.frameToX(item.from + frame);
			if (tickX > lanesWidth) break;
			ticks.push({ frame, x: tickX, label: formatTick(frame, fps, step) });
		}
		return ticks;
	});
	const viewOptions = $derived([
		{ value: 'sheet' as const, label: m.video_editor_keyframe_view_sheet() },
		{ value: 'graph' as const, label: m.video_editor_keyframe_view_graph() },
		{
			value: 'split' as const,
			label: m.video_editor_keyframe_view_split(),
			disabled: !splitFits,
			title: splitFits ? undefined : m.video_editor_keyframe_view_split_short()
		}
	]);
	const selectedSegments = $derived(
		selectedKeyframes.filter((key) => {
			const lane = keyframesByProperty.get(key.property) ?? [];
			return lane.some((candidate) => candidate.frame > key.frame);
		})
	);

	function xToRelative(laneX: number): number {
		return (laneX - scale.frameToX(item.from)) / Math.max(0.0001, scale.pxPerFrame);
	}

	function formatTick(frame: number, fps: number, step: number): string {
		if (step < fps) return String(frame);
		const seconds = Math.round(frame / fps);
		return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
	}

	function canvas() {
		return { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight };
	}

	function setSelection(ids: Iterable<string>, primary?: EditorKeyframe): void {
		keyframeSelectionStore.replace(item.id, ids);
		if (primary) store.activeProperty = primary.property;
	}

	function status(text: string): void {
		store.status = text;
	}

	function valueOf(row: KeyframeRow): number {
		return keyframeValueAt(item, row.property, timelineStore.currentFrame, canvas());
	}

	function addKey(property: KeyframeProperty, frame: number): void {
		const value = keyframeValueAt(item, property, item.from + frame, canvas());
		if (!setKeyframe(item.id, property, frame, value)) {
			status(m.video_editor_keyframe_transition_blocked());
			return;
		}
		store.activeProperty = property;
		onedit();
	}

	function toggleKeyAtPlayhead(property: KeyframeProperty): void {
		const lane = keyframesByProperty.get(property) ?? [];
		if (lane.some((key) => key.frame === relativeFrame)) {
			if (removeKeyframe(item.id, property, relativeFrame)) onedit();
			return;
		}
		addKey(property, relativeFrame);
	}

	function removeSelection(): void {
		const refs = selectedKeyframes.map((key) => ({ ...key }));
		if (refs.length === 0 || !removeKeyframes(item.id, refs)) return;
		setSelection([]);
		status(m.video_editor_keyframe_sheet_status_removed({ count: refs.length }));
		onedit();
	}

	function copySelection(cut = false): void {
		const count = selectedIds.size;
		if (!keyframeSelectionStore.copy(item, selectedIds, cut)) return;
		if (cut) removeSelection();
		status(
			cut
				? m.video_editor_keyframe_sheet_status_cut({ count })
				: m.video_editor_keyframe_sheet_status_copied({ count })
		);
	}

	function pasteClipboard(): void {
		const clipboard = keyframeSelectionStore.clipboard;
		if (!clipboard) return;
		const plan = buildKeyframePastePlan({
			clipboard,
			item,
			anchorFrame: relativeFrame,
			availableProperties: rows.map((row) => row.property),
			blockedRanges
		});
		const skipped = plan.skippedUnsupported + plan.skippedBlocked;
		const refs = insertKeyframes(item.id, plan.inserts, { scaleBase: plan.scaleBase });
		if (refs.length === 0) {
			status(m.video_editor_keyframe_sheet_status_none_pasted());
			return;
		}
		setSelection(refs.map((ref) => ref.id ?? keyframeIdentity(ref)));
		if (keyframeSelectionStore.isCut) keyframeSelectionStore.clearClipboard();
		status(
			skipped > 0
				? m.video_editor_keyframe_sheet_status_pasted({
						count: refs.length,
						unsupported: plan.skippedUnsupported,
						blocked: plan.skippedBlocked
					})
				: m.video_editor_keyframe_sheet_status_pasted_clean({ count: refs.length })
		);
		onedit();
	}

	function selectAll(): void {
		setSelection(
			allKeyframes
				.filter((key) => visibleRows.some((row) => row.property === key.property))
				.map((key) => keyframeIdentity(key))
		);
	}

	function nudgeSelection(delta: number): void {
		const applied = moveKeyframes(item.id, selectedIds, delta, {
			lockedProperties: store.lockedProperties
		});
		if (applied === null) return;
		status(m.video_editor_keyframe_sheet_status_moved({ count: selectedIds.size, delta: applied }));
		onedit();
	}

	function openEasing(
		anchor: Element,
		segments: Array<{ property: KeyframeProperty; frame: number }>,
		origin: { property: KeyframeProperty; frame: number } | null
	): void {
		const first = segments[0];
		if (!first) return;
		const key = keyframesByProperty
			.get(first.property)
			?.find((entry) => entry.frame === first.frame);
		easingMenu = {
			anchor,
			segments,
			origin,
			easing: key?.easing ?? 'linear',
			config: key?.easingConfig ?? null
		};
	}

	function openSegment(segment: KeyframeSegment, anchor: HTMLElement): void {
		const startId = keyframeIdentity(segment.start);
		// A segment that starts at a selected key edits every selected segment.
		const targets = selectedIds.has(startId)
			? selectedSegments.map((key) => ({ property: key.property, frame: key.frame }))
			: [{ property: segment.property, frame: segment.start.frame }];
		openEasing(anchor, targets, { property: segment.property, frame: segment.start.frame });
	}

	function applyEasing(easing: EasingType, config?: EasingConfig): void {
		const menu = easingMenu;
		if (!menu) return;
		const updates = menu.segments.map((segment) => ({ ...segment, easing, easingConfig: config }));
		if (!setKeyframeEasings(item.id, updates)) return;
		easingMenu = { ...menu, easing, config: config ?? null };
		onedit();
	}

	function seekRelative(frame: number): void {
		onscrub(item.from + frame);
	}

	function fit(): void {
		if (view !== 'graph' && timeScale && onfit) {
			onfit(allKeyframes.map((key) => item.from + key.frame));
		} else {
			store.fit();
		}
		store.graphFitRequest += 1;
	}

	function onLanesWheel(event: WheelEvent): void {
		if (timeScale) return;
		if (event.ctrlKey || event.metaKey) {
			event.preventDefault();
			store.setZoom(store.zoom * (event.deltaY > 0 ? 0.9 : 1.1));
			return;
		}
		const horizontal =
			Math.abs(event.deltaX) > Math.abs(event.deltaY)
				? event.deltaX
				: event.shiftKey
					? event.deltaY
					: 0;
		if (horizontal === 0 || store.zoom <= 1) return;
		event.preventDefault();
		const visibleFrames = (lanesWidth - LANE_PADDING * 2) / ownPxPerFrame;
		store.scrollFrame = Math.max(
			0,
			Math.min(
				item.durationInFrames - visibleFrames,
				store.scrollFrame + horizontal / ownPxPerFrame
			)
		);
	}

	function scrubRuler(event: PointerEvent): void {
		if (event.button !== 0) return;
		const target = event.currentTarget;
		if (!(target instanceof HTMLElement)) return;
		target.setPointerCapture(event.pointerId);
		const rect = target.getBoundingClientRect();
		const seek = (clientX: number) => {
			const frame = Math.round(xToRelative(clientX - rect.left));
			onscrub(item.from + Math.max(0, Math.min(item.durationInFrames - 1, frame)));
		};
		seek(event.clientX);
		const move = (moveEvent: PointerEvent) => seek(moveEvent.clientX);
		const up = () => {
			target.removeEventListener('pointermove', move);
			target.removeEventListener('pointerup', up);
			target.removeEventListener('pointercancel', up);
		};
		target.addEventListener('pointermove', move);
		target.addEventListener('pointerup', up);
		target.addEventListener('pointercancel', up);
	}

	function toggleRecord(): void {
		const enabled = autoKeyframeStore.toggle();
		emitEditorSound(enabled ? 'toggleOn' : 'toggleOff', editorSession.clock.isPlaying);
	}

	function stepToKey(direction: 'previous' | 'next'): void {
		const lane = activeProperty ? (keyframesByProperty.get(activeProperty) ?? []) : allKeyframes;
		const key = adjacentKeyframe(lane, relativeFrame, direction);
		if (!key) return;
		setSelection([keyframeIdentity(key)], key);
		seekRelative(key.frame);
	}

	// The editor owns its keys while the pointer or focus is inside it.
	const editorKeysCommand = defineEditorCommand({
		id: `keyframes.editor.${store.host}`,
		label: shortcutCommandLabels.EDIT_KEYFRAME_ADD,
		scope: 'keyframes',
		shortcuts: [
			'KEYFRAME_EDITOR_GRAPH',
			'KEYFRAME_EDITOR_DOPESHEET',
			'KEYFRAME_EDITOR_SPLIT',
			'EDIT_KEYFRAME_ADD',
			'KEYFRAME_PREVIOUS',
			'KEYFRAME_NEXT',
			'KEYFRAME_TOGGLE_AUTO',
			'KEYFRAME_FIT',
			'GRAPH_SELECT_ALL',
			'GRAPH_CLEAR_SELECTION',
			'GRAPH_NUDGE_LEFT',
			'GRAPH_NUDGE_RIGHT',
			'GRAPH_NUDGE_LEFT_FAST',
			'GRAPH_NUDGE_RIGHT_FAST',
			'COPY',
			'CUT',
			'PASTE',
			'DELETE_SELECTED',
			'RIPPLE_DELETE'
		],
		repeat: true,
		enabled: (ctx) => {
			// The graph handles its own value nudges and selection keys.
			if (view === 'graph' && ctx.shortcut?.startsWith('GRAPH_'))
				return m.video_editor_command_reason_unavailable();
			if (ctx.shortcut === 'EDIT_KEYFRAME_ADD' && (!activeProperty || !canWrite))
				return m.video_editor_command_reason_unavailable();
			return true;
		},
		run: (ctx) => {
			switch (ctx.shortcut) {
				case 'KEYFRAME_EDITOR_GRAPH':
					store.setView('graph');
					break;
				case 'KEYFRAME_EDITOR_DOPESHEET':
					store.setView('sheet');
					break;
				case 'KEYFRAME_EDITOR_SPLIT':
					store.setView('split');
					break;
				case 'EDIT_KEYFRAME_ADD':
					if (activeProperty) toggleKeyAtPlayhead(activeProperty);
					break;
				case 'KEYFRAME_PREVIOUS':
					stepToKey('previous');
					break;
				case 'KEYFRAME_NEXT':
					stepToKey('next');
					break;
				case 'KEYFRAME_TOGGLE_AUTO':
					toggleRecord();
					break;
				case 'KEYFRAME_FIT':
					fit();
					break;
				case 'GRAPH_SELECT_ALL':
					selectAll();
					break;
				case 'GRAPH_CLEAR_SELECTION':
					setSelection([]);
					break;
				case 'GRAPH_NUDGE_LEFT':
				case 'GRAPH_NUDGE_RIGHT':
				case 'GRAPH_NUDGE_LEFT_FAST':
				case 'GRAPH_NUDGE_RIGHT_FAST': {
					const step = ctx.shortcut.endsWith('FAST') ? 10 : 1;
					nudgeSelection(ctx.shortcut.includes('LEFT') ? -step : step);
					break;
				}
				case 'COPY':
					copySelection();
					break;
				case 'CUT':
					copySelection(true);
					break;
				case 'PASTE':
					pasteClipboard();
					break;
				case 'DELETE_SELECTED':
				case 'RIPPLE_DELETE':
					removeSelection();
					break;
			}
			return { ok: true };
		}
	});

	onMount(() =>
		editorCommands.register([editorKeysCommand], {
			surface: {
				scope: 'keyframes',
				isActive: (event) =>
					root !== null &&
					(root.contains(event.target instanceof Node ? event.target : null) ||
						keyframeShortcutScopeActive(event.target, pointerInside))
			}
		})
	);

	$effect(() => {
		keyframeSelectionStore.prune(
			item.id,
			new Set(allKeyframes.map((key) => keyframeIdentity(key)))
		);
	});

	interface ToolOptions {
		disabled?: boolean;
		pressed?: boolean;
		text?: string;
		attr?: string;
		/** One sentence shown in the tooltip. */
		hint?: string;
		/** Why the tool is disabled, shown in the tooltip instead of the hint. */
		reason?: string;
		shortcut?: EditorShortcutId;
	}

	function shortcutText(id: EditorShortcutId): string {
		const binding = keyboardShortcuts.bindings[id];
		return binding ? formatShortcutBinding(binding) : '';
	}
</script>

{#snippet toolBody(
	label: string,
	icon: Snippet,
	onclick: (event: MouseEvent) => void,
	options: ToolOptions,
	props: Record<string, unknown>
)}
	<button
		{...props}
		type="button"
		class="tool"
		aria-label={label}
		aria-pressed={options.pressed}
		data-pressed={options.pressed}
		disabled={options.disabled}
		data-keyframe-tool={options.attr}
		{onclick}
	>
		{@render icon()}
		{#if options.text}<span class="tool-text">{options.text}</span>{/if}
	</button>
{/snippet}

<!-- A disabled button gets no pointer events, so a wrapper carries the tooltip with the reason. -->
{#snippet toolButton(
	label: string,
	icon: Snippet,
	onclick: (event: MouseEvent) => void,
	options: ToolOptions = {}
)}
	<Tip
		{label}
		shortcut={options.shortcut ? shortcutText(options.shortcut) : ''}
		hint={options.disabled && options.reason ? options.reason : (options.hint ?? '')}
	>
		{#snippet trigger(props)}
			{#if options.disabled}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<span {...props} class="inline-flex" tabindex="0">
					{@render toolBody(label, icon, onclick, options, {})}
				</span>
			{:else}
				{@render toolBody(label, icon, onclick, options, props)}
			{/if}
		{/snippet}
	</Tip>
{/snippet}

{#snippet recordIcon()}<span class="record-dot" aria-hidden="true"></span>{/snippet}
{#snippet copyIcon()}<ThemeIcon role="copy" class="size-3.5" />{/snippet}
{#snippet cutIcon()}<ProtectedIcon icon="editor-cut" class="size-3.5" />{/snippet}
{#snippet pasteIcon()}<ThemeIcon role="download" class="size-3.5" />{/snippet}
{#snippet deleteIcon()}<ThemeIcon role="delete" class="size-3.5" />{/snippet}
{#snippet easingIcon()}<ProtectedIcon icon="editor-smooth" class="size-3.5" />{/snippet}
{#snippet fitIcon()}<ProtectedIcon icon="editor-zoom-fit" class="size-3.5" />{/snippet}

<section
	bind:this={root}
	class="keyframe-editor editor-density"
	aria-label={m.video_editor_keyframe_editor()}
	data-keyframe-editor={host}
	data-keyframe-view={view}
	onpointerenter={() => (pointerInside = true)}
	onpointerleave={() => (pointerInside = false)}
>
	<div class="toolbar" role="toolbar" aria-label={m.video_editor_keyframe_editor()}>
		{#if title}
			<Tip label={title}>
				{#snippet trigger(props)}
					<span {...props} class="title">{title}</span>
				{/snippet}
			</Tip>
		{/if}
		<SegmentedControl
			label={m.video_editor_keyframe_view()}
			value={view}
			options={viewOptions}
			fill={false}
			onchange={(next: KeyframeEditorView) => store.setView(next)}
		/>
		<span class="divider" aria-hidden="true"></span>
		{@render toolButton(m.video_editor_keyframe_record(), recordIcon, toggleRecord, {
			pressed: autoKeyframeStore.recording,
			text: m.video_editor_keyframe_record_short(),
			attr: 'record',
			shortcut: 'KEYFRAME_TOGGLE_AUTO'
		})}
		<span class="divider" aria-hidden="true"></span>
		{@render toolButton(m.video_editor_keyframe_sheet_copy(), copyIcon, () => copySelection(), {
			disabled: selectedIds.size === 0,
			reason: m.video_editor_keyframe_select_first(),
			shortcut: 'COPY'
		})}
		{@render toolButton(m.video_editor_keyframe_sheet_cut(), cutIcon, () => copySelection(true), {
			disabled: selectedIds.size === 0,
			reason: m.video_editor_keyframe_select_first(),
			shortcut: 'CUT'
		})}
		{@render toolButton(m.video_editor_keyframe_sheet_paste(), pasteIcon, pasteClipboard, {
			disabled: !keyframeSelectionStore.clipboard,
			reason: m.video_editor_keyframe_copy_first(),
			shortcut: 'PASTE'
		})}
		{@render toolButton(m.video_editor_keyframe_delete_selected(), deleteIcon, removeSelection, {
			disabled: selectedIds.size === 0,
			reason: m.video_editor_keyframe_select_first()
		})}
		<span class="divider" aria-hidden="true"></span>
		{@render toolButton(
			m.video_editor_keyframe_easing_for_selection(),
			easingIcon,
			(event) => {
				if (event.currentTarget instanceof Element)
					openEasing(
						event.currentTarget,
						selectedSegments.map((key) => ({ property: key.property, frame: key.frame })),
						null
					);
			},
			{
				disabled: selectedSegments.length === 0,
				text: m.video_editor_keyframe_easing(),
				attr: 'easing',
				hint: m.video_editor_keyframe_easing_hint(),
				reason: m.video_editor_keyframe_select_segment_first()
			}
		)}
		<span class="spacer"></span>
		{#if store.status}
			<span class="status" aria-live="polite">{store.status}</span>
		{/if}
		<Tip
			label={m.video_editor_keyframe_animated_only()}
			hint={m.video_editor_keyframe_animated_only_hint()}
		>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class="tool"
					aria-pressed={animatedOnly}
					data-pressed={animatedOnly}
					onclick={() => (store.animatedOnly = !animatedOnly)}
				>
					<span>{m.video_editor_keyframe_animated_only()}</span>
				</button>
			{/snippet}
		</Tip>
		<Input
			type="search"
			class="search"
			bind:value={store.search}
			placeholder={m.video_editor_keyframe_sheet_search()}
			aria-label={m.video_editor_keyframe_sheet_search()}
		/>
		{#if !timeScale}
			<EditorSlider
				tip
				class="zoom"
				label={m.video_editor_keyframe_zoom()}
				value={store.zoom}
				min={KEYFRAME_ZOOM_RANGE.min}
				max={KEYFRAME_ZOOM_RANGE.max}
				step={0.25}
				oninput={(zoom) => store.setZoom(zoom)}
				oncommit={(zoom) => store.setZoom(zoom)}
			/>
		{/if}
		{@render toolButton(m.video_editor_keyframe_graph_fit(), fitIcon, fit, {
			shortcut: 'KEYFRAME_FIT'
		})}
		{@render toolbarEnd?.()}
	</div>

	<div class="body" data-view={view} bind:clientHeight={bodyHeight}>
		{#if view !== 'graph'}
			<ContextMenu.Root>
				<ContextMenu.Trigger>
					{#snippet child({ props })}
						<div
							{...props}
							class="sheet"
							dir="ltr"
							role="region"
							aria-label={m.video_editor_keyframe_sheet_aria()}
						>
							<div class="ruler-row">
								<div class="ruler-label" style:width="{propertyColumnWidth}px"></div>
								<!-- svelte-ignore a11y_no_static_element_interactions -->
								<div class="ruler" onpointerdown={scrubRuler} data-keyframe-ruler>
									{#each rulerTicks as tick (tick.frame)}
										<span class="tick" style:left="{tick.x}px">{tick.label}</span>
									{/each}
								</div>
							</div>
							<div class="sheet-scroll">
								{#if lines.length === 0}
									<p class="empty">
										{animatedOnly
											? m.video_editor_keyframe_empty_animated()
											: m.video_editor_keyframe_empty_rows()}
									</p>
								{:else}
									<div class="sheet-grid">
										<div class="property-column" style:width="{propertyColumnWidth}px">
											{#each lines as line (line.kind === 'group' ? `g:${line.group}` : line.row.property)}
												<div class="line" style:height="{ROW_HEIGHT}px">
													{#if line.kind === 'group'}
														<button
															type="button"
															class="group-header"
															aria-expanded={!line.collapsed}
															onclick={() => store.toggleGroup(line.group)}
															data-keyframe-group={line.group}
														>
															<ThemeIcon
																role={line.collapsed ? 'chevron-right' : 'chevron-down'}
																class="size-3"
															/>
															<span class="group-label">{line.label}</span>
															<span class="group-count">{line.properties.length}</span>
														</button>
													{:else}
														<KeyframePropertyRow
															{item}
															row={line.row}
															value={valueOf(line.row)}
															frames={(keyframesByProperty.get(line.row.property) ?? []).map(
																(key) => key.frame
															)}
															{relativeFrame}
															active={activeProperty === line.row.property}
															locked={store.lockedProperties.has(line.row.property)}
															editable={canWrite}
															compact={propertyColumnWidth < 200}
															onactivate={() => (store.activeProperty = line.row.property)}
															ontogglelock={() => store.toggleLock([line.row.property])}
															ontogglekey={() => toggleKeyAtPlayhead(line.row.property)}
															onseek={seekRelative}
															{onedit}
														/>
													{/if}
												</div>
											{/each}
										</div>
										<div class="lanes-column" bind:clientWidth={lanesWidth} onwheel={onLanesWheel}>
											<KeyframeLanes
												{item}
												{lines}
												{keyframesByProperty}
												{allKeyframes}
												{selectedIds}
												lockedProperties={store.lockedProperties}
												{blockedRanges}
												frameToX={scale.frameToX}
												pxPerFrame={scale.pxPerFrame}
												width={lanesWidth}
												rowHeight={ROW_HEIGHT}
												relativePlayhead={relativeFrame}
												openSegment={easingMenu?.origin ?? null}
												onselection={setSelection}
												{onscrub}
												onsegment={openSegment}
												onaddkey={addKey}
												onstatus={status}
												{onedit}
											/>
										</div>
									</div>
								{/if}
							</div>
							{#if fastPlayheadX >= 0 && fastPlayheadX <= lanesWidth}
								<div
									class="playhead"
									style:left="{propertyColumnWidth + fastPlayheadX}px"
									aria-hidden="true"
									data-keyframe-playhead
								></div>
							{/if}
						</div>
					{/snippet}
				</ContextMenu.Trigger>
				<KeyframeContextMenuContent
					selectedCount={selectedIds.size}
					clipboardAvailable={keyframeSelectionStore.clipboard !== null}
					keyframeCount={allKeyframes.length}
					oncopy={() => copySelection()}
					oncut={() => copySelection(true)}
					onpaste={pasteClipboard}
					ondelete={removeSelection}
					onselectall={selectAll}
				/>
			</ContextMenu.Root>
		{/if}
		{#if view !== 'sheet'}
			<div class="graph">
				{#if activeProperty && activeRow}
					<KeyframeGraph
						{item}
						property={activeProperty}
						label={activeRow.label}
						currentFrame={timelineStore.currentFrame}
						fitRequest={store.graphFitRequest}
						{onscrub}
						onselect={(key) => {
							if (key) store.activeProperty = key.property;
						}}
						onsegment={(key, anchor) => {
							const targets = selectedIds.has(keyframeIdentity(key))
								? selectedSegments.map((entry) => ({
										property: entry.property,
										frame: entry.frame
									}))
								: [{ property: key.property, frame: key.frame }];
							openEasing(anchor, targets, { property: key.property, frame: key.frame });
						}}
						{onedit}
					/>
				{:else}
					<p class="empty">{m.video_editor_keyframe_empty_rows()}</p>
				{/if}
			</div>
		{/if}
	</div>
</section>

{#if easingMenu}
	<EasingPopover
		anchor={easingMenu.anchor}
		easing={easingMenu.easing}
		config={easingMenu.config}
		segmentCount={easingMenu.segments.length}
		onapply={applyEasing}
		onclose={() => (easingMenu = null)}
	/>
{/if}

<style>
	.keyframe-editor {
		display: flex;
		height: 100%;
		min-height: 0;
		flex-direction: column;
		container-type: inline-size;
		background: var(--video-editor-canvas);
		color: var(--video-editor-text);
	}
	.toolbar {
		display: flex;
		height: 2rem;
		flex-shrink: 0;
		align-items: center;
		gap: 0.25rem;
		overflow-x: auto;
		border-bottom: 1px solid var(--video-editor-border);
		background: var(--video-editor-panel);
		padding-inline: 0.5rem;
		scrollbar-width: none;
	}
	.title {
		max-width: 12rem;
		flex-shrink: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		font-weight: 600;
		margin-inline-end: 0.25rem;
	}
	.divider {
		width: 1px;
		height: 1rem;
		flex-shrink: 0;
		background: var(--video-editor-border);
		margin-inline: 0.125rem;
	}
	.spacer {
		flex: 1;
	}
	.status {
		min-width: 0;
		max-width: 16rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
	.tool {
		display: inline-flex;
		height: 1.5rem;
		min-width: 1.5rem;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		gap: 0.25rem;
		border-radius: 0.25rem;
		padding-inline: 0.3125rem;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
	.tool:hover:not(:disabled) {
		background: var(--video-editor-control-hover);
		color: var(--video-editor-text);
	}
	.tool:disabled {
		opacity: 0.4;
	}
	.tool:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: -1px;
	}
	.tool[data-pressed='true'] {
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.record-dot {
		width: 0.5625rem;
		height: 0.5625rem;
		border-radius: 999px;
		border: 1.5px solid var(--video-editor-record);
	}
	.tool[data-pressed='true'] .record-dot {
		background: var(--video-editor-record);
	}
	.tool[data-keyframe-tool='record'][data-pressed='true'] {
		background: color-mix(in oklch, var(--video-editor-record) 16%, transparent);
		color: var(--video-editor-text);
	}
	.toolbar > :global([role='radiogroup']) {
		flex-shrink: 0;
	}
	/* Narrow hosts (the Color keyframe column) keep icons and drop tool labels. */
	@container (max-width: 640px) {
		.tool-text {
			display: none;
		}
		.toolbar :global(.search) {
			width: 6rem;
		}
		.toolbar :global(.zoom),
		.title {
			display: none;
		}
	}
	.toolbar :global(.search) {
		height: 1.5rem;
		width: 8.5rem;
		flex-shrink: 0;
		border-radius: 0.25rem;
		border: 1px solid var(--video-editor-border);
		background: var(--video-editor-field);
		padding-inline: 0.375rem;
		font-size: 12px;
		box-shadow: none;
	}
	.toolbar :global(.zoom) {
		width: 5rem;
		flex-shrink: 0;
	}
	.body {
		display: flex;
		min-height: 0;
		flex: 1;
		flex-direction: column;
	}
	.sheet {
		position: relative;
		display: flex;
		min-height: 0;
		flex: 1;
		flex-direction: column;
	}
	.body[data-view='split'] .sheet,
	.body[data-view='split'] .graph {
		flex-basis: 50%;
	}
	.ruler-row {
		display: flex;
		height: 1.25rem;
		flex-shrink: 0;
		border-bottom: 1px solid var(--video-editor-border);
		background: var(--video-editor-panel);
	}
	.ruler-label {
		display: flex;
		flex-shrink: 0;
		align-items: center;
		border-inline-end: 1px solid var(--video-editor-border);
		padding-inline: 0.5rem;
		font-size: 11px;
		color: var(--video-editor-muted);
	}
	.ruler {
		position: relative;
		min-width: 0;
		flex: 1;
		overflow: hidden;
		cursor: ew-resize;
		touch-action: none;
	}
	.tick {
		position: absolute;
		top: 0;
		height: 100%;
		border-inline-start: 1px solid var(--video-editor-grid-strong);
		padding-inline-start: 0.1875rem;
		font-size: 11px;
		line-height: 1.25rem;
		font-variant-numeric: tabular-nums;
		color: var(--video-editor-ruler-text);
		white-space: nowrap;
	}
	.sheet-scroll {
		min-height: 0;
		flex: 1;
		overflow-y: auto;
		overflow-x: hidden;
	}
	.sheet-grid {
		display: flex;
	}
	.property-column {
		flex-shrink: 0;
		border-inline-end: 1px solid var(--video-editor-border);
		background: var(--video-editor-panel);
	}
	.lanes-column {
		position: relative;
		min-width: 0;
		flex: 1;
		/* Keys on the first frame may overhang the property column by half a key. */
		clip-path: inset(0 0 0 -8px);
		background: var(--video-editor-lane);
	}
	.group-header {
		display: flex;
		height: 100%;
		width: 100%;
		align-items: center;
		gap: 0.25rem;
		border-bottom: 1px solid var(--video-editor-grid);
		background: var(--video-editor-lane-alt);
		padding-inline: 0.375rem;
		text-align: start;
		font-size: 12px;
		font-weight: 600;
		color: var(--video-editor-text);
	}
	.group-header:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: -2px;
	}
	.group-label {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.group-count {
		font-weight: 400;
		font-size: 11px;
		color: var(--video-editor-muted);
		font-variant-numeric: tabular-nums;
	}
	.playhead {
		position: absolute;
		top: 0;
		bottom: 0;
		z-index: 4;
		width: 1px;
		pointer-events: none;
		background: var(--video-editor-playhead);
	}
	.graph {
		display: flex;
		min-height: 0;
		flex: 1;
		flex-direction: column;
		border-top: 1px solid var(--video-editor-border);
	}
	.empty {
		padding: 1rem;
		text-align: center;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
</style>
