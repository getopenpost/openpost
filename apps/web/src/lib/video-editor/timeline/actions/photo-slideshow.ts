/**
 * Single-undo action that turns a batch of photos into a finished slideshow
 * with ordering, gentle Ken Burns keyframes, transitions, portrait pairing or
 * blurred backgrounds on wide canvases, and optional music-length fitting.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem, TimelineItemKind } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { computeCoverCrop, computeLayoutCells } from '../bento-layout';
import {
	buildPhotoMotionKeyframes,
	computeSlideshowTimings,
	planSlideshowSlides,
	type SlideshowMovement,
	type SlideshowOrder
} from '../photo-slideshow';
import { mediaClipItem } from './insert-media';
import { ensureOpenTrackForRange } from './track-placement';
import { addTransition } from './transitions.svelte';

const BLUR_EFFECT_ID = 'gpu-gaussian-blur';
const BLUR_BACKDROP_RADIUS = 28;
const BLUR_BACKDROP_SAMPLES = 16;

export interface SlideshowReceiptItem {
	id: string;
	mediaId?: string;
	start: number;
	duration: number;
	from: number;
	durationInFrames: number;
	role: 'photo' | 'backdrop' | 'music';
}

export interface PhotoSlideshowResult {
	slideCount: number;
	durationSeconds: number;
	secondsPerSlide: number;
	pairedSlides: number;
	blurredSlides: number;
	/** False when no music was found, so the length comes from `seconds`. */
	fittedToMusic: boolean;
	items: SlideshowReceiptItem[];
}

export interface AddPhotoSlideshowOptions {
	media: readonly MediaMetadata[];
	seconds?: number;
	order?: SlideshowOrder;
	movement?: SlideshowMovement;
	/** Transition presentation id (e.g. 'fade', 'dipToColorDissolve') or 'none'. */
	transition?: string;
	transitionSeconds?: number;
	pairPortraits?: boolean;
	gap?: number;
	cornerRadius?: number;
	/** End the slideshow with existing timeline music or the supplied `music` clip. */
	fitToMusic?: boolean;
	music?: MediaMetadata;
	startFrame?: number;
}

/** Find the end frame of standalone audio (music) clips on the timeline after `startFrame`. */
export function findTimelineMusicEndFrame(startFrame: number): number | null {
	const videoLinkedGroups = new Set(
		timelineStore.items
			.filter((item) => item.type === 'video' && item.linkedGroupId)
			.map((item) => item.linkedGroupId!)
	);
	let latestEnd = 0;
	for (const item of timelineStore.items) {
		if (item.type !== 'audio' || item.disabled) continue;
		if (item.linkedGroupId && videoLinkedGroups.has(item.linkedGroupId)) continue;
		const end = item.from + item.durationInFrames;
		if (end > startFrame) latestEnd = Math.max(latestEnd, end);
	}
	return latestEnd > startFrame ? latestEnd : null;
}

function roundSeconds(frames: number, fps: number): number {
	return Math.round((frames / fps) * 1000) / 1000;
}

function receiptItem(
	item: TimelineItem,
	fps: number,
	role: SlideshowReceiptItem['role']
): SlideshowReceiptItem {
	return {
		id: item.id,
		...(item.mediaId !== undefined && { mediaId: item.mediaId }),
		start: roundSeconds(item.from, fps),
		duration: roundSeconds(item.durationInFrames, fps),
		from: item.from,
		durationInFrames: item.durationInFrames,
		role
	};
}

