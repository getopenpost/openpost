/**
 * Makes the frames a software video encoder reads. Most frames of a timeline are a decoded frame
 * with little or nothing on top, and those never need the canvas: its way to RGB, to the GPU and
 * back costs more than everything else around the encoder.
 *
 * An encoder starts a new stream when the colour space of its frames changes, so every picture
 * from here, drawn or not, is in VIDEO_COLOR_SPACE.
 */
import { canEncodeVideo, type VideoCodec } from 'mediabunny';
import {
	drawTransformedLayer,
	transitionPresentation,
	applyLayerTransform,
	type StackLayerSource,
	type StackTransitionParticipant
} from './canvas-stack-compositor';
import { isPlainItem, isSmallCover } from './picture-layers';
import { frameOf } from '../demo/demo-frame';
import { hasMotionProcessing, motionFrameOf } from '../motion/frame-state';
import { drawCursor } from '../demo/cursor-render';
import { mediaDrawGeometry } from './render-geometry';
import { PlanarCanvasReader } from './planar-canvas-reader';
import { canReadFrame, isAlphaFrameFormat } from './planar-frame-reader';
import {
	PlanarCompositor,
	type PlanarPlacement,
	type Region,
	type RunEffects
} from './planar-compositor';
import {
	dirtyRegions,
	dirtyToUnchanged,
	markPixelRectDirty,
	markRegionDirty
} from './damage-rects';
import { planarEffects } from './planar-effects';
import { blurHalvings } from './planar-kernel/resample-filters';
import { hidesPicture, planarPlacement, showsWholeSource } from './planar-placement';
import { fadeScale, fadeWeight } from '../transitions/renderers/basic';
import type { Project, TimelineItem, TimelineTransition } from '../project/types';
import {
	blendPicturePatch,
	createPicturePatch,
	PatchMemory,
	repaintPicturePatch,
	translatePicturePatch,
	updatePicturePatch,
	VIDEO_COLOR_SPACE,
	type PicturePatch,
	type PixelRect
} from './planar-picture';
import { mergeVerticalBand, opaqueFullWidthBand, type VerticalBand } from './planar-fast-paths';

export interface PictureLayerSource extends StackLayerSource {
	/** Known to have no see-through parts. */
	opaque?: boolean;
	/**
	 * Set on a frame just as the decoder gave it: the quarters clockwise it has to be turned. Its
	 * own size may differ from the layer's. `drawable` gives the one for the canvas.
	 */
	turns?: number;
	drawable?: () => Promise<PictureLayerSource | null>;
	/** Changes with the pixels when the source object stays the same. */
	revision?: number;
	/** Set when only this part differs from an earlier revision. */
	change?: { since: number; area: PixelRect };
	/** Conservative painted bounds inside the source when most of the raster is transparent. */
	contentBounds?: PixelRect;
	/** Opaque `#rrggbb` fill for plain rectangle shapes painted directly via `fillPlane`. */
	solidColor?: string;
}

export interface PictureLayer extends StackTransitionParticipant {
	source: PictureLayerSource | null;
}

export interface PictureTransition {
	transition: TimelineTransition;
	progress: number;
	outgoing: PictureLayer;
	incoming: PictureLayer;
}

/** What a picture is made of. */
export type PictureStep = PictureLayer | PictureTransition;

/** Does what only the canvas and the GPU can. */
export interface PicturePainter {
	paintBackground: (item: TimelineItem, time: number) => StackLayerSource | null;
	runEffects: RunEffects;
}

interface CachedPatch {
	/** Null for a shadow. */
	source: CanvasImageSource | null;
	revision: number | undefined;
	placement: string;
	/** Placement without `(x, y)`, for reusing converted planes across pure even-pixel translations. */
	translationKey?: string;
	originX?: number;
	originY?: number;
	/** True when the cover area stayed strictly inside the canvas bounds (not clipped at an edge). */
	unclipped?: boolean;
	frame: number;
	/** What it looks like, and that as a patch. Missing while it has not been read. */
	picture?: CoverPicture;
}

interface CoverPicture {
	area: PixelRect;
	/** What the patch was made from. Missing after an update of only a part. */
	pixels?: Uint8ClampedArray;
	patch: PicturePatch | null;
}

/** Output of incremental damage-tracked planar compositing. */
export interface IncrementalPicture {
	/** Tight width x height I420 planes inside the compositor's memory (valid until the next compose call). */
	planes: Uint8Array<ArrayBuffer>;
	/** One byte per macroblock: 1 = unchanged since previous frame, 0 = changed. */
	unchanged: Uint8Array;
	/** Number of changed macroblocks (0 means identical frame). */
	changedCount: number;
	/** Total macroblocks in the picture. */
	mbCount: number;
	/** True when the entire picture was redrawn (first frame, global change, or >55% damage). */
	fullRedraw: boolean;
}

export interface IncrementalComposeOptions {
	/** Max per-sample delta ignored when diffing large constant-placement video layers. Defaults to 2. */
	diffThreshold?: number;
}

interface IncrementalLayerState {
	id: string;
	kind: 'background' | 'solid' | 'video' | 'image' | 'cover';
	bounds: Region | null;
	source: CanvasImageSource | null;
	placementKey: string;
	coverPatch: PicturePatch | null;
	shadowPatch: PicturePatch | null;
	pointerPatch: PicturePatch | null;
	pointerKey: string;
	diffTracked: boolean;
}

interface IncrementalFrameState {
	background: string | null;
	gradeKey: string;
	layers: IncrementalLayerState[];
}

interface PreparedIncrementalLayer extends IncrementalLayerState {
	placement: PlanarPlacement | null;
	solidColor: string | null;
	videoFrame: VideoFrame | null;
	turns: number;
}

/** Above this share of the picture, a constant-placement video uses SIMD tile diffing. */
const LARGE_DIFF_VIDEO_SHARE = 0.35;
/** Above this dirty-region area share, a full redraw is simpler and faster than clipped rectangles. */
const MAX_PARTIAL_RECTS_SHARE = 0.55;
/** Default SIMD tile diff threshold (suppresses VP9 +-1..2 convergence flicker with <2 LSB bound). */
const DEFAULT_DIFF_THRESHOLD = 2;

/** Above this share of the picture, a cover that keeps changing is cheaper to draw. */
const MAX_CHANGING_COVER = 0.25;
const PLACEMENT_TOLERANCE = 1e-3;
const MIN_IMAGE_SIZE = 16;
/** How far a shadow shows, in parts of its blur. */
const SHADOW_REACH = 1.5;
/** How far the drawing of a pointer goes from its place, in parts of its size. */
const POINTER_REACH = 1.6;

const sameRect = (left: PixelRect, right: PixelRect): boolean =>
	left.x === right.x &&
	left.y === right.y &&
	left.width === right.width &&
	left.height === right.height;

const near = (value: number, expected: number): boolean =>
	Math.abs(value - expected) < PLACEMENT_TOLERANCE;

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 4;

function isOpaque(pixels: Uint8ClampedArray): boolean {
	if (LITTLE_ENDIAN && (pixels.byteOffset & 3) === 0 && (pixels.byteLength & 3) === 0) {
		const words = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength >>> 2);
		for (let i = 0; i < words.length; i++) {
			if ((words[i]! & 0xff000000) !== 0xff000000) return false;
		}
		return true;
	}
	for (let at = 3; at < pixels.length; at += 4) if (pixels[at] !== 255) return false;
	return true;
}

