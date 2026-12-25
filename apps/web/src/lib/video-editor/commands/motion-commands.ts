/**
 * Registered editor commands for Steady (`clip.stabilize`), Follow
 * (`motion.follow`), and Hide (`clip.hide`).
 *
 * All three commands work identically from UI controls and from a single
 * MCP `video_edit` agent call handling multiple clips or regions at once.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError } from '@openpost/editor-shared/abort';
import { commandFailure, defineEditorCommand } from './types';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { mediaPool } from '../media/pool.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames';
import { frameToSourceSeconds } from '../media/render-plan';
import {
	DEFAULT_STABILIZATION_MAX_CROP,
	DEFAULT_STABILIZATION_STRENGTH,
	STABILIZATION_SLICE_PADDING_SECONDS,
	sliceCameraMotionTrack,
	solveStabilizationPlan
} from '../motion/stabilize-math';
import { decodeCameraMotionTrack, encodeCameraMotionTrack } from '../motion/compact-track';
import type { MotionSourceRange } from '../media/source-motion/camera-motion-range';
import { inspectorView } from '../inspector/inspector-view.svelte';
import { motionSession } from '../motion/motion-session.svelte';
import { setCurrentFrame } from '../timeline/actions/items';
import type {
	CameraMotionTrack,
	ClipStabilization,
	HideArea,
	LostTimeRange,
	StabilizationStatus
} from '../motion/types';
import {
	applyClipHideAreas,
	applyClipStabilization,
	applyFollowKeyframes
} from '../timeline/actions/motion-stabilize';

const id = z.string().min(1);
const unit = z.number().min(0).max(1);
const boxSchema = z.strictObject({
	x: unit,
	y: unit,
	width: z.number().gt(0).max(1),
	height: z.number().gt(0).max(1)
});

function stabilizationStatusMessage(status: StabilizationStatus, cropPercent: number): string {
	switch (status) {
		case 'already-steady':
			return m.motion_steady_already_steady();
		case 'limited':
			return m.motion_steady_limited({ crop: Math.round(cropPercent) });
		case 'unable':
			return m.motion_steady_unable();
		default:
			return m.motion_steady_crop_readout({ crop: Math.round(cropPercent) });
	}
}

function sourceKey(mediaId: string, videoStreamIndex?: number): string {
	return `${mediaId}:${videoStreamIndex ?? 0}`;
}

function actionFailureMessage(code: 'missing' | 'locked' | 'invalid'): string {
	switch (code) {
		case 'locked':
			return m.motion_error_locked();
		case 'missing':
			return m.motion_error_no_clip();
		default:
			return m.motion_error_not_video();
	}
}

function validateVideoClip(itemId: string): string | null {
	const item = timelineStore.itemById.get(itemId);
	if (!item) return m.motion_error_no_clip();
	if (item.type !== 'video') return m.motion_error_not_video();
	if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) {
		return m.motion_error_locked();
	}
	return null;
}

export const stabilizeClipCommand = defineEditorCommand({
	id: 'clip.stabilize',
	label: m.motion_steady,
	scope: 'timeline',
	exclusive: true,
	keywords: ['stabilize', 'steady', 'shaky', 'camera shake', 'tripod', 'smooth', 'deshake'],
	description:
		'Smooth camera shake (or lock like a tripod with lock: true) and auto-crop on one or many video clips. Pass enabled: false to turn it off.',
	args: z.strictObject({
		itemId: id.optional(),
		itemIds: z.array(id).min(1).optional(),
		enabled: z.boolean().default(true),
		strength: z.number().min(0).max(1).default(DEFAULT_STABILIZATION_STRENGTH),
		lock: z.boolean().default(false),
		maxCrop: z.number().min(0.05).max(0.5).default(DEFAULT_STABILIZATION_MAX_CROP)
	}),
	enabled: (_ctx, args) => {
		const ids = args.itemIds ?? (args.itemId ? [args.itemId] : []);
		if (ids.length === 0) return m.motion_error_no_clip();
		for (const itemId of ids) {
			const problem = validateVideoClip(itemId);
			if (problem) return problem;
		}
		return true;
	},
	run: async (_ctx, args) => {
		const ids = [...new Set(args.itemIds ?? (args.itemId ? [args.itemId] : []))];
		if (ids.length === 0) return commandFailure('invalid_target', m.motion_error_no_clip());

		const clips = ids.map((itemId) => timelineStore.itemById.get(itemId));
		for (const itemId of ids) {
			const problem = validateVideoClip(itemId);
			if (problem) {
				const item = timelineStore.itemById.get(itemId);
				const code =
					item && isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
						? 'locked'
						: 'invalid_target';
				return commandFailure(code, problem);
			}
		}

		if (!args.enabled) {
			const result = applyClipStabilization(
				ids.map((itemId) => {
					const existing = timelineStore.itemById.get(itemId)?.stabilization;
					return {
						itemId,
						stabilization: existing ? { ...existing, enabled: false } : undefined
					};
				})
			);
			if (!result.ok) return commandFailure(result.code, actionFailureMessage(result.code));
			return {
				ok: true,
				changed: true,
				undoable: true,
				clips: ids.map((itemId) => ({ itemId, enabled: false, status: 'off' as const }))
			};
		}

		// Group padded clip ranges per source so only needed source ranges are decoded,
		// and run distinct sources or split long ranges in parallel.
		const rangesBySource = new Map<
			string,
			{
				mediaId: string;
				videoStreamIndex: number | undefined;
				clipId: string;
				ranges: MotionSourceRange[];
			}
		>();
		for (const clip of clips) {
			if (!clip) continue;
			if (!clip.mediaId) {
				if (clip.stabilization?.track) continue;
				return commandFailure('missing_media', m.motion_error_missing_media());
			}
			const key = sourceKey(clip.mediaId, clip.videoStreamIndex);
			const span = getItemSourceSpanSeconds(clip, timelineStore.fps);
			const media = mediaPool.get(clip.mediaId);
			const maxEnd = media && media.duration > 0 ? media.duration : Infinity;
			const paddedRange: MotionSourceRange = span
				? {
						start: Math.max(0, span.start - STABILIZATION_SLICE_PADDING_SECONDS),
						end: Math.min(maxEnd, span.end + STABILIZATION_SLICE_PADDING_SECONDS)
					}
				: { start: 0, end: maxEnd };
			const group = rangesBySource.get(key);
			if (group) group.ranges.push(paddedRange);
			else {
				rangesBySource.set(key, {
					mediaId: clip.mediaId,
					videoStreamIndex: clip.videoStreamIndex,
					clipId: clip.id,
					ranges: [paddedRange]
				});
			}
		}

		const { cachedCameraMotion, measureSourceCameraMotion } =
			await import('../media/source-motion/camera-motion-client');
		const tracksBySource = new Map<string, CameraMotionTrack>();
		for (const [key, group] of rangesBySource) {
			const media = mediaPool.get(group.mediaId);
			if (!media) {
				const fallback = clips.find((c) => c?.mediaId === group.mediaId && c.stabilization?.track)
					?.stabilization?.track;
				if (fallback) {
					tracksBySource.set(key, decodeCameraMotionTrack(fallback));
					continue;
				}
				return commandFailure('missing_media', m.motion_error_missing_media());
			}
			const existing = cachedCameraMotion(media, group.videoStreamIndex, group.ranges);
			if (existing) {
				tracksBySource.set(key, existing);
				continue;
			}
			motionSession.busyItemId = group.clipId;
			try {
				const measured = await measureSourceCameraMotion(media, {
					videoStreamIndex: group.videoStreamIndex,
					ranges: group.ranges
				});
				tracksBySource.set(key, measured);
			} catch (error) {
				if (isAbortError(error)) {
					return commandFailure('cancelled', m.motion_error_cancelled(), { silent: true });
				}
				return commandFailure('analysis_failed', m.motion_steady_unable());
			} finally {
				if (motionSession.busyItemId === group.clipId) motionSession.busyItemId = null;
			}
		}

		const updates: Array<{ itemId: string; stabilization: ClipStabilization }> = [];
		const report: Array<{
			itemId: string;
			status: StabilizationStatus;
			cropPercent: number;
			shots: number;
			message: string;
		}> = [];

		for (const clip of clips) {
			if (!clip) continue;
			const fullTrack =
				(clip.mediaId
					? tracksBySource.get(sourceKey(clip.mediaId, clip.videoStreamIndex))
					: undefined) ??
				(clip.stabilization?.track ? decodeCameraMotionTrack(clip.stabilization.track) : undefined);
			if (!fullTrack) continue;
			const span = getItemSourceSpanSeconds(clip, timelineStore.fps);
			const sliced = span
				? sliceCameraMotionTrack(
						fullTrack,
						Math.max(0, span.start - STABILIZATION_SLICE_PADDING_SECONDS),
						span.end + STABILIZATION_SLICE_PADDING_SECONDS
					)
				: fullTrack;
			const plan = solveStabilizationPlan(sliced, {
				strength: args.strength,
				lock: args.lock,
				maxCrop: args.maxCrop,
				startSeconds: span?.start,
				endSeconds: span?.end
			});
			updates.push({
				itemId: clip.id,
				stabilization: {
					enabled: plan.status !== 'unable',
					strength: args.strength,
					lock: args.lock,
					maxCrop: args.maxCrop,
					track: encodeCameraMotionTrack(sliced)
				}
			});
			report.push({
				itemId: clip.id,
				status: plan.status,
				cropPercent: plan.cropPercent,
				shots: plan.shots,
				message: stabilizationStatusMessage(plan.status, plan.cropPercent)
			});
		}

		const applied = applyClipStabilization(updates);
		if (!applied.ok) return commandFailure(applied.code, actionFailureMessage(applied.code));
		const unableOnly = report.every((entry) => entry.status === 'unable');
		return {
			ok: true,
			changed: true,
			undoable: true,
			notice: unableOnly ? m.motion_steady_unable() : undefined,
			tone: unableOnly ? ('info' as const) : undefined,
			clips: report
		};
	}
});

export const followObjectCommand = defineEditorCommand({
	id: 'motion.follow',
	label: m.motion_follow_action,
	scope: 'timeline',
	exclusive: true,
	keywords: ['follow', 'track', 'object tracking', 'attach', 'callout', 'zoom follow', 'keyframes'],
	description:
		'Track an object in a normalized box on a video clip and write position keyframes onto targets (titles, stickers, shapes) or zoom keyframes, returning any lostRanges.',
	args: z.strictObject({
		sourceItemId: id,
		box: boxSchema,
		anchorFrame: z.number().int().nonnegative().optional(),
		startFrame: z.number().int().nonnegative().optional(),
		endFrame: z.number().int().nonnegative().optional(),
		targetItemIds: z.array(id).optional(),
		createZoom: z.boolean().default(false),
		zoom: z.number().min(1.1).max(4).default(1.8),
		preserveOffset: z.boolean().default(true)
	}),
	enabled: (_ctx, args) => {
		const source = timelineStore.itemById.get(args.sourceItemId);
		if (!source) return m.motion_error_no_clip();
		if (source.type !== 'video') return m.motion_error_not_video();
		if (!args.createZoom && !(args.targetItemIds && args.targetItemIds.length > 0)) {
			return m.motion_follow_pick_target();
		}
		return true;
	},
	run: async (_ctx, args) => {
		const source = timelineStore.itemById.get(args.sourceItemId);
		if (!source) return commandFailure('invalid_target', m.motion_error_no_clip());
		if (source.type !== 'video')
			return commandFailure('invalid_target', m.motion_error_not_video());
		if (!source.mediaId) return commandFailure('missing_media', m.motion_error_missing_media());
		const media = mediaPool.get(source.mediaId);
		if (!media) return commandFailure('missing_media', m.motion_error_missing_media());

		const clipStart = source.from;
		const clipEnd = source.from + source.durationInFrames - 1;
		const startFrame = Math.max(clipStart, Math.min(clipEnd, args.startFrame ?? clipStart));
		const endFrame = Math.max(startFrame, Math.min(clipEnd, args.endFrame ?? clipEnd));
		const anchorFrame = Math.max(
			startFrame,
			Math.min(endFrame, args.anchorFrame ?? timelineStore.currentFrame)
		);

		const fps = timelineStore.fps;
		const timeA = frameToSourceSeconds(source, startFrame, fps);
		const timeB = frameToSourceSeconds(source, endFrame, fps);
		const startSeconds = Math.min(timeA, timeB);
		const endSeconds = Math.max(timeA, timeB);
		const anchorTime = frameToSourceSeconds(source, anchorFrame, fps);

		motionSession.busyItemId = source.id;
		try {
			const { trackObjectsInSource } = await import('../media/source-motion/object-tracker-client');
			const tracked = await trackObjectsInSource(media, {
				videoStreamIndex: source.videoStreamIndex,
				startSeconds,
				endSeconds,
				targets: [{ id: 'follow', box: args.box, anchorTime }]
			});
			const result = tracked.results.follow;
			if (!result || result.samples.length === 0) {
				return commandFailure('tracking_failed', m.motion_error_nothing_found());
			}
			const applied = applyFollowKeyframes({
				sourceItemId: source.id,
				samples: result.samples,
				startFrame,
				endFrame,
				anchorFrame,
				targetItemIds: args.targetItemIds,
				createZoom: args.createZoom,
				zoom: args.zoom,
				preserveOffset: args.preserveOffset,
				canvasWidth: sequenceStore.activeWidth,
				canvasHeight: sequenceStore.activeHeight
			});
			if (!applied.ok) return commandFailure(applied.code, actionFailureMessage(applied.code));

			motionSession.lastFollow = {
				sourceItemId: source.id,
				box: args.box,
				anchorFrame,
				targetItemIds: applied.targetItemIds,
				createZoom: args.createZoom,
				lostRanges: result.lostRanges
			};

			const warnings = result.lostRanges.map(
				(range) => `Lost object from ${range.start.toFixed(2)}s to ${range.end.toFixed(2)}s`
			);
			return {
				ok: true,
				changed: true,
				undoable: true,
				sourceItemId: source.id,
				targetItemIds: applied.targetItemIds,
				keyframeCount: applied.keyframeCount,
				trackedFrames: result.samples.length,
				lostRanges: result.lostRanges,
				warnings
			};
		} catch (error) {
			if (isAbortError(error)) {
				return commandFailure('cancelled', m.motion_error_cancelled(), { silent: true });
			}
			return commandFailure('tracking_failed', m.motion_error_nothing_found());
		} finally {
			if (motionSession.busyItemId === source.id) motionSession.busyItemId = null;
		}
	}
});

const hideAreaInputSchema = z.strictObject({
	id: id.optional(),
	label: z.string().max(80).optional(),
	mode: z.enum(['blur', 'pixelate', 'cover']).default('blur'),
	shape: z.enum(['rectangle', 'ellipse']).default('rectangle'),
	strength: z.number().min(0.2).max(1).default(0.65),
	color: z
		.string()
		.regex(/^#[0-9a-f]{6}$/i)
		.default('#000000'),
	box: boxSchema,
	start: z.number().nonnegative().optional(),
	end: z.number().nonnegative().optional(),
	follow: z.boolean().default(false),
	anchorTime: z.number().nonnegative().optional(),
	enabled: z.boolean().default(true)
});

export const hideClipAreasCommand = defineEditorCommand({
	id: 'clip.hide',
	palette: true,
	label: m.motion_hide_area,
	scope: 'timeline',
	exclusive: true,
	keywords: [
		'hide',
		'blur',
		'pixelate',
		'mosaic',
		'censor',
		'redact',
		'privacy',
		'face',
		'plate',
		'cover'
	],
	description:
		'Add, update, or remove blur, pixelate, or cover areas on a video clip (omit start/end for whole clip), still or following. When lost, the box stays where last seen and widens; check lostRanges.',
	args: z.strictObject({
		itemId: id,
		areas: z.array(hideAreaInputSchema).optional(),
		removeIds: z.array(id).optional(),
		clear: z.boolean().default(false)
	}),
	enabled: (_ctx, args) => validateVideoClip(args.itemId) ?? true,
	run: async (ctx, args) => {
		const problem = validateVideoClip(args.itemId);
		const item = timelineStore.itemById.get(args.itemId);
		if (problem || !item) {
			const code =
				item && isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
					? 'locked'
					: 'invalid_target';
			return commandFailure(code, problem ?? m.motion_error_no_clip());
		}

		// From the command menu there is no area yet: let the person draw it.
		if (ctx.source === 'menu' && !args.areas && !args.removeIds && !args.clear) {
			inspectorView.revealSection('hide');
			const frame = timelineStore.currentFrame;
			if (frame < item.from || frame >= item.from + item.durationInFrames)
				setCurrentFrame(item.from);
			motionSession.boxMode = { kind: 'hide', itemId: item.id };
			return { ok: true as const, changed: false };
		}

		const span = getItemSourceSpanSeconds(item, timelineStore.fps) ?? {
			start: 0,
			end: item.durationInFrames / timelineStore.fps
		};

		const requestedAreas = args.areas ?? [];
		const prepared: HideArea[] = requestedAreas.map((entry) => {
			const hasBoth = entry.start !== undefined && entry.end !== undefined;
			const start = hasBoth ? Math.min(entry.start!, entry.end!) : entry.start;
			const end = hasBoth ? Math.max(entry.start!, entry.end!) : entry.end;
			const effStart = start ?? span.start;
			const effEnd = end ?? span.end;
			const existing = entry.id ? item.hideAreas?.find((a) => a.id === entry.id) : undefined;
			return {
				id: entry.id ?? crypto.randomUUID(),
				label: entry.label ?? existing?.label,
				mode: entry.mode,
				shape: entry.shape,
				strength: entry.strength,
				color: entry.color,
				box: entry.box,
				...(start !== undefined ? { start } : undefined),
				...(end !== undefined ? { end } : undefined),
				follow: entry.follow,
				anchorTime: Math.max(effStart, Math.min(effEnd, entry.anchorTime ?? effStart)),
				enabled: entry.enabled,
				path: entry.follow ? existing?.path : undefined,
				lostRanges: entry.follow ? existing?.lostRanges : undefined
			};
		});

		const toTrack = prepared.filter((area) => area.follow);
		const warnings: string[] = [];
		const allLostRanges: Record<string, LostTimeRange[]> = {};

		if (toTrack.length > 0) {
			const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
			if (!media) return commandFailure('missing_media', m.motion_error_missing_media());
			const rangeOf = (area: HideArea) => {
				const s = area.start ?? span.start;
				const e = area.end ?? span.end;
				return { start: Math.min(s, e), end: Math.max(s, e) };
			};
			const trackStart = Math.min(...toTrack.map((a) => rangeOf(a).start));
			const trackEnd = Math.max(...toTrack.map((a) => rangeOf(a).end));
			motionSession.busyItemId = item.id;
			try {
				const [{ trackObjectsInSource }, { buildSafeHidePath }] = await Promise.all([
					import('../media/source-motion/object-tracker-client'),
					import('../media/source-motion/object-tracker')
				]);
				const tracked = await trackObjectsInSource(media, {
					videoStreamIndex: item.videoStreamIndex,
					startSeconds: trackStart,
					endSeconds: trackEnd,
					targets: toTrack.map((area) => {
						const r = rangeOf(area);
						return {
							id: area.id,
							box: area.box,
							anchorTime: area.anchorTime ?? r.start
						};
					})
				});
				for (const area of toTrack) {
					const r = rangeOf(area);
					const raw = tracked.results[area.id];
					const inRange = raw
						? raw.samples.filter(
								(sample) => sample.time >= r.start - 0.05 && sample.time <= r.end + 0.05
							)
						: [];
					const sourceSamples = inRange.length > 0 ? inRange : (raw?.samples ?? []);
					const safe = buildSafeHidePath(sourceSamples, area.box, r);
					area.path = safe.path;
					area.lostRanges = safe.lostRanges;
					if (safe.lostRanges.length > 0) {
						allLostRanges[area.id] = safe.lostRanges;
						for (const range of safe.lostRanges) {
							warnings.push(
								`Tracking lost on hide area ${area.id} (${range.start.toFixed(2)}s to ${range.end.toFixed(2)}s); box was held and widened.`
							);
						}
					}
				}
			} catch (error) {
				if (isAbortError(error)) {
					return commandFailure('cancelled', m.motion_error_cancelled(), { silent: true });
				}
				return commandFailure('tracking_failed', m.motion_error_nothing_found());
			} finally {
				if (motionSession.busyItemId === item.id) motionSession.busyItemId = null;
			}
		}

		const applied = applyClipHideAreas(item.id, {
			upserts: prepared,
			removeIds: args.removeIds,
			clear: args.clear
		});
		if (!applied.ok) return commandFailure(applied.code, actionFailureMessage(applied.code));
		const lockedNotice =
			applied.skippedLockedIds.length > 0
				? m.motion_hide_locked_siblings({ count: applied.skippedLockedIds.length })
				: undefined;
		if (applied.skippedLockedIds.length > 0) {
			warnings.push(
				`Skipped ${applied.skippedLockedIds.length} other piece(s) of this camera on a locked track: ${applied.skippedLockedIds.join(', ')}`
			);
		}
		return {
			ok: true,
			changed: true,
			undoable: true,
			notice: lockedNotice,
			tone: lockedNotice ? ('info' as const) : undefined,
			itemId: item.id,
			hideIds: applied.hideIds,
			skippedLockedIds: applied.skippedLockedIds,
			lostRanges: allLostRanges,
			warnings
		};
	}
});

export const motionCommands = [stabilizeClipCommand, followObjectCommand, hideClipAreasCommand];
