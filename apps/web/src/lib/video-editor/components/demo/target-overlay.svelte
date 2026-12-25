<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../../commands/registry.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';
	import { demoSession } from '../../demo/session.svelte.ts';
	import { editorSelection } from '../../editor-selection.svelte.ts';
	import {
		geometry,
		mapCanvas,
		travel,
		viewport,
		toSlot,
		unit
	} from '../../demo/focus-geometry.ts';
	import { screenFrame } from '../../demo/demo-frame.ts';
	import { sourceBoundary } from '../../demo/focus-timeline.ts';
	import { frameToSourceSeconds } from '../../media/render-plan.ts';
	import type { TimelineItem } from '../../project/types.ts';
	let {
		item,
		width,
		height,
		frame
	}: { item: TimelineItem; width: number; height: number; frame: number } = $props();
	const fps = $derived(timelineStore.fps);
	const g = $derived(geometry(item, width, height));
	const current = $derived(
		screenFrame(item, {
			frame,
			fps,
			width,
			height,
			items: timelineStore.items,
			tracks: timelineStore.pointerTracks
		}).view
	);
	const existing = $derived(
		item.demo?.role === 'screen' && demoSession.target?.focusId
			? item.demo.focus?.find((z) => z.id === demoSession.target?.focusId)
			: undefined
	);
	let aim = $state({ x: 0.5, y: 0.5 });
	let drag = $state<{
		startClientX: number;
		startClientY: number;
		startAim: { x: number; y: number };
		active: boolean;
	} | null>(null);
	const draggedRegion = $derived.by(() => {
		if (!drag?.active) return null;
		const x = Math.min(drag.startAim.x, aim.x);
		const y = Math.min(drag.startAim.y, aim.y);
		const w = Math.abs(aim.x - drag.startAim.x);
		const h = Math.abs(aim.y - drag.startAim.y);
		if (w < 0.01 && h < 0.01) return null;
		return { x, y, width: w, height: h };
	});
	const resolvedAim = $derived(
		draggedRegion
			? {
					x: draggedRegion.x + draggedRegion.width / 2,
					y: draggedRegion.y + draggedRegion.height / 2
				}
			: aim
	);
	const resolvedZoom = $derived(
		draggedRegion
			? Math.min(4, Math.max(1.2, 0.85 / Math.max(draggedRegion.width, draggedRegion.height)))
			: (existing?.zoom ?? 2)
	);
	const project = (x: number, y: number) =>
		mapCanvas(g, item.transform, width, height, toSlot(current, { x, y }));
	const box = $derived.by(() => {
		const w = viewport(g, resolvedZoom, travel(g, resolvedAim, resolvedZoom)).window;
		return [
			project(w.x, w.y),
			project(w.x + w.width, w.y),
			project(w.x + w.width, w.y + w.height),
			project(w.x, w.y + w.height)
		]
			.map((p) => p.x + ',' + p.y)
			.join(' ');
	});
	const dragBox = $derived.by(() => {
		if (!draggedRegion) return null;
		const r = draggedRegion;
		return [
			project(r.x, r.y),
			project(r.x + r.width, r.y),
			project(r.x + r.width, r.y + r.height),
			project(r.x, r.y + r.height)
		]
			.map((p) => p.x + ',' + p.y)
			.join(' ');
	});
	const crosshair = $derived(project(resolvedAim.x, resolvedAim.y));
	function move(e: PointerEvent & { currentTarget: HTMLButtonElement }) {
		const r = e.currentTarget.getBoundingClientRect();
		const p = mapCanvas(
			g,
			item.transform,
			width,
			height,
			{ x: ((e.clientX - r.x) * width) / r.width, y: ((e.clientY - r.y) * height) / r.height },
			true
		);
		const { window: w, slot: s } = current;
		aim = {
			x: w.x + unit((p.x - s.x) / s.width) * w.width,
			y: w.y + unit((p.y - s.y) / s.height) * w.height
		};
		if (drag && Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) >= 10) {
			drag = { ...drag, active: true };
		}
	}
	function findOpenSourceRange() {
		const offset = Math.min(item.durationInFrames - 1, Math.max(0, frame - item.from));
		const a = sourceBoundary(item, offset, fps);
		const b = sourceBoundary(item, Math.min(item.durationInFrames, offset + fps * 2), fps);
		const clipA = sourceBoundary(item, 0, fps);
		const clipB = sourceBoundary(item, item.durationInFrames, fps);
		const clipMin = Math.min(clipA, clipB);
		const clipMax = Math.max(clipA, clipB);
		let start = Math.min(a, b);
		let end = Math.max(a, b);
		const zooms = (item.demo?.role === 'screen' ? (item.demo.focus ?? []) : []).toSorted(
			(x, y) => x.start - y.start
		);
		const inside = zooms.find((z) => start >= z.start - 1e-6 && start < z.end - 1e-6);
		if (inside) {
			start = inside.end;
			end = Math.min(clipMax, start + 2);
		}
		const next = zooms.find((z) => z.start > start + 1e-6);
		if (next && end > next.start) end = next.start;
		return { start: Math.max(clipMin, start), end: Math.min(clipMax, end) };
	}
	async function commit() {
		const target = demoSession.target;
		if (!target) return;
		const finalAim = resolvedAim;
		const finalZoom = resolvedZoom;
		const hadDrag = Boolean(draggedRegion);
		drag = null;
		demoSession.target = null;
		if (target.kind === 'pointer') {
			await editorCommands.invoke('cursor.addPoint', {
				itemId: item.id,
				time: frameToSourceSeconds(item, frame, fps),
				...finalAim
			});
			return;
		}
		if (target.focusId) {
			await editorCommands.invoke('focus.update', {
				itemId: item.id,
				focusId: target.focusId,
				target: finalAim,
				...(hadDrag ? { zoom: finalZoom } : undefined)
			});
			editorSelection.focusId = target.focusId;
			return;
		}
		const range = findOpenSourceRange();
		const result = await editorCommands.invoke('focus.add', {
			itemId: item.id,
			start: range.start,
			end: range.end,
			target: finalAim,
			zoom: finalZoom
		});
		if (result.ok) {
			const updated = timelineStore.itemById.get(item.id);
			const added =
				updated?.demo?.role === 'screen'
					? updated.demo.focus?.find((z) => Math.abs(z.start - range.start) < 1e-6)
					: undefined;
			if (added) editorSelection.focusId = added.id;
		}
	}
	function key(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			drag = null;
			demoSession.target = null;
			e.stopPropagation();
			e.preventDefault();
		}
	}