/**
 * Whether frames for this encoder are best made in memory. A hardware encoder takes canvas frames
 * from the GPU, and bringing them to the CPU first would only slow it down.
 */
export async function encodesFromMemory(settings: {
	codec: VideoCodec;
	width: number;
	height: number;
	bitrate: number;
}): Promise<boolean> {
	const { codec, width, height, bitrate } = settings;
	// Chroma samples cover two pixels each way, so odd sizes keep the canvas.
	if (width % 2 !== 0 || height % 2 !== 0) return false;
	return !(await canEncodeVideo(codec, {
		width,
		height,
		bitrate,
		hardwareAcceleration: 'prefer-hardware'
	}));
}

const isPlainLayer = ({ item, masks }: PictureLayer): boolean =>
	isPlainItem(item) && !masks?.length;

const hasPictureColours = ({ colorSpace }: VideoFrame): boolean =>
	colorSpace.primaries === VIDEO_COLOR_SPACE.primaries &&
	colorSpace.transfer === VIDEO_COLOR_SPACE.transfer &&
	colorSpace.matrix === VIDEO_COLOR_SPACE.matrix &&
	colorSpace.fullRange === VIDEO_COLOR_SPACE.fullRange;

/** The decoded frame of a layer that shows exactly that frame and hides everything below it. */
export function untouchedVideoFrame(
	layer: PictureLayer,
	width: number,
	height: number
): VideoFrame | null {
	const { source } = layer;
	if (
		layer.item.type !== 'video' ||
		!source ||
		source.turns ||
		frameOf(layer.item)?.pointer ||
		motionFrameOf(layer.item)
	)
		return null;
	const frame = source.source;
	if (
		!(frame instanceof VideoFrame) ||
		(frame.format !== 'I420' && frame.format !== 'NV12' && frame.format !== null) ||
		frame.visibleRect?.width !== width ||
		frame.visibleRect.height !== height ||
		frame.displayWidth !== width ||
		frame.displayHeight !== height ||
		!hasPictureColours(frame)
	)
		return null;
	const placement = planarPlacement(layer, width, height);
	return placement && showsWholeSource(placement, width, height) ? frame : null;
}

function hasCropInsets(crop: TimelineItem['crop']): boolean {
	if (!crop) return false;
	return (
		(crop.left ?? 0) !== 0 ||
		(crop.right ?? 0) !== 0 ||
		(crop.top ?? 0) !== 0 ||
		(crop.bottom ?? 0) !== 0
	);
}

/**
 * True when every frame in `[startFrame, endFrame)` is a plain, unscaled full-frame video clip
 * with no overlays, effects, transitions, or gaps, so hardware exports can hand decoded frames
 * straight to `VideoEncoder` in `VIDEO_COLOR_SPACE` without touching a drawing canvas or mixing
 * limited-range and full-range stream headers across segments.
 */
export function projectCanBypassCanvas(
	project: Project,
	options: {
		width: number;
		height: number;
		startFrame: number;
		endFrame: number;
		burnSubtitles: boolean;
	}
): boolean {
	const { width, height, startFrame, endFrame, burnSubtitles } = options;
	if (endFrame <= startFrame) return false;
	if (width % 2 !== 0 || height % 2 !== 0) return false;
	if (project.metadata.width !== width || project.metadata.height !== height) return false;

	const timeline = project.timeline;
	const items = timeline?.items ?? [];
	if (items.length === 0) return false;

	const itemById = new Map(items.map((item) => [item.id, item]));
	for (const transition of timeline?.transitions ?? []) {
		if (transition.durationInFrames <= 0) continue;
		const fromItem = itemById.get(transition.fromItemId);
		const toItem = itemById.get(transition.toItemId);
		const overlapStart = fromItem
			? Math.min(fromItem.from + fromItem.durationInFrames, toItem?.from ?? Infinity) -
				transition.durationInFrames
			: 0;
		const overlapEnd = toItem
			? Math.max(fromItem ? fromItem.from + fromItem.durationInFrames : 0, toItem.from) +
				transition.durationInFrames
			: Infinity;
		if (overlapEnd > startFrame && overlapStart < endFrame) return false;
	}

	const videoSpans: Array<{ from: number; end: number }> = [];
	for (const item of items) {
		if (item.disabled) continue;
		const itemEnd = item.from + item.durationInFrames;
		if (itemEnd <= startFrame || item.from >= endFrame) continue;
		if (item.type === 'audio') continue;
		if (item.type === 'subtitle' && !burnSubtitles) continue;
		if (item.type === 'adjustment') {
			if (item.effects?.some((effect) => effect.enabled)) return false;
			continue;
		}
		if (item.type !== 'video') return false;
		if (item.isReversed || item.demo || item.callout) return false;
		if (hasMotionProcessing(item)) return false;
		if (item.isMask || item.maskType !== undefined) return false;
		if ((item.fadeIn ?? 0) > 0 || (item.fadeOut ?? 0) > 0) return false;
		if (item.keyframes && Object.keys(item.keyframes).length > 0) return false;
		if (!isPlainItem(item) || hasCropInsets(item.crop)) return false;
		const t = item.transform;
		if (t) {
			if (
				(t.opacity ?? 1) !== 1 ||
				(t.x ?? 0) !== 0 ||
				(t.y ?? 0) !== 0 ||
				(t.rotation ?? 0) % 360 !== 0 ||
				(t.scaleX ?? 1) !== 1 ||
				(t.scaleY ?? 1) !== 1 ||
				t.flipHorizontal === true ||
				t.flipVertical === true ||
				(t.cornerRadius ?? 0) !== 0
			) {
				return false;
			}
			if (t.width !== undefined && Math.abs(t.width - width) > 0.5) return false;
			if (t.height !== undefined && Math.abs(t.height - height) > 0.5) return false;
		}
		if (
			item.sourceWidth &&
			item.sourceHeight &&
			(item.sourceWidth !== width || item.sourceHeight !== height)
		) {
			return false;
		}
		videoSpans.push({ from: item.from, end: itemEnd });
	}
	if (videoSpans.length === 0) return false;
	videoSpans.sort((left, right) => left.from - right.from);
	let covered = startFrame;
	for (const span of videoSpans) {
		if (span.from > covered) return false;
		if (span.end > covered) covered = span.end;
		if (covered >= endFrame) return true;
	}
	return covered >= endFrame;
}

/** The corner of a layer whose own pixels land on whole ones of the picture, unscaled. */
function pixelForPixel(
	layer: PictureLayer,
	width: number,
	height: number
): { x: number; y: number } | null {
	const placement = planarPlacement(layer, width, height);
	if (!placement || placement.alpha !== 1 || placement.radius > 0) return null;
	const own = {
		x: Math.round(placement.media.x),
		y: Math.round(placement.media.y),
		width: layer.source!.width,
		height: layer.source!.height
	};
	const same = ({ media, clip, box }: PlanarPlacement): boolean =>
		[media, clip, box].every(
			(rect) =>
				near(rect.x, own.x) &&
				near(rect.y, own.y) &&
				near(rect.width, own.width) &&
				near(rect.height, own.height)
		);
	return same(placement) ? own : null;
}

