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

	it('leaves a mask a mask when attributes are pasted onto it or reset', () => {
		timelineStore._setItems([
			item('mask', { type: 'shape', shapeType: 'circle', isMask: true, maskScope: 'layer' }),
			item('video-src', { blendMode: 'screen' })
		]);
		copyItemAttributes('video-src');
		pasteItemAttributes(['mask']);
		expect(get('mask').blendMode).toBeUndefined();
		resetItemAttributes(['mask']);
		expect(get('mask')).toMatchObject({ isMask: true, maskScope: 'layer' });
	});

	it('sets a blend mode in one undo step and refuses masks', () => {
		timelineStore._setItems([
			item('mask', { type: 'shape', shapeType: 'circle', isMask: true }),
			item('clip', {})
		]);
		expect(setItemsBlendMode(['clip', 'mask'], 'multiply')).toEqual({
			status: 'mask',
			itemId: 'mask',
			itemIds: []
		});
		commandHistory.clearHistory();
		expect(setItemsBlendMode(['clip'], 'overlay').status).toBe('changed');
		expect(get('clip').blendMode).toBe('overlay');
		expect(commandHistory.undoStack).toHaveLength(1);
	});
});
