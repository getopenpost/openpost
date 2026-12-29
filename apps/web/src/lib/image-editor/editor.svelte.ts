import { getContext, setContext } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';
import { current, enablePatches, Immer, isDraft, type Patch } from 'immer';
import { m } from '#lib/paraglide/messages.js';
import type { CurveChannel } from '#lib/editor-color-grade/curves.ts';
import {
	blankImageEditorPage,
	cloneImageEditorLayer,
	cloneImageEditorDocument,
	cloneImageEditorPage,
	defaultImageAdjustments,
	defaultTransform,
	estimateImageEditorDocumentBytes,
	isEmptyImageEditorPaintLayer,
	imageEditorID,
	imageEditorLayerRenderOrder
} from './document';
import { defaultLayerEffects, defaultTextCurve, imageEditorMaskRadiusLimit } from './effects';
import { applyImageEditorBrand } from './brand-apply';
import { imageEditorPageDimensions } from './page-dimensions';
import { copyImageEditorPageStyle } from './page-style';
import { swappedPicture, type SwapPicture } from './picture-swap';
import { IMAGE_EDITOR_SCHEMA_VERSION } from './types';
import {
	applyImageEditorCropWindow,
	resetImageEditorCrop,
	type ImageEditorCropWindow,
	fitLibraryPhotoCrop
} from './crop';
import {
	imageEditorCollectiveTransform,
	normalizeImageEditorRotation,
	transformImageEditorCollectiveMember,
	type ImageEditorCollectiveTransformKey
} from './collective-transform';
import { EditorHistory } from '#lib/editor-history.ts';
import { scaleImageEditorText } from './resize';
import {
	editTextWithRuns,
	styleTextRange,
	textRunStyleAt,
	type ImageEditorTextEdit
} from './text-runs';
import {
	rasterPlanIsCurrent,
	rasterResultLayer,
	type ImageEditorRasterPlan,
	type ImageEditorRasterBounds
} from './raster-operations';
import {
	combinePixelMasks,
	contractPixelMask,
	expandPixelMask,
	intersectPixelMasks,
	invertPixelMask,
	pixelMaskBounds,
	pixelMaskTransformAround,
	pixelSpansToMask,
	pixelMaskToSpans,
	strokePixelMask,
	strokePixelMaskRegion,
	subtractPixelMaskRegionFromSpans,
	type PixelMaskRegion,
	smoothSelectionPoints,
	subtractPixelMasks,
	translatePixelMaskRegion,
	translatePixelMask,
	transformPixelMask,
	isPixelTool,
	mergeSelectionIDs,
	type SelectionBounds,
	type SelectionPoint,
	type ImageEditorPixelSelection
} from './selection';
import type {
	ImageEditorDocument,
	ImageEditorDocumentResponse,
	ImageEditorGradientType,
	ImageEditorColorTarget,
	ImageEditorBrandKit,
	ImageEditorBrandTextStyle,
	ImageEditorLayer,
	ImageEditorTextRun,
	ImageEditorImageAdjustments,
	ImageEditorPage,
	ImageEditorPageBackground,
	ImageEditorSelectionMode,
	ImageEditorSaveState,
	ImageEditorTool
} from './types';
import {
	IMAGE_COLOR_GRADE_VERSION,
	defaultEditorColorGradeAdjustments,
	type EditorColorGrade,
	type EditorColorWheels,
	type EditorColorCurves,
	defaultEditorColorWheels
} from '#lib/editor-color-grade/model.ts';

const IMAGE_EDITOR_CONTEXT = Symbol('openpost-image-editor-editor');
const DEFAULT_TEXT_COLOR = '#1c1917';
enablePatches();
const imageEditorImmer = new Immer({ autoFreeze: false });

interface FloatingPixelSelectionState {
	mode: 'promote' | 'cut';
	label: string;
	beforeDocument: ImageEditorDocument;
	originalSelection: ImageEditorPixelSelection;
	selectedLayerIDs: string[];
	selectionAnchorID: string;
	layerIDs: string[];
	beforeContext: ImageEditorHistoryContext;
}

interface ImageEditorHistoryContext {
	activePageID: string;
	selectedLayerIDs: string[];
	selectionAnchorID: string;
	activeTool: ImageEditorTool;
	selectionMode: ImageEditorSelectionMode;
	pixelSelection: ImageEditorPixelSelection | null;
	zoom: number;
	panX: number;
	panY: number;
}

interface ImageAdjustmentGesture {
	beforeDocument: ImageEditorDocument;
	beforeContext: ImageEditorHistoryContext;
	layerIDs: string[];
	key: keyof ImageEditorImageAdjustments;
}

interface PageColorGradeGesture {
	beforeDocument: ImageEditorDocument;
	beforeContext: ImageEditorHistoryContext;
	pageID: string;
	key: keyof EditorColorGrade;
}

interface LayerEffectsGesture {
	beforeDocument: ImageEditorDocument;
	beforeContext: ImageEditorHistoryContext;
	layerID: string;
}

function estimateImageEditorPatchesBytes(patches: readonly Patch[]): number {
	let total = 0;
	for (const patch of patches) {
		total += 32 + patch.path.length * 16;
		const value = patch.value;
		if (value === null || value === undefined) {
			total += 8;
		} else if (Array.isArray(value)) {
			total += value.length * 48;
		} else {
			total += JSON.stringify(value).length * 2;
		}
	}
	return total;
}

const layerMapByArray = new WeakMap<readonly ImageEditorLayer[], Map<string, ImageEditorLayer>>();

function layerLookupFor(layers: readonly ImageEditorLayer[]): Map<string, ImageEditorLayer> {
	let map = layerMapByArray.get(layers);
	if (!map) {
		map = new Map();
		for (const layer of layers) {
			if (!map.has(layer.id)) map.set(layer.id, layer);
		}
		layerMapByArray.set(layers, map);
	}
	return map;
}

function cloneHistoryContext(context: ImageEditorHistoryContext): ImageEditorHistoryContext {
	return {
		...context,
		selectedLayerIDs: [...context.selectedLayerIDs],
		pixelSelection: context.pixelSelection
			? {
					...context.pixelSelection,
					// pixelSelection.data is immutable once created; sharing it avoids copying multi-megabyte masks per edit.
					data: context.pixelSelection.data,
					targetLayerIDs: [...context.pixelSelection.targetLayerIDs]
				}
			: null
	};
}

function layerIsEffectivelyLocked(
	layer: ImageEditorLayer,
	layers: readonly ImageEditorLayer[],
	layerByID?: ReadonlyMap<string, ImageEditorLayer>
): boolean {
	let current: ImageEditorLayer | undefined = layer;
	const visited = new Set<string>();
	let lookup = layerByID;
	while (current) {
		if (current.locked) return true;
		if (!current.parent_id || visited.has(current.parent_id)) break;
		visited.add(current.parent_id);
		lookup ??= layerLookupFor(layers);
		current = lookup.get(current.parent_id);
	}
	return false;
}

function previewImageLayers(
	document: ImageEditorDocument,
	layerIDs: ReadonlySet<string>,
	update: (layer: ImageEditorLayer) => ImageEditorLayer
): ImageEditorDocument {
	let changed = false;
	const pages = document.pages.map((page) => {
		let pageChanged = false;
		let layerByID: Map<string, ImageEditorLayer> | undefined;
		const layers = page.layers.map((layer) => {
			if (!layerIDs.has(layer.id) || !layer.image) return layer;
			if (layer.parent_id && !layerByID) {
				layerByID = new Map();
				for (const candidate of page.layers) {
					if (!layerByID.has(candidate.id)) layerByID.set(candidate.id, candidate);
				}
			}
			if (layerIsEffectivelyLocked(layer, page.layers, layerByID)) return layer;
			pageChanged = true;
			return update(layer);
		});
		if (!pageChanged) return page;
		changed = true;
		return { ...page, layers };
	});
	return changed ? { ...document, pages } : document;
}

function imageColorChangeBytes(
	before: ImageEditorDocument,
	after: ImageEditorDocument,
	layerIDs: readonly string[]
): number {
	const ids = new Set(layerIDs);
	const afterLayers = new Map(
		after.pages.flatMap((page) =>
			page.layers.filter((layer) => ids.has(layer.id)).map((layer) => [layer.id, layer] as const)
		)
	);
	let bytes = 0;
	for (const page of before.pages) {
		for (const layer of page.layers) {
			if (!ids.has(layer.id)) continue;
			const previous = JSON.stringify([layer.image?.color_grade_version, layer.image?.adjustments]);
			const nextLayer = afterLayers.get(layer.id);
			const next = JSON.stringify([
				nextLayer?.image?.color_grade_version,
				nextLayer?.image?.adjustments
			]);
			if (previous !== next) bytes += (previous.length + next.length) * 2;
		}
	}
	return bytes;
}

export interface ImageEditorPartialApplicationResult {
	applied: number;
	skippedLocked: number;
	skippedUnsupported: number;
}

export interface ImageEditorMixedValue<T> {
	value: T | undefined;
	mixed: boolean;
}

type ImageEditorLayerBounds = Pick<ImageEditorLayer['transform'], 'x' | 'y' | 'width' | 'height'>;
type ImageEditorSize = Pick<ImageEditorLayer['transform'], 'width' | 'height'>;

export function imageEditorMixedValue<T>(values: readonly T[]): ImageEditorMixedValue<T> {
	if (values.length === 0) return { value: undefined, mixed: false };
	const first = values[0];
	return {
		value: first,
		mixed: values.some((value) => !Object.is(value, first))
	};
}

export class ImageEditorController {
	private readonly textAppearance?: () => 'standard' | 'over-image';

	constructor(options: { textAppearance?: () => 'standard' | 'over-image' } = {}) {
		this.textAppearance = options.textAppearance;
	}