</script>

<svelte:window onkeydowncapture={key} />
<button
	type="button"
	class="absolute inset-0 z-50 size-full cursor-crosshair touch-none focus-visible:outline-2 focus-visible:outline-ring"
	aria-label={m.demo_choose()}
	onpointerdown={(e) => {
		e.stopPropagation();
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Synthetic or already-ended pointers cannot be captured.
		}
		move(e);
		drag = { startClientX: e.clientX, startClientY: e.clientY, startAim: aim, active: false };
	}}
	onpointermove={move}
	onpointerup={(e) => {
		if (e.button === 0) {
			move(e);
			void commit();
		}
	}}
	onpointercancel={() => {
		drag = null;
	}}
	onclick={(e) => {
		if (e.detail === 0) void commit();
	}}
>
	{#if demoSession.target?.kind === 'focus'}
		<svg
			viewBox={'0 0 ' + width + ' ' + height}
			class="pointer-events-none size-full"
			aria-hidden="true"
		>
			<polygon
				points={box}
				fill="var(--canvas-selection)"
				fill-opacity=".12"
				stroke="var(--canvas-selection)"
				stroke-width="2"
				vector-effect="non-scaling-stroke"
			/>
			{#if dragBox}
				<polygon
					points={dragBox}
					fill="none"
					stroke="var(--canvas-selection)"
					stroke-width="1.5"
					stroke-dasharray="4 3"
					vector-effect="non-scaling-stroke"
				/>
			{/if}
			<line
				x1={crosshair.x - 10}
				y1={crosshair.y}
				x2={crosshair.x + 10}
				y2={crosshair.y}
				stroke="var(--canvas-selection)"
				stroke-width="2"
				vector-effect="non-scaling-stroke"
			/>
			<line
				x1={crosshair.x}
				y1={crosshair.y - 10}
				x2={crosshair.x}
				y2={crosshair.y + 10}
				stroke="var(--canvas-selection)"
				stroke-width="2"
				vector-effect="non-scaling-stroke"
			/>
		</svg>
	{/if}
</button>
