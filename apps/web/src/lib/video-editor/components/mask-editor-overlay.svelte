<!--
	Mask editor overlay: bezier mask-path editing surfaced as a dedicated Mask
	canvas tool. Geometry editing reuses PathEditorOverlay (pen draw, vertex /
	handle drags, segment insert, keying); this wrapper adds the mask-level
	chrome FreeCut exposes in its mask editor: an explicit Pen vs Edit mode
	switch, direction-preserving smooth conversion, and point deletion with
	atomic undo. Topology edits are refused while path-vertex keyframes exist,
	matching the inner editor.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
	import type { ShapePathVertex, TimelineItem } from '#lib/video-editor/project/types.ts';
	import { updateItemProperties } from '#lib/video-editor/timeline/actions/items.ts';
	import { commitPathGeometryAtFrame } from '#lib/video-editor/timeline/actions/path-vertex-keyframes.ts';
	import { hasPathVertexKeyframes } from '#lib/video-editor/timeline/path-vertex-keyframes.ts';
	import { pathVertexSelectionStore } from '#lib/video-editor/timeline/stores/path-vertex-selection-store.svelte.ts';
	import { pathVertexToCorner, removePathVertex } from '#lib/video-editor/shapes/path-edit.ts';
	import { maskVertexToBezier } from '#lib/video-editor/shapes/mask-vertices.ts';
	import PathEditorOverlay from './path-editor-overlay.svelte';

	let {
		item,
		canvasWidth,
		canvasHeight,
		currentFrame,
		boxStyle,
		screenScale,
		onedit
	}: {
		item: TimelineItem;
		canvasWidth: number;
		canvasHeight: number;
		currentFrame: number;
		boxStyle: string;
		screenScale: number;
		onedit: () => void;
	} = $props();

	let session = $state(0);
	let status = $state('');

	const storedVertices = $derived(item.pathVertices ?? []);
	const closed = $derived(item.pathClosed !== false);
	const topologyLocked = $derived(hasPathVertexKeyframes(item.keyframes));
	const selection = $derived(pathVertexSelectionStore.forItem(item.id));
	const selectedIndices = $derived(selection.indices);
	const penMode = $derived(storedVertices.length === 0);
	const minimumVertexCount = $derived(closed ? 3 : 2);

	function reportGeometry(result: string): void {
		if (result === 'topology') {
			status = m.video_editor_path_topology_locked();
			return;
		}
		if (result === 'frame') {
			status = m.video_editor_path_animation_frame_blocked();
			return;
		}
		status = '';
		if (result === 'committed') onedit();
	}

	function handleInnerEdit(): void {
		status = '';
		onedit();
	}

	function startDrawNew(): void {
		if (topologyLocked) {
			status = m.video_editor_path_topology_locked();
			return;
		}
		if (storedVertices.length > 0) {
			updateItemProperties(item.id, { pathVertices: [] }, 'UPDATE_PATH_GEOMETRY');
		}
		pathVertexSelectionStore.select(item.id, []);
		status = '';
		session += 1;
		onedit();
	}

	function convertSelection(smooth: boolean): void {
		if (selectedIndices.length === 0) return;
		let vertices: ShapePathVertex[] = storedVertices;
		for (const index of selectedIndices) {
			if (!vertices[index]) continue;
			vertices = smooth
				? maskVertexToBezier(vertices, index, closed)
				: pathVertexToCorner(vertices, index);
		}
		reportGeometry(commitPathGeometryAtFrame(item.id, currentFrame, vertices));
	}

	function deleteSelection(): void {
		if (selectedIndices.length === 0) return;
		if (topologyLocked) {
			status = m.video_editor_path_topology_locked();
			return;
		}
		if (storedVertices.length - selectedIndices.length < minimumVertexCount) return;
		let vertices: ShapePathVertex[] | null = storedVertices;
		for (const index of selectedIndices.toSorted((left, right) => right - left)) {
			vertices = vertices ? removePathVertex(vertices, index, minimumVertexCount) : null;
		}
		if (!vertices) return;
		updateItemProperties(item.id, { pathVertices: vertices }, 'UPDATE_PATH_GEOMETRY');
		pathVertexSelectionStore.select(item.id, []);
		status = '';
		onedit();
	}

	const pointActions = $derived([
		{
			id: 'smooth',
			label: m.video_editor_mask_convert_smooth(),
			icon: 'editor-smooth' as const,
			run: () => convertSelection(true)
		},
		{
			id: 'corner',
			label: m.video_editor_mask_convert_corner(),
			icon: 'editor-corner' as const,
			run: () => convertSelection(false)
		},
		{
			id: 'delete',
			label: m.video_editor_mask_delete_points(),
			icon: 'editor-delete' as const,
			run: deleteSelection
		}
	]);
