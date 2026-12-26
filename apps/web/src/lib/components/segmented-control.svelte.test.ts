import { expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import SegmentedControl from '@openpost/ui/components/segmented-control';
import '../../routes/layout.css';

const options = [
	{ value: 'all', label: 'All' },
	{ value: 'unread', label: 'Unread' }
];

async function show() {
	const screen = await render(SegmentedControl, {
		options,
		value: 'all',
		label: 'Show',
		onchange: (value: string) => void screen.rerender({ value })
	});
	const track = screen.getByRole('group', { name: 'Show' }).element();
	await expect.element(track).toHaveAttribute('data-ready');
	const moves = () =>
		track
			.getAnimations({ subtree: true })
			.filter((move) => move instanceof CSSTransition && move.transitionProperty === 'translate')
			.length;
	return { screen, moves };
}

it('moves the mark to a pressed option and places it at once from the keyboard', async () => {
	const { screen, moves } = await show();
	const unread = screen.getByRole('button', { name: 'Unread' });
	await unread.click();
	await expect.element(unread).toHaveAttribute('aria-pressed', 'true');
	expect(moves()).toBe(1);
	await expect.poll(moves).toBe(0);

	const all = screen.getByRole('button', { name: 'All' });
	// SAFETY: A role query for a button returns an HTML element.
	(all.element() as HTMLElement).focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(all).toHaveAttribute('aria-pressed', 'true');
	expect(moves()).toBe(0);
});
