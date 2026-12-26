import { beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { Input } from '@openpost/ui/components/input';
import '../../../../routes/layout.css';
import FieldFamily from './field-family.fixture.svelte';

beforeEach(() => page.viewport(1440, 900));

function look(node: Element) {
	const style = getComputedStyle(node);
	return {
		height: node.getBoundingClientRect().height,
		fontSize: style.fontSize,
		radius: style.borderTopLeftRadius,
		border: style.borderTopColor,
		background: style.backgroundColor
	};
}

// The field used to carry a desktop-only text size that outweighed the caller's, so a
// 22px editor field showed 14px text.
it('keeps the small text a caller asks for at desktop width', async () => {
	const { container } = await render(Input, { class: 'text-xs' });
	const reference = document.createElement('span');
	reference.className = 'text-xs';
	container.append(reference);
	expect(getComputedStyle(container.querySelector('input')!).fontSize).toBe(
		getComputedStyle(reference).fontSize
	);
});

it.each([
	['default', 36, '14px'],
	['sm', 32, '14px'],
	['xs', 24, '12px']
] as const)('draws every %s field alike', async (size, height, fontSize) => {
	const { container } = await render(FieldFamily, { size });
	const looks = [...container.querySelectorAll('[data-size]:not([data-slot$="-control"])')].map(
		look
	);
	expect(looks).toHaveLength(4);
	expect(looks[0]).toMatchObject({ height, fontSize });
	for (const other of looks) expect(other).toEqual(looks[0]);
	const grouped = container.querySelector('[data-slot="input-group-control"]')!;
	expect(getComputedStyle(grouped).fontSize).toBe(fontSize);
});
