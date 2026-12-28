import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import { getWorkspaceRoot, setWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { addGeneratedSubtitleItem } from '../../transcript/transcribe-action';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import { createDefaultTracks } from '../../project/defaults';
import { commandHistory } from '../../timeline/commands/command-store.svelte';
import { mediaPool } from '../../media/pool.svelte';
import { transcriptionService } from '../../transcript/transcription-service.svelte';
import { getSourceTranscript } from '../../workspace-fs/source-transcripts';
import { editorCommands } from '../../commands/registry';
import { speechCommands } from '../../commands/speech-commands';
import SpeechScript from './speech-script.fixture.svelte';
import '../../../../routes/layout.css';

let unregister: () => void;
beforeAll(() => {
	unregister = editorCommands.register(speechCommands);
});
afterAll(() => unregister());

function speech() {
	timelineStore.setAll({
		fps: 30,
		tracks: createDefaultTracks(),
		items: [
			{
				id: 'speech',
				type: 'video',
				trackId: 'track-video-main',
				mediaId: 'speech-media',
				label: 'Interview',
				from: 300,
				durationInFrames: 180,
				sourceFps: 30,
				sourceStart: 0,
				sourceEnd: 180
			}
		]
	});
	addGeneratedSubtitleItem('speech', [
		{ text: 'Hello', startSeconds: 0.2, endSeconds: 1.2 },
		{ text: 'world', startSeconds: 1.3, endSeconds: 2.2 },
		{ text: 'again', startSeconds: 4, endSeconds: 5 }
	]);
	commandHistory.clearHistory();
}

/** A local workspace folder so the media's transcript can be stored. */
async function withWorkspace(run: () => Promise<void>) {
	const prior = getWorkspaceRoot();
	const root = await navigator.storage.getDirectory();
	const dir = `speech-script-${crypto.randomUUID()}`;
	setWorkspaceRoot(await root.getDirectoryHandle(dir, { create: true }));
	mediaPool.upsert(
		{
			id: 'speech-media',
			storageType: 'workspace',
			fileName: 'interview.mp4',
			fileSize: 1024,
			mimeType: 'video/mp4',
			duration: 6,
			width: 1920,
			height: 1080,
			fps: 30,
			codec: 'avc1',
			bitrate: 0,
			tags: [],
			hasAudio: true
		},
		'ready'
	);
	try {
		await run();
	} finally {
		transcriptionService.reset();
		mediaPool.remove('speech-media');
		setWorkspaceRoot(prior);
		await root.removeEntry(dir, { recursive: true });
	}
}

const videoFrames = () =>
	timelineStore.items
		.filter((item) => item.type === 'video')
		.reduce((sum, item) => sum + item.durationInFrames, 0);

afterEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	vi.restoreAllMocks();
});

it('seeks on click, corrects by typing over a selection without cutting, and adds a title at speech time', async () => {
	await withWorkspace(async () => {
		speech();
		const screen = await render(SpeechScript, { onedit: vi.fn() });
		await screen.getByRole('button', { name: 'world', exact: true }).click();
		expect(timelineStore.currentFrame).toBe(339);
		// A click places the caret; it does not select.
		await expect.element(screen.getByRole('toolbar')).not.toBeInTheDocument();
		await screen.getByRole('button', { name: 'world', exact: true }).dblClick();
		await userEvent.keyboard('e');
		const input = screen.getByRole('textbox', { name: 'Correct' });
		await expect.element(input).toHaveValue('e');
		await input.fill('everyone');
		await userEvent.keyboard('{Enter}');
		await expect
			.element(screen.getByRole('button', { name: 'everyone', exact: true }))
			.toBeVisible();
		expect(timelineStore.itemById.get('speech')?.durationInFrames).toBe(180);
		// The media's transcript holds the correction and the caption layer follows it.
		expect((await getSourceTranscript('speech-media'))?.words.map((word) => word.text)).toEqual([
			'Hello',
			'everyone',
			'again'
		]);
		const captions = timelineStore.items.find((item) => item.type === 'subtitle');
		expect(captions?.cues?.map((cue) => cue.text)).toEqual(['Hello everyone', 'again']);
		await screen.getByRole('button', { name: 'everyone', exact: true }).dblClick();
		await screen.getByRole('button', { name: 'Add as text' }).click();
		expect(timelineStore.items.find((item) => item.type === 'text')).toMatchObject({
			text: 'everyone',
			from: 339
		});
	});
});

it('keeps the transcript when captions are turned off, and shows cut words struck through to restore', async () => {
	await withWorkspace(async () => {
		speech();
		const screen = await render(SpeechScript, { onedit: vi.fn() });
		expect(await editorCommands.invoke('captions.enable', { enabled: false })).toMatchObject({
			ok: true,
			count: 1
		});
		expect(timelineStore.items.some((item) => item.type === 'subtitle')).toBe(false);
		await expect.element(screen.getByRole('button', { name: 'world', exact: true })).toBeVisible();
		await screen.getByRole('button', { name: 'world', exact: true }).dblClick();
		await screen.getByRole('button', { name: /^Delete/ }).click();
		expect(videoFrames()).toBeLessThan(180);
		const restore = screen.getByRole('button', { name: 'Restore: world' });
		await expect.element(restore).toBeVisible();
		await restore.click();
		expect(videoFrames()).toBe(180);
		await expect.element(screen.getByRole('button', { name: 'world', exact: true })).toBeVisible();
		await expect
			.element(screen.getByRole('button', { name: 'Restore: world' }))
			.not.toBeInTheDocument();
	});
});

