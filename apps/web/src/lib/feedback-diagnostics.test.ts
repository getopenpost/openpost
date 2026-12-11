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
});
