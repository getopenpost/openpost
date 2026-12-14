import { tick } from 'svelte';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import Fixture from './reorder-list.fixture.svelte';
import '../../routes/layout.css';
const items = [
	{ key: 'one', name: 'First' },
	{ key: 'two', name: 'Second' },
	{ key: 'three', name: 'Third' }
];
it('cancels a preview when its workspace changes and leaves text editing shortcuts alone', async () => {
	const onReorder = vi.fn();
	const screen = await render(Fixture, { items, onReorder });
	await screen.getByRole('button', { name: 'Move First' }).click();
	await userEvent.keyboard(' {ArrowDown}');
	await screen.rerender({ scope: 'workspace-2' });
	await expect
		.element(screen.getByRole('button', { name: 'Move First' }))
		.toHaveAttribute('aria-pressed', 'false');
	expect(onReorder).not.toHaveBeenCalled();
	await screen.getByRole('textbox', { name: 'First', exact: true }).click();
	await userEvent.keyboard('{Control>}{ArrowDown}{/Control}');
	expect(onReorder).not.toHaveBeenCalled();
});
it('commits a pointer reorder once while preserving the controlled input array', async () => {
	const onReorder = vi.fn();
	const screen = await render(Fixture, { items, onReorder });
	await screen
		.getByRole('button', { name: 'Move First' })
		.dropTo(screen.getByRole('button', { name: 'Move Third' }));
	expect(onReorder).toHaveBeenCalledOnce();
	expect(onReorder.mock.calls[0][0].map((item: { key: string }) => item.key)).toEqual([
		'two',
		'three',
		'one'
	]);
	expect(items.map((item) => item.key)).toEqual(['one', 'two', 'three']);
});

it('does not oscillate when dragging a short row past a tall row', async () => {
	const onReorder = vi.fn();
	const variableItems = [
		{ key: 'tall', name: 'Tall', height: 320 },
		{ key: 'short', name: 'Short', height: 80 }
	];
	const screen = await render(Fixture, { items: variableItems, onReorder });
	const handle = screen.getByRole('button', { name: 'Move Short' }).element();
	const tallRow = document.querySelector('[data-reorder-row="tall"]');
	if (!tallRow) throw new Error('Expected tall reorder row to render');
	const tallRect = tallRow.getBoundingClientRect();
	const handleRect = handle.getBoundingClientRect();
	const startX = handleRect.left + handleRect.width / 2;
	const startY = handleRect.top + handleRect.height / 2;

	handle.dispatchEvent(
		new PointerEvent('pointerdown', {
			bubbles: true,
			button: 0,
			isPrimary: true,
			pointerId: 1,
			clientX: startX,
			clientY: startY
		})
	);
	// Move the dragged row's top edge past the tall row's midpoint, then nudge further up:
	// the short row must move to index 0 once and stay there without bouncing back.
	const crossY = tallRect.top + tallRect.height / 2 + (startY - handleRect.top) - 20;
	for (const y of [startY - 20, crossY, crossY - 2, crossY - 4]) {
		window.dispatchEvent(
			new PointerEvent('pointermove', {
				bubbles: true,
				isPrimary: true,
				pointerId: 1,
				clientX: startX,
				clientY: y
			})
		);
		await tick();
	}
	const orderedKeys = Array.from(document.querySelectorAll('[data-reorder-row]')).map((el) =>
		el.getAttribute('data-reorder-row')
	);
	expect(orderedKeys).toEqual(['short', 'tall']);
	window.dispatchEvent(
		new PointerEvent('pointerup', {
			bubbles: true,
			isPrimary: true,
			pointerId: 1,
			clientX: startX,
			clientY: crossY - 4
		})
	);
	expect(onReorder).toHaveBeenCalledOnce();
	expect(onReorder.mock.calls[0][0].map((item: { key: string }) => item.key)).toEqual([
		'short',
		'tall'
	]);
});
