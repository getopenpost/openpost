import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenPostQueryError } from '@openpost/query-catalog';
import { apiProblem, isAbortError, toUserMessage, UserFacingError } from './errors';

const CONTEXT = 'The export could not finish.';

describe('toUserMessage', () => {
	afterEach(() => vi.restoreAllMocks());

	it('never shows raw exception text for an unknown failure', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const raw = new Error("Cannot read properties of undefined (reading 'frames')");

		expect(toUserMessage(raw, CONTEXT)).toBe(CONTEXT);
	});

	it('explains a full browser storage quota after the context', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const error = new DOMException('The quota has been exceeded.', 'QuotaExceededError');

		expect(toUserMessage(error, CONTEXT)).toBe(
			'The export could not finish. Browser storage is full. Free up space and try again.'
		);
	});

	it('maps HTTP statuses from API errors and their cause chain', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const limited = new OpenPostQueryError('slow down', { status: 429 });
		expect(toUserMessage({ status: 401 }, CONTEXT)).toBe(
			'The export could not finish. Sign in and try again.'
		);
		const wrapped = new Error('upload step failed', {
			cause: new OpenPostQueryError('forbidden', { status: 403 })
		});

		expect(toUserMessage(limited, CONTEXT)).toBe(
			'The export could not finish. Too many requests. Wait a moment and try again.'
		);
		expect(toUserMessage(wrapped, CONTEXT)).toBe(
			'The export could not finish. Your account can’t do this here. Sign in again or ask a workspace admin.'
		);
	});

	it('explains an origin rejection without revealing arbitrary forbidden responses', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const problem = (detail: string) => apiProblem({ error: { status: 403, detail } });
		expect(
			toUserMessage(problem('cross-site session request rejected'), 'Could not save the draft.')
		).toContain('reverse proxy');
		expect(toUserMessage(problem('server-only policy details'), CONTEXT)).toBe(
			'The export could not finish. Your account can’t do this here. Sign in again or ask a workspace admin.'
		);
	});

	it('treats a browser fetch failure as a connection problem', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});

		expect(toUserMessage(new TypeError('Failed to fetch'), CONTEXT)).toBe(
			'The export could not finish. Check your connection and try again.'
		);
	});

	it('shows a translated user-facing message as written', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const error = new Error('wrapper', {
			cause: new UserFacingError('Pick a shorter clip to transcribe.')
		});

		expect(toUserMessage(error, CONTEXT)).toBe('Pick a shorter clip to transcribe.');
	});
});

describe('toUserMessage with API problem responses', () => {
	it('keeps the server detail for validation and conflict statuses', () => {
		const problem = {
			status: 422,
			title: 'Unprocessable Entity',
			detail: 'Threads posts are limited to 500 characters.'
		};

		expect(toUserMessage(problem, CONTEXT)).toContain(
			'Threads posts are limited to 500 characters.'
		);
		expect(toUserMessage(problem, CONTEXT)).toContain(CONTEXT);
	});

	it('shows what an outside service did in the words of the server alone', () => {
		const detail = 'X is having problems, so OpenPost could not load the comments.';
		expect(toUserMessage({ status: 424, detail }, CONTEXT)).toBe(detail);
	});

	it('shows a wrapped lowercase server detail as a sentence', () => {
		const problem = { status: 400, detail: 'username can use lowercase letters and digits' };
		const wrapped = new Error('save failed', { cause: problem });

		expect(toUserMessage(wrapped, CONTEXT)).toContain(
			'Username can use lowercase letters and digits'
		);
	});

	it('leaves out the framework summary of a malformed request', () => {
		expect(toUserMessage({ status: 422, detail: 'validation failed' }, CONTEXT)).toBe(CONTEXT);
	});

	it('maps other statuses to a generic reason without leaking the detail', () => {
		const problem = {
			status: 500,
			title: 'Internal Server Error',
			detail: 'pq: relation jobs does not exist'
		};

		const message = toUserMessage(problem, CONTEXT);

		expect(message).not.toContain('pq:');
		expect(message).not.toBe(CONTEXT);
	});
});

describe('apiProblem', () => {
	afterEach(() => vi.restoreAllMocks());

	it('tells a rate-limited person how long to wait, from Retry-After', () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const problem = apiProblem({
			error: { status: 429, detail: 'too many login attempts' },
			response: new Response(null, { status: 429, headers: { 'Retry-After': '900' } })
		});

		const message = toUserMessage(problem, 'Sign-in failed.');

		expect(message).toContain('15');
		expect(message).not.toContain('too many login attempts');
	});

	it('keeps the server detail for a validation failure and hides internal text otherwise', () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const invalid = apiProblem({
			error: { status: 400, detail: 'password must be at least 12 characters' },
			response: new Response(null, { status: 400 })
		});
		const locked = apiProblem({
			error: { status: 503, detail: 'sql: database is locked' },
			response: new Response(null, { status: 503 })
		});

		expect(toUserMessage(invalid, 'Registration failed.')).toContain(
			'Password must be at least 12 characters'
		);
		expect(toUserMessage(locked, 'Registration failed.')).not.toContain('sql:');
	});
});

describe('isAbortError', () => {
	it('recognises cancellations and nothing else', () => {
		const cancelledImport = new Error('Media import cancelled.');
		cancelledImport.name = 'MediaImportCancelledError';

		expect(isAbortError(new DOMException('stop', 'AbortError'))).toBe(true);
		expect(isAbortError(cancelledImport)).toBe(true);
		expect(isAbortError(new Error('AbortError'))).toBe(false);
		expect(isAbortError('AbortError')).toBe(false);
	});
});

it('accepts an HTTP date but ignores malformed retry delays', () => {
	const problem = (value: string) =>
		apiProblem({
			response: new Response(null, { status: 429, headers: { 'Retry-After': value } })
		});
	vi.useFakeTimers();
	try {
		vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
		expect(problem('Thu, 01 Jan 2026 00:01:30 GMT').retryAfterSeconds).toBe(90);
		expect(problem('15seconds').retryAfterSeconds).toBeUndefined();
	} finally {
		vi.useRealTimers();
	}
});
