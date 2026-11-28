import { describe, expect, it } from 'vitest';
import { renamedFileName } from './rename-media';

describe('renamedFileName', () => {
	it('keeps the original extension', () => {
		expect(renamedFileName('take-3.mp4', 'Intro')).toBe('Intro.mp4');
		expect(renamedFileName('take-3.mp4', 'Intro.MP4')).toBe('Intro.MP4');
		expect(renamedFileName('take-3.mp4', 'Intro.mov')).toBe('Intro.mp4');
	});

	it('ignores blank names and strips path separators', () => {
		expect(renamedFileName('voice.wav', '   ')).toBe('voice.wav');
		expect(renamedFileName('voice.wav', 'a/b')).toBe('a-b.wav');
	});
});
