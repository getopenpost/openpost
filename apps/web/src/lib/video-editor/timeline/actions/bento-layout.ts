import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../../project/types';
import { mediaPool } from '../../media/pool.svelte';
import { mediaDurationInFrames } from '../../media/media-drop-placement';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { effectiveMediaTracks } from '../utils/track-groups';
import {
	bentoSourceSize,
	buildBentoTransitionChains,
	computeCoverCrop,
	computeLayoutCells,
	isPipPreset,
	type BentoLayoutConfig,
	type BentoLayoutPreset
} from '../bento-layout';
import { mediaClipItem } from './insert-media';
import { ensureOpenTrackForRange } from './track-placement';
import { transitionsStore } from './transitions-store.svelte';

const CONTROLLED_SCALARS = [
	'x',
	'y',
	'width',
	'height',
	'anchorX',
	'anchorY',
	'rotation',
	'cropLeft',
	'cropRight',
	'cropTop',
	'cropBottom'
] as const;
const CONTROLLED_VECTORS = ['position', 'scale', 'anchor'] as const;

const BLUR_EFFECT_ID = 'gpu-gaussian-blur';
const BLUR_BACKDROP_RADIUS = 28;
const BLUR_BACKDROP_SAMPLES = 16;
const DEFAULT_IMAGE_SPLIT_SECONDS = 5;

function isBentoVisual(item: TimelineItem): boolean {
	return item.type !== 'audio' && item.type !== 'adjustment';
}

export function isVisualMedia(media: MediaMetadata): boolean {
	return !media.tags.includes('audio') && !media.tags.includes('font');
}

export function eligibleBentoItemIds(itemIds: readonly string[]): string[] {
	const unlockedTrackIds = new Set(
		effectiveMediaTracks(timelineStore.tracks)
			.filter((track) => !track.locked)
			.map((track) => track.id)
	);
	const seen = new Set<string>();
	return itemIds.filter((id) => {
		if (seen.has(id)) return false;
		seen.add(id);
		const item = timelineStore.itemById.get(id);
		return Boolean(item && isBentoVisual(item) && unlockedTrackIds.has(item.trackId));
	});
}

function orderedBentoChains(
	itemIds: readonly string[],
	orderedChains: readonly (readonly string[])[] | undefined
): string[][] {
	const eligible = new Set(itemIds);
	const seen = new Set<string>();
	const ordered: string[][] = [];
	for (const chain of orderedChains ?? []) {
		const next: string[] = [];
		for (const id of chain) {
			if (!eligible.has(id) || seen.has(id)) continue;
			seen.add(id);
			next.push(id);
		}
		if (next.length > 0) ordered.push(next);
	}
	const missing = itemIds.filter((id) => !seen.has(id));
	return [...ordered, ...buildBentoTransitionChains(missing, transitionsStore.list)];
}

export function clearControlledTransformDrivers(item: TimelineItem): Partial<TimelineItem> {
	const keyframes = { ...(item.keyframes ?? {}) };
	for (const property of CONTROLLED_SCALARS) delete keyframes[property];
	const vectorKeyframes: NonNullable<TimelineItem['vectorKeyframes']> = {
		...(item.vectorKeyframes ?? {})
	};
	for (const property of CONTROLLED_VECTORS) delete vectorKeyframes[property];
	const separatedVectorProperties = item.separatedVectorProperties?.filter(
		(property) => !CONTROLLED_VECTORS.includes(property)
	);
	return {
		keyframes: Object.keys(keyframes).length > 0 ? keyframes : undefined,
		vectorKeyframes: Object.keys(vectorKeyframes).length > 0 ? vectorKeyframes : undefined,
		separatedVectorProperties:
			separatedVectorProperties && separatedVectorProperties.length > 0
				? separatedVectorProperties
				: undefined
	};
}