/** The even-sized part of the picture a layer can paint, or null when only the canvas can tell. */
export function coverArea(layer: PictureLayer, width: number, height: number): PixelRect | null {
	const { source, item } = layer;
	if (!source || !isSmallCover(item) || !isPlainLayer(layer)) return null;
	const transform = item.transform ?? {};
	const geometry = mediaDrawGeometry(item, source.width, source.height, width, height);
	const angle = ((transform.rotation ?? 0) * Math.PI) / 180;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	const scaleX = (transform.flipHorizontal ? -1 : 1) * (transform.scaleX ?? 1);
	const scaleY = (transform.flipVertical ? -1 : 1) * (transform.scaleY ?? 1);
	let x0 = 0;
	let y0 = 0;
	let x1 = geometry.drawWidth;
	let y1 = geometry.drawHeight;
	if (source.contentBounds) {
		const bounds = source.contentBounds;
		const unitX = geometry.mediaRect.width / Math.max(1, geometry.sourceWidth);
		const unitY = geometry.mediaRect.height / Math.max(1, geometry.sourceHeight);
		const bx0 = geometry.mediaRect.x + (bounds.x - geometry.sourceX) * unitX;
		const by0 = geometry.mediaRect.y + (bounds.y - geometry.sourceY) * unitY;
		x0 = Math.max(0, geometry.viewportRect.x, bx0);
		y0 = Math.max(0, geometry.viewportRect.y, by0);
		x1 = Math.min(
			geometry.drawWidth,
			geometry.viewportRect.x + geometry.viewportRect.width,
			bx0 + bounds.width * unitX
		);
		y1 = Math.min(
			geometry.drawHeight,
			geometry.viewportRect.y + geometry.viewportRect.height,
			by0 + bounds.height * unitY
		);
		if (x1 <= x0 || y1 <= y0) return { x: 0, y: 0, width: 0, height: 0 };
	}
	let left = Infinity;
	let top = Infinity;
	let right = -Infinity;
	let bottom = -Infinity;
	for (const cornerX of [x0, x1])
		for (const cornerY of [y0, y1]) {
			const x = (cornerX - geometry.anchorX) * scaleX;
			const y = (cornerY - geometry.anchorY) * scaleY;
			const pictureX = geometry.centerX + x * cos - y * sin;
			const pictureY = geometry.centerY + x * sin + y * cos;
			left = Math.min(left, pictureX);
			right = Math.max(right, pictureX);
			top = Math.min(top, pictureY);
			bottom = Math.max(bottom, pictureY);
		}
	// One more pixel each way for smoothed edges, then whole chroma samples.
	const x = Math.max(0, Math.floor((left - 1) / 2) * 2);
	const y = Math.max(0, Math.floor((top - 1) / 2) * 2);
	return {
		x,
		y,
		width: Math.max(0, Math.min(width, Math.ceil((right + 1) / 2) * 2) - x),
		height: Math.max(0, Math.min(height, Math.ceil((bottom + 1) / 2) * 2) - y)
	};
}

export class VideoPictureComposer {
	/** Copied pictures never need it. */
	private planes: Uint8Array<ArrayBuffer> | null = null;
	/** Undefined until a drawn canvas needs it: it takes a GPU context. */
	private reader: PlanarCanvasReader | null | undefined;
	/** Undefined until a picture is drawn in memory. */
	private compositor: PlanarCompositor | null = null;
	private readonly images = new Map<
		string,
		{ image: ImageBitmap; width: number; height: number }
	>();
	private readonly opaqueImages = new WeakMap<ImageBitmap, boolean>();
	private scratchContext: OffscreenCanvasRenderingContext2D | null = null;
	private readonly patches = new Map<string, CachedPatch>();
	private readonly memory = new PatchMemory();
	/** Patches of the last composed picture. */
	private composed: readonly PicturePatch[] = [];
	/** Previous frame state for incremental damage-tracked compositing. */
	private incremental: IncrementalFrameState | null = null;
	private lastIncrementalFrame = -Infinity;
	private dirtyMbs: Uint8Array | null = null;
	private unchangedMbs: Uint8Array | null = null;
	private lastComposePath: 'none' | 'planar' | 'untouched' | 'canvas' = 'none';
	private lastPassthrough = false;

	get lastComposeWasPassthrough(): boolean {
		return this.lastPassthrough;
	}

	/** `painter` is only asked for when a picture needs it. */
	constructor(
		private readonly width: number,
		private readonly height: number,
		private readonly painter: () => PicturePainter
	) {}

	private pictureBytes(): Uint8Array<ArrayBuffer> {
		return (this.planes ??= new Uint8Array(PlanarCanvasReader.byteLength(this.width, this.height)));
	}

	/** Clear incremental damage state so the next `composeIncremental` draws a full reference frame. */
	resetIncremental(): void {
		this.incremental = null;
		this.lastIncrementalFrame = -Infinity;
	}

	/**
	 * Lightweight 1 KB luma fingerprint of the last `compose()` result, `'untouched'` when a
	 * single video frame bypassed compositing, or `null` when the canvas fallback was used.
	 */
	probeFingerprint(): Uint8Array | 'untouched' | null {
		if (this.lastComposePath === 'planar') return this.compositor?.sampleLumaGrid() ?? null;
		if (this.lastComposePath === 'untouched') return 'untouched';
		return null;
	}

	/**
	 * The finished picture of these steps, bottom first, with `effects` over all of it, or null when
	 * they need the canvas. The caller owns the returned frame.
	 */
	async compose(
		steps: readonly PictureStep[],
		frame: number,
		background: string | null,
		effects?: TimelineItem['effects']
	): Promise<VideoFrame | null> {
		this.resetIncremental();
		this.lastComposePath = 'none';
		this.lastPassthrough = false;
		this.forgetPatches(frame);
		const grade = planarEffects(effects);
		if (!grade || grade.blur) return null;
		const [first, ...others] = steps;
		if (first && !('transition' in first) && others.length === 0 && !grade.look) {
			const untouched = untouchedVideoFrame(first, this.width, this.height);
			if (untouched) {
				this.lastComposePath = 'untouched';
				this.lastPassthrough = true;
				return untouched.clone();
			}
		}
		if (steps.some((step) => this.needsCanvas(step))) return null;

		this.compositor ??= new PlanarCompositor(this.width, this.height, (effects, pixels) =>
			this.painter().runEffects(effects, pixels)
		);
		const { compositor } = this;
		const patches: PicturePatch[] = [];
		const draw = (layer: PictureLayer, occluded: VerticalBand | null = null): Promise<boolean> =>
			this.drawLayer(layer, frame, patches, occluded);
		const filled =
			first && !('transition' in first) && hidesPicture(first, this.width, this.height);
		if (!filled && !compositor.begin(background)) return null;
		let occludedByStep: Array<VerticalBand | null> | null = null;
		if (steps.length > 1) {
			occludedByStep = new Array<VerticalBand | null>(steps.length).fill(null);
			let band: VerticalBand | null = null;
			for (let i = steps.length - 1; i >= 0; i--) {
				occludedByStep[i] = band;
				const step = steps[i]!;
				band =
					'transition' in step
						? null
						: mergeVerticalBand(band, opaqueFullWidthBand(step, this.width, this.height));
			}
		}
		for (let i = 0; i < steps.length; i++) {
			const step = steps[i]!;
			if (!('transition' in step)) {
				if (!(await draw(step, occludedByStep ? occludedByStep[i] : null))) return null;
				continue;
			}
			const { outgoing, incoming } = step;
			// A timing curve can go past its ends. The canvas stops there too.
			const progress = Math.max(0, Math.min(1, step.progress));
			compositor.split();
			if (!(await draw(outgoing))) return null;
			compositor.swap();
			if (!(await draw(incoming))) return null;
			compositor.dissolve(
				fadeScale(progress, false),
				fadeScale(progress, true),
				fadeWeight(progress, true)
			);
		}
		if (grade.look && !compositor.grade(grade.look)) return null;
		this.recycle(this.composed);
		this.composed = patches;
		this.lastComposePath = 'planar';
		return this.frameFromPlanes(compositor.finish());
	}