it('deletes a Shift-click selection with Delete and restores it with undo', async () => {
	speech();
	const screen = await render(SpeechScript, { onedit: vi.fn() });
	await screen.getByRole('button', { name: 'Hello', exact: true }).click();
	await userEvent.keyboard('{Shift>}');
	await screen.getByRole('button', { name: 'world', exact: true }).click();
	await userEvent.keyboard('{/Shift}');
	await expect
		.element(screen.getByRole('button', { name: /^Delete 2(?:[.,]0)? s$/ }))
		.toBeVisible();
	await userEvent.keyboard('{Delete}');
	await expect.poll(videoFrames).toBe(120);
	commandHistory.undo();
	expect(timelineStore.itemById.get('speech')?.durationInFrames).toBe(180);
	await expect.element(screen.getByRole('button', { name: 'world', exact: true })).toBeVisible();
});

it('extends a touch selection to the next word tapped', async () => {
	speech();
	const screen = await render(SpeechScript, { onedit: vi.fn() });
	const tap = (text: string) => {
		const word = screen.getByRole('button', { name: text, exact: true }).element();
		for (const type of ['pointerdown', 'pointerup'])
			word.dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					cancelable: true,
					pointerId: 7,
					pointerType: 'touch'
				})
			);
	};
	tap('Hello');
	tap('Hello');
	await expect.element(screen.getByRole('toolbar')).toBeVisible();
	tap('world');
	await screen.getByRole('button', { name: /^Delete 2(?:[.,]0)? s$/ }).click();
	await expect.poll(videoFrames).toBe(120);
});

it('removes the clicked word with Backspace and keeps the script one tab stop', async () => {
	speech();
	const screen = await render(SpeechScript, { onedit: vi.fn() });
	const words = screen.container.querySelectorAll('[data-transcript-word]');
	expect([...words].filter((word) => word.getAttribute('tabindex') === '0')).toHaveLength(1);
	await screen.getByRole('button', { name: 'world', exact: true }).click();
	await expect.element(screen.getByRole('button', { name: 'world', exact: true })).toHaveFocus();
	await userEvent.keyboard('{ArrowRight}');
	await expect.element(screen.getByRole('button', { name: 'again', exact: true })).toHaveFocus();
	await userEvent.keyboard('{ArrowLeft}{Backspace}');
	await expect.poll(videoFrames).toBeLessThan(180);
});

it('cuts the displayed source instance and leaves a later duplicate intact', async () => {
	speech();
	const original = timelineStore.itemById.get('speech')!;
	timelineStore._setItems([...timelineStore.items, { ...original, id: 'duplicate', from: 600 }]);
	const screen = await render(SpeechScript, { onedit: vi.fn() });
	// Both instances play the same words; the first one shown belongs to the earlier clip.
	await screen.getByRole('button', { name: 'Hello', exact: true }).first().dblClick();
	await screen.getByRole('button', { name: /^Delete/ }).click();
	await expect.poll(() => timelineStore.itemById.get('duplicate')?.durationInFrames).toBe(180);
	expect(
		timelineStore.items
			.filter((item) => item.type === 'video' && item.id !== 'duplicate')
			.reduce((sum, item) => sum + item.durationInFrames, 0)
	).toBe(150);
});

it('copies the selected words', async () => {
	speech();
	const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
	const screen = await render(SpeechScript, { onedit: vi.fn() });
	await screen.getByRole('button', { name: 'Hello', exact: true }).dblClick();
	await userEvent.keyboard('{Control>}c{/Control}');
	await expect.poll(() => write.mock.calls[0]?.[0]).toBe('Hello');
});

it('renders a long transcript near the scroll position and still finds words outside it', async () => {
	const wordCount = 1200;
	timelineStore.setAll({
		fps: 30,
		tracks: createDefaultTracks(),
		items: [
			{
				id: 'talk',
				type: 'video',
				trackId: 'track-video-main',
				mediaId: 'talk-media',
				label: 'Talk',
				from: 0,
				durationInFrames: 30 * wordCount,
				sourceFps: 30,
				sourceStart: 0,
				sourceEnd: 30 * wordCount
			}
		]
	});
	addGeneratedSubtitleItem(
		'talk',
		Array.from({ length: wordCount }, (_, index) => ({
			text: `w${index}`,
			startSeconds: index,
			endSeconds: index + 0.8
		}))
	);
	const screen = await render(SpeechScript, { onedit: vi.fn() });
	await expect
		.poll(() => document.querySelectorAll('[data-transcript-word]').length)
		.toBeLessThan(wordCount / 2);
	expect(document.querySelector('[data-transcript-word="1150"]')).toBeNull();

	const search = screen.getByRole('searchbox', { name: 'Search transcript' });
	await search.fill('w1150');
	await userEvent.keyboard('{Enter}');
	await expect.element(screen.getByRole('button', { name: 'w1150', exact: true })).toBeInViewport();
	expect(timelineStore.currentFrame).toBe(1150 * 30);
});
