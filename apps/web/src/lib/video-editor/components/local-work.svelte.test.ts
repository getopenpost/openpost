import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { m } from '#lib/paraglide/messages.js';
import LocalMusicPanel from './local-music-panel.svelte';
import LocalWorkProgress from './local-work-progress.svelte';

it('asks before a large music model download and starts only after Download', async () => {
	const generateMusic = vi.fn(() => new Promise<never>(() => {}));
	const screen = render(LocalMusicPanel, {
		projectId: 'p',
		oninserted: () => {},
		supported: true,
		generateMusic,
		inspectStorage: async () => ({
			expectedBytes: 5_420_000_000,
			readyBytes: 0,
			missingBytes: 5_420_000_000,
			headroomBytes: 0,
			sufficient: true
		})
	});

	await screen.getByRole('button', { name: m.video_editor_local_music_generate() }).click();
	await expect
		.element(screen.getByText(m.video_editor_local_music_confirm_download({ size: '5.4 GB' })))
		.toBeVisible();
	expect(generateMusic).not.toHaveBeenCalled();

	await screen.getByRole('button', { name: m.video_editor_local_music_download() }).click();
	expect(generateMusic).toHaveBeenCalledTimes(1);
	await expect.element(screen.getByText(m.video_editor_local_music_preparing())).toBeVisible();
});

it('shows elapsed time, not 0%, while work cannot measure itself', async () => {
	const screen = render(LocalWorkProgress, {
		label: m.video_editor_transcribing(),
		fraction: 0,
		startedAt: Date.now() - 83_000
	});
	await expect
		.element(screen.getByText(m.video_editor_progress_elapsed({ time: '1:23' })))
		.toBeVisible();
	expect(screen.container.textContent).not.toContain('0%');
	await expect.element(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
});