	private atomicEdits: { estimatedBytes: number } | null = null;
	id = $state('');
	workspaceID = $state('');
	revision = $state(0);
	canEdit = $state(false);
	animationTimeMs = $state(0);
	animationFrameOverrides = $state.raw<Record<string, number>>({});
	/** A text layer the canvas should open for inline typing; the canvas consumes it. */
	textEditRequest = $state.raw<{ id: string } | null>(null);
	document = $state.raw<ImageEditorDocument | null>(null);
	private pageID = $state('');
	private layerIDs = $state.raw<string[]>([]);
	get activePageID(): string {
		return this.pageID;
	}
	set activePageID(value: string) {
		if (value !== this.pageID) {
			this.opacityPreview = null;
			this.textRange = null;
			this.animationTimeMs = 0;
			this.animationFrameOverrides = {};
		}
		this.pageID = value;
	}
	get selectedLayerIDs(): string[] {
		return this.layerIDs;
	}
	set selectedLayerIDs(value: string[]) {
		if (
			value.length !== this.layerIDs.length ||
			value.some((id, index) => id !== this.layerIDs[index])
		) {
			this.textRange = null;
			this.opacityPreview = null;
		}
		this.layerIDs = value;
	}
	textRange = $state.raw<{
		pageID: string;
		layerID: string;
		start: number;
		end: number;
	} | null>(null);
	private tool = $state<ImageEditorTool>('select');
	mediaCropTarget = '';
	get activeTool(): ImageEditorTool {
		return this.tool;
	}
	set activeTool(value: ImageEditorTool) {
		if (value !== 'crop') this.mediaCropTarget = '';
		this.tool = value;
	}
	selectionMode = $state<ImageEditorSelectionMode>('replace');
	magicSelectTolerance = $state(32);
	magicSelectContiguous = $state(true);
	sampleAllLayers = $state(true);
	eyedropperTarget = $state<ImageEditorColorTarget>('foreground');
	pixelSelection = $state.raw<ImageEditorPixelSelection | null>(null);
	floatingPixelSelection = $state.raw<FloatingPixelSelectionState | null>(null);
	paintColor = $state('#f97316');
	gradientEndColor = $state('#7c3aed');
	gradientType = $state<ImageEditorGradientType>('linear');
	gradientReverse = $state(false);
	pencilSize = $state(12);
	pencilRoughness = $state(0);
	pencilSmoothing = $state(0.35);
	pencilPressure = $state(true);
	eraserSize = $state(32);
	magicEraserTolerance = $state(32);
	magicEraserContiguous = $state(true);
	paintOpacity = $state(1);
	bucketTolerance = $state(32);
	bucketContiguous = $state(true);
	saveState = $state<ImageEditorSaveState>('idle');
	saveMessage = $state('');
	zoom = $state(1);
	panX = $state(0);
	panY = $state(0);
	snappingEnabled = $state(true);
	showRulers = $state(false);
	showGuides = $state(true);
	showGrid = $state(false);
	snapToGrid = $state(false);
	gridSize = $state(50);
	leftPanel = $state<'media' | null>('media');
	#backgroundImagePickerActive = $state(false);
	backgroundImagePickerRevision = 0;
	get backgroundImagePickerActive(): boolean {
		return this.#backgroundImagePickerActive;
	}
	set backgroundImagePickerActive(active: boolean) {
		if (active === this.#backgroundImagePickerActive) return;
		this.#backgroundImagePickerActive = active;
		this.backgroundImagePickerRevision += 1;
	}
	/** The picture the Add panel is choosing a replacement for. */
	private replacingID = $state('');
	/** It stands only while that picture stays the one selected layer. */
	get replacing(): ImageEditorLayer | null {
		const [layer, ...others] = this.selectedLayers;
		if (!layer?.image || others.length > 0 || layer.id !== this.replacingID) return null;
		return this.isLayerLocked(layer.id) ? null : layer;
	}
	startReplacing(id: string): void {
		this.backgroundImagePickerActive = false;
		this.replacingID = id;
	}
	stopReplacing(): void {
		this.replacingID = '';
	}
	/** Words are being typed on the canvas. */
	textEditing = $state(false);
	rightPanelVisible = $state(true);
	pagesExpanded = $state(true);
	colorScopeSample = $state.raw<{
		itemId: string;
		source: HTMLCanvasElement | OffscreenCanvas;
		image: ImageData | null;
	} | null>(null);
	colorWorkspaceTool = $state('adjustments');
	colorWorkspaceScope = $state<'layer' | 'page' | null>(null);
	colorCurveChannel = $state<CurveChannel>('master');
	colorComparisonBefore = $state(false);
	colorComparisonPage = $state(false);
	colorComparisonLayerIDs = $state.raw<string[]>([]);
	colorPreviewActive = $state(false);
	effectPreviewActive = $state(false);
	canvasPointerActive = $state(false);
	colorScopesActive = $state(false);
	brandKit = $state.raw<ImageEditorBrandKit | null>(null);
	recentColors = $state.raw<string[]>([]);
	mediaLibraryRevision = $state(0);
	private history = new EditorHistory<ImageEditorDocument, ImageEditorHistoryContext>(
		cloneImageEditorDocument,
		100,
		undefined,
		64 * 1024 * 1024,
		estimateImageEditorDocumentBytes,
		cloneHistoryContext
	);
	private historyRevision = $state(0);
	private changeListeners = new SvelteSet<() => void>();
	private selectionAnchorID = '';
	private viewportWidth = 0;
	private viewportHeight = 0;
	private imageAdjustmentGesture: ImageAdjustmentGesture | null = null;
	private pageColorGradeGesture: PageColorGradeGesture | null = null;
	private layerEffectsGesture: LayerEffectsGesture | null = null;

	get activePageDimensions(): { width: number; height: number } {
		return this.document && this.activePage
			? imageEditorPageDimensions(this.document, this.activePage)
			: { width: 1, height: 1 };
	}

	get activePage(): ImageEditorPage | null {
		return this.document?.pages.find((page) => page.id === this.activePageID) ?? null;
	}

	refreshMediaLibrary(): void {
		this.mediaLibraryRevision += 1;
	}

	addGuide(axis: 'horizontal' | 'vertical', value: number): void {
		const page = this.activePage;
		if (!page || !this.document) return;
		const limit =
			axis === 'horizontal' ? this.activePageDimensions.height : this.activePageDimensions.width;
		const next = Math.max(0, Math.min(limit, value));
		this.mutate(m.image_editor_add_guide(), (document) => {
			const target = document.pages.find((candidate) => candidate.id === this.activePageID);
			if (!target) return;
			target.guides ??= { horizontal: [], vertical: [] };
			if (target.guides[axis].length >= 100) return;
			target.guides[axis].push(next);
		});
	}

	updateGuide(axis: 'horizontal' | 'vertical', index: number, value: number): void {
		if (!this.document) return;
		const limit =
			axis === 'horizontal' ? this.activePageDimensions.height : this.activePageDimensions.width;
		this.mutate(
			m.image_editor_move_guide(),
			(document) => {
				const guides = document.pages.find((page) => page.id === this.activePageID)?.guides;
				if (!guides || index < 0 || index >= guides[axis].length) return;
				guides[axis][index] = Math.max(0, Math.min(limit, value));
			},
			`guide-${this.activePageID}-${axis}-${index}`
		);
	}

	removeGuide(axis: 'horizontal' | 'vertical', index: number): void {
		this.mutate(m.image_editor_remove_guide(), (document) => {
			const guides = document.pages.find((page) => page.id === this.activePageID)?.guides;
			if (!guides || index < 0 || index >= guides[axis].length) return;
			guides[axis].splice(index, 1);
		});
	}

	clearGuides(): void {
		this.mutate(m.image_editor_clear_guides(), (document) => {
			const page = document.pages.find((candidate) => candidate.id === this.activePageID);
			if (!page) return;
			page.guides = { horizontal: [], vertical: [] };
		});
	}

	get selectedLayers(): ImageEditorLayer[] {
		const selected = new SvelteSet(this.selectedLayerIDs);
		return this.activePage?.layers.filter((layer) => selected.has(layer.id)) ?? [];
	}

	get selectedTransform(): ImageEditorLayer['transform'] | null {
		const roots = this.selectedRootLayers();
		const layers = this.activePage?.layers ?? [];
		const editableRoots = roots.filter((layer) => !layerIsEffectivelyLocked(layer, layers));
		const transformRoots = editableRoots.length > 0 ? editableRoots : roots;
		if (transformRoots.length === 1) return transformRoots[0].transform;
		return imageEditorCollectiveTransform(transformRoots.map((layer) => layer.transform));
	}

	get canUndo(): boolean {
		return (
			Boolean(this.floatingPixelSelection) ||
			this.colorPreviewActive ||
			this.effectPreviewActive ||
			(this.historyRevision >= 0 && this.history.canUndo)
		);
	}

	get canRedo(): boolean {
		return !this.floatingPixelSelection && this.historyRevision >= 0 && this.history.canRedo;
	}

	get undoLabel(): string {
		return this.floatingPixelSelection?.label ?? this.history.undoLabel;
	}

	get redoLabel(): string {
		return this.history.redoLabel;
	}

	get floatingPixelSelectionBounds(): {
		x: number;
		y: number;
		width: number;
		height: number;
	} | null {
		const selection = this.pixelSelection;
		return selection ? pixelMaskBounds(selection.data, selection.width, selection.height) : null;
	}

	load(response: ImageEditorDocumentResponse): void {
		this.animationTimeMs = 0;
		this.animationFrameOverrides = {};
		this.imageAdjustmentGesture = null;
		this.pageColorGradeGesture = null;
		this.layerEffectsGesture = null;
		this.colorPreviewActive = false;
		this.effectPreviewActive = false;
		this.canvasPointerActive = false;
		this.id = response.id;
		this.workspaceID = response.workspace_id;
		this.revision = response.revision;
		this.canEdit = response.can_edit;
		this.document = cloneImageEditorDocument(response.document);
		if (this.document.schema_version === 1)
			this.document.schema_version = IMAGE_EDITOR_SCHEMA_VERSION;
		this.activePageID = response.document.pages[0]?.id ?? '';
		this.selectedLayerIDs = [];
		this.textRange = null;
		this.pixelSelection = null;
		this.floatingPixelSelection = null;
		this.selectionAnchorID = '';
		this.saveState = 'saved';
		this.saveMessage = m.image_editor_saved();
		this.history.clear();
		this.historyRevision++;
	}

	replaceFromServer(response: ImageEditorDocumentResponse): void {
		const pageID = this.activePageID;
		this.load(response);
		if (response.document.pages.some((page) => page.id === pageID)) this.activePageID = pageID;
	}

	onChange(listener: () => void): () => void {
		this.changeListeners.add(listener);
		return () => this.changeListeners.delete(listener);
	}

	private emitChange(): void {
		this.saveState = 'idle';
		this.saveMessage = m.common_unsaved_changes();
		for (const listener of this.changeListeners) listener();
	}

	mutate(
		label: string,
		mutation: (document: ImageEditorDocument) => void,
		coalesceKey?: string
	): void {
		if (!this.document || !this.canEdit) return;
		if (this.imageAdjustmentGesture) this.commitImageAdjustmentGesture();
		if (this.pageColorGradeGesture) this.commitPageColorGradeGesture();
		if (this.layerEffectsGesture) this.commitLayerEffectsGesture();
		if (this.floatingPixelSelection) this.commitFloatingPixelSelection();
		const context = this.atomicEdits ? undefined : this.historyContext();
		if (context) this.history.updateCurrentContext(context);
		const before = this.document;
		const [next, patches, inversePatches] = imageEditorImmer.produceWithPatches(before, (draft) => {
			mutation(draft);
		});
		if (patches.length === 0) return;
		const patchBytes =
			estimateImageEditorPatchesBytes(patches) + estimateImageEditorPatchesBytes(inversePatches);
		if (this.atomicEdits) {
			this.atomicEdits.estimatedBytes += patchBytes;
			this.document = next;
			return;
		}
		this.history.checkpointShared(label, before, next, patchBytes, coalesceKey, context, context);
		this.document = next;
		this.historyRevision++;
		this.emitChange();
	}

	/** Apply controller actions as one visible and undoable document change. */
	runAtomicEdits<T>(label: string, action: () => T): T {
		if (
			!this.document ||
			!this.canEdit ||
			this.atomicEdits ||
			this.imageAdjustmentGesture ||
			this.pageColorGradeGesture ||
			this.layerEffectsGesture ||
			this.floatingPixelSelection
		)
			throw new Error('Finish the current image edit before applying an agent batch');
		const before = this.document;
		const beforeContext = this.historyContext();
		const beforeTextRange = this.textRange;
		this.history.updateCurrentContext(beforeContext);
		this.atomicEdits = { estimatedBytes: 0 };
		try {
			const result = action();
			const after = this.document;
			if (after !== before && after) {
				this.history.checkpointShared(
					label,
					before,
					after,
					this.atomicEdits.estimatedBytes,
					undefined,
					beforeContext,
					this.historyContext()
				);
				this.historyRevision++;
				this.emitChange();
			}
			return result;
		} catch (error) {
			this.document = before;
			this.restoreHistoryContext(beforeContext);
			this.textRange = beforeTextRange;
			throw error;
		} finally {
			this.atomicEdits = null;
		}
	}

	beginImageAdjustmentGesture(
		layerIDs: readonly string[],
		key: keyof ImageEditorImageAdjustments
	): void {
		if (!this.document || !this.canEdit || this.imageAdjustmentGesture) return;
		if (this.pageColorGradeGesture) this.commitPageColorGradeGesture();
		if (this.layerEffectsGesture) this.commitLayerEffectsGesture();
		this.imageAdjustmentGesture = {
			beforeDocument: this.document,
			beforeContext: this.historyContext(),
			layerIDs: [...new Set(layerIDs)],
			key
		};
		this.colorPreviewActive = true;
	}

	previewImageAdjustment<K extends keyof ImageEditorImageAdjustments>(
		layerIDs: readonly string[],
		key: K,
		value: ImageEditorImageAdjustments[K]
	): void {
		if (!this.document || !this.canEdit) return;
		this.beginImageAdjustmentGesture(layerIDs, key);
		const targetIDs = new Set(this.imageAdjustmentGesture?.layerIDs ?? layerIDs);
		this.document = previewImageLayers(this.document, targetIDs, (layer) => ({
			...layer,
			image: {
				...layer.image!,
				color_grade_version: IMAGE_COLOR_GRADE_VERSION,
				adjustments: { ...layer.image!.adjustments, [key]: value }
			}
		}));
		this.historyRevision++;
	}

	previewImageColorTools(
		layerIDs: readonly string[],
		key: 'wheels' | 'curves',
		updates: Partial<EditorColorWheels> | EditorColorCurves
	): void {
		if (!this.document || !this.canEdit) return;
		this.beginImageAdjustmentGesture(layerIDs, key);
		const ids = new Set(this.imageAdjustmentGesture?.layerIDs ?? layerIDs);
		this.document = previewImageLayers(this.document, ids, (layer) => ({
			...layer,
			image: {
				...layer.image!,
				color_grade_version: IMAGE_COLOR_GRADE_VERSION,
				adjustments: {
					...layer.image!.adjustments,
					[key]:
						key === 'wheels'
							? {
									...defaultEditorColorWheels(),
									...layer.image!.adjustments.wheels,
									...updates
								}
							: { ...layer.image!.adjustments.curves, ...updates }
				}
			}
		}));
		this.historyRevision++;
	}

	commitImageAdjustmentGesture(): void {
		const gesture = this.imageAdjustmentGesture;
		if (!gesture || !this.document) return;
		this.imageAdjustmentGesture = null;
		this.colorPreviewActive = false;
		const changedBytes = imageColorChangeBytes(
			gesture.beforeDocument,
			this.document,
			gesture.layerIDs
		);
		if (!changedBytes) return;
		this.history.checkpointShared(
			'Change image color',
			gesture.beforeDocument,
			this.document,
			changedBytes,
			undefined,
			gesture.beforeContext,
			this.historyContext()
		);
		this.historyRevision++;
		this.emitChange();
	}

	cancelImageAdjustmentGesture(): void {
		const gesture = this.imageAdjustmentGesture;
		if (!gesture) return;
		this.imageAdjustmentGesture = null;
		this.colorPreviewActive = false;
		this.document = gesture.beforeDocument;
		this.restoreHistoryContext(gesture.beforeContext);
		this.historyRevision++;
	}

	beginPageColorGradeGesture(pageID: string, key: keyof EditorColorGrade): void {
		if (!this.document || !this.canEdit || this.pageColorGradeGesture) return;
		if (this.imageAdjustmentGesture) this.commitImageAdjustmentGesture();
		if (this.layerEffectsGesture) this.commitLayerEffectsGesture();
		this.pageColorGradeGesture = {
			beforeDocument: this.document,
			beforeContext: this.historyContext(),
			pageID,
			key
		};
		this.colorPreviewActive = true;
	}

	previewPageColorGrade<K extends keyof EditorColorGrade>(
		pageID: string,
		key: K,
		value: EditorColorGrade[K]
	): void {
		if (!this.document || !this.canEdit) return;
		this.beginPageColorGradeGesture(pageID, key);
		const gesture = this.pageColorGradeGesture;
		if (!gesture) return;
		let changed = false;
		const pages = this.document.pages.map((page) => {
			if (page.id !== gesture.pageID) return page;
			changed = true;
			return {
				...page,
				color_grade_version: IMAGE_COLOR_GRADE_VERSION,
				color_grade: {
					...defaultEditorColorGradeAdjustments(),
					...page.color_grade,
					[gesture.key]: value
				}
			};
		});
		if (!changed) return;
		this.document = { ...this.document, pages };
		this.historyRevision++;
	}

	commitPageColorGradeGesture(): void {
		const gesture = this.pageColorGradeGesture;
		if (!gesture || !this.document) return;
		this.pageColorGradeGesture = null;
		this.colorPreviewActive = false;
		const beforePage = gesture.beforeDocument.pages.find((page) => page.id === gesture.pageID);
		const afterPage = this.document.pages.find((page) => page.id === gesture.pageID);
		const beforeColor = JSON.stringify([beforePage?.color_grade_version, beforePage?.color_grade]);
		const afterColor = JSON.stringify([afterPage?.color_grade_version, afterPage?.color_grade]);
		if (beforeColor === afterColor) return;
		this.history.checkpointShared(
			'Change page color',
			gesture.beforeDocument,
			this.document,
			(beforeColor.length + afterColor.length) * 2,
			undefined,
			gesture.beforeContext,
			this.historyContext()
		);
		this.historyRevision++;
		this.emitChange();
	}

	cancelPageColorGradeGesture(): void {
		const gesture = this.pageColorGradeGesture;
		if (!gesture) return;
		this.pageColorGradeGesture = null;
		this.colorPreviewActive = false;
		this.document = gesture.beforeDocument;
		this.restoreHistoryContext(gesture.beforeContext);
		this.historyRevision++;
	}

	beginLayerEffectsGesture(layerID: string): void {
		if (!this.document || !this.canEdit || this.isLayerLocked(layerID)) return;
		if (this.layerEffectsGesture?.layerID === layerID) return;
		if (this.layerEffectsGesture) this.commitLayerEffectsGesture();
		if (this.imageAdjustmentGesture) this.commitImageAdjustmentGesture();
		if (this.pageColorGradeGesture) this.commitPageColorGradeGesture();
		this.layerEffectsGesture = {
			beforeDocument: this.document,
			beforeContext: this.historyContext(),
			layerID
		};
		this.effectPreviewActive = true;
	}

	previewLayerEffects(
		layerID: string,
		updates: Pick<Partial<ImageEditorLayer>, 'effects' | 'mask'>
	): void {
		if (!this.document || !this.canEdit || this.isLayerLocked(layerID)) return;
		if (updates.mask && !Number.isFinite(updates.mask.radius)) return;
		this.beginLayerEffectsGesture(layerID);
		const gesture = this.layerEffectsGesture;
		if (!gesture) return;
		let changed = false;
		const pages = this.document.pages.map((page) => {
			if (page.id !== this.activePageID) return page;
			let pageChanged = false;
			const layers = page.layers.map((layer) => {
				if (layer.id !== gesture.layerID) return layer;
				pageChanged = true;
				const next: ImageEditorLayer = { ...layer };
				if ('effects' in updates) next.effects = updates.effects;
				if (updates.mask) {
					next.mask = {
						...updates.mask,
						radius: Math.max(
							0,
							Math.min(updates.mask.radius, imageEditorMaskRadiusLimit(layer.transform))
						)
					};
				} else if ('mask' in updates) {
					next.mask = updates.mask;
				}
				return next;
			});
			if (!pageChanged) return page;
			changed = true;
			return { ...page, layers };
		});
		if (!changed) return;
		this.document = { ...this.document, pages };
		this.historyRevision++;
	}

	commitLayerEffectsGesture(): void {
		const gesture = this.layerEffectsGesture;
		if (!gesture || !this.document) return;
		this.layerEffectsGesture = null;
		this.effectPreviewActive = false;
		if (gesture.beforeDocument === this.document) return;
		const beforeLayer = gesture.beforeDocument.pages
			.find((page) => page.id === gesture.beforeContext.activePageID)
			?.layers.find((layer) => layer.id === gesture.layerID);
		const afterLayer = this.document.pages
			.find((page) => page.id === gesture.beforeContext.activePageID)
			?.layers.find((layer) => layer.id === gesture.layerID);
		const beforeSerialized = JSON.stringify([beforeLayer?.effects, beforeLayer?.mask]);
		const afterSerialized = JSON.stringify([afterLayer?.effects, afterLayer?.mask]);
		if (beforeSerialized === afterSerialized) return;
		this.history.checkpointShared(
			'Change layer',
			gesture.beforeDocument,
			this.document,
			(beforeSerialized.length + afterSerialized.length) * 2,
			undefined,
			gesture.beforeContext,
			this.historyContext()
		);
		this.historyRevision++;
		this.emitChange();
	}

	cancelLayerEffectsGesture(): void {
		const gesture = this.layerEffectsGesture;
		if (!gesture) return;
		this.layerEffectsGesture = null;
		this.effectPreviewActive = false;
		this.document = gesture.beforeDocument;
		this.restoreHistoryContext(gesture.beforeContext);
		this.historyRevision++;
	}

	undo(): void {
		if (!this.canEdit) return;
		this.commitImageAdjustmentGesture();
		this.commitPageColorGradeGesture();
		this.commitLayerEffectsGesture();
		if (this.floatingPixelSelection) {
			this.cancelFloatingPixelSelection();
			return;
		}
		if (!this.document || !this.canUndo || !this.canEdit) return;
		this.history.updateCurrentContext(this.historyContext());
		this.document = this.history.undo(this.document);
		this.historyRevision++;
		const context = this.history.restoredContext;
		if (context) this.restoreHistoryContext(context);
		else this.reconcileSelection();
		this.emitChange();
	}

	redo(): void {
		if (!this.canEdit) return;
		this.commitImageAdjustmentGesture();
		this.commitPageColorGradeGesture();
		this.commitLayerEffectsGesture();
		if (this.floatingPixelSelection) return;
		if (!this.document || !this.canRedo || !this.canEdit) return;
		this.document = this.history.redo(this.document);
		this.historyRevision++;
		const context = this.history.restoredContext;
		if (context) this.restoreHistoryContext(context);
		else this.reconcileSelection();
		this.emitChange();
	}

	selectLayer(id: string, mode: boolean | 'replace' | 'toggle' | 'range' = 'replace'): void {
		if (!id) {
			this.selectedLayerIDs = [];
			this.selectionAnchorID = '';
			return;
		}
		const selectionMode = mode === true ? 'toggle' : mode === false ? 'replace' : mode;
		if (selectionMode === 'range' && this.selectionAnchorID) {
			const order = this.layerSelectionOrder();
			const anchorIndex = order.indexOf(this.selectionAnchorID);
			const targetIndex = order.indexOf(id);
			if (anchorIndex >= 0 && targetIndex >= 0) {
				const start = Math.min(anchorIndex, targetIndex);
				const end = Math.max(anchorIndex, targetIndex);
				this.selectedLayerIDs = order.slice(start, end + 1);
				return;
			}
		}
		if (selectionMode === 'toggle') {
			this.selectedLayerIDs = this.selectedLayerIDs.includes(id)
				? this.selectedLayerIDs.filter((item) => item !== id)
				: [...this.selectedLayerIDs, id];
		} else {
			this.selectedLayerIDs = [id];
		}
		this.selectionAnchorID = id;
	}

	applyLayerSelection(ids: string[], mode: ImageEditorSelectionMode = 'replace'): void {
		const available = new SvelteSet(this.activePage?.layers.map((layer) => layer.id) ?? []);
		const candidates = ids.filter((id) => available.has(id));
		this.selectedLayerIDs = mergeSelectionIDs(this.selectedLayerIDs, candidates, mode);
		this.selectionAnchorID = this.selectedLayerIDs.at(-1) ?? '';
	}

	applyPixelSelection(
		data: Uint8Array,
		targetLayerIDs: string[],
		mode: ImageEditorSelectionMode = 'replace'
	): void {
		if (!this.document) return;
		if (this.floatingPixelSelection) this.commitFloatingPixelSelection();
		const current =
			this.pixelSelection?.width === this.activePageDimensions.width &&
			this.pixelSelection.height === this.activePageDimensions.height
				? this.pixelSelection.data
				: null;
		const combined = combinePixelMasks(current, data, mode);
		this.pixelSelection = pixelMaskBounds(
			combined,
			this.activePageDimensions.width,
			this.activePageDimensions.height
		)
			? {
					width: this.activePageDimensions.width,
					height: this.activePageDimensions.height,
					data: combined,
					targetLayerIDs: [
						...new SvelteSet([
							...(mode !== 'replace' && current ? (this.pixelSelection?.targetLayerIDs ?? []) : []),
							...targetLayerIDs
						])
					]
				}
			: null;
	}

	clearPixelSelection(): void {
		if (this.floatingPixelSelection) this.commitFloatingPixelSelection();
		this.pixelSelection = null;
	}

	refinePixelSelection(operation: 'expand' | 'contract' | 'invert', amount = 1): boolean {
		const selection = this.pixelSelection;
		if (!selection || this.floatingPixelSelection) return false;
		const data =
			operation === 'invert'
				? invertPixelMask(selection.data)
				: operation === 'expand'
					? expandPixelMask(selection.data, selection.width, selection.height, amount)
					: contractPixelMask(selection.data, selection.width, selection.height, amount);
		this.pixelSelection = pixelMaskBounds(data, selection.width, selection.height)
			? { ...selection, data }
			: null;
		return true;
	}

	beginFloatingPixelSelection(
		mode: 'promote' | 'cut',
		projections: Array<{
			id: string;
			width: number;
			height: number;
			data: Uint8Array;
		}>
	): boolean {
		if (
			!this.document ||
			!this.pixelSelection ||
			projections.length === 0 ||
			projections.every((projection) => this.isLayerLocked(projection.id))
		)
			return false;
		if (this.floatingPixelSelection) this.commitFloatingPixelSelection();
		const beforeDocument = cloneImageEditorDocument(this.document);
		const nextDocument = cloneImageEditorDocument(this.document);
		const label =
			mode === 'promote' ? m.image_editor_promote_pixels() : m.image_editor_cut_pixels();
		const layerIDs = this.applyPixelSelectionContent(nextDocument, mode, projections);
		if (layerIDs.length === 0) return false;
		this.floatingPixelSelection = {
			mode,
			label,
			beforeDocument,
			originalSelection: {
				...this.pixelSelection,
				data: this.pixelSelection.data.slice(),
				targetLayerIDs: [...this.pixelSelection.targetLayerIDs]
			},
			selectedLayerIDs: [...this.selectedLayerIDs],
			selectionAnchorID: this.selectionAnchorID,
			layerIDs,
			beforeContext: this.historyContext()
		};
		this.document = nextDocument;
		this.selectedLayerIDs = layerIDs;
		this.selectionAnchorID = layerIDs.at(-1) ?? '';
		this.historyRevision++;
		this.emitChange();
		return true;
	}

	extractPixelSelectionLayers(
		projections: Array<{
			id: string;
			width: number;
			height: number;
			data: Uint8Array;
		}>
	): ImageEditorLayer[] {
		if (!this.document || !this.pixelSelection || projections.length === 0) return [];
		const document = cloneImageEditorDocument(this.document);
		const layerIDs = new Set(this.applyPixelSelectionContent(document, 'promote', projections));
		return (
			document.pages
				.find((page) => page.id === this.activePageID)
				?.layers.filter((layer) => layerIDs.has(layer.id))
				.map((layer) => structuredClone(layer)) ?? []
		);
	}

	translateFloatingPixelSelection(deltaX: number, deltaY: number): void {
		const floating = this.floatingPixelSelection;
		const selection = this.pixelSelection;
		if (!floating || !selection || !this.document) return;
		const bounds = pixelMaskBounds(selection.data, selection.width, selection.height);
		if (!bounds) return;
		const offsetX = Math.round(
			Math.max(-bounds.x, Math.min(selection.width - bounds.x - bounds.width, deltaX))
		);
		const offsetY = Math.round(
			Math.max(-bounds.y, Math.min(selection.height - bounds.y - bounds.height, deltaY))
		);
		if (!offsetX && !offsetY) return;
		const floatingIDs = new Set(floating.layerIDs);
		const nextDocument = imageEditorImmer.produce(this.document, (draft) => {
			const page = draft.pages.find((candidate) => candidate.id === this.activePageID);
			if (!page) return;
			for (const layer of page.layers) {
				if (!floatingIDs.has(layer.id)) continue;
				layer.transform.x += offsetX;
				layer.transform.y += offsetY;
			}
			this.recalculateAllGroupBounds(page);
		});
		if (nextDocument === this.document) return;
		this.document = nextDocument;
		this.pixelSelection = {
			...selection,
			data: translatePixelMask(selection.data, selection.width, selection.height, offsetX, offsetY)
		};
	}

	finishFloatingPixelSelectionMove(): void {
		if (!this.floatingPixelSelection) return;
		this.emitChange();
	}

	transformFloatingPixelSelection(
		center: { x: number; y: number },
		scaleX: number,
		scaleY: number,
		rotationDegrees = 0
	): boolean {
		const floating = this.floatingPixelSelection;
		const selection = this.pixelSelection;
		if (!floating || !selection || !this.document) return false;
		const safeScaleX = Math.max(0.02, Math.min(50, scaleX));
		const safeScaleY = Math.max(0.02, Math.min(50, scaleY));
		const transform = pixelMaskTransformAround(center, safeScaleX, safeScaleY, rotationDegrees);
		const floatingIDs = new Set(floating.layerIDs);
		let foundPage = false;
		const nextDocument = imageEditorImmer.produce(this.document, (draft) => {
			const page = draft.pages.find((candidate) => candidate.id === this.activePageID);
			if (!page) return;
			foundPage = true;
			for (const layer of page.layers) {
				if (!floatingIDs.has(layer.id)) continue;
				const x = layer.transform.x;
				const y = layer.transform.y;
				layer.transform.x = transform.a * x + transform.c * y + transform.e;
				layer.transform.y = transform.b * x + transform.d * y + transform.f;
				layer.transform.width = Math.max(1, layer.transform.width * safeScaleX);
				layer.transform.height = Math.max(1, layer.transform.height * safeScaleY);
				layer.transform.rotation = normalizeImageEditorRotation(
					layer.transform.rotation + rotationDegrees
				);
			}
			this.recalculateAllGroupBounds(page);
		});
		if (!foundPage) return false;
		this.document = nextDocument;
		this.pixelSelection = {
			...selection,
			data: transformPixelMask(selection.data, selection.width, selection.height, transform)
		};
		this.historyRevision++;
		return true;
	}

	duplicateFloatingPixelSelection(offset = 10): boolean {
		const floating = this.floatingPixelSelection;
		const selection = this.pixelSelection;
		if (!floating || !selection || !this.document) return false;
		const nextDocument = cloneImageEditorDocument(this.document);
		const page = nextDocument.pages.find((candidate) => candidate.id === this.activePageID);
		if (!page) return false;
		const duplicateIDs: string[] = [];
		for (const id of floating.layerIDs) {
			const index = page.layers.findIndex((layer) => layer.id === id);
			const source = page.layers[index];
			if (!source) continue;
			const duplicate = cloneImageEditorLayer(
				source,
				m.image_editor_layer_copy_name({ name: source.name })
			);
			duplicate.transform.x += offset;
			duplicate.transform.y += offset;
			page.layers.splice(index + 1, 0, duplicate);
			duplicateIDs.push(duplicate.id);
		}
		if (duplicateIDs.length === 0) return false;
		this.document = nextDocument;
		this.pixelSelection = {
			...selection,
			data: translatePixelMask(selection.data, selection.width, selection.height, offset, offset),
			targetLayerIDs: duplicateIDs
		};
		this.floatingPixelSelection = { ...floating, layerIDs: duplicateIDs };
		this.selectedLayerIDs = duplicateIDs;
		this.selectionAnchorID = duplicateIDs.at(-1) ?? '';
		this.historyRevision++;
		this.emitChange();
		return true;
	}

	commitFloatingPixelSelection(): boolean {
		const floating = this.floatingPixelSelection;
		if (!floating || !this.document) return false;
		this.floatingPixelSelection = null;
		this.pixelSelection = null;
		const afterContext = this.historyContext();
		this.history.updateCurrentContext(floating.beforeContext);
		this.history.checkpoint(
			floating.label,
			floating.beforeDocument,
			this.document,
			undefined,
			floating.beforeContext,
			afterContext
		);
		this.historyRevision++;
		this.emitChange();
		return true;
	}

	cancelFloatingPixelSelection(): boolean {
		const floating = this.floatingPixelSelection;
		if (!floating) return false;
		this.document = cloneImageEditorDocument(floating.beforeDocument);
		this.pixelSelection = {
			...floating.originalSelection,
			data: floating.originalSelection.data.slice(),
			targetLayerIDs: [...floating.originalSelection.targetLayerIDs]
		};
		this.selectedLayerIDs = [...floating.selectedLayerIDs];
		this.selectionAnchorID = floating.selectionAnchorID;
		this.floatingPixelSelection = null;
		this.restoreHistoryContext(floating.beforeContext);
		this.historyRevision++;
		this.emitChange();
		return true;
	}

	deleteFloatingPixelSelection(): boolean {
		const floating = this.floatingPixelSelection;
		if (!floating || !this.document) return false;
		const nextDocument = cloneImageEditorDocument(this.document);
		const page = nextDocument.pages.find((candidate) => candidate.id === this.activePageID);
		if (!page) return false;
		const floatingIDs = new Set(floating.layerIDs);
		page.layers = page.layers.filter((layer) => !floatingIDs.has(layer.id));
		this.recalculateAllGroupBounds(page);
		this.document = nextDocument;
		this.floatingPixelSelection = null;
		this.pixelSelection = null;
		this.selectedLayerIDs = [...floating.selectedLayerIDs];
		this.selectionAnchorID = floating.selectionAnchorID;
		this.history.checkpoint(
			m.image_editor_delete_pixels(),
			floating.beforeDocument,
			nextDocument,
			undefined,
			floating.beforeContext,
			this.historyContext()
		);
		this.historyRevision++;
		this.emitChange();
		return true;
	}

	commitPixelSelectionContent(
		mode: 'promote' | 'cut' | 'delete',
		projections: Array<{
			id: string;
			width: number;
			height: number;
			data: Uint8Array;
		}>
	): boolean {
		if (
			!this.document ||
			!this.pixelSelection ||
			projections.length === 0 ||
			projections.every((projection) => this.isLayerLocked(projection.id))
		)
			return false;
		if (this.floatingPixelSelection) this.commitFloatingPixelSelection();
		const before = this.document;
		let promotedIDs: string[] = [];
		this.mutate(
			mode === 'promote'
				? m.image_editor_promote_pixels()
				: mode === 'cut'
					? m.image_editor_cut_pixels()
					: m.image_editor_delete_pixels(),
			(document) => (promotedIDs = this.applyPixelSelectionContent(document, mode, projections))
		);
		if (this.document === before) return false;
		this.pixelSelection = null;
		if (promotedIDs.length > 0) {
			this.selectedLayerIDs = promotedIDs;
			this.selectionAnchorID = promotedIDs.at(-1) ?? '';
		}
		return true;
	}

	private applyPixelSelectionContent(
		document: ImageEditorDocument,
		mode: 'promote' | 'cut' | 'delete',
		projections: Array<{
			id: string;
			width: number;
			height: number;
			data: Uint8Array;
		}>
	): string[] {
		const page = document.pages.find((candidate) => candidate.id === this.activePageID);
		if (!page) return [];
		const promotedIDs: string[] = [];
		for (const projection of projections) {
			const targetIndex = page.layers.findIndex((layer) => layer.id === projection.id);
			const target = page.layers[targetIndex];
			if (
				!target ||
				layerIsEffectivelyLocked(target, page.layers) ||
				!['image', 'paint'].includes(target.type)
			)
				continue;
			let selected = projection.data;
			if (target.paint) {
				const paint = pixelSpansToMask(target.paint.spans, projection.width, projection.height);
				selected = intersectPixelMasks(selected, paint);
			} else if (target.erase_mask) {
				let erased = pixelSpansToMask(target.erase_mask.spans, projection.width, projection.height);
				for (const stroke of target.erase_mask.strokes) {
					erased = combinePixelMasks(
						erased,
						strokePixelMask(projection.width, projection.height, stroke.points, stroke.size),
						'add'
					);
				}
				selected = subtractPixelMasks(selected, erased);
			}
			if (!pixelMaskBounds(selected, projection.width, projection.height)) continue;

			if (mode === 'promote' || mode === 'cut') {
				const sourceLayer = isDraft(target) ? current(target) : target;
				const copy = cloneImageEditorLayer(
					sourceLayer,
					m.image_editor_selection_layer_name({ name: target.name })
				);
				copy.transform = structuredClone(sourceLayer.transform);
				if (copy.paint) {
					copy.paint.spans = pixelMaskToSpans(selected, projection.width, projection.height);
					copy.erase_mask = undefined;
				} else if (copy.image) {
					const all = new Uint8Array(projection.width * projection.height);
					all.fill(1);
					copy.erase_mask = {
						source_width: projection.width,
						source_height: projection.height,
						strokes: [],
						spans: pixelMaskToSpans(
							subtractPixelMasks(all, selected),
							projection.width,
							projection.height
						)
					};
				}
				page.layers.splice(targetIndex + 1, 0, copy);
				promotedIDs.push(copy.id);
			}

			if (mode === 'cut' || mode === 'delete') {
				if (target.paint) {
					const paint = pixelSpansToMask(target.paint.spans, projection.width, projection.height);
					target.paint.spans = pixelMaskToSpans(
						subtractPixelMasks(paint, selected),
						projection.width,
						projection.height
					);
				} else {
					const eraseMask =
						target.erase_mask?.source_width === projection.width &&
						target.erase_mask.source_height === projection.height
							? target.erase_mask
							: {
									source_width: projection.width,
									source_height: projection.height,
									strokes: [],
									spans: []
								};
					target.erase_mask = {
						...eraseMask,
						spans: [
							...eraseMask.spans,
							...pixelMaskToSpans(selected, projection.width, projection.height)
						]
					};
				}
			}
		}
		this.recalculateAllGroupBounds(page);
		return promotedIDs;
	}

	movePixelSelection(
		data: Uint8Array,
		deltaX: number,
		deltaY: number,
		bounds?: SelectionBounds | null
	): void {
		if (!this.pixelSelection) return;
		const translated = translatePixelMaskRegion(
			data,
			this.pixelSelection.width,
			this.pixelSelection.height,
			bounds === undefined
				? pixelMaskBounds(data, this.pixelSelection.width, this.pixelSelection.height)
				: bounds,
			deltaX,
			deltaY
		);
		this.pixelSelection = translated.bounds
			? { ...this.pixelSelection, data: translated.data }
			: null;
	}

	selectAll(): void {
		if (this.document && isPixelTool(this.activeTool)) {
			const mask = new Uint8Array(
				this.activePageDimensions.width * this.activePageDimensions.height
			);
			mask.fill(1);
			this.applyPixelSelection(mask, this.selectedLayerIDs.slice(-1), 'replace');
			return;
		}
		this.selectedLayerIDs = this.layerSelectionOrder().filter((id) => !this.isLayerLocked(id));
		this.selectionAnchorID = this.selectedLayerIDs.at(-1) ?? '';
	}

	/**
	 * Adds a text layer and returns its ID. `at` places the text box's top-start corner at a
	 * page point (the Text tool's click); `color` overrides the default when the caller sampled
	 * the pixels under the insertion point.
	 */
	addText(
		content: string = m.image_editor_new_text(),
		options: { at?: SelectionPoint; color?: string; edit?: boolean } = {}
	): string {
		if (!this.document) return '';
		const overImage = this.textAppearance?.() === 'over-image';
		const page = this.activePageDimensions;
		// Placed by hand, a line keeps to a readable length; on its own it takes the middle.
		const width = options.at ? Math.min(600, page.width * 0.7) : page.width * 0.7;
		const height = Math.max(96, page.height * 0.12);
		const fontSize = Math.max(32, Math.round(page.width / 12));
		const at = options.at
			? {
					x: Math.max(0, Math.min(page.width - width, options.at.x)),
					// Put the first line's middle under the pointer, like a text caret.
					y: Math.max(0, Math.min(page.height - height, options.at.y - fontSize * 0.55))
				}
			: { x: (page.width - width) / 2, y: page.height * 0.42 };
		const color = options.color ?? (overImage ? '#ffffff' : DEFAULT_TEXT_COLOR);
		const layer: ImageEditorLayer = {
			id: imageEditorID('layer'),
			type: 'text',
			name: imageEditorTextLayerName(content) || content,
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(width, height, at.x, at.y),
			text: {
				text: content,
				font_family: 'Geist Variable',
				font_weight: 700,
				font_style: 'normal',
				underline: false,
				strike: false,
				wrap: 'word',
				font_size: fontSize,
				color,
				highlight_color: overImage && !options.color ? DEFAULT_TEXT_COLOR : undefined,
				align: options.at ? 'left' : 'center',
				line_height: 1.1,
				letter_spacing: 0,
				stroke_width: 0,
				shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 },
				curve: defaultTextCurve()
			},
			effects: defaultLayerEffects()
		};
		this.addLayer(layer);
		if (options.edit) this.requestTextEditing(layer.id);
		return layer.id;
	}

