import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import TimelinePanel from './timeline-panel.svelte';
import SelectionFixture from './timeline-selection.fixture.svelte';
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

describe('timeline selection and gestures', () => {
	beforeEach(async () => {
		await page.viewport(1168, 600);
		editorSelection.clear();
		timelineStore.__resetForTesting();
		timelineStore._setSnapEnabled(false);
		timelineStore._setScrollPosition(0);
		timelineStore._setTracks([
			{
				id: 'visual',
				name: 'Visual',
				kind: 'video',
				height: 64,
				locked: false,
				visible: true,
				muted: false,
				solo: false,
				order: 0
			}
		]);
		timelineStore._setItems(
			['first', 'second', 'third'].map((id, index) => ({
				id,
				label: id,
				type: 'text',
				text: id,
				color: '#ffffff',
				trackId: 'visual',
				from: index * 120,
				durationInFrames: 90
			}))
		);
	});
	afterEach(() => {
		timelineStore.__resetForTesting();
		window.scrollTo(0, 0);
	});

	it('keeps narrow clip move and trim targets usable on a phone', async () => {
		await page.viewport(320, 600);
		timelineStore._setItems([{ ...timelineStore.items[0]!, durationInFrames: 6 }]);
		const screen = await render(SelectionFixture, { onedit: vi.fn() });
		const clip = screen.getByRole('button', { name: /^first\./ }).element();
		const rect = clip.getBoundingClientRect();
		expect(
			document
				.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
				?.closest('button')
		).toBe(clip);
		// The pointer trims from the clip body: each edge resolves a smart trim zone.
		for (const [x, intent] of [
			[rect.left + 1, 'trim-start'],
			[rect.right - 1, 'trim-end']
		] as const) {
			clip.dispatchEvent(
				new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: rect.top + 2 })
			);
			await expect
				.poll(() => document.querySelector('[data-smart-trim]')?.getAttribute('data-smart-trim'))
				.toBe(intent);
		}
		clip.dispatchEvent(new PointerEvent('pointerleave'));
		const header = document.querySelector<HTMLElement>('[data-track-header]')!;
		await userEvent.hover(header);
		const more = screen.getByRole('button', {
			name: 'More track actions',
			exact: true
		});
		expect(more.element().getBoundingClientRect().right).toBeLessThanOrEqual(
			header.getBoundingClientRect().right
		);
		await more.click();
		await expect.element(screen.getByRole('menu')).toBeVisible();
		await userEvent.keyboard('{Escape}');
	});

	it('adds and removes clips with Shift-click', async () => {
		const screen = await render(SelectionFixture, { onedit: vi.fn() });
		const first = screen.getByRole('button', { name: /^first\./ });
		const third = screen.getByRole('button', { name: /^third\./ });
		await first.click();
		await userEvent.keyboard('{Shift>}');
		await third.click();
		await userEvent.keyboard('{/Shift}');
		await expect.element(screen.getByLabelText('Selected clips')).toHaveTextContent('first,third');
		await userEvent.keyboard('{Shift>}');
		await third.click();
		await userEvent.keyboard('{/Shift}');
		await expect.element(screen.getByLabelText('Selected clips')).toHaveTextContent('first');
	});

	it('preserves a group through drag preview and cancellation, then commits it together', async () => {
		const onedit = vi.fn();
		const screen = await render(SelectionFixture, { onedit });
		await screen.getByRole('button', { name: /^first\./ }).click();
		await userEvent.keyboard('{Control>}');
		await screen.getByRole('button', { name: /^third\./ }).click();
		await userEvent.keyboard('{/Control}');
		const clip = screen.getByRole('button', { name: /^first\./ }).element();
		const rect = clip.getBoundingClientRect();
		const x = rect.left + rect.width / 2;
		const y = rect.top + rect.height / 2;
		const pointer = (type: string, target: EventTarget, offset: number) =>
			target.dispatchEvent(
				new PointerEvent(type, {
					pointerId: 1,
					button: 0,
					bubbles: true,
					cancelable: true,
					clientX: x + offset,
					clientY: y
				})
			);
		pointer('pointerdown', clip, 0);
		pointer('pointermove', window, 8);
		await new Promise(requestAnimationFrame);
		// The drag draws a ghost; the timeline changes only on release.
		expect(clip.closest<HTMLElement>('[data-timeline-item-id]')?.style.transform).toMatch(
			/^translate\(\d/
		);
		expect(timelineStore.items[0]!.from).toBe(0);
		expect(onedit).not.toHaveBeenCalled();
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		pointer('pointerup', window, 8);
		expect(timelineStore.items.map((item) => item.from)).toEqual([0, 120, 240]);
		expect(onedit).not.toHaveBeenCalled();
		await expect.element(screen.getByLabelText('Selected clips')).toHaveTextContent('first,third');
		pointer('pointerdown', clip, 0);
		pointer('pointermove', window, 8);
		await new Promise(requestAnimationFrame);
		expect(onedit).not.toHaveBeenCalled();
		pointer('pointerup', window, 8);
		expect(timelineStore.items[0]!.from).toBeGreaterThan(0);
		expect(timelineStore.items[1]!.from).toBe(120);
		expect(timelineStore.items[2]!.from - 240).toBe(timelineStore.items[0]!.from);
		expect(onedit).toHaveBeenCalledOnce();
		await expect.element(screen.getByLabelText('Selected clips')).toHaveTextContent('first,third');
	});

	it('moves an unselected video from near its top corner without creating a fade', async () => {
		timelineStore._setItems([
			{
				...timelineStore.items[0]!,
				type: 'video',
				mediaId: 'corner-test-media',
				sourceStart: 0,
				sourceEnd: 90,
				sourceFps: 30
			}
		]);
		const screen = await render(SelectionFixture, { onedit: vi.fn() });
		const clip = screen.getByRole('button', { name: /^first\./ }).element();
		const rect = clip.getBoundingClientRect();
		const x = rect.left + 12;
		const y = rect.top + 6;
		const target = document.elementFromPoint(x, y)!;
		expect(target.closest('button')).toBe(clip);
		const pointer = (type: string, receiver: EventTarget, offset: number) =>
			receiver.dispatchEvent(
				new PointerEvent(type, {
					pointerId: 7,
					button: 0,
					bubbles: true,
					cancelable: true,
					clientX: x + offset,
					clientY: y
				})
			);
		pointer('pointerdown', target, 0);
		pointer('pointermove', window, 40);
		await new Promise(requestAnimationFrame);
		pointer('pointerup', window, 40);
		expect(timelineStore.items[0]!.from).toBeGreaterThan(0);
		expect(timelineStore.items[0]!.fadeIn ?? 0).toBe(0);
	});

	it('keeps overlay trims off ripple by default and limits opt-in ripple trims to the trimmed track', async () => {
		timelineStore._setTracks([
			{
				id: 'v2',
				name: 'V2',
				kind: 'video',
				height: 64,
				locked: false,
				visible: true,
				muted: false,
				solo: false,
				order: 0
			},
			{
				id: 'v1',
				name: 'V1',
				kind: 'video',
				height: 64,
				locked: false,
				visible: true,
				muted: false,
				solo: false,
				order: 1
			}
		]);
		timelineStore._setItems([
			{
				id: 'talk',
				label: 'talk',
				type: 'text',
				text: 'talk',
				color: '#ffffff',
				trackId: 'v1',
				from: 0,
				durationInFrames: 300
			},
			{
				id: 'broll',
				label: 'broll',
				type: 'text',
				text: 'broll',
				color: '#ffffff',
				trackId: 'v2',
				from: 30,
				durationInFrames: 120
			},
			{
				id: 'after',
				label: 'after',
				type: 'text',
				text: 'after',
				color: '#ffffff',
				trackId: 'v2',
				from: 180,
				durationInFrames: 60
			}
		]);
		const screen = await render(SelectionFixture, { onedit: vi.fn() });
		const broll = screen.getByRole('button', { name: /^broll\./ }).element();
		const rect = broll.getBoundingClientRect();
		const edgeX = rect.right - 2;
		const lowerY = rect.bottom - 8;

		// Default mode: hovering the lower half of the out edge must still be a normal trim, not ripple.
		broll.dispatchEvent(
			new PointerEvent('pointermove', { bubbles: true, clientX: edgeX, clientY: lowerY })
		);
		await expect
			.poll(() => document.querySelector('[data-smart-trim]')?.getAttribute('data-smart-trim'))
			.toBe('trim-end');
		broll.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 11,
				button: 0,
				bubbles: true,
				cancelable: true,
				clientX: edgeX,
				clientY: lowerY
			})
		);
		window.dispatchEvent(
			new PointerEvent('pointermove', {
				pointerId: 11,
				button: 0,
				bubbles: true,
				cancelable: true,
				clientX: edgeX - 30,
				clientY: lowerY
			})
		);
		await new Promise(requestAnimationFrame);
		window.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 11,
				button: 0,
				bubbles: true,
				cancelable: true,
				clientX: edgeX - 30,
				clientY: lowerY
			})
		);
		const afterNormal = timelineStore.itemById.get('broll')!;
		expect(afterNormal.durationInFrames).toBeLessThan(120);
		expect(timelineStore.itemById.get('after')!.from).toBe(180);
		expect(timelineStore.itemById.get('talk')!.durationInFrames).toBe(300);

		// Opt-in ripple mode: trimming V2 shifts downstream clips on V2 only and never cuts V1.
		timelineStore._setRippleTrimEnabled(true);
		const rect2 = broll.getBoundingClientRect();
		const edgeX2 = rect2.right - 2;
		broll.dispatchEvent(
			new PointerEvent('pointermove', { bubbles: true, clientX: edgeX2, clientY: lowerY })
		);
		await expect
			.poll(() => document.querySelector('[data-smart-trim]')?.getAttribute('data-smart-trim'))
			.toBe('ripple-end');
		broll.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 12,
				button: 0,
				bubbles: true,
				cancelable: true,
				clientX: edgeX2,
				clientY: lowerY
			})
		);
		window.dispatchEvent(
			new PointerEvent('pointermove', {
				pointerId: 12,
				button: 0,
				bubbles: true,
				cancelable: true,
				clientX: edgeX2 - 30,
				clientY: lowerY
			})
		);
		await new Promise(requestAnimationFrame);
		window.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 12,
				button: 0,
				bubbles: true,
				cancelable: true,
				clientX: edgeX2 - 30,
				clientY: lowerY
			})
		);
		expect(timelineStore.itemById.get('after')!.from).toBeLessThan(180);
		expect(timelineStore.itemById.get('talk')!.from).toBe(0);
		expect(timelineStore.itemById.get('talk')!.durationInFrames).toBe(300);
	});
});
