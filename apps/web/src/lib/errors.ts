/**
 * OpenPost errors and feedback owner, shared by the app and both editors.
 *
 * Feedback sits next to its cause:
 * - Cancelled work is silent. Check `isAbortError(error)` first and return.
 *   What the error reporters leave out is listed once, in `isNotAFailure`
 *   (`@openpost/telemetry`), so callers never filter for them.
 * - A failure with a place to show it (a control, clip, media card, dialog)
 *   renders `toUserMessage(error, context)` in an `InlineNotice` there.
 * - Otherwise show the same message in a toast. Toasts are for completed
 *   actions and for failures that have no inline home; success toasts offer
 *   Undo when the action can be undone.
 *
 * Users never see raw exception text. `toUserMessage` maps known error
 * classes, DOMException names and HTTP statuses to translated reasons and
 * logs the raw error to the console once. Throw `UserFacingError` when the
 * message is already a translated sentence written for users.
 */
/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- Caught exceptions are untyped; this module is the boundary that narrows them for the UI. */
import { m } from '#lib/paraglide/messages.js';

export { abortError, isAbortError, throwIfAborted } from '@openpost/editor-shared/abort';

/** An error whose message is a translated sentence that users may read as is. */
export class UserFacingError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = 'UserFacingError';
	}
}

/**
 * A failed API response. Keeps the status, the problem `detail` and the
 * Retry-After wait so `toUserMessage` can explain it; never shown raw.
 */
export class ApiProblem extends Error {
	readonly status: number;
	readonly detail: string;
	readonly retryAfterSeconds: number | undefined;
	readonly code?: string;
	constructor(status: number, detail: string, retryAfterSeconds?: number, code?: string) {
		super(detail || `HTTP ${status}`);
		this.name = 'ApiProblem';
		this.status = status;
		this.detail = detail;
		this.retryAfterSeconds = retryAfterSeconds;
		this.code = code;
	}
}

/** Wraps an openapi-fetch failure (`{ error, response }`) as an `ApiProblem`. */
export function apiProblem(result: { error?: unknown; response?: Response }): ApiProblem {
	const body = result.error;
	const bodyStatus =
		typeof body === 'object' && body !== null && 'status' in body ? body.status : undefined;
	const status = result.response?.status ?? (typeof bodyStatus === 'number' ? bodyStatus : 0);
	const detail =
		typeof body === 'object' && body !== null && 'detail' in body && typeof body.detail === 'string'
			? body.detail
			: '';
	return new ApiProblem(
		status,
		detail,
		parseRetryAfter(result.response?.headers.get('Retry-After')),
		typeof body === 'object' && body !== null && 'code' in body && typeof body.code === 'string'
			? body.code
			: undefined
	);
}

function parseRetryAfter(header: string | null | undefined): number | undefined {
	if (!header) return undefined;
	const seconds = /^\d+$/.test(header)
		? Number(header)
		: header.endsWith(' GMT')
			? Math.ceil((Date.parse(header) - Date.now()) / 1000)
			: NaN;
	return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined;
}

function retryAfterSeconds(error: unknown): number | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
		if (current instanceof ApiProblem && current.retryAfterSeconds)
			return current.retryAfterSeconds;
		current = current.cause;
	}
	return undefined;
}

/** The status OpenPost answers with when a service it had to ask failed or refused. */
const OUTSIDE_FAILURE = 424;

/** Why something failed, in terms a user can act on. */
type ErrorReason =
	| 'network'
	| 'timeout'
	| 'sign-in'
	| 'no-access'
	| 'browser-blocked'
	| 'not-found'
	| 'unreadable'
	| 'unsupported'
	| 'invalid-file'
	| 'too-large'
	| 'storage-full'
	| 'conflict'
	| 'rate-limited'
	| 'server';

/** Error and DOMException names with a known user-facing reason. */
const NAMED_REASONS = new Map<string, ErrorReason>([
	['NetworkError', 'network'],
	['TimeoutError', 'timeout'],
	['NotAllowedError', 'browser-blocked'],
	['SecurityError', 'browser-blocked'],
	['NotFoundError', 'not-found'],
	['NotReadableError', 'unreadable'],
	['NotSupportedError', 'unsupported'],
	['EncodingError', 'unsupported'],
	['QuotaExceededError', 'storage-full'],
	['CloudVideoProjectConflictError', 'conflict'],
	['ProjectNotFoundError', 'not-found'],
	['WorkspaceFileCorruptError', 'invalid-file'],
	['ZodError', 'invalid-file'],
	['SyntaxError', 'invalid-file']
]);

// Messages browsers use for a fetch that never reached the server.
const FETCH_FAILURE =
	/failed to fetch|networkerror when attempting|load failed|network request failed/i;

function statusReason(status: number): ErrorReason | undefined {
	if (status === 401) return 'sign-in';
	if (status === 403) return 'no-access';
	if (status === 404 || status === 410) return 'not-found';
	if (status === 408) return 'timeout';
	if (status === 409 || status === 412) return 'conflict';
	if (status === 413) return 'too-large';
	if (status === 415) return 'unsupported';
	if (status === 429) return 'rate-limited';
	if (status >= 500 && status <= 599) return 'server';
	return undefined;
}

function ownReason(error: unknown): ErrorReason | undefined {
	if (!(error instanceof Error) && !(error instanceof DOMException)) {
		// API problem responses arrive as plain objects with an HTTP status.
		if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
		return typeof error.status === 'number' ? statusReason(error.status) : undefined;
	}
	const named = NAMED_REASONS.get(error.name);
	if (named) return named;
	if (error instanceof TypeError && FETCH_FAILURE.test(error.message)) return 'network';
	const status: unknown = 'status' in error ? error.status : undefined;
	return typeof status === 'number' ? statusReason(status) : undefined;
}

