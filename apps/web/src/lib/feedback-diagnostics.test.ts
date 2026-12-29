import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function memoryStorage() {
	const values = new Map<string, string>();
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value)
	};
}

async function freshTab() {
	vi.resetModules();
	const { feedbackDiagnostics } = await import('./feedback-diagnostics');
	feedbackDiagnostics.initialize();
	return feedbackDiagnostics;
}

describe('feedbackDiagnostics', () => {
	beforeEach(() => {
		vi.stubGlobal('window', {
			location: { origin: 'https://openpost.test' },
			innerWidth: 1280,
			innerHeight: 800,
			devicePixelRatio: 2,
			addEventListener: () => undefined
		});
		vi.stubGlobal('sessionStorage', memoryStorage());
	});

	afterEach(() => vi.unstubAllGlobals());

	it('keeps failed requests from before a reload in the same tab', async () => {
		const before = await freshTab();
		const request = new Request('https://openpost.test/api/v1/publications', {
			method: 'POST'
		});
		before.recordRequestStart(request);
		before.recordResponse(request, new Response(null, { status: 502 }));

		const after = await freshTab();

		expect(after.problemCount()).toBe(1);
		expect(after.snapshot('/calendar').failed_requests).toEqual([
			expect.objectContaining({
				method: 'POST',
				path: '/api/v1/publications',
				status: 502
			})
		]);
	});

	it('starts empty when stored data is unreadable', async () => {
		sessionStorage.setItem('openpost.feedback-diagnostics', '{not json');

		const diagnostics = await freshTab();

		expect(diagnostics.problemCount()).toBe(0);
	});

	it('restores valid navigation, failed requests, and errors while stripping extra keys', async () => {
		sessionStorage.setItem(
			'openpost.feedback-diagnostics',
			JSON.stringify({
				navigation: ['/today', '/calendar'],
				failedRequests: [
					{
						method: 'GET',
						path: '/api/v1/workspaces',
						status: 500,
						duration_ms: 42,
						timestamp: '2026-01-01T00:00:00.000Z',
						extra: 'strip-me'
					}
				],
				errors: [
					{
						name: 'TypeError',
						message: 'Client operation failed',
						timestamp: '2026-01-01T00:00:01.000Z',
						extra: 'strip-me'
					}
				],
				extra: true
			})
		);

		const diagnostics = await freshTab();
		const snap = diagnostics.snapshot('/settings');

		expect(diagnostics.problemCount()).toBe(2);
		expect(snap.navigation).toEqual(['/today', '/calendar']);
		expect(snap.failed_requests).toEqual([
			{
				method: 'GET',
				path: '/api/v1/workspaces',
				status: 500,
				duration_ms: 42,
				timestamp: '2026-01-01T00:00:00.000Z'
			}
		]);
		expect(snap.errors).toEqual([
			{
				name: 'TypeError',
				message: 'Client operation failed',
				timestamp: '2026-01-01T00:00:01.000Z'
			}
		]);
	});

	it('sanitizes legacy navigation, error names and request paths again after reload', async () => {
		const timestamp = '2026-01-01T00:00:00.000Z';
		sessionStorage.setItem(
			'openpost.feedback-diagnostics',
			JSON.stringify({
				navigation: ['/calendar?private=query'],
				failedRequests: [
					{
						method: 'GET',
						path: '/api/v1/media?token=secret',
						status: 500,
						duration_ms: 2,
						timestamp
					}
				],
				errors: [{ name: 'person@example.org', message: 'private body', timestamp }]
			})
		);
		const snap = (await freshTab()).snapshot('/today');
		expect(snap.navigation).toEqual(['/calendar']);
		expect(snap.failed_requests[0].path).toBe('/api/v1/media');
		expect(snap.errors).toEqual([{ name: 'Error', message: 'Client operation failed', timestamp }]);
	});

	it('rejects stored trails with invalid element shapes', async () => {
		const invalidTrails = [
			{ navigation: [123], failedRequests: [], errors: [] },
			{
				navigation: [],
				failedRequests: [
					{
						method: 'GET',
						path: '/api/v1/x',
						status: '500',
						duration_ms: 1,
						timestamp: 't'
					}
				],
				errors: []
			},
			{
				navigation: [],
				failedRequests: [],
				errors: [{ name: 'Error', message: 42, timestamp: 't' }]
			},
			{ navigation: [] },
			[]
		];

		for (const payload of invalidTrails) {
			sessionStorage.setItem('openpost.feedback-diagnostics', JSON.stringify(payload));
			const diagnostics = await freshTab();
			expect(diagnostics.problemCount()).toBe(0);
			expect(diagnostics.snapshot('/today').navigation).toEqual([]);
		}
	});
});
