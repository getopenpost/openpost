/**
 * Plans damage-tracked pieces (static-hold skipping, partial-frame CABAC encoding, runtime probe,
 * and sub-fps repeat skipping) on top of any spliced export pieces.
 *
 * On software encoders (`encodesFromMemory === true`), all four modes are available. On hardware
 * encoders, only static holds and sub-fps repeat skipping run so GPU canvas encoding is never
 * forced onto CPU readback for moving partial scenes.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { partialEncoderDescription } from '../export/avc/partial-encoder';
import { StreamJoinError, StreamJoiner } from '../export/avc/stream-joiner';
import type { RenderQuality } from '../export/render-bitrate';
import type { ExportPiece } from '../export/splice-plan';
import { analyzeTimelineStatics, planDamagePieces } from '../export/static-plan';
import type { Project } from '../project/types';
import type { VideoSegmentSettings } from './render-segments';
import type { SpliceJob } from './splice-job';
import { encodesFromMemory } from './video-picture-composer';

export interface DamageJob extends SpliceJob {
	/** Input index in `join` for `PartialAvcEncoder`, when any piece uses it. */
	partialInput?: number;
}

export interface DamageJobInput {
	project: Project;
	media: readonly MediaMetadata[];
	settings: VideoSegmentSettings;
	quality: RenderQuality;
	totalFrames: number;
	existing: SpliceJob | null;
	describeEncoder: () => Promise<Uint8Array | null>;
	/** Override memory-encode detection for tests; defaults to `encodesFromMemory(settings)`. */
	encodesFromMemory?: () => Promise<boolean>;
}

async function canRunAvcKernel(): Promise<boolean> {
	try {
		const { loadAvcKernel } = await import('../export/avc/kernel/kernel');
		await loadAvcKernel();
		return true;
	} catch {
		return false;
	}
}

function joins(descriptions: readonly Uint8Array[]): boolean {
	try {
		return new StreamJoiner(descriptions).inputs.length > 0;
	} catch (error) {
		if (error instanceof StreamJoinError) return false;
		throw error;
	}
}

/**
 * Extend `existing` splice pieces (or the full rendered range) with damage-tracking modes and
 * stream joiner inputs when beneficial. Returns `existing` unchanged when no piece qualifies.
 */
export async function prepareDamageJob(input: DamageJobInput): Promise<DamageJob | null> {
	const { project, settings, totalFrames, existing } = input;
	const { width, height, startFrame, burnSubtitles } = settings;
	if (
		settings.codec !== 'avc' ||
		settings.format === 'webm' ||
		width % 2 !== 0 ||
		height % 2 !== 0 ||
		width !== project.metadata.width ||
		height !== project.metadata.height
	) {
		return existing;
	}

	const mediaMap = new Map(input.media.map((entry) => [entry.id, entry]));
	const basePieces: readonly ExportPiece[] = existing?.pieces ?? [
		{ firstFrame: 0, frameCount: totalFrames }
	];
	const analysis = analyzeTimelineStatics({
		project,
		media: mediaMap,
		startFrame,
		totalFrames,
		width,
		height,
		burnSubtitles
	});
	let pieces = planDamagePieces(basePieces, analysis);

	const allowPartial = input.encodesFromMemory
		? await input.encodesFromMemory()
		: settings.composition !== undefined
			? settings.composition === 'memory'
			: settings.hardwareEncode !== undefined
				? !settings.hardwareEncode
				: await encodesFromMemory(settings);
	// Hardware encoders keep persistent sessions and coalescing on full-frame live video instead
	// of 2-frame CPU probing, while still supporting partial updates on memory composition and
	// static holds / sub-fps repeats on every composition path.
	const allowProbe = allowPartial && settings.hardwareEncode !== true;
	if (!allowPartial || !allowProbe) {
		pieces = pieces.map((piece) => {
			if (piece.damage === 'partial' && !allowPartial) {
				return { firstFrame: piece.firstFrame, frameCount: piece.frameCount };
			}
			if (piece.damage === 'probe' && !allowProbe) {
				return { firstFrame: piece.firstFrame, frameCount: piece.frameCount };
			}
			return piece;
		});
	}

	if (!pieces.some((piece) => piece.damage !== undefined)) {
		return existing;
	}

	const needsPartialEncoder = pieces.some(
		(piece) => piece.damage === 'static' || piece.damage === 'partial' || piece.damage === 'probe'
	);
	if (needsPartialEncoder && !(await canRunAvcKernel())) {
		pieces = pieces.map((piece) =>
			piece.damage === 'static' || piece.damage === 'partial' || piece.damage === 'probe'
				? { firstFrame: piece.firstFrame, frameCount: piece.frameCount }
				: piece
		);
		if (!pieces.some((piece) => piece.damage !== undefined)) return existing;
	}

	let join: Uint8Array[];
	if (existing) {
		join = [...existing.join];
	} else {
		const encoder = await input.describeEncoder();
		if (!encoder) return null;
		join = [encoder];
	}

	let partialInput: number | undefined;
	if (needsPartialEncoder) {
		const partialDesc = partialEncoderDescription(width, height);
		if (joins([...join, partialDesc])) {
			partialInput = join.length;
			join.push(partialDesc);
		} else {
			pieces = pieces.map((piece) =>
				piece.damage === 'static' || piece.damage === 'partial' || piece.damage === 'probe'
					? { firstFrame: piece.firstFrame, frameCount: piece.frameCount }
					: piece
			);
			if (!pieces.some((piece) => piece.damage !== undefined)) return existing;
		}
	}

	return { pieces, join, partialInput };
}
