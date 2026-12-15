<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../../commands/registry.ts';
	import { demoSession } from '../../demo/session.svelte.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';
	import { setCurrentFrame } from '../../timeline/actions/items.ts';
	import { focusInterval, sourceBoundary } from '../../demo/focus-timeline.ts';
	import type { FocusZoom, TimelineItem } from '../../project/types.ts';
	let {
		item,
		z,
		fps,
		pxPerFrame
	}: { item: TimelineItem; z: FocusZoom; fps: number; pxPerFrame: number } = $props();
	const timing = $derived(focusInterval(item, z, fps));
	const start = $derived(Math.round(timing.start * fps)),
		end = $derived(Math.round(timing.end * fps));
	const selected = $derived(demoSession.selectedFocusId === z.id);
	const bounds = $derived.by(() => {
		let minStart = 0;
		let maxEnd = item.durationInFrames;
		if (item.demo?.role === 'screen') {
			for (const other of item.demo.focus ?? []) {
				if (other.id === z.id) continue;
				const otherTiming = focusInterval(item, other, fps);
				const otherStart = Math.round(otherTiming.start * fps);
				const otherEnd = Math.round(otherTiming.end * fps);
				if (otherEnd <= start) minStart = Math.max(minStart, otherEnd);
				if (otherStart >= end) maxEnd = Math.min(maxEnd, otherStart);
			}
		}
		return { minStart, maxEnd };
	});
	let draft = $state<{ x: number; edge: 'start' | 'end' | 'move'; a: number; b: number } | null>(
		null
	);
	function move(delta: number, edge: string) {
		const min = edge === 'end' ? start + 1 - end : bounds.minStart - start,
			max = edge === 'start' ? end - start - 1 : bounds.maxEnd - end;
		if (timelineStore.snapEnabled) {
			const points = [0, item.durationInFrames, timelineStore.currentFrame - item.from];
			if (item.demo?.role === 'screen')
				for (const other of item.demo.focus ?? []) {
					if (other.id === z.id) continue;
					const interval = focusInterval(item, other, fps);
					points.push(Math.round(interval.start * fps), Math.round(interval.end * fps));
				}
			const options = points.flatMap((p) =>
				edge === 'start' ? [p - start] : edge === 'end' ? [p - end] : [p - start, p - end]
			);
			const closest = options.sort((a, b) => Math.abs(a - delta) - Math.abs(b - delta))[0];
			if (Math.abs(closest - delta) * pxPerFrame < 5) delta = closest;
		}
		delta = Math.min(max, Math.max(min, delta));
		return { a: edge === 'end' ? start : start + delta, b: edge === 'start' ? end : end + delta };
	}
	function commit({ a, b }: { a: number; b: number }) {
		draft = null;
		demoSession.selectedFocusId = z.id;
		if (a === start && b === end) {
			setCurrentFrame(item.from + start);
			return;
		}
		const x = sourceBoundary(item, a, fps),
			y = sourceBoundary(item, b, fps);
		void editorCommands.invoke('focus.update', {
			itemId: item.id,
			focusId: z.id,
			start: Math.min(x, y),
			end: Math.max(x, y)
		});
	}
</script>

<svelte:window
	onkeydowncapture={(e) => {
		if (e.key === 'Escape' && draft) {
			draft = null;
			e.stopPropagation();
			e.preventDefault();
		}
	}}
/>
<button
	type="button"
	aria-label={m.demo_edit()}
	aria-pressed={selected}
	class="absolute bottom-0 z-40 flex h-4 cursor-grab touch-none items-center justify-between overflow-hidden rounded-sm bg-[var(--video-editor-accent)] text-[10px] text-[var(--video-editor-accent-text)] focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:h-11 {selected
		? 'ring-2 ring-ring'
		: ''}"
	style:inset-inline-start={(draft?.a ?? start) * pxPerFrame + 'px'}
	style:width={((draft?.b ?? end) - (draft?.a ?? start)) * pxPerFrame + 'px'}
	onpointerdown={(e) => {
		e.stopPropagation();
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Synthetic or already-ended pointers cannot be captured.
		}
		const r = e.currentTarget.getBoundingClientRect();
		const margin = Math.min(8, r.width / 4);
		draft = {
			x: e.clientX,
			edge: e.clientX - r.x < margin ? 'start' : r.right - e.clientX < margin ? 'end' : 'move',
			a: start,
			b: end
		};
	}}
	onpointermove={(e) => {
		if (draft)
			draft = { ...draft, ...move(Math.round((e.clientX - draft.x) / pxPerFrame), draft.edge) };
	}}
	onpointerup={() => {
		if (draft) commit(draft);
	}}
	onpointercancel={() => (draft = null)}
	onkeydown={(e) => {
		if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			e.preventDefault();
			e.stopPropagation();
			commit(
				move(e.key === 'ArrowLeft' ? -1 : 1, e.shiftKey ? 'end' : e.altKey ? 'start' : 'move')
			);
		}
	}}
>
	<span class="h-full w-2 cursor-ew-resize border-s-2 border-current"></span>{z.zoom.toFixed(
		1
	)}×<span class="h-full w-2 cursor-ew-resize border-e-2 border-current"></span>
</button>
