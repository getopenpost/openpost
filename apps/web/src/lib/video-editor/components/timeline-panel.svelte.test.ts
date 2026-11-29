import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import TimelinePanel from './timeline-panel.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { layeredTestTracks } from '../timeline/layered-tracks.fixture';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { mediaPool } from '../media/pool.svelte';
import { planMixdown } from '../media/render-plan';
import { editorCommands } from '../commands/registry';
import { editorSelection } from '../editor-selection.svelte';
import { timelineCommands } from '../commands/timeline-commands';
import '../../../routes/layout.css';

it('steps the playhead with the arrows after a clip click and moves the clip only in keyboard move mode', async () => {
	editorSelection.clear();
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore._setTracks(layeredTestTracks());
	timelineStore._setItems([
		{
			id: 'talk',
			type: 'text',
			text: 'talk',
			label: 'talk',
			trackId: 'track-video-main',
			from: 30,
			durationInFrames: 60
		}
	]);
	const unregister = editorCommands.register(timelineCommands);
	const screen = await render(TimelinePanel, { onedit: vi.fn() });
	screen.container.style.cssText = 'width:1200px;height:400px;display:flex';
	try {
		const clip = screen.getByRole('button', { name: /^talk\. Press Enter/ });
		await clip.click();
		await userEvent.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}');
		await expect.poll(() => timelineStore.currentFrame).toBe(3);
		await userEvent.keyboard('{Shift>}{ArrowRight}{/Shift}');
		await expect.poll(() => timelineStore.currentFrame).toBe(13);
		expect(timelineStore.itemById.get('talk')?.from).toBe(30);

		await userEvent.keyboard('{Enter}');
		await expect.element(page.getByText(/^Moving talk\./)).toBeVisible();
		await userEvent.keyboard('{ArrowRight}{ArrowRight}{Enter}');
		expect(timelineStore.itemById.get('talk')?.from).toBe(32);
		expect(timelineStore.currentFrame).toBe(13);
		commandHistory.undo();
		expect(timelineStore.itemById.get('talk')?.from).toBe(30);
	} finally {
		unregister();
		await screen.unmount();
		timelineStore.__resetForTesting();
		commandHistory.clearHistory();
	}
});

it.each([1280, 320])(
	'detaches and relinks audio through the keyboard menu at %ipx',
	async (width) => {
		await page.viewport(width, 720);
		editorSelection.clear();
		timelineStore.__resetForTesting();
		commandHistory.clearHistory();
		timelineStore._setTracks(layeredTestTracks());
		mediaPool.loadAll([
			{
				id: 'speech-media',
				storageType: 'cloud',
				remoteUrl: '/speech.mp4',
				fileName: 'speech.mp4',
				fileSize: 100,
				mimeType: 'video/mp4',
				duration: 4,
				width: 640,
				height: 360,
				fps: 30,
				codec: 'avc',
				audioCodec: 'aac',
				hasAudio: true,
				bitrate: 1000,
				tags: []
			}
		]);
		timelineStore._setItems([
			{
				id: 'speech',
				type: 'video',
				label: 'Speech',
				mediaId: 'speech-media',
				trackId: 'track-video-main',
				from: 30,
				durationInFrames: 60,
				sourceStart: 30,
				sourceEnd: 90,
				sourceFps: 30,
				volume: 0.5,
				keyframes: { volume: { frames: [0, 59], values: [0.5, 0.8] } }
			}
		]);
		const unregister = editorCommands.register(timelineCommands);
		const screen = await render(TimelinePanel, { onedit: vi.fn() });
		screen.container.style.cssText = 'width:100%;height:650px;display:flex';
		try {
			await screen.getByRole('button', { name: /^Speech\. Press Enter/ }).click();
			await userEvent.keyboard('{Shift>}{F10}{/Shift}');
			await expect.element(page.getByRole('menuitem', { name: /^Copy/ })).toBeVisible();
			// Submenus open beside the menu on wide screens and render inline on phones.
			if (width >= 640) await page.getByRole('menuitem', { name: 'Audio', exact: true }).click();
			const detach = page.getByRole('menuitem', {
				name: 'Detach audio',
				exact: true
			});
			await expect
				.poll(() => detach.element().getBoundingClientRect().left)
				.toBeGreaterThanOrEqual(0);
			await expect
				.poll(() => detach.element().getBoundingClientRect().right)
				.toBeLessThanOrEqual(width);
			await detach.click();
			const audio = timelineStore.items.find((item) => item.type === 'audio')!;
			expect(audio).toMatchObject({
				from: 30,
				durationInFrames: 60,
				sourceStart: 30,
				sourceEnd: 90,
				volume: 0.5
			});
			expect(audio.id).not.toBe('speech');
			expect(timelineStore.items.map((item) => item.id).toSorted()).toEqual(
				['speech', audio.id].toSorted()
			);
			expect(audio.linkedGroupId).toBeTruthy();
			expect(audio.linkedGroupId).toBe(timelineStore.itemById.get('speech')?.linkedGroupId);
			await screen
				.getByRole('button', { name: /^Speech\. Press Enter/ })
				.first()
				.click({ button: 'right' });
			await page.getByRole('menuitem', { name: 'Unlink selected clips', exact: true }).click();
			expect(timelineStore.items.every((item) => !item.linkedGroupId)).toBe(true);
			expect(
				planMixdown(timelineStore.items, timelineStore.tracks, 30).map((entry) => entry.itemId)
			).toEqual([audio.id]);
			await screen
				.getByRole('button', { name: /^Speech\. Press Enter/ })
				.first()
				.click({ button: 'right' });
			await page.getByRole('menuitem', { name: 'Link selected clips', exact: true }).click();
			const relinkedGroupId = timelineStore.itemById.get(audio.id)?.linkedGroupId;
			expect(relinkedGroupId).toBeTruthy();
			expect(relinkedGroupId).toBe(timelineStore.itemById.get('speech')?.linkedGroupId);
			commandHistory.undo();
			commandHistory.undo();
			commandHistory.undo();
			expect(timelineStore.items).toHaveLength(1);
			expect(
				planMixdown(timelineStore.items, timelineStore.tracks, 30).map((entry) => entry.itemId)
			).toEqual(['speech']);
		} finally {
			unregister();
			await screen.unmount();
			await page.viewport(1280, 900);
			mediaPool.clear();
			timelineStore.__resetForTesting();
			commandHistory.clearHistory();
		}
	}
);