	/**
	 * Compose incrementally into the compositor's persistent I420 buffer, redrawing only regions
	 * affected by changed layers or changed video macroblocks. Returns null when the canvas is needed.
	 */
	async composeIncremental(
		steps: readonly PictureStep[],
		frame: number,
		background: string | null,
		effects?: TimelineItem['effects'],
		options: IncrementalComposeOptions = {}
	): Promise<IncrementalPicture | null> {
		this.forgetPatches(frame);
		const grade = planarEffects(effects);
		if (!grade || grade.blur) {
			this.resetIncremental();
			return null;
		}
		if (steps.some((step) => this.needsCanvas(step))) {
			this.resetIncremental();
			return null;
		}
		this.compositor ??= new PlanarCompositor(this.width, this.height, (fx, pixels) =>
			this.painter().runEffects(fx, pixels)
		);
		const { compositor } = this;
		const mbWidth = Math.ceil(this.width / 16);
		const mbHeight = Math.ceil(this.height / 16);
		const mbCount = mbWidth * mbHeight;
		const dirtyMbs = (this.dirtyMbs ??= new Uint8Array(mbCount));
		const unchangedMbs = (this.unchangedMbs ??= new Uint8Array(mbCount));

		// Transitions dissolve two full copies: draw full frame in memory and reset incremental state.
		if (steps.some((step) => 'transition' in step)) {
			this.resetIncremental();
			const patches: PicturePatch[] = [];
			const draw = (layer: PictureLayer): Promise<boolean> => this.drawLayer(layer, frame, patches);
			const [first] = steps;
			const filled =
				first && !('transition' in first) && hidesPicture(first, this.width, this.height);
			if (!filled && !compositor.begin(background)) return null;
			for (const step of steps) {
				if (!('transition' in step)) {
					if (!(await draw(step))) return null;
					continue;
				}
				const progress = Math.max(0, Math.min(1, step.progress));
				compositor.split();
				if (!(await draw(step.outgoing))) return null;
				compositor.swap();
				if (!(await draw(step.incoming))) return null;
				compositor.dissolve(
					fadeScale(progress, false),
					fadeScale(progress, true),
					fadeWeight(progress, true)
				);
			}
			if (grade.look && !compositor.grade(grade.look)) return null;
			this.recycleUnused(patches);
			unchangedMbs.fill(0);
			return {
				planes: compositor.finish(),
				unchanged: unchangedMbs,
				changedCount: mbCount,
				mbCount,
				fullRedraw: true
			};
		}

		const prev =
			this.incremental && this.lastIncrementalFrame === frame - 1 ? this.incremental : null;
		const gradeKey = grade.look?.key ?? '';
		const globalChanged = !prev || prev.background !== background || prev.gradeKey !== gradeKey;
		const prevById = new Map<string, { layer: IncrementalLayerState; index: number }>();
		if (prev) {
			for (let i = 0; i < prev.layers.length; i++) {
				prevById.set(prev.layers[i]!.id, { layer: prev.layers[i]!, index: i });
			}
		}

		dirtyMbs.fill(0);
		let forceFullRedraw = globalChanged;
		const diffThreshold = options.diffThreshold ?? DEFAULT_DIFF_THRESHOLD;
		const totalPixels = this.width * this.height;
		const prepared: PreparedIncrementalLayer[] = [];
		const activePatches: PicturePatch[] = [];
		const layers: PictureLayer[] = [];
		for (const step of steps) {
			if (!('transition' in step)) layers.push(step);
		}

		for (const layer of layers) {
			const { item, source } = layer;
			const prevEntry = prevById.get(item.id)?.layer;

			if (item.type === 'background') {
				const placement = this.prepareBackground(layer);
				if (!placement) {
					this.resetIncremental();
					return null;
				}
				const bounds = compositor.shownRegion(placement);
				prepared.push({
					id: item.id,
					kind: 'background',
					bounds,
					source: null,
					placementKey: JSON.stringify([item.background, placement]),
					coverPatch: null,
					shadowPatch: null,
					pointerPatch: null,
					pointerKey: '',
					diffTracked: false,
					placement,
					solidColor: null,
					videoFrame: null,
					turns: 0
				});
				continue;
			}

			if (source?.solidColor) {
				const placement = planarPlacement(layer, this.width, this.height);
				if (!placement || placement.first || placement.blur || placement.look) {
					this.resetIncremental();
					return null;
				}
				const bounds = compositor.shownRegion(placement);
				prepared.push({
					id: item.id,
					kind: 'solid',
					bounds,
					source: null,
					placementKey: JSON.stringify([source.solidColor, placement]),
					coverPatch: null,
					shadowPatch: null,
					pointerPatch: null,
					pointerKey: '',
					diffTracked: false,
					placement,
					solidColor: source.solidColor,
					videoFrame: null,
					turns: 0
				});
				continue;
			}

			const picture = source?.source ?? null;
			const placement =
				picture instanceof VideoFrame || picture instanceof ImageBitmap
					? planarPlacement(layer, this.width, this.height)
					: null;

			if (placement && picture instanceof VideoFrame) {
				let shadowPatch: PicturePatch | null = null;
				if (item.clipShadow) {
					const sp = this.shadowPatch(item, placement, frame);
					if (sp === undefined) {
						this.resetIncremental();
						return null;
					}
					shadowPatch = sp;
					if (shadowPatch) activePatches.push(shadowPatch);
				}

				const pointer = frameOf(item)?.pointer;
				const pointerKey = pointer
					? JSON.stringify([pointer, item.transform, layer.alpha, placement.box, placement.clip])
					: '';
				let pointerPatch: PicturePatch | null = null;
				if (pointer) {
					if (prevEntry && prevEntry.pointerKey === pointerKey && prevEntry.pointerPatch) {
						pointerPatch = prevEntry.pointerPatch;
					} else {
						pointerPatch = this.pointerPatch(layer, placement);
					}
					if (pointerPatch) activePatches.push(pointerPatch);
				}

				const turns = source!.turns ?? 0;
				const bounds = compositor.shownRegion(placement);
				const placementKey = JSON.stringify([placement, turns]);
				const area = bounds ? (bounds.right - bounds.left) * (bounds.bottom - bounds.top) : 0;
				const diffTracked =
					area > totalPixels * LARGE_DIFF_VIDEO_SHARE &&
					!isAlphaFrameFormat(picture.format) &&
					!placement.first &&
					!placement.stabilization &&
					!placement.hideAreas?.length;

				if (diffTracked) {
					const sameSlot =
						!globalChanged &&
						prevEntry?.kind === 'video' &&
						prevEntry.diffTracked &&
						prevEntry.placementKey === placementKey;
					if (!sameSlot) {
						if (!(await compositor.primeDiffSource(item.id, picture, turns, placement))) {
							this.resetIncremental();
							return null;
						}
						forceFullRedraw = true;
					} else if (picture === prevEntry.source) {
						compositor.keep(item.id);
					} else {
						const diff = await compositor.diffVideoFrame(
							item.id,
							picture,
							turns,
							placement,
							diffThreshold,
							dirtyMbs
						);
						if (!diff) {
							this.resetIncremental();
							return null;
						}
						if (diff.fullRedraw) forceFullRedraw = true;
					}
				}

				prepared.push({
					id: item.id,
					kind: 'video',
					bounds,
					source: picture,
					placementKey,
					coverPatch: null,
					shadowPatch,
					pointerPatch,
					pointerKey,
					diffTracked,
					placement,
					solidColor: null,
					videoFrame: picture,
					turns
				});
				continue;
			}

			if (placement && picture instanceof ImageBitmap) {
				if (
					this.prepareImage(item.id, picture, source!.width, placement, source!.opaque === true)
				) {
					let shadowPatch: PicturePatch | null = null;
					if (item.clipShadow) {
						const sp = this.shadowPatch(item, placement, frame);
						if (sp === undefined) {
							this.resetIncremental();
							return null;
						}
						shadowPatch = sp;
						if (shadowPatch) activePatches.push(shadowPatch);
					}
					const bounds = compositor.shownRegion(placement);
					prepared.push({
						id: item.id,
						kind: 'image',
						bounds,
						source: picture,
						placementKey: JSON.stringify(placement),
						coverPatch: null,
						shadowPatch,
						pointerPatch: null,
						pointerKey: '',
						diffTracked: false,
						placement,
						solidColor: null,
						videoFrame: null,
						turns: 0
					});
					continue;
				}
				// Transparent image falls through to cover patch (when no clipShadow).
				if (item.clipShadow) {
					this.resetIncremental();
					return null;
				}
			}

			const coverPatch = this.coverPatch(layer, frame);
			if (coverPatch === undefined) {
				this.resetIncremental();
				return null;
			}
			if (coverPatch) activePatches.push(coverPatch);
			const bounds = coverPatch
				? {
						left: coverPatch.x,
						top: coverPatch.y,
						right: coverPatch.x + coverPatch.width,
						bottom: coverPatch.y + coverPatch.height
					}
				: null;
			prepared.push({
				id: item.id,
				kind: 'cover',
				bounds,
				source: null,
				placementKey: '',
				coverPatch,
				shadowPatch: null,
				pointerPatch: null,
				pointerKey: '',
				diffTracked: false,
				placement: null,
				solidColor: null,
				videoFrame: null,
				turns: 0
			});
		}

		// Accumulate layer-level damage when comparing incrementally against the previous frame.
		const markBounds = (r: Region | null): void => {
			if (r) markRegionDirty(dirtyMbs, mbWidth, mbHeight, r.left, r.top, r.right, r.bottom);
		};
		const markPatch = (p: PicturePatch | null): void => {
			if (p) markPixelRectDirty(dirtyMbs, mbWidth, mbHeight, p);
		};

		if (!forceFullRedraw && prev) {
			const curIds = new Set(prepared.map((p) => p.id));
			for (const old of prev.layers) {
				if (curIds.has(old.id)) continue;
				markBounds(old.bounds);
				markPatch(old.coverPatch);
				markPatch(old.shadowPatch);
				markPatch(old.pointerPatch);
			}
			let lastPrevIdx = -1;
			for (const cur of prepared) {
				const found = prevById.get(cur.id);
				if (!found || found.layer.kind !== cur.kind) {
					markBounds(cur.bounds);
					markPatch(cur.coverPatch);
					markPatch(cur.shadowPatch);
					markPatch(cur.pointerPatch);
					continue;
				}
				if (found.index < lastPrevIdx) {
					forceFullRedraw = true;
					break;
				}
				lastPrevIdx = found.index;
				const old = found.layer;
				if (cur.shadowPatch !== old.shadowPatch) {
					markPatch(old.shadowPatch);
					markPatch(cur.shadowPatch);
				}
				if (cur.pointerPatch !== old.pointerPatch) {
					markPatch(old.pointerPatch);
					markPatch(cur.pointerPatch);
				}
				if (cur.kind === 'background' || cur.kind === 'solid') {
					if (cur.placementKey !== old.placementKey) {
						markBounds(old.bounds);
						markBounds(cur.bounds);
					}
				} else if (cur.kind === 'image') {
					if (cur.source !== old.source || cur.placementKey !== old.placementKey) {
						markBounds(old.bounds);
						markBounds(cur.bounds);
					}
				} else if (cur.kind === 'cover') {
					if (cur.coverPatch !== old.coverPatch) {
						markPatch(old.coverPatch);
						markPatch(cur.coverPatch);
					}
				} else if (cur.kind === 'video' && !cur.diffTracked) {
					if (cur.source !== old.source || cur.placementKey !== old.placementKey) {
						markBounds(old.bounds);
						markBounds(cur.bounds);
					}
				}
			}
		}

		const nextState: IncrementalFrameState = {
			background,
			gradeKey,
			layers: prepared.map((p) => ({
				id: p.id,
				kind: p.kind,
				bounds: p.bounds,
				source: p.source,
				placementKey: p.placementKey,
				coverPatch: p.coverPatch,
				shadowPatch: p.shadowPatch,
				pointerPatch: p.pointerPatch,
				pointerKey: p.pointerKey,
				diffTracked: p.diffTracked
			}))
		};

		let changedCount = mbCount;
		if (!forceFullRedraw) {
			changedCount = dirtyToUnchanged(dirtyMbs, unchangedMbs);
			if (changedCount === 0) {
				this.recycleUnused(activePatches);
				this.incremental = nextState;
				this.lastIncrementalFrame = frame;
				return {
					planes: compositor.targetBytes(),
					unchanged: unchangedMbs,
					changedCount: 0,
					mbCount,
					fullRedraw: false
				};
			}
		} else {
			unchangedMbs.fill(0);
		}

		const whole: Region = { left: 0, top: 0, right: this.width, bottom: this.height };
		let regions: Region[];
		let fullDraw = forceFullRedraw;
		if (fullDraw) {
			regions = [whole];
		} else {
			regions = dirtyRegions(dirtyMbs, mbWidth, mbHeight, this.width, this.height);
			let rectsPixels = 0;
			for (const r of regions) rectsPixels += (r.right - r.left) * (r.bottom - r.top);
			if (regions.length === 0 || rectsPixels > totalPixels * MAX_PARTIAL_RECTS_SHARE) {
				fullDraw = true;
				regions = [whole];
			}
		}

		const firstLayer = layers[0];
		const filled = firstLayer !== undefined && hidesPicture(firstLayer, this.width, this.height);

		for (const clip of regions) {
			if (!filled && !compositor.begin(background, clip)) {
				this.resetIncremental();
				return null;
			}
			for (const cur of prepared) {
				if (cur.shadowPatch) compositor.cover(cur.shadowPatch, clip);
				if (cur.kind === 'background' || cur.kind === 'image') {
					if (!compositor.drawPixels(cur.id, cur.placement!, clip)) {
						this.resetIncremental();
						return null;
					}
				} else if (cur.kind === 'solid') {
					if (!compositor.drawSolid(cur.id, cur.solidColor!, cur.placement!, clip)) {
						this.resetIncremental();
						return null;
					}
				} else if (cur.kind === 'video' && cur.videoFrame) {
					if (
						!(await compositor.drawFrame(
							cur.id,
							cur.videoFrame,
							cur.turns,
							cur.placement!,
							null,
							clip
						))
					) {
						this.resetIncremental();
						return null;
					}
				} else if (cur.coverPatch) {
					compositor.cover(cur.coverPatch, clip);
				}
				if (cur.pointerPatch) compositor.cover(cur.pointerPatch, clip);
			}
			if (grade.look && !compositor.grade(grade.look, clip)) {
				this.resetIncremental();
				return null;
			}
		}

		// Keep active layers' cached planes, masks, and patches alive even if untouched by `regions`.
		for (const cur of prepared) {
			compositor.keep(cur.kind !== 'cover' ? cur.id : null, cur.coverPatch);
			if (cur.shadowPatch) compositor.keep(null, cur.shadowPatch);
			if (cur.pointerPatch) compositor.keep(null, cur.pointerPatch);
		}

		this.recycleUnused(activePatches);
		this.incremental = nextState;
		this.lastIncrementalFrame = frame;
		return {
			planes: compositor.finish(),
			unchanged: unchangedMbs,
			changedCount,
			mbCount,
			fullRedraw: forceFullRedraw
		};
	}

