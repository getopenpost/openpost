/**
 * Pre-render timeline analysis for damage tracking: finds runs of statically identical frames
 * before decoding or drawing anything, estimates per-frame dynamic area, and chooses per-piece
 * whether static skipping, partial-frame encoding, runtime probing, or regular encoding is cheapest.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	collectAdjustmentLayers,
	effectsForItemAtFrame,
	sequenceColorGradeEffectsAtFrame,
	type AdjustmentLayerScope
} from '../effects/adjustment-layers';
import { getGpuEffectDefaultParams, gpuEffectMoves } from '../effects/gpu/registry';
import type { ItemEffect } from '../effects/types';
import { mapTimelineFrameToLottieFrame } from '../lottie/frame-map';
import { isAnimatedImageMedia } from '../media/animated-image-plan';
import { visualClipFadeOpacityAtFrame } from '../media/clip-fades';
import { mediaDrawGeometry, scaleItemForCanvas } from '../media/render-geometry';
import {
	frameToSourceSeconds,
	isVisibleAtFrame,
	paintOrder,
	prepareTransitionBlends,
	SAME_TIME,
	selectCuesAtFrame,
	transitionBlendsAtFrame
} from '../media/render-plan';
import type { Project, TimelineItem } from '../project/types';
import {
	resolveAnimatedItemAt,
	type AnimatedItemMotionContext
} from '../timeline/animated-properties';
import { isTextMotionActive } from '../timeline/text-motion-eval';
import { timerValue } from '../timers/timer';
import { captionTimelineOffset } from '../transcript/caption-source-mapping';
import { activeWordIndexAtFrame } from '../transcript/karaoke';
import type { ExportPiece } from './splice-plan';

/** How a rendered (non-spliced) piece should use damage tracking. */
export type DamageMode = 'static' | 'partial' | 'probe' | 'repeat';

export interface StaticPlanInput {
	project: Project;
	media: ReadonlyMap<string, MediaMetadata>;
	/** Optional sorted display-order packet timestamps per mediaId for exact sub-fps repeat detection. */
	packetTimes?: ReadonlyMap<string, readonly number[]>;
	startFrame: number;
	totalFrames: number;
	width: number;
	height: number;
	burnSubtitles: boolean;
}

export interface StaticTimelineAnalysis {
	/** 1 when output frame `i` is guaranteed by the plan to equal output frame `i - 1`. */
	repeats: Uint8Array;
	/** Estimated fraction [0, 1] of output pixels covered by items that change on frame `i`. */
	dynamicArea: Float32Array;
	/** 1 when frame `i` has a large constant-placement video layer eligible for runtime SIMD diff. */
	largeStaticVideos: Uint8Array;
	/** 1 when frame `i` has a sub-project-fps video (e.g. 30 fps in 60 fps) with regular repeats. */
	subFpsVideos: Uint8Array;
	/** 1 when frame `i` has full-frame motion (transition, fade, zoom/pan, shader, moving effect). */
	fullMotion: Uint8Array;
	/** Total frames statically proven to repeat the previous frame. */
	repeatCount: number;
}

/** A constant-placement video covering more than this fraction of the frame uses a runtime probe. */
const LARGE_VIDEO_AREA_THRESHOLD = 0.35;
/** Above this known dynamic area fraction, full-frame encoding is cheaper than partial encoding. */
const MAX_PARTIAL_DYNAMIC_AREA = 0.4;
/** Minimum length of a standalone static-hold piece. */
const MIN_STATIC_RUN_FRAMES = 8;
/** Minimum length of a known partial-damage or sub-fps repeat piece. */
const MIN_PARTIAL_PIECE_FRAMES = 24;
/** Minimum length of a runtime-probed large-video piece (avoids probing short splice tails). */
const MIN_PROBE_PIECE_FRAMES = 90;
/** Maximum short full-motion gap (e.g. a fade transition) bridged inside a probed run. */
const MAX_PROBE_BRIDGE_FRAMES = 60;

