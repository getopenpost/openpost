<script lang="ts">
	import TruncatedName from './truncated-name.svelte';
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import { onDestroy } from 'svelte';
	import { ContextMenu } from 'bits-ui';
	import * as UiContextMenu from '@openpost/ui/components/context-menu';
	import LayerContextMenuItems from './layer-context-menu-items.svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { useImageEditor } from '../editor.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/contracts';
	import type { ProtectedIconRole } from '@openpost/ui/themes/icons/protected-icon';
	import type { ImageEditorLayer, ImageEditorPage } from '../types';
	import { isEmptyImageEditorPaintLayer } from '../document';
	import { imageEditorLayerDropIndicator } from '../layer-drop';
	import { m } from '#lib/paraglide/messages.js';
	import { treeKeyboardAction } from '../tree-keyboard';

	type LayerGlyph =
		| { kind: 'theme'; role: ThemeIconRole }
		| { kind: 'protected'; role: ProtectedIconRole };

	interface LayerTreeItem {
		id: string;
		name: string;
		type: ImageEditorLayer['type'];
		visible: boolean;
		locked: boolean;
		effectivelyLocked: boolean;
		parentID: string;
		glyph: LayerGlyph;
		depth: number;
		hasChildren: boolean;
		layer: Pick<ImageEditorLayer, 'id' | 'type'>;
	}

	let { reserveEndSpace = false }: { reserveEndSpace?: boolean } = $props();

	const editor = useImageEditor();

	function layerTypeLabel(type: ImageEditorLayer['type']): string {
		switch (type) {
			case 'image':
				return m.common_image();
			case 'shape':
				return m.image_editor_shape_kind();
			case 'text':
				return m.video_editor_tool_text();
			case 'group':
				return m.image_editor_layer_type_group();
			case 'paint':
				return m.image_editor_layer_type_drawing();
			default:
				return type;
		}
	}

	function layerAccessibleState(item: Pick<LayerTreeItem, 'locked' | 'visible'>): string {
		// Each state message carries its own leading separator (", locked").
		return `${item.locked ? m.image_editor_locked_state() : ''}${item.visible ? '' : m.image_editor_hidden_state()}`;
	}
	let draggingID = $state('');
	let pointerDraggingID = $state('');
	let pointerTargetID = $state('');
	let pointerTargetPosition = $state<'above' | 'below' | 'inside'>('above');
	let renamingID = $state('');
	let renameDraft = $state('');
	let focusedLayerID = $state('');
	let treeHasFocus = $state(false);
	let focusedIndex = $state(0);
	let scrollContainer: HTMLDivElement | null = null;
	let pointerID = -1;
	let pointerStartX = 0;
	let pointerStartY = 0;
	let pointerDragActive = $state(false);
	let pointerCaptureElement: HTMLElement | null = null;
	let touchIdentifier = -1;
	let contextRenameTimer: ReturnType<typeof setTimeout> | undefined;
	const collapsedGroups = new SvelteSet<string>();
	let previousItemMap = new Map<string, LayerTreeItem>();
	let previousItems: LayerTreeItem[] = [];
	let selectedIDs = $derived(new Set(editor.selectedLayerIDs));
	let items = $derived(flattenLayers(editor.activePage, collapsedGroups));
	let dropIndicator = $derived(
		imageEditorLayerDropIndicator(items, pointerTargetID, pointerTargetPosition, pointerDraggingID)
	);

	$effect(() => {
		const selectedID = editor.selectedLayerIDs.at(-1);
		const container = scrollContainer;
		if (!selectedID || !container) return;
		const frame = requestAnimationFrame(() => {
			if (container.scrollHeight <= container.clientHeight) return;
			const row = container.querySelector<HTMLElement>(
				`[data-image-editor-layer-id="${CSS.escape(selectedID)}"]`
			);
			if (!row || row.contains(document.activeElement)) return;
			const cRect = container.getBoundingClientRect();
			const rRect = row.getBoundingClientRect();
			if (rRect.top >= cRect.top && rRect.bottom <= cRect.bottom) return;
			row.scrollIntoView({ block: 'nearest' });
		});
		return () => cancelAnimationFrame(frame);
	});

	function layerIcon(layer: ImageEditorLayer): LayerGlyph {
		if (layer.type === 'text') return { kind: 'protected', role: 'editor-text' };
		if (layer.type === 'image') return { kind: 'theme', role: 'image' };
		// Raster paint-layer type glyph, not an edit action (see icons/MIGRATION.md).
		if (isEmptyImageEditorPaintLayer(layer)) return { kind: 'protected', role: 'editor-paint' };
		if (layer.type === 'paint') return { kind: 'protected', role: 'editor-paint' };
		if (layer.type === 'group') return { kind: 'protected', role: 'editor-group' };
		switch (layer.shape?.kind) {
			case 'rectangle':
				return { kind: 'protected', role: 'editor-shape-rectangle' };
			case 'rounded_rectangle':
				return { kind: 'protected', role: 'editor-shape-rounded-rectangle' };
			case 'ellipse':
				return { kind: 'protected', role: 'editor-shape-ellipse' };
			case 'line':
				// Same stroke glyph the Add panel uses for the line tool.
				return { kind: 'theme', role: 'remove' };
			default:
				return { kind: 'protected', role: 'editor-shapes' };
		}
	}

	function reorder(
		droppedID: string,
		targetID: string,
		position: 'above' | 'below' | 'inside'
	): void {
		if (position === 'inside') editor.moveLayerToGroup(droppedID, targetID);
		else editor.moveLayerRelative(droppedID, targetID, position);
	}

	function moveWithKeyboard(id: string, delta: number): void {
		editor.reorderLayer(id, delta > 0 ? 'forward' : 'backward');
	}

	function focusLayer(id: string): void {
		focusedLayerID = id;
		queueMicrotask(() => {
			scrollContainer
				?.querySelector<HTMLElement>(`[data-image-editor-layer-id="${CSS.escape(id)}"]`)
				?.focus();
		});
	}

	function handleTreeKeydown(event: KeyboardEvent, item: LayerTreeItem, index: number): void {
		if (renamingID === item.id || event.target !== event.currentTarget) return;
		if (event.key === ' ') {
			event.preventDefault();
			editor.selectLayer(
				item.id,
				event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'replace'
			);
			return;
		}
		if (event.key === 'Enter' || event.key === 'F2') {
			event.preventDefault();
			startRename(item);
			return;
		}
		if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
			event.preventDefault();
			moveWithKeyboard(item.id, event.key === 'ArrowUp' ? 1 : -1);
			return;
		}
		if (event.altKey && event.key === 'ArrowLeft' && item.parentID) {
			event.preventDefault();
			editor.moveLayerOutOfGroup(item.id);
			return;
		}
		if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
		const action = treeKeyboardAction(
			event,
			items.map((entry) => ({
				id: entry.id,
				parentId: entry.parentID || undefined,
				hasChildren: entry.hasChildren,
				expanded: !collapsedGroups.has(entry.id)
			})),
			index
		);
		if (action.type === 'none') return;
		event.preventDefault();
		if (action.type === 'toggle') toggleGroup(action.id);
		else focusLayer(action.id);
	}

	function layerAtPoint(
		x: number,
		y: number,
		sourceID: string
	): { id: string; position: 'above' | 'below' | 'inside' } | null {
		const rows = scrollContainer?.querySelectorAll<HTMLElement>('[data-image-editor-layer-id]');
		const source = editor.activePage?.layers.find((layer) => layer.id === sourceID);
		if (!rows?.length || !source) return null;
		const groupDestinations = new Set(
			editor.groupDestinationsForLayer(sourceID).map((group) => group.id)
		);
		let nearest: { id: string; position: 'above' | 'below' | 'inside' } | null = null;
		let nearestDistance = Number.POSITIVE_INFINITY;
		for (const row of rows) {
			const id = row.dataset.imageEditorLayerId ?? '';
			const candidate = editor.activePage?.layers.find((layer) => layer.id === id);
			if (!candidate || id === sourceID) continue;
			const bounds = row.getBoundingClientRect();
			const inside =
				candidate.type === 'group' &&
				groupDestinations.has(candidate.id) &&
				x >= bounds.left + Math.min(44, bounds.width * 0.2) &&
				y >= bounds.top &&
				y <= bounds.bottom;
			if (inside) return { id, position: 'inside' };
			if (candidate.parent_id !== source.parent_id) continue;
			const position = y < (bounds.top + bounds.bottom) / 2 ? 'above' : 'below';
			if (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
				return { id, position };
			}
			const distance = Math.abs(y - (bounds.top + bounds.bottom) / 2);
			if (distance < nearestDistance) {
				nearestDistance = distance;
				nearest = { id, position };
			}
		}
		return nearest;
	}

	function attachScrollContainer(node: HTMLDivElement): () => void {
		scrollContainer = node;
		return () => {
			if (scrollContainer === node) scrollContainer = null;
		};
	}

	function startPointerReorder(event: PointerEvent, id: string): void {
		if (event.button !== 0 || pointerID >= 0) return;
		if (!editor.canEdit || editor.isLayerLocked(id) || renamingID === id || touchIdentifier >= 0)
			return;
		event.preventDefault();
		event.stopPropagation();
		editor.selectLayer(id);
		pointerID = event.pointerId;
		pointerStartX = event.clientX;
		pointerStartY = event.clientY;
		pointerDragActive = false;
		pointerDraggingID = id;
		pointerTargetID = id;
		pointerCaptureElement = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
		try {
			pointerCaptureElement?.setPointerCapture(event.pointerId);
		} catch {
			// Synthetic pointer events may not create an active pointer capture.
		}
	}

	function continuePointerReorder(event: PointerEvent): void {
		if (event.pointerId !== pointerID || !pointerDraggingID) return;
		event.preventDefault();
		const distance = Math.hypot(event.clientX - pointerStartX, event.clientY - pointerStartY);
		if (distance < 6 && !pointerDragActive) return;
		pointerDragActive = true;
		const target = layerAtPoint(event.clientX, event.clientY, pointerDraggingID);
		if (target) {
			pointerTargetID = target.id;
			pointerTargetPosition = target.position;
		}

		autoScroll(event.clientY);
	}

	function finishPointerReorder(event: PointerEvent, cancelled = false): void {
		if (event.pointerId !== pointerID || !pointerDraggingID) return;
		event.preventDefault();
		event.stopPropagation();
		if (!cancelled && pointerDragActive && pointerTargetID) {
			reorder(pointerDraggingID, pointerTargetID, pointerTargetPosition);
		}
		resetReorder();
	}

	function resetReorder(): void {
		const id = pointerID;
		pointerID = -1;
		try {
			if (pointerCaptureElement?.hasPointerCapture(id))
				pointerCaptureElement.releasePointerCapture(id);
		} catch {
			// Pointer capture is already gone.
		}
		pointerCaptureElement = null;
		resetTouchReorder();
	}

	function startTouchReorder(event: TouchEvent, id: string): void {
		const touch = event.changedTouches[0];
		if (
			touchIdentifier >= 0 ||
			!touch ||
			!editor.canEdit ||
			editor.isLayerLocked(id) ||
			renamingID === id
		)
			return;
		event.stopPropagation();
		resetReorder();
		touchIdentifier = touch.identifier;
		pointerStartX = touch.clientX;
		pointerStartY = touch.clientY;
		pointerDragActive = false;
		pointerDraggingID = id;
		pointerTargetID = '';
		editor.selectLayer(id);
		window.addEventListener('touchmove', continueTouchReorder, { passive: false });
		window.addEventListener('touchend', finishTouchReorder, { passive: false });
		window.addEventListener('touchcancel', cancelTouchReorder, { passive: false });
	}

	function continueTouchReorder(event: TouchEvent): void {
		const touch = [...event.changedTouches].find(
			(candidate) => candidate.identifier === touchIdentifier
		);
		if (!touch || !pointerDraggingID) return;
		event.preventDefault();
		const distance = Math.hypot(touch.clientX - pointerStartX, touch.clientY - pointerStartY);
		if (distance < 6 && !pointerDragActive) return;
		pointerDragActive = true;
		const target = layerAtPoint(touch.clientX, touch.clientY, pointerDraggingID);
		if (target) {
			pointerTargetID = target.id;
			pointerTargetPosition = target.position;
		}
		autoScroll(touch.clientY);
	}

	function finishTouchReorder(event: TouchEvent): void {
		if (![...event.changedTouches].some((touch) => touch.identifier === touchIdentifier)) return;
		event.preventDefault();
		if (pointerDragActive && pointerTargetID) {
			reorder(pointerDraggingID, pointerTargetID, pointerTargetPosition);
		}
		resetTouchReorder();
	}

	function cancelTouchReorder(event: TouchEvent): void {
		if (![...event.changedTouches].some((touch) => touch.identifier === touchIdentifier)) return;
		resetTouchReorder();
	}

	function resetTouchReorder(): void {
		window.removeEventListener('touchmove', continueTouchReorder);
		window.removeEventListener('touchend', finishTouchReorder);
		window.removeEventListener('touchcancel', cancelTouchReorder);
		touchIdentifier = -1;
		pointerDragActive = false;
		pointerDraggingID = '';
		pointerTargetID = '';
	}

	function autoScroll(clientY: number): void {
		const container = scrollContainer;
		if (!container) return;
		const bounds = container.getBoundingClientRect();
		if (clientY < bounds.top + 48) container.scrollTop -= 14;
		if (clientY > bounds.bottom - 48) container.scrollTop += 14;
	}

	onDestroy(() => {
		resetReorder();
		clearTimeout(contextRenameTimer);
	});

	function startRename(item: Pick<LayerTreeItem, 'id' | 'name'>): void {
		if (!editor.canEdit) return;
		editor.selectLayer(item.id);
		renamingID = item.id;
		renameDraft = item.name;
	}

	function commitRename(item: Pick<LayerTreeItem, 'id' | 'name'>): void {
		if (renamingID !== item.id) return;
		const name = renameDraft.trim();
		renamingID = '';
		if (name && name !== item.name) editor.updateLayer(item.id, { name });
	}

	function startContextRename(item: Pick<LayerTreeItem, 'id' | 'name'>): void {
		clearTimeout(contextRenameTimer);
		contextRenameTimer = setTimeout(() => {
			contextRenameTimer = undefined;
			startRename(item);
		}, 0);
	}

	function focusInput(node: HTMLInputElement): void {
		node.focus();
		node.select();
	}

	function ensureContextSelection(id: string): void {
		if (!selectedIDs.has(id)) editor.selectLayer(id);
	}

	function toggleGroup(id: string): void {
		if (collapsedGroups.has(id)) collapsedGroups.delete(id);
		else collapsedGroups.add(id);
	}

	$effect(() => {
		if (items.some((item) => item.id === focusedLayerID)) return;
		const visible = new Set(items.map((item) => item.id));
		let ancestor = editor.activePage?.layers.find(
			(layer) => layer.id === focusedLayerID
		)?.parent_id;
		while (ancestor && !visible.has(ancestor))
			ancestor = editor.activePage?.layers.find((layer) => layer.id === ancestor)?.parent_id;
		const selected = editor.selectedLayerIDs.find((id) => visible.has(id));
		const next = ancestor ?? selected ?? items[Math.min(focusedIndex, items.length - 1)]?.id ?? '';
		focusedLayerID = next;
		if (treeHasFocus && next) focusLayer(next);
	});

	function flattenLayers(page: ImageEditorPage | null, collapsed: Set<string>): LayerTreeItem[] {
		if (!page) {
			previousItemMap.clear();
			previousItems = [];
			return previousItems;
		}
		const byParent = new Map<string, ImageEditorLayer[]>();
		for (const layer of page.layers) {
			const parentID = layer.parent_id ?? '';
			const children = byParent.get(parentID);
			if (children) children.push(layer);
			else byParent.set(parentID, [layer]);
		}
		const flattened: LayerTreeItem[] = [];
		const nextMap = new Map<string, LayerTreeItem>();
		const append = (parentID: string, depth: number, ancestorLocked: boolean): void => {
			const list = byParent.get(parentID);
			if (!list) return;
			for (let i = list.length - 1; i >= 0; i--) {
				const layer = list[i];
				const children = byParent.get(layer.id);
				const hasChildren = Boolean(children && children.length > 0);
				const effectivelyLocked = ancestorLocked || layer.locked;
				const glyph = layerIcon(layer);
				const prev = previousItemMap.get(layer.id);
				const item =
					prev &&
					prev.name === layer.name &&
					prev.type === layer.type &&
					prev.visible === layer.visible &&
					prev.locked === layer.locked &&
					prev.effectivelyLocked === effectivelyLocked &&
					prev.parentID === parentID &&
					prev.depth === depth &&
					prev.hasChildren === hasChildren &&
					prev.glyph.kind === glyph.kind &&
					prev.glyph.role === glyph.role
						? prev
						: {
								id: layer.id,
								name: layer.name,
								type: layer.type,
								visible: layer.visible,
								locked: layer.locked,
								effectivelyLocked,
								parentID,
								glyph,
								depth,
								hasChildren,
								layer: { id: layer.id, type: layer.type }
							};
				flattened.push(item);
				nextMap.set(item.id, item);
				if (hasChildren && !collapsed.has(layer.id)) append(layer.id, depth + 1, effectivelyLocked);
			}
		};
		append('', 0, false);
		previousItemMap = nextMap;
		if (
			flattened.length === previousItems.length &&
			flattened.every((item, index) => item === previousItems[index])
		) {
			return previousItems;
		}
		previousItems = flattened;
		return flattened;
	}

	function visibilityLabel(item: Pick<LayerTreeItem, 'visible' | 'name'>): string {
		return item.visible
			? m.image_editor_hide_layer({ name: item.name })
			: m.image_editor_show_layer({ name: item.name });
	}

	function lockLabel(item: Pick<LayerTreeItem, 'locked' | 'name'>): string {
		return item.locked
			? m.image_editor_unlock_layer({ name: item.name })
			: m.image_editor_lock_layer({ name: item.name });
	}
