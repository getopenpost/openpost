<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { useImageEditor } from '../editor.svelte';
	import type { CanvasPointerSurface } from '../canvas-pointer';
	import type { OpenPostFabricAdapter } from '../fabric-adapter';

	type Axis = 'horizontal' | 'vertical';

	interface Props extends CanvasPointerSurface {
		adapter: () => OpenPostFabricAdapter | null;
		active?: boolean;
	}

	/** Rulers along the page and the guides dragged out of them. */
	let { adapter, documentPoint, capturePointer, active = $bindable(false) }: Props = $props();

	const editor = useImageEditor();
	let gesture = $state.raw<{
		pointerID: number;
		axis: Axis;
		index?: number;
		value: number;
	} | null>(null);

	$effect(() => {
		active = gesture !== null;
	});

	function rulerTicks(length: number): Array<{ value: number; major: boolean }> {
		const desiredDocumentStep = 12 / Math.max(editor.zoom, 0.05);
		const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
		const step = steps.find((candidate) => candidate >= desiredDocumentStep) ?? 1000;
		const majorEvery = step * 5;
		const ticks: Array<{ value: number; major: boolean }> = [];
		for (let value = 0; value <= length; value += step) {
			ticks.push({ value, major: value % majorEvery === 0 });
		}
		return ticks;
	}

	function guideValue(
		event: Pick<PointerEvent, 'clientX' | 'clientY' | 'ctrlKey' | 'metaKey'>,
		axis: Axis,
		index?: number
	): number | null {
		const point = documentPoint(event, 'allow');
		if (!point || !editor.document) return null;
		const limit =
			axis === 'horizontal'
				? editor.activePageDimensions.height
				: editor.activePageDimensions.width;
		const previous =
			index === undefined
				? undefined
				: axis === 'horizontal'
					? editor.activePage?.guides?.horizontal[index]
					: editor.activePage?.guides?.vertical[index];
		const snapped = adapter()?.snapDocumentPoint(point, {
			axes: axis === 'horizontal' ? 'y' : 'x',
			bypass: event.ctrlKey || event.metaKey,
			...(axis === 'horizontal' ? { excludeY: previous } : { excludeX: previous })
		});
		const value =
			axis === 'horizontal' ? (snapped?.point.y ?? point.y) : (snapped?.point.x ?? point.x);
		return Math.max(0, Math.min(limit, value));
	}

	function start(event: PointerEvent, axis: Axis, index?: number): void {
		if (!editor.canEdit || event.button !== 0) return;
		const value = guideValue(event, axis, index);
		if (value === null) return;
		gesture = { pointerID: event.pointerId, axis, index, value };
		capturePointer(event.currentTarget, event.pointerId);
		event.preventDefault();
		event.stopPropagation();
	}

	function addCentered(event: KeyboardEvent, axis: Axis): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		const document = editor.document;
		if (!document) return;
		editor.addGuide(
			axis,
			(axis === 'horizontal'
				? editor.activePageDimensions.height
				: editor.activePageDimensions.width) / 2
		);
	}

	function move(event: PointerEvent): void {
		if (!gesture || gesture.pointerID !== event.pointerId) return;
		const value = guideValue(event, gesture.axis, gesture.index);
		if (value !== null) gesture = { ...gesture, value };
		event.preventDefault();
		event.stopPropagation();
	}

	function finish(event: PointerEvent): void {
		if (!gesture || gesture.pointerID !== event.pointerId) return;
		if (gesture.index === undefined) editor.addGuide(gesture.axis, gesture.value);
		else editor.updateGuide(gesture.axis, gesture.index, gesture.value);
		gesture = null;
		adapter()?.clearSnappingGuides();
		if (
			event.currentTarget instanceof Element &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		event.preventDefault();
		event.stopPropagation();
	}

	function cancel(event: PointerEvent): void {
		if (!gesture || gesture.pointerID !== event.pointerId) return;
		gesture = null;
		adapter()?.clearSnappingGuides();
		if (
			event.currentTarget instanceof Element &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	}

	function keydown(event: KeyboardEvent, axis: Axis, index: number, value: number): void {
		if (event.key === 'Delete' || event.key === 'Backspace') {
			event.preventDefault();
			event.stopPropagation();
			editor.removeGuide(axis, index);
			return;
		}
		const relevant =
			axis === 'horizontal'
				? event.key === 'ArrowUp' || event.key === 'ArrowDown'
				: event.key === 'ArrowLeft' || event.key === 'ArrowRight';
		if (!relevant) return;
		event.preventDefault();
		event.stopPropagation();
		const direction = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
		editor.updateGuide(axis, index, value + direction * (event.shiftKey ? 10 : 1));
	}
</script>

{#if editor.showRulers}
	<div
		class="absolute -start-px -top-6 z-40 h-6 w-[calc(100%+2px)] cursor-s-resize overflow-hidden border-b border-[var(--editor-border)] bg-[var(--editor-panel)] text-[var(--editor-muted)] shadow-sm"
		role="button"
		tabindex="0"
		aria-label={m.image_editor_add_vertical_guide()}
		onpointerdown={(event) => start(event, 'vertical')}
		onpointermove={move}
		onpointerup={finish}
		onpointercancel={cancel}
		onkeydown={(event) => addCentered(event, 'vertical')}
	>
		{#each rulerTicks(editor.activePageDimensions.width) as tick (tick.value)}
			<span
				class="absolute bottom-0 border-s border-[var(--editor-muted)]"
				class:h-3={tick.major}
				class:h-1.5={!tick.major}
				style:left={`${tick.value * editor.zoom}px`}
			>
				{#if tick.major}
					<span class="absolute start-0.5 bottom-2 text-[8px] leading-none">
						{tick.value}
					</span>
				{/if}
			</span>
		{/each}
	</div>
	<div
		class="absolute -start-6 -top-px z-40 h-[calc(100%+2px)] w-6 cursor-e-resize overflow-hidden border-e border-[var(--editor-border)] bg-[var(--editor-panel)] text-[var(--editor-muted)] shadow-sm"
		role="button"
		tabindex="0"
		aria-label={m.image_editor_add_horizontal_guide()}
		onpointerdown={(event) => start(event, 'horizontal')}
		onpointermove={move}
		onpointerup={finish}
		onpointercancel={cancel}
		onkeydown={(event) => addCentered(event, 'horizontal')}
	>
		{#each rulerTicks(editor.activePageDimensions.height) as tick (tick.value)}
			<span
				class="absolute end-0 border-t border-[var(--editor-muted)]"
				class:w-3={tick.major}
				class:w-1.5={!tick.major}
				style:top={`${tick.value * editor.zoom}px`}
			></span>
		{/each}
	</div>
{/if}
{#if editor.showGuides}
	{#each editor.activePage?.guides?.vertical ?? [] as value, index (`vertical-${index}`)}
		<button
			type="button"
			class="group absolute top-0 z-35 h-full w-3 -translate-x-1/2 cursor-ew-resize touch-none border-0 bg-transparent p-0"
			style:left={`${value * editor.zoom}px`}
			aria-label={m.image_editor_vertical_guide_at({
				value: Math.round(value)
			})}
			onpointerdown={(event) => start(event, 'vertical', index)}
			onpointermove={move}
			onpointerup={finish}
			onpointercancel={cancel}
			onkeydown={(event) => keydown(event, 'vertical', index, value)}
		>
			<span
				class="mx-auto block h-full w-px bg-[var(--canvas-safe-area)] shadow-[0_0_0_1px_rgb(0_0_0/0.45)] group-focus-visible:w-0.5"
			></span>
		</button>
	{/each}
	{#each editor.activePage?.guides?.horizontal ?? [] as value, index (`horizontal-${index}`)}
		<button
			type="button"
			class="group absolute start-0 z-35 h-3 w-full -translate-y-1/2 cursor-ns-resize touch-none border-0 bg-transparent p-0"
			style:top={`${value * editor.zoom}px`}
			aria-label={m.image_editor_horizontal_guide_at({
				value: Math.round(value)
			})}
			onpointerdown={(event) => start(event, 'horizontal', index)}
			onpointermove={move}
			onpointerup={finish}
			onpointercancel={cancel}
			onkeydown={(event) => keydown(event, 'horizontal', index, value)}
		>
			<span
				class="my-auto block h-px w-full bg-[var(--canvas-safe-area)] shadow-[0_0_0_1px_rgb(0_0_0/0.45)] group-focus-visible:h-0.5"
			></span>
		</button>
	{/each}
	{#if gesture}
		<div
			class={gesture.axis === 'vertical'
				? 'pointer-events-none absolute top-0 z-35 h-full w-px bg-cyan-200'
				: 'pointer-events-none absolute start-0 z-35 h-px w-full bg-cyan-200'}
			style:left={gesture.axis === 'vertical' ? `${gesture.value * editor.zoom}px` : undefined}
			style:top={gesture.axis === 'horizontal' ? `${gesture.value * editor.zoom}px` : undefined}
			aria-hidden="true"
		></div>
	{/if}
{/if}
