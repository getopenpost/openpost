import { timerTiming, type TimerSettings } from './timer';
import type { MixEntry, MixTone } from '../media/mix-types';
import type { TimelineItem, TimelineTrack } from '../project/types';

/**
 * The beep of a timer style. The disc plays three equal beeps just after the digits change; the
 * other styles beep on the change and end on a higher tone while they hold the finish.
 */
function timerTone(settings: TimerSettings): MixTone & { delay: number; finish: boolean } {
	const disc = settings.style === 'disc';
	return {
		frequency: settings.toneFrequency ?? (disc ? 1335 : 880),
		seconds: settings.toneSeconds ?? (disc ? 0.24 : 0.12),
		volume: settings.toneVolume ?? (disc ? 0.22 : 0.2),
		delay: disc ? 0.12 : 0,
		finish: !disc && (settings.finishHoldSeconds ?? 0) > 0
	};
}

export function timerAudioEntries(
	item: TimelineItem,
	track: TimelineTrack,
	fps: number
): MixEntry[] {
	if (!item.timer?.warningSound) return [];
	const duration = timerTiming(item.timer, item.durationInFrames, fps).activeFrames / fps;
	const { delay, finish, ...tone } = timerTone(item.timer);
	const cues = finish ? [3, 2, 1, 0] : [3, 2, 1];
	return cues
		.filter((seconds) => seconds <= duration)
		.map((seconds) => {
			const localSeconds = duration - seconds + delay;
			const whenSeconds = item.from / fps + localSeconds;
			return {
				itemId: `${item.id}/timer-${seconds}`,
				mediaId: '',
				tone: seconds === 0 ? { ...tone, frequency: tone.frequency * 1.5 } : tone,
				trackId: item.trackId,
				whenSeconds,
				sourceOffsetSeconds: 0,
				durationSeconds: Math.min(tone.seconds, item.durationInFrames / fps - localSeconds),
				playbackRate: 1,
				pitchShiftSemitones: 0,
				reversed: false,
				audioEqStages: [],
				audioEffects: [],
				transitionGainSpans: [],
				gainPoints: [{ whenSeconds, value: track.volume ?? 1 }],
				previewGainPoints: [{ whenSeconds, value: 1 }],
				mixerTrackGain: track.volume ?? 1
			};
		});
}

export function timerToneSample(seconds: number, tone: MixTone): number {
	if (seconds < 0 || seconds >= tone.seconds) return 0;
	const envelope = Math.min(1, seconds / 0.005, (tone.seconds - seconds) / 0.025);
	return Math.sin(seconds * Math.PI * 2 * tone.frequency) * envelope * tone.volume;
}

export function timerToneBlob(tone: MixTone): Blob {
	const rate = 48000;
	const samples = Math.ceil(tone.seconds * rate);
	const data = new ArrayBuffer(44 + samples * 2);
	const view = new DataView(data);
	const write = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
	};
	write(0, 'RIFF');
	view.setUint32(4, data.byteLength - 8, true);
	write(8, 'WAVE');
	write(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	write(36, 'data');
	view.setUint32(40, samples * 2, true);
	for (let i = 0; i < samples; i++)
		view.setInt16(44 + i * 2, Math.round(timerToneSample(i / rate, tone) * 32767), true);
	return new Blob([data], { type: 'audio/wav' });
}