</script>

<svelte:document
	onvisibilitychange={() => {
		if (document.hidden) resetReorder();
	}}
/>
<svelte:window
	onblur={resetReorder}
	oncontextmenu={resetReorder}
	onkeydowncapture={(event) => {
		if (event.key !== 'Escape' || event.isComposing || !pointerDraggingID) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		resetReorder();
	}}
	onpointermove={continuePointerReorder}
	onpointerupcapture={finishPointerReorder}
	onpointercancelcapture={(event) => finishPointerReorder(event, true)}
/>

<div class="flex h-full min-h-0 flex-col" data-testid="image-editor-layers">
	<div
		class="flex min-h-9 items-center border-b ps-3 {reserveEndSpace
			? 'pe-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:pe-12'
			: 'pe-2'}"
	>
		<h2 class="text-sm font-semibold text-foreground">
			{m.image_editor_layers()}
		</h2>
		<div class="ms-auto flex items-center gap-1">
			{#if editor.selectedLayerIDs.length > 1}
				<span class="me-1 text-xs text-muted-foreground tabular-nums">
					{m.common_selected({ count: editor.selectedLayerIDs.length })}
				</span>
			{/if}
			<Button
				variant="ghost"
				size="icon-xs"
				onclick={() => editor.addEmptyLayer()}
				disabled={!editor.canEdit}
				aria-label={m.image_editor_add_layer()}
			>
				<ThemeIcon role="add" />
			</Button>
		</div>
	</div>
	<div
		{@attach attachScrollContainer}
		class="min-h-0 flex-1 overflow-y-auto p-2"
		role="tree"
		aria-label={m.image_editor_layers()}
		aria-multiselectable="true"
		onfocusin={() => {
			treeHasFocus = true;
		}}
		onfocusout={(event) => {
			if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget))
				treeHasFocus = false;
		}}
	>
		{#if items.length}
			{#each items as item (item.id)}
				{@const layerGlyphRef = item.glyph}
				{@const effectivelyLocked = item.effectivelyLocked}
				{@const isSelected = selectedIDs.has(item.id)}
				<div
					animate:flip={{ duration: prefersReducedMotion.current ? 0 : 160 }}
					transition:slide={{ duration: prefersReducedMotion.current ? 0 : 160 }}
				>
					<UiContextMenu.Root
						onOpenChange={(open) => {
							if (open) ensureContextSelection(item.id);
						}}
					>
						<ContextMenu.Trigger disabled={!editor.canEdit}>
							{#snippet child({ props })}
								<div
									{...props}
									role="treeitem"
									aria-level={item.depth + 1}
									aria-expanded={item.hasChildren ? !collapsedGroups.has(item.id) : undefined}
									aria-selected={isSelected}
									data-image-editor-layer-id={item.id}
									data-drop-position={dropIndicator?.id === item.id
										? dropIndicator.position
										: undefined}
									aria-label={m.image_editor_layer_accessible({
										name: item.name,
										type: layerTypeLabel(item.type),
										state: layerAccessibleState(item)
									})}
									tabindex={focusedLayerID === item.id && renamingID !== item.id ? 0 : -1}
									draggable={editor.canEdit && !effectivelyLocked && renamingID !== item.id}
									class="image-editor-layer-row group flex min-h-8 items-center gap-1 rounded-md pe-1 text-sm lg:text-xs [@media(pointer:coarse)]:text-sm {isSelected
										? 'bg-primary/10 font-medium text-foreground'
										: 'hover:bg-muted'} {!item.visible ? 'opacity-60' : ''} {pointerDraggingID ===
										item.id && pointerDragActive
										? 'opacity-60'
										: ''}"
									class:layer-row-focused={focusedLayerID === item.id}
									style:padding-inline-start={`${item.depth * 14 + 4}px`}
									onfocus={() => {
										focusedLayerID = item.id;
										focusedIndex = items.indexOf(item);
									}}
									onclick={(event) =>
										editor.selectLayer(
											item.id,
											event.shiftKey
												? 'range'
												: event.metaKey || event.ctrlKey
													? 'toggle'
													: 'replace'
										)}
									ondblclick={() => startRename(item)}
									ondragstart={() => (draggingID = item.id)}
									ondragover={(event) => {
										event.preventDefault();
										const target = draggingID
											? layerAtPoint(event.clientX, event.clientY, draggingID)
											: null;
										if (target?.id === item.id) {
											pointerTargetID = target.id;
											pointerTargetPosition = target.position;
										}
									}}
									ondrop={(event) => {
										if (draggingID) {
											const target = layerAtPoint(event.clientX, event.clientY, draggingID);
											if (target?.id === item.id) reorder(draggingID, target.id, target.position);
										}
										draggingID = '';
										pointerTargetID = '';
									}}
									onkeydown={(event) => {
										handleTreeKeydown(event, item, items.indexOf(item));
										if (!event.defaultPrevented && props.onkeydown instanceof Function) {
											props.onkeydown(event);
										}
									}}
								>
									{#if item.hasChildren}
										<Button
											tabindex={-1}
											variant="ghost"
											size="icon-xs"
											class="size-6 shrink-0 [@media(pointer:coarse)]:size-11"
											onclick={(event) => {
												event.stopPropagation();
												toggleGroup(item.id);
											}}
											aria-label={collapsedGroups.has(item.id)
												? m.image_editor_expand_group({ name: item.name })
												: m.image_editor_collapse_group({ name: item.name })}
										>
											<ThemeIcon
												role="chevron-right"
												class="size-3.5 transition-transform {collapsedGroups.has(item.id)
													? ''
													: 'rotate-90'}"
											/>
										</Button>
									{/if}
									<button
										type="button"
										tabindex={-1}
										class="image-editor-layer-grip flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
										aria-label={m.image_editor_reorder_layer({ name: item.name })}
										disabled={!editor.canEdit || effectivelyLocked || renamingID === item.id}
										data-testid="image-editor-layer-drag-handle"
										onclick={(event) => event.stopPropagation()}
										oncontextmenu={(event) => event.preventDefault()}
										ondragstart={(event) => event.preventDefault()}
										onpointerdown={(event) => startPointerReorder(event, item.id)}
										onpointerup={finishPointerReorder}
										onlostpointercapture={(event) => {
											if (pointerID === event.pointerId) resetReorder();
										}}
										onpointercancel={(event) => finishPointerReorder(event, true)}
										ontouchstart={(event) => startTouchReorder(event, item.id)}
									>
										<ThemeIcon role="drag" class="size-3.5" />
									</button>
									{#if layerGlyphRef.kind === 'theme'}
										<ThemeIcon role={layerGlyphRef.role} class="size-3.5 shrink-0" />
									{:else}
										<ProtectedIcon icon={layerGlyphRef.role} class="size-3.5 shrink-0" />
									{/if}
									{#if renamingID === item.id}
										<Input
											{@attach focusInput}
											size="xs"
											class="min-w-0 flex-1"
											bind:value={renameDraft}
											maxlength={120}
											onclick={(event) => event.stopPropagation()}
											onblur={() => commitRename(item)}
											onkeydown={(event) => {
												event.stopPropagation();
												if (event.key === 'Enter') {
													event.preventDefault();
													commitRename(item);
													focusLayer(item.id);
												}
												if (event.key === 'Escape') {
													event.preventDefault();
													renamingID = '';
													focusLayer(item.id);
												}
											}}
											aria-label={m.image_editor_layer_name()}
										/>
									{:else}
										<TruncatedName text={item.name} class="flex-1" />
									{/if}
									<Button
										tabindex={-1}
										variant="ghost"
										size="icon-xs"
										class="image-editor-layer-action [@media(pointer:coarse)]:size-11"
										data-state-active={!item.visible || undefined}
										aria-label={visibilityLabel(item)}
										onclick={(event) => {
											event.stopPropagation();
											editor.updateLayer(item.id, { visible: !item.visible });
										}}
										disabled={!editor.canEdit}
									>
										<ThemeIcon role={item.visible ? 'eye' : 'eye-off'} />
									</Button>
									<Button
										tabindex={-1}
										variant="ghost"
										size="icon-xs"
										class="image-editor-layer-action [@media(pointer:coarse)]:size-11"
										data-state-active={item.locked || undefined}
										aria-label={lockLabel(item)}
										onclick={(event) => {
											event.stopPropagation();
											editor.updateLayer(item.id, { locked: !item.locked });
										}}
										disabled={!editor.canEdit}
									>
										<ThemeIcon role={item.locked ? 'lock' : 'lock-open'} />
									</Button>
								</div>
							{/snippet}
						</ContextMenu.Trigger>
						<UiContextMenu.Content class="max-w-72 min-w-52">
							<LayerContextMenuItems onRename={() => startContextRename(item)} />
						</UiContextMenu.Content>
					</UiContextMenu.Root>
				</div>
			{/each}
		{:else}
			<p class="p-3 text-sm text-muted-foreground">{m.image_editor_empty_layers()}</p>
		{/if}
	</div>
</div>

<style>
	.image-editor-layer-row {
		position: relative;
		content-visibility: auto;
		contain-intrinsic-size: 40px;
		transition:
			transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1),
			background-color 160ms ease,
			box-shadow 160ms ease;
	}

	.image-editor-layer-row[data-drop-position='above']::before,
	.image-editor-layer-row[data-drop-position='below']::after {
		position: absolute;
		right: 0.25rem;
		left: 0.25rem;
		z-index: 2;
		height: 2px;
		border-radius: 999px;
		background: var(--primary);
		content: '';
	}

	.image-editor-layer-row[data-drop-position='above']::before {
		top: -1px;
	}

	.image-editor-layer-row[data-drop-position='below']::after {
		bottom: -1px;
	}

	.image-editor-layer-row[data-drop-position='inside'] {
		box-shadow: inset 0 0 0 2px var(--primary);
	}

	.image-editor-layer-row :global(.image-editor-layer-action) {
		opacity: 0;
		transition: opacity 120ms ease-out;
	}

	.image-editor-layer-row:hover :global(.image-editor-layer-action),
	.image-editor-layer-row:focus-visible :global(.image-editor-layer-action),
	.image-editor-layer-row:focus-within :global(.image-editor-layer-action),
	.image-editor-layer-row :global(.image-editor-layer-action[data-state-active]) {
		opacity: 1;
	}

	@media (pointer: coarse) {
		.image-editor-layer-row {
			min-height: 48px;
			contain-intrinsic-size: 48px;
		}

		.image-editor-layer-row :global(.image-editor-layer-action) {
			opacity: 1;
		}

		.image-editor-layer-grip {
			width: 44px;
			height: 44px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.image-editor-layer-row {
			transition-duration: 0ms;
		}
	}
</style>
