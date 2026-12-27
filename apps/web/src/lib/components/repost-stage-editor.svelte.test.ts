import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { defaultRepostRule } from './repost-schedule.ts';
import RepostStageEditor from './repost-stage-editor.svelte';

it('preserves custom delays and moves the deadline beyond a late repost', async () => {
	const rule = $state({
		...defaultRepostRule(),
		delay_seconds: 420,
		stages: undefined,
		evaluation_window_seconds: 900
	});
	await render(RepostStageEditor, { rule, idPrefix: 'custom' });
	await expect.element(page.getByLabelText('Repost 1')).toHaveTextContent('7 minutes');
	await page.getByRole('button', { name: 'Add repost' }).click();
	expect(rule.stages).toEqual([
		{ delay_seconds: 420, unrepost_previous: false },
		{ delay_seconds: 900, unrepost_previous: true }
	]);
	expect(rule.evaluation_window_seconds).toBeGreaterThan(900);
	await page.getByRole('button', { name: 'Remove repost 1' }).click();
	expect(rule.stages).toEqual([{ delay_seconds: 900, unrepost_previous: false }]);
	expect(rule.delay_seconds).toBe(900);
});

it('opens existing engagement conditions and preserves them when the timing changes', async () => {
	const rule = $state({
		...defaultRepostRule(),
		min_likes: 10,
		min_views: 100,
		require_plateau: true,
		plateau_checks: 5
	});
	const onChange = vi.fn();
	await render(RepostStageEditor, { rule, idPrefix: 'engagement', onChange });
	await expect.element(page.getByLabelText('Minimum likes')).toBeVisible();
	await page.getByLabelText('Threshold mode').click();
	await page.getByRole('option', { name: 'Meet at least one minimum' }).click();
	await page.getByLabelText('Unchanged checks').click();
	await page.getByRole('option', { name: '7 consecutive checks' }).click();
	await page.getByLabelText('Repost 1').click();
	await page.getByRole('option', { name: '3 days', exact: true }).click();
	expect(rule).toMatchObject({
		threshold_mode: 'any',
		min_likes: 10,
		min_views: 100,
		plateau_checks: 7,
		delay_seconds: 259200
	});
	expect(onChange).toHaveBeenCalledTimes(3);
});
