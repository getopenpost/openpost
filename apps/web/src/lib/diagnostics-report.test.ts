import { describe, expect, it } from 'vitest';
import {
	failureFromErrorEvent,
	failureFromRejection,
	maintainerDiagnosticsAllowed,
	maybeReportBrowserFailure,
	normalizeBrowserFailure,
	type MaintainerDiagnosticsTransport
} from './diagnostics-report';
import { safeFeedbackPath, sanitizeFeedbackErrorMessage } from './feedback-diagnostics';

function transport() {
	const calls: Array<{
		surface: string;
		operation: string;
		error_code: string;
	}> = [];
	const sender: MaintainerDiagnosticsTransport = {
		postReport: async (body) => {
			calls.push(body);
		}
	};
	return { calls, sender };
}

describe('normalizeBrowserFailure', () => {
	it('reduces an uncaught error to a code and an app-relative location', () => {
		const failure = normalizeBrowserFailure(
			'error',
			'TypeError',
			"Cannot read properties of undefined (reading 'text')",
			'TypeError: Cannot read properties of undefined\n    at save (https://app.example/_app/immutable/nodes/9.Abc.js:120:8)\n    at HTMLButtonElement.<anonymous>',
			'/publications',
			'https://app.example'
		);
		expect(failure?.code).toBe('browser_uncaught');
		expect(failure?.location).toBe('/_app/immutable/nodes/9.Abc.js:120:8');
		expect(failure).toMatchObject({
			errorKind: 'type_error' as const,
			frames: [
				{
					module: '/_app/immutable/nodes/9.Abc.js',
					function: 'browser',
					line: 120,
					column: 8
				}
			]
		});
	});

	it('omits custom error names and external script paths', () => {
		const failure = normalizeBrowserFailure(
			'error',
			'private-account-name',
			'private content',
			'Error at https://example.com/private-media.js:10:3',
			'/video-editor/[id]'
		);
		expect(failure).toMatchObject({ location: '/video-editor/:param' });
		expect(JSON.stringify(failure)).not.toMatch(/private|example\.com/);
	});

	it('accepts only application callsites, excluding message URLs and foreign origins', () => {
		const failure = normalizeBrowserFailure(
			'error',
			'Error',
			'private content',
			'Error: upload /_app/immutable/private-client-filename.js\n    at f (https://external.example/_app/immutable/private-name.js:10:3)\nsave@https://app.example/_app/immutable/nodes/9.Abc.js:120:8',
			'/(app)/video-editor/[id]',
			'https://app.example'
		);
		expect(failure?.frames).toEqual([
			{
				module: '/_app/immutable/nodes/9.Abc.js',
				function: 'browser',
				line: 120,
				column: 8
			}
		]);
		expect(JSON.stringify(failure)).not.toContain('private');
	});

	it('never forwards free-form message text', () => {
		const failure = normalizeBrowserFailure(
			'error',
			'Error',
			'secret bearer abc123 and user content here',
			undefined,
			'/publications'
		);
		expect(failure).toBeDefined();
		expect(JSON.stringify(failure)).not.toContain('bearer');
		expect(JSON.stringify(failure)).not.toContain('user content');
	});

	it('skips chunk-load failures handled by deployment recovery', () => {
		expect(
			normalizeBrowserFailure(
				'unhandledrejection',
				'Error',
				'Failed to fetch dynamically imported module: https://app.example/_app/immutable/nodes/9.js',
				undefined,
				'/publications'
			)
		).toBeNull();
		// Firefox wording for the same stale-deployment failure.
		expect(
			normalizeBrowserFailure(
				'unhandledrejection',
				'TypeError',
				'error loading dynamically imported module: https://app.example/_app/immutable/chunks/C_lq0IyJ.js',
				undefined,
				'/publications'
			)
		).toBeNull();
	});

	it('sanitizes route templates instead of sending concrete user paths', () => {
		const failure = normalizeBrowserFailure('error', 'Error', 'boom', undefined, '/u/[username]');
		expect(failure?.location).toBe('/u/:param');
		const templated = normalizeBrowserFailure(
			'error',
			'Error',
			'boom',
			undefined,
			'/video-editor/[id]'
		);
		expect(templated?.location).toBe('/video-editor/:param');
	});
});