/** The HTTP status of an API failure in the error or its cause chain, if any. */
export function errorStatus(error: unknown): number | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
		if (typeof current === 'object' && 'status' in current && typeof current.status === 'number') {
			return current.status;
		}
		current = current instanceof Error ? current.cause : undefined;
	}
	return undefined;
}

/** The most specific known reason in the error or its cause chain. */
function errorReason(error: unknown): ErrorReason | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
		const reason = ownReason(current);
		if (reason) return reason;
		current = current instanceof Error ? current.cause : undefined;
	}
	if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'network';
	return undefined;
}

function reasonMessage(reason: ErrorReason): string {
	switch (reason) {
		case 'network':
			return m.error_reason_network();
		case 'timeout':
			return m.error_reason_timeout();
		case 'sign-in':
			return m.error_reason_sign_in();
		case 'no-access':
			return m.error_reason_no_access();
		case 'browser-blocked':
			return m.error_reason_browser_blocked();
		case 'not-found':
			return m.error_reason_not_found();
		case 'unreadable':
			return m.error_reason_unreadable();
		case 'unsupported':
			return m.error_reason_unsupported();
		case 'invalid-file':
			return m.error_reason_invalid_file();
		case 'too-large':
			return m.error_reason_too_large();
		case 'storage-full':
			return m.error_reason_storage_full();
		case 'conflict':
			return m.error_reason_conflict();
		case 'rate-limited':
			return m.error_reason_rate_limited();
		case 'server':
			return m.error_reason_server();
	}
}

/**
 * Statuses whose problem `detail` is written for the person who sent the
 * request: validation, plan limits, conflicts and provider limits. Other
 * statuses map to a generic reason so internal text never leaks.
 */
const USER_DETAIL_STATUSES = new Set([400, 402, 409, 422, OUTSIDE_FAILURE]);

export function isAllowanceProblem(
	error: unknown
): error is { status: 402; code: 'ai_allowance_used'; detail: string } {
	return (
		typeof error === 'object' &&
		error !== null &&
		'status' in error &&
		error.status === 402 &&
		'code' in error &&
		error.code === 'ai_allowance_used' &&
		'detail' in error &&
		typeof error.detail === 'string' &&
		!!error.detail.trim()
	);
}

/** The server's own explanation when an API problem response carries one users can act on. */
function ownProblemDetail(error: unknown): string | undefined {
	if (typeof error !== 'object' || error === null) return undefined;
	const status: unknown = 'status' in error ? error.status : undefined;
	const detail: unknown = 'detail' in error ? error.detail : undefined;
	if (status === 403 && detail === 'cross-site session request rejected') {
		return m.error_reason_session_origin();
	}
	if (typeof status !== 'number' || !USER_DETAIL_STATUSES.has(status)) return undefined;
	if (typeof detail !== 'string' || detail.trim() === '') return undefined;
	const sentence = detail.trim();
	// The framework's own summary of a malformed request explains nothing to a person.
	if (sentence.toLowerCase() === 'validation failed') return undefined;
	// Server details start lowercase ("username can use…"); show them as sentences.
	return asSentence(sentence.charAt(0).toLocaleUpperCase() + sentence.slice(1));
}

function problemDetail(error: unknown): string | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
		const detail = ownProblemDetail(current);
		if (detail) return detail;
		current = current instanceof Error ? current.cause : undefined;
	}
	return undefined;
}

// Some translated contexts are fragments ("Failed to save draft"); a reason
// after them must start a new sentence.
const SENTENCE_END = /[.!?…。！？؟]$/u;
// Japanese and Chinese end sentences with a full-width stop.
const CJK = /[\u3040-\u30ff\u3400-\u9fff]/u;

function asSentence(text: string): string {
	const trimmed = text.trim();
	if (!trimmed || SENTENCE_END.test(trimmed)) return trimmed;
	return `${trimmed}${CJK.test(trimmed) ? '。' : '.'}`;
}

const logged = new WeakSet<object>();

function logOnce(error: unknown, context: string): void {
	if (typeof error === 'object' && error !== null) {
		if (logged.has(error)) return;
		logged.add(error);
	}
	console.error(`[openpost] ${context}`, error);
}

/**
 * The translated message to show for `error`.
 *
 * `context` is the translated sentence for what failed, for example
 * `m.video_editor_export_failed()`. A known reason is appended to it
 * ("The export could not finish. Browser storage is full..."); an unknown
 * error shows the context alone. A `UserFacingError` (also in the cause
 * chain) shows its own message. An API problem response with status 400, 402,
 * 409 or 422 keeps the server's `detail`, which explains validation, plan and
 * provider limits. When another service failed (424), the server's `detail`
 * already says what could not be done and is shown alone. The raw error is
 * logged once.
 */
export function toUserMessage(error: unknown, context: string): string {
	if (isAllowanceProblem(error)) return error.detail;
	logOnce(error, context);
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
		if (isAllowanceProblem(current)) return current.detail;
		if (current instanceof UserFacingError && current.message.trim() !== '') return current.message;
		current = current.cause;
	}
	const detail = problemDetail(error);
	if (detail && errorStatus(error) === OUTSIDE_FAILURE) return detail;
	if (detail) return m.error_with_reason({ context: asSentence(context), reason: detail });
	const reason = errorReason(error);
	if (!reason) return context;
	const wait = reason === 'rate-limited' ? retryAfterSeconds(error) : undefined;
	const explanation = wait
		? m.error_reason_rate_limited_wait({ minutes: Math.max(1, Math.ceil(wait / 60)) })
		: reasonMessage(reason);
	return m.error_with_reason({ context: asSentence(context), reason: explanation });
}
