/**
 * Outcome presets for video exports: each names what the person wants
 * (the best file, a sensible default, a small upload, a vertical post, or the
 * source itself) and sets container, codec, quality and size together.
 */

import type { VideoCodec } from 'mediabunny';
import type { VideoContainer } from './container-formats';

export type ExportOutcomeId = 'source' | 'best' | 'recommended' | 'small' | 'vertical';

export interface ExportPresetSelection {
	format: VideoContainer;
	codec: VideoCodec;
	quality: 'draft' | 'standard' | 'high';
	/** `source` keeps the sequence size; otherwise `<width>x<height>`. */
	resolution: string;
}

export interface ExportOutcomeContext {
	width: number;
	height: number;
	/** Container and codec of the copied sources, when instant export applies. */
	source?: { format: VideoContainer; codec: VideoCodec };
}

/** The longest side of a "Small file" export. */
const SMALL_LONG_SIDE = 1280;

function even(value: number): number {
	return Math.max(2, Math.round(value / 2) * 2);
}

function smallResolution(width: number, height: number): string {
	const longSide = Math.max(width, height);
	if (longSide <= SMALL_LONG_SIDE) return 'source';
	const scale = SMALL_LONG_SIDE / longSide;
	return `${even(width * scale)}x${even(height * scale)}`;
}

/** The sizes to offer below the sequence's own, largest first. 4K keeps the sequence's shape. */
export function exportResolutions(width: number, height: number): string[] {
	const scale = 2160 / Math.min(width, height);
	return [
		...(scale > 1 ? [`${even(width * scale)}x${even(height * scale)}`] : []),
		...(height > width ? ['1080x1920', '720x1280'] : ['1920x1080', '1280x720', '854x480'])
	].filter((size) => size !== `${width}x${height}`);
}

/** A size as people read it, naming the one they ask for by name. */
export function resolutionLabel(size: string): string {
	const [width, height] = size.split('x').map(Number);
	const label = `${width} × ${height}`;
	return Math.min(width!, height!) === 2160 ? `4K · ${label}` : label;
}

/** The outcomes to offer: "Same as source" replaces the rest of the list only when instant applies. */
export function exportOutcomes(context: ExportOutcomeContext): ExportOutcomeId[] {
	const outcomes: ExportOutcomeId[] = context.source ? ['source'] : [];
	outcomes.push('best', 'recommended', 'small');
	if (context.height > context.width) outcomes.push('vertical');
	return outcomes;
}

export function outcomeSettings(
	id: ExportOutcomeId,
	context: ExportOutcomeContext
): ExportPresetSelection {
	switch (id) {
		case 'source':
			return {
				format: context.source?.format ?? 'mp4',
				codec: context.source?.codec ?? 'avc',
				quality: 'high',
				resolution: 'source'
			};
		case 'best':
			return {
				format: 'mp4',
				codec: 'avc',
				quality: 'high',
				resolution: 'source'
			};
		case 'recommended':
			return {
				format: 'mp4',
				codec: 'avc',
				quality: 'standard',
				resolution: 'source'
			};
		case 'small':
			return {
				format: 'mp4',
				codec: 'avc',
				quality: 'draft',
				resolution: smallResolution(context.width, context.height)
			};
		case 'vertical':
			return {
				format: 'mp4',
				codec: 'avc',
				quality: 'standard',
				resolution: context.width === 1080 && context.height === 1920 ? 'source' : '1080x1920'
			};
	}
}

function matchesSelection(
	preset: ExportPresetSelection,
	selection: ExportPresetSelection
): boolean {
	return (
		preset.format === selection.format &&
		preset.codec === selection.codec &&
		preset.quality === selection.quality &&
		preset.resolution === selection.resolution
	);
}

/** The outcome whose settings equal `selection`, keeping `preferred` while its settings still match. */
export function matchOutcome(
	selection: ExportPresetSelection,
	context: ExportOutcomeContext,
	preferred?: ExportOutcomeId | null
): ExportOutcomeId | null {
	const available = exportOutcomes(context);
	if (preferred && available.includes(preferred)) {
		if (matchesSelection(outcomeSettings(preferred, context), selection)) return preferred;
	}
	return available.find((id) => matchesSelection(outcomeSettings(id, context), selection)) ?? null;
}