	requestTextEditing(id: string): void {
		const layer = this.activePage?.layers.find((candidate) => candidate.id === id);
		if (layer?.type !== 'text' || this.isLayerLocked(id) || !this.canEdit) return;
		this.textEditRequest = { id };
	}

	addShape(kind: NonNullable<ImageEditorLayer['shape']>['kind'] = 'rectangle'): void {
		if (!this.document) return;
		// New shapes start in the workspace's first brand color when a brand kit exists.
		const brandFill = this.brandKit?.colors.find((color) =>
			/^#[0-9a-f]{6}$/i.test(color.value)
		)?.value;
		const size = Math.min(this.activePageDimensions.width, this.activePageDimensions.height) * 0.28;
		const layer: ImageEditorLayer = {
			id: imageEditorID('layer'),
			type: 'shape',
			name:
				kind === 'ellipse'
					? m.common_ellipse()
					: kind === 'rounded_rectangle'
						? m.image_editor_rounded_rectangle()
						: kind === 'line'
							? m.image_editor_line()
							: m.common_rectangle(),
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(
				size,
				kind === 'line' ? 8 : size,
				(this.activePageDimensions.width - size) / 2,
				(this.activePageDimensions.height - size) / 2
			),
			shape: {
				kind,
				fill: brandFill ?? '#f97316',
				stroke: kind === 'line' && brandFill ? brandFill : '#c2410c',
				stroke_width: kind === 'line' ? 4 : 0,
				radius: kind === 'rounded_rectangle' ? 32 : 0
			},
			effects: defaultLayerEffects()
		};
		this.addLayer(layer);
	}

