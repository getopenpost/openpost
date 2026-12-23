<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { onDestroy, untrack } from 'svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { EditorColorEffectParams as GpuParamValues } from '#lib/editor-color-grade/rendering.ts';
	type GpuEffect = { id: string; enabled: boolean; params: GpuParamValues };
	import {
		CURVE_CHANNELS,
		CURVE_POINT_MIN_GAP,
		curvePointInsertIndex,
		curvePointsParamKey,
		evaluateMonotoneCurve,
		isIdentityCurve,
		readCurveChannelPoints,
		resetCurveChannelParams,
		sanitizeCurveChannelPoints,
		serializeCurveChannelPoints,
		type CurveChannel,
		type CurvePoint
	} from '#lib/editor-color-grade/curves.ts';

	let {
		gpuEffect,
		ondraft,
		oncommit,
		compact = false,
		activeChannel = $bindable<CurveChannel>('master')
	}: {
		gpuEffect: GpuEffect;
		ondraft: (params: GpuParamValues | null) => void;
		oncommit: (params: GpuParamValues) => void;
		compact?: boolean;
		activeChannel?: CurveChannel;
	} = $props();

	type ChannelDraft = Record<CurveChannel, CurvePoint[]>;
	interface DragState {
		channel: CurveChannel;
		index: number;
		pointerId: number;
		original: CurvePoint[];
	}

	const SIZE = 256;
	const SAMPLE_STEPS = 96;
	const MARKER_RADIUS_PX = 7;
	const POINT_HIT_SIZE_PX = 44;
	const channelColors = {
		master: '#e8e4dc',
		red: '#f87171',
		green: '#4ade80',
		blue: '#60a5fa'
	} satisfies Record<CurveChannel, string>;

	let svg = $state<SVGSVGElement>();
	let plotWidth = $state(SIZE);
	let plotHeight = $state(SIZE);
	let selectedPointIndex = $state<number | null>(null);
	let draft = $state<ChannelDraft>(readAllChannels({}));
	let drag = $state<DragState | null>(null);
	let keyboardDraft = $state<{
		channel: CurveChannel;
		index: number;
		commit: (params: GpuParamValues) => void;
		clearDraft: (params: GpuParamValues | null) => void;
	} | null>(null);
	let boundEffectId = $state('');
	let pendingPosition: CurvePoint | null = null;
	let dragFrame: number | null = null;
	let keyboardCommitTimer: ReturnType<typeof setTimeout> | null = null;

	const activePoints = $derived(draft[activeChannel]);
	const activeColor = $derived(channelColors[activeChannel]);
	const viewUnitsPerPixelX = $derived(SIZE / Math.max(1, plotWidth));
	const viewUnitsPerPixelY = $derived(SIZE / Math.max(1, plotHeight));
	const pointHitWidth = $derived(POINT_HIT_SIZE_PX * viewUnitsPerPixelX);
	const pointHitHeight = $derived(POINT_HIT_SIZE_PX * viewUnitsPerPixelY);
	const channelLabels = $derived<Record<CurveChannel, string>>({
		master: m.video_editor_curves_master(),
		red: m.video_editor_curves_red(),
		green: m.video_editor_curves_green(),
		blue: m.video_editor_curves_blue()
	});

	$effect(() => {
		if (!drag && !keyboardDraft) draft = readAllChannels(gpuEffect.params);
	});

	$effect(() => {
		const nextEffectId = gpuEffect.id;
		if (!boundEffectId) {
			boundEffectId = nextEffectId;
			return;
		}
		if (nextEffectId === boundEffectId) return;
		untrack(() => {
			commitKeyboardDraft();
			if (dragFrame !== null) cancelAnimationFrame(dragFrame);
			dragFrame = null;
			pendingPosition = null;
			drag = null;
			selectedPointIndex = null;
			boundEffectId = nextEffectId;
			draft = readAllChannels(gpuEffect.params);
			ondraft(null);
		});
	});

	function readAllChannels(params: GpuParamValues) {
		return {
			master: readCurveChannelPoints(params, 'master'),
			red: readCurveChannelPoints(params, 'red'),
			green: readCurveChannelPoints(params, 'green'),
			blue: readCurveChannelPoints(params, 'blue')
		} satisfies ChannelDraft;
	}

	function curvePath(points: readonly CurvePoint[]): string {
		const segments: string[] = [];
		for (let index = 0; index <= SAMPLE_STEPS; index++) {
			const x = index / SAMPLE_STEPS;
			const y = evaluateMonotoneCurve(points, x);
			segments.push(
				`${index === 0 ? 'M' : 'L'} ${(x * SIZE).toFixed(2)} ${((1 - y) * SIZE).toFixed(2)}`
			);
		}
		return segments.join(' ');
	}

	function normalizedPosition(clientX: number, clientY: number): CurvePoint | null {
		const rect = svg?.getBoundingClientRect();
		if (!rect || rect.width <= 0 || rect.height <= 0) return null;
		return {
			x: clamp((clientX - rect.left) / rect.width),
			y: clamp(1 - (clientY - rect.top) / rect.height)
		};
	}

	function movedPoints(
		points: readonly CurvePoint[],
		index: number,
		position: CurvePoint
	): CurvePoint[] | null {
		const current = points[index];
		if (!current) return null;
		const lastIndex = points.length - 1;
		let x = position.x;
		if (index === 0) x = 0;
		else if (index === lastIndex) x = 1;
		else {
			const previous = points[index - 1];
			const next = points[index + 1];
			if (!previous || !next) return null;
			x = Math.max(previous.x + CURVE_POINT_MIN_GAP, Math.min(next.x - CURVE_POINT_MIN_GAP, x));
		}
		return points.map((point, pointIndex) =>
			pointIndex === index ? { x, y: clamp(position.y) } : point
		);
	}

	function setChannelDraft(channel: CurveChannel, points: readonly CurvePoint[]): void {
		const next = sanitizeCurveChannelPoints(points);
		draft = { ...draft, [channel]: next };
		ondraft({ [curvePointsParamKey(channel)]: serializeCurveChannelPoints(next) });
	}

	function commitChannel(channel: CurveChannel, points: readonly CurvePoint[]): void {
		const next = sanitizeCurveChannelPoints(points);
		draft = { ...draft, [channel]: next };
		oncommit({ [curvePointsParamKey(channel)]: serializeCurveChannelPoints(next) });
		ondraft(null);
	}

	function insertIndex(points: readonly CurvePoint[], position: CurvePoint): number | null {
		return curvePointInsertIndex(points, position);
	}

	function beginNewPoint(event: PointerEvent): void {
		if (!gpuEffect.enabled || event.button !== 0 || drag) return;
		const position = normalizedPosition(event.clientX, event.clientY);
		if (!position) return;
		const points = draft[activeChannel];
		const index = insertIndex(points, position);
		if (index === null) return;
		event.preventDefault();
		const next = [...points.slice(0, index), position, ...points.slice(index)];
		setChannelDraft(activeChannel, next);
		selectedPointIndex = index;
		drag = { channel: activeChannel, index, pointerId: event.pointerId, original: points };
		try {
			svg?.setPointerCapture(event.pointerId);
		} catch {
			// Synthetic test events and interrupted pointers may not own capture.
		}
	}

	function beginPointDrag(event: PointerEvent, index: number): void {
		if (!gpuEffect.enabled || event.button !== 0 || drag) return;
		event.preventDefault();
		event.stopPropagation();
		const points = draft[activeChannel];
		selectedPointIndex = index;
		const interior = index > 0 && index < points.length - 1;
		if (event.detail >= 2 && interior) {
			commitChannel(
				activeChannel,
				points.filter((_, pointIndex) => pointIndex !== index)
			);
			selectedPointIndex = null;
			return;
		}
		drag = { channel: activeChannel, index, pointerId: event.pointerId, original: points };
		try {
			svg?.setPointerCapture(event.pointerId);
		} catch {
			// Synthetic test events and interrupted pointers may not own capture.
		}
	}

	function flushDrag(): void {
		dragFrame = null;
		if (!drag || !pendingPosition) return;
		const next = movedPoints(draft[drag.channel], drag.index, pendingPosition);
		if (next) setChannelDraft(drag.channel, next);
	}

	function handlePointerMove(event: PointerEvent): void {
		if (!drag || drag.pointerId !== event.pointerId) return;
		pendingPosition = normalizedPosition(event.clientX, event.clientY);
		if (pendingPosition && dragFrame === null) dragFrame = requestAnimationFrame(flushDrag);
	}

	function finishPointer(event: PointerEvent): void {
		const state = drag;
		if (!state || state.pointerId !== event.pointerId) return;
		if (dragFrame !== null) cancelAnimationFrame(dragFrame);
		dragFrame = null;
		const position = normalizedPosition(event.clientX, event.clientY) ?? pendingPosition;
		const next = position ? movedPoints(draft[state.channel], state.index, position) : null;
		commitChannel(state.channel, next ?? draft[state.channel]);
		pendingPosition = null;
		drag = null;
		if (svg?.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
	}

	function cancelPointer(event: PointerEvent): void {
		const state = drag;
		if (!state || state.pointerId !== event.pointerId) return;
		if (dragFrame !== null) cancelAnimationFrame(dragFrame);
		dragFrame = null;
		pendingPosition = null;
		draft = { ...draft, [state.channel]: state.original };
		drag = null;
		ondraft(null);
	}

	/**
	 * Pure arrow/PageUp/PageDown/Home/End delta for one curve point so the
	 * keyboard-move hot path stays a flat switch instead of a nested ternary
	 * chain. Returns null for keys that do not move the point.
	 */
	function curveKeyboardDelta(
		key: string,
		pointY: number,
		step: number,
		largeStep: number
	): { x: number; y: number } | null {
		switch (key) {
			case 'ArrowLeft':
				return { x: -step, y: 0 };
			case 'ArrowRight':
				return { x: step, y: 0 };
			case 'ArrowDown':
				return { x: 0, y: -step };
			case 'ArrowUp':
				return { x: 0, y: step };
			case 'PageDown':
				return { x: 0, y: -largeStep };
			case 'PageUp':
				return { x: 0, y: largeStep };
			case 'Home':
				return { x: 0, y: -pointY };
			case 'End':
				return { x: 0, y: 1 - pointY };
			default:
				return null;
		}
	}

	function movePointByKeyboard(event: KeyboardEvent, index: number): void {
		const deletingPoint = event.key === 'Delete' || event.key === 'Backspace';
		// Protected endpoints still own deletion keys, so they cannot delete editor content.
		if (deletingPoint) event.preventDefault();
		if (!gpuEffect.enabled) return;
		const points = draft[activeChannel];
		const point = points[index];
		if (!point) return;
		if (deletingPoint) {
			if (index === 0 || index === points.length - 1) return;
			cancelKeyboardCommit();
			commitChannel(
				activeChannel,
				points.filter((_, pointIndex) => pointIndex !== index)
			);
			selectedPointIndex = null;
			return;
		}
		if (event.key === 'Escape' && keyboardDraft) {
			event.preventDefault();
			cancelKeyboardCommit();
			draft = readAllChannels(gpuEffect.params);
			ondraft(null);
			return;
		}
		const step = event.altKey ? 0.001 : event.shiftKey ? 0.05 : 0.01;
		const largeStep = event.altKey ? 0.01 : event.shiftKey ? 0.5 : 0.1;
		const delta = curveKeyboardDelta(event.key, point.y, step, largeStep);
		if (!delta) return;
		event.preventDefault();
		const next = movedPoints(points, index, { x: point.x + delta.x, y: point.y + delta.y });
		if (!next) return;
		keyboardDraft ??= { channel: activeChannel, index, commit: oncommit, clearDraft: ondraft };
		setChannelDraft(activeChannel, next);
		if (keyboardCommitTimer) clearTimeout(keyboardCommitTimer);
		keyboardCommitTimer = setTimeout(commitKeyboardDraft, 250);
	}

	function commitKeyboardDraft(): void {
		const pending = keyboardDraft;
		if (!pending) return;
		const channel = pending.channel;
		keyboardDraft = null;
		if (keyboardCommitTimer) clearTimeout(keyboardCommitTimer);
		keyboardCommitTimer = null;
		const next = sanitizeCurveChannelPoints(draft[channel]);
		draft = { ...draft, [channel]: next };
		pending.commit({ [curvePointsParamKey(channel)]: serializeCurveChannelPoints(next) });
		pending.clearDraft(null);
	}

	function cancelKeyboardCommit(): void {
		if (keyboardCommitTimer) clearTimeout(keyboardCommitTimer);
		keyboardCommitTimer = null;
		keyboardDraft = null;
	}

	function resetActiveChannel(): void {
		cancelKeyboardCommit();
		selectedPointIndex = null;
		oncommit(resetCurveChannelParams(activeChannel));
		ondraft(null);
		draft = readAllChannels({ ...gpuEffect.params, ...resetCurveChannelParams(activeChannel) });
	}

	function selectChannel(channel: CurveChannel): void {
		commitKeyboardDraft();
		selectedPointIndex = null;
		activeChannel = channel;
	}

	function removeSelectedPoint(): void {
		const index = selectedPointIndex;
		if (index === null || index <= 0 || index >= activePoints.length - 1) return;
		commitChannel(
			activeChannel,
			activePoints.filter((_, pointIndex) => pointIndex !== index)
		);
		selectedPointIndex = null;
	}

	function clamp(value: number): number {
		return Math.max(0, Math.min(1, value));
	}

	onDestroy(() => {
		if (dragFrame !== null) cancelAnimationFrame(dragFrame);
		commitKeyboardDraft();
		ondraft(null);
	});
</script>

<div
	class="bg-[var(--video-editor-panel)] {compact
		? 'flex h-full min-h-0 gap-2 p-1'
		: 'mt-2 rounded-lg border border-[var(--video-editor-border)] p-2'}"