</script>

{#snippet pointButton(action: (typeof pointActions)[number], props: Record<string, unknown>)}
	<button
		{...props}
		type="button"
		class="flex size-[25px] items-center justify-center rounded-[4px] hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white disabled:opacity-40"
		disabled={selectedIndices.length === 0}
		aria-label={action.label}
		onclick={action.run}
	>
		<ProtectedIcon icon={action.icon} class="size-3.5" />
	</button>
{/snippet}

<div class="pointer-events-none absolute inset-0 z-20" data-mask-editor>
	<div
		class="pointer-events-auto absolute start-2 bottom-2 z-30 flex min-h-8 items-center gap-0.5 overflow-x-auto rounded-md border border-white/15 bg-black/80 p-0.5 text-white shadow-lg [&_button]:shrink-0 [@media(pointer:coarse)]:[&_button]:min-h-11 [@media(pointer:coarse)]:[&_button]:min-w-11"
		style:max-width={penMode ? 'calc(100% - 9rem)' : 'calc(100% - 4.5rem)'}
		role="toolbar"
		aria-label={m.video_editor_canvas_tool_mask()}
	>
		<div
			class="flex h-[25px] shrink-0 items-center overflow-hidden rounded-[4px] [@media(pointer:coarse)]:h-11"
			role="group"
			aria-label={m.video_editor_canvas_tool_mask()}
		>
			<button
				type="button"
				class="flex h-[25px] items-center px-1.5 text-[10px] focus-visible:outline-2 focus-visible:outline-white"
				class:bg-white={penMode}
				class:text-black={penMode}
				aria-pressed={penMode}
				onclick={startDrawNew}
			>
				{m.video_editor_mask_mode_draw()}
			</button>
			<button
				type="button"
				class="flex h-[25px] items-center px-1.5 text-[10px] focus-visible:outline-2 focus-visible:outline-white"
				class:bg-white={!penMode}
				class:text-black={!penMode}
				aria-pressed={!penMode}
				disabled={penMode}
				onclick={() => {
					status = '';
				}}
			>
				{m.video_editor_mask_mode_edit()}
			</button>
		</div>
		{#if !penMode}
			{#each pointActions as action (action.id)}
				<Tip
					label={action.label}
					hint={selectedIndices.length === 0 ? m.video_editor_mask_select_points() : ''}
				>
					{#snippet trigger(props)}
						{#if selectedIndices.length === 0}
							<!-- A disabled button gets no pointer events, so the wrapper opens the tooltip. -->
							<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
							<span {...props} class="inline-flex" tabindex="0">
								{@render pointButton(action, {})}
							</span>
						{:else}
							{@render pointButton(action, props)}
						{/if}
					{/snippet}
				</Tip>
			{/each}
		{/if}
	</div>
	{#if status}
		<output
			class="pointer-events-auto absolute top-12 left-1/2 z-30 max-w-[calc(100%-1rem)] -translate-x-1/2 rounded border border-white/15 bg-black/80 px-2 py-1 text-[10px] text-amber-100 shadow-lg [@media(pointer:coarse)]:top-16"
			aria-live="polite"
		>
			{status}
		</output>
	{/if}
	{#key session}
		<PathEditorOverlay
			{item}
			{canvasWidth}
			{canvasHeight}
			{currentFrame}
			{boxStyle}
			{screenScale}
			toolbarContext="mask"
			onedit={handleInnerEdit}
		/>
	{/key}
</div>