	addEmptyLayer(): void {
		if (!this.document) return;
		const baseName = m.image_editor_layer();
		const names = new Set(this.activePage?.layers.map((layer) => layer.name) ?? []);
		let number = 1;
		while (names.has(`${baseName} ${number}`)) number++;
		const name = `${baseName} ${number}`;
		const selectedID = this.selectedLayerIDs.at(-1);
		const layer: ImageEditorLayer = {
			id: imageEditorID('layer'),
			type: 'paint',
			name,
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(
				this.activePageDimensions.width,
				this.activePageDimensions.height
			),
			paint: {
				kind: 'fill',
				color: this.paintColor,
				size: 1,
				opacity: 1,
				source_width: this.activePageDimensions.width,
				source_height: this.activePageDimensions.height,
				points: [],
				spans: []
			},
			effects: defaultLayerEffects()
		};
		this.mutate(`Add ${name}`, (document) => {
			const page = document.pages.find((item) => item.id === this.activePageID);
			if (!page) return;
			this.insertLayerAboveSelected(page, layer, selectedID);
		});
		this.selectedLayerIDs = [layer.id];
		this.selectionAnchorID = layer.id;
	}

	private insertLayerAboveSelected(
		page: ImageEditorPage,
		layer: ImageEditorLayer,
		selectedID: string | undefined
	): void {
		page.layers = imageEditorLayerRenderOrder(page.layers);
		let anchor = selectedID
			? page.layers.find((candidate) => candidate.id === selectedID)
			: undefined;
		const visited = new Set<string>();
		while (anchor?.parent_id && !visited.has(anchor.id)) {
			visited.add(anchor.id);
			const parent = page.layers.find((candidate) => candidate.id === anchor?.parent_id);
			if (!parent) break;
			anchor = parent;
		}
		const selectedIndex = anchor ? page.layers.indexOf(anchor) : -1;
		page.layers.splice(selectedIndex >= 0 ? selectedIndex + 1 : page.layers.length, 0, layer);
	}

	/** Returns false when the stroke left nothing, for example outside the pixel selection. */
	addPencilStroke(points: SelectionPoint[]): boolean {
		if (!this.document || points.length === 0) return false;
		const samples = smoothSelectionPoints(
			points.map((point) => ({
				...point,
				pressure: this.pencilPressure ? point.pressure : 1
			})),
			this.pencilSmoothing
		);
		const stroke = strokePixelMaskRegion(
			this.activePageDimensions.width,
			this.activePageDimensions.height,
			samples,
			this.pencilSize,
			this.pencilRoughness
		);
		if (!stroke) return false;
		if (this.pixelSelection) {
			for (let y = 0; y < stroke.height; y++) {
				for (let x = 0; x < stroke.width; x++) {
					if (
						!this.pixelSelection.data[
							(stroke.y + y) * this.activePageDimensions.width + stroke.x + x
						]
					) {
						stroke.data[y * stroke.width + x] = 0;
					}
				}
			}
		}
		if (!stroke.data.some(Boolean)) return false;
		this.addPaintRegion(stroke, m.image_editor_pencil());
		return true;
	}

	addEraseStroke(
		id: string,
		sourceWidth: number,
		sourceHeight: number,
		points: SelectionPoint[],
		size: number
	): void {
		if (points.length === 0) return;
		const layer = this.activePage?.layers.find((candidate) => candidate.id === id);
		if (!layer || !['image', 'paint'].includes(layer.type) || this.isLayerLocked(id)) return;
		this.mutate(m.image_editor_erase(), (document) => {
			const target = document.pages
				.find((page) => page.id === this.activePageID)
				?.layers.find((candidate) => candidate.id === id);
			if (!target) return;
			if (target.type === 'paint' && target.paint) {
				const width = Math.max(1, Math.round(target.paint.source_width));
				const height = Math.max(1, Math.round(target.paint.source_height));
				const eraseMask = strokePixelMaskRegion(width, height, points, size);
				if (!eraseMask) return;
				target.paint.spans = subtractPixelMaskRegionFromSpans(
					target.paint.spans,
					width,
					height,
					eraseMask
				);
				target.erase_mask = undefined;
				return;
			}
			const mask =
				target.erase_mask && sameEraseMaskSize(target.erase_mask, sourceWidth, sourceHeight)
					? target.erase_mask
					: {
							source_width: sourceWidth,
							source_height: sourceHeight,
							strokes: [],
							spans: []
						};
			target.erase_mask = {
				...mask,
				strokes: [
					...mask.strokes,
					{
						size: Math.max(1, Math.min(512, size)),
						points: points.map((point) => ({ ...point }))
					}
				]
			};
		});
	}

	restoreImageEraseMask(id: string): void {
		const layer = this.activePage?.layers.find((candidate) => candidate.id === id);
		if (layer?.type !== 'image' || this.isLayerLocked(id) || !layer.erase_mask) return;
		this.mutate(m.image_editor_restore_erased_image(), (document) => {
			const target = document.pages
				.find((page) => page.id === this.activePageID)
				?.layers.find((candidate) => candidate.id === id);
			if (target?.type === 'image') target.erase_mask = undefined;
		});
	}

