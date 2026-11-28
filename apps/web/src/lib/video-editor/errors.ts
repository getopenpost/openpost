/**
 * Video Editor errors and feedback owner.
 *
 * Feedback sits next to its cause (spec principle 5):
 * - Cancelled work is silent. Check `isAbortError(error)` first and return.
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
import { m } from '$lib/paraglide/messages';

export { abortError, isAbortError, throwIfAborted } from '@openpost/editor-shared/abort';

/** An error whose message is a translated sentence that users may read as is. */
export class UserFacingError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = 'UserFacingError';
	}
}

/** Why something failed, in terms a user can act on. */
type ErrorReason =
	| 'network'
	| 'timeout'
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
	if (status === 401 || status === 403) return 'no-access';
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
	if (!(error instanceof Error) && !(error instanceof DOMException)) return undefined;
	const named = NAMED_REASONS.get(error.name);
	if (named) return named;
	if (error instanceof TypeError && FETCH_FAILURE.test(error.message)) return 'network';
	const status: unknown = 'status' in error ? error.status : undefined;
	return typeof status === 'number' ? statusReason(status) : undefined;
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
			return m.video_editor_error_reason_network();
		case 'timeout':
			return m.video_editor_error_reason_timeout();
		case 'no-access':
			return m.video_editor_error_reason_no_access();
		case 'browser-blocked':
			return m.video_editor_error_reason_browser_blocked();
		case 'not-found':
			return m.video_editor_error_reason_not_found();
		case 'unreadable':
			return m.video_editor_error_reason_unreadable();
		case 'unsupported':
			return m.video_editor_error_reason_unsupported();
		case 'invalid-file':
			return m.video_editor_error_reason_invalid_file();
		case 'too-large':
			return m.video_editor_error_reason_too_large();
		case 'storage-full':
			return m.video_editor_error_reason_storage_full();
		case 'conflict':
			return m.video_editor_error_reason_conflict();
		case 'rate-limited':
			return m.video_editor_error_reason_rate_limited();
		case 'server':
			return m.video_editor_error_reason_server();
	}
}

const logged = new WeakSet<object>();

function logOnce(error: unknown, context: string): void {
	if (typeof error === 'object' && error !== null) {
		if (logged.has(error)) return;
		logged.add(error);
	}
	console.error(`[video-editor] ${context}`, error);
}

/**
 * The translated message to show for `error`.
 *
 * `context` is the translated sentence for what failed, for example
 * `m.video_editor_export_failed()`. A known reason is appended to it
 * ("The export could not finish. Browser storage is full..."); an unknown
 * error shows the context alone. A `UserFacingError` (also in the cause
 * chain) shows its own message. The raw error is logged once.
 */
export function toUserMessage(error: unknown, context: string): string {
	logOnce(error, context);
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
		if (current instanceof UserFacingError && current.message.trim() !== '') return current.message;
		current = current.cause;
	}
	const reason = errorReason(error);
	return reason
		? m.video_editor_error_with_reason({ context, reason: reasonMessage(reason) })
		: context;
}