it('selects clips with the select-all shortcut without selecting locked clips', async () => {
	timelineStore.__resetForTesting();
	timelineStore._setTracks(
		layeredTestTracks().map((track) => ({
			...track,
			locked: track.id === 'track-video-overlay'
		}))
	);
	timelineStore._setItems(
		['first', 'second', 'locked'].map((id, index) => ({
			id,
			type: 'text',
			text: id,
			label: id,
			trackId: index === 2 ? 'track-video-overlay' : 'track-video-main',
			from: index * 60,
			durationInFrames: 30
		}))
	);
	try {
		const screen = await render(TimelinePanel, { onedit: vi.fn() });
		const first = screen.getByRole('button', { name: /^first\. Press Enter/ });
		await first.click();
		const modifier = navigator.platform.includes('Mac') ? 'Meta' : 'Control';
		await userEvent.keyboard(`{${modifier}>}a{/${modifier}}`);
		await expect
			.element(screen.getByRole('button', { name: /^second\. Press Enter/ }))
			.toHaveAttribute('aria-pressed', 'true');
		await expect
			.element(screen.getByRole('button', { name: /^locked\. Press Enter/ }))
			.toHaveAttribute('aria-pressed', 'false');
	} finally {
		timelineStore.__resetForTesting();
	}
});

it('reorders tracks by dragging their names and restores the order with one undo', async () => {
	editorSelection.clear();
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore._setTracks(layeredTestTracks());
	const onedit = vi.fn();
	const screen = await render(TimelinePanel, { onedit });
	screen.container.style.cssText = 'width:1000px;height:400px;display:flex';
	try {
		await screen
			.getByRole('button', { name: 'Visual 1', exact: true })
			.dropTo(screen.getByRole('button', { name: 'Visual 2', exact: true }));
		expect(
			timelineStore.tracks.toSorted((a, b) => a.order - b.order).map((track) => track.name)
		).toEqual(['Visual 1', 'Visual 2', 'Audio 1']);
		expect(onedit).toHaveBeenCalledOnce();
		commandHistory.undo();
		expect(
			timelineStore.tracks.toSorted((a, b) => a.order - b.order).map((track) => track.name)
		).toEqual(['Visual 2', 'Visual 1', 'Audio 1']);
	} finally {
		await screen.unmount();
		timelineStore.__resetForTesting();
		commandHistory.clearHistory();
	}
});