	private recycleUnused(active: readonly PicturePatch[]): void {
		const keep = new Set(active);
		const shown = new Set([...this.patches.values()].map(({ picture }) => picture?.patch));
		for (const patch of this.composed) {
			if (!keep.has(patch) && !shown.has(patch)) this.memory.give(patch);
		}
		this.composed = active;
	}

	/** Whether that shows before anything is drawn. */
	private needsCanvas(step: PictureStep): boolean {
		if ('transition' in step)
			return (
				transitionPresentation(step.transition) !== 'fade' ||
				this.needsCanvas(step.outgoing) ||
				this.needsCanvas(step.incoming)
			);
		const { item, source } = step;
		if (item.type === 'background') return item.background?.kind === 'shader';
		const picture = source?.source;
		if (picture instanceof VideoFrame && !canReadFrame(picture)) return true;
		return (
			!(isSmallCover(item) && isPlainLayer(step)) && !planarPlacement(step, this.width, this.height)
		);
	}

	/** False when it needs the canvas. */
	private async drawLayer(
		layer: PictureLayer,
		frame: number,
		patches: PicturePatch[],
		occludedBand: VerticalBand | null = null
	): Promise<boolean> {
		const { item, source } = layer;
		const picture = source?.source;
		const cover = (patch: PicturePatch | null | undefined): boolean => {
			if (patch) {
				patches.push(patch);
				this.compositor!.cover(patch);
			}
			return patch !== undefined;
		};
		if (item.type === 'background') return this.drawBackground(layer);
		if (source?.solidColor) {
			const placement = planarPlacement(layer, this.width, this.height);
			if (placement && this.compositor!.drawSolid(item.id, source.solidColor, placement)) {
				return true;
			}
			return false;
		}
		const placement =
			picture instanceof VideoFrame || picture instanceof ImageBitmap
				? planarPlacement(layer, this.width, this.height)
				: null;
		if (!placement) return cover(this.coverPatch(layer, frame));
		if (item.clipShadow && !cover(this.shadowPatch(item, placement, frame))) return false;
		if (picture instanceof VideoFrame) {
			const { compositor } = this;
			if (
				!(await compositor!.drawFrame(
					item.id,
					picture,
					source!.turns ?? 0,
					placement,
					occludedBand
				))
			)
				return false;
		} else if (
			picture instanceof ImageBitmap &&
			!this.drawImage(item.id, picture, source!.width, placement, source!.opaque === true)
		)
			return !item.clipShadow && cover(this.coverPatch(layer, frame));
		return cover(this.pointerPatch(layer, placement));
	}

