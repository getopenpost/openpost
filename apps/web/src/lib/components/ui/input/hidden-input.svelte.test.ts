import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { Input } from './index';
import '../../../../routes/layout.css';

// File pickers opened by a button are visually hidden. They must not keep the field's
// full width, which pushed pages such as the Video Editor start page sideways.
it('keeps a visually hidden file input out of the layout', async () => {
	const { container } = render(Input, { type: 'file', class: 'sr-only' });
	const input = container.querySelector('input')!;
	const box = input.getBoundingClientRect();
	expect(box.width).toBeLessThanOrEqual(1);
	expect(box.height).toBeLessThanOrEqual(1);
});

it('keeps the field look on visible inputs', async () => {
	const { container } = render(Input, { type: 'file', class: 'max-w-80' });
	expect(container.querySelector('input')!.getBoundingClientRect().width).toBeGreaterThan(100);
});
