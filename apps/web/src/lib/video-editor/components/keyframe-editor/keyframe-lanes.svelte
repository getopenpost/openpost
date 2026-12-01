<script lang="ts" module>
	import type { EditorKeyframe } from '#lib/video-editor/timeline/keyframe-editor.ts';
	import type { KeyframeProperty } from '#lib/video-editor/project/types.ts';
	import type { KeyframeRow } from './keyframe-rows';

	/** One line of the sheet; the property column and the lanes render the same lines. */
	export type KeyframeLine =
		| {
				kind: 'group';
				group: string;
				label: string;
				collapsed: boolean;
				properties: KeyframeProperty[];
		  }
		| { kind: 'row'; row: KeyframeRow };

	export interface KeyframeSegment {
		property: KeyframeProperty;
		start: EditorKeyframe;
		end: EditorKeyframe;
	}
</script>

<script lang="ts">
	/**
	 * Keyframe lanes on the host's time scale. Click selects (Shift adds,
	 * Ctrl/Cmd toggles), drag moves the selection with snapping to the
	 * playhead and other keys (Ctrl/Cmd skips snapping), Alt-drag on a
	 * selected key scales the selection's timing around its opposite edge,
	 * dragging empty space draws a marquee, and double-click adds a key.
	 * Segment bars between keys open the easing picker.
	 */
	import { mergeProps } from 'bits-ui';
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		keyframeIdentity,
		marqueeSelection
	} from '#lib/video-editor/timeline/keyframe-editor.ts';
	import {
		buildDopesheetRetimePreview,
		type BlockedFrameRange
	} from '#lib/video-editor/timeline/keyframe-dopesheet.ts';
	import { buildScaleRetimePreview } from '#lib/video-editor/timeline/keyframe-scale-retime.ts';
	import { easingFamily } from '#lib/video-editor/timeline/easing.ts';
	import { moveKeyframes, scaleKeyframes } from '#lib/video-editor/timeline/actions/keyframes.ts';
	import { easingHint, easingLabel } from './easing-labels';

	let {
		item,
		lines,
		keyframesByProperty,
		allKeyframes,
		selectedIds,
		lockedProperties,
		blockedRanges,
		frameToX,
		pxPerFrame,
		width,
		rowHeight,
		relativePlayhead,
		openSegment,
		onselection,
		onscrub,
		onsegment,
		onaddkey,
		onstatus,
		onedit
	}: {
		item: TimelineItem;
		lines: readonly KeyframeLine[];
		keyframesByProperty: ReadonlyMap<KeyframeProperty, EditorKeyframe[]>;
		allKeyframes: readonly EditorKeyframe[];
		selectedIds: ReadonlySet<string>;
		lockedProperties: ReadonlySet<KeyframeProperty>;
		blockedRanges: readonly BlockedFrameRange[];
		/** Lane x of an absolute timeline frame. */
		frameToX: (absoluteFrame: number) => number;
		pxPerFrame: number;
		width: number;
		rowHeight: number;
		/** Parked item-relative playhead, for snapping. */
		relativePlayhead: number;
		openSegment: { property: KeyframeProperty; frame: number } | null;
		onselection: (ids: Set<string>, primary?: EditorKeyframe) => void;
		onscrub: (absoluteFrame: number) => void;
		onsegment: (segment: KeyframeSegment, anchor: HTMLElement) => void;
		onaddkey: (property: KeyframeProperty, frame: number) => void;
		onstatus: (text: string) => void;
		onedit: () => void;
	} = $props();

	const DRAG_THRESHOLD = 3;
	const SNAP_PX = 8;
	const MIN_SEGMENT_PX = 12;

	type Gesture =
		| {
				kind: 'move' | 'scale';
				pointerId: number;
				startX: number;
				anchor: EditorKeyframe;
				/** Scale pivot (item-relative), the selection edge opposite the dragged key. */
				pivot: number;
				started: boolean;
				deltaFrames: number;
				scale: number;
		  }
		| {
				kind: 'marquee';
				pointerId: number;
				startX: number;
				startY: number;
				originX: number;
				originY: number;
				mode: 'replace' | 'add' | 'toggle';
				base: ReadonlySet<string>;
				started: boolean;
		  };

	let root = $state<HTMLDivElement | null>(null);
	// Gesture bookkeeping is plain data; only the preview is reactive.
	let gesture: Gesture | null = null;
	let previewFrames = $state.raw<ReadonlyMap<string, number> | null>(null);
	let marquee = $state.raw<{ left: number; top: number; width: number; height: number } | null>(
		null
	);

	const segmentsByProperty = $derived.by(() => {
		const result = new Map<KeyframeProperty, KeyframeSegment[]>();
		for (const [property, keys] of keyframesByProperty) {
			const segments: KeyframeSegment[] = [];
			for (let index = 0; index < keys.length - 1; index++) {
				const start = keys[index]!;
				const end = keys[index + 1]!;
				if (end.frame > start.frame) segments.push({ property, start, end });
			}
			result.set(property, segments);
		}
		return result;
	});

	/** Distinct key frames per group, for the summary lane on group headers. */
	function groupFrames(properties: readonly KeyframeProperty[]): number[] {
		const frames = new Set<number>();
		for (const property of properties)
			for (const key of keyframesByProperty.get(property) ?? []) frames.add(key.frame);
		return [...frames].sort((left, right) => left - right);
	}

	function x(frame: number): number {
		return frameToX(item.from + frame);
	}

	function frameAtX(localX: number): number {
		const frame = Math.round((localX - x(0)) / Math.max(0.0001, pxPerFrame));
		return Math.max(0, Math.min(item.durationInFrames - 1, frame));
	}

	function displayFrame(key: EditorKeyframe): number {
		return previewFrames?.get(keyframeIdentity(key)) ?? key.frame;
	}

	function capture(target: EventTarget | null, pointerId: number): void {
		if (!(target instanceof Element)) return;
		try {
			target.setPointerCapture(pointerId);
		} catch {
			// Synthetic or interrupted pointer sequences may not own capture.
		}
	}

	function selectionFor(key: EditorKeyframe, event: PointerEvent): Set<string> {
		const id = keyframeIdentity(key);
		if (event.ctrlKey || event.metaKey) {
			const next = new Set(selectedIds);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		}
		if (event.shiftKey) return new Set([...selectedIds, id]);
		return selectedIds.has(id) ? new Set(selectedIds) : new Set([id]);
	}

	function startKeyDrag(key: EditorKeyframe, event: PointerEvent): void {
		if (event.button !== 0 || lockedProperties.has(key.property)) return;
		event.preventDefault();
		event.stopPropagation();
		const selection = selectionFor(key, event);
		onselection(selection, key);
		if (!selection.has(keyframeIdentity(key)) || event.ctrlKey || event.metaKey) return;
		capture(event.currentTarget, event.pointerId);
		const frames = allKeyframes
			.filter((candidate) => selection.has(keyframeIdentity(candidate)))
			.map((candidate) => candidate.frame);
		const first = Math.min(...frames);
		const last = Math.max(...frames);
		const scaling = event.altKey && last > first;
		gesture = {
			kind: scaling ? 'scale' : 'move',
			pointerId: event.pointerId,
			startX: event.clientX,
			anchor: key,
			pivot: key.frame - first >= last - key.frame ? first : last,
			started: false,
			deltaFrames: 0,
			scale: 1
		};
	}

	function startMarquee(event: PointerEvent): void {
		if (event.button !== 0 || !root || event.detail > 1) return;
		event.preventDefault();
		capture(event.currentTarget, event.pointerId);
		const rect = root.getBoundingClientRect();
		gesture = {
			kind: 'marquee',
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			originX: rect.left,
			originY: rect.top,
			mode: event.shiftKey ? 'add' : event.ctrlKey || event.metaKey ? 'toggle' : 'replace',
			base: new Set(selectedIds),
			started: false
		};
	}

	function nearestSnap(value: number, targets: readonly number[], threshold: number): number {
		let best = value;
		let distance = threshold;
		for (const target of targets) {
			const next = Math.abs(target - value);
			if (next <= distance) {
				distance = next;
				best = target;
			}
		}
		return best;
	}

	function onPointerMove(event: PointerEvent): void {
		const active = gesture;
		if (!active || active.pointerId !== event.pointerId) return;
		if (active.kind === 'marquee') {
			moveMarquee(active, event);
			return;
		}
		const deltaX = event.clientX - active.startX;
		if (!active.started && Math.abs(deltaX) <= DRAG_THRESHOLD) return;
		active.started = true;
		let deltaFrames = Math.round(deltaX / Math.max(0.0001, pxPerFrame));
		if (!event.ctrlKey && !event.metaKey) {
			const candidate = active.anchor.frame + deltaFrames;
			const targets = [
				relativePlayhead,
				...allKeyframes
					.filter((key) => !selectedIds.has(keyframeIdentity(key)))
					.map((key) => key.frame)
			];
			deltaFrames += nearestSnap(candidate, targets, SNAP_PX / pxPerFrame) - candidate;
		}
		if (active.kind === 'move') {
			const preview = buildDopesheetRetimePreview({
				keyframes: allKeyframes,
				selectionIds: selectedIds,
				lockedProperties,
				requestedDeltaFrames: deltaFrames,
				totalFrames: item.durationInFrames,
				blockedRanges
			});
			active.deltaFrames = deltaFrames;
			previewFrames = preview.frames;
			const delta = preview.appliedDeltaFrames;
			onstatus(
				m.video_editor_keyframe_sheet_status_drag({
					count: selectedIds.size,
					delta: `${delta >= 0 ? '+' : ''}${delta}`
				})
			);
			return;
		}
		const span = active.anchor.frame - active.pivot;
		const scale = span === 0 ? 1 : Math.max(0.02, (span + deltaFrames) / span);
		const preview = buildScaleRetimePreview({
			keyframes: allKeyframes,
			selectionIds: selectedIds,
			lockedProperties,
			anchorFrame: active.pivot,
			requestedScale: scale,
			totalFrames: item.durationInFrames,
			blockedRanges
		});
		active.scale = scale;
		previewFrames = preview.frames;
		onstatus(
			m.video_editor_keyframe_sheet_status_scaled({
				count: selectedIds.size,
				scale: preview.appliedScale.toFixed(2)
			})
		);
	}

	function moveMarquee(active: Extract<Gesture, { kind: 'marquee' }>, event: PointerEvent): void {
		if (
			!active.started &&
			Math.hypot(event.clientX - active.startX, event.clientY - active.startY) <= DRAG_THRESHOLD
		)
			return;
		active.started = true;
		const left = Math.min(active.startX, event.clientX) - active.originX;
		const right = Math.max(active.startX, event.clientX) - active.originX;
		const top = Math.min(active.startY, event.clientY) - active.originY;
		const bottom = Math.max(active.startY, event.clientY) - active.originY;
		marquee = { left, top, width: right - left, height: bottom - top };
		const hits: string[] = [];
		lines.forEach((line, index) => {
			const rowTop = index * rowHeight;
			if (line.kind !== 'row' || rowTop + rowHeight < top || rowTop > bottom) return;
			if (lockedProperties.has(line.row.property)) return;
			for (const key of keyframesByProperty.get(line.row.property) ?? []) {
				const keyX = x(key.frame);
				if (keyX >= left - 5 && keyX <= right + 5) hits.push(keyframeIdentity(key));
			}
		});
		onselection(marqueeSelection(active.mode, active.base, hits));
		onstatus(m.video_editor_keyframe_sheet_status_marquee({ count: hits.length }));
	}

	function onPointerUp(event: PointerEvent): void {
		const active = gesture;
		if (!active || active.pointerId !== event.pointerId) return;
		gesture = null;
		marquee = null;
		previewFrames = null;
		if (active.kind === 'marquee') {
			if (!active.started && active.mode === 'replace') {
				onselection(new Set());
				onscrub(item.from + frameAtX(active.startX - active.originX));
			}
			return;
		}
		if (!active.started) {
			onscrub(item.from + active.anchor.frame);
			return;
		}
		const changed =
			active.kind === 'move'
				? moveKeyframes(item.id, selectedIds, active.deltaFrames, { lockedProperties })
				: scaleKeyframes(item.id, selectedIds, active.pivot, active.scale, { lockedProperties });
		if (changed !== null) onedit();
	}

	function onPointerCancel(event: PointerEvent): void {
		if (gesture?.pointerId !== event.pointerId) return;
		gesture = null;
		marquee = null;
		previewFrames = null;
	}

	function onDoubleClick(event: MouseEvent): void {
		if (!root || !(event.target instanceof Element)) return;
		if (event.target.closest('[data-key-id], [data-segment-start]')) return;
		const rect = root.getBoundingClientRect();
		const line = lines[Math.floor((event.clientY - rect.top) / rowHeight)];
		if (line?.kind !== 'row' || lockedProperties.has(line.row.property)) return;
		onaddkey(line.row.property, frameAtX(event.clientX - rect.left));
	}

	function onSegmentKey(segment: KeyframeSegment, event: KeyboardEvent): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		if (event.currentTarget instanceof HTMLElement) onsegment(segment, event.currentTarget);
	}

	function onKeyKey(key: EditorKeyframe, event: KeyboardEvent): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		onselection(new Set([keyframeIdentity(key)]), key);
		onscrub(item.from + key.frame);
	}

	function segmentVisible(segment: KeyframeSegment): boolean {
		const left = x(segment.start.frame);
		const right = x(segment.end.frame);
		return right >= 0 && left <= width && right - left >= MIN_SEGMENT_PX;
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	bind:this={root}
	class="lanes"
	style:height="{lines.length * rowHeight}px"
	onpointerdown={startMarquee}
	onpointermove={onPointerMove}
	onpointerup={onPointerUp}
	onpointercancel={onPointerCancel}
	ondblclick={onDoubleClick}
	data-keyframe-lanes
>
	{#each blockedRanges as blocked, index (`${blocked.start}:${blocked.end}:${index}`)}
		<div
			class="blocked"
			style:left="{x(blocked.start)}px"
			style:width="{Math.max(1, (blocked.end - blocked.start) * pxPerFrame)}px"
			data-keyframe-blocked
		></div>
	{/each}
	{#each lines as line, index (line.kind === 'group' ? `g:${line.group}` : line.row.property)}
		<div
			class="lane"
			class:lane-group={line.kind === 'group'}
			style:top="{index * rowHeight}px"
			style:height="{rowHeight}px"
			data-lane={line.kind === 'group' ? line.group : line.row.property}
		>
			{#if line.kind === 'group'}
				{#each groupFrames(line.properties) as frame (frame)}
					{@const left = x(frame)}
					{#if left >= -6 && left <= width + 6}
						<span class="summary-key" style:left="{left}px" aria-hidden="true"></span>
					{/if}
				{/each}
			{:else}
				{@const property = line.row.property}
				{@const locked = lockedProperties.has(property)}
				{#each segmentsByProperty.get(property) ?? [] as segment (keyframeIdentity(segment.start))}
					{#if segmentVisible(segment)}
						{@const left = x(displayFrame(segment.start))}
						{@const right = x(displayFrame(segment.end))}
						<Tip
							label={easingLabel(segment.start.easing)}
							hint={easingHint(segment.start.easing)}
							side="top"
						>
							{#snippet trigger(props)}
								<button
									{...mergeProps(props, {
										onpointerdown: (event: PointerEvent) => event.stopPropagation(),
										onclick: (event: MouseEvent) =>
											onsegment(segment, event.currentTarget as HTMLElement),
										onkeydown: (event: KeyboardEvent) => onSegmentKey(segment, event)
									})}
									type="button"
									class="segment"
									data-family={easingFamily(segment.start.easing)}
									data-open={openSegment?.property === property &&
										openSegment.frame === segment.start.frame}
									style:left="{left + 6}px"
									style:width="{Math.max(2, right - left - 12)}px"
									aria-label={m.video_editor_keyframe_sheet_segment_easing({
										property: line.row.label,
										from: segment.start.frame,
										to: segment.end.frame,
										easing: easingLabel(segment.start.easing)
									})}
									disabled={locked}
									data-segment-start={segment.start.frame}
								></button>
							{/snippet}
						</Tip>
					{/if}
				{/each}
				{#each keyframesByProperty.get(property) ?? [] as key (keyframeIdentity(key))}
					{@const left = x(displayFrame(key))}
					{#if left >= -8 && left <= width + 8}
						<Tip
							label={m.video_editor_keyframe_sheet_point({
								property: line.row.label,
								frame: key.frame
							})}
							hint={m.video_editor_keyframe_key_hint()}
							side="top"
						>
							{#snippet trigger(props)}
								<button
									{...mergeProps(props, {
										onpointerdown: (event: PointerEvent) => startKeyDrag(key, event),
										onkeydown: (event: KeyboardEvent) => onKeyKey(key, event)
									})}
									type="button"
									class="key"
									data-selected={selectedIds.has(keyframeIdentity(key))}
									data-key-id={keyframeIdentity(key)}
									style:left="{left}px"
									aria-label={m.video_editor_keyframe_sheet_point({
										property: line.row.label,
										frame: key.frame
									})}
									aria-pressed={selectedIds.has(keyframeIdentity(key))}
									disabled={locked}
								></button>
							{/snippet}
						</Tip>
					{/if}
				{/each}
			{/if}
		</div>
	{/each}
	{#if marquee}
		<div
			class="marquee"
			style:left="{marquee.left}px"
			style:top="{marquee.top}px"
			style:width="{marquee.width}px"
			style:height="{marquee.height}px"
			data-keyframe-marquee
		></div>
	{/if}
</div>

<style>
	.lanes {
		position: relative;
		touch-action: none;
		user-select: none;
	}
	.lane {
		position: absolute;
		inset-inline: 0;
		border-bottom: 1px solid var(--video-editor-grid);
	}
	.lane-group {
		background: var(--video-editor-lane-alt);
	}
	.blocked {
		position: absolute;
		inset-block: 0;
		pointer-events: none;
		background: repeating-linear-gradient(
			135deg,
			var(--video-editor-accent-faint) 0 3px,
			transparent 3px 6px
		);
	}
	.summary-key {
		position: absolute;
		top: 50%;
		width: 0.4375rem;
		height: 0.4375rem;
		transform: translate(-50%, -50%) rotate(45deg);
		background: var(--video-editor-keyframe-idle);
		pointer-events: none;
	}
	.key {
		position: absolute;
		top: 50%;
		z-index: 2;
		width: 0.625rem;
		height: 0.625rem;
		transform: translate(-50%, -50%) rotate(45deg);
		border: 1px solid var(--video-editor-keyframe-outline);
		background: var(--video-editor-keyframe);
		cursor: grab;
	}
	.key[data-selected='true'] {
		background: var(--video-editor-keyframe-selected);
		box-shadow: 0 0 0 2px var(--video-editor-accent-soft);
	}
	.key:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
	}
	.key:disabled {
		cursor: not-allowed;
		opacity: 0.45;
	}
	.segment {
		position: absolute;
		top: 50%;
		z-index: 1;
		height: 0.375rem;
		transform: translateY(-50%);
		border-radius: 999px;
		background: var(--video-editor-easing-linear);
		opacity: 0.75;
	}
	.segment[data-family='ease'] {
		background: var(--video-editor-easing-ease);
	}
	.segment[data-family='spring'] {
		background: var(--video-editor-easing-spring);
	}
	.segment[data-family='custom'] {
		background: var(--video-editor-easing-custom);
	}
	.segment[data-family='hold'] {
		background: repeating-linear-gradient(
			90deg,
			var(--video-editor-easing-hold) 0 4px,
			transparent 4px 7px
		);
	}
	.segment:hover:not(:disabled),
	.segment[data-open='true'] {
		opacity: 1;
		height: 0.5rem;
		box-shadow: 0 0 0 1px var(--video-editor-accent-strong);
	}
	.segment:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
		opacity: 1;
	}
	.marquee {
		position: absolute;
		z-index: 3;
		pointer-events: none;
		border: 1px solid var(--video-editor-accent-strong);
		background: var(--video-editor-accent-soft);
	}
	@media (pointer: coarse) {
		.segment::before {
			content: '';
			position: absolute;
			inset: -1rem 0;
		}
	}
</style>
