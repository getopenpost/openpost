import { flushSync } from 'svelte';
import { expect, it, onTestFinished, vi } from 'vitest';
import { DraftCheck, draftIssues } from './preflight.svelte';

const report = {
	fingerprint: 'one',
	ai_evaluated: true,
	findings: [
		{
			account_id: 'brand',
			segment_id: 'second',
			code: 'missing_attachment' as const,
			field: 'media' as const,
			severity: 'warning' as const
		}
	]
};

it('caches the review, targets the account and discards checks across edits and workspace changes', async () => {
	let workspace = $state('studio');
	let body = $state('Launch');
	let check!: DraftCheck;
	onTestFinished(
		$effect.root(() => {
			check = new DraftCheck(() => JSON.stringify([workspace, body]));
		})
	);
	const load = vi.fn(async () => report);
	await check.run(load);
	await check.run(load);
	expect(load).toHaveBeenCalledTimes(1);
	expect(
		draftIssues(check.result, [{ accountId: 'brand', provider: 'linkedin', label: 'Studio' }])
	).toMatchObject([
		{
			severity: 'warning',
			accountId: 'brand',
			targetLabel: 'Studio',
			segmentId: 'second',
			field: 'media'
		}
	]);
	flushSync(() => {
		body = 'Updated';
	});
	expect(check.result).toBeUndefined();
	for (const change of [
		() => {
			body = 'New text';
		},
		() => {
			workspace = 'another';
		}
	]) {
		const pending = check.run(load);
		flushSync(change);
		await pending;
		expect(check.result).toBeUndefined();
		expect(check.pending).toBe(false);
	}
});
