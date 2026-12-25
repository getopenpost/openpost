import type { TimelineItem } from '../project/types';
import { renderShapeItemRaster } from '../shapes/render';
import { isTextMotionActive } from '../timeline/text-motion-eval';
import { activeWordIndexAtFrame } from '../transcript/karaoke';
import { captionTimelineOffset } from '../transcript/caption-source-mapping';
import { timerValue } from '../timers/timer';
import { timerChange } from '../timers/render-timer';
import type { StackLayerSource } from './canvas-stack-compositor';
import type { PixelRect } from './planar-picture';
import { selectCuesAtFrame } from './render-plan';
import {
	renderSubtitleCueRaster,
	renderSubtitleRaster,
	renderTextItemRaster,
	textRasterFontKey
} from './text-raster';

const MAX_RASTER_BYTES = 32 * 1024 * 1024;
const MAX_RASTERS = 16;
const BYTES_PER_PIXEL = 4;
/** Up to this share of the picture an item is drawn in memory, where its pixels are read back. */
const MAX_MEMORY_SHARE = 0.25;

interface Raster {
	canvas: OffscreenCanvas;
	/** Everything that decides its pixels, except the frame. */
	look: string;
	/** The frame it shows, or the text when only that decides. */
	shown: number | string | undefined;
	/** The frame it was painted at. */
	frame: number;
	revision: number;
	change?: ItemRaster['change'];
	contentBounds?: PixelRect;
	/** Fast-path identity inputs to skip JSON.stringify when the same item renders unchanged. */
	lastItem?: TimelineItem;
	lastWidth?: number;
	lastHeight?: number;
	lastCue?: NonNullable<TimelineItem['cues']>[number];
	lastWordIndex?: number;
	lastFontKey?: string;
	lastMoving?: boolean;
}

export interface ItemRaster extends StackLayerSource {
	/** Changes when the canvas, which is reused, gets other pixels. */
	revision: number;
	/** Set when only this part differs from an earlier revision. */
	change?: { since: number; area: PixelRect };
	/** Conservative painted bounds inside the raster when only a small part is non-empty. */
	contentBounds?: PixelRect;
}

/** Owns borrowed sources until compositing finishes, including both transition branches. */
export class ItemRasterizer {
	private readonly rasters = new Map<string, Raster>();
	private bytes = 0;
	private revisions = 0;

	constructor(
		private readonly width: number,
		private readonly height: number,
		private readonly fps: number
	) {}

