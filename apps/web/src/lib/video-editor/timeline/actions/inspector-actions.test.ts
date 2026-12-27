import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultTracks } from '../../project/defaults';
import type { TimelineItem } from '../../project/types';
import { inspectorSections } from '../../inspector/inspector-sections';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import {
	copyItemAttributes,
	pasteItemAttributes,
	resetItemAttributes,
	setItemsBlendMode,
	setItemsEnabled
} from './item-attributes';
import { setEnhanceVoice } from './voice-enhance';

function item(id: string, extra: Partial<TimelineItem>): TimelineItem {
	return {
		id,
		label: id,
		type: 'video',
		trackId: 'track-video-main',
		from: 0,
		durationInFrames: 90,
		mediaId: `${id}-media`,
		...extra
	};
}

const get = (id: string) => timelineStore.itemById.get(id)!;

beforeEach(() => {
	timelineStore.__resetForTesting();
	timelineStore._setTracks(createDefaultTracks());
	commandHistory.clearHistory();
});

describe('inspector section manifest', () => {
	it('orders a video clip as essentials, collapsed extras and one advanced drawer', () => {
		const video = item('video', {});
		const sections = inspectorSections(video, { items: [video], sequenceItems: [video] });
		expect(
			sections.filter((section) => section.tier === 'essential').map((section) => section.id)
		).toEqual(['frame', 'appearance', 'audio']);
		expect(sections.find((section) => section.id === 'eq')?.tier).toBe('more');
		expect(sections.find((section) => section.id === 'corner-pin')?.tier).toBe('advanced');
	});

	it('shows only sections every selected clip supports, and points audio at the linked companion', () => {
		const video = item('video', { linkedGroupId: 'g', mediaId: 'talk' });
		const companion = item('voice', {
			type: 'audio',
			trackId: 'track-audio-main',
			linkedGroupId: 'g',
			mediaId: 'talk'
		});
		const music = item('music', { type: 'audio', trackId: 'track-audio-main', from: 200 });
		const sections = inspectorSections(video, {
			items: [video, music],
			sequenceItems: [video, companion, music]
		});
		const ids = sections.map((section) => section.id);
		expect(ids).not.toContain('frame');
		expect(ids).toContain('audio');
		expect(sections.find((section) => section.id === 'audio')?.targetIds).toEqual([
			'voice',
			'music'
		]);
	});

	it('treats a selected nested instance and its audio companion as one clip with template fields', () => {
		const instance = item('instance', {
			type: 'composition',
			mediaId: undefined,
			compositionId: 'intro',
			linkedGroupId: 'g'
		});
		const companion = item('instance-audio', {
			type: 'audio',
			trackId: 'track-audio-main',
			mediaId: undefined,
			compositionId: 'intro',
			linkedGroupId: 'g'
		});
		for (const primary of [instance, companion]) {
			const sections = inspectorSections(primary, {
				items: [instance, companion],
				sequenceItems: [instance, companion]
			});
			const ids = sections.map((section) => section.id);
			expect(ids).toContain('composition');
			expect(ids).toContain('frame');
			expect(sections.find((section) => section.id === 'audio')?.targetIds).toEqual([
				'instance-audio'
			]);
		}
	});

	it('shows picture settings for a linked video and audio pair selected together', () => {
		const video = item('video', { linkedGroupId: 'g', mediaId: 'talk' });
		const companion = item('voice', {
			type: 'audio',
			trackId: 'track-audio-main',
			linkedGroupId: 'g',
			mediaId: 'talk'
		});
		const sections = inspectorSections(video, {
			items: [video, companion],
			sequenceItems: [video, companion]
		});
		expect(sections.map((section) => section.id)).toContain('frame');
		expect(sections.find((section) => section.id === 'audio')?.targetIds).toEqual(['voice']);
	});

	it('drops audio sections for silent video and transform for backgrounds', () => {
		const silent = item('silent', {});
		const silentIds = inspectorSections(silent, {
			items: [silent],
			sequenceItems: [silent],
			hasAudio: () => false
		}).map((section) => section.id);
		expect(silentIds).not.toContain('audio');
		const background = item('bg', { type: 'background' });
		const backgroundIds = inspectorSections(background, {
			items: [background],
			sequenceItems: [background]
		}).map((section) => section.id);
		expect(backgroundIds).not.toContain('frame');
	});
});

