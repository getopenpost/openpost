import type { AudioSilenceDetectionOptions, AudioSilenceRange } from './audio-silence';

/** Loudness of a whole recording, for finding pauses and quiet spots exactly. */
export interface AudioLevels {
	/** Seconds each level covers. */
	step: number;
	/** RMS of the loudest channel, from 0 to 1. */
	levels: Float32Array<ArrayBuffer>;
}

export interface AudioAnalysisOptions extends AudioSilenceDetectionOptions {
	mode: 'signal' | 'speech';
	audioTrackIndices?: number[];
	signal?: AbortSignal;
	onProgress?: (progress: number) => void;
}
export type AudioAnalysisRequest = {
	blob: Blob;
	options: Omit<AudioAnalysisOptions, 'signal' | 'onProgress'> | { mode: 'levels' };
};
export type AudioAnalysisResponse =
	| { type: 'progress'; progress: number }
	| { type: 'result'; ranges: AudioSilenceRange[] }
	| ({ type: 'levels' } & AudioLevels)
	| { type: 'error'; message: string };
