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
	cachedCameraMotion,
	measureSourceCameraMotion
} from '../media/source-motion/camera-motion-client';
import { trackObjectsInSource } from '../media/source-motion/object-tracker-client';
import { buildSafeHidePath } from '../media/source-motion/object-tracker';
import {
	DEFAULT_STABILIZATION_MAX_CROP,
	DEFAULT_STABILIZATION_STRENGTH,
	sliceCameraMotionTrack,
	solveStabilizationPlan
} from '../motion/stabilize-math';
import { motionSession } from '../motion/motion-session.svelte';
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
const boxSchema = z.object({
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

export const stabilizeClipCommand = defineEditorCommand({
	id: 'clip.stabilize',
	label: m.motion_steady,
	scope: 'timeline',
	exclusive: true,
	description:
		'Measure camera movement once per source, smooth shaky motion (or lock like a tripod with lock: true), and auto-crop just enough on one or many video clips. Pass enabled: false to turn stabilization off.',
	args: z.object({
		itemId: id.optional(),
		itemIds: z.array(id).min(1).optional(),
		enabled: z.boolean().default(true),
		strength: z.number().min(0).max(1).default(DEFAULT_STABILIZATION_STRENGTH),
		lock: z.boolean().default(false),
		maxCrop: z.number().min(0.05).max(0.5).default(DEFAULT_STABILIZATION_MAX_CROP)
	}),
	enabled: (_ctx, args) => {
		const ids = args.itemIds ?? (args.itemId ? [args.itemId] : []);
		if (ids.length === 0) return m.demo_invalid();
		for (const itemId of ids) {
			const item = timelineStore.itemById.get(itemId);
			if (
				!item ||
				item.type !== 'video' ||
				isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
			) {
				return m.demo_invalid();
			}
		}
		return true;
	},
	run: async (_ctx, args) => {
		const ids = [...new Set(args.itemIds ?? (args.itemId ? [args.itemId] : []))];
		if (ids.length === 0) return commandFailure('invalid_target', m.demo_invalid());

		const clips = ids.map((itemId) => timelineStore.itemById.get(itemId));
		if (clips.some((clip) => !clip || clip.type !== 'video')) {
			return commandFailure('invalid_target', m.demo_invalid());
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
			if (!result.ok) return commandFailure(result.code, m.demo_invalid());
			return {
				ok: true,
				changed: true,
				undoable: true,
				clips: ids.map((itemId) => ({ itemId, enabled: false, status: 'off' as const }))
			};
		}

		// Measure each distinct source stream once and reuse cached tracks across clips.
		const tracksBySource = new Map<string, CameraMotionTrack>();
		for (const clip of clips) {
			if (!clip) continue;
			if (!clip.mediaId) {
				if (clip.stabilization?.track) continue;
				return commandFailure('missing_media', m.motion_steady_unable());
			}
			const key = sourceKey(clip.mediaId, clip.videoStreamIndex);
			if (tracksBySource.has(key)) continue;
			const media = mediaPool.get(clip.mediaId);
			if (!media) {
				if (clip.stabilization?.track) {
					tracksBySource.set(key, clip.stabilization.track);
					continue;
				}
				return commandFailure('missing_media', m.motion_steady_unable());
			}
			const existing = cachedCameraMotion(media, clip.videoStreamIndex);
			if (existing) {
				tracksBySource.set(key, existing);
				continue;
			}
			motionSession.busyItemId = clip.id;
			try {
				const measured = await measureSourceCameraMotion(media, {
					videoStreamIndex: clip.videoStreamIndex
				});
				tracksBySource.set(key, measured);
			} catch (error) {
				if (isAbortError(error)) {
					return commandFailure('cancelled', m.common_cancel(), { silent: true });
				}
				return commandFailure('analysis_failed', m.demo_failed());
			} finally {
				if (motionSession.busyItemId === clip.id) motionSession.busyItemId = null;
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
					: undefined) ?? clip.stabilization?.track;
			if (!fullTrack) continue;
			const span = getItemSourceSpanSeconds(clip, timelineStore.fps);
			const sliced = span ? sliceCameraMotionTrack(fullTrack, span.start, span.end) : fullTrack;
			const plan = solveStabilizationPlan(sliced, {
				strength: args.strength,
				lock: args.lock,
				maxCrop: args.maxCrop
			});
			updates.push({
				itemId: clip.id,
				stabilization: {
					enabled: plan.status !== 'unable',
					strength: args.strength,
					lock: args.lock,
					maxCrop: args.maxCrop,
					track: sliced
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
		if (!applied.ok) return commandFailure(applied.code, m.demo_invalid());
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
	description:
		'Follow an object inside a normalized box on a video clip and write its motion as position keyframes onto one or more targets (titles, stickers, shapes) and/or zoom keyframes on the clip. Reports any ranges where the object was lost.',
	args: z.object({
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
		if (!source || source.type !== 'video') return m.demo_invalid();
		if (!args.createZoom && !(args.targetItemIds && args.targetItemIds.length > 0)) {
			return m.motion_follow_pick_target();
		}
		return true;
	},
	run: async (_ctx, args) => {
		const source = timelineStore.itemById.get(args.sourceItemId);
		if (!source || source.type !== 'video' || !source.mediaId) {
			return commandFailure('invalid_target', m.demo_invalid());
		}
		const media = mediaPool.get(source.mediaId);
		if (!media) return commandFailure('missing_media', m.demo_failed());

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
			const tracked = await trackObjectsInSource(media, {
				videoStreamIndex: source.videoStreamIndex,
				startSeconds,
				endSeconds,
				targets: [{ id: 'follow', box: args.box, anchorTime }]
			});
			const result = tracked.results.follow;
			if (!result || result.samples.length === 0) {
				return commandFailure('tracking_failed', m.demo_failed());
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
			if (!applied.ok) return commandFailure(applied.code, m.demo_invalid());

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
				return commandFailure('cancelled', m.common_cancel(), { silent: true });
			}
			return commandFailure('tracking_failed', m.demo_failed());
		} finally {
			if (motionSession.busyItemId === source.id) motionSession.busyItemId = null;
		}
	}
});

const hideAreaInputSchema = z.object({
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
	label: m.motion_hide_area,
	scope: 'timeline',
	exclusive: true,
	description:
		'Add, update, or remove one or many hidden areas (blur, pixelate, or solid cover) on a video clip over a time range, still or following a moving subject. When tracking loses the subject, the last box is held and widened so no frame is ever left unhidden.',
	args: z.object({
		itemId: id,
		areas: z.array(hideAreaInputSchema).optional(),
		removeIds: z.array(id).optional(),
		clear: z.boolean().default(false)
	}),
	enabled: (_ctx, args) => {
		const item = timelineStore.itemById.get(args.itemId);
		return (
			(Boolean(item) &&
				item!.type === 'video' &&
				!isTrackEffectivelyLocked(item!.trackId, timelineStore.tracks)) ||
			m.demo_invalid()
		);
	},
	run: async (_ctx, args) => {
		const item = timelineStore.itemById.get(args.itemId);
		if (!item || item.type !== 'video') {
			return commandFailure('invalid_target', m.demo_invalid());
		}
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) {
			return commandFailure('locked', m.demo_invalid());
		}

		const span = getItemSourceSpanSeconds(item, timelineStore.fps) ?? {
			start: 0,
			end: item.durationInFrames / timelineStore.fps
		};

		const requestedAreas = args.areas ?? [];
		const prepared: HideArea[] = requestedAreas.map((entry) => {
			const start = Math.max(span.start, Math.min(span.end, entry.start ?? span.start));
			const end = Math.max(start, Math.min(span.end, entry.end ?? span.end));
			const existing = entry.id ? item.hideAreas?.find((a) => a.id === entry.id) : undefined;
			return {
				id: entry.id ?? crypto.randomUUID(),
				label: entry.label ?? existing?.label,
				mode: entry.mode,
				shape: entry.shape,
				strength: entry.strength,
				color: entry.color,
				box: entry.box,
				start,
				end,
				follow: entry.follow,
				anchorTime: Math.max(start, Math.min(end, entry.anchorTime ?? start)),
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
			if (!media) return commandFailure('missing_media', m.demo_failed());
			const trackStart = Math.min(...toTrack.map((a) => a.start));
			const trackEnd = Math.max(...toTrack.map((a) => a.end));
			motionSession.busyItemId = item.id;
			try {
				const tracked = await trackObjectsInSource(media, {
					videoStreamIndex: item.videoStreamIndex,
					startSeconds: trackStart,
					endSeconds: trackEnd,
					targets: toTrack.map((area) => ({
						id: area.id,
						box: area.box,
						anchorTime: area.anchorTime ?? area.start
					}))
				});
				for (const area of toTrack) {
					const raw = tracked.results[area.id];
					if (!raw) continue;
					const inRange = raw.samples.filter(
						(sample) => sample.time >= area.start - 0.05 && sample.time <= area.end + 0.05
					);
					const safe = buildSafeHidePath(inRange.length ? inRange : raw.samples, area.box);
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
					return commandFailure('cancelled', m.common_cancel(), { silent: true });
				}
				return commandFailure('tracking_failed', m.demo_failed());
			} finally {
				if (motionSession.busyItemId === item.id) motionSession.busyItemId = null;
			}
		}

		const applied = applyClipHideAreas(item.id, {
			upserts: prepared,
			removeIds: args.removeIds,
			clear: args.clear
		});
		if (!applied.ok) return commandFailure(applied.code, m.demo_invalid());
		return {
			ok: true,
			changed: true,
			undoable: true,
			itemId: item.id,
			hideIds: applied.hideIds,
			lostRanges: allLostRanges,
			warnings
		};
	}
});

export const motionCommands = [stabilizeClipCommand, followObjectCommand, hideClipAreasCommand];
