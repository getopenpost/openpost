import { afterEach, beforeEach, expect, it } from 'vitest';
import { editorSession } from '../editor.svelte';
import { createBlankProject } from '../project/defaults';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { activeExportableSequence } from './active-sequence.svelte';

function resetEditor() {
	sequenceStore.reset();
	editorSession.project = null;
	timelineStore.__resetForTesting();
}

beforeEach(resetEditor);
afterEach(resetEditor);

it('hands over the sequence that is open, with the clips it has now', () => {
	expect(activeExportableSequence()).toBeNull();
	const project = createBlankProject('Mix');
	editorSession.project = project;
	timelineStore.setAll({
		fps: 30,
		tracks: project.timeline?.tracks ?? [],
		items: [
			{
				id: 'voice',
				type: 'audio',
				trackId: 'track-audio',
				mediaId: 'voice-file',
				label: 'Voice',
				from: 0,
				durationInFrames: 60
			}
		]
	});
	const open = activeExportableSequence();
	expect(open?.project.timeline?.items.map(({ id }) => id)).toEqual(['voice']);
	expect(open?.durationInFrames).toBe(60);
});
