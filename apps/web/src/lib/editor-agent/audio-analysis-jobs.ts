/** What `audio_analyze` answers to the connected agent. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { SourceAudioAnalysis } from '#lib/video-editor/audio/source-analysis/source-audio.ts';
import { analyzeSourceAudio } from '#lib/video-editor/audio/source-analysis/source-audio-client.ts';
import {
	MAX_RANGES,
	analysisJobKey,
	createAnalysisTool,
	loadPersistedAnalysis,
	rangePairs,
	round
} from './analysis-jobs';

const MAX_BEEPS = 300;

function audioAnalysisRecord(analysis: SourceAudioAnalysis) {
	const { tempo, range, levels, beeps, silences, sounds, events } = analysis;
	return {
		range_seconds: [round(range.start, 1), round(range.end, 1)],
		bpm: tempo?.bpm ?? null,
		...(tempo && {
			bpm_confidence: tempo.confidence,
			...(tempo.alternatives.length > 0 && { bpm_alternatives: tempo.alternatives }),
			first_downbeat_seconds: round(tempo.firstDownbeatSeconds, 3),
			bpm_window_seconds: [round(tempo.window.start, 1), round(tempo.window.end, 1)]
		}),
		loudness: {
			integrated_lufs: analysis.integratedLufs === null ? null : round(analysis.integratedLufs, 1),
			window_seconds: round(levels.windowSeconds, 1),
			levels_lufs: levels.lufs.map((level) => Math.max(-90, Math.round(level)))
		},
		beeps: beeps.slice(0, MAX_BEEPS).map((beep) => ({
			time_seconds: round(beep.timeSeconds, 2),
			frequency_hz: Math.round(beep.frequencyHz)
		})),
		...(beeps.length > MAX_BEEPS && { beeps_total: beeps.length }),
		intervals: analysis.intervals.map((run) => ({
			period_seconds: round(run.periodSeconds, 2),
			start_seconds: round(run.startSeconds, 2),
			end_seconds: round(run.endSeconds, 2),
			count: run.count,
			missing: run.missing.map((time) => round(time, 2))
		})),
		quiet_below_lufs: round(analysis.quietBelowLufs, 1),
		silences: rangePairs(silences),
		...(silences.length > MAX_RANGES && { silences_total: silences.length }),
		sounds: rangePairs(sounds),
		...(sounds.length > MAX_RANGES && { sounds_total: sounds.length }),
		...(events && {
			possible_music: rangePairs(events.possibleMusic),
			possible_applause: rangePairs(events.possibleApplause)
		}),
		...(analysis.speechLikely !== undefined &&
			analysis.speechLikely !== null && {
				speech_likely: analysis.speechLikely
			}),
		measured: [
			'loudness_lufs',
			'silences',
			'sounds',
			'tempo',
			'beeps',
			...(analysis.speechLikely !== undefined && analysis.speechLikely !== null
				? ['voiced_speech']
				: []),
			...(events ? ['possible_music', 'possible_applause'] : [])
		],
		unmeasured: [
			'true_peak_dbtp',
			'transcript',
			...(analysis.speechLikely !== undefined && analysis.speechLikely !== null
				? []
				: ['voiced_speech']),
			...(events ? [] : ['possible_music', 'possible_applause'])
		]
	};
}

export const analyzeAudioForAgent = createAnalysisTool({
	name: 'audio_analyze',
	label: 'Audio analysis',
	run: analyzeSourceAudio,
	record: audioAnalysisRecord
});

/** Read a previously persisted full-file `audio_analyze` result without decoding again. */
export function readCachedAudioAnalysis(
	media: MediaMetadata,
	range: { start?: number; end?: number } = {}
): Promise<SourceAudioAnalysis | null> {
	return loadPersistedAnalysis<SourceAudioAnalysis>(
		'audio_analyze',
		media.id,
		analysisJobKey(media, range)
	);
}
