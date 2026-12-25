import { beforeEach, expect, it } from 'vitest';
import { resolveEditorShortcuts } from '@openpost/editor-shared/settings';
import { lookCommands } from '../../commands/look-commands';
import { EditorCommandRegistry } from '../../commands/registry';
import { createDefaultTracks } from '../../project/defaults';
import type { TimelineItem, TimelineTrack } from '../../project/types';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { lowersTrack } from './lower-under';

const registry = new EditorCommandRegistry(() => resolveEditorShortcuts({}));
registry.register(lookCommands);

const track = (id: string, kind: 'video' | 'audio', order: number): TimelineTrack => ({
	...createDefaultTracks()[0]!,
	id,
	kind,
	order
});
const clip = (
	id: string,
	trackId: string,
	from: number,
	patch: Partial<TimelineItem> = {}
): TimelineItem => ({
	id,
	trackId,
	from,
	durationInFrames: 100,
	label: id,
	type: 'audio',
	...patch
});
const ducking = (id: string) => timelineStore.itemById.get(id)?.audioDucking;

beforeEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore._setTracks([
		track('v1', 'video', 0),
		track('a1', 'audio', 1),
		track('a2', 'audio', 2)
	]);
	timelineStore._setItems([
		clip('talk', 'v1', 0, { type: 'video' }),
		clip('later', 'v1', 500, { type: 'video' }),
		clip('noise', 'a1', 0),
		clip('music', 'a2', 0, { durationInFrames: 300 })
	]);
});

it('lowers music from its own side by setting the speech that plays over it', async () => {
	const reply = await registry.invoke('audio.lowerUnder', { itemIds: ['music'], enabled: true });
	expect(reply).toMatchObject({ ok: true, changed: true, overItemIds: ['talk'] });
	expect(ducking('talk')).toMatchObject({ duckOthersDb: -9, targetTrackIds: ['a2'] });
	// Only the clips that play over it change, and the music itself holds no second setting.
	expect(['later', 'noise', 'music'].map(ducking)).toEqual([undefined, undefined, undefined]);

	await registry.invoke('audio.lowerUnder', { itemIds: ['music'], enabled: false });
	expect(ducking('talk')).toBeUndefined();
	commandHistory.undo();
	expect(ducking('talk')?.duckOthersDb).toBe(-9);
});

it('leaves the other tracks lowered when the music stops being lowered', async () => {
	await registry.invoke('audio.ducking', { itemIds: ['talk'], enabled: true, amountDb: -12 });
	const talk = () => timelineStore.itemById.get('talk')!;
	expect(['a1', 'a2'].map((id) => lowersTrack(talk(), id))).toEqual([true, true]);

	await registry.invoke('audio.lowerUnder', { itemIds: ['music'], enabled: false });
	expect(['a1', 'a2'].map((id) => lowersTrack(talk(), id))).toEqual([true, false]);
	expect(talk().audioDucking?.duckOthersDb).toBe(-12);
});
