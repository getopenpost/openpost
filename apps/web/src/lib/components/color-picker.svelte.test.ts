import { render } from 'vitest-browser-svelte';
import { userEvent } from '@vitest/browser/context';
import { expect, it, vi } from 'vitest';
import ColorPicker from '@openpost/ui/components/color-picker';
import '../../routes/layout.css';

async function opened(value: string) {
	const onChange = vi.fn();
	const onCommit = vi.fn();
	const screen = await render(ColorPicker, { label: 'Brand', value, onChange, onCommit });
	await screen.getByRole('button', { name: 'Brand' }).click();
	return { screen, onChange, onCommit, area: screen.getByRole('slider', { name: /Saturation/ }) };
}

it('follows a drag across the field and settles once', async () => {
	const { onChange, onCommit, area } = await opened('#ff0000');
	const box = area.element().getBoundingClientRect();
	const at = (type: string, x: number, y: number) =>
		area.element().dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				pointerId: 1,
				button: 0,
				clientX: box.left + box.width * x,
				clientY: box.top + box.height * y
			})
		);
	vi.spyOn(area.element(), 'setPointerCapture').mockImplementation(() => {});
	at('pointerdown', 1, 0);
	at('pointermove', 0.5, 0);
	at('pointermove', 0, 0.5);
	expect(onChange.mock.calls).toEqual([['#ff0000'], ['#ff8080'], ['#808080']]);
	expect(onCommit).not.toHaveBeenCalled();
	at('pointerup', 0, 0.5);
	expect(onCommit.mock.calls).toEqual([['#808080']]);
});

it('keeps the hue while the color passes through gray and black', async () => {
	const { onCommit, area } = await opened('#0000ff');
	area.element().focus();
	await userEvent.keyboard('{Home}');
	expect(onCommit).toHaveBeenLastCalledWith('#ffffff');
	await userEvent.keyboard('{End}');
	expect(onCommit).toHaveBeenLastCalledWith('#0000ff');
});

it('takes a typed color and a single channel', async () => {
	const { screen, onCommit } = await opened('#ff0000');
	const hex = screen.getByRole('textbox', { name: 'Hex color' });
	await hex.fill('0f0');
	await userEvent.keyboard('{Enter}');
	expect(onCommit).toHaveBeenLastCalledWith('#00ff00');
	await screen.getByRole('button', { name: 'rgb' }).click();
	const red = screen.getByRole('textbox', { name: 'R', exact: true });
	await red.fill('255');
	await userEvent.keyboard('{Enter}');
	expect(onCommit).toHaveBeenLastCalledWith('#ffff00');
	await red.fill('999');
	await userEvent.keyboard('{Enter}');
	await expect.element(red).toHaveValue('255');
});