	render(item: TimelineItem, frame: number): ItemRaster | null {
		const cueFrame = frame - captionTimelineOffset(item);
		const cue =
			item.type === 'subtitle' ? selectCuesAtFrame(item.cues ?? [], cueFrame)[0] : undefined;
		if (item.type === 'subtitle' && !cue) return null;
		const width = Math.max(
			1,
			Math.round(item.textLayoutSize?.width ?? item.transform?.width ?? this.width)
		);
		const height = Math.max(
			1,
			Math.round(item.textLayoutSize?.height ?? item.transform?.height ?? this.height)
		);
		const karaoke = item.captionHighlightMode === 'karaoke' && !!cue?.words?.length;
		const moving =
			item.type === 'text' &&
			!!item.textMotion &&
			isTextMotionActive(item.textMotion, frame - item.from, item.durationInFrames);
		let shown: number | string | undefined;
		if (moving || item.callout) shown = frame;
		else if (item.type === 'text' && item.timer)
			shown =
				item.timer.style === 'numbers'
					? timerValue(item.timer, frame - item.from, item.durationInFrames, this.fps).text
					: frame;
		const wordIndex = karaoke ? activeWordIndexAtFrame(cue?.words, cueFrame) : undefined;
		const fontKey = item.type === 'shape' ? undefined : textRasterFontKey();
		let raster = this.rasters.get(item.id);
		const sameIdentity =
			raster !== undefined &&
			raster.revision > 0 &&
			raster.lastItem === item &&
			raster.lastWidth === width &&
			raster.lastHeight === height &&
			raster.lastCue === cue &&
			raster.lastWordIndex === wordIndex &&
			raster.lastFontKey === fontKey &&
			raster.lastMoving === moving &&
			raster.shown === shown;
		// Animation has already resolved these properties. Effects and placement run
		// after rasterization; exclude large LUTs and the inactive subtitle cue list.
		const look = sameIdentity
			? raster!.look
			: JSON.stringify([
					{
						...item,
						effects: undefined,
						keyframes: undefined,
						cues: undefined,
						transform: { aspectRatioLocked: item.transform?.aspectRatioLocked }
					},
					width,
					height,
					cue,
					moving,
					wordIndex,
					fontKey
				]);
		if (!raster) {
			raster = {
				canvas: new OffscreenCanvas(width, height),
				look: '',
				shown: undefined,
				frame,
				revision: 0
			};
			// The first request for a context settles where the canvas lives.
			raster.canvas.getContext('2d', {
				willReadFrequently:
					item.type === 'subtitle' || width * height <= this.width * this.height * MAX_MEMORY_SHARE
			});
		}
		if (this.rasters.has(item.id))
			this.bytes -= raster.canvas.width * raster.canvas.height * BYTES_PER_PIXEL;
		// Last in the map is last to be released.
		this.rasters.delete(item.id);
		this.rasters.set(item.id, raster);
		this.bytes += width * height * BYTES_PER_PIXEL;
		if (!sameIdentity && (raster.look !== look || raster.shown !== shown)) {
			const known = raster.look === look && raster.revision > 0;
			if (raster.canvas.width !== width) raster.canvas.width = width;
			if (raster.canvas.height !== height) raster.canvas.height = height;
			const context = raster.canvas.getContext('2d');
			if (!context) throw new Error('Failed to create the item raster context.');
			const area =
				item.timer && !moving && known
					? timerChange(item, [raster.frame, frame], width, height, this.fps)
					: null;
			raster.change = area ? { since: raster.revision, area } : undefined;
			// Match a fresh canvas even if a prior painter left text or clipping state behind.
			if (area) {
				context.save();
				context.beginPath();
				context.rect(area.x, area.y, area.width, area.height);
				context.clip();
			} else context.reset();
			let contentBounds: PixelRect | undefined;
			if (item.type === 'shape') renderShapeItemRaster(context, item, width, height);
			else if (cue && karaoke)
				contentBounds = renderSubtitleCueRaster(context, cue, item, width, height, cueFrame);
			else if (cue) contentBounds = renderSubtitleRaster(context, cue.text, item, width, height);
			else
				renderTextItemRaster(context, item, width, height, { absoluteFrame: frame, fps: this.fps });
			if (area) context.restore();
			raster.look = look;
			raster.shown = shown;
			raster.frame = frame;
			raster.contentBounds = contentBounds;
			raster.revision = ++this.revisions;
		}
		raster.lastItem = item;
		raster.lastWidth = width;
		raster.lastHeight = height;
		raster.lastCue = cue;
		raster.lastWordIndex = wordIndex;
		raster.lastFontKey = fontKey;
		raster.lastMoving = moving;
		const { canvas: source, revision, change, contentBounds } = raster;
		return { source, width, height, revision, change, contentBounds };
	}

	/** Call after consuming the borrowed sources, never between transition participants. */
	release(): void {
		for (const [id, raster] of this.rasters) {
			if (this.bytes <= MAX_RASTER_BYTES && this.rasters.size <= MAX_RASTERS) break;
			this.bytes -= raster.canvas.width * raster.canvas.height * BYTES_PER_PIXEL;
			raster.canvas.width = 0;
			raster.canvas.height = 0;
			this.rasters.delete(id);
		}
	}

	dispose(): void {
		for (const raster of this.rasters.values()) {
			raster.canvas.width = 0;
			raster.canvas.height = 0;
		}
		this.rasters.clear();
		this.bytes = 0;
	}
}
