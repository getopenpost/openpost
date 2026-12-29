import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { Week } from '@openpost/query-catalog';
import { ui } from '#lib/stores/ui.svelte.ts';
import WeekCard from './week-card.svelte';
import '../../layout.css';

afterEach(() => vi.restoreAllMocks());

it('retires the old image and ignores its late export when changing weeks', async () => {
	await page.viewport(390, 800);
	const week: Week = {
		timezone: 'UTC',
		start: '2026-12-14',
		end: '2026-12-20',
		days: 7,
		earliest: '2026-09-10',
		latest: '2026-12-21',
		sent: { value: 1, daily: [1, 0, 0, 0, 0, 0, 0] },
		streak: { weeks: 1, longest: 1, recent: [1] }
	};
	const next = Promise.withResolvers<Response>();
	const exporting = Promise.withResolvers<Response>();
	const start = vi.spyOn(ui, 'startNewPost').mockReturnValue(false);
	const image = {
		data_base64:
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X1JlNwAAAABJRU5ErkJggg==',
		mime_type: 'image/png',
		facts: ['One post']
	};
	const request = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValueOnce(Response.json(image))
		.mockReturnValueOnce(exporting.promise)
		.mockReturnValueOnce(next.promise);
	const screen = await render(WeekCard, { week, workspaceId: 'test', canEdit: true });
	const post = page.getByRole('button', { name: 'Post it' });
	await expect.element(post).toBeEnabled();
	await expect.element(page.getByTestId('week-card-image')).toBeVisible();
	const button = post.element();
	if (button instanceof HTMLElement) button.focus();
	await userEvent.keyboard('{Enter}');
	await expect.poll(() => request.mock.calls.length).toBe(2);
	await screen.rerender({ week: { ...week, start: '2026-12-21', end: '2026-12-27' } });
	await expect.poll(() => request.mock.calls.length).toBe(3);
	expect(page.getByTestId('week-card-image').elements()).toHaveLength(0);
	exporting.resolve(Response.json({ media_id: 'old' }));
	next.resolve(Response.json({ ...image, facts: ['Next week'] }));
	await expect.element(post).toBeEnabled();
	expect(start).not.toHaveBeenCalled();
});
