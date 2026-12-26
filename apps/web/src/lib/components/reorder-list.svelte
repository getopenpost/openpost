<script lang="ts" generics="T extends { key: string }">
	import { onDestroy, tick, type Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { shift } from '@openpost/ui/motion';
	import { m } from '#lib/paraglide/messages.js';
	let {
		items,
		onReorder,
		item,
		scope,
		label,
		itemName = () => label
	}: {
		items: T[];
		onReorder: (items: T[]) => void;
		item: Snippet<[T, number, HTMLButtonAttributes]>;
		scope: string;
		label: string;
		/** What a row is called when its new place is read aloud. */
		itemName?: (item: T) => string;
	} = $props();
	type Session = {
		key: string;
		name: string;
		mode: 'keyboard' | 'pointer';
		source: T[];
		scope: string;
	};
	let session = $state.raw<Session | null>(null);
	let order = $state<string[] | null>(null);
	let dragOffsetY = $state(0);
	let announcement = $state('');
	let root = $state<HTMLDivElement>();
	let scrollFrame = 0;
	const EDGE_SCROLL_ZONE = 48;
	const EDGE_SCROLL_SPEED = 12;
	const POINTER_DRAG_THRESHOLD = 6;
	let pointer: {
		id: number;
		y: number;
		currentY: number;
		grabOffsetY: number;
		capture: HTMLElement;
		key: string;
	} | null = null;
	onDestroy(() => {
		releasePointer();
	});
	const hintID = $props.id();
	const displayed = $derived(
		order ? order.flatMap((key) => items.find((item) => item.key === key) ?? []) : items
	);
	$effect(() => {
		if (session && (session.source !== items || session.scope !== scope)) cancel();
	});
	$effect(() => {
		// Re-anchor the grabbed row to the pointer immediately after a reorder commits
		// to the DOM, before the browser paints, so it never jumps between slots.
		void order;
		if (session?.mode === 'pointer' && pointer) syncDragOffset();
	});
	function rowElement(key: string): HTMLElement | null {
		return root?.querySelector<HTMLElement>(`[data-reorder-row="${CSS.escape(key)}"]`) ?? null;
	}
	function syncDragOffset() {
		if (!root || !pointer || session?.mode !== 'pointer') {
			dragOffsetY = 0;
			return;
		}
		const row = rowElement(pointer.key);
		if (!row) {
			dragOffsetY = 0;
			return;
		}
		const layoutTop = root.getBoundingClientRect().top + row.offsetTop;
		dragOffsetY = pointer.currentY - pointer.grabOffsetY - layoutTop;
	}
	function focusHandle(key: string, mode: Session['mode'] = 'keyboard') {
		const handle = root?.querySelector<HTMLButtonElement>(
			`[data-reorder-key="${CSS.escape(key)}"]`
		);
		const ownedFocus = document.activeElement === handle;
		const originScope = scope;
		void tick().then(() => {
			if (!ownedFocus || scope !== originScope) return;
			if (document.activeElement !== handle && document.activeElement !== document.body) return;
			root
				?.querySelector<HTMLButtonElement>(`[data-reorder-key="${CSS.escape(key)}"]`)
				?.focus({ preventScroll: mode === 'pointer' });
		});
	}
	function begin(key: string, mode: Session['mode']) {
		const index = items.findIndex((item) => item.key === key);
		session = { key, name: itemName(items[index]!), mode, source: items, scope };
		order = items.map((item) => item.key);
		announcement = m.interaction_reorder_grabbed({
			name: session.name,
			position: index + 1,
			total: items.length
		});
	}
	function move(target: number) {
		if (!session || !order || target < 0 || target >= order.length) return;
		const index = order.indexOf(session.key);
		if (index === target) return;
		const next = order.slice();
		next.splice(index, 1);
		next.splice(target, 0, session.key);
		order = next;
		announcement = m.interaction_reorder_moved({
			name: session.name,
			position: target + 1,
			total: items.length
		});
		if (session.mode === 'keyboard') focusHandle(session.key, session.mode);
	}
	function releasePointer() {
		const active = pointer;
		pointer = null;
		dragOffsetY = 0;
		if (scrollFrame) cancelAnimationFrame(scrollFrame);
		scrollFrame = 0;
		if (active?.capture.hasPointerCapture(active.id))
			active.capture.releasePointerCapture(active.id);
	}
	function cancel() {
		if (session) announcement = m.interaction_reorder_cancelled();
		session = null;
		order = null;
		releasePointer();
	}
	function drop() {
		if (!session) return;
		const key = session.key;
		const { mode, name } = session;
		const next = displayed;
		const position = next.findIndex((item) => item.key === key) + 1;
		const changed = next.some((item, index) => item.key !== items[index]?.key);
		cancel();
		if (changed) onReorder(next);
		announcement = m.interaction_reorder_dropped({ name, position });
		focusHandle(key, mode);
	}
	function handleKey(event: KeyboardEvent, key: string, index: number) {
		if (event.key === 'Tab') {
			cancel();
			return;
		}
		if (event.key === 'Escape' && session) {
			event.preventDefault();
			event.stopPropagation();
			cancel();
			announcement = m.interaction_reorder_cancelled();
			focusHandle(key);
			return;
		}
		if (event.key === ' ' || event.key === 'Enter') {
			event.preventDefault();
			event.stopPropagation();
			if (event.repeat) return;
			if (session?.key === key) drop();
			else begin(key, 'keyboard');
			return;
		}
		const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
		if (!delta) return;
		if (!session && !event.ctrlKey) return;
		event.preventDefault();
		event.stopPropagation();
		if (!session) {
			begin(key, 'keyboard');
			move(index + delta);
			drop();
			return;
		}
		if (session.key === key) move(index + delta);
	}
	function pointerDown(event: PointerEvent, key: string) {
		if (event.button !== 0 || !event.isPrimary) return;
		cancel();
		event.preventDefault();
		if (!(event.currentTarget instanceof HTMLButtonElement) || !root) return;
		event.currentTarget.focus();
		pointer = {
			id: event.pointerId,
			y: event.clientY,
			currentY: event.clientY,
			grabOffsetY: 0,
			capture: root,
			key
		};
		try {
			root.setPointerCapture(event.pointerId);
		} catch {
			// Synthetic pointer events have no active hardware pointer to capture.
		}
	}
	function moveAtPointer() {
		if (!pointer || !root || !session || !order) return;
		const currentIndex = order.indexOf(session.key);
		if (currentIndex < 0) return;
		// Use offsetTop / offsetHeight relative to root rather than getBoundingClientRect
		// so in-flight animate:shift transforms on neighbors never trigger false swaps,
		// and compare the dragged row's leading edges against neighbor midpoints so
		// variable-height rows can swap smoothly without oscillating.
		const rootTop = root.getBoundingClientRect().top;
		const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-reorder-row]'));
		const draggedRow = rows[currentIndex];
		if (!draggedRow) return;
		const dragTop = pointer.currentY - pointer.grabOffsetY;
		const dragBottom = dragTop + draggedRow.offsetHeight;
		let target = currentIndex;
		for (let i = currentIndex - 1; i >= 0; i--) {
			const row = rows[i];
			if (!row) break;
			const mid = rootTop + row.offsetTop + row.offsetHeight / 2;
			if (dragTop < mid) target = i;
			else break;
		}
		if (target === currentIndex) {
			for (let i = currentIndex + 1; i < rows.length; i++) {
				const row = rows[i];
				if (!row) break;
				const mid = rootTop + row.offsetTop + row.offsetHeight / 2;
				if (dragBottom > mid) target = i;
				else break;
			}
		}
		if (target !== currentIndex) move(target);
	}
	function scrollAtEdge() {
		scrollFrame = 0;
		if (!pointer || session?.mode !== 'pointer') return;
		let scroller: HTMLElement | null = root?.parentElement ?? null;
		while (
			scroller &&
			!(
				scroller.scrollHeight > scroller.clientHeight &&
				/auto|scroll/.test(getComputedStyle(scroller).overflowY)
			)
		)
			scroller = scroller.parentElement;
		const bounds = scroller?.getBoundingClientRect();
		const top = Math.max(0, bounds?.top ?? 0),
			bottom = Math.min(innerHeight, bounds?.bottom ?? innerHeight);
		const offset =
			pointer.currentY < top + EDGE_SCROLL_ZONE
				? -Math.min(1, (top + EDGE_SCROLL_ZONE - pointer.currentY) / EDGE_SCROLL_ZONE)
				: pointer.currentY > bottom - EDGE_SCROLL_ZONE
					? Math.min(1, (pointer.currentY - bottom + EDGE_SCROLL_ZONE) / EDGE_SCROLL_ZONE)
					: 0;
		if (offset) {
			const target = scroller ?? document.scrollingElement;
			if (target) target.scrollTop += offset * EDGE_SCROLL_SPEED;
			moveAtPointer();
			syncDragOffset();
		}
		scrollFrame = requestAnimationFrame(scrollAtEdge);
	}
	function pointerMove(event: PointerEvent) {
		if (!pointer || pointer.id !== event.pointerId) return;
		pointer.currentY = event.clientY;
		if (!session) {
			if (Math.abs(event.clientY - pointer.y) < POINTER_DRAG_THRESHOLD) return;
			const row = rowElement(pointer.key);
			if (root && row) {
				pointer.grabOffsetY = pointer.y - (root.getBoundingClientRect().top + row.offsetTop);
			}
			begin(pointer.key, 'pointer');
			scrollFrame = requestAnimationFrame(scrollAtEdge);
		}
		moveAtPointer();
		syncDragOffset();
	}
	function handleProps(entry: T, index: number): HTMLButtonAttributes {
		return {
			'data-reorder-key': entry.key,
			'aria-pressed': session?.key === entry.key,
			'aria-describedby': hintID,
			'aria-keyshortcuts': 'Space Enter ArrowUp ArrowDown Control+ArrowUp Control+ArrowDown Escape',
			style: 'touch-action: none;',
			onkeydown: (event) => handleKey(event, entry.key, index),
			onblur: (event) => {
				if (event.relatedTarget && session?.mode === 'keyboard' && session.key === entry.key)
					cancel();
			},
			onpointerdown: (event) => pointerDown(event, entry.key)
		};
	}