	/** Prepare a procedural/solid background in the compositor and return its placement. */
	private prepareBackground(layer: PictureLayer): PlanarPlacement | null {
		const { item } = layer;
		const { background, transform = {} } = item;
		if (!background || background.kind === 'shader') return null;
		const width = Math.ceil(Math.max(1, transform.width ?? this.width) / 2) * 2;
		const height = Math.ceil(Math.max(1, transform.height ?? this.height) / 2) * 2;
		const source = { width, height };
		const placement = planarPlacement({ ...layer, source }, this.width, this.height);
		if (!placement || width < MIN_IMAGE_SIZE || height < MIN_IMAGE_SIZE) return null;
		const key = JSON.stringify([background, width, height]);
		this.compositor!.loadPixels(item.id, key, width, height, 1, () => {
			const context = this.scratch(width, height);
			context.drawImage(this.painter().paintBackground(item, 0)!.source, 0, 0, width, height);
			return context.getImageData(0, 0, width, height).data;
		});
		return placement;
	}

	/** False for those that move. */
	private drawBackground(layer: PictureLayer): boolean {
		const placement = this.prepareBackground(layer);
		return placement !== null && this.compositor!.drawPixels(layer.item.id, placement);
	}

	/** What a layer throws on those below it, kept while it is the same. Undefined to use the canvas. */
	private shadowPatch(
		{ id, clipShadow }: TimelineItem,
		{ box, clip, radius, alpha }: PlanarPlacement,
		frame: number
	): PicturePatch | null | undefined {
		const left = Math.max(box.x, clip.x);
		const top = Math.max(box.y, clip.y);
		const width = Math.min(box.x + box.width, clip.x + clip.width) - left;
		const height = Math.min(box.y + box.height, clip.y + clip.height) - top;
		if (width <= 0 || height <= 0) return null;
		if (radius > 0 && !(near(width, box.width) && near(height, box.height))) return undefined;
		const { color, blur, offsetX, offsetY } = clipShadow!;
		const reach = blur * SHADOW_REACH;
		const area = this.evenArea(
			left + offsetX - reach,
			top + offsetY - reach,
			left + offsetX + width + reach,
			top + offsetY + height + reach
		);
		const placement = JSON.stringify([left, top, width, height, radius, alpha, clipShadow]);
		return this.keptPatch(
			`${id} shadow`,
			{ source: null, revision: 0, placement, frame },
			area,
			() => {
				const context = this.scratch(area.width, area.height);
				// The shape itself stays outside, so only its shadow is drawn.
				const away = this.width * 2;
				context.translate(-area.x - away, -area.y);
				context.globalAlpha = alpha;
				context.shadowColor = color;
				context.shadowBlur = blur;
				context.shadowOffsetX = offsetX + away;
				context.shadowOffsetY = offsetY;
				context.beginPath();
				context.roundRect(left, top, width, height, radius);
				context.fill();
				const { data } = context.getImageData(0, 0, area.width, area.height);
				return { area, patch: createPicturePatch(data, area, this.memory) };
			}
		);
	}

