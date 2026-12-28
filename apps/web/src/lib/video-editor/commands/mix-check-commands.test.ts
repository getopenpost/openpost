import { afterEach, expect, it, vi } from 'vitest';
import { editorSession } from '../editor.svelte';
import { createBlankProject } from '../project/defaults';
import type { Project } from '../project/types';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { checkMixCommand } from './mix-check-commands';

const measured = vi.hoisted(() => vi.fn<(project: Project) => Promise<{ findings: [] }>>());
vi.mock('../audio/mix-check', () => ({ checkSequenceMix: measured }));

afterEach(() => {
	editorSession.project = null;
	timelineStore.__resetForTesting();
});

it('measures the sequence that is open, with the clips it has now', async () => {
	measured.mockResolvedValue({ findings: [] });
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

	const result = await checkMixCommand.run({ source: 'agent' }, {});

	expect(result).toMatchObject({ ok: true });
	expect(measured.mock.calls[0]![0].timeline?.items.map(({ id }) => id)).toEqual(['voice']);
});