</script>

<svelte:window
	onblur={() => cancel()}
	onpointermove={pointerMove}
	onpointerup={() => {
		if (session?.mode === 'pointer') drop();
		else releasePointer();
	}}
	onpointercancel={() => cancel()}
	onkeydown={(event) => {
		if (event.key === 'Escape' && session?.mode === 'pointer') {
			const key = session.key;
			event.preventDefault();
			cancel();
			announcement = m.interaction_reorder_cancelled();
			focusHandle(key, 'pointer');
		}
	}}
/>
<span id={hintID} class="sr-only">{m.interaction_reorder_hint()}</span>
<span class="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
<div
	bind:this={root}
	class="reorder-list"
	class:dragging={session?.mode === 'pointer'}
	onlostpointercapture={() => {
		if (pointer) cancel();
	}}
	role="list"
	aria-label={label}
>
	{#each displayed as entry, index (entry.key)}
		{@const isGrabbed = session?.key === entry.key}
		{@const isPointerGrabbed = isGrabbed && session?.mode === 'pointer'}
		<div
			data-reorder-row={entry.key}
			role="listitem"
			class:grabbed={isGrabbed}
			class:pointer-grabbed={isPointerGrabbed}
			style:transform={isPointerGrabbed ? `translate3d(0, ${dragOffsetY}px, 0)` : undefined}
			animate:shift={{ duration: isPointerGrabbed ? 0 : 180 }}
		>
			{@render item(entry, index, handleProps(entry, index))}
		</div>
	{/each}
</div>

<style>
	.reorder-list {
		position: relative;
	}
	.reorder-list.dragging {
		user-select: none;
		cursor: grabbing;
	}
	.reorder-list.dragging :global(*) {
		cursor: grabbing !important;
	}
	[data-reorder-row] {
		position: relative;
		border-radius: var(--radius);
		transition: background-color 160ms ease;
	}
	.grabbed {
		background: color-mix(in oklch, var(--primary) 5%, transparent);
		outline: 1px solid color-mix(in oklch, var(--primary) 45%, transparent);
	}
	.pointer-grabbed {
		z-index: 20;
		background: var(--background);
		box-shadow: 0 8px 24px -8px color-mix(in oklch, var(--foreground) 18%, transparent);
		will-change: transform;
	}
	.grabbed :global([data-reorder-key]) {
		opacity: 1 !important;
		color: var(--primary);
		background: var(--muted);
	}
	@media (prefers-reduced-motion: reduce) {
		[data-reorder-row] {
			transition: none;
		}
	}
</style>