export interface LayoutReceiptItem {
	id: string;
	mediaId?: string;
	start: number;
	duration: number;
	from: number;
	durationInFrames: number;
	role: 'cell' | 'backdrop';
}

export interface LayoutActionResult {
	layout: BentoLayoutPreset;
	items: LayoutReceiptItem[];
}

export interface ApplyBentoLayoutOptions {
	itemIds?: readonly string[];
	media?: readonly MediaMetadata[];
	canvasWidth?: number;
	canvasHeight?: number;
	config: BentoLayoutConfig;
	orderedChains?: readonly (readonly string[])[];
	/** Clip length in seconds when placing from media; omit for shortest video clip. */
	seconds?: number;
	/** Start frame when placing from media; omit for current playhead frame. */
	startFrame?: number;
	/**
	 * Which clip keeps sound: 0-based index, item/media id, 'none' (mute all), or
	 * 'keep' (preserve existing volumes on existing timeline items).
	 */
	soundFrom?: number | string | 'none' | 'keep';
	/** Hex colour used by `side-fill-color`. */
	backgroundColor?: string;
	/** Optional second clip for `side-fill-clip` when laying out a single clip. */
	sideMedia?: MediaMetadata;
}

/** Compute the shortest shared duration in frames for a set of media files. */
export function splitScreenDurationFrames(
	media: readonly MediaMetadata[],
	fps: number,
	seconds?: number
): number {
	if (seconds !== undefined && Number.isFinite(seconds) && seconds > 0) {
		return Math.max(1, Math.round(seconds * fps));
	}
	const timedDurations = media
		.filter((entry) => !entry.tags.includes('image') && entry.duration > 0)
		.map((entry) => mediaDurationInFrames(entry, fps));
	if (timedDurations.length > 0) return Math.max(1, Math.min(...timedDurations));
	return Math.max(1, Math.round(DEFAULT_IMAGE_SPLIT_SECONDS * fps));
}

function mediaHasAudio(media: MediaMetadata): boolean {
	return Boolean(media.hasAudio || media.audioCodec || media.tags.includes('audio'));
}

function resolveSoundWinnerIndex(
	entries: readonly { id: string; mediaId?: string; hasAudio: boolean }[],
	soundFrom: ApplyBentoLayoutOptions['soundFrom'],
	defaultKeep: boolean
): number | 'none' | 'keep' {
	if (soundFrom === 'none') return 'none';
	if (soundFrom === 'keep') return 'keep';
	if (typeof soundFrom === 'number') {
		return soundFrom >= 0 && soundFrom < entries.length ? soundFrom : 'none';
	}
	if (typeof soundFrom === 'string') {
		const index = entries.findIndex(
			(entry) => entry.id === soundFrom || entry.mediaId === soundFrom
		);
		return index >= 0 ? index : 'none';
	}
	if (defaultKeep) return 'keep';
	const firstAudio = entries.findIndex((entry) => entry.hasAudio);
	return firstAudio >= 0 ? firstAudio : 0;
}

function roundSeconds(frames: number, fps: number): number {
	return Math.round((frames / fps) * 1000) / 1000;
}

