<script lang="ts">
	import { mergeProps } from 'bits-ui';
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import type { ShapePathVertex, TimelineItem } from '#lib/video-editor/project/types.ts';
	import { updateItemProperties } from '#lib/video-editor/timeline/actions/items.ts';
	import {
		clearPathVertexKeyframes,
		commitPathGeometryAtFrame,
		keyPathVerticesAtFrame
	} from '#lib/video-editor/timeline/actions/path-vertex-keyframes.ts';
	import { hasPathVertexKeyframes } from '#lib/video-editor/timeline/path-vertex-keyframes.ts';
	import { pathVertexSelectionStore } from '#lib/video-editor/timeline/stores/path-vertex-selection-store.svelte.ts';
	import * as ContextMenu from '#lib/components/ui/context-menu/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import {
		closestPathSegment,
		fitDrawnPath,
		insertPathVertex,
		movePathHandle,
		movePathVertex,
		pathSvgData,
		pathVertexToBezier,
		pathVertexToCorner,
		removePathVertex,
		reversePathVertices,
		rotateClosedPathStart
	} from '#lib/video-editor/shapes/path-edit.ts';

	let {
		item,
		canvasWidth,
		canvasHeight,
		currentFrame,
		boxStyle,
		screenScale,
		toolbarContext = 'path',
		onedit
	}: {
		item: TimelineItem;
		canvasWidth: number;
		canvasHeight: number;
		currentFrame: number;
		boxStyle: string;
		screenScale: number;
		toolbarContext?: 'path' | 'mask';
		onedit: () => void;
	} = $props();

	let svg = $state<SVGSVGElement | null>(null);
	let drawing = $state(false);
	let selectedIndex = $state<number | null>(null);
	let selectedIndices = $state<number[]>([]);
	let draftVertices = $state<ShapePathVertex[] | null>(null);
	let pendingVertex = $state<ShapePathVertex | null>(null);
	let status = $state('');
	let previousItemId = '';

	type OverlayPoint = { x: number; y: number };

	const width = $derived(Math.max(1, item.transform?.width ?? canvasWidth));
	const height = $derived(Math.max(1, item.transform?.height ?? canvasHeight));
	const storedVertices = $derived(item.pathVertices ?? []);
	const mustClose = $derived(item.isMask === true);
	const topologyLocked = $derived(hasPathVertexKeyframes(item.keyframes));
	const showAllLanes = $derived(pathVertexSelectionStore.forItem(item.id).showAll);
	const visibleVertices = $derived(
		draftVertices ?? (pendingVertex ? [...storedVertices, pendingVertex] : storedVertices)
	);
	const pathData = $derived(
		pathSvgData(
			visibleVertices,
			width,
			height,
			drawing ? false : mustClose || item.pathClosed !== false
		)
	);
	const selectedVertex = $derived(
		selectedIndex === null ? undefined : visibleVertices[selectedIndex]
	);
	const minimumVertexCount = $derived(mustClose || item.pathClosed !== false ? 3 : 2);
	const canDeleteSelected = $derived(
		!topologyLocked &&
			selectedIndices.length > 0 &&
			storedVertices.length - selectedIndices.length >= minimumVertexCount
	);
	const canConvertSelectedToCurve = $derived(
		selectedIndices.some((index) => {
			const vertex = storedVertices[index];
			if (!vertex) return false;
			return (
				vertex.tangentMode === 'corner' ||
				(!vertex.inHandle.some((value) => value !== 0) &&
					!vertex.outHandle.some((value) => value !== 0))
			);
		})
	);
	const canConvertSelectedToCorner = $derived(
		selectedIndices.some((index) => {
			const vertex = storedVertices[index];
			if (!vertex) return false;
			return (
				vertex.tangentMode !== 'corner' ||
				vertex.inHandle.some((value) => value !== 0) ||
				vertex.outHandle.some((value) => value !== 0)
			);
		})
	);

	$effect(() => {
		if (item.id === previousItemId) return;
		previousItemId = item.id;
		drawing = (item.pathVertices?.length ?? 0) === 0;
		selectedIndex = null;
		selectedIndices = [];
		pathVertexSelectionStore.select(item.id, []);
		draftVertices = null;
		pendingVertex = null;
		status = '';
	});

	function localPoint(event: PointerEvent | MouseEvent): OverlayPoint {
		const matrix = svg?.getScreenCTM();
		if (!matrix) return { x: 0, y: 0 };
		const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
		return {
			x: Math.min(width, Math.max(0, point.x)),
			y: Math.min(height, Math.max(0, point.y))
		};
	}

	function normalizedPoint(point: OverlayPoint): [number, number] {
		return [point.x / width, point.y / height];
	}

	function commitTopology(patch: Partial<TimelineItem>): void {
		if (topologyLocked) {
			status = m.video_editor_path_topology_locked();
			return;
		}
		updateItemProperties(item.id, patch, 'UPDATE_PATH_GEOMETRY');
		status = '';
		onedit();
	}

	function commitGeometry(vertices: ShapePathVertex[]): void {
		const result = commitPathGeometryAtFrame(item.id, currentFrame, vertices);
		if (result === 'frame') {
			status = m.video_editor_path_animation_frame_blocked();
			return;
		}
		if (result === 'topology') {
			status = m.video_editor_path_topology_locked();
			return;
		}
		status = '';
		if (result === 'committed') onedit();
	}

	const canEnterPenMode = $derived(
		!topologyLocked && (storedVertices.length === 0 || item.pathClosed === false)
	);

	/** Pen places points (drawing); Edit drags existing geometry. Pen re-entry stays
		limited to open paths so a closed shape is never silently reopened. */
	function setPathToolMode(mode: 'pen' | 'edit'): void {
		if (mode === 'pen') {
			if (!canEnterPenMode || drawing) return;
			drawing = true;
		} else if (drawing) {
			drawing = false;
		}
	}

	function selectVertices(indices: readonly number[], primary: number | null): void {
		selectedIndices = [...new Set(indices)].filter(
			(index) => Number.isInteger(index) && index >= 0
		);
		selectedIndex = primary !== null && selectedIndices.includes(primary) ? primary : null;
		pathVertexSelectionStore.select(item.id, selectedIndices);
	}

	function addVertex(event: PointerEvent): void {
		if (!drawing || event.target !== svg) return;
		event.preventDefault();
		const start = normalizedPoint(localPoint(event));
		pendingVertex = {
			position: start,
			inHandle: [0, 0],
			outHandle: [0, 0],
			tangentMode: 'corner'
		};
		const pointerId = event.pointerId;
		const move = (next: PointerEvent) => {
			if (next.pointerId !== pointerId || !pendingVertex) return;
			const current = normalizedPoint(localPoint(next));
			const handle: [number, number] = [current[0] - start[0], current[1] - start[1]];
			pendingVertex = {
				...pendingVertex,
				inHandle: [-handle[0], -handle[1]],
				outHandle: handle,
				tangentMode: Math.hypot(handle[0] * width, handle[1] * height) > 2 ? 'continuous' : 'corner'
			};
		};
		const finish = (next: PointerEvent) => {
			if (next.pointerId !== pointerId || !pendingVertex) return;
			move(next);
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', finish);
			window.removeEventListener('pointercancel', cancel);
			const vertex = pendingVertex;
			pendingVertex = null;
			const vertices = [...storedVertices, vertex];
			selectVertices([vertices.length - 1], vertices.length - 1);
			commitTopology({ pathVertices: vertices, pathClosed: false });
		};
		const cancel = (next: PointerEvent) => {
			if (next.pointerId !== pointerId) return;
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', finish);
			window.removeEventListener('pointercancel', cancel);
			pendingVertex = null;
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', finish);
		window.addEventListener('pointercancel', cancel);
	}

	function finishDrawing(closed: boolean): void {
		const vertices = storedVertices;
		const resolvedClosed = mustClose || closed;
		if (vertices.length < (resolvedClosed ? 3 : 2)) return;
		const fitted = fitDrawnPath(
			vertices,
			item.transform ?? { width: canvasWidth, height: canvasHeight },
			canvasWidth,
			canvasHeight,
			Math.max(4, (item.strokeWidth ?? 8) / 2)
		);
		drawing = false;
		selectVertices([], null);
		commitTopology({
			pathVertices: fitted.vertices,
			pathClosed: resolvedClosed,
			transform: fitted.transform,
			fillEnabled: item.isMask
				? item.fillEnabled
				: resolvedClosed
					? (item.fillEnabled ?? true)
					: false,
			strokeEnabled: item.isMask ? item.strokeEnabled : true
		});
	}

	function attachEditGesture(
		event: PointerEvent,
		update: (point: [number, number], event: PointerEvent) => ShapePathVertex[]
	): void {
		event.preventDefault();
		event.stopPropagation();
		const pointerId = event.pointerId;
		const move = (next: PointerEvent) => {
			if (next.pointerId !== pointerId) return;
			draftVertices = update(normalizedPoint(localPoint(next)), next);
		};
		const finish = (next: PointerEvent) => {
			if (next.pointerId !== pointerId) return;
			move(next);
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', finish);
			window.removeEventListener('pointercancel', cancel);
			const vertices = draftVertices;
			draftVertices = null;
			if (vertices) commitGeometry(vertices);
		};
		const cancel = (next: PointerEvent) => {
			if (next.pointerId !== pointerId) return;
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', finish);
			window.removeEventListener('pointercancel', cancel);
			draftVertices = null;
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', finish);
		window.addEventListener('pointercancel', cancel);
	}

	function startVertex(event: PointerEvent, index: number): void {
		if (drawing && index === 0 && storedVertices.length >= 3) {
			event.preventDefault();
			event.stopPropagation();
			finishDrawing(true);
			return;
		}
		if (event.shiftKey) {
			const next = selectedIndices.includes(index)
				? selectedIndices.filter((selected) => selected !== index)
				: [...selectedIndices, index];
			selectVertices(next, next.includes(index) ? index : (next.at(-1) ?? null));
			if (!next.includes(index)) {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
		} else {
			selectVertices([index], index);
		}
		const base = storedVertices;
		attachEditGesture(event, (position) => movePathVertex(base, index, position));
	}

	function startHandle(event: PointerEvent, handle: 'in' | 'out'): void {
		if (selectedIndex === null) return;
		const index = selectedIndex;
		const vertex = storedVertices[index];
		if (!vertex) return;
		const base = storedVertices;
		attachEditGesture(event, (position, pointer) =>
			movePathHandle(
				base,
				index,
				handle,
				[position[0] - vertex.position[0], position[1] - vertex.position[1]],
				pointer.altKey
			)
		);
	}

	function toggleVertex(event: MouseEvent, index: number): void {
		event.preventDefault();
		event.stopPropagation();
		const vertex = storedVertices[index];
		if (!vertex) return;
		const hasHandles =
			vertex.inHandle[0] !== 0 ||
			vertex.inHandle[1] !== 0 ||
			vertex.outHandle[0] !== 0 ||
			vertex.outHandle[1] !== 0;
		commitGeometry(
			hasHandles
				? pathVertexToCorner(storedVertices, index)
				: pathVertexToBezier(storedVertices, index, item.pathClosed !== false)
		);
	}

	function insertOnPath(event: MouseEvent): void {
		if (drawing || topologyLocked || storedVertices.length < 2) return;
		event.preventDefault();
		event.stopPropagation();
		const nearest = closestPathSegment(
			storedVertices,
			normalizedPoint(localPoint(event)),
			item.pathClosed !== false
		);
		if (!nearest) return;
		const vertices = insertPathVertex(storedVertices, nearest.afterIndex, nearest.t);
		selectVertices([nearest.afterIndex + 1], nearest.afterIndex + 1);
		commitTopology({ pathVertices: vertices });
	}

	function insertAfterSelected(): void {
		if (selectedIndex === null || topologyLocked || storedVertices.length < 2) return;
		const lastOpenVertex = item.pathClosed === false && selectedIndex === storedVertices.length - 1;
		const afterIndex = lastOpenVertex ? selectedIndex - 1 : selectedIndex;
		const vertices = insertPathVertex(storedVertices, Math.max(0, afterIndex), 0.5);
		selectVertices([Math.max(0, afterIndex) + 1], Math.max(0, afterIndex) + 1);
		commitTopology({ pathVertices: vertices });
	}

	function removeSelected(): void {
		if (selectedIndex === null || topologyLocked) return;
		if (storedVertices.length - selectedIndices.length < minimumVertexCount) return;
		let vertices: ShapePathVertex[] | null = storedVertices;
		for (const index of selectedIndices.toSorted((left, right) => right - left)) {
			vertices = vertices ? removePathVertex(vertices, index, minimumVertexCount) : null;
		}
		if (!vertices) return;
		const nextIndex = Math.min(selectedIndex, vertices.length - 1);
		selectVertices([nextIndex], nextIndex);
		commitTopology({ pathVertices: vertices });
	}

	function prepareVertexContextMenu(index: number): void {
		selectVertices(selectedIndices.includes(index) ? selectedIndices : [index], index);
	}

	function openVertexContextMenuFromKeyboard(event: KeyboardEvent): boolean {
		if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return false;
		if (!(event.currentTarget instanceof SVGCircleElement)) return false;
		event.preventDefault();
		const rect = event.currentTarget.getBoundingClientRect();
		event.currentTarget.dispatchEvent(
			new MouseEvent('contextmenu', {
				bubbles: true,
				cancelable: true,
				clientX: rect.left + rect.width / 2,
				clientY: rect.top + rect.height / 2
			})
		);
		return true;
	}

	function convertSelectedVertices(mode: 'corner' | 'curve'): void {
		// Explicit knot commands mapping onto tangentMode: corner zeroes both handles,
		// curve rebuilds smooth handles via pathVertexToBezier (see shapes/path-edit.ts).
		if (selectedIndices.length === 0) return;
		if (mode === 'corner' && !canConvertSelectedToCorner) return;
		if (mode === 'curve' && !canConvertSelectedToCurve) return;
		let vertices = storedVertices;
		for (const index of selectedIndices) {
			vertices =
				mode === 'corner'
					? pathVertexToCorner(vertices, index)
					: pathVertexToBezier(vertices, index, item.pathClosed !== false);
		}
		commitGeometry(vertices);
	}

	function reversePath(): void {
		if (topologyLocked || storedVertices.length < 2) return;
		const reversedSelection = selectedIndices.map((index) => storedVertices.length - 1 - index);
		const nextSelectedIndex =
			selectedIndex === null ? null : storedVertices.length - 1 - selectedIndex;
		selectVertices(reversedSelection, nextSelectedIndex);
		commitTopology({ pathVertices: reversePathVertices(storedVertices) });
	}

	function setFirstPoint(): void {
		if (
			topologyLocked ||
			item.pathClosed === false ||
			selectedIndex === null ||
			storedVertices.length < 2
		)
			return;
		const offset = selectedIndex;
		const rotatedSelection = selectedIndices.map(
			(index) => (index - offset + storedVertices.length) % storedVertices.length
		);
		selectVertices(rotatedSelection, 0);
		commitTopology({ pathVertices: rotateClosedPathStart(storedVertices, offset) });
	}

	function vertexKeydown(event: KeyboardEvent, index: number): void {
		if (event.key === 'Delete' || event.key === 'Backspace') {
			event.preventDefault();
			selectVertices([index], index);
			removeSelected();
			return;
		}
		const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
		const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
		if (!dx && !dy) return;
		event.preventDefault();
		const vertex = storedVertices[index];
		if (!vertex) return;
		const step = event.shiftKey ? 10 : 1;
		commitGeometry(
			movePathVertex(storedVertices, index, [
				Math.min(1, Math.max(0, vertex.position[0] + (dx * step) / width)),
				Math.min(1, Math.max(0, vertex.position[1] + (dy * step) / height))
			])
		);
	}

	function editorKeydown(event: KeyboardEvent): void {
		if (drawing && (event.key === 'Enter' || event.key === 'Escape')) {
			event.preventDefault();
			finishDrawing(mustClose);
		} else if (drawing && event.key === 'Backspace') {
			event.preventDefault();
			if (storedVertices.length > 0) commitTopology({ pathVertices: storedVertices.slice(0, -1) });
		} else if (!drawing && (event.key === 'Delete' || event.key === 'Backspace')) {
			event.preventDefault();
			removeSelected();
		}
	}

	function keySelectedVertices(): void {
		if (selectedIndices.length === 0) return;
		if (keyPathVerticesAtFrame(item.id, currentFrame, selectedIndices)) {
			status = '';
			onedit();
		} else {
			status = m.video_editor_path_animation_frame_blocked();
		}
	}

	function keyAllVertices(): void {
		if (keyPathVerticesAtFrame(item.id, currentFrame, 'all')) {
			status = '';
			onedit();
		} else {
			status = m.video_editor_path_animation_frame_blocked();
		}
	}

	function clearPathKeys(): void {
		if (!clearPathVertexKeyframes(item.id)) return;
		status = '';
		onedit();
	}

	function vertexPoint(vertex: ShapePathVertex): OverlayPoint {
		return { x: vertex.position[0] * width, y: vertex.position[1] * height };
	}

	function handlePoint(vertex: ShapePathVertex, handle: 'in' | 'out'): OverlayPoint {
		const offset = handle === 'in' ? vertex.inHandle : vertex.outHandle;
		return {
			x: (vertex.position[0] + offset[0]) * width,
			y: (vertex.position[1] + offset[1]) * height
		};
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -- application surface owns point drawing and keyboard editing -->
<div
	class="pointer-events-auto absolute border border-[var(--video-editor-guide-strong)] shadow-[0_0_0_1px_black]"
	style={boxStyle}
	data-path-editor
	role="application"
	tabindex="0"
	aria-label={drawing
		? m.video_editor_path_draw_instruction()
		: m.video_editor_path_edit_instruction()}
	onpointerdown={addVertex}
	onkeydown={editorKeydown}
>
	<svg
		bind:this={svg}
		class:cursor-crosshair={drawing}
		class="absolute inset-0 size-full overflow-visible"
		viewBox={`0 0 ${width} ${height}`}
	>
		{#if pathData}
			<path
				d={pathData}
				fill="none"
				stroke="black"
				stroke-width="5"
				stroke-linecap="round"
				stroke-linejoin="round"
				vector-effect="non-scaling-stroke"
				pointer-events="none"
			></path>
			<path
				d={pathData}
				fill="none"
				style:stroke="var(--video-editor-guide)"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
				vector-effect="non-scaling-stroke"
				pointer-events="none"
			></path>
			{#if !drawing}
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<path
					d={pathData}
					fill="none"
					stroke="transparent"
					stroke-width="18"
					vector-effect="non-scaling-stroke"
					class="cursor-copy"
					ondblclick={insertOnPath}><title>{m.video_editor_path_insert_hint()}</title></path
				>
			{/if}
		{/if}

		{#if selectedVertex && selectedIndex !== null}
			{@const point = vertexPoint(selectedVertex)}
			{#each ['in', 'out'] as handle}
				{@const control = handlePoint(selectedVertex, handle as 'in' | 'out')}
				<line
					x1={point.x}
					y1={point.y}
					x2={control.x}
					y2={control.y}
					stroke="white"
					stroke-width="1.5"
					vector-effect="non-scaling-stroke"
					pointer-events="none"
				></line>
				<circle
					cx={control.x}
					cy={control.y}
					r={8 / screenScale}
					fill="white"
					stroke="black"
					stroke-width="2"
					vector-effect="non-scaling-stroke"
					class="cursor-crosshair focus:outline-none"
					role="button"
					tabindex="0"
					aria-label={handle === 'in'
						? m.video_editor_path_in_handle({ index: selectedIndex + 1 })
						: m.video_editor_path_out_handle({ index: selectedIndex + 1 })}
					onpointerdown={(event) => startHandle(event, handle as 'in' | 'out')}
				></circle>
			{/each}
		{/if}

		{#each visibleVertices as vertex, index (index)}
			{@const point = vertexPoint(vertex)}
			<ContextMenu.Root>
				<ContextMenu.Trigger disabled={drawing}>
					{#snippet child({ props })}
						<circle
							{...props}
							cx={point.x}
							cy={point.y}
							r={drawing && index === 0 ? 9 / screenScale : 7 / screenScale}
							style:fill={selectedIndices.includes(index) ? 'white' : 'var(--video-editor-guide)'}
							stroke="black"
							stroke-width="2"
							vector-effect="non-scaling-stroke"
							class="cursor-move focus:outline-none focus-visible:stroke-white"
							role="button"
							tabindex="0"
							aria-pressed={selectedIndices.includes(index)}
							aria-label={drawing && index === 0
								? m.video_editor_path_close()
								: m.video_editor_path_vertex({ index: index + 1 })}
							onpointerdown={(event) => startVertex(event, index)}
							ondblclick={(event) => toggleVertex(event, index)}
							oncontextmenu={(event) => {
								prepareVertexContextMenu(index);
								if (props.oncontextmenu instanceof Function) props.oncontextmenu(event);
							}}
							onkeydown={(event) => {
								vertexKeydown(event, index);
								if (
									!openVertexContextMenuFromKeyboard(event) &&
									props.onkeydown instanceof Function
								) {
									props.onkeydown(event);
								}
							}}
						></circle>
					{/snippet}
				</ContextMenu.Trigger>
				<ContextMenu.Content class="video-editor-theme w-48">
					<ContextMenu.Item disabled={topologyLocked} onclick={insertAfterSelected}>
						{m.video_editor_path_add_point()}
					</ContextMenu.Item>
					<ContextMenu.Item disabled={!canDeleteSelected} onclick={removeSelected}>
						{m.video_editor_path_delete_point()}
					</ContextMenu.Item>
					<ContextMenu.Separator />
					<ContextMenu.Item
						disabled={!canConvertSelectedToCurve}
						onclick={() => convertSelectedVertices('curve')}
					>
						{m.video_editor_path_convert_curve()}
					</ContextMenu.Item>
					<ContextMenu.Item
						disabled={!canConvertSelectedToCorner}
						onclick={() => convertSelectedVertices('corner')}
					>
						{m.video_editor_path_convert_corner()}
					</ContextMenu.Item>
					<ContextMenu.Separator />
					<ContextMenu.Item disabled={topologyLocked} onclick={reversePath}>
						{m.video_editor_path_reverse()}
					</ContextMenu.Item>
					<ContextMenu.Item
						disabled={topologyLocked || item.pathClosed === false || selectedIndex === 0}
						onclick={setFirstPoint}
					>
						{m.video_editor_path_set_first()}
					</ContextMenu.Item>
					<ContextMenu.Separator />
					<ContextMenu.Item onclick={keySelectedVertices}>
						{m.video_editor_path_key_selected()}
					</ContextMenu.Item>
				</ContextMenu.Content>
			</ContextMenu.Root>
		{/each}
	</svg>
</div>

<div
	class="pointer-events-auto absolute end-2 bottom-2 flex max-w-[calc(100%_-_1rem)] flex-col items-center gap-1"
	class:start-2={toolbarContext === 'path'}
>
	{#if topologyLocked || status}
		<output
			class="max-w-full rounded bg-black/85 px-2 py-1 text-center text-[10px] text-amber-100 shadow-lg"
			aria-live="polite"
		>
			{status || m.video_editor_path_topology_locked()}
		</output>
	{/if}
	<div
		class="flex min-h-8 max-w-full flex-wrap items-center justify-center gap-0.5 rounded bg-black/85 p-0.5 text-[10px] text-white shadow-lg [&_button]:min-h-[25px] [&_button]:shrink-0 [&_button]:whitespace-nowrap [@media(pointer:coarse)]:[&_button]:min-h-11 [@media(pointer:coarse)]:[&_button]:min-w-11"
		role="toolbar"
		aria-label={toolbarContext === 'mask'
			? m.image_editor_more_actions()
			: m.video_editor_canvas_tool_path()}
	>
		{#if toolbarContext === 'path'}
			<Tip label={m.video_editor_path_pen_mode()} hint={m.video_editor_path_draw_hint()} side="top">
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="rounded px-2 py-1 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white aria-pressed:bg-[var(--video-editor-guide-soft)]"
						aria-pressed={drawing}
						disabled={!drawing && !canEnterPenMode}
						onclick={() => setPathToolMode('pen')}>{m.video_editor_path_pen_mode()}</button
					>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_path_edit_mode()}
				hint={`${m.video_editor_path_edit_hint()} ${m.video_editor_path_selection_hint()}`}
				side="top"
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="rounded px-2 py-1 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white aria-pressed:bg-[var(--video-editor-guide-soft)]"
						aria-pressed={!drawing}
						onclick={() => setPathToolMode('edit')}>{m.video_editor_path_edit_mode()}</button
					>
				{/snippet}
			</Tip>
		{/if}
		{#if drawing}
			{#if !mustClose}<button
					type="button"
					class="rounded px-2 py-1 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white disabled:opacity-40"
					disabled={storedVertices.length < 2}
					onclick={() => finishDrawing(false)}>{m.video_editor_path_finish_open()}</button
				>{/if}
			<Tip
				label={m.video_editor_path_finish_closed()}
				hint={toolbarContext === 'mask' ? m.video_editor_path_draw_hint() : ''}
				side="top"
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="rounded px-2 py-1 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white disabled:opacity-40"
						disabled={storedVertices.length < 3}
						onclick={() => finishDrawing(true)}>{m.video_editor_path_finish_closed()}</button
					>
				{/snippet}
			</Tip>
		{:else}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props: menuProps })}
						<Tip
							label={m.image_editor_more_actions()}
							hint={toolbarContext === 'mask'
								? `${m.video_editor_path_edit_hint()} ${m.video_editor_path_selection_hint()}`
								: ''}
							side="top"
						>
							{#snippet trigger(tipProps)}
								<button
									{...mergeProps(menuProps, tipProps)}
									type="button"
									class="flex size-7 items-center justify-center rounded hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white"
									aria-label={m.image_editor_more_actions()}
									><ThemeIcon role="more-horizontal" class="size-3.5" /></button
								>
							{/snippet}
						</Tip>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content
					side="top"
					align="end"
					class="w-56 max-w-[calc(100vw-1rem)] [@media(pointer:coarse)]:[&_[role^=menuitem]]:min-h-11"
				>
					{#if toolbarContext === 'path'}
						<DropdownMenu.Item
							disabled={!canConvertSelectedToCurve}
							onSelect={() => convertSelectedVertices('curve')}
						>
							{m.video_editor_path_convert_curve()}
						</DropdownMenu.Item>
						<DropdownMenu.Item
							disabled={!canConvertSelectedToCorner}
							onSelect={() => convertSelectedVertices('corner')}
						>
							{m.video_editor_path_convert_corner()}
						</DropdownMenu.Item>
					{/if}
					<DropdownMenu.Item
						disabled={selectedIndex === null || topologyLocked}
						onSelect={insertAfterSelected}>{m.video_editor_path_add_point()}</DropdownMenu.Item
					>
					{#if toolbarContext === 'path'}<DropdownMenu.Item
							disabled={!canDeleteSelected}
							onSelect={removeSelected}>{m.video_editor_path_delete_point()}</DropdownMenu.Item
						>{/if}
					<DropdownMenu.Separator />
					<DropdownMenu.Item disabled={selectedIndices.length === 0} onSelect={keySelectedVertices}
						>{m.video_editor_path_key_selected()}</DropdownMenu.Item
					>
					<DropdownMenu.Item disabled={storedVertices.length === 0} onSelect={keyAllVertices}
						>{m.video_editor_path_key_all()}</DropdownMenu.Item
					>
					<DropdownMenu.CheckboxItem
						checked={showAllLanes}
						onCheckedChange={(checked) => pathVertexSelectionStore.setShowAll(item.id, checked)}
						>{m.video_editor_path_show_all_lanes()}</DropdownMenu.CheckboxItem
					>
					{#if topologyLocked}<DropdownMenu.Separator /><DropdownMenu.Item onSelect={clearPathKeys}
							>{m.video_editor_path_clear_keys()}</DropdownMenu.Item
						>{/if}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
	</div>
</div>