	/** The pointer of a screen recording. */
	private pointerPatch(
		{ source, item, alpha }: PictureLayer,
		{ box, clip, radius }: PlanarPlacement
	): PicturePatch | null {
		const pointer = frameOf(item)?.pointer;
		if (!pointer) return null;
		const { transform = {} } = item;
		const geometry = mediaDrawGeometry(
			item,
			source!.width,
			source!.height,
			this.width,
			this.height
		);
		const reach = pointer.size * POINTER_REACH;
		const spots = [pointer, pointer.ring ?? pointer];
		const mirrorX = (transform.flipHorizontal ? -1 : 1) * (transform.scaleX ?? 1);
		const mirrorY = (transform.flipVertical ? -1 : 1) * (transform.scaleY ?? 1);
		const across = spots.map(({ x }) => geometry.centerX + (x - geometry.anchorX) * mirrorX);
		const down = spots.map(({ y }) => geometry.centerY + (y - geometry.anchorY) * mirrorY);
		const reachX = reach * Math.abs(mirrorX);
		const reachY = reach * Math.abs(mirrorY);
		const area = this.evenArea(
			Math.max(box.x, clip.x, Math.min(...across) - reachX),
			Math.max(box.y, clip.y, Math.min(...down) - reachY),
			Math.min(box.x + box.width, clip.x + clip.width, Math.max(...across) + reachX),
			Math.min(box.y + box.height, clip.y + clip.height, Math.max(...down) + reachY)
		);
		if (area.width === 0 || area.height === 0) return null;
		const context = this.scratch(area.width, area.height);
		context.translate(-area.x, -area.y);
		context.beginPath();
		context.roundRect(box.x, box.y, box.width, box.height, radius);
		context.clip();
		context.beginPath();
		context.rect(clip.x, clip.y, clip.width, clip.height);
		context.clip();
		applyLayerTransform(context, transform, geometry, alpha);
		context.translate(-geometry.anchorX, -geometry.anchorY);
		drawCursor(context, pointer);
		const { data } = context.getImageData(0, 0, area.width, area.height);
		return createPicturePatch(data, area, this.memory);
	}

	/** On whole chroma samples and inside the picture. */
	private evenArea(left: number, top: number, right: number, bottom: number): PixelRect {
		const x = Math.max(0, Math.floor(left / 2) * 2);
		const y = Math.max(0, Math.floor(top / 2) * 2);
		return {
			x,
			y,
			width: Math.max(0, Math.min(this.width, Math.ceil(right / 2) * 2) - x),
			height: Math.max(0, Math.min(this.height, Math.ceil(bottom / 2) * 2) - y)
		};
	}

	/** Load an opaque image into the compositor; false for transparent or too-small images. */
	private prepareImage(
		slot: string,
		image: ImageBitmap,
		ownWidth: number,
		placement: PlanarPlacement,
		knownOpaque = false
	): boolean {
		if (knownOpaque) this.opaqueImages.set(image, true);
		else if (this.opaqueImages.get(image) === false) return false;
		const { media, blur } = placement;
		const targetWidth = Math.abs(media.width);
		const targetHeight = Math.abs(media.height);
		const known = this.images.get(slot);
		let width: number;
		let height: number;
		// Reuse a cached mip while it still covers the destination without excessive downsampling,
		// avoiding mip-level thrashing across smooth Ken Burns zoom frames.
		if (
			!blur &&
			known?.image === image &&
			known.width >= targetWidth &&
			known.height >= targetHeight &&
			known.width <= 1.75 * targetWidth &&
			known.height <= 1.75 * targetHeight
		) {
			width = known.width;
			height = known.height;
		} else {
			// Smaller already when it is drawn well below its own size.
			width = image.width;
			height = image.height;
			const enough = blur ? 2 ** blurHalvings(blur) : 1;
			while ((width > 2 * targetWidth && height > 2 * targetHeight) || ownWidth / width < enough) {
				width /= 2;
				height /= 2;
			}
			// One intermediate step (1/1.6) keeps 4K->1080p zooms inside the 4-tap filter range
			// while remaining strictly above destination resolution.
			if (!blur && width >= 1.6 * targetWidth && height >= 1.6 * targetHeight) {
				width /= 1.6;
				height /= 1.6;
			}
			width = Math.round(width / 2) * 2;
			height = Math.round(height / 2) * 2;
		}
		if (width < MIN_IMAGE_SIZE || height < MIN_IMAGE_SIZE) return false;
		const same = known?.image === image && known.width === width && known.height === height;
		const key = same ? known : { image, width, height };
		const read = (): Uint8ClampedArray => {
			const context = this.scratch(width, height);
			context.drawImage(image, 0, 0, width, height);
			return context.getImageData(0, 0, width, height).data;
		};
		let pixels: Uint8ClampedArray | undefined;
		if (!this.opaqueImages.has(image)) {
			pixels = read();
			const opaque = isOpaque(pixels);
			this.opaqueImages.set(image, opaque);
			if (!opaque) return false;
		}
		this.images.set(slot, key);
		this.compositor!.loadPixels(slot, key, width, height, ownWidth / width, () => pixels ?? read());
		return true;
	}

	/** False for images with see-through parts. `ownWidth` is that of the image before it was read. */
	private drawImage(
		slot: string,
		image: ImageBitmap,
		ownWidth: number,
		placement: PlanarPlacement,
		knownOpaque = false
	): boolean {
		return (
			this.prepareImage(slot, image, ownWidth, placement, knownOpaque) &&
			this.compositor!.drawPixels(slot, placement)
		);
	}

	private forgetPatches(frame: number): void {
		for (const [id, cached] of this.patches)
			if (Math.abs(cached.frame - frame) > 1) this.patches.delete(id);
	}

	/**
	 * What these layers put on top of a picture, bottom first, or null when they need the canvas.
	 * A layer that looks the same in the next frame gives the same patch object.
	 */
	coverPatches(covers: readonly PictureLayer[], frame: number): PicturePatch[] | null {
		this.forgetPatches(frame);
		const patches: PicturePatch[] = [];
		for (const layer of covers) {
			const patch = this.coverPatch(layer, frame);
			if (patch === undefined) return null;
			if (patch) patches.push(patch);
		}
		return patches;
	}

	/** Reuses the memory of patches the caller is done with. Those still on show are kept. */
	recycle(patches: Iterable<PicturePatch>): void {
		const shown = new Set([...this.patches.values()].map(({ picture }) => picture?.patch));
		for (const patch of patches) if (!shown.has(patch)) this.memory.give(patch);
	}

	/** Tight I420 bytes of a drawn canvas, valid until the next `fromCanvas*` call. */
	fromCanvasPlanes(canvas: OffscreenCanvas): Uint8Array<ArrayBuffer> {
		if (this.reader === undefined) this.reader = PlanarCanvasReader.create(this.width, this.height);
		if (!this.reader?.read(canvas, this.pictureBytes())) {
			const area = { x: 0, y: 0, width: this.width, height: this.height };
			const pixels = canvas.getContext('2d')!.getImageData(0, 0, area.width, area.height).data;
			const patch = createPicturePatch(pixels, area);
			// Black, for a canvas with see-through parts.
			this.pictureBytes()
				.fill(16, 0, area.width * area.height)
				.fill(128, area.width * area.height);
			if (patch) blendPicturePatch({ format: 'I420', ...area, data: this.pictureBytes() }, patch);
		}
		return this.pictureBytes();
	}

