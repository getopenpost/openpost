/**
 * Pure planning math for photo slideshows: ordering, portrait pairing on wide
 * canvases, gentle Ken Burns crop-refit keyframes with named easing, and
 * music-length timing distribution.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { CropSettings, ItemKeyframes, NamedEasing } from '../project/types';
import { computeCoverCrop, isVerticalOnWideCanvas } from './bento-layout';

export const SLIDESHOW_ORDERS = ['listed', 'date-taken', 'name'] as const;
export type SlideshowOrder = (typeof SLIDESHOW_ORDERS)[number];

export const SLIDESHOW_MOVEMENTS = ['gentle', 'zoom-in', 'zoom-out', 'pan', 'none'] as const;
export type SlideshowMovement = (typeof SLIDESHOW_MOVEMENTS)[number];

export type PhotoMotionKind = 'zoom-in' | 'zoom-out' | 'pan-right' | 'pan-left' | 'none';

export type SlideshowSlideKind = 'single' | 'paired' | 'portrait-blur';

export interface PlannedSlideshowPhoto {
	media: MediaMetadata;
	motion: PhotoMotionKind;
}

export interface PlannedSlideshowSlide {
	kind: SlideshowSlideKind;
	photos: PlannedSlideshowPhoto[];
}

export interface SlideshowSlideTiming {
	from: number;
	durationInFrames: number;
}

export interface SlideshowTimingPlan {
	timings: SlideshowSlideTiming[];
	totalFrames: number;
	secondsPerSlide: number;
}

export interface PhotoMotionKeyframes {
	crop: CropSettings;
	keyframes?: ItemKeyframes;
}

/** Upper-center focus keeps portraits and heads comfortably inside the frame. */
export const FACE_SAFE_FOCUS_Y = 0.35;
const MOTION_ZOOM_FACTOR = 1.08;
const MOTION_EASING: NamedEasing = 'smooth';
const GENTLE_CYCLE: readonly PhotoMotionKind[] = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left'];

function clamp01(value: number): number {
	return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0.5));
}

function captureTimeOf(media: MediaMetadata): number {
	const recorded = Date.parse(media.recordedAt ?? '');
	if (Number.isFinite(recorded)) return recorded;
	if (media.fileLastModified !== undefined && Number.isFinite(media.fileLastModified)) {
		return media.fileLastModified;
	}
	return Number.MAX_SAFE_INTEGER;
}

/** Order photos as listed, by EXIF capture date (falling back to modified time), or by name. */
export function orderSlideshowMedia(
	media: readonly MediaMetadata[],
	order: SlideshowOrder
): MediaMetadata[] {
	if (order === 'listed') return [...media];
	const indexed = media.map((entry, index) => ({ entry, index }));
	indexed.sort((left, right) => {
		if (order === 'date-taken') {
			const diff = captureTimeOf(left.entry) - captureTimeOf(right.entry);
			if (diff !== 0) return diff;
		}
		const nameDiff = left.entry.fileName.localeCompare(right.entry.fileName, undefined, {
			numeric: true,
			sensitivity: 'base'
		});
		return nameDiff !== 0 ? nameDiff : left.index - right.index;
	});
	return indexed.map((item) => item.entry);
}

/** Pick per-photo motion so adjacent photos (and paired neighbours) differ. */
export function choosePhotoMotion(
	photoIndex: number,
	movement: SlideshowMovement
): PhotoMotionKind {
	switch (movement) {
		case 'none':
			return 'none';
		case 'zoom-in':
			return 'zoom-in';
		case 'zoom-out':
			return 'zoom-out';
		case 'pan':
			return photoIndex % 2 === 0 ? 'pan-right' : 'pan-left';
		case 'gentle':
			return GENTLE_CYCLE[photoIndex % GENTLE_CYCLE.length]!;
	}
}

/**
 * Group ordered photos into slides. On a wide canvas, consecutive portrait
 * photos pair side by side when `pairPortraits` is true; lone portraits receive
 * a blurred background instead of black pillarboxes.
 */
export function planSlideshowSlides(
	media: readonly MediaMetadata[],
	options: {
		canvasWidth: number;
		canvasHeight: number;
		order: SlideshowOrder;
		movement: SlideshowMovement;
		pairPortraits: boolean;
	}
): PlannedSlideshowSlide[] {
	const ordered = orderSlideshowMedia(media, options.order);
	const slides: PlannedSlideshowSlide[] = [];
	let photoCounter = 0;
	let index = 0;

	const isPortraitOnWide = (entry: MediaMetadata): boolean =>
		entry.width > 0 &&
		entry.height > 0 &&
		isVerticalOnWideCanvas(entry.width, entry.height, options.canvasWidth, options.canvasHeight);

	while (index < ordered.length) {
		const current = ordered[index]!;
		const next = ordered[index + 1];
		if (options.pairPortraits && isPortraitOnWide(current) && next && isPortraitOnWide(next)) {
			slides.push({
				kind: 'paired',
				photos: [
					{ media: current, motion: choosePhotoMotion(photoCounter++, options.movement) },
					{ media: next, motion: choosePhotoMotion(photoCounter++, options.movement) }
				]
			});
			index += 2;
			continue;
		}
		if (isPortraitOnWide(current)) {
			slides.push({
				kind: 'portrait-blur',
				photos: [{ media: current, motion: choosePhotoMotion(photoCounter++, options.movement) }]
			});
			index += 1;
			continue;
		}
		slides.push({
			kind: 'single',
			photos: [{ media: current, motion: choosePhotoMotion(photoCounter++, options.movement) }]
		});
		index += 1;
	}
	return slides;
}

