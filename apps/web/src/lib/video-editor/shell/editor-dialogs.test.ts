import { describe, expect, it, vi } from 'vitest';
import { EditorDialogs } from './editor-dialogs.svelte';

describe('unsupported audio questions', () => {
	it('asks about files that import side by side one at a time', async () => {
		const dialogs = new EditorDialogs();
		const first = dialogs.requestUnsupportedAudioDecision({ fileName: 'a.mov', codec: 'x' });
		const second = dialogs.requestUnsupportedAudioDecision({ fileName: 'b.mov', codec: 'x' });
		await vi.waitFor(() => expect(dialogs.unsupportedAudioRequest?.fileName).toBe('a.mov'));
		dialogs.resolveUnsupportedAudioDecision('import');
		expect(await first).toBe('import');
		await vi.waitFor(() => expect(dialogs.unsupportedAudioRequest?.fileName).toBe('b.mov'));
		dialogs.resolveUnsupportedAudioDecision('cancel');
		expect(await second).toBe('cancel');
		expect(dialogs.unsupportedAudioRequest).toBeNull();
	});
});