describe('inspector header actions', () => {
	it('pastes copied attributes onto every compatible clip as one undo entry', () => {
		timelineStore._setItems([
			item('source', {
				blendMode: 'screen',
				transform: { width: 640, height: 360, opacity: 0.5, rotation: 12 },
				audioNoiseReductionEnabled: true,
				audioNoiseReductionAmount: 70
			}),
			item('target', { transform: { width: 1920, height: 1080, x: 40 } }),
			item('music', { type: 'audio', trackId: 'track-audio-main' })
		]);
		expect(copyItemAttributes('source')).toBe(true);

		const result = pasteItemAttributes(['target', 'music']);

		expect(result).toEqual({ status: 'changed', itemIds: ['target', 'music'] });
		expect(get('target')).toMatchObject({
			blendMode: 'screen',
			transform: { width: 1920, height: 1080, x: 40, opacity: 0.5, rotation: 12 },
			audioNoiseReductionAmount: 70
		});
		expect(get('music').blendMode).toBeUndefined();
		expect(get('music').audioNoiseReductionAmount).toBe(70);
		expect(commandHistory.undoStack).toHaveLength(1);
		commandHistory.undo();
		expect(get('target').blendMode).toBeUndefined();
		expect(get('music').audioNoiseReductionAmount).toBeUndefined();
	});

	it('resets values but keeps size and effects, and disables clips without moving them', () => {
		timelineStore._setItems([
			item('clip', {
				blendMode: 'multiply',
				fadeIn: 1,
				volume: 0.5,
				transform: { width: 500, height: 300, x: 20, rotation: 30, opacity: 0.4 },
				effects: [{ id: 'fx', type: 'gpu', effectId: 'vignette', params: {}, enabled: true }]
			})
		]);

		expect(resetItemAttributes(['clip']).status).toBe('changed');
		expect(get('clip')).toMatchObject({ transform: { width: 500, height: 300, x: 0, y: 0 } });
		expect(get('clip').transform?.rotation).toBeUndefined();
		expect(get('clip').blendMode).toBeUndefined();
		expect(get('clip').volume).toBeUndefined();
		expect(get('clip').effects).toHaveLength(1);

		expect(setItemsEnabled(['clip'], false).status).toBe('changed');
		expect(get('clip')).toMatchObject({ disabled: true, from: 0 });
		expect(setItemsEnabled(['clip'], false).status).toBe('unchanged');
	});

	it('copies, pastes, and resets shape mask attributes including maskScope and guards blendMode', () => {
		timelineStore._setItems([
			item('mask-src', {
				type: 'shape',
				shapeType: 'circle',
				isMask: true,
				maskScope: 'layer',
				maskType: 'alpha',
				maskFeather: 18,
				maskOpacity: 75,
				maskInvert: true,
				blendMode: 'normal'
			}),
			item('shape-dst', {
				type: 'shape',
				shapeType: 'rectangle'
			}),
			item('video-src', {
				blendMode: 'screen'
			})
		]);

		expect(copyItemAttributes('mask-src')).toBe(true);
		expect(pasteItemAttributes(['shape-dst'])).toEqual({
			status: 'changed',
			itemIds: ['shape-dst']
		});
		expect(get('shape-dst')).toMatchObject({
			isMask: true,
			maskScope: 'layer',
			maskType: 'alpha',
			maskFeather: 18,
			maskOpacity: 75,
			maskInvert: true
		});

		// Pasting blendMode from a non-mask clip must not overwrite a mask's blendMode.
		expect(copyItemAttributes('video-src')).toBe(true);
		pasteItemAttributes(['shape-dst']);
		expect(get('shape-dst').blendMode).toBe('normal');

		// Reset clears mask attributes including maskScope.
		expect(resetItemAttributes(['shape-dst']).status).toBe('changed');
		expect(get('shape-dst').isMask).toBeUndefined();
		expect(get('shape-dst').maskScope).toBeUndefined();
		expect(get('shape-dst').maskType).toBeUndefined();

		// setItemsBlendMode refuses masks and applies in one undo step to visual clips.
		expect(setItemsBlendMode(['mask-src'], 'multiply')).toEqual({
			status: 'mask',
			itemId: 'mask-src',
			itemIds: []
		});
		commandHistory.clearHistory();
		expect(setItemsBlendMode(['shape-dst'], 'overlay')).toEqual({
			status: 'changed',
			itemIds: ['shape-dst']
		});
		expect(get('shape-dst').blendMode).toBe('overlay');
		expect(commandHistory.undoStack).toHaveLength(1);
	});
});

describe('Enhance voice', () => {
	it('writes the voice chain on every clip as one edit and removes only its own parts', () => {
		const userReverb = {
			id: 'reverb',
			type: 'reverb' as const,
			enabled: true,
			roomSize: 0.4,
			decaySeconds: 1,
			damping: 0.3,
			wet: 0.2,
			preDelayMs: 10
		};
		timelineStore._setItems([
			item('a', { type: 'audio', trackId: 'track-audio-main', audioEffects: [userReverb] }),
			item('b', { type: 'audio', trackId: 'track-audio-main', from: 100 })
		]);

		const applied = setEnhanceVoice(['a', 'b'], { enabled: true, strength: 0.6 });

		expect(applied).toEqual({ status: 'applied', itemIds: ['a', 'b'] });
		for (const id of ['a', 'b']) {
			expect(get(id)).toMatchObject({
				audioEnhanceVoice: { strength: 0.6 },
				audioEqEnabled: true,
				audioEqLowCutEnabled: true,
				audioNoiseReductionEnabled: true,
				audioLoudness: { targetLufs: -14, ceilingDb: -1 }
			});
			expect(get(id).audioEffects?.[0]).toMatchObject({ type: 'compressor', ratio: 3 });
		}
		expect(get('a').audioEffects?.at(-1)).toMatchObject({ id: 'reverb' });
		expect(commandHistory.undoStack).toHaveLength(1);

		expect(setEnhanceVoice(['a'], { enabled: false }).status).toBe('removed');
		expect(get('a').audioEffects).toEqual([userReverb]);
		expect(get('a').audioLoudness).toBeUndefined();
		expect(get('a').audioEqLowCutEnabled).toBeUndefined();
	});
});