	addMagicErase(id: string, sourceWidth: number, sourceHeight: number, maskData: Uint8Array): void {
		const layer = this.activePage?.layers.find((candidate) => candidate.id === id);
		if (!layer || !['image', 'paint'].includes(layer.type) || this.isLayerLocked(id)) return;
		const spans = pixelMaskToSpans(maskData, sourceWidth, sourceHeight);
		if (spans.length === 0) return;
		this.mutate(m.image_editor_magic_erase(), (document) => {
			const target = document.pages
				.find((page) => page.id === this.activePageID)
				?.layers.find((candidate) => candidate.id === id);
			if (!target) return;
			if (target.type === 'paint' && target.paint) {
				const width = Math.max(1, Math.round(target.paint.source_width));
				const height = Math.max(1, Math.round(target.paint.source_height));
				const paintMask = pixelSpansToMask(target.paint.spans, width, height);
				target.paint.spans = pixelMaskToSpans(
					subtractPixelMasks(paintMask, maskData),
					width,
					height
				);
				target.erase_mask = undefined;
				return;
			}
			const eraseMask =
				target.erase_mask && sameEraseMaskSize(target.erase_mask, sourceWidth, sourceHeight)
					? target.erase_mask
					: {
							source_width: sourceWidth,
							source_height: sourceHeight,
							strokes: [],
							spans: []
						};
			target.erase_mask = {
				...eraseMask,
				spans: [...eraseMask.spans, ...spans]
			};
		});
	}

	addPaintFill(mask: Uint8Array, name = m.image_editor_paint_bucket()): void {
		if (!this.document) return;
		this.addPaintRegion(
			{
				x: 0,
				y: 0,
				width: this.activePageDimensions.width,
				height: this.activePageDimensions.height,
				data: mask
			},
			name
		);
	}

	private addPaintRegion(region: PixelMaskRegion, name: string): void {
		const bounds = pixelMaskBounds(region.data, region.width, region.height);
		if (!bounds) return;
		const spans = pixelMaskToSpans(region.data, region.width, region.height, bounds.x, bounds.y);
		this.addPaintLayer({
			name,
			transform: defaultTransform(
				bounds.width,
				bounds.height,
				region.x + bounds.x,
				region.y + bounds.y
			),
			paint: {
				kind: 'fill',
				color: this.paintColor,
				size: 1,
				opacity: this.paintOpacity,
				source_width: bounds.width,
				source_height: bounds.height,
				points: [],
				spans
			}
		});
	}

	addGradientFill(
		mask: Uint8Array,
		start: SelectionPoint,
		end: SelectionPoint,
		name = m.common_gradient()
	): void {
		if (!this.document) return;
		const bounds = pixelMaskBounds(
			mask,
			this.activePageDimensions.width,
			this.activePageDimensions.height
		);
		if (!bounds) return;
		const spans = pixelMaskToSpans(
			mask,
			this.activePageDimensions.width,
			this.activePageDimensions.height,
			bounds.x,
			bounds.y
		);
		this.addPaintLayer({
			name,
			transform: defaultTransform(bounds.width, bounds.height, bounds.x, bounds.y),
			paint: {
				kind: 'gradient',
				color: this.paintColor,
				size: 1,
				opacity: this.paintOpacity,
				source_width: bounds.width,
				source_height: bounds.height,
				points: [],
				spans,
				gradient: {
					type: this.gradientType,
					start: { x: start.x - bounds.x, y: start.y - bounds.y },
					end: { x: end.x - bounds.x, y: end.y - bounds.y },
					stops: [
						{ offset: 0, color: this.paintColor },
						{ offset: 1, color: this.gradientEndColor }
					],
					reverse: this.gradientReverse
				}
			}
		});
	}

	private addPaintLayer({
		name,
		transform,
		paint
	}: Pick<ImageEditorLayer, 'name' | 'transform'> & {
		paint: NonNullable<ImageEditorLayer['paint']>;
	}): void {
		const selectedID = this.selectedLayerIDs.at(-1);
		const selectedLayer = selectedID
			? this.activePage?.layers.find((layer) => layer.id === selectedID)
			: undefined;
		if (selectedLayer && isEmptyImageEditorPaintLayer(selectedLayer)) {
			this.mutate(`Paint ${selectedLayer.name}`, (document) => {
				const target = document.pages
					.find((page) => page.id === this.activePageID)
					?.layers.find((layer) => layer.id === selectedLayer.id);
				if (!target) return;
				target.transform = structuredClone(transform);
				target.paint = structuredClone(paint);
				target.erase_mask = undefined;
			});
			return;
		}
		const layer: ImageEditorLayer = {
			id: imageEditorID('layer'),
			type: 'paint',
			name,
			visible: true,
			locked: false,
			opacity: 1,
			transform,
			paint,
			effects: defaultLayerEffects()
		};
		this.mutate(`Add ${name}`, (document) => {
			const page = document.pages.find((item) => item.id === this.activePageID);
			if (!page) return;
			this.insertLayerAboveSelected(page, layer, selectedID);
		});
		this.selectedLayerIDs = [layer.id];
		this.selectionAnchorID = layer.id;
	}

	commitRasterOperation(
		plan: ImageEditorRasterPlan,
		mediaID: string,
		label: string,
		bounds: ImageEditorRasterBounds = plan.bounds
	): boolean {
		if (
			!this.canEdit ||
			!mediaID ||
			(plan.designID !== undefined && plan.designID !== this.id) ||
			!rasterPlanIsCurrent(plan, this.document) ||
			this.activePageID !== plan.pageID ||
			this.floatingPixelSelection ||
			this.colorPreviewActive ||
			this.effectPreviewActive
		)
			return false;
		const result = rasterResultLayer(plan, mediaID, bounds);
		const removed = new Set(plan.sourceIDs);
		this.mutate(label, (document) => {
			const page = document.pages.find((page) => page.id === plan.pageID)!;
			const anchor = page.layers.findIndex((layer) => layer.id === plan.anchorID);
			const insertion = page.layers
				.slice(0, anchor)
				.filter((layer) => !removed.has(layer.id)).length;
			page.layers = page.layers.filter((layer) => !removed.has(layer.id));
			page.layers.splice(insertion, 0, result);
			if (plan.kind === 'flatten_page') {
				page.background = { type: 'transparent', opacity: 1 };
				page.background_color = '#00000000';
				delete page.color_grade;
				delete page.color_grade_version;
			}
			this.recalculateAllGroupBounds(page);
		});
		this.selectedLayerIDs = [result.id];
		this.selectionAnchorID = result.id;
		this.pixelSelection = null;
		return true;
	}

	addImage(
		media: {
			id: string;
			width?: number;
			height?: number;
			name?: string;
			animation?: import('./types').ImageEditorAnimation;
		},
		center?: SelectionPoint,
		pageID = this.activePageID
	): void {
		if (!this.document) return;
		const hasIntrinsicSize = Boolean(media.width && media.height);
		const sourceWidth = hasIntrinsicSize ? media.width! : 1;
		const sourceHeight = hasIntrinsicSize ? media.height! : 1;
		const page = this.activePageDimensions;
		const maxWidth = page.width * 0.72;
		const maxHeight = page.height * 0.72;
		const targetPage = this.document.pages.find((candidate) => candidate.id === pageID);
		// A large photo dropped on an empty page becomes the full-bleed background; small
		// images such as logos arrive at a quarter of the page width instead of covering it.
		const fillsPage =
			hasIntrinsicSize &&
			!center &&
			targetPage?.layers.length === 0 &&
			sourceWidth >= page.width * 0.5 &&
			sourceHeight >= page.height * 0.5;
		const small =
			hasIntrinsicSize && sourceWidth < page.width * 0.5 && sourceHeight < page.height * 0.5;
		const { width, height } = fillsPage
			? { width: page.width, height: page.height }
			: small
				? fitImageSize(sourceWidth, sourceHeight, page.width * 0.25, maxHeight)
				: hasIntrinsicSize
					? fitImageSize(sourceWidth, sourceHeight, maxWidth, maxHeight)
					: {
							width: Math.min(320, maxWidth),
							height: Math.min(320, maxHeight)
						};
		const layer: ImageEditorLayer = {
			id: imageEditorID('layer'),
			type: 'image',
			name: media.name || 'Image',
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(
				width,
				height,
				Math.max(
					-width * 0.5,
					Math.min(
						this.activePageDimensions.width - width * 0.5,
						(center?.x ?? this.activePageDimensions.width / 2) - width / 2
					)
				),
				Math.max(
					-height * 0.5,
					Math.min(
						this.activePageDimensions.height - height * 0.5,
						(center?.y ?? this.activePageDimensions.height / 2) - height / 2
					)
				)
			),
			image: {
				media_id: media.id,
				animation: media.animation,
				source_width: sourceWidth,
				source_height: sourceHeight,
				intrinsic_pending: !hasIntrinsicSize,
				fit: 'cover',
				crop: { x: 0, y: 0, width: 1, height: 1 },
				adjustments: defaultImageAdjustments(),
				color_grade_version: IMAGE_COLOR_GRADE_VERSION
			},
			effects: defaultLayerEffects()
		};
		this.addLayer(layer, pageID);
	}

	setPageBackground(background: ImageEditorPageBackground, pageID = this.activePageID): void {
		this.mutate('Change page background', (document) => {
			const page = document.pages.find((item) => item.id === pageID);
			if (!page) return;
			page.background = structuredClone(background);
			if (background.type === 'solid' && background.color) {
				page.background_color = background.color;
			}
		});
	}

	setPageBackgroundImage(mediaID: string, pageID?: string): void {
		this.setPageBackground(
			{ type: 'image', opacity: 1, image: { media_id: mediaID, fit: 'cover' } },
			pageID
		);
		this.backgroundImagePickerActive = false;
	}

	/** Makes the selected images cover the whole page without distortion. */
	fillPageWithSelectedImages(): void {
		const page = this.activePageDimensions;
		const ids = new Set(
			this.selectedLayers
				.filter((layer) => layer.type === 'image' && !this.isLayerLocked(layer.id))
				.map((layer) => layer.id)
		);
		if (ids.size === 0) return;
		this.mutate(m.image_editor_fill_page(), (document) => {
			const activePage = document.pages.find((item) => item.id === this.activePageID);
			for (const layer of activePage?.layers ?? []) {
				if (!ids.has(layer.id) || !layer.image) continue;
				layer.transform = {
					...layer.transform,
					x: 0,
					y: 0,
					width: page.width,
					height: page.height,
					rotation: 0
				};
				layer.image = { ...layer.image, fit: 'cover' };
			}
		});
	}

	reorderSelected(direction: 'front' | 'forward' | 'backward' | 'back'): void {
		const page = this.activePage;
		if (!page) return;
		const ids = this.selectedLayerIDs.filter((id) => !this.isLayerLocked(id));
		// Move the layer nearest the destination first so a multi-selection keeps its order.
		const order = new Map(page.layers.map((layer, index) => [layer.id, index]));
		ids.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
		if (direction === 'front' || direction === 'forward') ids.reverse();
		for (const id of ids) this.reorderLayer(id, direction);
	}

	toggleSelectedLayers(property: 'visible' | 'locked'): void {
		const layers = this.selectedLayers;
		if (layers.length === 0) return;
		const next =
			property === 'visible'
				? !layers.every((layer) => layer.visible)
				: !layers.every((layer) => layer.locked);
		const ids = new Set(layers.map((layer) => layer.id));
		this.mutate('Change layer', (document) => {
			const page = document.pages.find((item) => item.id === this.activePageID);
			for (const layer of page?.layers ?? []) {
				if (ids.has(layer.id)) layer[property] = next;
			}
		});
	}

	resolveImageDimensions(id: string, sourceWidth: number, sourceHeight: number): void {
		if (!this.document || sourceWidth <= 0 || sourceHeight <= 0) return;
		const layer = this.activePage?.layers.find((candidate) => candidate.id === id);
		if (!layer?.image?.intrinsic_pending) return;
		const maxWidth = this.activePageDimensions.width * 0.72;
		const maxHeight = this.activePageDimensions.height * 0.72;
		const { width, height } = fitImageSize(sourceWidth, sourceHeight, maxWidth, maxHeight);
		this.mutate('Resolve image dimensions', (document) => {
			const target = document.pages
				.find((page) => page.id === this.activePageID)
				?.layers.find((candidate) => candidate.id === id);
			if (!target?.image?.intrinsic_pending) return;
			Object.assign(target, {
				transform: {
					...layer.transform,
					x: (this.activePageDimensions.width - width) / 2,
					y: (this.activePageDimensions.height - height) / 2,
					width,
					height
				},
				image: {
					...layer.image,
					source_width: sourceWidth,
					source_height: sourceHeight,
					intrinsic_pending: false
				}
			});
		});
	}

	addLayer(layer: ImageEditorLayer, pageID = this.activePageID): void {
		this.mutate(`Add ${layer.name}`, (document) => {
			const page = document.pages.find((item) => item.id === pageID);
			page?.layers.push(layer);
		});
		if (pageID === this.activePageID) {
			this.selectedLayerIDs = [layer.id];
			this.selectionAnchorID = layer.id;
		}
	}

	isLayerLocked(id: string, page = this.activePage): boolean {
		const layers = page?.layers;
		if (!layers || layers.length === 0) return false;
		const lookup = layerLookupFor(layers);
		const layer = lookup.get(id);
		return Boolean(layer && layerIsEffectivelyLocked(layer, layers, lookup));
	}

	updateLayer(id: string, updates: Partial<ImageEditorLayer>, coalesceKey?: string): void {
		if (updates.mask && !Number.isFinite(updates.mask.radius)) return;
		if (
			this.isLayerLocked(id) &&
			Object.keys(updates).some((key) => key !== 'locked' && key !== 'visible' && key !== 'name')
		)
			return;
		this.mutate(
			'Change layer',
			(document) => {
				const layer = document.pages
					.find((page) => page.id === this.activePageID)
					?.layers.find((item) => item.id === id);
				if (!layer) return;
				const { mask, ...otherUpdates } = updates;
				Object.assign(layer, otherUpdates);
				if (mask) {
					const normalizedMask = {
						...mask,
						radius: Math.max(0, Math.min(mask.radius, imageEditorMaskRadiusLimit(layer.transform)))
					};
					if (
						layer.mask?.shape !== normalizedMask.shape ||
						layer.mask?.inset !== normalizedMask.inset ||
						layer.mask?.radius !== normalizedMask.radius
					) {
						layer.mask = normalizedMask;
					}
				} else if ('mask' in updates) {
					layer.mask = mask;
				}
			},
			coalesceKey
		);
	}

	setTextRange(layerID: string, start: number, end: number): void {
		this.textRange = end > start ? { pageID: this.activePageID, layerID, start, end } : null;
	}

	updateTextContent(
		id: string,
		text: string,
		edit?: ImageEditorTextEdit
	): ImageEditorLayer['text'] {
		const layer = this.activePage?.layers.find((item) => item.id === id);
		if (!layer?.text || this.isLayerLocked(id)) return layer?.text;
		const next = editTextWithRuns(layer.text, text, edit);
		// Text layers follow their first words until someone renames them, as in Figma and Canva.
		const followsText = layer.name === imageEditorTextLayerName(layer.text.text);
		const name = followsText ? imageEditorTextLayerName(next.text) || layer.name : layer.name;
		this.updateLayer(id, name === layer.name ? { text: next } : { text: next, name }, `text:${id}`);
		return next;
	}