describe('where a failure is reported', () => {
	const origin = 'https://app.example';
	const at = (file: string, line: number, column: number) =>
		`    at f (${origin}/_app/immutable/${file}:${line}:${column})`;

	it('names the first place outside Svelte, its callers and the page', () => {
		const stack = [
			"TypeError: Cannot read properties of undefined (reading 'id')",
			at('chunks/svelte.js', 1, 10),
			at('nodes/46.js', 2, 11579),
			at('chunks/svelte.js', 1, 20),
			at('chunks/list.js', 3, 30),
			at('chunks/menu.js', 4, 40),
			at('chunks/shell.js', 5, 50),
			at('entry/app.js', 6, 60)
		].join('\n');
		const failure = normalizeBrowserFailure(
			'error',
			'TypeError',
			'',
			stack,
			'/(app)/publications/[id]',
			origin,
			'/_app/immutable/chunks/svelte.js'
		);
		expect(failure?.location).toBe('/_app/immutable/nodes/46.js:2:11579');
		expect(failure?.route).toBe('/publications/:param');
		expect(
			failure?.frames?.map(({ module, line }) => `${module.split('/').at(-1)}:${line}`)
		).toEqual(['46.js:2', 'list.js:3', 'menu.js:4', 'shell.js:5']);
	});

	it('names Svelte when nothing else is known', () => {
		const failure = normalizeBrowserFailure(
			'error',
			'Error',
			'',
			at('chunks/svelte.js', 1, 10),
			'/unknown',
			origin,
			'/_app/immutable/chunks/svelte.js'
		);
		expect(failure?.location).toBe('/_app/immutable/chunks/svelte.js:1:10');
		expect(failure?.route).toBeUndefined();
	});

	it('leaves out failures of extensions and other sites', () => {
		const report = (stack: string) =>
			normalizeBrowserFailure('error', 'TypeError', '', stack, '/today', origin);
		expect(report('TypeError: x\n    at f (chrome-extension://abcdef/content.js:1:2)')).toBeNull();
		expect(report('f@safari-web-extension://abcdef/content.js:1:2')).toBeNull();
		expect(report('TypeError: x\n    at f (https://widgets.example/w.js:1:2)')).toBeNull();
		expect(
			report(
				`TypeError: x\n    at f (chrome-extension://abcdef/content.js:1:2)\n${at('nodes/3.js', 7, 8)}`
			)?.location
		).toBe('/_app/immutable/nodes/3.js:7:8');
	});

	it('uses the position the browser gives when what was thrown is no error', () => {
		const source = failureFromErrorEvent({
			error: 'private text',
			message: 'Uncaught private text',
			filename: `${origin}/_app/immutable/nodes/9.js`,
			lineno: 12,
			colno: 34
		});
		const failure = normalizeBrowserFailure(
			'error',
			source?.name ?? '',
			source?.message ?? '',
			source?.stack,
			'/today',
			origin
		);
		expect(failure?.location).toBe('/_app/immutable/nodes/9.js:12:34');
		expect(JSON.stringify(failure)).not.toContain('private');
		expect(failureFromRejection({ status: 500 })?.stack).toBeUndefined();
	});

	it('reports nothing when nothing failed', () => {
		const event = { error: null, filename: '', lineno: 0, colno: 0 };
		expect(
			failureFromErrorEvent({
				...event,
				message: 'ResizeObserver loop completed with undelivered notifications.'
			})
		).toBeNull();
		expect(failureFromErrorEvent({ ...event, message: 'Script error.' })).toBeNull();
		expect(failureFromRejection(new DOMException('Cancelled', 'AbortError'))).toBeNull();
		expect(failureFromRejection(new TypeError('Real'))?.name).toBe('TypeError');
	});
});

describe('maintainerDiagnosticsAllowed', () => {
	it('forces off on browser privacy signals regardless of the switch', () => {
		for (const gate of [
			{ doNotTrack: '1', globalPrivacyControl: false, configEnabled: true },
			{ doNotTrack: 'yes', globalPrivacyControl: false, configEnabled: true },
			{ doNotTrack: null, globalPrivacyControl: true, configEnabled: true }
		] as const) {
			expect(maintainerDiagnosticsAllowed(gate)).toBe(false);
		}
	});
});

describe('maybeReportBrowserFailure', () => {
	it('sends once per code and location, then stays silent', async () => {
		const seen = new Set<string>();
		const { calls, sender } = transport();
		const failure = {
			code: 'browser_uncaught' as const,
			location: '/_app/immutable/nodes/9.js:3',
			errorKind: 'type_error' as const,
			frames: [{ module: '/_app/immutable/nodes/9.js', function: 'browser', line: 3 }]
		};
		expect(await maybeReportBrowserFailure(failure, sender, seen)).toBe(true);
		expect(await maybeReportBrowserFailure(failure, sender, seen)).toBe(false);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toEqual({
			surface: 'browser',
			operation: '/_app/immutable/nodes/9.js:3',
			error_code: 'browser_uncaught',
			error_kind: 'type_error',
			frames: failure.frames
		});
	});
});

describe('feedback diagnostics privacy', () => {
	it('keeps only a path and drops origins, query values, and fragments', () => {
		expect(
			safeFeedbackPath(
				'https://self-hosted.internal:8443/activity?oauth_code=secret#destination',
				'https://openpost.test'
			)
		).toBe('/activity');
		expect(safeFeedbackPath('/posts/draft?token=secret', 'https://openpost.test')).toBe(
			'/posts/draft'
		);
	});

	it('maps client errors to bounded categories without retaining source text or secrets', () => {
		expect(
			sanitizeFeedbackErrorMessage(
				'Failed to fetch https://10.0.0.4/post?token=secret with Authorization: Bearer abc'
			)
		).toBe('Network request failed');
		expect(
			sanitizeFeedbackErrorMessage('My unpublished post text accidentally reached an exception')
		).toBe('Client operation failed');
	});
});

it('ignores paths embedded in stack prose and non-script suffixes and keeps real frames', () => {
	const stack = [
		'Error: sensitive',
		'    at private message contains /_app/immutable/chunks/secret.js:13',
		'    at /_app/immutable/chunks/private.js.map:44:2',
		'    at run (https://app.example/_app/immutable/chunks/ok.js?token=hidden:42:1)'
	].join('\n');
	const failure = normalizeBrowserFailure(
		'error',
		'TypeError',
		'failed',
		stack,
		'/today',
		'https://app.example'
	);
	expect(failure?.location).toBe('/_app/immutable/chunks/ok.js:42:1');
	expect(failure?.frames).toHaveLength(1);
	expect(JSON.stringify(failure)).not.toMatch(/secret|private|hidden/);
});

it('keeps account handles and theme data out of feedback paths', () => {
	expect(safeFeedbackPath('/u/alice%40example.org?token=private')).toBe('/u/:param');
	expect(safeFeedbackPath('/themes/private/account')).toBe('/themes/:param');
	expect(safeFeedbackPath('/video-editor/new')).toBe('/video-editor/new');
});
