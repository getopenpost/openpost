import { expect, it } from 'vitest';
import type { ComponentProps } from 'svelte';
import { render } from 'vitest-browser-svelte';
import { Textarea } from '@openpost/ui/components/textarea';
import '../../../../routes/layout.css';

const height = async (props: ComponentProps<typeof Textarea>) => {
	const { container } = await render(Textarea, props);
	return container.querySelector('textarea')!.getBoundingClientRect().height;
};

it('opens as tall as its rows and still grows with its text', async () => {
	const three = await height({ rows: 3 });
	expect((await height({ rows: 6 })) - three).toBeCloseTo(3 * 20, 0);
	expect(await height({ rows: 3, value: 'line\n'.repeat(9) })).toBeGreaterThan(three);
});

it('lets a caller set its own least height', async () => {
	expect(await height({ rows: 6, class: 'min-h-9' })).toBeLessThan(60);
});
