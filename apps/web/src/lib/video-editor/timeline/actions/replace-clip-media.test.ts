import { expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../../project/types';
import { enhancedClipPatch } from './replace-clip-media';

const clip: TimelineItem = {
	id: 'clip',
	type: 'video',
	trackId: 'v1',
	mediaId: 'source',
	label: 'Tram',
	from: 0,
	durationInFrames: 90,
	sourceFps: 30,
	sourceStart: 45,
	sourceEnd: 135,
	sourceWidth: 1280,
	sourceHeight: 720,
	crop: { top: 10, right: 0, bottom: 20, left: 40, softness: 2 },
	keyframes: { cropLeft: { frames: [0, 30], values: [40, 80] } }
};

function rendered(patch: Partial<MediaMetadata>): MediaMetadata {
	return {
		id: 'enhanced',
		storageType: 'workspace',
		fileName: 'tram (2560x1440).mp4',
		fileSize: 1,
		mimeType: 'video/mp4',
		duration: 10,
		width: 1280,
		height: 720,
		fps: 30,
		codec: 'avc1',
		bitrate: 0,
		tags: [],
		...patch
	};
}

it('keeps the same picture on an upscaled copy by scaling crop pixels with the frame', () => {
	const patch = enhancedClipPatch(clip, rendered({ width: 2560, height: 1440 }), 30);

	expect(patch).toMatchObject({
		mediaId: 'enhanced',
		sourceStart: 45,
		sourceEnd: 135,
		sourceWidth: 2560,
		sourceHeight: 1440,
		crop: { top: 20, right: 0, bottom: 40, left: 80, softness: 4 }
	});
	expect(patch.keyframes?.cropLeft?.values).toEqual([80, 160]);
});

it('keeps the same moment on a smoother copy by converting source frames to the new rate', () => {
	const patch = enhancedClipPatch(clip, rendered({ fps: 60 }), 30);

	// 1.5 s to 4.5 s of the source, now counted at 60 fps.
	expect(patch).toMatchObject({
		sourceFps: 60,
		sourceStart: 90,
		sourceEnd: 270,
		sourceDuration: 600
	});
	expect(patch.crop).toEqual(clip.crop);
});
