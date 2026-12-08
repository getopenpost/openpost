import { describe, expect, it } from 'vitest';
import { canTranscribeMedia, sourceTranscriptionBlocker } from './transcription-service.svelte';

describe('source transcription eligibility', () => {
	it('accepts audio and video whose audio facts are unknown or supported', () => {
		expect(canTranscribeMedia({ mimeType: 'audio/mpeg' })).toBe(true);
		expect(
			canTranscribeMedia({ mimeType: 'video/mp4', hasAudio: true, audioCodecSupported: true })
		).toBe(true);
	});

	it('rejects files that are neither audio nor video', () => {
		expect(sourceTranscriptionBlocker({ mimeType: 'image/png', hasAudio: true })).toBe(
			'not_audio_or_video'
		);
	});

	it('rejects video known to have no audio, even with a supported codec', () => {
		expect(
			sourceTranscriptionBlocker({
				mimeType: 'video/mp4',
				hasAudio: false,
				audioCodecSupported: true
			})
		).toBe('no_audio');
	});

	it('rejects audio the browser cannot decode', () => {
		expect(sourceTranscriptionBlocker({ mimeType: 'video/webm', audioCodecSupported: false })).toBe(
			'unsupported_audio'
		);
	});
});
