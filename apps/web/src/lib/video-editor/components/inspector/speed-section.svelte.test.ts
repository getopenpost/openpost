import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import { m } from '#lib/paraglide/messages.js';
import type { TimelineItem, TimelineTrack } from '../../project/types';
import { editorSettings } from '../../settings/editor-settings.svelte';
import { commandHistory } from '../../timeline/commands/command-store.svelte';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import { transitionsStore } from '../../timeline/actions/transitions-store.svelte';
import SpeedSection from './speed-section.svelte';

function tracks(): TimelineTrack[] {
	return [
		{
			id: 'track-video',
			name: 'V1',
			kind: 'video',
			order: 0,
			height: 64,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false
		}
	];
}

function clip(overrides: Partial<TimelineItem> = {}): TimelineItem {
	const dur = overrides.durationInFrames ?? 300;
	return {
		id: 'c1',
		trackId: 'track-video',
		from: 0,
		durationInFrames: dur,
		label: 'Clip',
		type: 'video',
		mediaId: 'm1',
		sourceStart: 0,
		sourceEnd: dur,
		sourceDuration: dur + 120,
		sourceFps: 30,
		speed: 1,
		...overrides
	};
}

beforeEach(() => {
	timelineStore.__resetForTesting();
	transitionsStore.setAll([]);
	timelineStore.setAll({ tracks: tracks(), fps: 30 });
	commandHistory.clearHistory();
	editorSettings.set('speedKeepOtherClipsInPlace', false);
});

afterEach(() => {
	editorSettings.set('speedKeepOtherClipsInPlace', false);
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
});

it('toggles Keep other clips in place, remembers it, and shows why with slowest fitting rate when blocked', async () => {
	const c1 = clip({ id: 'c1', from: 0, durationInFrames: 300 });
	const c2 = clip({ id: 'c2', from: 450, durationInFrames: 300 });
	timelineStore._setItems([c1, c2]);

	const onedit = vi.fn();
	const screen = render(SpeedSection, {
		items: [c1],
		primaryId: 'c1',
		defaultOpen: true,
		onedit
	});

	const keepSwitch = screen.getByRole('switch', {
		name: m.video_editor_clip_speed_keep_in_place()
	});
	await expect.element(keepSwitch).toBeVisible();
	expect(editorSettings.speedKeepOtherClipsInPlace).toBe(false);

	// Enable "Keep other clips in place" and verify it persists in editorSettings.
	await userEvent.click(keepSwitch);
	expect(editorSettings.speedKeepOtherClipsInPlace).toBe(true);

	// Enter 0.5x on the speed input -> blocked by c2 at frame 450; slowest fitting rate is 0.67x.
	const rateField = screen.getByRole('textbox', { name: m.video_editor_clip_rate() });
	await userEvent.click(rateField);
	await userEvent.fill(rateField, '0.5');
	await userEvent.keyboard('{Enter}');

	await expect
		.element(screen.getByText(m.video_editor_clip_speed_blocked_fit({ rate: '0.67' })))
		.toBeVisible();
	expect(timelineStore.itemById.get('c1')?.durationInFrames).toBe(300);
	expect(timelineStore.itemById.get('c2')?.from).toBe(450);

	// Turning "Keep other clips in place" back off clears the warning and allows 0.5x with ripple.
	await userEvent.click(keepSwitch);
	expect(editorSettings.speedKeepOtherClipsInPlace).toBe(false);
	await userEvent.click(rateField);
	await userEvent.fill(rateField, '0.5');
	await userEvent.keyboard('{Enter}');

	expect(timelineStore.itemById.get('c1')?.durationInFrames).toBe(600);
	// c2 started at 450 (150-frame gap after c1), so growing c1 by +300 moves c2 to 750.
	expect(timelineStore.itemById.get('c2')?.from).toBe(750);
	expect(commandHistory.undoStack).toHaveLength(1);
});

it('keeps controls readable without horizontal overflow at 320 px width', async () => {
	const c1 = clip({ id: 'c1', from: 0, durationInFrames: 300 });
	timelineStore._setItems([c1]);

	const wrapper = document.createElement('div');
	wrapper.style.width = '320px';
	document.body.appendChild(wrapper);
	try {
		render(SpeedSection, {
			target: wrapper,
			props: {
				items: [c1],
				primaryId: 'c1',
				defaultOpen: true,
				onedit: vi.fn()
			}
		});
		expect(wrapper.scrollWidth).toBeLessThanOrEqual(320);
	} finally {
		wrapper.remove();
	}
});
