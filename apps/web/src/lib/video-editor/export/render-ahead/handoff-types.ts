/**
 * Lightweight types and target key helper shared between `controller.svelte.ts`, `pass.ts`,
 * `cached-export.ts`, and `export-dialog.svelte`. Kept free of `mediabunny` and export compositor
 * runtime imports so the cold editor route stays light.
 */
import type { EncodedVideoSegment } from '../../media/render-segments';

export interface RenderAheadProgressSnapshot {
	targetKey: string;
	totalPieces: number;
	readyPieces: number;
	totalFrames: number;
	readyFrames: number;
	audioReady: boolean;
}

export interface ClaimedInFlightPieces {
	/** Map from piece SHA-256 hash to a promise resolving to the encoded segment (or null on failure). */
	pieces: Map<string, Promise<EncodedVideoSegment | null>>;
	/** Count of render-ahead workers currently finishing those claimed pieces. */
	drainingWorkers: number;
	/** Abort the remaining draining workers if the real export is cancelled. */
	abortDraining(): void;
}

export interface InFlightClaimRequest {
	scope: string;
	projectId: string;
	hashes: ReadonlySet<string>;
	encoderConfigKey: string | undefined;
}

export interface ActiveRenderAheadHandoff {
	scope: string;
	projectId: string;
	claimInFlight(wanted: InFlightClaimRequest): ClaimedInFlightPieces | null;
	abort(): void;
}

export interface RenderAheadTargetKeyInput {
	projectId: string;
	workspaceId?: string;
	format: string;
	codec?: string;
	quality: string;
	width: number;
	height: number;
	range: { startFrame: number; endFrame: number };
	subtitleMode: string;
}

/** O(1) identity key matching an Export dialog view to its live render-ahead progress snapshot. */
export function renderAheadTargetKey(input: RenderAheadTargetKeyInput): string {
	return [
		input.workspaceId ?? '',
		input.projectId,
		input.format,
		input.codec ?? '',
		input.quality,
		`${input.width}x${input.height}`,
		`${input.range.startFrame}-${input.range.endFrame}`,
		input.subtitleMode
	].join('|');
}