interface PreparedItem {
	item: TimelineItem;
	trackOrder: number;
	media: MediaMetadata | undefined;
	/** True when transform, crop, and item effects cannot vary except via fadeIn/fadeOut. */
	constantAppearance: boolean;
	/** True when any enabled effect on the item moves with time on its own. */
	hasMovingEffect: boolean;
	/** True when item has fadeIn or fadeOut. */
	hasFades: boolean;
	/** Estimated fraction of output pixels covered by the item when static in placement. */
	staticAreaFraction: number;
	/** True when this is a video whose effective source frame rate is substantially below output fps. */
	isSubFpsVideo: boolean;
	/** Probed display-order packet times if provided for this video item. */
	packetTimes: readonly number[] | null;
}

function hasEnabledMovingEffect(effects: readonly ItemEffect[] | undefined): boolean {
	if (!effects?.length) return false;
	for (const effect of effects) {
		if (!effect.enabled) continue;
		const params = { ...getGpuEffectDefaultParams(effect.effectId), ...effect.params };
		if (gpuEffectMoves(effect.effectId, params)) return true;
	}
	return false;
}

function hasKeyframes(item: TimelineItem): boolean {
	if (item.keyframes && Object.keys(item.keyframes).length > 0) return true;
	if (item.vectorKeyframes && Object.keys(item.vectorKeyframes).length > 0) return true;
	return false;
}

function itemAreaFraction(
	item: TimelineItem,
	media: MediaMetadata | undefined,
	width: number,
	height: number,
	projectWidth: number,
	projectHeight: number
): number {
	if (item.type === 'background') {
		const w = ((item.transform?.width ?? projectWidth) * width) / projectWidth;
		const h = ((item.transform?.height ?? projectHeight) * height) / projectHeight;
		return Math.min(1, Math.max(0, (w * h) / (width * height)));
	}
	const scaled = scaleItemForCanvas(item, width / projectWidth, height / projectHeight);
	const srcW = Math.max(
		1,
		media?.width ??
			item.sourceWidth ??
			scaled.textLayoutSize?.width ??
			scaled.transform?.width ??
			width
	);
	const srcH = Math.max(
		1,
		media?.height ??
			item.sourceHeight ??
			scaled.textLayoutSize?.height ??
			scaled.transform?.height ??
			height
	);
	const g = mediaDrawGeometry(scaled, srcW, srcH, width, height);
	const scaleX = Math.abs(scaled.transform?.scaleX ?? 1);
	const scaleY = Math.abs(scaled.transform?.scaleY ?? 1);
	const vx = g.centerX + (g.viewportRect.x - g.anchorX) * scaleX;
	const vy = g.centerY + (g.viewportRect.y - g.anchorY) * scaleY;
	const vw = g.viewportRect.width * scaleX;
	const vh = g.viewportRect.height * scaleY;
	const left = Math.max(0, Math.min(vx, vx + vw));
	const top = Math.max(0, Math.min(vy, vy + vh));
	const right = Math.min(width, Math.max(vx, vx + vw));
	const bottom = Math.min(height, Math.max(vy, vy + vh));
	if (right <= left || bottom <= top) return 0;
	return ((right - left) * (bottom - top)) / (width * height);
}

