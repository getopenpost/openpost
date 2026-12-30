/**
 * Explains why all or part of a rendered video export cannot keep the source's coded pictures,
 * and suggests a one-click fix whenever one exists. Shared by the export dialog and agents.
 */

import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { VideoCodec } from 'mediabunny';
import type { Project, TimelineItem } from '../project/types';
import { isPlainItem, isSmallCover } from '../media/picture-layers';
import { isHdrColorKey } from '../media/hdr-color-info';
import {
	isVisibleAtFrame,
	paintOrder,
	prepareTransitionBlends,
	transitionBlendsAtFrame
} from '../media/render-plan';
import {
	isEditable,
	isSmartHeadSupported,
	maxSpliceBitrate,
	MIN_UNTAGGED_HEIGHT,
	WEBCODECS_SMART_HEAD_DISTANCE
} from '../media/splice-job';
import { parseAvcC, UNSPECIFIED_COLOUR, unsupportedEdit } from './avc/parameter-sets';
import { StreamJoiner, StreamJoinError } from './avc/stream-joiner';
import { unmodifiedVideo } from './instant-plan';
import type { ProbedSourceInfo } from './instant-sources';
import { hasUnknownItemFields, isSdrBt709Limited } from './item-safety';
import { renderVideoBitrate, type RenderQuality } from './render-bitrate';
import { isFullFrameClip, planSplices, type SpliceSource } from './splice-plan';

export type SpliceRefusalCode =
	| 'draft-quality'
	| 'output-codec'
	| 'output-container'
	| 'output-size'
	| 'odd-dimensions'
	| 'source-codec'
	| 'source-bitrate'
	| 'source-hdr'
	| 'source-untagged-sd'
	| 'source-rotated'
	| 'source-cavlc'
	| 'source-h264-profile'
	| 'source-stream-join'
	| 'clip-unknown-field'
	| 'clip-edited'
	| 'large-cover'
	| 'transition'
	| 'frame-rate'
	| 'short-stretch';

export type SpliceFix =
	| { kind: 'use-standard-quality' }
	| { kind: 'use-high-quality' }
	| { kind: 'use-source-codec'; codec: 'avc' }
	| { kind: 'use-container'; format: 'mp4' }
	| { kind: 'use-source-size'; width: number; height: number }
	| { kind: 'show-on-timeline'; itemIds: string[] };

export interface SpliceRefusal {
	code: SpliceRefusalCode;
	itemIds: string[];
	frame?: number;
	detail?: string;
	fix?: SpliceFix;
}

export interface SpliceDiagnosis {
	totalFrames: number;
	keptFrames: number;
	keptShare: number;
	refusals: SpliceRefusal[];
}

export interface SpliceDiagnosisInput {
	project: Project;
	media: readonly MediaMetadata[];
	sources: ReadonlyMap<string, ProbedSourceInfo>;
	settings: {
		format: string;
		codec?: VideoCodec;
		quality: RenderQuality;
		width: number;
		height: number;
		burnSubtitles: boolean;
		startFrame: number;
		totalFrames: number;
	};
}

const PRIORITY = new Map<SpliceRefusalCode, number>([
	['draft-quality', 1],
	['output-codec', 1],
	['output-container', 1],
	['output-size', 1],
	['source-bitrate', 2],
	['odd-dimensions', 3],
	['source-codec', 4],
	['source-hdr', 4],
	['source-rotated', 4],
	['source-cavlc', 4],
	['source-h264-profile', 4],
	['source-untagged-sd', 4],
	['source-stream-join', 4],
	['clip-unknown-field', 5],
	['large-cover', 5],
	['clip-edited', 5],
	['transition', 5],
	['frame-rate', 6],
	['short-stretch', 7]
]);

function canJoinDescription(description: Uint8Array): boolean {
	try {
		return new StreamJoiner([description]).inputs.length > 0;
	} catch (error) {
		if (error instanceof StreamJoinError) return false;
		throw error;
	}
}

function hdrDetail(colour: ReturnType<typeof parseAvcC>['sps'][number]['colour']): string {
	if (!colour) return 'colour';
	if (colour.transfer === 16) return 'pq';
	if (colour.transfer === 18) return 'hlg';
	if (colour.primaries === 9 || colour.matrix === 9) return 'bt2020';
	if (colour.fullRange) return 'full-range';
	return 'non-bt709';
}

