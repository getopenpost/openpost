<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import IconTooltip from './icon-tooltip.svelte';
	import { imageEditorErrorMessage } from '#lib/image-editor/animation-error-message.ts';
	import { onDestroy, tick } from 'svelte';
	import EditorColorMagnifier from '@openpost/ui/components/editor-color-magnifier';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Slider } from '@openpost/ui/components/slider';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import AppSelect from '#lib/components/app-select.svelte';
	import { OpenPostFabricAdapter } from '../fabric-adapter';
	import type { FullResolutionPage } from '../full-resolution';
	import { useImageEditor } from '../editor.svelte';
	import { useImageEditorCommands } from '../command-context';
	import SelectionToolbar from './selection-toolbar.svelte';
	import { lastImageEditorPreview } from '../preview-queue';
	import PageStandIn from './page-stand-in.svelte';
	import { ImageEditorCanvasDrop } from '../canvas-drop.svelte';
	import { ImageEditorCanvasScopes } from '../canvas-scopes';
	import { ImageEditorCanvasZoom } from '../canvas-zoom';
	import { ImageEditorEyedropper } from '../eyedropper.svelte';
	import { ImageEditorMagicSelection } from '../magic-selection.svelte';
	import { outlinePixels } from '../selection-outline';
	import CanvasGuides from './canvas-guides.svelte';
	import EyedropperOptions from './eyedropper-options.svelte';
	import FloatingPixelsFrame from './floating-pixels-frame.svelte';
	import CanvasLayerPicker from './canvas-layer-picker.svelte';
	import LayerContextMenuItems from './layer-context-menu-items.svelte';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import PaintColorControls from './paint-color-controls.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { startImageEditorMetric } from '../telemetry';
	import {
		ellipsePixelMask,
		intersectPixelMasks,
		normalizeSelectionBounds,
		pixelMaskContainsPoint,
		pixelMaskBounds,
		polygonPixelMask,
		rectanglePixelMask,
		isAreaSelectionTool,
		isPixelTool,
		type SelectionBounds,
		type SelectionPoint
	} from '../selection';
	import type {
		ImageEditorGradientType,
		ImageEditorSelectionMode,
		ImageEditorSelectionTool
	} from '../types';
	import { imageEditorDocumentPoint } from '../viewport';
	import { ImageEditorCropSession, type CropHandle } from '../crop-session.svelte';
	import type { ImageEditorLayer } from '../types';
	import { showToast } from '#lib/toast.ts';

	let {
		onExternalFiles,
		registerPixelSelectionActions,
		onMissingMedia,
		selectionTools = true
	}: {
		/** Off in the Color workspace, whose own controls act on the selection. */
		selectionTools?: boolean;
		onExternalFiles?: (
			files: File[],
			point: SelectionPoint,
			pageID: string,
			replace?: string
		) => void | Promise<void>;
		registerPixelSelectionActions?: (actions: PixelSelectionActions | null) => void;
		onMissingMedia?: (mediaID: string, layerID?: string) => void;
	} = $props();

	interface PixelSelectionActions {
		copy(): ImageEditorLayer[];
		begin(mode: 'promote' | 'cut'): boolean;
		delete(): boolean;
		loadLayerAlpha(): boolean;
	}

	type DragAreaSelectionTool = Exclude<
		ImageEditorSelectionTool,
		'select' | 'magic_wand' | 'polygonal_lasso'
	>;
	type CanvasGestureTool = DragAreaSelectionTool | 'select' | 'pencil' | 'eraser' | 'gradient';
	interface SelectionGesture {
		tool: CanvasGestureTool;
		pointerID: number;
		start: SelectionPoint;
		current: SelectionPoint;
		points: SelectionPoint[];
		pointsString?: string;
		stageBounds?: DOMRect;
		mode: ImageEditorSelectionMode;
		targetLayerID?: string;
		originalSelection?: Uint8Array;
		originalSelectionBounds?: SelectionBounds | null;
	}
	interface PolygonalSelection {
		points: SelectionPoint[];
		current: SelectionPoint;
		mode: ImageEditorSelectionMode;
		targetLayerIDs: string[];
		pageID: string;
	}

	const editor = useImageEditor();
	const commands = useImageEditorCommands();
	let viewportWidth = $state(0);
	let viewportHeight = $state(0);
	/** A drag is moving or resizing something, so nothing may sit in its way. */
	let dragging = $state(false);
	const GRID_BACKGROUND_IMAGE =
		'linear-gradient(to right, rgb(249 115 22 / 0.22) 1px, transparent 1px), linear-gradient(to bottom, rgb(249 115 22 / 0.22) 1px, transparent 1px)';
	let canvasElement = $state<HTMLCanvasElement>();
	let viewport = $state<HTMLDivElement>();
	let stageElement = $state<HTMLDivElement>();
	let adapter = $state.raw<OpenPostFabricAdapter | null>(null);

	const scopes = new ImageEditorCanvasScopes(editor);
	$effect(() => {
		if (!editor.colorScopesActive) return;
		if (canvasElement && editor.activePage) scopes.schedule(canvasElement, editor.activePage.id);
	});
	onDestroy(() => scopes.dispose());
	let canvasOriginDocument = editor.document;
	let ready = $state(false);
	let drawnPageID = $state('');
	let openedPageID = '';
	const standIn = $derived(
		editor.document && editor.activePage && editor.activePage.id !== drawnPageID
			? lastImageEditorPreview(editor.document, editor.activePage)
			: undefined
	);
	let canvasError = $state('');
	let canvasAttempt = $state(0);
	let spacePressed = $state(false);
	let panning = $state(false);
	let zoomGesture: { pointerID: number; x: number; y: number } | null = null;
	let selectionGesture = $state.raw<SelectionGesture | null>(null);
	let polygonalSelection = $state.raw<PolygonalSelection | null>(null);
	let activeSelectionGesture: SelectionGesture | null = null;
	let activeStrokePointStrings: string[] = [];
	let lastCursorPoint: SelectionPoint | null = null;
	let pointerFrame: number | undefined;
	let pendingPointerGestureDirty = false;
	let pendingCursorPointDirty = false;
	let pendingBrushPreviewDirty = false;
	let pendingBrushPreview: SelectionPoint | null = null;
	let pendingPanPosition: { panX: number; panY: number } | null = null;
	const zoom = new ImageEditorCanvasZoom(editor, () => viewport);
	let magicPulse = $state<SelectionPoint | null>(null);
	let brushPreview = $state.raw<SelectionPoint | null>(null);
	let cursorPoint = $state.raw<SelectionPoint | null>(null);
	let imageLoadingTimer: ReturnType<typeof setTimeout> | undefined;
	let loadingImageID = $state('');
	const loadingImage = $derived(
		editor.activePage?.layers.find((layer) => layer.id === loadingImageID && layer.image) ?? null
	);
	/**
	 * The Add panel already loaded this small copy. It is the photo's centre square, so fitting it
	 * inside the frame puts it exactly where the original will draw. Cropped photos get the frame only.
	 */
	const loadingThumbnail = $derived.by(() => {
		const image = loadingImage?.image;
		if (!image || image.crop.width < 1 || image.crop.height < 1) return undefined;
		return getAuthenticatedMediaURL(`/media/${image.media_id}/thumb/sm`);
	});
	let canvasAnnouncement = $state('');
	const environment = {
		editor,
		adapter: () => adapter,
		announce: (message: string) => {
			canvasAnnouncement = message;
		}
	};
	const eyedropper = new ImageEditorEyedropper(environment);
	const magic = new ImageEditorMagicSelection(environment);
	const crop = new ImageEditorCropSession({ ...environment, documentPoint, capturePointer });
	let selectionOverlay = $state<HTMLCanvasElement>();
	let magicPulseTimer: ReturnType<typeof setTimeout> | undefined;
	let eyedropperPointerID = -1;
	let stylusPointerID = -1;
	const drop = new ImageEditorCanvasDrop({
		editor,
		documentPoint,
		swapTarget: pictureToSwap,
		onFiles: (files, point, pageID, replace) =>
			void onExternalFiles?.(files, point, pageID, replace),
		onError(cause) {
			canvasError = imageEditorErrorMessage(cause) ?? m.image_editor_animation_failed();
		}
	});
	onDestroy(() => drop.dispose());
	let layerPickerRef:
		| {
				cycleStart: (event: PointerEvent) => void;
				cycleFinish: (event: PointerEvent) => void;
				cycleCancel: () => void;
				dismiss: () => boolean;
		  }
		| undefined = $state();
	let guiding = $state(false);
	let transformingPixels = $state(false);
	let panStart = { x: 0, y: 0, panX: 0, panY: 0 };
	/** Coordinates show only while a drag draws, selects or places a guide; zoom has its own control. */
	const measuring = $derived(
		Boolean(selectionGesture || polygonalSelection || guiding || transformingPixels)
	);

	function attachCanvas(node: HTMLCanvasElement) {
		canvasElement = node;
		let disposed = false;
		let mountedAdapter: OpenPostFabricAdapter | null = null;
		let resize: ResizeObserver | null = null;
		let resizeFrame = 0;
		let scheduleViewportResize = () => {};
		void (async () => {
			await tick();
			// The viewport node, document and page can attach after the canvas
			// during the same mount. Waiting keeps the editor from getting stuck
			// on the "Preparing canvas" state with no error and no retry.
			let attempts = 0;
			while (!(viewport && editor.document && editor.activePage)) {
				if (disposed) return;
				if (attempts++ >= 240) {
					canvasError = m.image_editor_canvas_failed();
					return;
				}
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			}
			const viewportElement = viewport;
			if (!viewportElement || !editor.document || !editor.activePage) return;
			canvasError = '';
			const finishMetric = startImageEditorMetric('canvas_ready');
			// Fit first: photos can take seconds, and the page should not wait for them oversized.
			editor.setViewportSize(viewportElement.clientWidth, viewportElement.clientHeight);
			editor.fitZoom();
			const next = new OpenPostFabricAdapter({
				canvas: node,
				document: editor.document,
				page: editor.activePage,
				zoom: editor.zoom,
				readOnly: !editor.canEdit,
				selectionColor: getComputedStyle(node).getPropertyValue('--canvas-selection').trim(),
				handleColor: getComputedStyle(node).getPropertyValue('--canvas-handle').trim(),
				onSelection(ids) {
					editor.selectedLayerIDs = ids;
				},
				onPointerActive(active) {
					editor.canvasPointerActive = active;
				},
				onTransform(id, updates) {
					editor.updateTransform(id, updates, '');
				},
				onAltDuplicate(entries) {
					editor.duplicateSelectedAtTransforms(entries);
				},
				onTextChange(id, text, edit) {
					const layer = editor.activePage?.layers.find((item) => item.id === id);
					if (!layer?.text || layer.text.text === text) return layer?.text;
					const next = editor.updateTextContent(id, text, edit);
					canvasOriginDocument = editor.document;
					return next;
				},
				onTextSelectionChange(id, start, end) {
					editor.setTextRange(id, start, end);
				},
				onTextEditingChange(editing) {
					editor.textEditing = editing;
					if (!editing) scheduleViewportResize();
				},
				onImageDimensions(id, width, height) {
					editor.resolveImageDimensions(id, width, height);
				},
				onMissingMedia(mediaID, layerID) {
					onMissingMedia?.(mediaID, layerID);
				},
				onImageLoading(layerID) {
					clearTimeout(imageLoadingTimer);
					if (!layerID) loadingImageID = '';
					// Cached pictures draw at once; only a wait worth explaining gets a stand-in.
					else imageLoadingTimer = setTimeout(() => (loadingImageID = layerID), 120);
				},
				onRender(source, itemId) {
					scopes.schedule(source, itemId);
				},
				onRenderError() {
					canvasError = m.image_editor_canvas_failed();
				}
			});
			mountedAdapter = next;
			try {
				await next.mount();
				if (disposed) {
					next.dispose();
					return;
				}
				adapter = next;
				editor.setViewportSize(viewportElement.clientWidth, viewportElement.clientHeight);
				editor.fitZoom();
				ready = true;
				let fittedWidth = viewportElement.clientWidth;
				let fittedHeight = viewportElement.clientHeight;
				scheduleViewportResize = () => {
					if (disposed || resizeFrame) return;
					// Coalesce bursts into one frame and skip unchanged sizes: writing
					// viewport state re-renders the canvas, which would otherwise
					// re-notify the observer in the same frame (ResizeObserver loop).
					resizeFrame = requestAnimationFrame(() => {
						resizeFrame = 0;
						const nextWidth = viewportElement.clientWidth;
						const nextHeight = viewportElement.clientHeight;
						editor.setViewportSize(nextWidth, nextHeight);
						if (nextWidth === fittedWidth && nextHeight === fittedHeight) return;
						// Keep explicit Fit current, but defer automatic zoom until typing ends.
						if (editor.textEditing) return;
						if (
							Math.abs(nextWidth - fittedWidth) > 32 ||
							Math.abs(nextHeight - fittedHeight) > 32
						) {
							fittedWidth = nextWidth;
							fittedHeight = nextHeight;
							editor.fitZoom(nextWidth, nextHeight);
							editor.panX = 0;
							editor.panY = 0;
						}
					});
				};
				resize = new ResizeObserver(scheduleViewportResize);
				resize.observe(viewportElement);
				void pageDrawn(next, editor.activePage?.id ?? '', Promise.resolve()).then(() =>
					finishMetric()
				);
			} catch {
				next.dispose();
				if (!disposed) canvasError = m.image_editor_canvas_failed();
				finishMetric('error');
			}
		})();
		return () => {
			disposed = true;
			if (resizeFrame) cancelAnimationFrame(resizeFrame);
			resizeFrame = 0;
			resize?.disconnect();
			mountedAdapter?.dispose();
			if (adapter === mountedAdapter) adapter = null;
			ready = false;
			if (canvasElement === node) canvasElement = undefined;
		};
	}

	function attachViewport(node: HTMLDivElement) {
		viewport = node;
		return () => {
			if (viewport === node) viewport = undefined;
		};
	}

	function capturePointer(target: EventTarget | null, pointerID: number): void {
		if (!(target instanceof Element)) return;
		try {
			target.setPointerCapture(pointerID);
		} catch {
			// Synthetic tests and interrupted OS gestures may no longer own the pointer.
			// Window/capture handlers still finish or cancel the transient edit safely.
		}
	}

	function attachStage(node: HTMLDivElement) {
		stageElement = node;
		return () => {
			if (stageElement === node) stageElement = undefined;
		};
	}

	function attachSelectionOverlay(node: HTMLCanvasElement) {
		selectionOverlay = node;
		return () => {
			if (selectionOverlay === node) selectionOverlay = undefined;
		};
	}

	onDestroy(() => {
		editor.canvasPointerActive = false;
		if (magicPulseTimer) clearTimeout(magicPulseTimer);
		if (pointerFrame !== undefined) cancelAnimationFrame(pointerFrame);
		zoom.dispose();
		magic.dispose();
		eyedropper.dispose();
	});

	function setActiveSelectionGesture(next: SelectionGesture | null): void {
		activeSelectionGesture = next;
		pendingPointerGestureDirty = false;
		if (!next) {
			activeStrokePointStrings = [];
			selectionGesture = null;
			return;
		}
		activeStrokePointStrings = next.points.map((point) => `${point.x},${point.y}`);
		selectionGesture = {
			...next,
			pointsString: activeStrokePointStrings.join(' ')
		};
	}

	function flushPointerFrame(): void {
		pointerFrame = undefined;
		if (pendingPointerGestureDirty && activeSelectionGesture) {
			pendingPointerGestureDirty = false;
			selectionGesture = {
				...activeSelectionGesture,
				pointsString: activeStrokePointStrings.join(' ')
			};
		}
		if (pendingCursorPointDirty) {
			pendingCursorPointDirty = false;
			if (activeSelectionGesture || polygonalSelection || guiding || transformingPixels) {
				cursorPoint = lastCursorPoint;
			}
		}
		if (pendingBrushPreviewDirty) {
			pendingBrushPreviewDirty = false;
			brushPreview = pendingBrushPreview;
		}
		if (pendingPanPosition) {
			const next = pendingPanPosition;
			pendingPanPosition = null;
			editor.panX = next.panX;
			editor.panY = next.panY;
		}
	}

	function schedulePointerFrame(): void {
		if (pointerFrame !== undefined) return;
		pointerFrame = requestAnimationFrame(flushPointerFrame);
	}

	/** Counts finished drawings, for what is measured from them. */
	let drawings = $state(0);
	let pendingSyncFrame: number | undefined;
	let pendingSyncArgs: {
		adapter: OpenPostFabricAdapter;
		document: NonNullable<typeof editor.document>;
		page: NonNullable<typeof editor.activePage>;
		animation: {
			timeMs: number;
			frameOverrides: Readonly<Record<string, number>>;
		};
	} | null = null;

	function runCanvasSync(args: NonNullable<typeof pendingSyncArgs>): void {
		const { adapter, document, page, animation } = args;
		const drawing = adapter.sync(document, page, animation);
		drawing.catch((cause) => {
			if (!(cause instanceof DOMException && cause.name === 'AbortError'))
				canvasError = imageEditorErrorMessage(cause) ?? m.image_editor_canvas_failed();
		});
		void drawing.then(
			() => drawings++,
			() => undefined
		);
		// Once edited, the page no longer looks like its last preview.
		if (page.id === openedPageID) drawnPageID = page.id;
		else void pageDrawn(adapter, page.id, drawing);
	}

	async function pageDrawn(
		drawnBy: OpenPostFabricAdapter,
		pageID: string,
		drawing: Promise<void>
	): Promise<void> {
		openedPageID = pageID;
		await drawing.catch(() => undefined);
		await drawnBy.whenPhotosReady();
		if (openedPageID === pageID) drawnPageID = pageID;
	}

	onDestroy(() => {
		if (pendingSyncFrame !== undefined) cancelAnimationFrame(pendingSyncFrame);
		pendingSyncFrame = undefined;
		pendingSyncArgs = null;
	});

	$effect(() => {
		const document = editor.document;
		const page = editor.activePage;
		const draggingPreview = editor.colorPreviewActive || editor.effectPreviewActive;
		const animation = {
			timeMs: editor.animationTimeMs,
			frameOverrides: editor.animationFrameOverrides
		};
		if (!adapter || !document || !page) return;
		if (document === canvasOriginDocument) {
			canvasOriginDocument = null;
			adapter.accept(document, page);
			return;
		}
		const args = { adapter, document, page, animation };
		// A live slider can change more often than the screen draws.
		if (draggingPreview) {
			pendingSyncArgs = args;
			if (pendingSyncFrame === undefined) {
				pendingSyncFrame = requestAnimationFrame(() => {
					pendingSyncFrame = undefined;
					const latest = pendingSyncArgs;
					pendingSyncArgs = null;
					if (latest) runCanvasSync(latest);
				});
			}
			return;
		}
		if (pendingSyncFrame !== undefined) {
			cancelAnimationFrame(pendingSyncFrame);
			pendingSyncFrame = undefined;
			pendingSyncArgs = null;
		}
		runCanvasSync(args);
	});

	$effect(() => {
		adapter?.setSelection(editor.selectedLayerIDs);
	});

	$effect(() => {
		adapter?.setColorGradeComparisonBefore({
			page: editor.colorComparisonBefore && editor.colorComparisonPage,
			layerIDs: editor.colorComparisonBefore ? editor.colorComparisonLayerIDs : []
		});
	});

	$effect(() => {
		if (editor.activeTool !== 'eyedropper') eyedropper.reset();
	});

	$effect(() => {
		const sessionID = crop.baseLayer?.id;
		const activeID = crop.layer?.id;
		if (!sessionID || (editor.activeTool === 'crop' && activeID === sessionID)) return;
		adapter?.previewImageLayer(sessionID);
		crop.resetSession();
	});

	$effect(() => {
		const request = editor.textEditRequest;
		if (!request || !adapter) return;
		// The adapter keeps the request pending until the layer's object exists after sync.
		adapter.enterTextEditing(request.id);
		editor.textEditRequest = null;
	});

	$effect(() => {
		adapter?.setReadOnly(!editor.canEdit);
	});

	$effect(() => {
		adapter?.setZoom(editor.zoom);
	});

	let previousInteractionTool = editor.activeTool;
	$effect(() => {
		const nextTool = editor.activeTool;
		if (nextTool !== previousInteractionTool) {
			previousInteractionTool = nextTool;
			if (editor.colorPreviewActive) {
				editor.commitImageAdjustmentGesture();
				editor.commitPageColorGradeGesture();
			}
			if (editor.effectPreviewActive) editor.commitLayerEffectsGesture();
		}
		adapter?.setInteractionTool(nextTool);
	});

	$effect(() => {
		adapter?.setSnapping(editor.snappingEnabled);
	});

	$effect(() => {
		adapter?.setPrecisionSnapSources(
			editor.showGuides ? editor.activePage?.guides : undefined,
			editor.snapToGrid ? editor.gridSize : 0
		);
	});

	$effect(() => {
		if (selectionOverlay) outlinePixels(selectionOverlay, magic.found ?? editor.pixelSelection);
	});

	function isDragSelectionTool(tool = editor.activeTool): tool is DragAreaSelectionTool {
		return tool === 'marquee' || tool === 'ellipse_marquee' || tool === 'lasso';
	}

	function usesCanvasSurface(): boolean {
		return (
			isPixelTool(editor.activeTool) ||
			editor.activeTool === 'eyedropper' ||
			editor.activeTool === 'zoom'
		);
	}

	function pixelContentProjections(): Array<{
		id: string;
		width: number;
		height: number;
		data: Uint8Array;
	}> {
		const selection = editor.pixelSelection;
		if (!selection || !adapter || !editor.document) return [];
		const targetIDs =
			selection.targetLayerIDs.length > 0
				? selection.targetLayerIDs
				: editor.selectedLayerIDs.slice(-1);
		return targetIDs
			.map((id) => {
				const projected = adapter?.projectPixelMaskToLayer(
					id,
					selection.data,
					selection.width,
					selection.height
				);
				return projected ? { id, ...projected } : null;
			})
			.filter(
				(
					projection
				): projection is {
					id: string;
					width: number;
					height: number;
					data: Uint8Array;
				} => Boolean(projection)
			);
	}

	function commitPixelContent(mode: 'promote' | 'cut' | 'delete'): boolean {
		const projections = pixelContentProjections();
		const changed =
			mode === 'delete'
				? editor.commitPixelSelectionContent(mode, projections)
				: editor.beginFloatingPixelSelection(mode, projections);
		if (changed) {
			canvasAnnouncement =
				mode === 'delete'
					? m.image_editor_selected_pixels_deleted()
					: m.image_editor_floating_pixels_help();
		}
		return changed;
	}

	function loadSelectedLayerAlpha(): boolean {
		const document = editor.document;
		const id = editor.selectedLayerIDs.at(-1);
		const layer = editor.activePage?.layers.find((candidate) => candidate.id === id);
		if (!document || !id || !layer || editor.isLayerLocked(id) || !adapter) return false;
		const page = editor.activePage;
		void adapter
			.readPixels((pixels) => pixels.layerAlphaMask(id))
			.then((mask) => {
				if (mask && editor.activePage === page) editor.applyPixelSelection(mask, [id], 'replace');
			});
		return true;
	}

	function commitFloatingPixels(): boolean {
		const changed = editor.commitFloatingPixelSelection();
		if (changed) canvasAnnouncement = m.image_editor_selected_pixels_applied();
		return changed;
	}

	function cancelFloatingPixels(): boolean {
		const changed = editor.cancelFloatingPixelSelection();
		if (changed) canvasAnnouncement = m.image_editor_floating_pixels_cancelled();
		return changed;
	}

	function deleteFloatingPixels(): boolean {
		const changed = editor.deleteFloatingPixelSelection();
		if (changed) canvasAnnouncement = m.image_editor_selected_pixels_deleted();
		return changed;
	}

	const pixelSelectionActions: PixelSelectionActions = {
		copy: () => editor.extractPixelSelectionLayers(pixelContentProjections()),
		begin: (mode) => commitPixelContent(mode),
		delete: () => commitPixelContent('delete'),
		loadLayerAlpha: loadSelectedLayerAlpha
	};

	$effect(() => {
		if (
			editor.activeTool !== 'polygonal_lasso' ||
			(polygonalSelection && polygonalSelection.pageID !== editor.activePageID)
		) {
			polygonalSelection = null;
		}
	});

	$effect(() => {
		registerPixelSelectionActions?.(pixelSelectionActions);
		return () => registerPixelSelectionActions?.(null);
	});

	function erasableTargetID(point: SelectionPoint): string | null {
		const selectedID = editor.selectedLayerIDs.at(-1);
		const selected = editor.activePage?.layers.find((layer) => layer.id === selectedID);
		if (
			selected &&
			['image', 'paint'].includes(selected.type) &&
			!editor.isLayerLocked(selected.id)
		)
			return selected.id;
		const hitID = adapter?.topmostLayerIDAtPoint(point);
		const hit = editor.activePage?.layers.find((layer) => layer.id === hitID);
		if (!hit || !['image', 'paint'].includes(hit.type) || editor.isLayerLocked(hit.id)) return null;
		editor.selectLayer(hit.id);
		return hit.id;
	}

	function selectionModeForEvent(
		event: PointerEvent,
		tool: ImageEditorSelectionTool
	): ImageEditorSelectionMode {
		if (event.shiftKey && event.altKey) return 'intersect';
		if (event.altKey) return 'subtract';
		if (event.shiftKey && !['marquee', 'ellipse_marquee'].includes(tool)) return 'add';
		return editor.selectionMode;
	}

	function documentPoint(
		event: Pick<PointerEvent, 'clientX' | 'clientY'>,
		outside: 'reject' | 'clamp' | 'allow' = 'reject',
		cachedBounds?: DOMRect
	): SelectionPoint | null {
		const stage = stageElement;
		const document = editor.document;
		if (!stage || !document) return null;
		const bounds = cachedBounds ?? stage.getBoundingClientRect();
		return imageEditorDocumentPoint(
			{ x: event.clientX, y: event.clientY },
			bounds,
			{ width: editor.activePageDimensions.width, height: editor.activePageDimensions.height },
			outside
		);
	}

	function pointerPressure(event: PointerEvent): number {
		if (event.pointerType === 'mouse') return 1;
		return event.pressure > 0 ? event.pressure : 0.5;
	}

	function showMagicPulse(point: SelectionPoint): void {
		magicPulse = point;
		if (magicPulseTimer) clearTimeout(magicPulseTimer);
		magicPulseTimer = setTimeout(() => {
			magicPulse = null;
			magicPulseTimer = undefined;
		}, 420);
	}

	function selectionTargetIDs(point: SelectionPoint): string[] {
		const activeID = editor.selectedLayerIDs.at(-1);
		const active = editor.activePage?.layers.find((layer) => layer.id === activeID);
		if (activeID && active && !editor.isLayerLocked(active.id)) return [activeID];
		const hitID = adapter?.topmostLayerIDAtPoint(point);
		if (!hitID) return [];
		editor.selectLayer(hitID);
		return [hitID];
	}

	function sampledLayerIDs(point: SelectionPoint): string[] {
		if (!editor.sampleAllLayers) return selectionTargetIDs(point);
		return (
			editor.activePage?.layers
				.filter((layer) => layer.visible && layer.type !== 'group')
				.map((layer) => layer.id) ?? []
		);
	}

	function layerPixelsAt(page: FullResolutionPage, layerIDs: string[], point: SelectionPoint) {
		const image = page.rasterizeLayers(layerIDs);
		return image && { image, point };
	}

	function hasLockedMagicTarget(point: SelectionPoint): boolean {
		const activeID = editor.selectedLayerIDs.at(-1);
		const active = editor.activePage?.layers.find((layer) => layer.id === activeID);
		return Boolean(
			(active && editor.isLayerLocked(active.id)) || adapter?.lockedLayerIDAtPoint(point)
		);
	}

	function magicNoTargetMessage(point: SelectionPoint, fallback: string): string {
		return hasLockedMagicTarget(point) ? m.image_editor_magic_target_locked() : fallback;
	}

	function constrainMarqueePoint(
		start: SelectionPoint,
		point: SelectionPoint,
		event: PointerEvent
	): SelectionPoint {
		if (!event.shiftKey) return point;
		const size = Math.max(Math.abs(point.x - start.x), Math.abs(point.y - start.y));
		return {
			x: start.x + Math.sign(point.x - start.x || 1) * size,
			y: start.y + Math.sign(point.y - start.y || 1) * size
		};
	}

	function constrainGradientPoint(
		start: SelectionPoint,
		point: SelectionPoint,
		event: PointerEvent
	): SelectionPoint {
		let constrained = point;
		if (event.shiftKey) {
			const distance = Math.hypot(point.x - start.x, point.y - start.y);
			const angle = Math.atan2(point.y - start.y, point.x - start.x);
			const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
			constrained = {
				x: start.x + Math.cos(snapped) * distance,
				y: start.y + Math.sin(snapped) * distance
			};
		}
		return (
			adapter?.snapDocumentPoint(constrained, {
				bypass: event.ctrlKey || event.metaKey,
				excludeLayerIDs: editor.selectedLayerIDs
			}).point ?? constrained
		);
	}

	function targetsPasteboardChrome(target: EventTarget | null): boolean {
		return (
			target instanceof Element &&
			Boolean(
				target.closest(
					'[data-testid="image-editor-selection-options"], [role="toolbar"], button, [role="button"], input, textarea, select, [role="slider"], [contenteditable="true"]'
				)
			)
		);
	}

	function startAreaSelection(event: PointerEvent): boolean {
		// Stage controls own their gesture, even when the viewport sees it during capture.
		if (targetsPasteboardChrome(event.target)) return false;
		const tool = editor.activeTool;
		if (event.pointerType === 'touch' && stylusPointerID >= 0) {
			event.preventDefault();
			return true;
		}
		if (event.pointerType === 'pen' && (tool === 'pencil' || tool === 'eraser')) {
			if (
				activeSelectionGesture &&
				(activeSelectionGesture.tool === 'pencil' || activeSelectionGesture.tool === 'eraser')
			) {
				setActiveSelectionGesture(null);
			}
			zoom.forgetTouches();
			stylusPointerID = event.pointerId;
		}
		const startsOnStage = event.target instanceof Node && stageElement?.contains(event.target);
		const startsOnPasteboard =
			event.currentTarget === viewport && !targetsPasteboardChrome(event.target);
		if (!startsOnStage && !(startsOnPasteboard && isDragSelectionTool(tool))) return false;
		if ((!isPixelTool(tool) && tool !== 'eyedropper') || !adapter || event.button !== 0)
			return false;
		const point = documentPoint(event, startsOnStage ? 'reject' : 'allow');
		if (!point) return false;
		if (tool === 'pencil') point.pressure = pointerPressure(event);
		const mode = isAreaSelectionTool(tool)
			? selectionModeForEvent(event, tool)
			: editor.selectionMode;
		if (tool === 'polygonal_lasso') {
			if (!polygonalSelection) {
				const selectedID = editor.selectedLayerIDs.at(-1);
				const selected = editor.activePage?.layers.find((layer) => layer.id === selectedID);
				polygonalSelection = {
					points: [point],
					current: point,
					mode,
					targetLayerIDs:
						selectedID && selected && !editor.isLayerLocked(selected.id) ? [selectedID] : [],
					pageID: editor.activePageID
				};
			} else if (event.detail >= 2) {
				finishPolygonalSelection();
			} else {
				polygonalSelection = {
					...polygonalSelection,
					points: [...polygonalSelection.points, point],
					current: point
				};
			}
			event.preventDefault();
			event.stopPropagation();
			return true;
		}
		if (
			tool === 'eyedropper' ||
			(event.altKey && ['pencil', 'bucket', 'gradient'].includes(tool))
		) {
			eyedropper.read(point, false);
			eyedropperPointerID = event.pointerId;
			capturePointer(event.currentTarget, event.pointerId);
			event.preventDefault();
			return true;
		}
		if (
			(tool === 'marquee' || tool === 'ellipse_marquee' || tool === 'lasso') &&
			mode === 'replace' &&
			editor.pixelSelection &&
			pixelMaskContainsPoint(
				editor.pixelSelection.data,
				editor.pixelSelection.width,
				editor.pixelSelection.height,
				point
			)
		) {
			setActiveSelectionGesture({
				tool,
				pointerID: event.pointerId,
				start: point,
				current: point,
				points: [point],
				stageBounds: stageElement?.getBoundingClientRect(),
				mode,
				originalSelection: editor.pixelSelection.data.slice(),
				originalSelectionBounds: pixelMaskBounds(
					editor.pixelSelection.data,
					editor.pixelSelection.width,
					editor.pixelSelection.height
				)
			});
			capturePointer(event.currentTarget, event.pointerId);
			event.preventDefault();
			return true;
		}
		if (tool === 'magic_eraser') {
			const targetLayerID = erasableTargetID(point);
			if (targetLayerID) {
				void magic.scan({
					tolerance: editor.magicEraserTolerance,
					contiguous: editor.magicEraserContiguous,
					read: (page) => page.rasterizeLayerAt(targetLayerID, point),
					onComplete: (mask, image) =>
						editor.addMagicErase(targetLayerID, image.width, image.height, mask),
					outline: false
				});
			} else {
				canvasAnnouncement = magicNoTargetMessage(
					point,
					m.image_editor_magic_erase_requires_target()
				);
			}
			showMagicPulse(point);
			event.preventDefault();
			return true;
		}
		if (tool === 'magic_wand') {
			const layerIDs = sampledLayerIDs(point);
			if (layerIDs.length > 0) {
				void magic.scan({
					tolerance: editor.magicSelectTolerance,
					contiguous: editor.magicSelectContiguous,
					read: (page) => layerPixelsAt(page, layerIDs, point),
					onComplete: (mask) => editor.applyPixelSelection(mask, layerIDs, mode)
				});
			} else {
				canvasAnnouncement = magicNoTargetMessage(point, m.image_editor_magic_select_no_target());
			}
			showMagicPulse(point);
			event.preventDefault();
			return true;
		}
		if (tool === 'bucket') {
			const layerIDs = sampledLayerIDs(point);
			if (layerIDs.length > 0) {
				void magic.scan({
					tolerance: editor.bucketTolerance,
					contiguous: editor.bucketContiguous,
					read: (page) => layerPixelsAt(page, layerIDs, point),
					onComplete: (found) => {
						const { pixelSelection: selection } = editor;
						editor.addPaintFill(selection ? intersectPixelMasks(found, selection.data) : found);
					}
				});
			} else if (hasLockedMagicTarget(point)) {
				canvasAnnouncement = m.image_editor_magic_target_locked();
			} else if (editor.pixelSelection) {
				editor.addPaintFill(editor.pixelSelection.data);
			} else if (editor.document) {
				const mask = new Uint8Array(
					editor.activePageDimensions.width * editor.activePageDimensions.height
				);
				mask.fill(1);
				editor.addPaintFill(mask);
			}
			showMagicPulse(point);
			event.preventDefault();
			return true;
		}
		const nextGesture: SelectionGesture = {
			tool,
			pointerID: event.pointerId,
			start: point,
			current: point,
			points: [point],
			stageBounds: stageElement?.getBoundingClientRect(),
			mode,
			targetLayerID: tool === 'eraser' ? (erasableTargetID(point) ?? undefined) : undefined
		};
		if (tool === 'eraser' && !nextGesture.targetLayerID) {
			setActiveSelectionGesture(null);
			return false;
		}
		setActiveSelectionGesture(nextGesture);
		capturePointer(event.currentTarget, event.pointerId);
		event.preventDefault();
		return true;
	}

	function startObjectSelection(event: PointerEvent): boolean {
		if (
			editor.activeTool !== 'select' ||
			spacePressed ||
			!adapter ||
			event.button !== 0 ||
			targetsPasteboardChrome(event.target)
		) {
			return false;
		}
		const point = documentPoint(event, 'allow');
		if (!point) return false;
		const mode = selectionModeForEvent(event, 'select');
		editor.canvasPointerActive = true;
		if (mode === 'replace') editor.applyLayerSelection([], 'replace');
		editor.clearPixelSelection();
		setActiveSelectionGesture({
			tool: 'select',
			pointerID: event.pointerId,
			start: point,
			current: point,
			points: [point],
			stageBounds: stageElement?.getBoundingClientRect(),
			mode
		});
		capturePointer(event.currentTarget, event.pointerId);
		event.preventDefault();
		event.stopPropagation();
		return true;
	}

	function moveAreaSelection(event: PointerEvent): boolean {
		const gesture = activeSelectionGesture;
		if (!gesture || gesture.pointerID !== event.pointerId) return false;
		const bounds = gesture.stageBounds ?? stageElement?.getBoundingClientRect();
		let point = documentPoint(
			event,
			(gesture.tool === 'select' || isDragSelectionTool(gesture.tool)) && !gesture.originalSelection
				? 'allow'
				: 'clamp',
			bounds
		);
		if (!point) return false;
		if (gesture.originalSelection) {
			point = constrainGradientPoint(gesture.start, point, event);
			if (editor.floatingPixelSelection) {
				editor.translateFloatingPixelSelection(
					point.x - gesture.current.x,
					point.y - gesture.current.y
				);
			} else {
				editor.movePixelSelection(
					gesture.originalSelection,
					point.x - gesture.start.x,
					point.y - gesture.start.y,
					gesture.originalSelectionBounds
				);
			}
		} else if (['marquee', 'ellipse_marquee'].includes(gesture.tool)) {
			point = constrainMarqueePoint(gesture.start, point, event);
		} else if (gesture.tool === 'gradient') {
			point = constrainGradientPoint(gesture.start, point, event);
		}
		const points = gesture.points;
		if (gesture.tool === 'pencil') {
			const samples = event.getCoalescedEvents?.().length ? event.getCoalescedEvents() : [event];
			const minDistance = 0.5 / Math.max(editor.zoom, 0.1);
			for (const sample of samples) {
				const samplePoint = documentPoint(sample, 'clamp', bounds);
				if (!samplePoint) continue;
				samplePoint.pressure = pointerPressure(sample);
				const previous = points.at(-1) ?? samplePoint;
				if (Math.hypot(samplePoint.x - previous.x, samplePoint.y - previous.y) >= minDistance) {
					points.push(samplePoint);
					activeStrokePointStrings.push(`${samplePoint.x},${samplePoint.y}`);
				}
			}
			point.pressure = pointerPressure(event);
		} else if (
			(gesture.tool === 'lasso' || gesture.tool === 'eraser') &&
			Math.hypot(
				point.x - (points.at(-1)?.x ?? point.x),
				point.y - (points.at(-1)?.y ?? point.y)
			) >=
				3 / Math.max(editor.zoom, 0.1)
		) {
			points.push(point);
			activeStrokePointStrings.push(`${point.x},${point.y}`);
		}
		gesture.current = point;
		pendingPointerGestureDirty = true;
		schedulePointerFrame();
		event.preventDefault();
		return true;
	}

	function finishAreaSelection(event: PointerEvent): boolean {
		const gesture = activeSelectionGesture;
		if (!gesture || gesture.pointerID !== event.pointerId) return false;
		const bounds = gesture.stageBounds ?? stageElement?.getBoundingClientRect();
		let point =
			documentPoint(
				event,
				(gesture.tool === 'select' || isDragSelectionTool(gesture.tool)) &&
					!gesture.originalSelection
					? 'allow'
					: 'clamp',
				bounds
			) ?? gesture.current;
		if (gesture.originalSelection) {
			point = constrainGradientPoint(gesture.start, point, event);
			if (editor.floatingPixelSelection) {
				editor.translateFloatingPixelSelection(
					point.x - gesture.current.x,
					point.y - gesture.current.y
				);
				editor.finishFloatingPixelSelectionMove();
			} else {
				editor.movePixelSelection(
					gesture.originalSelection,
					point.x - gesture.start.x,
					point.y - gesture.start.y,
					gesture.originalSelectionBounds
				);
			}
			setActiveSelectionGesture(null);
			if (
				event.currentTarget instanceof HTMLDivElement &&
				event.currentTarget.hasPointerCapture(event.pointerId)
			) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			event.preventDefault();
			return true;
		} else if (['marquee', 'ellipse_marquee'].includes(gesture.tool)) {
			point = constrainMarqueePoint(gesture.start, point, event);
		} else if (gesture.tool === 'gradient') {
			point = constrainGradientPoint(gesture.start, point, event);
		}
		const distance =
			gesture.tool === 'lasso'
				? Math.max(
						...gesture.points.map((sample) =>
							Math.hypot(sample.x - gesture.start.x, sample.y - gesture.start.y)
						),
						Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y)
					)
				: Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y);
		if (gesture.tool === 'select') {
			const candidates =
				distance < 5 / Math.max(editor.zoom, 0.1)
					? []
					: (adapter?.layerIDsInRectangle(normalizeSelectionBounds(gesture.start, point)) ?? []);
			editor.applyLayerSelection(candidates, gesture.mode);
			setActiveSelectionGesture(null);
			if (
				event.currentTarget instanceof HTMLDivElement &&
				event.currentTarget.hasPointerCapture(event.pointerId)
			) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			event.preventDefault();
			return true;
		}
		if (gesture.tool === 'pencil') {
			point.pressure = pointerPressure(event);
			const savedPoints = [...gesture.points, point];
			if (!editor.addPencilStroke(savedPoints) && editor.pixelSelection) {
				showToast(m.image_editor_pencil_outside_selection(), 'neutral', {
					actionLabel: m.image_editor_deselect_pixels(),
					onAction: () => editor.clearPixelSelection()
				});
			}
			setActiveSelectionGesture(null);
			if (
				event.currentTarget instanceof HTMLDivElement &&
				event.currentTarget.hasPointerCapture(event.pointerId)
			) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			event.preventDefault();
			return true;
		}
		if (gesture.tool === 'eraser' && gesture.targetLayerID) {
			const stroke = adapter?.localEraseStroke(
				gesture.targetLayerID,
				[...gesture.points, point],
				editor.eraserSize
			);
			if (stroke) {
				editor.addEraseStroke(
					gesture.targetLayerID,
					stroke.sourceWidth,
					stroke.sourceHeight,
					stroke.points,
					stroke.size
				);
			}
			setActiveSelectionGesture(null);
			if (
				event.currentTarget instanceof HTMLDivElement &&
				event.currentTarget.hasPointerCapture(event.pointerId)
			) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			event.preventDefault();
			return true;
		}
		if (gesture.tool === 'gradient') {
			const document = editor.document;
			if (document) {
				const mask =
					editor.pixelSelection?.data ??
					rectanglePixelMask(
						editor.activePageDimensions.width,
						editor.activePageDimensions.height,
						{
							x: 0,
							y: 0,
							width: editor.activePageDimensions.width,
							height: editor.activePageDimensions.height
						}
					);
				editor.addGradientFill(mask, gesture.start, point);
			}
			setActiveSelectionGesture(null);
			adapter?.clearSnappingGuides();
			if (
				event.currentTarget instanceof HTMLDivElement &&
				event.currentTarget.hasPointerCapture(event.pointerId)
			) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			event.preventDefault();
			return true;
		}
		const targetLayerIDs = editor.selectedLayerIDs.slice(-1);
		let mask: Uint8Array | null = null;
		if (distance < 5 / Math.max(editor.zoom, 0.1)) {
			if (gesture.mode === 'replace') editor.clearPixelSelection();
		} else if (gesture.tool === 'marquee') {
			mask = rectanglePixelMask(
				editor.activePageDimensions.width,
				editor.activePageDimensions.height,
				normalizeSelectionBounds(gesture.start, point)
			);
		} else if (gesture.tool === 'ellipse_marquee') {
			mask = ellipsePixelMask(
				editor.activePageDimensions.width,
				editor.activePageDimensions.height,
				normalizeSelectionBounds(gesture.start, point)
			);
		} else {
			const points = [...gesture.points, point];
			if (points.length >= 3) {
				mask = polygonPixelMask(
					editor.activePageDimensions.width,
					editor.activePageDimensions.height,
					points
				);
			}
		}
		if (mask) editor.applyPixelSelection(mask, targetLayerIDs, gesture.mode);
		setActiveSelectionGesture(null);
		if (
			event.currentTarget instanceof HTMLDivElement &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		event.preventDefault();
		return true;
	}

	function finishPolygonalSelection(): boolean {
		const selection = polygonalSelection;
		const document = editor.document;
		polygonalSelection = null;
		if (
			!selection ||
			!document ||
			selection.pageID !== editor.activePageID ||
			selection.points.length < 3
		)
			return false;
		editor.applyPixelSelection(
			polygonPixelMask(
				editor.activePageDimensions.width,
				editor.activePageDimensions.height,
				selection.points
			),
			selection.targetLayerIDs,
			selection.mode
		);
		return true;
	}

	function finishPolygonalSelectionFromDoubleClick(event: MouseEvent): void {
		if (editor.activeTool !== 'polygonal_lasso' || !polygonalSelection) return;
		finishPolygonalSelection();
		event.preventDefault();
		event.stopPropagation();
	}

	function cancelAreaSelection(event: PointerEvent): void {
		const cancelledTool = activeSelectionGesture?.tool;
		if (activeSelectionGesture?.pointerID === event.pointerId) {
			if (activeSelectionGesture.originalSelection && editor.floatingPixelSelection) {
				editor.translateFloatingPixelSelection(
					activeSelectionGesture.start.x - activeSelectionGesture.current.x,
					activeSelectionGesture.start.y - activeSelectionGesture.current.y
				);
			}
			setActiveSelectionGesture(null);
		}
		if (cancelledTool === 'gradient') adapter?.clearSnappingGuides();
		if (
			event.currentTarget instanceof HTMLDivElement &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	}

	function zoomAtPointer(event: PointerEvent): void {
		if (
			editor.activeTool !== 'zoom' ||
			spacePressed ||
			event.button !== 0 ||
			targetsPasteboardChrome(event.target)
		)
			return;
		zoom.step(event);
	}

	function startPan(event: PointerEvent): void {
		if (zoom.touchStart(event)) {
			zoomGesture = null;
			setActiveSelectionGesture(null);
			panning = true;
			event.preventDefault();
			return;
		}
		if (spacePressed || editor.activeTool === 'hand' || event.button === 1) {
			panning = true;
			panStart = {
				x: event.clientX,
				y: event.clientY,
				panX: editor.panX,
				panY: editor.panY
			};
			capturePointer(event.currentTarget, event.pointerId);
			event.preventDefault();
			return;
		}
		if (editor.activeTool === 'zoom' && event.button === 0) {
			zoomGesture = { pointerID: event.pointerId, x: event.clientX, y: event.clientY };
			capturePointer(event.currentTarget, event.pointerId);
			event.preventDefault();
			return;
		}
		if (startAreaSelection(event)) return;
	}

	/**
	 * A click on the canvas takes focus back from header and panel buttons, so Space pans
	 * and shortcuts apply to the canvas instead of re-activating the last button or menu.
	 */
	function releaseChromeFocus(): void {
		const active = document.activeElement;
		if (
			active instanceof HTMLElement &&
			!viewport?.contains(active) &&
			(active instanceof HTMLButtonElement ||
				active.getAttribute('role') === 'menuitem' ||
				active.getAttribute('role') === 'tab')
		)
			active.blur();
	}

	/**
	 * Text tool: a click on a text layer edits it at the caret; a click anywhere else on the
	 * page places a new text box there and starts typing over its placeholder. The tool
	 * returns to Select so the next click moves things again, as in Figma.
	 */
	function placeTextAtPointer(event: PointerEvent): boolean {
		if (
			editor.activeTool !== 'text' ||
			event.button !== 0 ||
			!event.isPrimary ||
			spacePressed ||
			!editor.canEdit ||
			!adapter
		)
			return false;
		const point = documentPoint(event);
		if (!point) return false;
		event.preventDefault();
		event.stopPropagation();
		editor.activeTool = 'select';
		if (adapter.editTextAtPointer(event)) return true;
		editor.addText(undefined, { at: point, color: contrastingTextColor(point), edit: true });
		return true;
	}

	/** White on dark pixels, near-black on light ones, judged from the pixels under the click. */
	function contrastingTextColor(point: SelectionPoint): string | undefined {
		const grid = adapter?.sampleView(point, 6);
		if (!grid) return undefined;
		let luminance = 0;
		let samples = 0;
		for (let index = 0; index + 3 < grid.data.length; index += 4) {
			const alpha = grid.data[index + 3] / 255;
			if (alpha === 0) continue;
			luminance +=
				(0.2126 * grid.data[index] +
					0.7152 * grid.data[index + 1] +
					0.0722 * grid.data[index + 2]) /
				255;
			samples++;
		}
		if (samples === 0) return undefined;
		return luminance / samples < 0.55 ? '#ffffff' : undefined;
	}

	let contextStackIDs = $state.raw<string[]>([]);
	let contextLockedLayerID = $state('');
	const contextMenuAvailable = $derived(editor.canEdit && editor.activeTool === 'select');

	/**
	 * Right-click selects what is under the pointer first (unless it is already selected),
	 * then the shared layer menu acts on that selection.
	 */
	function prepareContextMenu(event: MouseEvent): void {
		if (!contextMenuAvailable) {
			event.preventDefault();
			return;
		}
		const point = documentPoint(event, 'reject');
		const ids = point ? (adapter?.layerIDsAtPoint(point) ?? []) : [];
		contextStackIDs = ids;
		contextLockedLayerID = '';
		if (ids.length === 0 && point && editor.activePage) {
			const lockedHitID = adapter?.lockedLeafLayerIDAtPoint(point);
			const lockedHit = editor.activePage.layers.find((layer) => layer.id === lockedHitID);
			// An inherited lock is released on the locked ancestor, not on the hit layer.
			let lockOwner = lockedHit;
			while (lockOwner && !lockOwner.locked && lockOwner.parent_id) {
				const parentID = lockOwner.parent_id;
				lockOwner = editor.activePage.layers.find((layer) => layer.id === parentID);
			}
			if (lockOwner?.locked) contextLockedLayerID = lockOwner.id;
		}
		if (ids.length === 0) editor.selectLayer('');
		else if (!ids.some((id) => editor.selectedLayerIDs.includes(id))) editor.selectLayer(ids[0]);
	}

	/**
	 * A picture under a dropped one gives up its place. One that covers the page is a background,
	 * and what lands on it is something new.
	 */
	function pictureToSwap(point: SelectionPoint): string | undefined {
		const [id] = adapter?.layerIDsAtPoint(point) ?? [];
		const layer = editor.activePage?.layers.find((candidate) => candidate.id === id);
		if (!layer?.image || editor.isLayerLocked(layer.id)) return undefined;
		const page = editor.activePageDimensions;
		const covers = layer.transform.width * layer.transform.height >= page.width * page.height * 0.9;
		return covers ? undefined : layer.id;
	}

	function replacePictureAtPointer(event: MouseEvent): void {
		if (!editor.canEdit || editor.activeTool !== 'select') return;
		const point = documentPoint(event, 'reject');
		const [id] = point ? (adapter?.layerIDsAtPoint(point) ?? []) : [];
		if (id !== editor.selectedLayers[0]?.id || !editor.selectedLayers[0]?.image) return;
		commands?.execute('replace_image');
	}

	function targetsToolSurface(event: PointerEvent): boolean {
		return (
			event.target instanceof Element &&
			Boolean(event.target.closest('[data-testid="image-editor-selection-surface"]'))
		);
	}

	function startPasteboardPointer(event: PointerEvent): void {
		if (targetsToolSurface(event) || targetsPasteboardChrome(event.target)) return;
		releaseChromeFocus();
		if (placeTextAtPointer(event)) return;
		// Route viewport touches before object hit-testing so a second contact can start a pinch.
		if (event.pointerType === 'touch') {
			startPan(event);
			return;
		}
		if (
			event.button === 0 &&
			editor.activeTool === 'select' &&
			!spacePressed &&
			!adapter?.hasInteractiveTarget(event)
		) {
			if (startObjectSelection(event)) return;
		}
		startPan(event);
	}

	function movePasteboardPointer(event: PointerEvent): void {
		if (event.buttons && !targetsPasteboardChrome(event.target)) dragging = true;
		if (!targetsToolSurface(event)) movePan(event);
	}

	function stopPasteboardPointer(event: PointerEvent): void {
		if (!targetsToolSurface(event)) stopPan(event);
	}

	function cancelPasteboardPointer(event: PointerEvent): void {
		if (!targetsToolSurface(event)) cancelPointer(event);
	}

	function movePan(event: PointerEvent): void {
		const activeBounds =
			activeSelectionGesture?.stageBounds ?? stageElement?.getBoundingClientRect();
		const point = documentPoint(event, 'reject', activeBounds);
		lastCursorPoint = point;
		if (activeSelectionGesture || polygonalSelection || guiding || transformingPixels) {
			pendingCursorPointDirty = true;
			schedulePointerFrame();
		}
		if (polygonalSelection && editor.activeTool === 'polygonal_lasso') {
			const clamped = documentPoint(event, 'clamp', activeBounds);
			if (clamped) polygonalSelection = { ...polygonalSelection, current: clamped };
		}
		if (editor.activeTool === 'pencil' || editor.activeTool === 'eraser') {
			pendingBrushPreview = point;
			pendingBrushPreviewDirty = true;
			schedulePointerFrame();
		}
		if (
			(editor.activeTool === 'eyedropper' || eyedropperPointerID === event.pointerId) &&
			!panning
		) {
			if (point) eyedropper.follow(point);
		}
		if (zoom.touchMove(event)) {
			event.preventDefault();
			return;
		}
		if (moveAreaSelection(event)) return;
		if (!panning) return;
		pendingPanPosition = {
			panX: panStart.panX + event.clientX - panStart.x,
			panY: panStart.panY + event.clientY - panStart.y
		};
		schedulePointerFrame();
	}

	function stopPan(event: PointerEvent): void {
		if (zoomGesture?.pointerID === event.pointerId) {
			const gesture = zoomGesture;
			zoomGesture = null;
			if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) <= 4) {
				zoomAtPointer(event);
			}
			if (
				event.currentTarget instanceof Element &&
				event.currentTarget.hasPointerCapture(event.pointerId)
			) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
		}
		zoom.touchEnd(event);
		if (eyedropperPointerID === event.pointerId) {
			const point = documentPoint(event, 'clamp');
			if (point) eyedropper.read(point, true);
			eyedropperPointerID = -1;
			if (
				event.currentTarget instanceof Element &&
				event.currentTarget.hasPointerCapture(event.pointerId)
			) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			return;
		}
		if (finishAreaSelection(event)) {
			if (stylusPointerID === event.pointerId) stylusPointerID = -1;
			return;
		}
		if (stylusPointerID === event.pointerId) stylusPointerID = -1;
		if (!panning) return;
		if (pendingPanPosition) {
			editor.panX = pendingPanPosition.panX;
			editor.panY = pendingPanPosition.panY;
			pendingPanPosition = null;
		}
		panning = false;
		if (
			event.currentTarget instanceof HTMLDivElement &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	}

	function cancelPointer(event: PointerEvent): void {
		if (zoomGesture?.pointerID === event.pointerId) zoomGesture = null;
		zoom.touchEnd(event);
		if (eyedropperPointerID === event.pointerId) eyedropperPointerID = -1;
		if (stylusPointerID === event.pointerId) stylusPointerID = -1;
		cancelAreaSelection(event);
		panning = false;
	}

	function editableTarget(target: EventTarget | null): boolean {
		return (
			target instanceof HTMLInputElement ||
			target instanceof HTMLTextAreaElement ||
			target instanceof HTMLSelectElement ||
			(target instanceof HTMLElement && target.isContentEditable)
		);
	}

	function handleCanvasKeydown(event: KeyboardEvent): void {
		if ((event.key === 'Enter' || event.code === 'Space') && targetsPasteboardChrome(event.target))
			return;
		if (event.key === 'Escape' && (layerPickerRef?.dismiss() ?? false)) {
			event.preventDefault();
			return;
		}
		if (polygonalSelection && !editableTarget(event.target)) {
			if (event.key === 'Enter') {
				finishPolygonalSelection();
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
			if (event.key === 'Escape') {
				polygonalSelection = null;
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
			if (event.key === 'Backspace') {
				polygonalSelection =
					polygonalSelection.points.length > 1
						? {
								...polygonalSelection,
								points: polygonalSelection.points.slice(0, -1)
							}
						: null;
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
		}
		const insideEyedropperOptions =
			event.target instanceof Element &&
			Boolean(event.target.closest('[data-testid="image-editor-eyedropper-options"]'));
		if (
			editor.activeTool === 'eyedropper' &&
			!editableTarget(event.target) &&
			!insideEyedropperOptions
		) {
			if (eyedropper.move(event, lastCursorPoint ?? cursorPoint)) {
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
			if (event.key === 'Enter') {
				if (editor.document) eyedropper.pick();
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
			if (event.key === 'Escape') {
				eyedropper.reset();
				editor.activeTool = 'select';
				canvasAnnouncement = m.image_editor_eyedropper_cancelled();
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
		}
		if (editor.floatingPixelSelection && !editableTarget(event.target)) {
			if (event.key === 'Enter') {
				event.preventDefault();
				event.stopImmediatePropagation();
				commitFloatingPixels();
				return;
			}
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopImmediatePropagation();
				cancelFloatingPixels();
				return;
			}
			if (event.key === 'Delete' || event.key === 'Backspace') {
				event.preventDefault();
				event.stopImmediatePropagation();
				deleteFloatingPixels();
				return;
			}
		}
		if (
			editor.pixelSelection &&
			!editableTarget(event.target) &&
			(event.key === 'Delete' || event.key === 'Backspace')
		) {
			event.preventDefault();
			event.stopImmediatePropagation();
			commitPixelContent('delete');
			return;
		}
		if (
			event.key === 'Escape' &&
			!event.defaultPrevented &&
			editor.pixelSelection &&
			!selectionGesture &&
			editor.activeTool !== 'crop' &&
			!editableTarget(event.target)
		) {
			event.preventDefault();
			editor.clearPixelSelection();
			return;
		}
		if (editor.activeTool === 'crop' && !editableTarget(event.target)) {
			if (event.key === 'Escape') {
				event.preventDefault();
				crop.cancel();
				return;
			}
			if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
				event.preventDefault();
				crop.apply();
				return;
			}
		}
		if (event.code !== 'Space' || editableTarget(event.target)) return;
		event.preventDefault();
		spacePressed = true;
	}

	function handleCanvasKeyup(event: KeyboardEvent): void {
		if (event.code === 'Space') spacePressed = false;
	}

	function marqueeBounds(gesture: SelectionGesture): SelectionBounds {
		return normalizeSelectionBounds(gesture.start, gesture.current);
	}

	function lassoPoints(gesture: SelectionGesture): string {
		if (gesture.pointsString !== undefined) return gesture.pointsString;
		return gesture.points.map((point) => `${point.x},${point.y}`).join(' ');
	}
</script>

<svelte:window
	onkeydown={handleCanvasKeydown}
	onkeyup={handleCanvasKeyup}
	onpointerup={() => {
		dragging = false;
		if (editor.canvasPointerActive) editor.canvasPointerActive = false;
	}}
	onpointercancel={() => {
		dragging = false;
		if (editor.canvasPointerActive) editor.canvasPointerActive = false;
	}}
	onblur={() => {
		spacePressed = false;
		dragging = false;
		if (editor.canvasPointerActive) editor.canvasPointerActive = false;
	}}
/>

<!-- Canvas coordinates, rulers and handles stay left-to-right in every locale. -->
<div
	{@attach attachViewport}
	bind:clientWidth={viewportWidth}
	bind:clientHeight={viewportHeight}
	dir="ltr"
	class="editor-protected-surface image-editor-pasteboard relative size-full min-h-0 touch-none overflow-hidden bg-[var(--canvas-pasteboard)] dark:bg-[color-mix(in_oklch,var(--canvas-pasteboard),var(--editor-control)_70%)]"
	data-editor-protected="canvas"
	class:cursor-grab={(editor.activeTool === 'hand' || spacePressed) && !panning}
	class:cursor-grabbing={panning}
	class:cursor-move={Boolean(editor.floatingPixelSelection) && !panning}
	class:cursor-zoom-in={editor.activeTool === 'zoom' && !panning}
	class:cursor-text={editor.activeTool === 'text' && !panning && !spacePressed}
	class:cursor-crosshair={((usesCanvasSurface() && editor.activeTool !== 'zoom') ||
		selectionGesture?.tool === 'select') &&
		!editor.floatingPixelSelection &&
		!panning}
	onwheel={zoom.wheel}
	onpointerdowncapture={startPasteboardPointer}
	onpointermovecapture={movePasteboardPointer}
	onpointerupcapture={stopPasteboardPointer}
	onpointercancelcapture={cancelPasteboardPointer}
	ondragenter={drop.enter}
	ondragover={drop.over}
	ondragleave={drop.leave}
	ondrop={drop.drop}
	role="application"
	aria-label={m.image_editor_design_canvas()}
>
	<div class="sr-only" aria-live="polite">{canvasAnnouncement}</div>
	{#if drop.active}
		<div
			class="pointer-events-none absolute inset-0 z-40 grid place-items-center bg-[color-mix(in_oklch,var(--editor-focus)_12%,transparent)] ring-4 ring-[var(--editor-focus)] ring-inset"
			data-testid="image-editor-media-drop-target"
		>
			<span
				class="max-w-[calc(100%-2rem)] rounded-full border border-[var(--editor-border)] bg-[color-mix(in_oklch,var(--editor-canvas)_90%,transparent)] px-3 py-1 text-center text-xs font-semibold text-[var(--editor-text)] shadow-xl backdrop-blur"
			>
				{drop.replacing ? m.image_editor_drop_to_replace() : m.image_editor_drop_to_place()}
			</span>
		</div>
	{/if}
	{#if editor.document}
		{#if editor.activeTool === 'eyedropper'}<EyedropperOptions {eyedropper} />{/if}
		{#if magic.busy || magic.error}
			<div
				class="absolute top-3 left-1/2 z-50 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-lg border bg-background/95 px-2 py-1 text-xs shadow-lg sm:top-auto sm:bottom-3"
				role="status"
			>
				<span>
					{magic.error ||
						m.image_editor_magic_scanning({
							value: Math.round(magic.progress * 100)
						})}
				</span>
				{#if magic.busy}
					<Button variant="ghost" size="xs" onclick={() => magic.cancel()}>
						{m.common_cancel()}
					</Button>
				{/if}
			</div>
		{/if}
		{#if editor.activeTool === 'crop' && crop.layer}
			<div
				class="absolute bottom-3 left-1/2 z-30 flex max-h-[calc(100%-1.5rem)] w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-wrap items-center justify-between gap-0.5 overflow-y-auto rounded-lg border border-[var(--editor-border)] bg-[color-mix(in_oklch,var(--editor-canvas)_88%,transparent)] p-1 text-[var(--editor-text)] shadow-lg backdrop-blur sm:top-3 sm:bottom-auto [&>*]:shrink-0"
				data-testid="image-editor-crop-options"
			>
				<span class="hidden px-1 text-xs font-medium sm:inline">{m.image_editor_crop()}</span>
				<AppSelect
					value={crop.aspect}
					ariaLabel={m.image_editor_crop_aspect()}
					onValueChange={(value) => crop.setAspect(value)}
					options={[
						{ value: 'free', label: m.image_editor_crop_free() },
						{ value: 'original', label: m.image_editor_crop_original() },
						{ value: '1', label: m.common_square_1_1() },
						{ value: '0.8', label: m.common_portrait_4_5() },
						{ value: String(1.91), label: m.image_editor_crop_landscape() },
						{ value: String(9 / 16), label: m.image_editor_crop_story() },
						{ value: String(16 / 9), label: m.image_editor_crop_thumbnail() }
					]}
					class="h-7 w-32 border-[var(--editor-border)] bg-[var(--editor-control)] text-[var(--editor-text)] sm:w-36"
				/>
				<Button
					variant="ghost"
					size="sm"
					class="h-7 shrink-0 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)] [@media(pointer:coarse)]:h-11"
					onclick={() => crop.cancel()}
				>
					{m.common_cancel()}
				</Button>
				<Button
					size="sm"
					class="h-7 shrink-0 px-1.5 text-xs [@media(pointer:coarse)]:h-11"
					onclick={() => crop.apply()}
				>
					{m.image_editor_apply_crop()}
				</Button>
				<div
					class="segments flex items-center gap-1 [--thumb-fill:var(--secondary)] [--thumb-shadow:none]"
					{@attach segments}
					role="group"
					aria-label={m.image_editor_crop_interaction_mode()}
				>
					<Button
						variant="ghost"
						size="sm"
						class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)] [@media(pointer:coarse)]:h-11"
						aria-pressed={crop.mode === 'frame'}
						onclick={() => crop.setMode('frame')}
					>
						{m.image_editor_crop_frame_mode()}
					</Button>
					<Button
						variant="ghost"
						size="sm"
						class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)] [@media(pointer:coarse)]:h-11"
						aria-pressed={crop.mode === 'content'}
						onclick={() => crop.setMode('content')}
					>
						{m.common_image()}
					</Button>
				</div>
				<div
					class="flex items-center gap-0.5"
					role="group"
					aria-label={m.image_editor_crop_orientation()}
				>
					{#each crop.orientationControls as control (control.label)}
						<IconTooltip label={control.label}>
							{#snippet trigger(props)}
								<Button
									{...props}
									variant="ghost"
									size="icon"
									class="size-8 text-[var(--editor-text)] hover:text-[var(--editor-text)] [@media(pointer:coarse)]:size-11"
									aria-label={control.label}
									onclick={control.action}
								>
									<ProtectedIcon icon={control.icon} />
								</Button>
							{/snippet}
						</IconTooltip>
					{/each}
				</div>
				<Button
					variant="ghost"
					size="sm"
					class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)] [@media(pointer:coarse)]:h-11"
					onclick={() => crop.reset()}
				>
					{m.common_reset()}
				</Button>
			</div>
		{/if}
		{#if editor.activeTool === 'text' && !editor.textEditing}
			<p
				class="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-lg border border-[var(--editor-border)] bg-[color-mix(in_oklch,var(--editor-canvas)_88%,transparent)] px-2.5 py-1.5 text-xs text-[var(--editor-text)] shadow-lg"
				role="status"
			>
				{m.image_editor_text_hint()}
			</p>
		{/if}
		{#if isPixelTool(editor.activeTool)}
			<div
				class="absolute bottom-3 left-1/2 z-30 flex max-h-[calc(100%-1.5rem)] w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-wrap items-center justify-start gap-0.5 overflow-y-auto rounded-lg border border-[var(--editor-border)] bg-[color-mix(in_oklch,var(--editor-canvas)_88%,transparent)] p-1 text-[var(--editor-text)] shadow-lg backdrop-blur sm:top-3 sm:bottom-auto [&>*]:max-w-full [&>*]:shrink-0 [@media(pointer:coarse)]:[&_button]:min-h-11 [@media(pointer:coarse)]:[&_button]:min-w-11"
				data-testid="image-editor-selection-options"
			>
				{#if editor.activeTool === 'polygonal_lasso' && polygonalSelection}
					<Button
						size="sm"
						class="h-7 px-1.5 text-xs [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
						disabled={polygonalSelection.points.length < 3}
						onclick={finishPolygonalSelection}
					>
						{m.common_done()}
					</Button>
					<Button
						variant="ghost"
						size="sm"
						class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
						onclick={() => (polygonalSelection = null)}
					>
						{m.common_cancel()}
					</Button>
				{/if}
				<span class="hidden px-1 text-xs font-medium sm:inline">
					{editor.activeTool === 'marquee'
						? m.image_editor_rectangle_select()
						: editor.activeTool === 'ellipse_marquee'
							? m.image_editor_ellipse_select()
							: editor.activeTool === 'lasso'
								? m.image_editor_lasso_select()
								: editor.activeTool === 'polygonal_lasso'
									? m.image_editor_polygonal_lasso_select()
									: editor.activeTool === 'magic_wand'
										? m.image_editor_magic_select()
										: editor.activeTool === 'pencil'
											? m.image_editor_pencil()
											: editor.activeTool === 'eraser'
												? m.image_editor_erase()
												: editor.activeTool === 'magic_eraser'
													? m.image_editor_magic_erase()
													: editor.activeTool === 'gradient'
														? m.common_gradient()
														: m.image_editor_paint_bucket()}
				</span>
				{#if editor.activeTool === 'polygonal_lasso'}
					<span class="sr-only">
						{m.image_editor_polygonal_lasso_help()}
					</span>
				{/if}
				{#if isAreaSelectionTool(editor.activeTool)}
					<div
						class="segments flex flex-wrap items-center gap-0.5 [--thumb-fill:var(--secondary)] [--thumb-shadow:none]"
						{@attach segments}
						role="group"
						aria-label={m.image_editor_selection_mode()}
					>
						{#each [{ value: 'replace', label: m.image_editor_selection_replace() }, { value: 'add', label: m.common_add() }, { value: 'subtract', label: m.image_editor_selection_subtract() }, { value: 'intersect', label: m.image_editor_selection_intersect() }] as mode (mode.value)}
							<Button
								variant="ghost"
								size="sm"
								class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
								aria-pressed={editor.selectionMode === mode.value}
								onclick={() => (editor.selectionMode = mode.value as ImageEditorSelectionMode)}
							>
								{mode.label}
							</Button>
						{/each}
					</div>
					{#if editor.pixelSelection && !editor.floatingPixelSelection}
						<DropdownMenu.Root>
							<DropdownMenu.Trigger>
								{#snippet child({ props })}
									<Button
										{...props}
										variant="ghost"
										size="sm"
										class="h-7 border-s border-[var(--editor-border)] px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)] [@media(pointer:coarse)]:h-11"
									>
										{m.image_editor_selection_refine()}
									</Button>
								{/snippet}
							</DropdownMenu.Trigger>
							<DropdownMenu.Content align="center" class="min-w-44">
								<DropdownMenu.Item onclick={() => editor.refinePixelSelection('expand')}>
									{m.image_editor_selection_expand()}
								</DropdownMenu.Item>
								<DropdownMenu.Item onclick={() => editor.refinePixelSelection('contract')}>
									{m.image_editor_selection_contract()}
								</DropdownMenu.Item>
								<DropdownMenu.Item onclick={() => editor.refinePixelSelection('invert')}>
									{m.image_editor_selection_invert()}
								</DropdownMenu.Item>
							</DropdownMenu.Content>
						</DropdownMenu.Root>
					{/if}
				{/if}
				{#if editor.activeTool === 'magic_wand' || editor.activeTool === 'magic_eraser' || editor.activeTool === 'bucket'}
					<label class="flex min-w-32 items-center gap-2 px-1 text-xs">
						<span class="whitespace-nowrap">
							{m.image_editor_magic_tolerance({
								value:
									editor.activeTool === 'bucket'
										? editor.bucketTolerance
										: editor.activeTool === 'magic_eraser'
											? editor.magicEraserTolerance
											: editor.magicSelectTolerance
							})}
						</span>
						<Slider
							value={editor.activeTool === 'bucket'
								? editor.bucketTolerance
								: editor.activeTool === 'magic_eraser'
									? editor.magicEraserTolerance
									: editor.magicSelectTolerance}
							min={0}
							max={255}
							step={1}
							class="w-24"
							ariaLabel={m.image_editor_magic_tolerance({
								value:
									editor.activeTool === 'bucket'
										? editor.bucketTolerance
										: editor.activeTool === 'magic_eraser'
											? editor.magicEraserTolerance
											: editor.magicSelectTolerance
							})}
							onValueChange={(value) => {
								if (editor.activeTool === 'bucket') editor.bucketTolerance = value;
								else if (editor.activeTool === 'magic_eraser') editor.magicEraserTolerance = value;
								else editor.magicSelectTolerance = value;
							}}
						/>
					</label>
					<Button
						variant="ghost"
						size="sm"
						class="h-7 border px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)] {(
							editor.activeTool === 'bucket'
								? editor.bucketContiguous
								: editor.activeTool === 'magic_eraser'
									? editor.magicEraserContiguous
									: editor.magicSelectContiguous
						)
							? 'border-primary/40 bg-primary/15 font-medium'
							: 'border-transparent'}"
						aria-pressed={editor.activeTool === 'bucket'
							? editor.bucketContiguous
							: editor.activeTool === 'magic_eraser'
								? editor.magicEraserContiguous
								: editor.magicSelectContiguous}
						onclick={() => {
							if (editor.activeTool === 'bucket') {
								editor.bucketContiguous = !editor.bucketContiguous;
							} else if (editor.activeTool === 'magic_eraser') {
								editor.magicEraserContiguous = !editor.magicEraserContiguous;
							} else {
								editor.magicSelectContiguous = !editor.magicSelectContiguous;
							}
						}}
					>
						{m.image_editor_contiguous()}
					</Button>
					{#if editor.activeTool !== 'magic_eraser'}
						<Button
							variant="ghost"
							size="sm"
							class="h-7 border px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)] {editor.sampleAllLayers
								? 'border-primary/40 bg-primary/15 font-medium'
								: 'border-transparent'}"
							aria-pressed={editor.sampleAllLayers}
							onclick={() => (editor.sampleAllLayers = !editor.sampleAllLayers)}
						>
							{m.image_editor_sample_all_layers()}
						</Button>
					{/if}
				{/if}
				{#if ['pencil', 'bucket', 'gradient'].includes(editor.activeTool)}
					<PaintColorControls
						primary={editor.paintColor}
						secondary={editor.gradientEndColor}
						gradient={editor.activeTool === 'gradient'}
						brandColors={editor.brandKit?.colors ?? []}
						recentColors={editor.recentColors}
						onPrimaryChange={(value) => (editor.paintColor = value)}
						onSecondaryChange={(value) => (editor.gradientEndColor = value)}
						onCommit={(value) => editor.rememberColor(value)}
					/>
				{/if}
				{#if editor.activeTool === 'gradient'}
					<label class="grid gap-0.5 text-xs">
						<span class="sr-only">{m.image_editor_gradient_style()}</span>
						<AppSelect
							value={editor.gradientType}
							ariaLabel={m.image_editor_gradient_style()}
							onValueChange={(value) => (editor.gradientType = value as ImageEditorGradientType)}
							options={[
								{ value: 'linear', label: m.image_editor_gradient_linear() },
								{ value: 'radial', label: m.common_radial() },
								{ value: 'angle', label: m.image_editor_gradient_angle() },
								{
									value: 'reflected',
									label: m.image_editor_gradient_reflected()
								},
								{ value: 'diamond', label: m.common_diamond() }
							]}
							class="h-7 w-36 border-[var(--editor-border)] bg-[var(--editor-control)] text-[var(--editor-text)]"
						/>
					</label>
					<Button
						variant={editor.gradientReverse ? 'secondary' : 'ghost'}
						size="sm"
						class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
						aria-pressed={editor.gradientReverse}
						onclick={() => (editor.gradientReverse = !editor.gradientReverse)}
					>
						{m.image_editor_gradient_reverse()}
					</Button>
				{/if}
				{#if editor.activeTool === 'pencil' || editor.activeTool === 'eraser'}
					<label class="flex min-w-28 items-center gap-2 px-1 text-xs">
						<span class="whitespace-nowrap">
							{m.image_editor_brush_size({
								value: editor.activeTool === 'eraser' ? editor.eraserSize : editor.pencilSize
							})}
						</span>
						<Slider
							value={editor.activeTool === 'eraser' ? editor.eraserSize : editor.pencilSize}
							min={1}
							max={256}
							step={1}
							class="w-20"
							ariaLabel={m.image_editor_brush_size({
								value: editor.activeTool === 'eraser' ? editor.eraserSize : editor.pencilSize
							})}
							onValueChange={(value) => {
								if (editor.activeTool === 'eraser') editor.eraserSize = value;
								else editor.pencilSize = value;
							}}
						/>
					</label>
				{/if}
				{#if editor.activeTool === 'pencil'}
					<label class="flex min-w-32 items-center gap-2 px-1 text-xs">
						<span class="whitespace-nowrap">
							{m.image_editor_pencil_roughness({
								value: Math.round(editor.pencilRoughness * 100)
							})}
						</span>
						<Slider
							value={Math.round(editor.pencilRoughness * 100)}
							min={0}
							max={100}
							step={1}
							class="w-20"
							ariaLabel={m.image_editor_pencil_roughness({
								value: Math.round(editor.pencilRoughness * 100)
							})}
							onValueChange={(value) => (editor.pencilRoughness = value / 100)}
						/>
					</label>
					<label class="flex min-w-32 items-center gap-2 px-1 text-xs">
						<span class="whitespace-nowrap">
							{m.image_editor_smoothing({
								value: Math.round(editor.pencilSmoothing * 100)
							})}
						</span>
						<Slider
							value={Math.round(editor.pencilSmoothing * 100)}
							min={0}
							max={95}
							step={1}
							class="w-20"
							ariaLabel={m.image_editor_smoothing({
								value: Math.round(editor.pencilSmoothing * 100)
							})}
							onValueChange={(value) => (editor.pencilSmoothing = value / 100)}
						/>
					</label>
					<Button
						variant={editor.pencilPressure ? 'secondary' : 'ghost'}
						size="sm"
						class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
						aria-pressed={editor.pencilPressure}
						onclick={() => (editor.pencilPressure = !editor.pencilPressure)}
					>
						{m.image_editor_pen_pressure()}
					</Button>
				{/if}
				{#if ['pencil', 'bucket', 'gradient'].includes(editor.activeTool)}
					<label class="flex min-w-28 items-center gap-2 px-1 text-xs">
						<span
							class="whitespace-nowrap"
							class:text-warning-foreground={editor.paintOpacity < 0.25}
						>
							{m.image_editor_opacity({
								value: Math.round(editor.paintOpacity * 100)
							})}
						</span>
						<Slider
							value={Math.round(editor.paintOpacity * 100)}
							min={1}
							max={100}
							step={1}
							class="w-18"
							ariaLabel={m.image_editor_opacity({
								value: Math.round(editor.paintOpacity * 100)
							})}
							onValueChange={(value) => (editor.paintOpacity = value / 100)}
						/>
					</label>
					{#if editor.paintOpacity !== 1}
						<Button
							variant="ghost"
							size="sm"
							class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
							onclick={() => (editor.paintOpacity = 1)}
						>
							{m.common_reset()}
						</Button>
					{/if}
				{/if}
				{#if editor.pixelSelection}
					{#if editor.floatingPixelSelection}
						<Button size="sm" class="h-7 px-1.5 text-xs" onclick={commitFloatingPixels}>
							{m.common_done()}
						</Button>
						<Button
							variant="outline"
							size="sm"
							class="h-7 px-1.5 text-xs"
							onclick={() => editor.duplicateFloatingPixelSelection()}
						>
							{m.common_duplicate()}
						</Button>
						<Button
							variant="ghost"
							size="sm"
							class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
							onclick={cancelFloatingPixels}
						>
							{m.common_cancel()}
						</Button>
					{:else}
						<Button
							variant="ghost"
							size="sm"
							class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
							onclick={() => commitPixelContent('promote')}
						>
							{m.image_editor_promote_pixels()}
						</Button>
						<Button
							variant="outline"
							size="sm"
							class="h-7 px-1.5 text-xs"
							onclick={() => commitPixelContent('cut')}
						>
							{m.image_editor_cut_pixels()}
						</Button>
						<Button
							variant="destructive"
							size="sm"
							class="h-7 px-1.5 text-xs"
							onclick={() => commitPixelContent('delete')}
						>
							{m.image_editor_delete_pixels()}
						</Button>
						<Button
							variant="ghost"
							size="sm"
							class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
							onclick={() => editor.clearPixelSelection()}
						>
							{m.image_editor_deselect_pixels()}
						</Button>
					{/if}
				{/if}
			</div>
		{/if}
		<div
			class="absolute top-1/2 left-1/2"
			style:transform={`translate(calc(-50% + ${editor.panX}px), calc(-50% + ${editor.panY}px))`}
		>
			<ContextMenu.Root>
				<ContextMenu.Trigger class="contents" disabled={!contextMenuAvailable}>
					<div
						{@attach attachStage}
						class="fabric-stage pasteboard-checker relative shadow-2xl ring-1 ring-black/30"
						role="region"
						aria-label={m.image_editor_design_canvas()}
						data-testid="image-editor-stage"
						style:width={`${editor.activePageDimensions.width * editor.zoom}px`}
						style:height={`${editor.activePageDimensions.height * editor.zoom}px`}
						style:--image-editor-zoom={editor.zoom}
						style:--image-editor-pencil-color={editor.paintColor}
						onpointerdown={(event) => layerPickerRef?.cycleStart(event)}
						onpointerup={(event) => layerPickerRef?.cycleFinish(event)}
						onpointercancel={() => layerPickerRef?.cycleCancel()}
						oncontextmenu={prepareContextMenu}
						ondblclick={replacePictureAtPointer}
					>
						{#key canvasAttempt}
							<canvas {@attach attachCanvas} aria-hidden="true"></canvas>
						{/key}
						{#if standIn}<PageStandIn preview={standIn} />{/if}
						{#if editor.showGrid}
							<div
								class="pointer-events-none absolute inset-0 z-9"
								style:background-image={GRID_BACKGROUND_IMAGE}
								style:background-size={`${editor.gridSize * editor.zoom}px ${editor.gridSize * editor.zoom}px`}
								aria-hidden="true"
							></div>
						{/if}
						<CanvasGuides
							adapter={() => adapter}
							{documentPoint}
							{capturePointer}
							bind:active={guiding}
						/>
						{#if usesCanvasSurface()}
							<div
								class="absolute inset-0 z-10 touch-none"
								class:cursor-move={Boolean(editor.floatingPixelSelection)}
								class:cursor-crosshair={!editor.floatingPixelSelection &&
									editor.activeTool !== 'zoom'}
								class:cursor-zoom-in={editor.activeTool === 'zoom'}
								data-testid="image-editor-selection-surface"
								aria-hidden="true"
								onpointerdown={startPan}
								ondblclick={finishPolygonalSelectionFromDoubleClick}
								onpointermove={movePan}
								onpointerup={stopPan}
								onpointercancel={cancelPointer}
								onpointerleave={() => {
									if (editor.activeTool === 'eyedropper' && !eyedropper.keyboardPoint) {
										eyedropper.reset();
									}
									if (editor.activeTool === 'pencil' || editor.activeTool === 'eraser') {
										brushPreview = null;
									}
								}}
							></div>
						{/if}
						<canvas
							{@attach attachSelectionOverlay}
							width={editor.activePageDimensions.width}
							height={editor.activePageDimensions.height}
							class="pointer-events-none absolute inset-0 z-15 size-full"
							data-testid="image-editor-pixel-selection"
							data-active={editor.pixelSelection ? 'true' : 'false'}
							aria-hidden="true"
						></canvas>
						<FloatingPixelsFrame
							{documentPoint}
							{capturePointer}
							bind:active={transformingPixels}
						/>
						<CanvasLayerPicker
							bind:this={layerPickerRef}
							adapter={() => adapter}
							{documentPoint}
							announce={(message) => {
								canvasAnnouncement = message;
							}}
						/>
						{#if loadingImage?.image && loadingImage.visible && !standIn}
							<!-- Holds the picture's place until the original arrives. -->
							<div class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
								<div
									class="absolute origin-top-left bg-[color-mix(in_oklch,var(--canvas-selection)_12%,transparent)] bg-contain bg-center bg-no-repeat outline outline-[var(--canvas-selection)]"
									data-testid="image-editor-loading-image"
									style:left={`${loadingImage.transform.x * editor.zoom}px`}
									style:top={`${loadingImage.transform.y * editor.zoom}px`}
									style:width={`${loadingImage.transform.width * editor.zoom}px`}
									style:height={`${loadingImage.transform.height * editor.zoom}px`}
									style:transform={`rotate(${loadingImage.transform.rotation}deg)`}
									style:background-image={loadingThumbnail && `url("${loadingThumbnail}")`}
								></div>
							</div>
						{/if}
						{#if editor.activeTool === 'crop' && crop.preview}
							<div class="pointer-events-none absolute inset-0 z-25 overflow-hidden">
								<div
									class="image-editor-crop-frame pointer-events-auto absolute touch-none border-2 border-[var(--canvas-handle)] shadow-[0_0_0_9999px_rgb(0_0_0/0.58)]"
									class:cursor-move={crop.mode === 'frame'}
									class:cursor-grabbing={crop.mode === 'content'}
									role="group"
									aria-label={m.image_editor_crop_frame()}
									data-mode={crop.mode}
									style:left={`${crop.preview.transform.x * editor.zoom}px`}
									style:top={`${crop.preview.transform.y * editor.zoom}px`}
									style:width={`${crop.preview.transform.width * editor.zoom}px`}
									style:height={`${crop.preview.transform.height * editor.zoom}px`}
									style:transform={`rotate(${crop.preview.transform.rotation}deg)`}
									style:transform-origin="top left"
									onpointerdown={(event) => {
										if (
											event.target instanceof Element &&
											event.target.closest('[data-crop-handle]')
										) {
											return;
										}
										crop.start(event, crop.mode === 'content' ? 'content' : 'move');
									}}
									onpointermove={(event) => crop.move(event)}
									onpointerup={(event) => crop.stop(event)}
									onpointercancel={(event) => crop.stop(event)}
								>
									<span
										class="pointer-events-none absolute inset-x-0 top-1/3 border-t border-[color-mix(in_oklch,var(--canvas-handle)_55%,transparent)]"
									></span>
									<span
										class="pointer-events-none absolute inset-x-0 top-2/3 border-t border-[color-mix(in_oklch,var(--canvas-handle)_55%,transparent)]"
									></span>
									<span
										class="pointer-events-none absolute inset-y-0 start-1/3 border-s border-[color-mix(in_oklch,var(--canvas-handle)_55%,transparent)]"
									></span>
									<span
										class="pointer-events-none absolute inset-y-0 start-2/3 border-s border-[color-mix(in_oklch,var(--canvas-handle)_55%,transparent)]"
									></span>
									<button
										type="button"
										class="absolute inset-6 border-0 bg-transparent"
										class:cursor-move={crop.mode === 'frame'}
										class:cursor-grabbing={crop.mode === 'content'}
										aria-label={crop.mode === 'content'
											? m.image_editor_crop_move_image()
											: m.image_editor_crop_move()}
										onpointerdown={(event) =>
											crop.start(event, crop.mode === 'content' ? 'content' : 'move')}
										onkeydown={(event) =>
											crop.nudge(event, crop.mode === 'content' ? 'content' : 'move')}
									></button>
									{#if crop.mode === 'frame'}
										{#each [{ handle: 'nw', label: m.image_editor_crop_handle_nw(), class: '-top-[22px] -start-[22px] cursor-nwse-resize' }, { handle: 'n', label: m.image_editor_crop_handle_n(), class: '-top-[22px] left-1/2 -translate-x-1/2 cursor-ns-resize' }, { handle: 'ne', label: m.image_editor_crop_handle_ne(), class: '-top-[22px] -end-[22px] cursor-nesw-resize' }, { handle: 'e', label: m.image_editor_crop_handle_e(), class: 'top-1/2 -end-[22px] -translate-y-1/2 cursor-ew-resize' }, { handle: 'se', label: m.image_editor_crop_handle_se(), class: '-end-[22px] -bottom-[22px] cursor-nwse-resize' }, { handle: 's', label: m.image_editor_crop_handle_s(), class: '-bottom-[22px] left-1/2 -translate-x-1/2 cursor-ns-resize' }, { handle: 'sw', label: m.image_editor_crop_handle_sw(), class: '-bottom-[22px] -start-[22px] cursor-nesw-resize' }, { handle: 'w', label: m.image_editor_crop_handle_w(), class: 'top-1/2 -start-[22px] -translate-y-1/2 cursor-ew-resize' }] as handle (handle.handle)}
											<button
												type="button"
												class={`image-editor-crop-handle absolute z-10 size-11 border-0 bg-transparent ${handle.class}`}
												data-crop-handle={handle.handle}
												aria-label={handle.label}
												onpointerdown={(event) => crop.start(event, handle.handle as CropHandle)}
												onkeydown={(event) => crop.nudge(event, handle.handle as CropHandle)}
											>
												<span
													class="pointer-events-none absolute top-1/2 left-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--canvas-pasteboard)] bg-[var(--canvas-handle)] shadow"
												></span>
											</button>
										{/each}
									{/if}
								</div>
							</div>
						{/if}

						{#if (editor.activeTool === 'pencil' || editor.activeTool === 'eraser') && brushPreview}
							<div
								class="pointer-events-none absolute z-30 rounded-full border border-white shadow-[0_0_0_1px_rgb(0_0_0/0.8)]"
								style:left={`${(brushPreview.x - (editor.activeTool === 'eraser' ? editor.eraserSize : editor.pencilSize) / 2) * editor.zoom}px`}
								style:top={`${(brushPreview.y - (editor.activeTool === 'eraser' ? editor.eraserSize : editor.pencilSize) / 2) * editor.zoom}px`}
								style:width={`${(editor.activeTool === 'eraser' ? editor.eraserSize : editor.pencilSize) * editor.zoom}px`}
								style:height={`${(editor.activeTool === 'eraser' ? editor.eraserSize : editor.pencilSize) * editor.zoom}px`}
								aria-hidden="true"
							></div>
						{/if}
						{#if selectionGesture && !selectionGesture.originalSelection}
							<svg
								class="pointer-events-none absolute inset-0 z-20 size-full overflow-visible"
								viewBox={`0 0 ${editor.activePageDimensions.width} ${editor.activePageDimensions.height}`}
								aria-hidden="true"
							>
								{#if selectionGesture.tool === 'select' || selectionGesture.tool === 'marquee'}
									{@const bounds = marqueeBounds(selectionGesture)}
									<rect
										class="image-editor-selection-outline"
										data-testid={selectionGesture.tool === 'select'
											? 'image-editor-object-selection-outline'
											: undefined}
										x={bounds.x}
										y={bounds.y}
										width={bounds.width}
										height={bounds.height}
									/>
								{:else if selectionGesture.tool === 'ellipse_marquee'}
									{@const bounds = marqueeBounds(selectionGesture)}
									<ellipse
										class="image-editor-selection-outline"
										cx={bounds.x + bounds.width / 2}
										cy={bounds.y + bounds.height / 2}
										rx={bounds.width / 2}
										ry={bounds.height / 2}
									/>
								{:else if selectionGesture.tool === 'pencil' || selectionGesture.tool === 'eraser'}
									<polyline
										class={selectionGesture.tool === 'eraser'
											? 'image-editor-eraser-preview'
											: 'image-editor-pencil-preview'}
										points={lassoPoints(selectionGesture)}
										stroke-width={selectionGesture.tool === 'eraser'
											? editor.eraserSize
											: editor.pencilSize}
									/>
								{:else if selectionGesture.tool === 'gradient'}
									<line
										class="image-editor-gradient-preview"
										x1={selectionGesture.start.x}
										y1={selectionGesture.start.y}
										x2={selectionGesture.current.x}
										y2={selectionGesture.current.y}
									/>
									<circle
										class="image-editor-gradient-preview-point"
										cx={selectionGesture.start.x}
										cy={selectionGesture.start.y}
										r={5 / Math.max(editor.zoom, 0.1)}
									/>
									<circle
										class="image-editor-gradient-preview-point"
										cx={selectionGesture.current.x}
										cy={selectionGesture.current.y}
										r={5 / Math.max(editor.zoom, 0.1)}
									/>
								{:else}
									<polygon
										class="image-editor-selection-outline"
										points={lassoPoints(selectionGesture)}
									/>
								{/if}
							</svg>
						{/if}
						{#if polygonalSelection}
							<svg
								class="pointer-events-none absolute inset-0 z-20 size-full overflow-visible"
								viewBox={`0 0 ${editor.activePageDimensions.width} ${editor.activePageDimensions.height}`}
								data-testid="image-editor-polygonal-lasso-preview"
								aria-hidden="true"
							>
								<polyline
									class="image-editor-selection-outline"
									fill="none"
									points={[...polygonalSelection.points, polygonalSelection.current]
										.map((point) => `${point.x},${point.y}`)
										.join(' ')}
								/>
								{#each polygonalSelection.points as point, index (index)}
									<circle
										class="image-editor-gradient-preview-point"
										cx={point.x}
										cy={point.y}
										r={4 / Math.max(editor.zoom, 0.1)}
									/>
								{/each}
							</svg>
						{/if}
						{#if magicPulse}
							<svg
								class="pointer-events-none absolute inset-0 z-20 size-full overflow-visible"
								viewBox={`0 0 ${editor.activePageDimensions.width} ${editor.activePageDimensions.height}`}
								aria-hidden="true"
							>
								<circle
									class="image-editor-magic-pulse"
									cx={magicPulse.x}
									cy={magicPulse.y}
									r={18 / Math.max(editor.zoom, 0.1)}
								/>
							</svg>
						{/if}
					</div>
				</ContextMenu.Trigger>
				<ContextMenu.Content
					class="max-w-72 min-w-52"
					data-testid="image-editor-canvas-context-menu"
				>
					<LayerContextMenuItems
						stackedLayerIDs={contextStackIDs}
						lockedLayerID={contextLockedLayerID}
					/>
				</ContextMenu.Content>
			</ContextMenu.Root>
		</div>
		{#if selectionTools && ready && !dragging && !editor.canvasPointerActive && editor.activeTool === 'select' && !editor.pixelSelection}
			<SelectionToolbar
				area={{ width: viewportWidth, height: viewportHeight }}
				drawnHeight={(id) => (drawings > 0 ? (adapter?.drawnHeight(id) ?? null) : null)}
			/>
		{/if}
		{#if cursorPoint && measuring}
			<div
				class="pointer-events-none absolute start-3 bottom-3 hidden rounded border border-border/60 bg-[color-mix(in_oklch,var(--editor-canvas)_85%,transparent)] px-2 py-1 font-mono text-xs whitespace-nowrap text-[var(--editor-muted)] tabular-nums lg:block"
				aria-hidden="true"
			>
				{Math.round(cursorPoint.x)}, {Math.round(cursorPoint.y)} px
			</div>
		{/if}
	{/if}
	{#if canvasError}
		<div
			class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[color-mix(in_oklch,var(--editor-canvas)_80%,transparent)] p-4 text-center text-sm text-[var(--editor-muted)]"
			role="alert"
		>
			<p>{canvasError}</p>
			<Button
				variant="secondary"
				size="sm"
				onclick={() => {
					canvasError = '';
					canvasAttempt += 1;
				}}
			>
				{m.common_retry()}
			</Button>
		</div>
	{:else if !ready && !loadingImage && !standIn}
		<div
			class="absolute inset-0 flex items-center justify-center text-sm text-[var(--editor-muted)]"
		>
			{m.image_editor_preparing_canvas()}
		</div>
	{/if}
</div>

{#if editor.activeTool === 'eyedropper' && eyedropper.sample && stageElement}
	{@const bounds = stageElement.getBoundingClientRect()}
	{@const { grid, point } = eyedropper.sample}
	<EditorColorMagnifier
		image={grid}
		pixelX={Math.floor(grid.width / 2)}
		pixelY={Math.floor(grid.height / 2)}
		clientX={bounds.left + point.x * editor.zoom}
		clientY={bounds.top + point.y * editor.zoom}
		color={eyedropper.css}
		testId="image-editor-eyedropper-magnifier"
	/>
{/if}

<style>
	/* Fabric writes the size of its canvas inline; on screen the page is as large as its zoom. */
	.fabric-stage :global(.canvas-container),
	.fabric-stage :global(.canvas-container > canvas) {
		width: 100% !important;
		height: 100% !important;
	}

	.image-editor-selection-outline {
		fill: color-mix(in oklch, var(--canvas-selection) 12%, transparent);
		stroke: var(--canvas-selection);
		stroke-width: calc(1.5 / var(--image-editor-zoom));
		stroke-dasharray: calc(7 / var(--image-editor-zoom)) calc(5 / var(--image-editor-zoom));
		vector-effect: non-scaling-stroke;
		animation: image-editor-selection-march 0.65s linear infinite;
	}

	.image-editor-magic-pulse {
		fill: color-mix(in oklch, var(--canvas-selection) 14%, transparent);
		stroke: var(--canvas-selection);
		stroke-width: 2;
		vector-effect: non-scaling-stroke;
		animation: image-editor-magic-pulse 0.42s ease-out forwards;
	}

	.image-editor-gradient-preview {
		stroke: var(--canvas-handle);
		stroke-width: calc(2 / var(--image-editor-zoom));
		vector-effect: non-scaling-stroke;
		filter: drop-shadow(0 0 1px var(--canvas-pasteboard));
	}

	.image-editor-gradient-preview-point {
		fill: var(--canvas-selection);
		stroke: var(--canvas-handle);
		stroke-width: calc(1.5 / var(--image-editor-zoom));
		vector-effect: non-scaling-stroke;
	}

	/* Adjacent 44px crop targets overlap on small images. Diamond hit regions keep the
	   targets large while ensuring each visible handle's center belongs to that handle. */
	.image-editor-crop-handle {
		clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
	}

	.image-editor-pencil-preview {
		fill: none;
		stroke: var(--image-editor-pencil-color, var(--canvas-selection));
		stroke-linecap: round;
		stroke-linejoin: round;
		opacity: 0.86;
	}

	.image-editor-eraser-preview {
		fill: none;
		stroke: color-mix(in oklch, var(--canvas-handle) 72%, transparent);
		stroke-linecap: round;
		stroke-linejoin: round;
		filter: drop-shadow(0 0 1px var(--canvas-pasteboard));
	}

	@keyframes image-editor-selection-march {
		to {
			stroke-dashoffset: -12;
		}
	}

	@keyframes image-editor-magic-pulse {
		from {
			opacity: 1;
			transform: scale(0.35);
			transform-origin: center;
		}
		to {
			opacity: 0;
			transform: scale(1.65);
			transform-origin: center;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.image-editor-selection-outline,
		.image-editor-magic-pulse {
			animation: none;
		}
	}
</style>