	/** A drawn canvas as a picture. The caller owns the returned frame. */
	fromCanvas(canvas: OffscreenCanvas): VideoFrame {
		this.lastComposePath = 'canvas';
		return this.frameFromPlanes(this.fromCanvasPlanes(canvas));
	}

	/** Copies the planes, so the next picture can reuse them at once. */
	private frameFromPlanes(planes: Uint8Array<ArrayBuffer>): VideoFrame {
		return new VideoFrame(planes, {
			format: 'I420',
			codedWidth: this.width,
			codedHeight: this.height,
			timestamp: 0,
			colorSpace: VIDEO_COLOR_SPACE
		});
	}

	/** The layer's own pixels, kept for as long as it looks the same. Undefined to use the canvas. */
	private coverPatch(layer: PictureLayer, frame: number): PicturePatch | null | undefined {
		const area = coverArea(layer, this.width, this.height);
		if (!area) return undefined;
		const { item, alpha } = layer;
		const { source, revision, width, height } = layer.source!;
		const placement = JSON.stringify([item.transform, item.crop, alpha, width, height]);
		const originX = item.transform?.x ?? 0;
		const originY = item.transform?.y ?? 0;
		const translationKey = JSON.stringify([
			item.transform ? { ...item.transform, x: 0, y: 0 } : undefined,
			item.crop,
			alpha,
			width,
			height
		]);
		const unclipped =
			area.x > 0 &&
			area.y > 0 &&
			area.x + area.width < this.width &&
			area.y + area.height < this.height;
		return this.keptPatch(
			item.id,
			{
				source,
				revision,
				placement,
				translationKey,
				originX,
				originY,
				unclipped,
				frame
			},
			area,
			(known) => {
				const translated = this.translatedPatch(
					known,
					source,
					revision,
					translationKey,
					originX,
					originY,
					unclipped,
					area
				);
				if (translated) return translated;
				const last = known && known.placement === placement ? known : undefined;
				return this.partlyChanged(layer, area, last) ?? this.wholeCover(layer, area, last?.picture);
			}
		);
	}

	/** Reuse converted Y/U/V/alpha planes when a static cover only translated by even pixels. */
	private translatedPatch(
		known: CachedPatch | undefined,
		source: CanvasImageSource,
		revision: number | undefined,
		translationKey: string | undefined,
		originX: number,
		originY: number,
		unclipped: boolean,
		area: PixelRect
	): CoverPicture | null {
		if (
			!translationKey ||
			!unclipped ||
			!known?.unclipped ||
			known.source !== source ||
			known.revision !== revision ||
			known.translationKey !== translationKey ||
			!known.picture?.patch
		)
			return null;
		const prevArea = known.picture.area;
		if (prevArea.width !== area.width || prevArea.height !== area.height) return null;
		const dx = area.x - prevArea.x;
		const dy = area.y - prevArea.y;
		if (!near(originX - (known.originX ?? 0), dx) || !near(originY - (known.originY ?? 0), dy))
			return null;
		const patch = known.picture.patch;
		if (
			patch.x + dx < 0 ||
			patch.y + dy < 0 ||
			patch.x + dx + patch.width > this.width ||
			patch.y + dy + patch.height > this.height
		)
			return null;
		return {
			area,
			pixels: known.picture.pixels,
			patch: translatePicturePatch(patch, dx, dy, this.memory)
		};
	}

	/** Undefined when it is large and keeps changing. `draw` gets the one of the last frame. */
	private keptPatch(
		id: string,
		wanted: CachedPatch,
		area: PixelRect,
		draw: (known: CachedPatch | undefined) => CoverPicture
	): PicturePatch | null | undefined {
		const known = this.patches.get(id);
		const same =
			wanted.source !== null &&
			known?.source === wanted.source &&
			known.revision === wanted.revision &&
			known.placement === wanted.placement;
		if (same && known.picture) {
			known.frame = wanted.frame;
			return known.picture.patch;
		}
		this.patches.set(id, wanted);
		if (area.width === 0 || area.height === 0) return null;
		const share = (area.width * area.height) / (this.width * this.height);
		if (known && !same && share > MAX_CHANGING_COVER) return undefined;
		wanted.picture = draw(known);
		return wanted.picture.patch;
	}

	/** The last picture with only the reported change read again, or null when that is not enough. */
	private partlyChanged(
		layer: PictureLayer,
		area: PixelRect,
		last: CachedPatch | undefined
	): CoverPicture | null {
		const patch = last?.picture?.patch;
		const { change, source: canvas } = layer.source!;
		if (
			!patch ||
			!change ||
			change.since !== last.revision ||
			canvas !== last.source ||
			!(canvas instanceof OffscreenCanvas)
		)
			return null;
		const place = pixelForPixel(layer, this.width, this.height);
		const context = place && canvas.getContext('2d');
		if (!context) return null;
		const left = Math.max(patch.x, (place.x + change.area.x) & ~1);
		const top = Math.max(patch.y, (place.y + change.area.y) & ~1);
		const right = Math.min(
			patch.x + patch.width,
			(place.x + change.area.x + change.area.width + 1) & ~1
		);
		const bottom = Math.min(
			patch.y + patch.height,
			(place.y + change.area.y + change.area.height + 1) & ~1
		);
		if (right <= left || bottom <= top) return { area, patch };
		const part = { x: left, y: top, width: right - left, height: bottom - top };
		const { data } = context.getImageData(left - place.x, top - place.y, part.width, part.height);
		return { area, patch: repaintPicturePatch(patch, data, part, this.memory) };
	}

	private wholeCover(
		layer: PictureLayer,
		area: PixelRect,
		last: CoverPicture | undefined
	): CoverPicture {
		const pixels = this.coverPixels(layer, area);
		const patch =
			last?.pixels && sameRect(last.area, area)
				? updatePicturePatch(last.patch, last.pixels, pixels, area, this.memory)
				: createPicturePatch(pixels, area, this.memory);
		return { area, pixels, patch };
	}

	/** Draws only the layer's own part of the picture, in memory. */
	private coverPixels({ source, item, alpha }: PictureLayer, area: PixelRect): Uint8ClampedArray {
		const { x, y, width, height } = area;
		const context = this.scratch(width, height);
		context.translate(-x, -y);
		const layer = source!;
		drawTransformedLayer(
			context,
			layer.source,
			layer.width,
			layer.height,
			item,
			this.width,
			this.height,
			alpha
		);
		return context.getImageData(0, 0, width, height).data;
	}

	/** An empty canvas in memory of at least this size. */
	private scratch(width: number, height: number): OffscreenCanvasRenderingContext2D {
		this.scratchContext ??= new OffscreenCanvas(width, height).getContext('2d', {
			willReadFrequently: true
		})!;
		const context = this.scratchContext;
		const { canvas } = context;
		if (canvas.width < width) canvas.width = width;
		if (canvas.height < height) canvas.height = height;
		context.reset();
		context.imageSmoothingQuality = 'high';
		return context;
	}

	dispose(): void {
		this.reader?.dispose();
		this.scratchContext = null;
		this.compositor = null;
		this.images.clear();
		this.patches.clear();
	}
}
