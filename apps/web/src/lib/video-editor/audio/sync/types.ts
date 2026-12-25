/** Finds where each file sits on one shared clock by listening to its sound. */
export { syncMediaBySound } from './sync-media';

export type SyncStatus = 'matched' | 'unsure' | 'unmatched';

export interface SyncedSource {
	mediaId: string;
	/** Shared-clock time at which this file's own time 0 falls. The reference file is 0. */
	offsetSeconds: number;
	/**
	 * How fast this file's clock runs against the shared clock, in parts per million:
	 * shared time = offsetSeconds + own time * (1 + driftPpm / 1e6).
	 */
	driftPpm: number;
	/** 0 to 1. */
	confidence: number;
	status: SyncStatus;
}

export interface SyncMediaInput {
	mediaIds: string[];
	signal?: AbortSignal;
	/** Receives 0 to 1. */
	onProgress?(value: number): void;
}

export interface SyncMediaResult {
	referenceMediaId: string;
	sources: SyncedSource[];
}