>
	<div
		class={[
			'segments [--thumb-fill:var(--video-editor-selection)] [--thumb-shadow:none]',
			compact ? 'flex w-20 shrink-0 flex-col gap-1' : 'mb-2 grid grid-cols-4 items-center gap-1'
		]}
		{@attach segments}
	>
		<span class="sr-only">
			{m.video_editor_curves_channel()}
		</span>
		{#each CURVE_CHANNELS as channel (channel)}
			<button
				type="button"
				class={`${compact ? 'h-7 w-full truncate px-2 text-start text-xs' : 'min-h-11 min-w-11 px-2 text-xs'} rounded font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] ${activeChannel === channel ? 'text-[var(--video-editor-selection-text)]' : 'text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)]'}`}
				disabled={!gpuEffect.enabled || drag !== null}
				aria-label={channelLabels[channel]}
				title={channelLabels[channel]}
				aria-pressed={activeChannel === channel}
				onclick={() => selectChannel(channel)}
			>
				{channelLabels[channel]}
			</button>
		{/each}
		<button
			type="button"
			class="flex {compact
				? 'size-6'
				: 'col-start-3 size-11 justify-self-end'} items-center justify-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-35"
			disabled={!gpuEffect.enabled ||
				drag !== null ||
				selectedPointIndex === null ||
				selectedPointIndex === 0 ||
				selectedPointIndex === activePoints.length - 1}
			aria-label={m.video_editor_curves_remove_point()}
			title={m.video_editor_curves_remove_point()}
			onclick={removeSelectedPoint}
		>
			<ThemeIcon role="delete" class="size-4" />
		</button>
		<button
			type="button"
			class="flex {compact
				? 'size-6'
				: 'size-11 justify-self-end'} items-center justify-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-35"
			disabled={!gpuEffect.enabled || drag !== null || isIdentityCurve(activePoints)}
			aria-label={m.video_editor_curves_reset_channel({ channel: channelLabels[activeChannel] })}
			title={m.video_editor_curves_reset_channel({ channel: channelLabels[activeChannel] })}
			onclick={resetActiveChannel}
		>
			<ThemeIcon role="undo" class="size-4" />
		</button>
	</div>

	<div
		bind:clientWidth={plotWidth}
		bind:clientHeight={plotHeight}
		class="relative overflow-hidden rounded-md border border-white/10 bg-black/55 {compact
			? 'aspect-square h-full min-h-0 max-w-full'
			: 'aspect-square w-full'}"
		data-editor-protected="curves"
	>
		<svg
			bind:this={svg}
			viewBox={`0 0 ${SIZE} ${SIZE}`}
			preserveAspectRatio={compact ? 'none' : 'xMidYMid meet'}
			class={gpuEffect.enabled
				? 'size-full touch-none select-none'
				: 'pointer-events-none size-full opacity-55'}
			role="group"
			aria-label={m.video_editor_curves_editor({ channel: channelLabels[activeChannel] })}
			data-curves-editor
			onpointerdown={beginNewPoint}
			onpointermove={handlePointerMove}
			onpointerup={finishPointer}
			onpointercancel={cancelPointer}
			onlostpointercapture={cancelPointer}
		>
			<rect width={SIZE} height={SIZE} fill="transparent" class="cursor-crosshair" />
			{#each [0.25, 0.5, 0.75] as position (position)}
				<line
					x1={position * SIZE}
					y1="0"
					x2={position * SIZE}
					y2={SIZE}
					stroke="rgba(148,163,184,0.2)"
					vector-effect="non-scaling-stroke"
				/>
				<line
					x1="0"
					y1={position * SIZE}
					x2={SIZE}
					y2={position * SIZE}
					stroke="rgba(148,163,184,0.2)"
					vector-effect="non-scaling-stroke"
				/>
			{/each}
			<path
				d={`M 0 ${SIZE} L ${SIZE} 0`}
				stroke="rgba(148,163,184,0.35)"
				stroke-dasharray="4 4"
				vector-effect="non-scaling-stroke"
				fill="none"
			/>
			{#if activeChannel === 'master'}
				{#each CURVE_CHANNELS.slice(1) as channel (channel)}
					<path
						d={curvePath(draft[channel])}
						stroke={channelColors[channel]}
						stroke-width="1.25"
						vector-effect="non-scaling-stroke"
						opacity="0.3"
						fill="none"
					/>
				{/each}
			{:else}
				<path
					d={curvePath(draft.master)}
					stroke={channelColors.master}
					stroke-width="1.25"
					stroke-dasharray="5 4"
					vector-effect="non-scaling-stroke"
					opacity="0.35"
					fill="none"
				/>
			{/if}
			<path
				d={curvePath(activePoints)}
				stroke={activeColor}
				stroke-width="2"
				vector-effect="non-scaling-stroke"
				fill="none"
			/>
			{#each activePoints as point, index (`${activeChannel}-${index}`)}
				<line
					x1={point.x * SIZE}
					y1={SIZE}
					x2={point.x * SIZE}
					y2={(1 - point.y) * SIZE}
					stroke={activeColor}
					opacity="0.18"
					vector-effect="non-scaling-stroke"
				/>
				<rect
					x={Math.max(0, Math.min(SIZE - pointHitWidth, point.x * SIZE - pointHitWidth / 2))}
					y={Math.max(
						0,
						Math.min(SIZE - pointHitHeight, (1 - point.y) * SIZE - pointHitHeight / 2)
					)}
					width={pointHitWidth}
					height={pointHitHeight}
					rx={pointHitWidth / 2}
					ry={pointHitHeight / 2}
					fill="transparent"
					stroke={selectedPointIndex === index ? '#ffffff' : 'transparent'}
					stroke-width="2"
					vector-effect="non-scaling-stroke"
					class="cursor-move focus:outline-none focus-visible:stroke-[oklch(0.85_0.14_85)] focus-visible:stroke-[4px]"
					data-curve-point={index}
					tabindex={gpuEffect.enabled ? 0 : -1}
					role="slider"
					aria-label={m.video_editor_curves_point({
						channel: channelLabels[activeChannel],
						index: index + 1
					})}
					aria-valuemin="0"
					aria-valuemax="100"
					aria-valuenow={Math.round(point.y * 100)}
					aria-valuetext={m.video_editor_curves_point_value({
						input: Math.round(point.x * 100),
						output: Math.round(point.y * 100)
					})}
					onpointerdown={(event) => beginPointDrag(event, index)}
					onkeydown={(event) => movePointByKeyboard(event, index)}
					onfocus={() => (selectedPointIndex = index)}
					onblur={commitKeyboardDraft}
				></rect>
				<ellipse
					cx={point.x * SIZE}
					cy={(1 - point.y) * SIZE}
					rx={MARKER_RADIUS_PX * viewUnitsPerPixelX}
					ry={MARKER_RADIUS_PX * viewUnitsPerPixelY}
					fill={activeColor}
					stroke="rgba(3,7,18,0.95)"
					stroke-width="2"
					vector-effect="non-scaling-stroke"
					pointer-events="none"
					data-curve-marker={index}
				></ellipse>
			{/each}
		</svg>
	</div>
	{#if !compact}
		<p class="mt-1.5 text-[10px] leading-4 text-[var(--video-editor-muted)]">
			{m.video_editor_curves_hint()}
		</p>
	{/if}
</div>