function cropWindowForFocus(
	visibleWidth: number,
	visibleHeight: number,
	focusX: number,
	focusY: number
): CropSettings {
	const excessX = Math.max(0, 1 - Math.min(1, Math.max(0.001, visibleWidth)));
	const excessY = Math.max(0, 1 - Math.min(1, Math.max(0.001, visibleHeight)));
	const left = clamp01(focusX) * excessX;
	const top = clamp01(focusY) * excessY;
	return {
		left,
		right: Math.max(0, excessX - left),
		top,
		bottom: Math.max(0, excessY - top),
		refit: true
	};
}

/**
 * Build start/end `refit: true` crop keyframes with named easing `'smooth'`.
 * Animating crop inside a fixed cell box keeps paired portrait photos from
 * spilling into their neighbour and keeps aspect ratio exact at every frame.
 */
export function buildPhotoMotionKeyframes(options: {
	sourceWidth: number;
	sourceHeight: number;
	cellWidth: number;
	cellHeight: number;
	durationInFrames: number;
	motion: PhotoMotionKind;
	createId?: () => string;
}): PhotoMotionKeyframes {
	const sourceWidth = Math.max(1, options.sourceWidth);
	const sourceHeight = Math.max(1, options.sourceHeight);
	const base = computeCoverCrop(sourceWidth, sourceHeight, options.cellWidth, options.cellHeight, {
		x: 0.5,
		y: FACE_SAFE_FOCUS_Y
	}) ?? { left: 0, right: 0, top: 0, bottom: 0, refit: true };

	if (options.motion === 'none' || options.durationInFrames < 2) {
		return { crop: base };
	}

	const baseVisW = Math.max(0.001, 1 - base.left - base.right);
	const baseVisH = Math.max(0.001, 1 - base.top - base.bottom);
	const zoomVisW = baseVisW / MOTION_ZOOM_FACTOR;
	const zoomVisH = baseVisH / MOTION_ZOOM_FACTOR;

	let startCrop: CropSettings;
	let endCrop: CropSettings;
	switch (options.motion) {
		case 'zoom-in':
			startCrop = cropWindowForFocus(baseVisW, baseVisH, 0.5, FACE_SAFE_FOCUS_Y);
			endCrop = cropWindowForFocus(zoomVisW, zoomVisH, 0.5, FACE_SAFE_FOCUS_Y);
			break;
		case 'zoom-out':
			startCrop = cropWindowForFocus(zoomVisW, zoomVisH, 0.5, FACE_SAFE_FOCUS_Y);
			endCrop = cropWindowForFocus(baseVisW, baseVisH, 0.5, FACE_SAFE_FOCUS_Y);
			break;
		case 'pan-right':
			startCrop = cropWindowForFocus(zoomVisW, zoomVisH, 0.25, FACE_SAFE_FOCUS_Y);
			endCrop = cropWindowForFocus(zoomVisW, zoomVisH, 0.75, FACE_SAFE_FOCUS_Y);
			break;
		case 'pan-left':
			startCrop = cropWindowForFocus(zoomVisW, zoomVisH, 0.75, FACE_SAFE_FOCUS_Y);
			endCrop = cropWindowForFocus(zoomVisW, zoomVisH, 0.25, FACE_SAFE_FOCUS_Y);
			break;
	}

	const endFrame = Math.max(1, options.durationInFrames - 1);
	const nextId = options.createId ?? (() => crypto.randomUUID());
	const makeTrack = (startPx: number, endPx: number) => ({
		frames: [0, endFrame],
		values: [startPx, endPx],
		ids: [nextId(), nextId()],
		easings: [MOTION_EASING, MOTION_EASING],
		easingConfigs: [null, null],
		sources: [null, null]
	});

	const keyframes: ItemKeyframes = {
		cropLeft: makeTrack(startCrop.left * sourceWidth, endCrop.left * sourceWidth),
		cropRight: makeTrack(startCrop.right * sourceWidth, endCrop.right * sourceWidth),
		cropTop: makeTrack(startCrop.top * sourceHeight, endCrop.top * sourceHeight),
		cropBottom: makeTrack(startCrop.bottom * sourceHeight, endCrop.bottom * sourceHeight)
	};
	return { crop: startCrop, keyframes };
}

/**
 * Compute per-slide frame ranges from running totals so long slideshows and
 * music-fitted slideshows never drift from their target end frame.
 */
export function computeSlideshowTimings(options: {
	slideCount: number;
	startFrame: number;
	fps: number;
	secondsPerSlide: number;
	targetTotalFrames?: number;
}): SlideshowTimingPlan {
	const count = Math.max(0, options.slideCount);
	if (count === 0) return { timings: [], totalFrames: 0, secondsPerSlide: options.secondsPerSlide };

	const totalFrames =
		options.targetTotalFrames !== undefined && options.targetTotalFrames >= count
			? Math.round(options.targetTotalFrames)
			: Math.max(count, Math.round(count * options.secondsPerSlide * options.fps));

	const timings: SlideshowSlideTiming[] = [];
	let prevEnd = options.startFrame;
	for (let i = 0; i < count; i += 1) {
		const nextEnd =
			i === count - 1
				? options.startFrame + totalFrames
				: options.startFrame + Math.round(((i + 1) * totalFrames) / count);
		const durationInFrames = Math.max(1, nextEnd - prevEnd);
		timings.push({ from: prevEnd, durationInFrames });
		prevEnd += durationInFrames;
	}
	return {
		timings,
		totalFrames: prevEnd - options.startFrame,
		secondsPerSlide: totalFrames / (count * options.fps)
	};
}
