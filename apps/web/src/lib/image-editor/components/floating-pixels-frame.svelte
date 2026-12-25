<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { useImageEditor } from '../editor.svelte';
	import type { CanvasPointerSurface } from '../canvas-pointer';
	import type { SelectionPoint } from '../selection';

	type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'rotate';

	const HANDLES = [
		{ handle: 'nw', class: '-top-[22px] -start-[22px] cursor-nwse-resize' },
		{ handle: 'n', class: '-top-[22px] left-1/2 -translate-x-1/2 cursor-ns-resize' },
		{ handle: 'ne', class: '-top-[22px] -end-[22px] cursor-nesw-resize' },
		{ handle: 'e', class: 'top-1/2 -end-[22px] -translate-y-1/2 cursor-ew-resize' },
		{ handle: 'se', class: '-end-[22px] -bottom-[22px] cursor-nwse-resize' },
		{ handle: 's', class: '-bottom-[22px] left-1/2 -translate-x-1/2 cursor-ns-resize' },
		{ handle: 'sw', class: '-bottom-[22px] -start-[22px] cursor-nesw-resize' },
		{ handle: 'w', class: 'top-1/2 -start-[22px] -translate-y-1/2 cursor-ew-resize' }
	] as const;

	/** Moves, turns and resizes pixels lifted from a layer until they are put down. */
	let {
		documentPoint,
		capturePointer,
		active = $bindable(false)
	}: CanvasPointerSurface & { active?: boolean } = $props();

	const editor = useImageEditor();
	let gesture = $state.raw<{ pointerID: number; handle: Handle; point: SelectionPoint } | null>(
		null
	);

	$effect(() => {
		active = gesture !== null;
	});

	function start(event: PointerEvent, handle: Handle): void {
		if (!editor.floatingPixelSelection || event.button !== 0) return;
		const point = documentPoint(event, 'allow');
		if (!point) return;
		gesture = { pointerID: event.pointerId, handle, point };
		capturePointer(event.currentTarget, event.pointerId);
		event.preventDefault();
		event.stopPropagation();
	}

	function transform(
		handle: Handle,
		start: SelectionPoint,
		point: SelectionPoint,
		constrain = false
	): boolean {
		const bounds = editor.floatingPixelSelectionBounds;
		if (!bounds) return false;
		const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
		if (handle === 'rotate') {
			const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
			const nextAngle = Math.atan2(point.y - center.y, point.x - center.x);
			let degrees = ((nextAngle - startAngle) * 180) / Math.PI;
			if (constrain) degrees = Math.round(degrees / 15) * 15;
			return editor.transformFloatingPixelSelection(center, 1, 1, degrees);
		}
		const deltaX = point.x - start.x;
		const deltaY = point.y - start.y;
		let scaleX = 1;
		let scaleY = 1;
		let anchorX = center.x;
		let anchorY = center.y;
		if (handle.includes('e')) {
			scaleX = Math.max(1 / Math.max(1, bounds.width), (bounds.width + deltaX) / bounds.width);
			anchorX = bounds.x;
		} else if (handle.includes('w')) {
			scaleX = Math.max(1 / Math.max(1, bounds.width), (bounds.width - deltaX) / bounds.width);
			anchorX = bounds.x + bounds.width;
		}
		if (handle.includes('s')) {
			scaleY = Math.max(1 / Math.max(1, bounds.height), (bounds.height + deltaY) / bounds.height);
			anchorY = bounds.y;
		} else if (handle.includes('n')) {
			scaleY = Math.max(1 / Math.max(1, bounds.height), (bounds.height - deltaY) / bounds.height);
			anchorY = bounds.y + bounds.height;
		}
		if (constrain && handle.length === 2) {
			const uniform = Math.max(scaleX, scaleY);
			scaleX = uniform;
			scaleY = uniform;
		}
		return editor.transformFloatingPixelSelection({ x: anchorX, y: anchorY }, scaleX, scaleY);
	}

	function move(event: PointerEvent): void {
		if (!gesture || gesture.pointerID !== event.pointerId) return;
		const point = documentPoint(event, 'allow');
		if (!point) return;
		if (transform(gesture.handle, gesture.point, point, event.shiftKey)) {
			gesture = { ...gesture, point };
		}
		event.preventDefault();
		event.stopPropagation();
	}

	function finish(event: PointerEvent): void {
		if (!gesture || gesture.pointerID !== event.pointerId) return;
		gesture = null;
		editor.finishFloatingPixelSelectionMove();
		if (
			event.currentTarget instanceof Element &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		event.preventDefault();
		event.stopPropagation();
	}

	function nudge(event: KeyboardEvent, handle: Handle): void {
		if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		const step = event.shiftKey ? 10 : 1;
		if (handle === 'rotate') {
			const direction = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 1;
			const bounds = editor.floatingPixelSelectionBounds;
			if (bounds) {
				editor.transformFloatingPixelSelection(
					{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
					1,
					1,
					direction * step
				);
				editor.finishFloatingPixelSelectionMove();
			}
			return;
		}
		transform(
			handle,
			{ x: 0, y: 0 },
			{
				x: event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0,
				y: event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
			}
		);
		editor.finishFloatingPixelSelectionMove();
	}
</script>

{#if editor.floatingPixelSelection && editor.floatingPixelSelectionBounds}
	{@const bounds = editor.floatingPixelSelectionBounds}
	<div
		class="pointer-events-none absolute z-20 border border-dashed border-[var(--canvas-selection)] shadow-[0_0_0_1px_rgb(0_0_0/0.55)]"
		style:left={`${bounds.x * editor.zoom}px`}
		style:top={`${bounds.y * editor.zoom}px`}
		style:width={`${bounds.width * editor.zoom}px`}
		style:height={`${bounds.height * editor.zoom}px`}
		role="group"
		aria-label={m.image_editor_floating_transform()}
		data-testid="image-editor-floating-transform"
	>
		<button
			type="button"
			class="pointer-events-auto absolute -top-14 left-1/2 size-11 -translate-x-1/2 touch-none rounded-full border border-[var(--canvas-pasteboard)] bg-[var(--canvas-handle)] shadow after:absolute after:top-10 after:left-1/2 after:h-4 after:border-s after:border-[var(--canvas-selection)]"
			aria-label={m.image_editor_rotate_floating_pixels()}
			onpointerdown={(event) => start(event, 'rotate')}
			onpointermove={move}
			onpointerup={finish}
			onpointercancel={finish}
			onkeydown={(event) => nudge(event, 'rotate')}
		></button>
		{#each HANDLES as item (item.handle)}
			<button
				type="button"
				class={`pointer-events-auto absolute size-11 touch-none border-0 bg-transparent ${item.class}`}
				aria-label={m.image_editor_resize_floating_pixels({ handle: item.handle })}
				onpointerdown={(event) => start(event, item.handle)}
				onpointermove={move}
				onpointerup={finish}
				onpointercancel={finish}
				onkeydown={(event) => nudge(event, item.handle)}
			>
				<span
					class="pointer-events-none absolute top-1/2 left-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-sm border-2 border-[var(--canvas-pasteboard)] bg-[var(--canvas-handle)] shadow"
				></span>
			</button>
		{/each}
	</div>
{/if}