	/** Works on any page, because a new picture can arrive after someone turned the page. */
	replaceImage(
		id: string,
		picture: SwapPicture,
		focus?: Parameters<typeof swappedPicture>[2]
	): void {
		const holds = (page: ImageEditorPage) => page.layers.some((layer) => layer.id === id);
		const target = this.document?.pages.find(holds);
		if (!this.canEdit || !target || this.isLayerLocked(id, target)) return;
		this.mutate(m.common_replace(), (document) => {
			const page = document.pages.find((item) => item.id === target.id);
			const layer = page?.layers.find((item) => item.id === id);
			if (!page || !layer?.image) return;
			const { transform, ...next } = swappedPicture(layer, picture, focus);
			Object.assign(layer, next);
			if (transform) this.applyTransformToLayer(page, layer, transform);
		});
	}

	updateTextStyle<K extends 'font_weight' | 'font_style' | 'underline' | 'color'>(
		id: string,
		property: K,
		value: NonNullable<ImageEditorTextRun[K]>,
		coalesceKey?: string
	): void {
		const layer = this.activePage?.layers.find((item) => item.id === id);
		if (!layer?.text || this.isLayerLocked(id)) return;
		const range =
			this.textRange?.pageID === this.activePageID && this.textRange.layerID === id
				? this.textRange
				: null;
		const text = range
			? styleTextRange(layer.text, range.start, range.end, {
					[property]: value
				})
			: { ...layer.text, [property]: value };
		this.updateLayer(id, { text }, coalesceKey);
	}

	/** Flip one style on the selected text range, or on every selected text layer. */
	toggleTextStyle(style: 'bold' | 'italic' | 'underline'): void {
		const targets = this.selectedLayers.filter(
			(layer) => layer.text && !this.isLayerLocked(layer.id)
		);
		const first = targets[0];
		if (!first?.text) return;
		const range =
			this.textRange?.pageID === this.activePageID && this.textRange.layerID === first.id
				? this.textRange
				: null;
		// A run stores only what it overrides, so the layer's own style fills the rest.
		const current = range
			? { ...first.text, ...textRunStyleAt(first.text, range.start) }
			: first.text;
		// One key keeps a change to several layers a single undo step.
		const gesture = `text-style-${style}:${Date.now()}`;
		for (const layer of targets) {
			if (style === 'bold')
				this.updateTextStyle(
					layer.id,
					'font_weight',
					current.font_weight >= 600 ? 400 : 700,
					gesture
				);
			else if (style === 'italic')
				this.updateTextStyle(
					layer.id,
					'font_style',
					current.font_style === 'italic' ? 'normal' : 'italic',
					gesture
				);
			else this.updateTextStyle(layer.id, 'underline', !current.underline, gesture);
		}
	}

	applyImageCrop(id: string, window: ImageEditorCropWindow): void {
		const layer = this.activePage?.layers.find((candidate) => candidate.id === id);
		if (!layer?.image || this.isLayerLocked(id)) return;
		const result = applyImageEditorCropWindow(layer, window);
		this.applyImageCropState(id, result);
	}

	applyImageCropState(
		id: string,
		result: {
			transform: ImageEditorLayer['transform'];
			crop: NonNullable<ImageEditorLayer['image']>['crop'];
		}
	): void {
		const fitPhoto = this.mediaCropTarget === id;
		this.mediaCropTarget = '';
		this.mutate(m.image_editor_crop(), (document) => {
			const page = document.pages.find((candidate) => candidate.id === this.activePageID);
			const target = page?.layers.find((candidate) => candidate.id === id);
			if (!page || !target?.image || layerIsEffectivelyLocked(target, page.layers)) return;
			target.transform = fitPhoto
				? fitLibraryPhotoCrop(document, page, target.transform, result.transform)
				: structuredClone(result.transform);
			target.image.crop = result.crop;
			this.recalculateAncestorBounds(page, target.parent_id);
		});
	}

	resetImageCrop(id: string): void {
		const layer = this.activePage?.layers.find((candidate) => candidate.id === id);
		if (!layer?.image || this.isLayerLocked(id)) return;
		const result = resetImageEditorCrop(layer);
		this.mutate(m.image_editor_reset_crop(), (document) => {
			const page = document.pages.find((candidate) => candidate.id === this.activePageID);
			const target = page?.layers.find((candidate) => candidate.id === id);
			if (!page || !target?.image) return;
			target.transform = result.transform;
			target.image.crop = result.crop;
			this.recalculateAncestorBounds(page, target.parent_id);
		});
	}

	updateTransform(
		id: string,
		updates: Partial<ImageEditorLayer['transform']>,
		coalesceKey = `transform:${id}`
	): void {
		this.mutate(
			'Transform layer',
			(document) => {
				const page = document.pages.find((item) => item.id === this.activePageID);
				if (!page) return;
				const layer = page.layers.find((item) => item.id === id);
				if (!layer || layerIsEffectivelyLocked(layer, page.layers)) return;
				this.applyTransformToLayer(page, layer, updates);
			},
			coalesceKey
		);
	}

	updateSelectedTransform(
		key: ImageEditorCollectiveTransformKey,
		value: number | boolean,
		preserveAspect = false
	): ImageEditorPartialApplicationResult {
		const roots = this.selectedRootLayers();
		const layers = this.activePage?.layers ?? [];
		const editableRoots = roots.filter((layer) => !layerIsEffectivelyLocked(layer, layers));
		const result: ImageEditorPartialApplicationResult = {
			applied: editableRoots.length,
			skippedLocked: roots.length - editableRoots.length,
			skippedUnsupported: 0
		};
		const ids = new SvelteSet(editableRoots.map((layer) => layer.id));
		const selection = imageEditorCollectiveTransform(editableRoots.map((layer) => layer.transform));
		const affectedIDs = this.idsWithDescendants([...ids]);
		if (editableRoots.length > 1 && selection) {
			const numericValue = Number(value);
			const unchanged =
				key === 'width' || key === 'height'
					? Math.max(1, numericValue) === selection[key]
					: key === 'rotation'
						? normalizeImageEditorRotation(numericValue - selection.rotation) === 0
						: key === 'x' || key === 'y'
							? numericValue === selection[key]
							: Boolean(value) === selection[key];
			if (unchanged) return result;
		}
		this.mutate(
			m.image_editor_transform_layers(),
			(document) => {
				const page = document.pages.find((candidate) => candidate.id === this.activePageID);
				if (!page) return;
				if (editableRoots.length <= 1) {
					const layer = page.layers.find((candidate) => ids.has(candidate.id));
					if (!layer) return;
					let updates: Partial<ImageEditorLayer['transform']> = {
						[key]: value
					};
					if (key === 'width' || key === 'height') {
						const nextValue = Math.max(1, Number(value));
						const ratio = layer.transform.width / Math.max(1, layer.transform.height);
						if (key === 'width') {
							updates = { width: nextValue };
							if (preserveAspect) {
								updates.height = Math.max(1, nextValue / Math.max(0.0001, ratio));
							}
						} else {
							updates = { height: nextValue };
							if (preserveAspect) updates.width = Math.max(1, nextValue * ratio);
						}
					}
					this.applyTransformToLayer(page, layer, updates);
					this.recalculateAllGroupBounds(page);
					return;
				}
				if (!selection) return;
				for (const layer of page.layers) {
					if (!affectedIDs.has(layer.id)) continue;
					const previous = layer.transform;
					layer.transform = transformImageEditorCollectiveMember(
						layer.transform,
						selection,
						key,
						value,
						preserveAspect
					);
					if (layer.text && (key === 'width' || key === 'height')) {
						layer.text = scaleImageEditorText(
							layer.text,
							Math.min(
								layer.transform.width / Math.max(1, previous.width),
								layer.transform.height / Math.max(1, previous.height)
							)
						);
					}
				}
				this.recalculateAllGroupBounds(page);
			},
			`multi-transform:${key}:${[...ids].sort().join(',')}`
		);
		return result;
	}

	nudgeSelected(deltaX: number, deltaY: number): void {
		if (!deltaX && !deltaY) return;
		const movableRoots = this.selectedRootLayers().filter((layer) => !this.isLayerLocked(layer.id));
		if (movableRoots.length === 0) return;
		const movableIDs = this.idsWithDescendants(movableRoots.map((layer) => layer.id));
		this.mutate(
			m.image_editor_move_layers(),
			(document) => {
				const page = document.pages.find((item) => item.id === this.activePageID);
				if (!page) return;
				for (const layer of page.layers) {
					if (!movableIDs.has(layer.id)) continue;
					layer.transform.x += deltaX;
					layer.transform.y += deltaY;
				}
				this.recalculateAllGroupBounds(page);
			},
			`nudge:${[...movableIDs].sort().join(',')}`
		);
	}

	deleteSelected(): void {
		const page = this.activePage;
		const roots = this.selectedRootLayers().filter((layer) => !this.isLayerLocked(layer.id));
		if (!page || roots.length === 0) return;
		const ids = this.idsWithDescendants(roots.map((layer) => layer.id));
		const nearestIndex = Math.min(
			...page.layers.filter((layer) => ids.has(layer.id)).map((layer) => page.layers.indexOf(layer))
		);
		const before = this.document;
		this.mutate('Delete layers', (document) => {
			const target = document.pages.find((item) => item.id === this.activePageID);
			if (!target) return;
			target.layers = target.layers.filter((layer) => !ids.has(layer.id));
			this.recalculateAllGroupBounds(target);
		});
		if (this.document === before) return;
		const remaining = this.activePage?.layers ?? [];
		const start = Math.min(nearestIndex, remaining.length - 1);
		const candidate = [
			...(start >= 0 ? [remaining[start]] : []),
			...remaining.slice(0, Math.max(0, start)).reverse(),
			...remaining.slice(start + 1)
		].find((layer) => !this.isLayerLocked(layer.id) && layer.visible);
		this.selectedLayerIDs = candidate ? [candidate.id] : [];
		this.selectionAnchorID = candidate?.id ?? '';
	}

	/** A replacement keeps the layer ID. Only apply a late result to the original photo. */
	commitCutout(
		target: { designID: string; pageID: string; layerID: string; sourceMediaID: string },
		mediaID: string,
		keepOriginal: boolean
	): boolean {
		if (!mediaID || this.id !== target.designID || this.activePageID !== target.pageID)
			return false;
		const layer = this.activePage?.layers.find((item) => item.id === target.layerID);
		if (!layer?.image || layer.image.animation || layer.image.media_id !== target.sourceMediaID)
			return false;
		if (keepOriginal) return this.addCutoutAbove(layer.id, mediaID) !== undefined;
		const before = this.document;
		this.updateLayer(layer.id, { image: { ...layer.image, media_id: mediaID } });
		return this.document !== before;
	}

	/** Inserts a copy of an image layer showing `mediaID`, in place, directly above it. */
	addCutoutAbove(layerID: string, mediaID: string): string | undefined {
		const source = this.activePage?.layers.find((layer) => layer.id === layerID);
		if (!source?.image || !this.canEdit || this.isLayerLocked(layerID)) return undefined;
		const cutout: ImageEditorLayer = {
			...structuredClone(source),
			id: imageEditorID('layer'),
			name: m.image_editor_layer_cutout_name({ name: source.name }),
			image: { ...structuredClone(source.image), media_id: mediaID }
		};
		this.mutate('Cut out subject', (document) => {
			const page = document.pages.find((item) => item.id === this.activePageID);
			if (!page) return;
			const index = page.layers.findIndex((layer) => layer.id === layerID);
			page.layers.splice(index >= 0 ? index + 1 : page.layers.length, 0, cutout);
		});
		this.selectedLayerIDs = [cutout.id];
		this.selectionAnchorID = cutout.id;
		return cutout.id;
	}

	duplicateSelected(): void {
		const page = this.activePage;
		const roots = this.selectedRootLayers();
		if (!page || roots.length === 0) return;
		const included = this.idsWithDescendants(roots.map((layer) => layer.id));
		const idMap = new Map<string, string>();
		for (const layer of page.layers) {
			if (included.has(layer.id)) idMap.set(layer.id, imageEditorID('layer'));
		}
		const rootIDs = new SvelteSet(roots.map((layer) => layer.id));
		const copies = page.layers
			.filter((layer) => included.has(layer.id))
			.map((layer) => ({
				...structuredClone(layer),
				id: idMap.get(layer.id)!,
				parent_id: layer.parent_id
					? (idMap.get(layer.parent_id) ?? (rootIDs.has(layer.id) ? layer.parent_id : undefined))
					: undefined,
				name: rootIDs.has(layer.id)
					? m.image_editor_layer_copy_name({ name: layer.name })
					: layer.name,
				transform: {
					...layer.transform,
					x: layer.transform.x + 24,
					y: layer.transform.y + 24
				}
			}));
		this.mutate('Duplicate layers', (document) => {
			const page = document.pages.find((item) => item.id === this.activePageID);
			page?.layers.push(...copies);
		});
		this.selectedLayerIDs = roots.map((layer) => idMap.get(layer.id)!).filter(Boolean);
		this.selectionAnchorID = this.selectedLayerIDs.at(-1) ?? '';
	}

	duplicateSelectedAtTransforms(
		entries: Array<{ id: string; transform: ImageEditorLayer['transform'] }>
	): void {
		const page = this.activePage;
		if (!page || entries.length === 0) return;
		const transforms = new Map(entries.map((entry) => [entry.id, entry.transform] as const));
		const roots = page.layers.filter((layer) => transforms.has(layer.id));
		if (roots.length === 0) return;
		const rootIDs = new SvelteSet(roots.map((layer) => layer.id));
		const included = this.idsWithDescendants([...rootIDs]);
		const idMap = new Map<string, string>();
		for (const layer of page.layers) {
			if (included.has(layer.id)) idMap.set(layer.id, imageEditorID('layer'));
		}
		const rootForLayer = (layer: ImageEditorLayer): ImageEditorLayer | null => {
			let current = layer;
			const visited = new SvelteSet<string>();
			while (!rootIDs.has(current.id) && current.parent_id && !visited.has(current.parent_id)) {
				visited.add(current.parent_id);
				const parent = page.layers.find((candidate) => candidate.id === current.parent_id);
				if (!parent) break;
				current = parent;
			}
			return rootIDs.has(current.id) ? current : null;
		};
		const copies = page.layers
			.filter((layer) => included.has(layer.id))
			.map((layer) => {
				const root = rootForLayer(layer);
				const rootTransform = root ? transforms.get(root.id) : undefined;
				const transform =
					root && rootTransform
						? root.id === layer.id
							? { ...rootTransform }
							: {
									...layer.transform,
									x: layer.transform.x + rootTransform.x - root.transform.x,
									y: layer.transform.y + rootTransform.y - root.transform.y
								}
						: { ...layer.transform };
				return {
					...structuredClone(layer),
					id: idMap.get(layer.id)!,
					parent_id: layer.parent_id ? idMap.get(layer.parent_id) : undefined,
					name: rootIDs.has(layer.id)
						? m.image_editor_layer_copy_name({ name: layer.name })
						: layer.name,
					transform
				};
			});
		this.mutate('Duplicate layers', (document) => {
			const targetPage = document.pages.find((item) => item.id === this.activePageID);
			targetPage?.layers.push(...copies);
		});
		this.selectedLayerIDs = roots.map((layer) => idMap.get(layer.id)!).filter(Boolean);
		this.selectionAnchorID = this.selectedLayerIDs.at(-1) ?? '';
	}

