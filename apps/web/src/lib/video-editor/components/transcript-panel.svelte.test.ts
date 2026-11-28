import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import { addGeneratedSubtitleItem } from '../transcript/transcribe-action';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { createDefaultTracks } from '../project/defaults';
import { getWorkspaceRoot, setWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { mediaPool } from '../media/pool.svelte';
import { transcriptionService } from '../transcript/transcription-service.svelte';
import { getSourceTranscript } from '../workspace-fs/source-transcripts';
import TranscriptPanel from './transcript-panel.svelte';
import '../../../routes/layout.css';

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
/** A local workspace folder so corrections can store the media's transcript. */
async function withWorkspace(run: () => Promise<void>) {
	const prior = getWorkspaceRoot();
	const root = await navigator.storage.getDirectory();
	const dir = `transcript-panel-${crypto.randomUUID()}`;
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

afterEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	vi.restoreAllMocks();
});

it('reads and seeks words immediately, corrects text without cutting video, and adds a title at speech time', async () => {
	await withWorkspace(async () => {
		speech();
		const screen = await render(TranscriptPanel, { onedit: vi.fn() });
		await screen.getByRole('button', { name: 'world', exact: true }).click();
		expect(timelineStore.currentFrame).toBe(339);
		await screen.getByRole('button', { name: 'Correct transcript', exact: true }).click();
		const input = screen.getByRole('textbox', { name: 'Caption line' });
		await expect.element(input).toHaveValue('world');
		await input.fill('everyone');
		await screen.getByRole('button', { name: 'Save correction' }).click();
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
		expect(timelineStore.items.find((item) => item.type === 'subtitle')?.cues?.[0]?.text).toBe(
			'Hello everyone again'
		);
		await screen.getByRole('button', { name: 'everyone', exact: true }).click();
		await screen.getByRole('button', { name: 'Add text to timeline' }).click();
		expect(timelineStore.items.find((item) => item.type === 'text')).toMatchObject({
			text: 'everyone',
			from: 339
		});
	});
});

it('keeps editing by text after the caption layer is deleted, and keeps caption styling on resync', async () => {
	await withWorkspace(async () => {
		speech();
		const screen = await render(TranscriptPanel, { onedit: vi.fn() });
		await screen.getByRole('button', { name: 'Hello', exact: true }).click();
		await screen.getByRole('button', { name: 'Caption style', exact: true }).click();
		await screen.getByRole('button', { name: 'Bold', exact: true }).click();
		const caption = () => timelineStore.items.find((item) => item.type === 'subtitle');
		expect(caption()?.cues?.[0]?.text).toBe('<b>Hello world again</b>');
		// Styling is not a text edit: the layer still follows the transcript.
		expect(caption()?.captionSource).not.toHaveProperty('detached');
		await screen.getByRole('button', { name: 'Correct transcript', exact: true }).click();
		await screen.getByRole('textbox', { name: 'Caption line' }).fill('Olá');
		await screen.getByRole('button', { name: 'Save correction' }).click();
		await expect.element(screen.getByRole('button', { name: 'Olá', exact: true })).toBeVisible();
		expect(caption()?.cues?.[0]?.text).toBe('<b>Olá world again</b>');
		timelineStore._removeItems([caption()!.id]);
		await expect.element(screen.getByRole('button', { name: 'Olá', exact: true })).toBeVisible();
		await screen.getByRole('button', { name: 'again', exact: true }).click();
		await screen.getByRole('button', { name: 'Delete from video', exact: true }).click();
		expect(timelineStore.itemById.get('speech')?.durationInFrames).toBeLessThan(180);
	});
});

it('deletes a selected spoken range immediately and restores it with undo', async () => {
	speech();
	const screen = await render(TranscriptPanel, { onedit: vi.fn() });
	await screen.getByRole('button', { name: 'Hello', exact: true }).click();
	await userEvent.keyboard('{Shift>}');
	await screen.getByRole('button', { name: 'world', exact: true }).click();
	await userEvent.keyboard('{/Shift}');
	await userEvent.keyboard('{Delete}');
	expect(
		timelineStore.items
			.filter((item) => item.type === 'video')
			.reduce((sum, item) => sum + item.durationInFrames, 0)
	).toBe(120);
	await expect.element(screen.getByRole('status')).toHaveTextContent('Words cut: 2');
	commandHistory.undo();
	expect(timelineStore.itemById.get('speech')?.durationInFrames).toBe(180);
	await expect.element(screen.getByRole('button', { name: 'world', exact: true })).toBeVisible();
});

it('cuts the displayed source instance and leaves a later duplicate intact', async () => {
	speech();
	const original = timelineStore.itemById.get('speech')!;
	timelineStore._setItems([...timelineStore.items, { ...original, id: 'duplicate', from: 600 }]);
	const screen = await render(TranscriptPanel, { onedit: vi.fn() });
	// Both instances play the same words; the first one shown belongs to the earlier clip.
	await screen.getByRole('button', { name: 'Hello', exact: true }).first().click();
	await screen.getByRole('button', { name: 'Delete from video', exact: true }).click();
	expect(timelineStore.itemById.get('duplicate')?.durationInFrames).toBe(180);
	expect(
		timelineStore.items
			.filter((item) => item.type === 'video' && item.id !== 'duplicate')
			.reduce((sum, item) => sum + item.durationInFrames, 0)
	).toBe(150);
});

it('shows copied words only after the awaited clipboard write resolves', async () => {
	speech();
	let finish!: () => void;
	const write = vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			})
	);
	const screen = await render(TranscriptPanel, { onedit: vi.fn() });
	await screen.getByRole('button', { name: 'Hello', exact: true }).click();
	await userEvent.keyboard('{Control>}c{/Control}');
	await expect.poll(() => write.mock.calls.length).toBe(1);
	await expect.element(screen.getByRole('status')).not.toHaveTextContent('Words copied');
	finish();
	await expect.element(screen.getByRole('status')).toHaveTextContent('Words copied: 1');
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
	const screen = await render(TranscriptPanel, { onedit: vi.fn() });
	screen.getByTestId('transcript-panel').element().setAttribute('style', 'height: 400px');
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
