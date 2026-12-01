import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Fixture from './stat-card.fixture.svelte';
import '../../routes/layout.css';

it('anchors every trend to the bottom of its card when a row mixes cards with and without a delta', async () => {
	const screen = await render(Fixture);
	for (const id of ['without-delta', 'with-delta']) {
		const card = screen.getByTestId(id).element();
		await expect.poll(() => card.querySelector('.stat-trend svg')).not.toBeNull();
		const trend = card.querySelector('.stat-trend');
		if (!trend) throw new Error(`${id} has no trend`);
		const cardBox = card.getBoundingClientRect();
		const borderBottom = parseFloat(getComputedStyle(card).borderBottomWidth);
		expect(trend.getBoundingClientRect().bottom).toBeCloseTo(cardBox.bottom - borderBottom, 0);
	}
});