	groupSelected(): void {
		const roots = this.selectedRootLayers();
		if (roots.length < 2 || roots.some((layer) => this.isLayerLocked(layer.id))) return;
		const groupID = imageEditorID('layer');
		const selected = new SvelteSet(roots.map((layer) => layer.id));
		const bounds = this.selectionBounds(roots);
		const parentIDs = new SvelteSet(roots.map((layer) => layer.parent_id ?? ''));
		const commonParentID = parentIDs.size === 1 ? roots[0]?.parent_id : undefined;
		const group: ImageEditorLayer = {
			id: groupID,
			type: 'group',
			name: m.image_editor_group(),
			parent_id: commonParentID,
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(bounds.width, bounds.height, bounds.x, bounds.y)
		};
		this.mutate('Group layers', (document) => {
			const page = document.pages.find((item) => item.id === this.activePageID);
			if (!page) return;
			page.layers = imageEditorLayerRenderOrder(page.layers);
			const byID = new Map(page.layers.map((layer) => [layer.id, layer]));
			const anchors = new Set(
				roots.map((layer) => {
					let anchor = layer;
					while (anchor.parent_id && anchor.parent_id !== commonParentID) {
						const parent = byID.get(anchor.parent_id);
						if (!parent) break;
						anchor = parent;
					}
					return anchor.id;
				})
			);
			const position = page.layers.findLastIndex((layer) => anchors.has(layer.id));
			for (const layer of page.layers) {
				if (selected.has(layer.id)) layer.parent_id = groupID;
			}
			page.layers.splice(position + 1, 0, group);
			this.recalculateAllGroupBounds(page);
		});
		this.selectedLayerIDs = [groupID];
		this.selectionAnchorID = groupID;
	}

	ungroupSelected(): void {
		const groupIDs = new SvelteSet(
			this.selectedLayers.filter((layer) => layer.type === 'group').map((l) => l.id)
		);
		if (groupIDs.size === 0 || [...groupIDs].some((id) => this.isLayerLocked(id))) return;
		const childIDs =
			this.activePage?.layers
				.filter(
					(layer) => layer.parent_id && groupIDs.has(layer.parent_id) && !groupIDs.has(layer.id)
				)
				.map((layer) => layer.id) ?? [];
		this.mutate('Ungroup layers', (document) => {
			const page = document.pages.find((item) => item.id === this.activePageID);
			if (!page) return;
			page.layers = imageEditorLayerRenderOrder(page.layers);
			const groupParents = new Map(
				page.layers
					.filter((layer) => groupIDs.has(layer.id))
					.map((layer) => [layer.id, layer.parent_id] as const)
			);
			for (const layer of page.layers) {
				if (layer.parent_id && groupIDs.has(layer.parent_id)) {
					let parentID: string | undefined = layer.parent_id;
					while (parentID && groupParents.has(parentID)) parentID = groupParents.get(parentID);
					layer.parent_id = parentID;
				}
			}
			page.layers = page.layers.filter((layer) => !groupIDs.has(layer.id));
			this.recalculateAllGroupBounds(page);
		});
		this.selectedLayerIDs = childIDs;
		this.selectionAnchorID = childIDs.at(-1) ?? '';
	}

	groupDestinationsForLayer(id: string): ImageEditorLayer[] {
		const page = this.activePage;
		const source = page?.layers.find((layer) => layer.id === id);
		if (!page || !source || this.isLayerLocked(id)) return [];
		const blocked = this.idsWithDescendants([id]);
		return page.layers.filter(
			(layer) =>
				layer.type === 'group' &&
				!blocked.has(layer.id) &&
				!layerIsEffectivelyLocked(layer, page.layers)
		);
	}

	moveLayerToGroup(id: string, parentID?: string): boolean {
		const page = this.activePage;
		const source = page?.layers.find((layer) => layer.id === id);
		if (!page || !source || layerIsEffectivelyLocked(source, page.layers)) return false;
		const nextParentID = parentID || undefined;
		if (source.parent_id === nextParentID) return false;
		if (nextParentID) {
			const destination = this.groupDestinationsForLayer(id).find(
				(layer) => layer.id === nextParentID
			);
			if (!destination) return false;
		}
		const previousParentID = source.parent_id;
		this.mutate(
			nextParentID ? m.image_editor_move_into_group() : m.image_editor_move_out_of_group(),
			(document) => {
				const activePage = document.pages.find((candidate) => candidate.id === this.activePageID);
				const target = activePage?.layers.find((layer) => layer.id === id);
				if (!activePage || !target) return;
				target.parent_id = nextParentID;
				this.recalculateAncestorBounds(activePage, previousParentID);
				this.recalculateAncestorBounds(activePage, nextParentID);
			}
		);
		this.selectedLayerIDs = [id];
		this.selectionAnchorID = id;
		return true;
	}

	moveLayerOutOfGroup(id: string): boolean {
		const page = this.activePage;
		const layer = page?.layers.find((candidate) => candidate.id === id);
		if (!page || !layer?.parent_id) return false;
		const parent = page.layers.find((candidate) => candidate.id === layer.parent_id);
		return this.moveLayerToGroup(id, parent?.parent_id);
	}

	reorderLayer(id: string, direction: 'front' | 'forward' | 'backward' | 'back'): void {
		const page = this.activePage;
		const layer = page?.layers.find((candidate) => candidate.id === id);
		if (!page || !layer || this.isLayerLocked(id)) return;
		const siblings = page.layers.filter((candidate) => candidate.parent_id === layer.parent_id);
		const index = siblings.findIndex((candidate) => candidate.id === id);
		const target =
			direction === 'front'
				? siblings.at(-1)
				: direction === 'back'
					? siblings[0]
					: siblings[index + (direction === 'forward' ? 1 : -1)];
		if (!target || target.id === id) return;
		this.moveLayerRelative(
			id,
			target.id,
			direction === 'front' || direction === 'forward' ? 'above' : 'below'
		);
	}

	moveLayerRelative(id: string, targetID: string, position: 'above' | 'below'): void {
		if (id === targetID || this.isLayerLocked(id)) return;
		const page = this.activePage;
		const source = page?.layers.find((layer) => layer.id === id);
		const target = page?.layers.find((layer) => layer.id === targetID);
		if (!source || !target || source.parent_id !== target.parent_id) return;
		this.mutate('Reorder layer', (document) => {
			const activePage = document.pages.find((item) => item.id === this.activePageID);
			if (!activePage) return;
			const sourceIndex = activePage.layers.findIndex((layer) => layer.id === id);
			if (sourceIndex < 0) return;
			const [layer] = activePage.layers.splice(sourceIndex, 1);
			const targetIndex = activePage.layers.findIndex((candidate) => candidate.id === targetID);
			if (targetIndex < 0) return;
			activePage.layers.splice(position === 'above' ? targetIndex + 1 : targetIndex, 0, layer);
		});
	}

	/** Aligns two or more layers to their shared bounds, or one layer to the page. */
	alignSelected(alignment: 'left' | 'center_x' | 'right' | 'top' | 'center_y' | 'bottom'): void {
		if (
			this.selectedLayers.length < 1 ||
			this.selectedLayers.some((layer) => this.isLayerLocked(layer.id))
		)
			return;
		const bounds =
			this.selectedLayers.length === 1
				? { x: 0, y: 0, ...this.activePageDimensions }
				: this.selectionBounds();
		const ids = new SvelteSet(this.selectedLayerIDs);
		this.mutate('Align layers', (document) => {
			const page = document.pages.find((item) => item.id === this.activePageID);
			if (!page) return;
			for (const layer of page.layers) {
				if (!ids.has(layer.id)) continue;
				const { width, height } = layer.transform;
				const positions = {
					left: { x: bounds.x },
					center_x: { x: bounds.x + (bounds.width - width) / 2 },
					right: { x: bounds.x + bounds.width - width },
					top: { y: bounds.y },
					center_y: { y: bounds.y + (bounds.height - height) / 2 },
					bottom: { y: bounds.y + bounds.height - height }
				};
				// Through the shared transform, so a group takes its content along.
				this.applyTransformToLayer(page, layer, positions[alignment]);
			}
		});
	}

	distributeSelected(axis: 'horizontal' | 'vertical'): void {
		const selected = [...this.selectedLayers];
		if (selected.length < 3 || selected.some((layer) => this.isLayerLocked(layer.id))) return;
		selected.sort((a, b) =>
			axis === 'horizontal'
				? a.transform.x + a.transform.width / 2 - (b.transform.x + b.transform.width / 2)
				: a.transform.y + a.transform.height / 2 - (b.transform.y + b.transform.height / 2)
		);
		const first = selected[0];
		const last = selected[selected.length - 1];
		const firstCenter =
			axis === 'horizontal'
				? first.transform.x + first.transform.width / 2
				: first.transform.y + first.transform.height / 2;
		const lastCenter =
			axis === 'horizontal'
				? last.transform.x + last.transform.width / 2
				: last.transform.y + last.transform.height / 2;
		const gap = (lastCenter - firstCenter) / (selected.length - 1);
		const ids = selected.map((layer) => layer.id);
		this.mutate('Distribute layers', (document) => {
			const page = document.pages.find((item) => item.id === this.activePageID);
			for (let index = 1; index < ids.length - 1; index++) {
				const layer = page?.layers.find((item) => item.id === ids[index]);
				if (!page || !layer) continue;
				const center = firstCenter + gap * index;
				const { width, height } = layer.transform;
				this.applyTransformToLayer(
					page,
					layer,
					axis === 'horizontal' ? { x: center - width / 2 } : { y: center - height / 2 }
				);
			}
		});
	}

	addPage(): void {
		if (!this.document || this.document.pages.length >= 35) return;
		const page = blankImageEditorPage(`Page ${this.document.pages.length + 1}`);
		page.width_px = this.activePageDimensions.width;
		page.height_px = this.activePageDimensions.height;
		this.mutate('Add page', (document) => document.pages.push(page));
		this.clearPixelSelection();
		this.activePageID = page.id;
		this.selectedLayerIDs = [];
		this.fitZoom();
	}

	duplicatePage(): void {
		if (!this.activePage || !this.document || this.document.pages.length >= 35) return;
		// A page nobody named keeps following its place in the row.
		const { name } = this.activePage;
		const page = cloneImageEditorPage(
			this.activePage,
			/^Page \d+$/.test(name) ? name : m.image_editor_layer_copy_name({ name })
		);
		page.width_px = this.activePageDimensions.width;
		page.height_px = this.activePageDimensions.height;
		this.mutate('Duplicate page', (document) => {
			const index = document.pages.findIndex((item) => item.id === this.activePageID);
			document.pages.splice(index + 1, 0, page);
		});
		this.clearPixelSelection();
		this.activePageID = page.id;
		this.selectedLayerIDs = [];
		this.fitZoom();
	}

	/** Gives pages the background, fonts and colours of one page; every other page by default. */
	stylePagesLike(fromID: string, toIDs?: readonly string[]): void {
		const source = this.document;
		if (!source || !this.canEdit) return;
		const targets = toIDs ?? source.pages.map((page) => page.id);
		this.mutate(m.image_editor_style_pages(), (draft) =>
			copyImageEditorPageStyle(source, draft, fromID, targets)
		);
	}

	deletePage(): void {
		if (!this.document || this.document.pages.length <= 1) return;
		const index = this.document.pages.findIndex((page) => page.id === this.activePageID);
		this.mutate('Delete page', (document) => {
			document.pages.splice(index, 1);
		});
		this.clearPixelSelection();
		this.activePageID =
			this.document.pages[Math.min(index, this.document.pages.length - 1)]?.id ?? '';
		this.selectedLayerIDs = [];
		this.fitZoom();
	}

	reorderPage(pageID: string, targetIndex: number): void {
		this.mutate('Reorder page', (document) => {
			const index = document.pages.findIndex((page) => page.id === pageID);
			if (index < 0) return;
			const [page] = document.pages.splice(index, 1);
			document.pages.splice(Math.max(0, Math.min(targetIndex, document.pages.length)), 0, page);
		});
	}

	setViewportSize(containerWidth: number, containerHeight: number): void {
		if (containerWidth > 0) this.viewportWidth = containerWidth;
		if (containerHeight > 0) this.viewportHeight = containerHeight;
	}

	fitZoom(containerWidth = this.viewportWidth, containerHeight = this.viewportHeight): void {
		if (!this.document || containerWidth <= 0 || containerHeight <= 0) return;
		this.setViewportSize(containerWidth, containerHeight);
		this.zoom = Math.min(
			1,
			Math.max(0.1, (containerWidth - 80) / this.activePageDimensions.width),
			Math.max(0.1, (containerHeight - 80) / this.activePageDimensions.height)
		);
		this.panX = 0;
		this.panY = 0;
	}

	/** Steps grow with the zoom level, so each press changes the view by a similar amount. */
	stepZoom(direction: 1 | -1): void {
		const steps = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
		this.zoom =
			direction > 0
				? (steps.find((step) => step > this.zoom + 0.01) ?? 4)
				: (steps.findLast((step) => step < this.zoom - 0.01) ?? 0.1);
	}

	/** Distinct solid colors used in the design (text, shapes, page fills), most used first. */
	get documentColors(): string[] {
		const counts = new Map<string, number>();
		const add = (color: string | undefined) => {
			if (!color || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) return;
			if (color.length === 9 && color.slice(7).toLowerCase() !== 'ff') return;
			const key = color.slice(0, 7).toLowerCase();
			counts.set(key, (counts.get(key) ?? 0) + 1);
		};
		for (const page of this.document?.pages ?? []) {
			if (page.background?.type === 'solid' || !page.background) add(page.background_color);
			for (const stop of page.background?.gradient?.stops ?? []) add(stop.color);
			for (const layer of page.layers) {
				add(layer.text?.color);
				for (const run of layer.text?.runs ?? []) add(run.color);
				add(layer.shape?.fill);
				if (layer.shape?.stroke_width) add(layer.shape.stroke);
			}
		}
		return [...counts.entries()]
			.sort((left, right) => right[1] - left[1])
			.slice(0, 12)
			.map(([color]) => color);
	}