/** Largest index `i` with `times[i] <= target`, or 0 when none precedes target. */
function packetIndexAt(times: readonly number[], target: number): number {
	let lo = 0;
	let hi = times.length - 1;
	let found = 0;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		if (times[mid]! <= target) {
			found = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return found;
}

function sameEffects(
	a: readonly ItemEffect[] | undefined,
	b: readonly ItemEffect[] | undefined
): boolean {
	const la = a?.length ?? 0;
	const lb = b?.length ?? 0;
	if (la !== lb) return false;
	if (la === 0) return true;
	return JSON.stringify(a) === JSON.stringify(b);
}

function sameResolvedItem(a: TimelineItem, b: TimelineItem): boolean {
	if (a === b) return true;
	return (
		JSON.stringify(a.transform) === JSON.stringify(b.transform) &&
		JSON.stringify(a.crop) === JSON.stringify(b.crop) &&
		sameEffects(a.effects, b.effects) &&
		a.strokeWidth === b.strokeWidth &&
		a.fontSize === b.fontSize &&
		a.letterSpacing === b.letterSpacing &&
		a.lineHeight === b.lineHeight &&
		JSON.stringify(a.background) === JSON.stringify(b.background) &&
		JSON.stringify(a.pathVertices) === JSON.stringify(b.pathVertices)
	);
}

function itemContentStaticBetween(
	prepared: PreparedItem,
	fPrev: number,
	fCur: number,
	fps: number
): boolean {
	const { item, media, packetTimes } = prepared;
	switch (item.type) {
		case 'background':
			return item.background?.kind !== 'shader';
		case 'image':
			return !isAnimatedImageMedia(media);
		case 'shape':
			return !item.callout;
		case 'text': {
			if (item.callout) return false;
			if (
				item.textMotion &&
				(isTextMotionActive(item.textMotion, fPrev - item.from, item.durationInFrames) ||
					isTextMotionActive(item.textMotion, fCur - item.from, item.durationInFrames))
			) {
				return false;
			}
			if (item.timer) {
				if (item.timer.style !== 'numbers') return false;
				const prevText = timerValue(item.timer, fPrev - item.from, item.durationInFrames, fps).text;
				const curText = timerValue(item.timer, fCur - item.from, item.durationInFrames, fps).text;
				return prevText === curText;
			}
			return true;
		}
		case 'subtitle': {
			const offset = captionTimelineOffset(item);
			const prevFrame = fPrev - offset;
			const curFrame = fCur - offset;
			const prevCue = selectCuesAtFrame(item.cues ?? [], prevFrame)[0];
			const curCue = selectCuesAtFrame(item.cues ?? [], curFrame)[0];
			if (prevCue !== curCue) return false;
			if (curCue && item.captionHighlightMode === 'karaoke' && curCue.words?.length) {
				return (
					activeWordIndexAtFrame(curCue.words, prevFrame) ===
					activeWordIndexAtFrame(curCue.words, curFrame)
				);
			}
			return true;
		}
		case 'lottie': {
			const map = (f: number) =>
				mapTimelineFrameToLottieFrame({
					localFrame: f - item.from + (item.lottiePhaseOffset ?? 0),
					projectFps: fps,
					speed: item.speed ?? 1,
					totalFrames: item.lottieTotalFrames ?? 1,
					frameRate: item.lottieFrameRate ?? item.sourceFps ?? 30,
					loop: item.lottieLoop ?? true,
					reversed: item.lottieReversed,
					loopMode: item.lottieLoopMode,
					segmentStart: item.lottieSegmentStart,
					segmentEnd: item.lottieSegmentEnd
				});
			return map(fPrev) === map(fCur);
		}
		case 'video': {
			if (item.demo) return false;
			const tPrev = frameToSourceSeconds(item, fPrev, fps);
			const tCur = frameToSourceSeconds(item, fCur, fps);
			if (Math.abs(tCur - tPrev) <= 1e-9) return true;
			if (packetTimes && packetTimes.length > 0) {
				return (
					packetIndexAt(packetTimes, tPrev + SAME_TIME) ===
					packetIndexAt(packetTimes, tCur + SAME_TIME)
				);
			}
			return false;
		}
		default:
			return false;
	}
}

interface AdjustmentCheck {
	same: boolean;
	moving: boolean;
}

function isAdjustmentConstant(
	adjustments: readonly AdjustmentLayerScope[],
	trackOrder: number,
	item: TimelineItem,
	fPrev: number,
	fCur: number
): AdjustmentCheck {
	if (adjustments.length === 0) return { same: true, moving: false };
	const prev = effectsForItemAtFrame(item, trackOrder, adjustments, fPrev);
	const cur = effectsForItemAtFrame(item, trackOrder, adjustments, fCur);
	return {
		same: sameEffects(prev, cur),
		moving: hasEnabledMovingEffect(cur)
	};
}

/** Analyze every frame in `[startFrame, startFrame + totalFrames)` for static repeats and damage. */
export function analyzeTimelineStatics(input: StaticPlanInput): StaticTimelineAnalysis {
	const { project, media, packetTimes, startFrame, totalFrames, width, height, burnSubtitles } =
		input;
	const fps = project.metadata.fps;
	const projectWidth = project.metadata.width;
	const projectHeight = project.metadata.height;
	const items = project.timeline?.items ?? [];
	const tracks = project.timeline?.tracks ?? [];

	const repeats = new Uint8Array(totalFrames);
	const dynamicArea = new Float32Array(totalFrames);
	const largeStaticVideos = new Uint8Array(totalFrames);
	const subFpsVideos = new Uint8Array(totalFrames);
	const fullMotion = new Uint8Array(totalFrames);

	const trackOrderById = new Map(tracks.map((track) => [track.id, track.order]));
	const adjustments = collectAdjustmentLayers(items, tracks);
	const visualItems = paintOrder(items, tracks).filter(
		(item) =>
			item.type === 'video' ||
			item.type === 'image' ||
			item.type === 'lottie' ||
			item.type === 'text' ||
			item.type === 'shape' ||
			item.type === 'background' ||
			item.type === 'composition' ||
			(burnSubtitles && item.type === 'subtitle')
	);
	const itemsById = new Map(visualItems.map((item) => [item.id, item]));
	const transitions = prepareTransitionBlends(project.timeline?.transitions ?? [], itemsById);
	const motionContext: AnimatedItemMotionContext = {
		fps,
		frameWidth: projectWidth,
		frameHeight: projectHeight,
		items,
		itemById: new Map(items.map((item) => [item.id, item]))
	};

	const prepared: PreparedItem[] = visualItems.map((item) => {
		const m = item.mediaId ? media.get(item.mediaId) : undefined;
		const moving = hasEnabledMovingEffect(item.effects);
		const constantAppearance =
			!moving &&
			!hasKeyframes(item) &&
			!item.motionLayers?.length &&
			!item.transformParent &&
			!item.demo &&
			!item.callout;
		const area = itemAreaFraction(item, m, width, height, projectWidth, projectHeight);
		const srcFps =
			item.sourceFps && item.sourceFps > 0 ? item.sourceFps : m?.fps && m.fps > 0 ? m.fps : fps;
		const effectiveFps = srcFps * Math.max(0.01, Math.abs(item.speed ?? 1));
		const isSubFpsVideo =
			item.type === 'video' && !item.demo && !item.isReversed && effectiveFps < fps * 0.85;
		return {
			item,
			trackOrder: trackOrderById.get(item.trackId) ?? 0,
			media: m,
			constantAppearance,
			hasMovingEffect: moving,
			hasFades: Boolean(item.fadeIn || item.fadeOut),
			staticAreaFraction: area,
			isSubFpsVideo,
			packetTimes: item.mediaId ? (packetTimes?.get(item.mediaId) ?? null) : null
		};
	});

	let repeatCount = 0;

	for (let i = 0; i < totalFrames; i++) {
		const f = startFrame + i;
		const fPrev = f - 1;

		// Any active transition makes the frame full-motion.
		if (
			transitionBlendsAtFrame(transitions, f).size > 0 ||
			(i > 0 && transitionBlendsAtFrame(transitions, fPrev).size > 0)
		) {
			fullMotion[i] = 1;
			dynamicArea[i] = 1;
			continue;
		}

		// Sequence-level colour grades.
		const seqCur = sequenceColorGradeEffectsAtFrame(adjustments, f);
		if (hasEnabledMovingEffect(seqCur)) {
			fullMotion[i] = 1;
			dynamicArea[i] = 1;
			continue;
		}
		if (i > 0) {
			const seqPrev = sequenceColorGradeEffectsAtFrame(adjustments, fPrev);
			if (!sameEffects(seqPrev, seqCur)) {
				fullMotion[i] = 1;
				dynamicArea[i] = 1;
				continue;
			}
		}

		let allStatic = i > 0;
		let areaSum = 0;
		let isFullMotion = false;
		let hasLargeVideo = false;
		let hasSubFpsVideo = false;
		let hasFullRateDynamicVideo = false;

		for (const p of prepared) {
			const visCur = isVisibleAtFrame(p.item, f);
			const visPrev = i > 0 ? isVisibleAtFrame(p.item, fPrev) : false;
			if (!visCur && !visPrev) continue;

			if (p.item.type === 'shape' && p.item.isMask) {
				if (visCur !== visPrev) {
					allStatic = false;
					isFullMotion = true;
					break;
				}
				if (!p.constantAppearance) {
					const a = resolveAnimatedItemAt(p.item, fPrev, motionContext);
					const b = resolveAnimatedItemAt(p.item, f, motionContext);
					if (!sameResolvedItem(a, b)) {
						allStatic = false;
						isFullMotion = true;
						break;
					}
				}
				continue;
			}

			if (visCur !== visPrev) {
				// Item entered or exited on this frame (only a 1-frame cut, not sustained full motion).
				allStatic = false;
				if (p.staticAreaFraction > LARGE_VIDEO_AREA_THRESHOLD && p.item.type === 'video') {
					// On the first frame of a segment (i === 0), evaluate ongoing motion instead of treating entry as a cut.
					if (i === 0) {
						if (!p.constantAppearance || p.hasMovingEffect) {
							isFullMotion = true;
							break;
						}
						if (p.hasFades && visualClipFadeOpacityAtFrame(p.item, f, fps) < 1) {
							isFullMotion = true;
							break;
						}
						if (!itemContentStaticBetween(p, f, f + 1, fps)) {
							hasLargeVideo = true;
							if (p.isSubFpsVideo) hasSubFpsVideo = true;
							else hasFullRateDynamicVideo = true;
						}
					} else {
						areaSum = Math.min(1, areaSum + p.staticAreaFraction);
					}
				} else if (i === 0) {
					// Frame 0: check whether the item changes between frame 0 and frame 1 for steady-state classification.
					if (p.hasMovingEffect) {
						isFullMotion = true;
						break;
					}
					const nextVis = isVisibleAtFrame(p.item, f + 1);
					let appearanceSame = p.constantAppearance;
					if (appearanceSame && p.hasFades) {
						appearanceSame =
							visualClipFadeOpacityAtFrame(p.item, f, fps) ===
							visualClipFadeOpacityAtFrame(p.item, f + 1, fps);
					}
					if (!appearanceSame && nextVis) {
						const r0 = resolveAnimatedItemAt(p.item, f, motionContext);
						const r1 = resolveAnimatedItemAt(p.item, f + 1, motionContext);
						appearanceSame = sameResolvedItem(r0, r1);
					}
					if (!appearanceSame) {
						if (p.staticAreaFraction > MAX_PARTIAL_DYNAMIC_AREA) {
							isFullMotion = true;
							break;
						}
						areaSum = Math.min(1, areaSum + p.staticAreaFraction);
					} else if (nextVis && !itemContentStaticBetween(p, f, f + 1, fps)) {
						if (p.item.type === 'video' && p.staticAreaFraction > LARGE_VIDEO_AREA_THRESHOLD) {
							hasLargeVideo = true;
							if (p.isSubFpsVideo) hasSubFpsVideo = true;
							else hasFullRateDynamicVideo = true;
						} else if (p.item.type === 'background' || p.item.type === 'composition') {
							isFullMotion = true;
							break;
						} else {
							areaSum = Math.min(1, areaSum + p.staticAreaFraction);
						}
					}
				} else {
					areaSum = Math.min(1, areaSum + p.staticAreaFraction);
				}
				continue;
			}

			// Visible on both fPrev and f.
			if (p.hasMovingEffect) {
				allStatic = false;
				if (p.staticAreaFraction > MAX_PARTIAL_DYNAMIC_AREA) {
					isFullMotion = true;
					break;
				}
				areaSum = Math.min(1, areaSum + p.staticAreaFraction);
				continue;
			}

			const adj = isAdjustmentConstant(adjustments, p.trackOrder, p.item, fPrev, f);
			if (adj.moving || !adj.same) {
				allStatic = false;
				if (p.staticAreaFraction > MAX_PARTIAL_DYNAMIC_AREA) {
					isFullMotion = true;
					break;
				}
				areaSum = Math.min(1, areaSum + p.staticAreaFraction);
				continue;
			}

			let appearanceStatic = p.constantAppearance;
			if (appearanceStatic && p.hasFades) {
				appearanceStatic =
					visualClipFadeOpacityAtFrame(p.item, fPrev, fps) ===
					visualClipFadeOpacityAtFrame(p.item, f, fps);
			}
			if (!appearanceStatic) {
				const rPrev = resolveAnimatedItemAt(p.item, fPrev, motionContext);
				const rCur = resolveAnimatedItemAt(p.item, f, motionContext);
				appearanceStatic =
					sameResolvedItem(rPrev, rCur) &&
					visualClipFadeOpacityAtFrame(p.item, fPrev, fps) ===
						visualClipFadeOpacityAtFrame(p.item, f, fps);
			}

			if (!appearanceStatic) {
				allStatic = false;
				// Animated large item (zoom/pan photo, fading full clip, etc.) changes every pixel.
				if (p.staticAreaFraction > MAX_PARTIAL_DYNAMIC_AREA) {
					isFullMotion = true;
					break;
				}
				areaSum = Math.min(1, areaSum + p.staticAreaFraction);
				continue;
			}

			// Appearance is identical between fPrev and f; check content.
			const contentStatic = itemContentStaticBetween(p, fPrev, f, fps);
			if (!contentStatic) {
				allStatic = false;
				if (p.item.type === 'video' && p.staticAreaFraction > LARGE_VIDEO_AREA_THRESHOLD) {
					hasLargeVideo = true;
					if (p.isSubFpsVideo) hasSubFpsVideo = true;
					else hasFullRateDynamicVideo = true;
				} else if (
					(p.item.type === 'background' || p.item.type === 'composition') &&
					p.staticAreaFraction > MAX_PARTIAL_DYNAMIC_AREA
				) {
					isFullMotion = true;
					break;
				} else {
					areaSum = Math.min(1, areaSum + p.staticAreaFraction);
					if (p.item.type === 'video' && !p.isSubFpsVideo) hasFullRateDynamicVideo = true;
				}
			}
		}

		if (isFullMotion) {
			fullMotion[i] = 1;
			dynamicArea[i] = 1;
		} else if (allStatic) {
			repeats[i] = 1;
			repeatCount++;
		} else {
			dynamicArea[i] = areaSum;
			if (hasLargeVideo) largeStaticVideos[i] = 1;
			if (hasSubFpsVideo && !hasFullRateDynamicVideo && areaSum === 0) subFpsVideos[i] = 1;
		}
	}

	return { repeats, dynamicArea, largeStaticVideos, subFpsVideos, fullMotion, repeatCount };
}

/**
 * Partition non-spliced export pieces into static holds, known partial-damage runs, runtime-probed
 * runs, repeat-skipping runs, and regular full-motion WebCodecs pieces. Spliced pieces pass through.
 */
export function planDamagePieces(
	pieces: readonly ExportPiece[],
	analysis: StaticTimelineAnalysis
): ExportPiece[] {
	const { repeats, dynamicArea, largeStaticVideos, subFpsVideos, fullMotion } = analysis;
	const out: ExportPiece[] = [];

	for (const piece of pieces) {
		if (piece.splice || piece.frameCount <= 0) {
			out.push(piece);
			continue;
		}
		const pieceStart = piece.firstFrame;
		const pieceEnd = pieceStart + piece.frameCount;

		// Tag each frame inside the piece with its candidate mode:
		// 0 = full-motion (WebCodecs), 1 = static hold, 2 = partial, 3 = probe, 4 = repeat (sub-fps).
		const tags = new Uint8Array(piece.frameCount);
		for (let i = 0; i < piece.frameCount; i++) {
			const f = pieceStart + i;
			if (fullMotion[f] !== 0) {
				tags[i] = 0;
			} else if (repeats[f] !== 0) {
				tags[i] = 1;
			} else if (subFpsVideos[f] !== 0) {
				tags[i] = 4;
			} else if (largeStaticVideos[f] !== 0 && dynamicArea[f]! <= MAX_PARTIAL_DYNAMIC_AREA) {
				tags[i] = 3;
			} else if (dynamicArea[f]! <= MAX_PARTIAL_DYNAMIC_AREA) {
				tags[i] = 2;
			} else {
				// Isolated 1-frame cut into a static hold (e.g. next title card / photo cut) joins the hold.
				const nextIsRepeat = f + 1 < pieceEnd && repeats[f + 1] !== 0;
				const prevIsStatic = i > 0 && tags[i - 1] === 1;
				tags[i] = nextIsRepeat || (prevIsStatic && f + 1 === pieceEnd) ? 1 : 0;
			}
		}

		// Promote a single cut/tick frame immediately preceding a static repeat run to tag 1 so the
		// hold owns its key frame (e.g. a title cut or numbers timer tick every second).
		for (let i = piece.frameCount - 2; i >= 0; i--) {
			if (tags[i + 1] === 1 && tags[i] === 2 && (i === 0 || tags[i - 1] !== 2)) {
				tags[i] = 1;
			}
		}

		// Merge consecutive frames of the same tag into runs, then demote too-short runs to WebCodecs.
		const runs: Array<{ start: number; count: number; tag: number }> = [];
		for (let i = 0; i < piece.frameCount;) {
			const tag = tags[i]!;
			let j = i + 1;
			while (j < piece.frameCount && tags[j] === tag) j++;
			runs.push({ start: pieceStart + i, count: j - i, tag });
			i = j;
		}

		for (let r = 0; r < runs.length; r++) {
			const run = runs[r]!;
			if (run.tag === 1) {
				let reps = 0;
				for (let f = run.start; f < run.start + run.count; f++) if (repeats[f] !== 0) reps++;
				if (run.count < MIN_STATIC_RUN_FRAMES || reps < Math.max(4, run.count * 0.4)) {
					run.tag = 0;
				}
			} else if (run.tag === 2 || run.tag === 4) {
				if (run.count < MIN_PARTIAL_PIECE_FRAMES) {
					run.tag = 0;
				}
			} else if (run.tag === 3) {
				if (run.count < MIN_PROBE_PIECE_FRAMES) {
					run.tag = 0;
				}
			}
		}

		// Coalesce adjacent runs with identical tags after demotion.
		const merged: Array<{ start: number; count: number; tag: number }> = [];
		for (const run of runs) {
			const prev = merged.at(-1);
			if (prev && prev.tag === run.tag) prev.count += run.count;
			else merged.push({ ...run });
		}

		// Do not split a probed piece across short full-motion gaps (such as fade transitions):
		// splitting forces extra mid-clip seeks if the runtime probe falls back to WebCodecs.
		const bridged: Array<{ start: number; count: number; tag: number }> = [];
		for (let i = 0; i < merged.length; i++) {
			const cur = merged[i]!;
			const prev = bridged.at(-1);
			const next = merged[i + 1];
			if (
				cur.tag === 0 &&
				cur.count <= MAX_PROBE_BRIDGE_FRAMES &&
				prev?.tag === 3 &&
				next?.tag === 3
			) {
				prev.count += cur.count + next.count;
				i++;
			} else {
				bridged.push(cur);
			}
		}

		const modeOf = (tag: number): DamageMode | undefined =>
			tag === 1
				? 'static'
				: tag === 2
					? 'partial'
					: tag === 3
						? 'probe'
						: tag === 4
							? 'repeat'
							: undefined;

		for (const run of bridged) {
			const damage = modeOf(run.tag);
			const next: ExportPiece = {
				firstFrame: run.start,
				frameCount: run.count
			};
			if (damage) next.damage = damage;
			out.push(next);
		}
	}

	return out;
}