function receiptEntry(
	item: TimelineItem,
	fps: number,
	role: 'cell' | 'backdrop' = 'cell'
): LayoutReceiptItem {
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

/** Find an existing side-fill backdrop (blur copy or solid rectangle) linked under `item`. */
function findExistingSideBackdrop(item: TimelineItem): TimelineItem | undefined {
	return timelineStore.items.find(
		(other) =>
			other.id !== item.id &&
			other.trackId !== item.trackId &&
			other.from === item.from &&
			other.durationInFrames === item.durationInFrames &&
			((other.mediaId === item.mediaId &&
				other.effects?.some((effect) => effect.effectId === BLUR_EFFECT_ID) === true) ||
				(other.type === 'shape' &&
					other.shapeType === 'rectangle' &&
					item.linkedGroupId !== undefined &&
					other.linkedGroupId === item.linkedGroupId))
	);
}

/** Ensure PiP overlays sit on tracks above (smaller order than) the main background clip. */
function ensurePipTrackOrder(chains: readonly (readonly string[])[]): void {
	const mainId = chains[0]?.[0];
	const main = mainId ? timelineStore.itemById.get(mainId) : undefined;
	if (!main) return;
	const orderByTrack = new Map(timelineStore.tracks.map((track) => [track.id, track.order]));
	const mainOrder = orderByTrack.get(main.trackId) ?? 0;

	for (const chain of chains.slice(1)) {
		for (const id of chain) {
			const overlay = timelineStore.itemById.get(id);
			if (!overlay) continue;
			const overlayOrder = orderByTrack.get(overlay.trackId) ?? 0;
			if (overlayOrder < mainOrder) continue;
			const topTrack = ensureOpenTrackForRange({
				kind: 'video',
				itemType: overlay.type,
				from: overlay.from,
				durationInFrames: overlay.durationInFrames,
				stacking: 'top'
			});
			timelineStore._updateItems([{ id: overlay.id, patch: { trackId: topTrack.id } }]);
			orderByTrack.set(topTrack.id, topTrack.order);
		}
	}
}

function buildBlurredBackdropItem(
	foreground: TimelineItem,
	canvasWidth: number,
	canvasHeight: number,
	linkedGroupId: string
): TimelineItem {
	const media = foreground.mediaId ? mediaPool.get(foreground.mediaId) : undefined;
	const { sourceWidth, sourceHeight } = bentoSourceSize(
		foreground,
		canvasWidth,
		canvasHeight,
		media
	);
	const backdropTrack = ensureOpenTrackForRange({
		kind: 'video',
		itemType: foreground.type,
		from: foreground.from,
		durationInFrames: foreground.durationInFrames,
		stacking: 'bottom'
	});
	return {
		...foreground,
		id: crypto.randomUUID(),
		trackId: backdropTrack.id,
		label: `${foreground.label} (blur)`,
		linkedGroupId,
		demo: undefined,
		clipShadow: undefined,
		callout: undefined,
		audioDetached: true,
		volume: 0,
		audioDucking: undefined,
		audioEffects: undefined,
		transformParent: undefined,
		cornerPin: undefined,
		originId: undefined,
		sourceWidth,
		sourceHeight,
		crop: computeCoverCrop(sourceWidth, sourceHeight, canvasWidth, canvasHeight),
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
		keyframes: undefined,
		vectorKeyframes: undefined,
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
}

function buildColorBackdropItem(
	foreground: TimelineItem,
	canvasWidth: number,
	canvasHeight: number,
	color: string,
	linkedGroupId: string
): TimelineItem {
	const backdropTrack = ensureOpenTrackForRange({
		kind: 'video',
		itemType: 'shape',
		from: foreground.from,
		durationInFrames: foreground.durationInFrames,
		stacking: 'bottom'
	});
	return {
		id: crypto.randomUUID(),
		trackId: backdropTrack.id,
		from: foreground.from,
		durationInFrames: foreground.durationInFrames,
		label: `${foreground.label} (backdrop)`,
		type: 'shape',
		shapeType: 'rectangle',
		fillType: 'solid',
		fillColor: color,
		fillEnabled: true,
		strokeEnabled: false,
		linkedGroupId,
		transform: {
			x: 0,
			y: 0,
			width: canvasWidth,
			height: canvasHeight,
			anchorX: canvasWidth / 2,
			anchorY: canvasHeight / 2,
			rotation: 0,
			opacity: 1
		}
	};
}

/**
 * Place media files and/or lay out existing visual clips in one undoable edit.
 * Returns the affected and newly created items with their timeline ranges.
 */
export function applyLayoutAction(options: ApplyBentoLayoutOptions): LayoutActionResult | null {
	const canvasWidth = options.canvasWidth ?? sequenceStore.activeWidth;
	const canvasHeight = options.canvasHeight ?? sequenceStore.activeHeight;
	const fps = timelineStore.fps;
	const preset = options.config.preset;
	const isSingleSideFill = preset === 'side-fill-blur' || preset === 'side-fill-color';

	const placingMedia = options.media !== undefined && options.media.length > 0;
	if (!placingMedia) {
		const itemIds = eligibleBentoItemIds(options.itemIds ?? []);
		const minItems = isSingleSideFill || (preset === 'side-fill-clip' && options.sideMedia) ? 1 : 2;
		if (itemIds.length < minItems) return null;
	} else {
		const validMedia = options.media!.filter(isVisualMedia);
		const minItems = isSingleSideFill || (preset === 'side-fill-clip' && options.sideMedia) ? 1 : 2;
		if (validMedia.length < minItems) return null;
	}

	return execute('APPLY_BENTO_LAYOUT', () => {
		const createdBackdrops: TimelineItem[] = [];
		let chains: string[][];
		let soundEntries: Array<{ id: string; mediaId?: string; hasAudio: boolean }>;

		if (placingMedia) {
			const visualMedia = [...options.media!.filter(isVisualMedia)];
			if (preset === 'side-fill-clip' && options.sideMedia && isVisualMedia(options.sideMedia)) {
				visualMedia.push(options.sideMedia);
			}
			const from = Math.max(0, Math.round(options.startFrame ?? timelineStore.currentFrame));
			const durationInFrames = splitScreenDurationFrames(visualMedia, fps, options.seconds);
			const placedItems: TimelineItem[] = [];
			visualMedia.forEach((media, index) => {
				const track = ensureOpenTrackForRange({
					kind: 'video',
					itemType: media.tags.includes('image') ? 'image' : 'video',
					from,
					durationInFrames,
					stacking: isPipPreset(preset) && index > 0 ? 'top' : undefined
				});
				const clip = mediaClipItem(media, {
					trackId: track.id,
					from,
					durationInFrames,
					fps,
					canvas: { width: canvasWidth, height: canvasHeight }
				});
				if (clip.sourceFps !== undefined && clip.sourceDuration !== undefined) {
					clip.sourceEnd = Math.min(
						clip.sourceDuration,
						Math.round((durationInFrames / fps) * clip.sourceFps)
					);
				}
				timelineStore._addItem(clip);
				placedItems.push(clip);
			});
			chains = placedItems.map((item) => [item.id]);
			soundEntries = placedItems.map((item, index) => ({
				id: item.id,
				mediaId: item.mediaId,
				hasAudio: mediaHasAudio(visualMedia[index]!)
			}));
		} else {
			const itemIds = eligibleBentoItemIds(options.itemIds ?? []);
			chains = orderedBentoChains(itemIds, options.orderedChains);
			if (preset === 'side-fill-clip' && options.sideMedia && isVisualMedia(options.sideMedia)) {
				const anchor = timelineStore.itemById.get(chains[0]?.[0] ?? '');
				if (anchor) {
					const sideTrack = ensureOpenTrackForRange({
						kind: 'video',
						itemType: options.sideMedia.tags.includes('image') ? 'image' : 'video',
						from: anchor.from,
						durationInFrames: anchor.durationInFrames
					});
					const sideClip = mediaClipItem(options.sideMedia, {
						trackId: sideTrack.id,
						from: anchor.from,
						durationInFrames: anchor.durationInFrames,
						fps,
						canvas: { width: canvasWidth, height: canvasHeight }
					});
					sideClip.volume = 0;
					timelineStore._addItem(sideClip);
					chains = [...chains, [sideClip.id]];
				}
			}
			soundEntries = chains.map((chain) => {
				const rep = timelineStore.itemById.get(chain[0] ?? '');
				const media = rep?.mediaId ? mediaPool.get(rep.mediaId) : undefined;
				return {
					id: rep?.id ?? '',
					mediaId: rep?.mediaId,
					hasAudio: Boolean(
						rep?.type === 'video' && !rep.audioDetached && (!media || mediaHasAudio(media))
					)
				};
			});
		}

		const layoutItems = chains.flatMap((chain) => {
			const representative = timelineStore.itemById.get(chain[0] ?? '');
			if (!representative) return [];
			const media = representative.mediaId ? mediaPool.get(representative.mediaId) : undefined;
			return [
				{
					id: representative.id,
					...bentoSourceSize(representative, canvasWidth, canvasHeight, media)
				}
			];
		});

		const cellResults = computeLayoutCells(layoutItems, canvasWidth, canvasHeight, options.config);
		const soundWinner = resolveSoundWinnerIndex(soundEntries, options.soundFrom, !placingMedia);

		const updates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
		chains.forEach((chain, chainIndex) => {
			const representativeId = chain[0] ?? '';
			const placement = cellResults.get(representativeId);
			if (!placement) return;
			const volumePatch: Partial<TimelineItem> =
				soundWinner === 'keep'
					? {}
					: soundWinner === 'none'
						? { volume: 0 }
						: { volume: chainIndex === soundWinner ? 1 : 0 };

			for (const id of chain) {
				const item = timelineStore.itemById.get(id);
				if (!item) continue;
				const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
				const { sourceWidth, sourceHeight } = bentoSourceSize(
					item,
					canvasWidth,
					canvasHeight,
					media
				);
				const patch: Partial<TimelineItem> = {
					...clearControlledTransformDrivers(item),
					sourceWidth,
					sourceHeight,
					crop: placement.crop,
					transform: {
						...item.transform,
						...placement.transform,
						...(options.config.cornerRadius === undefined &&
							item.transform?.cornerRadius !== undefined && {
								cornerRadius: item.transform.cornerRadius
							})
					}
				};
				if (item.type === 'video' && volumePatch.volume !== undefined) {
					patch.volume = volumePatch.volume;
				}
				updates.push({ id, patch });
			}
		});

		if (updates.length === 0) return null;
		timelineStore._updateItems(updates);

		if (isPipPreset(preset)) {
			ensurePipTrackOrder(chains);
		}

		if (isSingleSideFill) {
			const mainId = chains[0]?.[0];
			const mainItem = mainId ? timelineStore.itemById.get(mainId) : undefined;
			if (mainItem) {
				const existing = findExistingSideBackdrop(mainItem);
				if (existing) timelineStore._removeItems([existing.id]);
				const linkedGroupId = mainItem.linkedGroupId ?? crypto.randomUUID();
				if (mainItem.linkedGroupId !== linkedGroupId) {
					timelineStore._updateItems([{ id: mainItem.id, patch: { linkedGroupId } }]);
				}
				const backdrop =
					preset === 'side-fill-blur'
						? buildBlurredBackdropItem(mainItem, canvasWidth, canvasHeight, linkedGroupId)
						: buildColorBackdropItem(
								mainItem,
								canvasWidth,
								canvasHeight,
								options.backgroundColor ?? '#111111',
								linkedGroupId
							);
				timelineStore._addItem(backdrop);
				createdBackdrops.push(backdrop);
			}
		}

		const receiptItems: LayoutReceiptItem[] = [];
		for (const update of updates) {
			const updated = timelineStore.itemById.get(update.id);
			if (updated) receiptItems.push(receiptEntry(updated, fps, 'cell'));
		}
		for (const backdrop of createdBackdrops) {
			receiptItems.push(receiptEntry(backdrop, fps, 'backdrop'));
		}
		return { layout: preset, items: receiptItems };
	});
}

/** Apply one layout to selected visual clips as one undo entry. */
export function applyBentoLayout(options: ApplyBentoLayoutOptions): string[] {
	const result = applyLayoutAction(options);
	return result ? result.items.map((item) => item.id) : [];
}