	setBrandKit(brandKit: ImageEditorBrandKit | null): void {
		this.brandKit = brandKit;
	}

	/** Recolors and re-fonts the design from the brand kit as one undoable step. Returns the change count. */
	applyBrand(
		scope: 'all' | 'page' = 'all',
		paletteOverride?: Parameters<typeof applyImageEditorBrand>[4]
	): number {
		const kit = this.brandKit;
		if (!kit || !this.document) return 0;
		const pageIDs = new Set(
			scope === 'all' ? this.document.pages.map((page) => page.id) : [this.activePageID]
		);
		let changes = 0;
		this.mutate(m.image_editor_apply_brand(), (document) => {
			changes = applyImageEditorBrand(
				document,
				kit,
				pageIDs,
				(layer, page) => layerIsEffectivelyLocked(layer, page.layers),
				paletteOverride
			);
		});
		return changes;
	}

	applyBrandTextStyle(style: ImageEditorBrandTextStyle): ImageEditorPartialApplicationResult {
		const ids = new SvelteSet(this.selectedLayerIDs);
		const result: ImageEditorPartialApplicationResult = {
			applied: 0,
			skippedLocked: 0,
			skippedUnsupported: 0
		};
		for (const layer of this.selectedLayers) {
			if (this.isLayerLocked(layer.id)) result.skippedLocked += 1;
			else if (!layer.text) result.skippedUnsupported += 1;
			else result.applied += 1;
		}
		this.mutate(m.image_editor_apply_text_style(), (document) => {
			const page = document.pages.find((candidate) => candidate.id === this.activePageID);
			if (!page) return;
			for (const layer of page.layers) {
				if (!ids.has(layer.id) || layerIsEffectivelyLocked(layer, page.layers) || !layer.text)
					continue;
				layer.text = {
					...layer.text,
					font_family: style.font_family,
					font_asset_id: style.font_asset_id,
					font_weight: style.font_weight,
					font_style: style.font_style === 'italic' ? 'italic' : 'normal',
					font_size: style.font_size,
					color: style.color,
					line_height: style.line_height,
					letter_spacing: style.letter_spacing
				};
			}
		});
		return result;
	}

	/** Only the canvas and the slider see a drag. Pending saves keep the authored document. */
	opacityPreview = $state<number | null>(null);
	get canvasDocument(): ImageEditorDocument | null {
		const opacity = this.opacityPreview;
		if (opacity === null || !this.canEdit || !this.document) return this.document;
		return imageEditorImmer.produce(this.document, (draft) => this.applyOpacity(draft, opacity));
	}

	private applyOpacity(document: ImageEditorDocument, opacity: number): void {
		const page = document.pages.find((candidate) => candidate.id === this.activePageID);
		if (!page) return;
		const ids = new Set(this.selectedLayerIDs);
		for (const layer of page.layers) {
			if (ids.has(layer.id) && !layerIsEffectivelyLocked(layer, page.layers))
				layer.opacity = Math.max(0, Math.min(1, opacity));
		}
	}

	updateSelectedOpacity(opacity: number): ImageEditorPartialApplicationResult {
		this.opacityPreview = null;
		const result: ImageEditorPartialApplicationResult = {
			applied: 0,
			skippedLocked: 0,
			skippedUnsupported: 0
		};
		for (const layer of this.selectedLayers) {
			if (this.isLayerLocked(layer.id)) result.skippedLocked += 1;
			else result.applied += 1;
		}
		this.mutate(m.image_editor_change_opacity(), (document) =>
			this.applyOpacity(document, opacity)
		);
		return result;
	}

	setRecentColors(colors: string[]): void {
		this.recentColors = [
			...new Set(
				colors.map((color) => color.toLowerCase()).filter((color) => /^#[0-9a-f]{6}$/.test(color))
			)
		].slice(0, 8);
	}

	rememberColor(color: string): void {
		if (!/^#[0-9a-f]{6}$/i.test(color)) return;
		this.setRecentColors([color, ...this.recentColors]);
		try {
			localStorage.setItem(
				'openpost-image-editor-recent-colors-v1',
				JSON.stringify(this.recentColors)
			);
		} catch {
			// Recent colors are a convenience when browser storage is unavailable.
		}
	}

	applySampledColor(color: string, alpha: number): void {
		const opacity = Math.max(0, Math.min(1, alpha / 255));
		this.paintColor = color;
		this.paintOpacity = opacity;
		this.rememberColor(color);
		if (this.eyedropperTarget === 'foreground') return;
		const colorWithAlpha = `${color}${Math.round(opacity * 255)
			.toString(16)
			.padStart(2, '0')}`;
		if (this.eyedropperTarget === 'page_background') {
			this.setPageBackground({ type: 'solid', color, opacity });
			return;
		}
		const ids = new SvelteSet(this.selectedLayerIDs);
		this.mutate(m.image_editor_apply_sampled_color(), (document) => {
			const page = document.pages.find((candidate) => candidate.id === this.activePageID);
			if (!page) return;
			for (const layer of page.layers) {
				if (!ids.has(layer.id) || layerIsEffectivelyLocked(layer, page.layers)) continue;
				if (this.eyedropperTarget === 'selected_fill') {
					if (layer.shape) layer.shape.fill = colorWithAlpha;
					else if (layer.text) layer.text.color = colorWithAlpha;
					else if (layer.paint) {
						layer.paint.color = color;
						layer.paint.opacity = opacity;
					}
				} else if (this.eyedropperTarget === 'selected_stroke') {
					if (layer.shape) layer.shape.stroke = colorWithAlpha;
					else if (layer.text) layer.text.stroke_color = colorWithAlpha;
				}
			}
		});
	}

	private selectionBounds(layers = this.selectedLayers): ImageEditorLayerBounds {
		const x = Math.min(...layers.map((layer) => layer.transform.x));
		const y = Math.min(...layers.map((layer) => layer.transform.y));
		const right = Math.max(...layers.map((layer) => layer.transform.x + layer.transform.width));
		const bottom = Math.max(...layers.map((layer) => layer.transform.y + layer.transform.height));
		return { x, y, width: right - x, height: bottom - y };
	}

	private reconcileSelection(): void {
		const ids = new SvelteSet(this.activePage?.layers.map((layer) => layer.id) ?? []);
		this.selectedLayerIDs = this.selectedLayerIDs.filter((id) => ids.has(id));
		if (!ids.has(this.selectionAnchorID)) this.selectionAnchorID = '';
	}

	private historyContext(): ImageEditorHistoryContext {
		return {
			activePageID: this.activePageID,
			selectedLayerIDs: [...this.selectedLayerIDs],
			selectionAnchorID: this.selectionAnchorID,
			activeTool: this.activeTool,
			selectionMode: this.selectionMode,
			pixelSelection: this.pixelSelection
				? {
						...this.pixelSelection,
						data: this.pixelSelection.data,
						targetLayerIDs: [...this.pixelSelection.targetLayerIDs]
					}
				: null,
			zoom: this.zoom,
			panX: this.panX,
			panY: this.panY
		};
	}

	private restoreHistoryContext(context: ImageEditorHistoryContext): void {
		this.activePageID = this.document?.pages.some((page) => page.id === context.activePageID)
			? context.activePageID
			: (this.document?.pages[0]?.id ?? '');
		this.selectedLayerIDs = [...context.selectedLayerIDs];
		this.selectionAnchorID = context.selectionAnchorID;
		this.activeTool = context.activeTool;
		this.selectionMode = context.selectionMode;
		this.pixelSelection = context.pixelSelection
			? {
					...context.pixelSelection,
					data: context.pixelSelection.data,
					targetLayerIDs: [...context.pixelSelection.targetLayerIDs]
				}
			: null;
		this.zoom = context.zoom;
		this.panX = context.panX;
		this.panY = context.panY;
		this.reconcileSelection();
	}

	private layerSelectionOrder(): string[] {
		const page = this.activePage;
		if (!page) return [];
		const byParent = new Map<string, ImageEditorLayer[]>();
		for (const layer of page.layers) {
			const parent = layer.parent_id ?? '';
			const children = byParent.get(parent) ?? [];
			children.push(layer);
			byParent.set(parent, children);
		}
		const ordered: string[] = [];
		const append = (parentID: string): void => {
			for (const layer of [...(byParent.get(parentID) ?? [])].reverse()) {
				ordered.push(layer.id);
				append(layer.id);
			}
		};
		append('');
		return ordered;
	}

	private selectedRootLayers(): ImageEditorLayer[] {
		const selected = new SvelteSet(this.selectedLayerIDs);
		return this.selectedLayers.filter((layer) => {
			let parentID = layer.parent_id;
			while (parentID) {
				if (selected.has(parentID)) return false;
				parentID = this.activePage?.layers.find(
					(candidate) => candidate.id === parentID
				)?.parent_id;
			}
			return true;
		});
	}

	private idsWithDescendants(rootIDs: string[]): SvelteSet<string> {
		const ids = new SvelteSet(rootIDs);
		const layers = this.activePage?.layers ?? [];
		let changed = true;
		while (changed) {
			changed = false;
			for (const layer of layers) {
				if (layer.parent_id && ids.has(layer.parent_id) && !ids.has(layer.id)) {
					ids.add(layer.id);
					changed = true;
				}
			}
		}
		return ids;
	}

	private selectedWithDescendants(): SvelteSet<string> {
		return this.idsWithDescendants(this.selectedRootLayers().map((layer) => layer.id));
	}

	private applyTransformToLayer(
		page: ImageEditorPage,
		layer: ImageEditorLayer,
		updates: Partial<ImageEditorLayer['transform']>
	): void {
		if (layer.type !== 'group') {
			Object.assign(layer.transform, updates);
			this.recalculateAncestorBounds(page, layer.parent_id);
			return;
		}
		const previous = { ...layer.transform };
		const next = { ...previous, ...updates };
		const scaleX = previous.width > 0 ? next.width / previous.width : 1;
		const scaleY = previous.height > 0 ? next.height / previous.height : 1;
		const rotationDelta = next.rotation - previous.rotation;
		const radians = (rotationDelta * Math.PI) / 180;
		const descendants = new SvelteSet<string>();
		let changed = true;
		while (changed) {
			changed = false;
			for (const candidate of page.layers) {
				if (
					candidate.parent_id &&
					(candidate.parent_id === layer.id || descendants.has(candidate.parent_id)) &&
					!descendants.has(candidate.id)
				) {
					descendants.add(candidate.id);
					changed = true;
				}
			}
		}
		for (const child of page.layers) {
			if (!descendants.has(child.id)) continue;
			const relativeX = (child.transform.x - previous.x) * scaleX;
			const relativeY = (child.transform.y - previous.y) * scaleY;
			child.transform.x = next.x + relativeX * Math.cos(radians) - relativeY * Math.sin(radians);
			child.transform.y = next.y + relativeX * Math.sin(radians) + relativeY * Math.cos(radians);
			child.transform.width *= scaleX;
			child.transform.height *= scaleY;
			if (child.text) child.text = scaleImageEditorText(child.text, Math.min(scaleX, scaleY));
			child.transform.rotation = normalizeImageEditorRotation(
				child.transform.rotation + rotationDelta
			);
			if (updates.flip_x !== undefined && updates.flip_x !== previous.flip_x) {
				child.transform.flip_x = !child.transform.flip_x;
			}
			if (updates.flip_y !== undefined && updates.flip_y !== previous.flip_y) {
				child.transform.flip_y = !child.transform.flip_y;
			}
		}
		Object.assign(layer.transform, next);
		this.recalculateAncestorBounds(page, layer.parent_id);
	}

	private recalculateAncestorBounds(page: ImageEditorPage, parentID?: string): void {
		const visited = new Set<string>();
		let currentID = parentID;
		while (currentID && !visited.has(currentID)) {
			visited.add(currentID);
			const group = page.layers.find((layer) => layer.id === currentID && layer.type === 'group');
			if (!group) break;
			const children = page.layers.filter((layer) => layer.parent_id === group.id);
			if (children.length > 0) {
				Object.assign(group.transform, boundsForLayers(children));
			}
			currentID = group.parent_id;
		}
	}

	private recalculateAllGroupBounds(page: ImageEditorPage): void {
		const childrenByParent = new Map<string, ImageEditorLayer[]>();
		for (const layer of page.layers) {
			if (!layer.parent_id) continue;
			const children = childrenByParent.get(layer.parent_id) ?? [];
			children.push(layer);
			childrenByParent.set(layer.parent_id, children);
		}
		for (const group of imageEditorLayerRenderOrder(page.layers)) {
			if (group.type !== 'group') continue;
			const children = childrenByParent.get(group.id);
			if (children?.length) Object.assign(group.transform, boundsForLayers(children));
		}
	}
}

/** A cropped picture has a fractional width; the brush keeps it and a pixel mask rounds it. */
function sameEraseMaskSize(
	mask: Pick<NonNullable<ImageEditorLayer['erase_mask']>, 'source_width' | 'source_height'>,
	width: number,
	height: number
): boolean {
	return Math.abs(mask.source_width - width) < 1 && Math.abs(mask.source_height - height) < 1;
}

function boundsForLayers(layers: ImageEditorLayer[]): ImageEditorLayerBounds {
	const x = Math.min(...layers.map((layer) => layer.transform.x));
	const y = Math.min(...layers.map((layer) => layer.transform.y));
	const right = Math.max(...layers.map((layer) => layer.transform.x + layer.transform.width));
	const bottom = Math.max(...layers.map((layer) => layer.transform.y + layer.transform.height));
	return { x, y, width: right - x, height: bottom - y };
}

/** A text layer's automatic name: its first line, trimmed to a readable length. */
export function imageEditorTextLayerName(text: string): string {
	const line =
		text
			.split('\n')
			.find((candidate) => candidate.trim())
			?.trim() ?? '';
	const words = line.replace(/\s+/g, ' ');
	const graphemes = Array.from(words);
	return graphemes.length > 40 ? `${graphemes.slice(0, 39).join('').trimEnd()}…` : words;
}

function fitImageSize(
	sourceWidth: number,
	sourceHeight: number,
	maxWidth: number,
	maxHeight: number
): ImageEditorSize {
	const fitScale = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight);
	const minimumScale = 80 / Math.min(sourceWidth, sourceHeight);
	const scale = Math.min(fitScale, Math.max(1, minimumScale));
	return {
		width: Math.max(1, sourceWidth * scale),
		height: Math.max(1, sourceHeight * scale)
	};
}

export function provideImageEditor(editor: ImageEditorController): ImageEditorController {
	setContext(IMAGE_EDITOR_CONTEXT, editor);
	return editor;
}

export function useImageEditor(): ImageEditorController {
	const editor = getContext<ImageEditorController>(IMAGE_EDITOR_CONTEXT);
	if (!editor) throw new Error('OpenPost Image Editor editor context is missing.');
	return editor;
}
