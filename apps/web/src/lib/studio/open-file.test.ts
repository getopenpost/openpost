import { expect, it } from 'vitest';
import { studioFileKind } from './open-file';

it('offers a tool only when one tool can open everything that was dropped', () => {
	const png = { type: 'image/png' };
	const mp4 = { type: 'video/mp4' };
	expect(studioFileKind([png])).toBe('image');
	expect(studioFileKind([mp4])).toBe('video');
	expect(studioFileKind([mp4, { type: 'audio/mpeg' }])).toBe('video');
	expect(studioFileKind([png, png])).toBeNull();
	expect(studioFileKind([png, mp4])).toBeNull();
	expect(studioFileKind([{ type: 'application/pdf' }])).toBeNull();
	expect(studioFileKind([])).toBeNull();
});

it('recognizes picker-supported movie files when the browser omits the media type', () => {
	const mkv = { type: '', name: 'Release rehearsal.MKV' };
	const mov = { type: '', name: 'Camera 2.mov' };
	expect(studioFileKind([mkv, mov])).toBe('video');
	expect(studioFileKind([{ ...mov, type: 'application/pdf' }])).toBeNull();
});