/** Place a batch of photos as a slideshow in one undo entry. */
export function addPhotoSlideshowAction(
	options: AddPhotoSlideshowOptions
): PhotoSlideshowResult | null {
	const photos = options.media.filter(
		(entry) => entry.tags.includes('image') || entry.mimeType.startsWith('image/')
	);
	if (photos.length === 0) return null;

	return execute('ADD_PHOTO_SLIDESHOW', (): PhotoSlideshowResult => {
		const fps = timelineStore.fps;
		const canvasWidth = sequenceStore.activeWidth;
		const canvasHeight = sequenceStore.activeHeight;
		const startFrame = Math.max(0, Math.round(options.startFrame ?? timelineStore.currentFrame));
		const order: SlideshowOrder = options.order ?? 'listed';
		const movement: SlideshowMovement = options.movement ?? 'gentle';
		const pairPortraits = options.pairPortraits ?? true;
		const gap = Math.max(0, Math.min(200, options.gap ?? 0));
		const cornerRadius = Math.max(0, Math.min(200, options.cornerRadius ?? 0));
		const transitionName = options.transition ?? 'fade';
		const transitionSeconds = Math.max(0.1, Math.min(5, options.transitionSeconds ?? 0.5));

		const slides = planSlideshowSlides(photos, {
			canvasWidth,
			canvasHeight,
			order,
			movement,
			pairPortraits
		});

		let targetTotalFrames: number | undefined;
		if (options.fitToMusic) {
			if (options.music && options.music.duration > 0) {
				targetTotalFrames = Math.max(slides.length, Math.round(options.music.duration * fps));
			} else {
				const existingMusicEnd = findTimelineMusicEndFrame(startFrame);
				if (existingMusicEnd !== null && existingMusicEnd - startFrame >= slides.length) {
					targetTotalFrames = existingMusicEnd - startFrame;
				}
			}
		}

		const { timings, totalFrames, secondsPerSlide } = computeSlideshowTimings({
			slideCount: slides.length,
			startFrame,
			fps,
			secondsPerSlide: options.seconds ?? 4,
			targetTotalFrames
		});

		const roleTrackIds = new Map<string, string>();
		const trackFor = (
			role: string,
			itemType: TimelineItemKind,
			from: number,
			durationInFrames: number,
			stacking?: 'top' | 'bottom'
		): string => {
			const preferredTrackId = roleTrackIds.get(role);
			const track = ensureOpenTrackForRange({
				kind: itemType === 'audio' ? 'audio' : 'video',
				itemType,
				from,
				durationInFrames,
				preferredTrackId,
				stacking: preferredTrackId ? undefined : stacking
			});
			roleTrackIds.set(role, track.id);
			return track.id;
		};

		const createdSlides: Array<{
			kind: (typeof slides)[number]['kind'];
			primary: TimelineItem;
			allVisualIds: string[];
			durationInFrames: number;
		}> = [];
		const receiptItems: SlideshowReceiptItem[] = [];
		let pairedSlides = 0;
		let blurredSlides = 0;

		slides.forEach((slide, slideIndex) => {
			const { from, durationInFrames } = timings[slideIndex]!;

			if (slide.kind === 'paired') {
				pairedSlides += 1;
				const [leftPhoto, rightPhoto] = slide.photos;
				const cells = computeLayoutCells(
					[
						{
							id: 'left',
							sourceWidth: leftPhoto!.media.width || canvasWidth,
							sourceHeight: leftPhoto!.media.height || canvasHeight
						},
						{
							id: 'right',
							sourceWidth: rightPhoto!.media.width || canvasWidth,
							sourceHeight: rightPhoto!.media.height || canvasHeight
						}
					],
					canvasWidth,
					canvasHeight,
					{
						preset: 'side-by-side',
						gap,
						cornerRadius: cornerRadius > 0 ? cornerRadius : undefined,
						fit: 'fill'
					}
				);
				const linkedGroupId = crypto.randomUUID();
				const pairItems: TimelineItem[] = [];
				(
					[
						['left', leftPhoto!, 'slideshow-main'],
						['right', rightPhoto!, 'slideshow-pair']
					] as const
				).forEach(([slot, planned, role]) => {
					const placement = cells.get(slot)!;
					const srcW = planned.media.width || canvasWidth;
					const srcH = planned.media.height || canvasHeight;
					const motion = buildPhotoMotionKeyframes({
						sourceWidth: srcW,
						sourceHeight: srcH,
						cellWidth: placement.cell.width,
						cellHeight: placement.cell.height,
						durationInFrames,
						motion: planned.motion
					});
					const base = mediaClipItem(planned.media, {
						trackId: trackFor(
							role,
							'image',
							from,
							durationInFrames,
							role === 'slideshow-pair' ? 'top' : undefined
						),
						from,
						durationInFrames,
						fps,
						canvas: { width: canvasWidth, height: canvasHeight }
					});
					const item: TimelineItem = {
						...base,
						linkedGroupId,
						sourceWidth: srcW,
						sourceHeight: srcH,
						transform: placement.transform,
						crop: motion.crop,
						keyframes: motion.keyframes
					};
					timelineStore._addItem(item);
					pairItems.push(item);
					receiptItems.push(receiptItem(item, fps, 'photo'));
				});
				createdSlides.push({
					kind: 'paired',
					primary: pairItems[0]!,
					allVisualIds: pairItems.map((entry) => entry.id),
					durationInFrames
				});
				return;
			}

			if (slide.kind === 'portrait-blur') {
				blurredSlides += 1;
				const planned = slide.photos[0]!;
				const srcW = planned.media.width || canvasWidth;
				const srcH = planned.media.height || canvasHeight;
				const linkedGroupId = crypto.randomUUID();

				// Place foreground first so `stacking: 'bottom'` always lands strictly beneath it.
				const fgWidth = Math.max(
					1,
					Math.min(canvasWidth, Math.round(canvasHeight * (srcW / srcH)))
				);
				const motion = buildPhotoMotionKeyframes({
					sourceWidth: srcW,
					sourceHeight: srcH,
					cellWidth: fgWidth,
					cellHeight: canvasHeight,
					durationInFrames,
					motion: planned.motion
				});
				const fgBase = mediaClipItem(planned.media, {
					trackId: trackFor('slideshow-main', 'image', from, durationInFrames),
					from,
					durationInFrames,
					fps,
					canvas: { width: canvasWidth, height: canvasHeight }
				});
				const foreground: TimelineItem = {
					...fgBase,
					linkedGroupId,
					sourceWidth: srcW,
					sourceHeight: srcH,
					transform: {
						x: 0,
						y: 0,
						width: fgWidth,
						height: canvasHeight,
						anchorX: fgWidth / 2,
						anchorY: canvasHeight / 2,
						rotation: 0,
						...(cornerRadius > 0 && { cornerRadius })
					},
					crop: motion.crop,
					keyframes: motion.keyframes
				};
				timelineStore._addItem(foreground);

				// Blurred fill backdrop on a lower track.
				const backdropBase = mediaClipItem(planned.media, {
					trackId: trackFor('slideshow-backdrop', 'image', from, durationInFrames, 'bottom'),
					from,
					durationInFrames,
					fps,
					canvas: { width: canvasWidth, height: canvasHeight },
					label: `${planned.media.fileName} (blur)`
				});
				const backdrop: TimelineItem = {
					...backdropBase,
					linkedGroupId,
					sourceWidth: srcW,
					sourceHeight: srcH,
					crop: computeCoverCrop(srcW, srcH, canvasWidth, canvasHeight),
					transform: {
						x: 0,
						y: 0,
						width: canvasWidth,
						height: canvasHeight,
						anchorX: canvasWidth / 2,
						anchorY: canvasHeight / 2,
						rotation: 0,
						opacity: 1
					},
					effects: [
						{
							id: crypto.randomUUID(),
							type: 'gpu',
							effectId: BLUR_EFFECT_ID,
							enabled: true,
							params: { radius: BLUR_BACKDROP_RADIUS, samples: BLUR_BACKDROP_SAMPLES }
						}
					]
				};
				timelineStore._addItem(backdrop);

				receiptItems.push(receiptItem(foreground, fps, 'photo'));
				receiptItems.push(receiptItem(backdrop, fps, 'backdrop'));
				createdSlides.push({
					kind: 'portrait-blur',
					primary: foreground,
					allVisualIds: [foreground.id, backdrop.id],
					durationInFrames
				});
				return;
			}

			// Single full-frame photo filling the canvas.
			const planned = slide.photos[0]!;
			const srcW = planned.media.width || canvasWidth;
			const srcH = planned.media.height || canvasHeight;
			const motion = buildPhotoMotionKeyframes({
				sourceWidth: srcW,
				sourceHeight: srcH,
				cellWidth: canvasWidth,
				cellHeight: canvasHeight,
				durationInFrames,
				motion: planned.motion
			});
			const base = mediaClipItem(planned.media, {
				trackId: trackFor('slideshow-main', 'image', from, durationInFrames),
				from,
				durationInFrames,
				fps,
				canvas: { width: canvasWidth, height: canvasHeight }
			});
			const item: TimelineItem = {
				...base,
				sourceWidth: srcW,
				sourceHeight: srcH,
				transform: {
					x: 0,
					y: 0,
					width: canvasWidth,
					height: canvasHeight,
					anchorX: canvasWidth / 2,
					anchorY: canvasHeight / 2,
					rotation: 0,
					...(cornerRadius > 0 && { cornerRadius })
				},
				crop: motion.crop,
				keyframes: motion.keyframes
			};
			timelineStore._addItem(item);
			receiptItems.push(receiptItem(item, fps, 'photo'));
			createdSlides.push({
				kind: 'single',
				primary: item,
				allVisualIds: [item.id],
				durationInFrames
			});
		});

		// Add transitions between consecutive slides.
		if (transitionName !== 'none' && createdSlides.length > 1) {
			for (let i = 1; i < createdSlides.length; i += 1) {
				const prev = createdSlides[i - 1]!;
				const curr = createdSlides[i]!;
				const maxFrames = Math.max(
					2,
					Math.floor(Math.min(prev.durationInFrames, curr.durationInFrames) * 0.45)
				);
				const transitionFrames = Math.min(
					maxFrames,
					Math.max(2, Math.round(transitionSeconds * fps))
				);
				if (
					prev.kind === 'single' &&
					curr.kind === 'single' &&
					prev.primary.trackId === curr.primary.trackId
				) {
					try {
						addTransition(prev.primary.id, curr.primary.id, 'crossfade', transitionFrames, {
							presentation: transitionName,
							alignment: 0.5
						});
						continue;
					} catch {
						// Fall through to clean cross-layer fade if transition window is constrained.
					}
				}
				const halfFade = Math.round((transitionFrames / fps / 2) * 1000) / 1000;
				timelineStore._updateItems([
					...prev.allVisualIds.map((id) => ({ id, patch: { fadeOut: halfFade } })),
					...curr.allVisualIds.map((id) => ({ id, patch: { fadeIn: halfFade } }))
				]);
			}
		}

		// Optionally place a supplied music file aligned to the slideshow span.
		if (options.music) {
			const musicDuration = options.fitToMusic
				? totalFrames
				: Math.min(totalFrames, Math.max(1, Math.round(options.music.duration * fps)));
			const trackId = trackFor('slideshow-music', 'audio', startFrame, musicDuration);
			const base = mediaClipItem(options.music, {
				trackId,
				from: startFrame,
				durationInFrames: musicDuration,
				fps,
				canvas: { width: canvasWidth, height: canvasHeight }
			});
			const sourceFps = base.sourceFps ?? fps;
			const musicItem: TimelineItem = {
				...base,
				type: 'audio',
				transform: undefined,
				sourceStart: 0,
				sourceEnd: Math.round((musicDuration / fps) * sourceFps),
				volume: 1,
				audioFadeOut: Math.min(2, musicDuration / fps / 4)
			};
			timelineStore._addItem(musicItem);
			receiptItems.push(receiptItem(musicItem, fps, 'music'));
		}

		return {
			slideCount: slides.length,
			durationSeconds: roundSeconds(totalFrames, fps),
			secondsPerSlide: Math.round(secondsPerSlide * 1000) / 1000,
			pairedSlides,
			blurredSlides,
			fittedToMusic: targetTotalFrames !== undefined,
			items: receiptItems
		};
	});
}