function pushUnique(list: SpliceRefusal[], refusal: SpliceRefusal): void {
	const existing = list.find(
		(entry) =>
			entry.code === refusal.code &&
			(entry.detail ?? '') === (refusal.detail ?? '') &&
			(entry.fix?.kind ?? '') === (refusal.fix?.kind ?? '')
	);
	if (existing) {
		for (const id of refusal.itemIds) {
			if (!existing.itemIds.includes(id)) existing.itemIds.push(id);
		}
		if (existing.fix?.kind === 'show-on-timeline' && refusal.fix?.kind === 'show-on-timeline') {
			for (const id of refusal.fix.itemIds) {
				if (!existing.fix.itemIds.includes(id)) existing.fix.itemIds.push(id);
			}
		}
		return;
	}
	list.push(refusal);
}

/**
 * Diagnose what fraction of an exported video keeps its source coded pictures and name every
 * refusal reason with its one-click fix when one exists.
 */
export function diagnoseSplices(input: SpliceDiagnosisInput): SpliceDiagnosis {
	const { project, settings, sources } = input;
	const { width, height, startFrame, totalFrames, quality, format, burnSubtitles } = settings;
	const codec = settings.codec ?? (format === 'webm' ? 'vp9' : 'avc');
	const endFrame = startFrame + totalFrames;
	if (totalFrames <= 0) {
		return { totalFrames: 0, keptFrames: 0, keptShare: 0, refusals: [] };
	}

	const refusals: SpliceRefusal[] = [];
	const items = project.timeline?.items ?? [];
	const videoClips = items.filter(
		(item) =>
			item.type === 'video' &&
			!item.disabled &&
			item.from < endFrame &&
			item.from + item.durationInFrames > startFrame
	);
	if (videoClips.length === 0) {
		return { totalFrames, keptFrames: 0, keptShare: 0, refusals: [] };
	}

	const hasAvcSource = videoClips.some(
		(clip) => clip.mediaId && sources.get(clip.mediaId)?.video?.codec === 'avc'
	);

	if (quality === 'draft') {
		pushUnique(refusals, {
			code: 'draft-quality',
			itemIds: [],
			fix: { kind: 'use-standard-quality' }
		});
	}
	if (format === 'webm') {
		pushUnique(refusals, {
			code: 'output-container',
			itemIds: [],
			detail: format,
			fix: hasAvcSource ? { kind: 'use-container', format: 'mp4' } : undefined
		});
	}
	if (codec !== 'avc') {
		pushUnique(refusals, {
			code: 'output-codec',
			itemIds: [],
			detail: codec,
			fix: hasAvcSource ? { kind: 'use-source-codec', codec: 'avc' } : undefined
		});
	}
	if (width !== project.metadata.width || height !== project.metadata.height) {
		pushUnique(refusals, {
			code: 'output-size',
			itemIds: [],
			detail: `${width}x${height}`,
			fix: {
				kind: 'use-source-size',
				width: project.metadata.width,
				height: project.metadata.height
			}
		});
	} else if (width % 2 !== 0 || height % 2 !== 0) {
		pushUnique(refusals, { code: 'odd-dimensions', itemIds: [] });
	}

	const mediaById = new Map(input.media.map((entry) => [entry.id, entry]));
	const fps = project.metadata.fps;
	const bitrate = renderVideoBitrate({
		quality,
		width,
		height,
		startFrame,
		endFrame,
		items,
		media: input.media
	});
	const highBitrate = renderVideoBitrate({
		quality: 'high',
		width,
		height,
		startFrame,
		endFrame,
		items,
		media: input.media
	});
	const ceiling = maxSpliceBitrate({ width, height, fps, bitrate }, quality);
	const highCeiling = maxSpliceBitrate({ width, height, fps, bitrate: highBitrate }, 'high');

	const spliceSources = new Map<string, SpliceSource>();
	const clipsByMedia = new Map<string, TimelineItem[]>();
	for (const clip of videoClips) {
		if (!clip.mediaId) continue;
		const list = clipsByMedia.get(clip.mediaId) ?? [];
		list.push(clip);
		clipsByMedia.set(clip.mediaId, list);
	}

	let nextInput = 1;
	const sourceEditReason = new Map<string, { code: SpliceRefusalCode; detail?: string }>();
	for (const [mediaId, clips] of clipsByMedia) {
		const itemIds = clips.map((clip) => clip.id);
		const probed = sources.get(mediaId)?.video ?? null;
		if (!probed) continue;
		if (probed.codec !== 'avc') {
			pushUnique(refusals, {
				code: 'source-codec',
				itemIds,
				detail: probed.codec
			});
			continue;
		}
		if (probed.rotation !== 0) {
			pushUnique(refusals, {
				code: 'source-rotated',
				itemIds,
				detail: `${probed.rotation}deg`
			});
			continue;
		}
		if (!probed.description || probed.duration <= 0) {
			pushUnique(refusals, { code: 'source-stream-join', itemIds });
			continue;
		}
		if (isHdrColorKey(probed.colorKey, probed.codec)) {
			pushUnique(refusals, {
				code: 'source-hdr',
				itemIds,
				detail: 'hdr'
			});
			continue;
		}
		const sourceBitrate = (probed.byteLength * 8) / probed.duration;
		if (quality !== 'draft' && ceiling > 0 && sourceBitrate > ceiling) {
			pushUnique(refusals, {
				code: 'source-bitrate',
				itemIds,
				detail: `${Math.round(sourceBitrate / 1_000_000)} Mbps`,
				fix:
					quality === 'standard' && sourceBitrate <= highCeiling
						? { kind: 'use-high-quality' }
						: undefined
			});
			continue;
		}
		if (!canJoinDescription(probed.description)) {
			pushUnique(refusals, { code: 'source-stream-join', itemIds });
			continue;
		}
		const parsed = parseAvcC(probed.description);
		const badColour = parsed.sps.find(({ colour }) => !isSdrBt709Limited(colour));
		if (badColour) {
			pushUnique(refusals, {
				code: 'source-hdr',
				itemIds,
				detail: hdrDetail(badColour.colour)
			});
			continue;
		}
		const untagged = parsed.sps.some(
			({ colour }) => (colour?.matrix ?? UNSPECIFIED_COLOUR) === UNSPECIFIED_COLOUR
		);
		if (untagged && height < MIN_UNTAGGED_HEIGHT) {
			pushUnique(refusals, { code: 'source-untagged-sd', itemIds });
			continue;
		}
		const editable = isEditable(probed, probed.description);
		if (!editable) {
			const cavlc = parsed.pps.some((set) => !set.cabac);
			if (cavlc) {
				sourceEditReason.set(mediaId, { code: 'source-cavlc' });
			} else {
				const reason = parsed.pps
					.map((set) => {
						const parent = parsed.sps.find(({ id }) => id === set.spsId);
						return parent ? unsupportedEdit(parent, set) : 'missing SPS';
					})
					.find((value) => value !== null);
				sourceEditReason.set(mediaId, {
					code: 'source-h264-profile',
					detail: reason ?? (probed.closedCuts !== null ? 'B-frames' : undefined)
				});
			}
		}
		const canSmartHead = isSmartHeadSupported(probed.description);
		const hasVideoDecoder = typeof VideoDecoder !== 'undefined';
		spliceSources.set(mediaId, {
			input: nextInput++,
			editable,
			canSmartHead,
			maxSmartHeadDistance:
				canSmartHead && hasVideoDecoder ? WEBCODECS_SMART_HEAD_DISTANCE : undefined,
			smartHeadAnyFrame: canSmartHead && hasVideoDecoder,
			times: probed.packetTimes,
			keyframes: probed.keyframes,
			closedCuts: probed.closedCuts
		});
	}

	const globalBlocked = refusals.some(
		(r) =>
			r.code === 'draft-quality' ||
			r.code === 'output-container' ||
			r.code === 'output-codec' ||
			r.code === 'output-size' ||
			r.code === 'odd-dimensions'
	);
	if (globalBlocked || spliceSources.size === 0) {
		return {
			totalFrames,
			keptFrames: 0,
			keptShare: 0,
			refusals: sortRefusals(refusals)
		};
	}

	const pieces = planSplices({
		project,
		media: mediaById,
		sources: spliceSources,
		startFrame,
		totalFrames,
		burnSubtitles
	});
	let keptFrames = 0;
	for (const piece of pieces) {
		if (piece.splice) keptFrames += piece.frameCount;
	}

	// Inspect rendered stretches so every refusal gets a concrete reason.
	if (keptFrames < totalFrames) {
		const tracks = project.timeline?.tracks ?? [];
		const ordered = paintOrder(items, tracks).filter(
			(item) => item.type !== 'audio' && (burnSubtitles || item.type !== 'subtitle')
		);
		const topFirst = [...ordered].reverse();
		const itemsById = new Map(ordered.map((item) => [item.id, item]));
		const transitions = prepareTransitionBlends(project.timeline?.transitions ?? [], itemsById);
		for (const piece of pieces) {
			if (piece.splice) continue;
			// Sample representative frames inside the rendered stretch (start, middle, end).
			const sampleOffsets = [
				0,
				Math.floor(piece.frameCount / 2),
				Math.max(0, piece.frameCount - 1)
			];
			const checkedFrames = new Set<number>();
			let explained = false;
			for (const offset of sampleOffsets) {
				const frame = startFrame + piece.firstFrame + offset;
				if (checkedFrames.has(frame)) continue;
				checkedFrames.add(frame);
				const blends = transitionBlendsAtFrame(transitions, frame);
				if (blends.size > 0) {
					const ids = [...blends.keys()];
					pushUnique(refusals, {
						code: 'transition',
						itemIds: ids,
						frame,
						fix: { kind: 'show-on-timeline', itemIds: ids }
					});
					explained = true;
					continue;
				}
				const visibleTop = topFirst.filter(
					(item) => item.type !== 'adjustment' && isVisibleAtFrame(item, frame)
				);
				for (const item of visibleTop) {
					if (item.isMask) {
						pushUnique(refusals, {
							code: 'clip-edited',
							itemIds: [item.id],
							frame,
							fix: { kind: 'show-on-timeline', itemIds: [item.id] }
						});
						explained = true;
						break;
					}
					if (item.type === 'video' && item.mediaId) {
						if (hasUnknownItemFields(item)) {
							pushUnique(refusals, {
								code: 'clip-unknown-field',
								itemIds: [item.id],
								frame,
								fix: { kind: 'show-on-timeline', itemIds: [item.id] }
							});
							explained = true;
							break;
						}
						const baseMedia = mediaById.get(item.mediaId);
						if (
							!baseMedia ||
							!isFullFrameClip(item, baseMedia, width, height) ||
							!unmodifiedVideo(item, baseMedia)
						) {
							pushUnique(refusals, {
								code: 'clip-edited',
								itemIds: [item.id],
								frame,
								fix: { kind: 'show-on-timeline', itemIds: [item.id] }
							});
							explained = true;
							break;
						}
						const editReason = sourceEditReason.get(item.mediaId);
						if (editReason) {
							pushUnique(refusals, {
								code: editReason.code,
								itemIds: [item.id],
								frame,
								detail: editReason.detail
							});
							explained = true;
							break;
						}
						const probed = sources.get(item.mediaId)?.video;
						if (probed && probed.fps > fps * 1.15) {
							pushUnique(refusals, {
								code: 'frame-rate',
								itemIds: [item.id],
								frame
							});
							explained = true;
						}
						break;
					}
					if (hasUnknownItemFields(item)) {
						pushUnique(refusals, {
							code: 'clip-unknown-field',
							itemIds: [item.id],
							frame,
							fix: { kind: 'show-on-timeline', itemIds: [item.id] }
						});
						explained = true;
						break;
					}
					if (!isPlainItem(item)) {
						pushUnique(refusals, {
							code: 'clip-edited',
							itemIds: [item.id],
							frame,
							fix: { kind: 'show-on-timeline', itemIds: [item.id] }
						});
						explained = true;
						break;
					}
					if (!isSmallCover(item)) {
						pushUnique(refusals, {
							code: 'large-cover',
							itemIds: [item.id],
							frame,
							fix: { kind: 'show-on-timeline', itemIds: [item.id] }
						});
						explained = true;
						break;
					}
				}
			}
			if (!explained && piece.frameCount < 15) {
				pushUnique(refusals, {
					code: 'short-stretch',
					itemIds: [],
					frame: startFrame + piece.firstFrame
				});
			}
		}
	}

	return {
		totalFrames,
		keptFrames,
		keptShare: keptFrames / totalFrames,
		refusals: sortRefusals(refusals)
	};
}

function sortRefusals(refusals: readonly SpliceRefusal[]): SpliceRefusal[] {
	return [...refusals].sort(
		(left, right) => (PRIORITY.get(left.code) ?? 5) - (PRIORITY.get(right.code) ?? 5)
	);
}
