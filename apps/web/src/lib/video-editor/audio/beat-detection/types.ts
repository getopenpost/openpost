export interface Beat {
	readonly time: number;
	readonly strength: number;
	readonly index: number;
}

export interface TempoSegment {
	readonly startSeconds: number;
	readonly endSeconds: number;
	readonly bpm: number;
	readonly confidence: number;
}

export type MusicSectionKind = 'quiet' | 'build' | 'loud';

export interface MusicSection {
	readonly kind: MusicSectionKind;
	readonly startSeconds: number;
	readonly endSeconds: number;
	readonly loudnessLufs: number;
}

export interface BeatAnalysisResult {
	readonly bpm: number;
	readonly confidence: number;
	/** Other tempos, such as half or double, that fit almost as well. */
	readonly alternatives: number[];
	readonly beats: Beat[];
	readonly duration: number;
	readonly downbeats: number[];
	readonly tempoSegments?: TempoSegment[];
	readonly sections?: MusicSection[];
}

export interface BeatDetectionConfig {
	readonly minBpm: number;
	readonly maxBpm: number;
	readonly sensitivity: number;
	readonly windowSize: number;
	readonly hopSize: number;
}

export const DEFAULT_BEAT_CONFIG: BeatDetectionConfig = {
	minBpm: 60,
	maxBpm: 200,
	sensitivity: 0.5,
	windowSize: 2048,
	hopSize: 512
} as const;

export const BEAT_MARKER_COLOR = '#38bdf8';
export const DOWNBEAT_MARKER_COLOR = '#f59e0b';
