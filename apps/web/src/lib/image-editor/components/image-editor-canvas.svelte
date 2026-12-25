<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import IconTooltip from './icon-tooltip.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { inspectImageEditorMediaAnimation } from '../media-ingestion';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { imageEditorErrorMessage } from '#lib/image-editor/animation-error-message.ts';
	import { onDestroy, tick } from 'svelte';
	import EditorColorMagnifier from '@openpost/ui/components/editor-color-magnifier';
	import {
		SCOPE_CAPTURE_INTERVAL_PAUSED_MS,
		SCOPE_SAMPLE_SIZE_PAUSED
	} from '#lib/editor-color-grade/scopes.ts';
	import { captureScopeSample } from '#lib/video-editor/effects/scope-sample-capture.ts';
	import { SvelteMap } from 'svelte/reactivity';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Slider } from '@openpost/ui/components/slider';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import type { ProtectedIconRole } from '@openpost/ui/themes/icons/protected-icon';
	import AppSelect from '#lib/components/app-select.svelte';
	import { OpenPostFabricAdapter } from '../fabric-adapter';
	import type { FullResolutionPage } from '../full-resolution';
	import type { ImageEditorPixelGrid } from '../pixel-grid';
	import { useImageEditor } from '../editor.svelte';
	import { lastImageEditorPreview } from '../preview-queue';
	import PageStandIn from './page-stand-in.svelte';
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
		ImageEditorColorTarget,
		ImageEditorSelectionMode,
		ImageEditorSelectionTool
	} from '../types';
	import {
		containsExternalImageDrag,
		containsImageEditorMediaDrag,
		externalFiles,
		readImageEditorMediaDrag,
		IMAGE_EDITOR_MEDIA_DRAG_TYPE
	} from '../media-drag';
	import { imageEditorDocumentPoint, panForZoomAnchor } from '../viewport';
	import { ImageEditorMagicScan, MAXIMUM_MAGIC_SCAN_PIXELS } from '../magic-scan';
	import { ImageEditorCropSession, type CropHandle } from '../crop-session.svelte';
	import type { ImageEditorLayer } from '../types';
	import { showToast } from '#lib/toast.ts';

	let {
		onExternalFiles,
		registerPixelSelectionActions,
		onMissingMedia
	}: {
		onExternalFiles?: (
			files: File[],
			point: SelectionPoint,
			pageID: string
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
	const ingestionAbort = new AbortController();
	onDestroy(() => ingestionAbort.abort());
	const magicScan = new ImageEditorMagicScan();
	const GRID_BACKGROUND_IMAGE =
		'linear-gradient(to right, rgb(249 115 22 / 0.22) 1px, transparent 1px), linear-gradient(to bottom, rgb(249 115 22 / 0.22) 1px, transparent 1px)';
	const SELECTION_OUTLINE_TILE_SIZE = 512;
	const PINCH_ZOOM_SENSITIVITY = 0.0025;
	let canvasElement = $state<HTMLCanvasElement>();
	let viewport = $state<HTMLDivElement>();
	let stageElement = $state<HTMLDivElement>();
	let adapter = $state.raw<OpenPostFabricAdapter | null>(null);

	let scopeTimer: ReturnType<typeof setTimeout> | null = null;
	let lastScopeAt = 0;
	let pendingScope: { source: HTMLCanvasElement; itemId: string } | null = null;
	function publishScope() {
		scopeTimer = null;
		const pending = pendingScope;
		pendingScope = null;
		if (!pending || !editor.colorScopesActive) return;
		const { width, height } = SCOPE_SAMPLE_SIZE_PAUSED;
		const sample = captureScopeSample(pending.source, width, height);
		if (!sample) return;
		lastScopeAt = performance.now();
		editor.colorScopeSample = {
			source: sample.canvas,
			itemId: pending.itemId,
			image: null
		};
	}
	function scheduleScope(source: HTMLCanvasElement, itemId: string) {
		pendingScope = { source, itemId };
		if (!editor.colorScopesActive) return;
		if (scopeTimer !== null) return;
		const delay = Math.max(0, SCOPE_CAPTURE_INTERVAL_PAUSED_MS - (performance.now() - lastScopeAt));
		if (delay === 0) publishScope();
		else scopeTimer = setTimeout(publishScope, delay);
	}
	$effect(() => {
		if (!editor.colorScopesActive) return;
		if (canvasElement && editor.activePage) {
			scheduleScope(canvasElement, editor.activePage.id);
		}
	});
	onDestroy(() => {
		if (scopeTimer !== null) clearTimeout(scopeTimer);
		pendingScope = null;
		editor.colorScopeSample = null;
	});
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
	let textEditing = false;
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
	let wheelFrame: number | undefined;
	let pendingWheelPanX = 0;
	let pendingWheelPanY = 0;
	let pendingWheelZoomDelta = 0;
	let pendingWheelZoomAnchor: { clientX: number; clientY: number } | null = null;
	let magicPulse = $state<SelectionPoint | null>(null);
	let eyedropperPreview = $state.raw<{
		point: SelectionPoint;
		color: string;
		alpha: number;
		grid: ImageEditorPixelGrid;
	} | null>(null);
	let eyedropperKeyboardCursor = $state.raw<SelectionPoint | null>(null);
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
	let guideGesture = $state.raw<{
		pointerID: number;
		axis: 'horizontal' | 'vertical';
		index?: number;
		value: number;
	} | null>(null);
	let canvasAnnouncement = $state('');
	const crop = new ImageEditorCropSession({
		editor,
		adapter: () => adapter,
		documentPoint,
		capturePointer,
		announce: (message) => {
			canvasAnnouncement = message;
		}
	});
	let selectionOverlay = $state<HTMLCanvasElement>();
	let magicPulseTimer: ReturnType<typeof setTimeout> | undefined;
	let eyedropperFrame: number | undefined;
	let pendingEyedropperPoint: SelectionPoint | null = null;
	let eyedropperPointerID = -1;
	let stylusPointerID = -1;
	let mediaDropActive = $state(false);
	let layerPickerRef:
		| {
				cycleStart: (event: PointerEvent) => void;
				cycleFinish: (event: PointerEvent) => void;
				cycleCancel: () => void;
				dismiss: () => boolean;
		  }
		| undefined = $state();
	let magicScanBusy = $state(false);
	let magicScanProgress = $state(0);
	let magicScanError = $state('');
	let magicScanAbort: AbortController | null = null;
	let magicPreviewMask = $state.raw<{
		width: number;
		height: number;
		data: Uint8Array;
	} | null>(null);
	type FloatingTransformHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'rotate';
	let floatingTransformGesture = $state.raw<{
		pointerID: number;
		handle: FloatingTransformHandle;
		point: SelectionPoint;
	} | null>(null);
	let mediaDragDepth = 0;
	let panStart = { x: 0, y: 0, panX: 0, panY: 0 };
	const touchPointers = new SvelteMap<number, { x: number; y: number }>();
	let pinchStart = {
		distance: 0,
		zoom: 1,
		centerX: 0,
		centerY: 0,
		panX: 0,
		panY: 0
	};
	/** Coordinates show only while a drag draws, selects or places a guide; zoom has its own control. */
	const measuring = $derived(
		Boolean(selectionGesture || polygonalSelection || guideGesture || floatingTransformGesture)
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
					textEditing = editing;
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
					scheduleScope(source, itemId);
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
				let viewportWidth = viewportElement.clientWidth;
				let viewportHeight = viewportElement.clientHeight;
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
						if (nextWidth === viewportWidth && nextHeight === viewportHeight) return;
						// Keep explicit Fit current, but defer automatic zoom until typing ends.
						if (textEditing) return;
						if (
							Math.abs(nextWidth - viewportWidth) > 32 ||
							Math.abs(nextHeight - viewportHeight) > 32
						) {
							viewportWidth = nextWidth;
							viewportHeight = nextHeight;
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
		if (magicPulseTimer) clearTimeout(magicPulseTimer);
		if (eyedropperFrame !== undefined) cancelAnimationFrame(eyedropperFrame);
		if (pointerFrame !== undefined) cancelAnimationFrame(pointerFrame);
		if (wheelFrame !== undefined) cancelAnimationFrame(wheelFrame);
		magicScanAbort?.abort();
		magicScan.dispose();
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
			if (
				activeSelectionGesture ||
				polygonalSelection ||
				guideGesture ||
				floatingTransformGesture
			) {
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

	function flushWheelFrame(): void {
		wheelFrame = undefined;
		if (pendingWheelZoomDelta !== 0) {
			const zoomDelta = pendingWheelZoomDelta;
			const anchor = pendingWheelZoomAnchor;
			pendingWheelZoomDelta = 0;
			pendingWheelZoomAnchor = null;
			const currentZoom = editor.zoom;
			const nextZoom = Math.max(
				0.1,
				Math.min(4, currentZoom * Math.exp(-zoomDelta * PINCH_ZOOM_SENSITIVITY))
			);
			const bounds = viewport?.getBoundingClientRect();
			if (bounds && anchor) {
				const anchorX = anchor.clientX - (bounds.left + bounds.width / 2);
				const anchorY = anchor.clientY - (bounds.top + bounds.height / 2);
				const nextPan = panForZoomAnchor({
					panX: editor.panX,
					panY: editor.panY,
					zoom: currentZoom,
					nextZoom,
					anchorX,
					anchorY
				});
				editor.panX = nextPan.panX;
				editor.panY = nextPan.panY;
			}
			editor.zoom = nextZoom;
		}
		if (pendingWheelPanX !== 0 || pendingWheelPanY !== 0) {
			const dx = pendingWheelPanX;
			const dy = pendingWheelPanY;
			pendingWheelPanX = 0;
			pendingWheelPanY = 0;
			editor.panX -= dx;
			editor.panY -= dy;
		}
	}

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
		const draggingColor = editor.colorPreviewActive;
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
		// A color slider can change more often than the screen draws.
		if (draggingColor) {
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
		if (editor.activeTool === 'eyedropper') return;
		eyedropperKeyboardCursor = null;
		eyedropperPreview = null;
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
		const selection = magicPreviewMask ?? editor.pixelSelection;
		const canvas = selectionOverlay;
		if (!canvas) return;
		const context = canvas.getContext('2d');
		if (!context) return;
		context.clearRect(0, 0, canvas.width, canvas.height);
		if (!selection) return;
		const bounds = pixelMaskBounds(selection.data, selection.width, selection.height);
		if (!bounds) return;
		const minX = Math.max(0, bounds.x);
		const minY = Math.max(0, bounds.y);
		const maxX = Math.min(selection.width, bounds.x + bounds.width);
		const maxY = Math.min(selection.height, bounds.y + bounds.height);
		const tileSize = SELECTION_OUTLINE_TILE_SIZE;
		for (let tileY = minY; tileY < maxY; tileY += tileSize) {
			for (let tileX = minX; tileX < maxX; tileX += tileSize) {
				const width = Math.min(tileSize, maxX - tileX);
				const height = Math.min(tileSize, maxY - tileY);
				const image = context.createImageData(width, height);
				let hasEdge = false;
				for (let localY = 0; localY < height; localY++) {
					const y = tileY + localY;
					const rowOffset = y * selection.width;
					for (let localX = 0; localX < width; localX++) {
						const x = tileX + localX;
						const index = rowOffset + x;
						if (!selection.data[index]) continue;
						const edge =
							x === 0 ||
							y === 0 ||
							x + 1 === selection.width ||
							y + 1 === selection.height ||
							!selection.data[index - 1] ||
							!selection.data[index + 1] ||
							!selection.data[index - selection.width] ||
							!selection.data[index + selection.width];
						if (!edge) continue;
						hasEdge = true;
						const offset = (localY * width + localX) * 4;
						const color = (x + y) % 8 < 4 ? 255 : 0;
						image.data[offset] = color;
						image.data[offset + 1] = color;
						image.data[offset + 2] = color;
						image.data[offset + 3] = 235;
					}
				}
				if (hasEdge) context.putImageData(image, tileX, tileY);
			}
		}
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

	function sampleEyedropper(point: SelectionPoint, commit: boolean): void {
		if (!adapter) return;
		const activeID = editor.selectedLayerIDs.at(-1);
		const pageID = editor.activePageID;
		const read = (page: FullResolutionPage) =>
			editor.sampleAllLayers || !activeID
				? page.samplePage(point)
				: page.sampleLayer(activeID, point);
		const grid = adapter.readPixelsNow(read);
		if (grid) return showEyedropperSample(grid, point, commit);
		// The first sample waits until the page is drawn at its own size.
		void adapter.readPixels(read).then((late) => {
			if (late && editor.activePageID === pageID) showEyedropperSample(late, point, commit);
		});
	}

	function showEyedropperSample(
		grid: ImageEditorPixelGrid,
		point: SelectionPoint,
		commit: boolean
	): void {
		const pixel = grid.centerPixel;
		const color = `#${[pixel[0], pixel[1], pixel[2]]
			.map((channel) => channel.toString(16).padStart(2, '0'))
			.join('')}`;
		const alpha = pixel[3] ?? 0;
		eyedropperPreview = { point, color, alpha, grid };
		if (!commit) return;
		editor.applySampledColor(color, alpha);
		canvasAnnouncement = m.image_editor_sampled_color_at_point({
			color: color.toUpperCase(),
			x: Math.floor(point.x),
			y: Math.floor(point.y)
		});
	}

	function queueEyedropperSample(point: SelectionPoint): void {
		pendingEyedropperPoint = point;
		if (eyedropperFrame !== undefined) return;
		eyedropperFrame = requestAnimationFrame(() => {
			eyedropperFrame = undefined;
			const pending = pendingEyedropperPoint;
			pendingEyedropperPoint = null;
			if (pending) sampleEyedropper(pending, false);
		});
	}

	function moveEyedropperCursor(event: KeyboardEvent): boolean {
		if (
			editor.activeTool !== 'eyedropper' ||
			!editor.document ||
			!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)
		)
			return false;
		const current = eyedropperKeyboardCursor ??
			eyedropperPreview?.point ??
			lastCursorPoint ??
			cursorPoint ?? {
				x: Math.floor(editor.activePageDimensions.width / 2),
				y: Math.floor(editor.activePageDimensions.height / 2)
			};
		const step = event.shiftKey ? 10 : 1;
		const point = {
			x: Math.max(
				0,
				Math.min(
					editor.activePageDimensions.width - 1,
					current.x + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0)
				)
			),
			y: Math.max(
				0,
				Math.min(
					editor.activePageDimensions.height - 1,
					current.y + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0)
				)
			)
		};
		eyedropperKeyboardCursor = point;
		sampleEyedropper(point, false);
		return true;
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

	function startFloatingTransform(event: PointerEvent, handle: FloatingTransformHandle): void {
		if (!editor.floatingPixelSelection || event.button !== 0) return;
		const point = documentPoint(event, 'allow');
		if (!point) return;
		floatingTransformGesture = { pointerID: event.pointerId, handle, point };
		capturePointer(event.currentTarget, event.pointerId);
		event.preventDefault();
		event.stopPropagation();
	}

	function applyFloatingTransformDelta(
		handle: FloatingTransformHandle,
		start: SelectionPoint,
		point: SelectionPoint,
		constrain = false
	): boolean {
		const bounds = editor.floatingPixelSelectionBounds;
		if (!bounds) return false;
		const center = {
			x: bounds.x + bounds.width / 2,
			y: bounds.y + bounds.height / 2
		};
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

	function moveFloatingTransform(event: PointerEvent): void {
		const gesture = floatingTransformGesture;
		if (!gesture || gesture.pointerID !== event.pointerId) return;
		const point = documentPoint(event, 'allow');
		if (!point) return;
		if (applyFloatingTransformDelta(gesture.handle, gesture.point, point, event.shiftKey)) {
			floatingTransformGesture = { ...gesture, point };
		}
		event.preventDefault();
		event.stopPropagation();
	}

	function finishFloatingTransform(event: PointerEvent): void {
		if (!floatingTransformGesture || floatingTransformGesture.pointerID !== event.pointerId) return;
		floatingTransformGesture = null;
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

	function nudgeFloatingTransform(event: KeyboardEvent, handle: FloatingTransformHandle): void {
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
		applyFloatingTransformDelta(
			handle,
			{ x: 0, y: 0 },
			{
				x: event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0,
				y: event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
			}
		);
		editor.finishFloatingPixelSelectionMove();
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
		axis: 'horizontal' | 'vertical',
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
		const snapped = adapter?.snapDocumentPoint(point, {
			axes: axis === 'horizontal' ? 'y' : 'x',
			bypass: event.ctrlKey || event.metaKey,
			...(axis === 'horizontal' ? { excludeY: previous } : { excludeX: previous })
		});
		const value =
			axis === 'horizontal' ? (snapped?.point.y ?? point.y) : (snapped?.point.x ?? point.x);
		return Math.max(0, Math.min(limit, value));
	}

	function startGuide(event: PointerEvent, axis: 'horizontal' | 'vertical', index?: number): void {
		if (!editor.canEdit || event.button !== 0) return;
		const value = guideValue(event, axis, index);
		if (value === null) return;
		guideGesture = { pointerID: event.pointerId, axis, index, value };
		capturePointer(event.currentTarget, event.pointerId);
		event.preventDefault();
		event.stopPropagation();
	}

	function addCenteredGuideFromKeyboard(
		event: KeyboardEvent,
		axis: 'horizontal' | 'vertical'
	): void {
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

	function moveGuide(event: PointerEvent): void {
		if (!guideGesture || guideGesture.pointerID !== event.pointerId) return;
		const value = guideValue(event, guideGesture.axis, guideGesture.index);
		if (value !== null) guideGesture = { ...guideGesture, value };
		event.preventDefault();
		event.stopPropagation();
	}

	function finishGuide(event: PointerEvent): void {
		const gesture = guideGesture;
		if (!gesture || gesture.pointerID !== event.pointerId) return;
		if (gesture.index === undefined) editor.addGuide(gesture.axis, gesture.value);
		else editor.updateGuide(gesture.axis, gesture.index, gesture.value);
		guideGesture = null;
		adapter?.clearSnappingGuides();
		if (
			event.currentTarget instanceof Element &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		event.preventDefault();
		event.stopPropagation();
	}

	function cancelGuide(event: PointerEvent): void {
		if (!guideGesture || guideGesture.pointerID !== event.pointerId) return;
		guideGesture = null;
		adapter?.clearSnappingGuides();
		if (
			event.currentTarget instanceof Element &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	}

	function guideKeydown(
		event: KeyboardEvent,
		axis: 'horizontal' | 'vertical',
		index: number,
		value: number
	): void {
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

	async function runMagicScan(
		read: (page: FullResolutionPage) => { image: ImageData; point: SelectionPoint } | null,
		tolerance: number,
		contiguous: boolean,
		onComplete: (mask: Uint8Array, image: ImageData) => void,
		preview = true
	): Promise<void> {
		magicScanAbort?.abort();
		const controller = new AbortController();
		magicScanAbort = controller;
		magicScanBusy = true;
		magicScanProgress = 0;
		magicScanError = '';
		magicPreviewMask = null;
		const pageID = editor.activePageID;
		try {
			const sampled = await adapter?.readPixels(read);
			if (controller.signal.aborted || !sampled || editor.activePageID !== pageID) return;
			const { image, point } = sampled;
			const mask = await magicScan.scan(
				{
					width: image.width,
					height: image.height,
					data: image.data,
					point,
					tolerance,
					contiguous
				},
				{
					signal: controller.signal,
					onProgress: (fraction) => {
						if (magicScanAbort === controller && !controller.signal.aborted) {
							magicScanProgress = fraction;
						}
					}
				}
			);
			if (controller.signal.aborted || magicScanAbort !== controller) return;
			if (
				preview &&
				editor.document &&
				image.width === editor.activePageDimensions.width &&
				image.height === editor.activePageDimensions.height
			) {
				magicPreviewMask = {
					width: image.width,
					height: image.height,
					data: mask
				};
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			}
			if (controller.signal.aborted || magicScanAbort !== controller) return;
			onComplete(mask, image);
		} catch (cause) {
			if (controller.signal.aborted || magicScanAbort !== controller) return;
			if (cause instanceof DOMException && cause.name === 'AbortError') return;
			magicScanError =
				cause instanceof RangeError
					? m.image_editor_magic_scan_too_large({
							limit: MAXIMUM_MAGIC_SCAN_PIXELS
						})
					: toUserMessage(cause, m.image_editor_magic_scan_failed());
			canvasAnnouncement = magicScanError;
		} finally {
			if (magicScanAbort === controller) {
				magicScanAbort = null;
				magicScanBusy = false;
				magicScanProgress = 0;
				magicPreviewMask = null;
			}
		}
	}

	function cancelMagicScan(): void {
		magicScanAbort?.abort();
		magicScan.cancel();
		magicScanBusy = false;
		magicPreviewMask = null;
		canvasAnnouncement = m.image_editor_magic_scan_cancelled();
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
					'[data-testid="image-editor-selection-options"], button, [role="button"], input, textarea, select, [role="slider"], [contenteditable="true"]'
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
			touchPointers.clear();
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
			sampleEyedropper(point, false);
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
				void runMagicScan(
					(page) => page.rasterizeLayerAt(targetLayerID, point),
					editor.magicEraserTolerance,
					editor.magicEraserContiguous,
					(mask, image) => editor.addMagicErase(targetLayerID, image.width, image.height, mask),
					false
				);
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
				void runMagicScan(
					(page) => layerPixelsAt(page, layerIDs, point),
					editor.magicSelectTolerance,
					editor.magicSelectContiguous,
					(mask) => editor.applyPixelSelection(mask, layerIDs, mode)
				);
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
				void runMagicScan(
					(page) => layerPixelsAt(page, layerIDs, point),
					editor.bucketTolerance,
					editor.bucketContiguous,
					(scannedMask) => {
						const mask = editor.pixelSelection
							? intersectPixelMasks(scannedMask, editor.pixelSelection.data)
							: scannedMask;
						editor.addPaintFill(mask);
					}
				);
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
		const bounds = viewport?.getBoundingClientRect();
		if (!bounds) return;
		const nextZoom = Math.max(0.1, Math.min(4, editor.zoom + (event.altKey ? -0.1 : 0.1)));
		const nextPan = panForZoomAnchor({
			panX: editor.panX,
			panY: editor.panY,
			zoom: editor.zoom,
			nextZoom,
			anchorX: event.clientX - (bounds.left + bounds.width / 2),
			anchorY: event.clientY - (bounds.top + bounds.height / 2)
		});
		editor.panX = nextPan.panX;
		editor.panY = nextPan.panY;
		editor.zoom = nextZoom;
	}

	function handleWheel(event: WheelEvent): void {
		event.preventDefault();
		if (event.ctrlKey || event.metaKey) {
			pendingWheelZoomDelta += Math.max(-60, Math.min(60, event.deltaY));
			pendingWheelZoomAnchor = { clientX: event.clientX, clientY: event.clientY };
		} else {
			const horizontalDelta = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
			pendingWheelPanX += horizontalDelta;
			pendingWheelPanY += event.shiftKey ? 0 : event.deltaY;
		}
		if (wheelFrame === undefined) {
			wheelFrame = requestAnimationFrame(flushWheelFrame);
		}
	}

	function handleMediaDragEnter(event: DragEvent): void {
		if (
			!containsImageEditorMediaDrag(event.dataTransfer) &&
			!containsExternalImageDrag(event.dataTransfer)
		)
			return;
		event.preventDefault();
		mediaDragDepth += 1;
		mediaDropActive = true;
	}

	function handleMediaDragOver(event: DragEvent): void {
		if (
			!containsImageEditorMediaDrag(event.dataTransfer) &&
			!containsExternalImageDrag(event.dataTransfer)
		)
			return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
		mediaDropActive = true;
	}

	function handleMediaDragLeave(event: DragEvent): void {
		if (
			!containsImageEditorMediaDrag(event.dataTransfer) &&
			!containsExternalImageDrag(event.dataTransfer)
		)
			return;
		mediaDragDepth = Math.max(0, mediaDragDepth - 1);
		if (mediaDragDepth === 0) mediaDropActive = false;
	}

	async function handleMediaDrop(event: DragEvent): Promise<void> {
		const payload = readImageEditorMediaDrag(event.dataTransfer);
		const files = payload ? [] : externalFiles(event.dataTransfer);
		mediaDragDepth = 0;
		mediaDropActive = false;
		if (!payload && files.length === 0) return;
		event.preventDefault();
		if (!editor.canEdit) return;
		const point = documentPoint(event);
		if (!point) return;
		if (payload) {
			const target = {
				designID: editor.id,
				pageID: editor.activePageID,
				workspaceID: editor.workspaceID,
				session: captureQueryMutationSession()
			};
			try {
				const animation = await inspectImageEditorMediaAnimation(payload, ingestionAbort.signal);
				if (
					ingestionAbort.signal.aborted ||
					editor.id !== target.designID ||
					editor.activePageID !== target.pageID ||
					editor.workspaceID !== target.workspaceID ||
					!queryMutationSessionIsCurrent(target.session)
				)
					return;
				editor.addImage({ ...payload, animation }, point, target.pageID);
			} catch (cause) {
				if (
					!ingestionAbort.signal.aborted &&
					editor.id === target.designID &&
					editor.activePageID === target.pageID
				)
					canvasError = imageEditorErrorMessage(cause) ?? m.image_editor_animation_failed();
			}
		} else void onExternalFiles?.(files, point, editor.activePageID);
	}

	function startPan(event: PointerEvent): void {
		if (event.pointerType === 'touch') {
			touchPointers.set(event.pointerId, {
				x: event.clientX,
				y: event.clientY
			});
			if (touchPointers.size === 2) {
				zoomGesture = null;
				setActiveSelectionGesture(null);
				const [first, second] = [...touchPointers.values()];
				pinchStart = {
					distance: Math.hypot(second.x - first.x, second.y - first.y),
					zoom: editor.zoom,
					centerX: (first.x + second.x) / 2,
					centerY: (first.y + second.y) / 2,
					panX: editor.panX,
					panY: editor.panY
				};
				panning = true;
				event.preventDefault();
				return;
			}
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
		if (activeSelectionGesture || polygonalSelection || guideGesture || floatingTransformGesture) {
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
			if (point) queueEyedropperSample(point);
		}
		if (event.pointerType === 'touch' && touchPointers.has(event.pointerId)) {
			touchPointers.set(event.pointerId, {
				x: event.clientX,
				y: event.clientY
			});
			if (touchPointers.size >= 2) {
				const [first, second] = [...touchPointers.values()];
				const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
				const centerX = (first.x + second.x) / 2;
				const centerY = (first.y + second.y) / 2;
				const nextZoom = Math.max(
					0.1,
					Math.min(4, pinchStart.zoom * (distance / Math.max(1, pinchStart.distance)))
				);
				const bounds = viewport?.getBoundingClientRect();
				if (bounds) {
					const viewportCenterX = bounds.left + bounds.width / 2;
					const viewportCenterY = bounds.top + bounds.height / 2;
					const nextPan = panForZoomAnchor({
						panX: pinchStart.panX,
						panY: pinchStart.panY,
						zoom: pinchStart.zoom,
						nextZoom,
						anchorX: pinchStart.centerX - viewportCenterX,
						anchorY: pinchStart.centerY - viewportCenterY,
						nextAnchorX: centerX - viewportCenterX,
						nextAnchorY: centerY - viewportCenterY
					});
					editor.panX = nextPan.panX;
					editor.panY = nextPan.panY;
				}
				editor.zoom = nextZoom;
				event.preventDefault();
				return;
			}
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
		if (event.pointerType === 'touch') touchPointers.delete(event.pointerId);
		if (eyedropperPointerID === event.pointerId) {
			const point = documentPoint(event, 'clamp');
			if (point) sampleEyedropper(point, true);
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
		if (event.pointerType === 'touch') touchPointers.delete(event.pointerId);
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
			if (moveEyedropperCursor(event)) {
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
			if (event.key === 'Enter') {
				const point =
					eyedropperKeyboardCursor ??
					eyedropperPreview?.point ??
					(editor.document
						? {
								x: Math.floor(editor.activePageDimensions.width / 2),
								y: Math.floor(editor.activePageDimensions.height / 2)
							}
						: null);
				if (point) {
					eyedropperKeyboardCursor = point;
					sampleEyedropper(point, true);
				}
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
			if (event.key === 'Escape') {
				eyedropperKeyboardCursor = null;
				eyedropperPreview = null;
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
	onblur={() => (spacePressed = false)}
/>

<!-- Canvas coordinates, rulers and handles stay left-to-right in every locale. -->
<div
	{@attach attachViewport}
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
	onwheel={handleWheel}
	onpointerdowncapture={startPasteboardPointer}
	onpointermovecapture={movePasteboardPointer}
	onpointerupcapture={stopPasteboardPointer}
	onpointercancelcapture={cancelPasteboardPointer}
	ondragenter={handleMediaDragEnter}
	ondragover={handleMediaDragOver}
	ondragleave={handleMediaDragLeave}
	ondrop={handleMediaDrop}
	role="application"
	aria-label={m.image_editor_design_canvas()}
>
	<div class="sr-only" aria-live="polite">{canvasAnnouncement}</div>
	{#if mediaDropActive}
		<div
			class="pointer-events-none absolute inset-0 z-40 grid place-items-center bg-[color-mix(in_oklch,var(--editor-focus)_12%,transparent)] ring-4 ring-[var(--editor-focus)] ring-inset"
			data-testid="image-editor-media-drop-target"
		>
			<span
				class="max-w-[calc(100%-2rem)] rounded-full border border-[var(--editor-border)] bg-[color-mix(in_oklch,var(--editor-canvas)_90%,transparent)] px-3 py-1 text-center text-xs font-semibold text-[var(--editor-text)] shadow-xl backdrop-blur"
			>
				{m.image_editor_drop_to_place()}
			</span>
		</div>
	{/if}
	{#if editor.document}
		{#if editor.activeTool === 'eyedropper'}
			<div
				class="absolute bottom-3 left-1/2 z-30 no-scrollbar flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-nowrap items-center justify-start gap-0.5 overflow-x-auto rounded-lg border border-[var(--editor-border)] bg-[color-mix(in_oklch,var(--editor-canvas)_88%,transparent)] p-1 text-[var(--editor-text)] shadow-lg backdrop-blur sm:top-3 sm:bottom-auto [&>*]:shrink-0"
				data-testid="image-editor-eyedropper-options"
			>
				<span class="hidden px-1 text-xs font-medium sm:inline">{m.image_editor_eyedropper()}</span>
				<AppSelect
					value={editor.eyedropperTarget}
					ariaLabel={m.image_editor_eyedropper_target()}
					onValueChange={(value) => (editor.eyedropperTarget = value as ImageEditorColorTarget)}
					options={[
						{
							value: 'foreground',
							label: m.image_editor_eyedropper_foreground()
						},
						{
							value: 'selected_fill',
							label: m.image_editor_eyedropper_selected_fill()
						},
						{
							value: 'selected_stroke',
							label: m.image_editor_eyedropper_selected_stroke()
						},
						{
							value: 'page_background',
							label: m.image_editor_page_background()
						}
					]}
					class="h-7 w-40 border-[var(--editor-border)] bg-[var(--editor-control)] text-[var(--editor-text)]"
				/>
				<div
					class="segments flex items-center gap-0.5 [--thumb-fill:var(--secondary)] [--thumb-shadow:none]"
					{@attach segments}
					role="group"
					aria-label={m.image_editor_sample_from()}
				>
					<span class="px-1 text-xs text-[var(--editor-muted)]">
						{m.image_editor_sample_from()}
					</span>
					<Button
						variant="ghost"
						size="sm"
						class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
						aria-pressed={!editor.sampleAllLayers}
						onclick={() => (editor.sampleAllLayers = false)}
					>
						{m.image_editor_sample_active_layer()}
					</Button>
					<Button
						variant="ghost"
						size="sm"
						class="h-7 px-1.5 text-xs text-[var(--editor-text)] hover:text-[var(--editor-text)]"
						aria-pressed={editor.sampleAllLayers}
						onclick={() => (editor.sampleAllLayers = true)}
					>
						{m.image_editor_sample_composite()}
					</Button>
				</div>
				{#if eyedropperPreview}
					<span
						class="size-6 rounded border border-white/30"
						style:background-color={`${eyedropperPreview.color}${eyedropperPreview.alpha.toString(16).padStart(2, '0')}`}
						aria-hidden="true"
					></span>
					<span class="font-mono text-xs">
						{eyedropperPreview.color.toUpperCase()} ·
						{Math.round((eyedropperPreview.alpha / 255) * 100)}%
					</span>
				{/if}
			</div>
		{/if}
		{#if magicScanBusy || magicScanError}
			<div
				class="absolute top-3 left-1/2 z-50 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-lg border bg-background/95 px-2 py-1 text-xs shadow-lg sm:top-auto sm:bottom-3"
				role="status"
			>
				<span>
					{magicScanError ||
						m.image_editor_magic_scanning({
							value: Math.round(magicScanProgress * 100)
						})}
				</span>
				{#if magicScanBusy}
					<Button variant="ghost" size="xs" onclick={cancelMagicScan}>{m.common_cancel()}</Button>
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
					>
						{#if editor.showRulers}
							<div
								class="absolute -start-px -top-6 z-40 h-6 w-[calc(100%+2px)] cursor-s-resize overflow-hidden border-b border-[var(--editor-border)] bg-[var(--editor-panel)] text-[var(--editor-muted)] shadow-sm"
								role="button"
								tabindex="0"
								aria-label={m.image_editor_add_vertical_guide()}
								onpointerdown={(event) => startGuide(event, 'vertical')}
								onpointermove={moveGuide}
								onpointerup={finishGuide}
								onpointercancel={cancelGuide}
								onkeydown={(event) => addCenteredGuideFromKeyboard(event, 'vertical')}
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
								onpointerdown={(event) => startGuide(event, 'horizontal')}
								onpointermove={moveGuide}
								onpointerup={finishGuide}
								onpointercancel={cancelGuide}
								onkeydown={(event) => addCenteredGuideFromKeyboard(event, 'horizontal')}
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
						{#if editor.showGuides}
							{#each editor.activePage?.guides?.vertical ?? [] as value, index (`vertical-${index}`)}
								<button
									type="button"
									class="group absolute top-0 z-35 h-full w-3 -translate-x-1/2 cursor-ew-resize touch-none border-0 bg-transparent p-0"
									style:left={`${value * editor.zoom}px`}
									aria-label={m.image_editor_vertical_guide_at({
										value: Math.round(value)
									})}
									onpointerdown={(event) => startGuide(event, 'vertical', index)}
									onpointermove={moveGuide}
									onpointerup={finishGuide}
									onpointercancel={cancelGuide}
									onkeydown={(event) => guideKeydown(event, 'vertical', index, value)}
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
									onpointerdown={(event) => startGuide(event, 'horizontal', index)}
									onpointermove={moveGuide}
									onpointerup={finishGuide}
									onpointercancel={cancelGuide}
									onkeydown={(event) => guideKeydown(event, 'horizontal', index, value)}
								>
									<span
										class="my-auto block h-px w-full bg-[var(--canvas-safe-area)] shadow-[0_0_0_1px_rgb(0_0_0/0.45)] group-focus-visible:h-0.5"
									></span>
								</button>
							{/each}
							{#if guideGesture}
								<div
									class={guideGesture.axis === 'vertical'
										? 'pointer-events-none absolute top-0 z-35 h-full w-px bg-cyan-200'
										: 'pointer-events-none absolute start-0 z-35 h-px w-full bg-cyan-200'}
									style:left={guideGesture.axis === 'vertical'
										? `${guideGesture.value * editor.zoom}px`
										: undefined}
									style:top={guideGesture.axis === 'horizontal'
										? `${guideGesture.value * editor.zoom}px`
										: undefined}
									aria-hidden="true"
								></div>
							{/if}
						{/if}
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
									if (editor.activeTool === 'eyedropper' && !eyedropperKeyboardCursor) {
										eyedropperPreview = null;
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
						{#if editor.floatingPixelSelection && editor.floatingPixelSelectionBounds}
							{@const floatingBounds = editor.floatingPixelSelectionBounds}
							<div
								class="pointer-events-none absolute z-20 border border-dashed border-[var(--canvas-selection)] shadow-[0_0_0_1px_rgb(0_0_0/0.55)]"
								style:left={`${floatingBounds.x * editor.zoom}px`}
								style:top={`${floatingBounds.y * editor.zoom}px`}
								style:width={`${floatingBounds.width * editor.zoom}px`}
								style:height={`${floatingBounds.height * editor.zoom}px`}
								role="group"
								aria-label={m.image_editor_floating_transform()}
								data-testid="image-editor-floating-transform"
							>
								<button
									type="button"
									class="pointer-events-auto absolute -top-14 left-1/2 size-11 -translate-x-1/2 touch-none rounded-full border border-[var(--canvas-pasteboard)] bg-[var(--canvas-handle)] shadow after:absolute after:top-10 after:left-1/2 after:h-4 after:border-s after:border-[var(--canvas-selection)]"
									aria-label={m.image_editor_rotate_floating_pixels()}
									onpointerdown={(event) => startFloatingTransform(event, 'rotate')}
									onpointermove={moveFloatingTransform}
									onpointerup={finishFloatingTransform}
									onpointercancel={finishFloatingTransform}
									onkeydown={(event) => nudgeFloatingTransform(event, 'rotate')}
								></button>
								{#each [{ handle: 'nw', class: '-top-[22px] -start-[22px] cursor-nwse-resize' }, { handle: 'n', class: '-top-[22px] left-1/2 -translate-x-1/2 cursor-ns-resize' }, { handle: 'ne', class: '-top-[22px] -end-[22px] cursor-nesw-resize' }, { handle: 'e', class: 'top-1/2 -end-[22px] -translate-y-1/2 cursor-ew-resize' }, { handle: 'se', class: '-end-[22px] -bottom-[22px] cursor-nwse-resize' }, { handle: 's', class: '-bottom-[22px] left-1/2 -translate-x-1/2 cursor-ns-resize' }, { handle: 'sw', class: '-bottom-[22px] -start-[22px] cursor-nesw-resize' }, { handle: 'w', class: 'top-1/2 -start-[22px] -translate-y-1/2 cursor-ew-resize' }] as item (item.handle)}
									<button
										type="button"
										class={`pointer-events-auto absolute size-11 touch-none border-0 bg-transparent ${item.class}`}
										aria-label={m.image_editor_resize_floating_pixels({
											handle: item.handle
										})}
										onpointerdown={(event) =>
											startFloatingTransform(event, item.handle as FloatingTransformHandle)}
										onpointermove={moveFloatingTransform}
										onpointerup={finishFloatingTransform}
										onpointercancel={finishFloatingTransform}
										onkeydown={(event) =>
											nudgeFloatingTransform(event, item.handle as FloatingTransformHandle)}
									>
										<span
											class="pointer-events-none absolute top-1/2 left-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-sm border-2 border-[var(--canvas-pasteboard)] bg-[var(--canvas-handle)] shadow"
										></span>
									</button>
								{/each}
							</div>
						{/if}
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

{#if editor.activeTool === 'eyedropper' && eyedropperPreview && stageElement}
	{@const bounds = stageElement.getBoundingClientRect()}
	<EditorColorMagnifier
		image={eyedropperPreview.grid}
		pixelX={Math.floor(eyedropperPreview.grid.width / 2)}
		pixelY={Math.floor(eyedropperPreview.grid.height / 2)}
		clientX={bounds.left + eyedropperPreview.point.x * editor.zoom}
		clientY={bounds.top + eyedropperPreview.point.y * editor.zoom}
		color={eyedropperPreview.alpha === 255
			? eyedropperPreview.color
			: `${eyedropperPreview.color}${eyedropperPreview.alpha.toString(16).padStart(2, '0')}`}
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
